#!/usr/bin/env python3
"""Dual External-Server Live Play & Wire-State Audit Probe for Savage DRX.

Connects via production server.SilverbackSession to BOTH live external Savage DRX
servers discovered from /api/drx_servers (RTS/Main + Duel), joins team 1, deploys
a unit, drives live movement/sprint/jump/block/weapon inputs while recording live
drx_snapshot packets, and replays the exact live session through public/src/game/world.js
in JavaScriptCore with drxDriftLogEnabled=true (?drift_log=1) to measure real
prediction/reconciliation drift and state parity gaps.
"""

from __future__ import annotations

import json
import math
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path
from typing import Any

ROOT_DIR = Path(__file__).resolve().parent.parent
PUBLIC_DIR = ROOT_DIR / "public"
JSC_BIN = "/System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc"

if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

import server  # noqa: E402


class CapturePeer:
    """In-memory WsPeerConnection stand-in that records all outgoing bridge messages."""

    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.messages: list[dict[str, Any]] = []
        self.snapshots: list[dict[str, Any]] = []
        self.map_payload: dict[str, Any] | None = None
        self.closed = False

    def send_json(self, obj: dict[str, Any]) -> bool:
        if self.closed:
            return False
        t = obj.get("type")
        with self.lock:
            if t == "drx_snapshot":
                self.snapshots.append({"recv_t": time.time(), "snap": obj})
            elif t == "drx_map":
                self.map_payload = obj
            else:
                self.messages.append({"recv_t": time.time(), "msg": obj})
        return True

    def send_close(self, code: int = 1000, reason: str = "") -> None:
        self.closed = True


def audit_single_server(label: str, addr: str, hint_map: str, team: int = 1, unit_key: str = "human_nomad", weapon_key: str = "human_bow") -> dict[str, Any]:
    t0 = time.time()
    peer = CapturePeer()
    sess = server.SilverbackSession(addr, hint_map=hint_map)
    report: dict[str, Any] = {
        "label": label,
        "addr": addr,
        "hint_map": hint_map,
        "team": team,
        "unit_key": unit_key,
        "handshake_ok": False,
        "map_ok": False,
        "spawned_ok": False,
        "statuses_seen": [],
        "snapshots_captured": 0,
        "inputs_sent": 0,
        "error": None,
    }
    try:
        hs = sess.connect_and_handshake(timeout=4.0)
        report["handshake_ok"] = bool(hs.get("connected") or hs.get("ok"))
        report["handshake_world"] = hs.get("world") or hs.get("map")
        report["rtt_ms"] = hs.get("rttMs")
        report["client_id"] = sess.client_id
        if not report["handshake_ok"]:
            report["error"] = f"Handshake failed: {hs.get('message') or hs}"
            return report

        sess.start_stream(peer, team=team)

        # Wait up to 12s for map download + initial snapshots
        deadline = time.time() + 12.0
        while time.time() < deadline:
            with peer.lock:
                has_map = peer.map_payload is not None
                snap_n = len(peer.snapshots)
            if has_map and snap_n >= 3:
                break
            time.sleep(0.1)

        with peer.lock:
            mp = peer.map_payload
        if mp and mp.get("ok"):
            report["map_ok"] = True
            report["map_name"] = mp.get("map")
            report["map_buildings"] = len(mp.get("buildings") or [])
            report["map_mines"] = len(mp.get("mines") or [])
            report["map_props"] = len(mp.get("props") or [])
            report["map_npcs"] = len(mp.get("npcs") or [])
            report["map_worldHalf"] = mp.get("worldHalf")

        # Ensure target team & deploy unit
        sess.set_team(team)
        time.sleep(0.6)
        dep = sess.deploy_unit(unit_key, weapon_key=weapon_key)
        report["deploy_result"] = dep

        # Wait up to 5s for status == 4 (spawned)
        spawn_deadline = time.time() + 5.0
        spawned = False
        while time.time() < spawn_deadline:
            with peer.lock:
                recent = peer.snapshots[-3:] if peer.snapshots else []
            for rec in recent:
                pov = rec["snap"].get("pov") or {}
                if pov.get("status") == 4:
                    spawned = True
                    break
            if spawned:
                break
            time.sleep(0.15)
        report["spawned_ok"] = spawned

        # Drive 4.0 seconds of live movement/sprint/jump/block/weapon inputs @ ~25Hz
        input_log: list[dict[str, Any]] = []
        t_play0 = time.time()
        seq = 1
        while time.time() - t_play0 < 4.0:
            el = time.time() - t_play0
            fwd = 1.0 if el < 3.0 else 0.0
            sprint = 1.0 <= el < 2.6
            jump = (1.35 <= el < 1.50) or (2.15 <= el < 2.30)
            block = 3.1 <= el < 3.6
            slot = 2 if 2.6 <= el < 3.1 else 1
            btn_mask = (2 if block else 0) | (4 if jump else 0) | (8 if sprint else 0)
            inp = {
                "clientSeq": seq,
                "deltaMs": 40,
                "yaw": 0.0,
                "pitch": 0.0,
                "fwd": fwd,
                "strafe": 0.0,
                "buttons": btn_mask,
                "sprint": sprint,
                "jump": jump,
                "attack": False,
                "block": block,
                "slot": slot,
            }
            sess.send_input(inp, from_user=True)
            input_log.append({"sent_t": time.time(), "inp": inp})
            seq += 1
            time.sleep(0.04)

        report["inputs_sent"] = len(input_log)
        time.sleep(0.35)
    except Exception as exc:
        report["error"] = f"{type(exc).__name__}: {exc}"
    finally:
        try:
            sess._stream_running = False
            if sess.sock:
                sess.sock.close()
        except Exception:
            pass
        peer.closed = True

    with peer.lock:
        snaps = list(peer.snapshots)
        mp = peer.map_payload
        msgs = list(peer.messages)

    report["snapshots_captured"] = len(snaps)
    report["bridge_messages"] = len(msgs)
    statuses = sorted({int((s["snap"].get("pov") or {}).get("status", -1)) for s in snaps if s["snap"].get("pov")})
    report["statuses_seen"] = statuses

    # Inspect live wire-state coverage & anomalies
    povs_s4 = [s["snap"]["pov"] for s in snaps if (s["snap"].get("pov") or {}).get("status") == 4]
    report["status4_snapshots"] = len(povs_s4)
    if povs_s4:
        p0, p1 = povs_s4[0], povs_s4[-1]
        xs = [float(p.get("x", 0)) for p in povs_s4]
        ys = [float(p.get("y", 0)) for p in povs_s4]
        zs = [float(p.get("z", 0)) for p in povs_s4]
        disp = math.hypot(max(xs) - min(xs), max(zs) - min(zs))
        y_span = max(ys) - min(ys)
        report["live_pov_summary"] = {
            "typeName": p0.get("typeName"),
            "weaponName": p0.get("weaponName"),
            "hp0": p0.get("hp"),
            "maxHp0": p0.get("maxHp"),
            "stamina0": p0.get("stamina"),
            "maxStamina0": p0.get("maxStamina"),
            "stamina_min": min(int(p.get("stamina", 0) or 0) for p in povs_s4),
            "mana0": p0.get("mana"),
            "gold0": p0.get("gold"),
            "inventory": p0.get("inventory"),
            "xz_disp_m": round(disp, 3),
            "y_span_m": round(y_span, 3),
            "acked_seqs_seen": len({p.get("ackedClientSeq") for p in povs_s4 if p.get("ackedClientSeq")}),
            "physics_cvars": snaps[-1]["snap"].get("physics"),
            "team_econ": snaps[-1]["snap"].get("teamEcon"),
            "live_buildings": len(snaps[-1]["snap"].get("buildings") or []),
            "live_building_types": sorted({str(b.get("typeName") or b.get("kind") or "?") for b in (snaps[-1]["snap"].get("buildings") or [])}),
            "live_npcs": len(snaps[-1]["snap"].get("npcs") or []),
            "live_players": len(snaps[-1]["snap"].get("players") or []),
        }

    # Replay captured live snapshots + inputs through JS GameWorld with drxDriftLogEnabled=true
    if mp and snaps:
        report["jsc_audit"] = _run_jsc_live_replay_audit(mp, snaps, input_log)

    report["wall_sec"] = round(time.time() - t0, 2)
    return report


def _run_jsc_live_replay_audit(map_payload: dict[str, Any], snaps: list[dict[str, Any]], input_log: list[dict[str, Any]]) -> dict[str, Any]:
    bundle = {
        "mapPayload": map_payload,
        "snaps": snaps[-180:],
        "inputs": input_log,
    }
    driver = f"""
import {{ GameWorld }} from '{(PUBLIC_DIR / "src/game/world.js").as_posix()}';
import {{ FACTIONS }} from '{(PUBLIC_DIR / "src/config.js").as_posix()}';
const knownUnitKeys = new Set([...FACTIONS.human.units, ...FACTIONS.beast.units].map((u) => u.objectKey).filter(Boolean));
const data = JSON.parse(readFile(BUNDLE_PATH));
const w = new GameWorld({{ mapId: data.mapPayload.map || 'eden2', faction: 'human', mode: 'skirmish' }});
w.sfx = {{ play() {{}}, playAt() {{}}, playUnitJump() {{ return {{}}; }}, playFootstep() {{ return 'earth'; }}, setWaterProximity() {{}} }};
w.drxRemoteActive = true;
w.isNativeDemo = false;
w.drxDriftLogEnabled = true;
w.loadDownloadedDrxMap(data.mapPayload);

// Interleave live inputs and authoritative server snapshots in exact wall-clock order
const timeline = [];
for (const s of data.snaps) timeline.push({{ t: s.recv_t, kind: 'snap', obj: s.snap }});
for (const i of data.inputs) timeline.push({{ t: i.sent_t, kind: 'inp', obj: i.inp }});
timeline.sort((a, b) => a.t - b.t);

let prevT = timeline.length ? timeline[0].t : 0;
let prevOnGround = true;
let exceptions = [];
let unmappedTypes = new Set();
let unmappedWeapons = new Set();

for (const ev of timeline) {{
  const dt = Math.max(0.001, Math.min(0.1, ev.t - prevT));
  prevT = ev.t;
  try {{
    if (ev.kind === 'inp') {{
      const inp = ev.obj;
      const p = w.player;
      if (p && p.drxServerStatus === 4) {{
        const px0 = p.x, pz0 = p.z;
        p.yaw = inp.yaw || 0;
        p.sprinting = Boolean(inp.sprint && inp.fwd > 0);
        p.blocking = Boolean(inp.block);
        if (inp.jump && p.onGround) {{
          w.triggerUnitJump(p, Math.sin(p.yaw), Math.cos(p.yaw));
        }}
        const baseSpd = w.getEffectiveWalkSpeed(p);
        const effSpd = inp.fwd > 0 ? baseSpd * (p.sprinting ? (w.getDrxPhysicsParams().p_sprintSpeed || 1.4) : 1.0) : 0;
        w.applyPlayerLocomotionStep(p, Math.sin(p.yaw), Math.cos(p.yaw), effSpd, dt);
        w.update(dt);
        const vyImp = (prevOnGround && !p.onGround && (p.vy || 0) > 0.1) ? p.vy : 0;
        prevOnGround = Boolean(p.onGround);
        w.recordDrxInput({{ seq: inp.clientSeq, dtSec: (inp.deltaMs || 40) / 1000, x: p.x, y: p.y, z: p.z, dx: p.x - px0, dz: p.z - pz0, vyImpulse: vyImp, onGround: Boolean(p.onGround) }});
      }}
    }} else {{
      const snap = ev.obj;
      w.applyDrxSnapshot(snap);
      if (snap.pov?.typeName && !knownUnitKeys.has(snap.pov.typeName)) unmappedTypes.add(snap.pov.typeName);
      if (snap.pov?.weaponName && !snap.pov.weaponName.endsWith('_melee') && !w._resolveDrxWeaponDef?.(snap.pov.weaponName)) unmappedWeapons.add(snap.pov.weaponName);
    }}
  }} catch (err) {{
    exceptions.push(String(err));
  }}
}}

print(JSON.stringify({{
  driftSummary: w.getDrxDriftSummary(),
  exceptions: exceptions.slice(0, 5),
  exceptionCount: exceptions.length,
  unmappedTypes: [...unmappedTypes],
  unmappedWeapons: [...unmappedWeapons],
  finalPlayer: {{
    x: +(w.player?.x || 0).toFixed(2),
    y: +(w.player?.y || 0).toFixed(2),
    z: +(w.player?.z || 0).toFixed(2),
    hp: w.player?.hp,
    maxHp: w.player?.maxHp,
    stamina: +(w.player?.stamina || 0).toFixed(1),
    status: w.player?.drxServerStatus,
    onGround: w.player?.onGround,
  }},
  worldCounts: {{
    buildings: (w.buildings || []).length,
    mines: (w.mines || []).length,
    npcs: (w.npcs || []).length,
    props: (w.props || []).length,
  }},
}}));
"""
    with tempfile.TemporaryDirectory(prefix="ext_audit_") as td:
        bp = Path(td) / "bundle.json"
        sp = Path(td) / "driver.mjs"
        bp.write_text(json.dumps(bundle))
        sp.write_text(driver.replace("BUNDLE_PATH", json.dumps(str(bp))))
        proc = subprocess.run([JSC_BIN, "-m", str(sp)], capture_output=True, text=True, check=False)
        if proc.returncode != 0:
            return {"error": f"JSC exit {proc.returncode}: {proc.stdout}\n{proc.stderr}"}
        res = json.loads(proc.stdout.strip().splitlines()[-1])
        res["jsc_stderr"] = len([ln for ln in (proc.stderr or "").splitlines() if ln.strip()])
        return res


def main() -> int:
    targets = [
        ("RTS_Main_eden2_Human", "144.76.201.216:11236", "eden2", 1, "human_nomad", "human_bow"),
        ("RTS_Main_eden2_Beast", "144.76.201.216:11236", "eden2", 2, "beast_scavenger", ""),
        ("Duel_Garden_Human", "144.76.201.216:11238", "duel_garden_beta11", 1, "human_nomad", "human_bow"),
        ("Duel_Garden_Beast", "144.76.201.216:11238", "duel_garden_beta11", 2, "beast_scavenger", ""),
    ]
    results = []
    for label, addr, hmap, team, ukey, wkey in targets:
        results.append(audit_single_server(label, addr, hmap, team, ukey, wkey))
    out = {"timestamp": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "servers": results}
    out_path = ROOT_DIR / "training_data" / "external_servers_audit_latest.json"
    out_path.write_text(json.dumps(out, indent=2))
    print(json.dumps(out, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
