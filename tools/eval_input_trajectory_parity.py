#!/usr/bin/env python3
"""Loop B Path B-2: Active Closed-Loop Input-Replay Differential Parity Evaluator.

Replays the exact deterministic keystroke/mouse/combat input streams recorded on
the official Silverback64 binary (Path B-1, `demos/duel_maneuvers/*.demo` +
`*.inputs.json`) inside our local Savage DRX engine (`GameWorld` + `main.js`
input controller logic via headless macOS `jsc`) on the exact same `.s2z` map
version (`duel_garden_beta11.s2z` / `crossroads.s2z`).

Computes tick-by-tick time-series divergence Delta(t) = S_client(t) - S_oracle(t):
  - First-Divergence Timestamp t_div (ms) & earliest causal defect tag
  - XZ Position RMSE (m), Y Position RMSE (m), 3D Velocity RMSE (m/s)
  - Stamina MAE (% of max), HP MAE, Canonical Anim/Action State Match (%)
  - Human Block Expiry delta (ms), Post-Block Move Recovery delta (ms),
    and Prohibited-Action Matrix Match (%)
  - Beast Leap Count & Chaining Cadence delta (ms) + Arc XZ/Y RMSE
  - NPC Combat HP / Death / Aggro / Bounty parity (when NPCs present)
"""

from __future__ import annotations

import argparse
import json
import math
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

ROOT_DIR = Path(__file__).resolve().parent.parent
PUBLIC_DIR = ROOT_DIR / "public"
ASSETS_DIR = PUBLIC_DIR / "assets"
DEMOS_DIR = ROOT_DIR / "demos" / "duel_maneuvers"
JSC_BIN = "/System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc"

if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))
if str(ROOT_DIR / "tools") not in sys.path:
    sys.path.insert(0, str(ROOT_DIR / "tools"))

import demo_replay  # noqa: E402
import server  # noqa: E402
import state_parity_oracle as spo  # noqa: E402

SB_TO_METERS = 0.05


CORE_NAMES = {
    "beast_leap_chain",
    "human_bhop_chain",
    "human_block_expiry_lockouts",
    "human_locomotion_sprint",
}
SPECIALIZED_NAMES = {
    "beast_leap_jump_leap",
    "beast_mana_scavenger",
    "beast_mana_shaman",
    "beast_mana_stone_regen",
    "duel_water_ladder",
}


def _detect_first_edge_time(timeline: list[dict[str, Any]], first_ev_t: float, cvars: dict[str, Any] | None = None) -> tuple[float, float]:
    """Synchronize input timeline to .demo timeline using the first crisp state edge + kinematic inversion."""
    if not timeline:
        return 0.0, 0.0
    p0 = timeline[0].get("pov") or {}
    x0, y0, z0 = float(p0.get("x") or 0), float(p0.get("y") or 0), float(p0.get("z") or 0)
    a0, a20 = int(p0.get("anim") or 0), int(p0.get("anim2") or 0)
    f0 = int(p0.get("flags") or 16)
    s0 = int(p0.get("stamina") or 0)
    sl0 = int(p0.get("slot") or 1)
    m0 = int(p0.get("mana") or 0)
    friction = max(1.0, float((cvars or {}).get("p_groundfriction") or 10.0))
    prev_t = 0.0
    slot_or_mana_offset = None
    for fr in timeline:
        t = float(fr.get("t") or 0)
        if t < max(0.05, first_ev_t - 0.35):
            prev_t = t
            continue
        p = fr.get("pov") or {}
        vx_sb = float(p.get("vel_x") or 0)
        vy_sb = float(p.get("vel_y") or 0)
        vz_sb = float(p.get("vel_z") or 0)
        hspd_sb = math.hypot(vx_sb, vy_sb)
        spd = math.hypot(vx_sb, vy_sb, vz_sb)
        dpos = math.hypot(float(p.get("x") or 0) - x0, float(p.get("z") or 0) - z0)
        dy = abs(float(p.get("y") or 0) - y0)
        a1, a2 = int(p.get("anim") or 0), int(p.get("anim2") or 0)
        flg = int(p.get("flags") or 16)
        stam = int(p.get("stamina") or 0)
        sl = int(p.get("slot") or 1)
        mn = int(p.get("mana") or 0)
        if slot_or_mana_offset is None and (sl != sl0 or abs(mn - m0) > 0):
            est_sm = max(prev_t, t - 0.025)
            off_sm = est_sm - first_ev_t
            if abs(off_sm) <= 0.35:
                slot_or_mana_offset = (round(off_sm, 4), round(est_sm, 4))
        if spd > 1.0 or dpos > 0.02 or dy > 0.02 or a1 != a0 or a2 != a20 or flg != f0 or abs(stam - s0) > 20:
            # Invert exact game64.so Phys_Walk ground acceleration or jump kinematics within [prev_t, t]
            dt_back = 0.025
            if vz_sb > 10.0:
                # Jump edge: vz(dt) = 120 - 400*dt SB/s (+ half tick 25ms)
                dt_back = max(0.025, min(t - prev_t, (120.0 - vz_sb) / 400.0 + 0.025))
            elif hspd_sb > 5.0:
                # Ground accel edge: v(dt) = vmax * (1 - exp(-friction * dt))
                tname = str(p.get("typeName") or "").lower()
                vmax_sb = 98.0 if tname.startswith("beast_") else 105.0
                ratio = min(0.95, hspd_sb / vmax_sb)
                dt_back = max(0.015, min(max(0.015, (t - prev_t) - 0.020), -math.log(max(0.05, 1.0 - ratio)) / friction))
            est_edge = max(prev_t, t - dt_back)
            offset = est_edge - first_ev_t
            if abs(offset) <= 0.35:
                return round(offset, 4), round(est_edge, 4)
            break
        prev_t = t
    if slot_or_mana_offset is not None:
        return slot_or_mana_offset
    return 0.0, round(first_ev_t, 4)


def _extract_oracle_frames(demo_path: Path, meta: dict[str, Any]) -> dict[str, Any]:
    decoded = demo_replay.decode_native_demo(demo_path, server.SilverbackNetDecoder)
    tl = decoded.get("timeline") or []
    events = meta.get("events") or []
    first_ev_t = float(events[0]["t_actual"]) if events else 0.6
    t_offset, est_edge = _detect_first_edge_time(tl, first_ev_t, meta.get("cvars"))

    # Align events into demo clock
    aligned_events = []
    for ev in events:
        aligned_events.append({
            "t": round(max(0.0, float(ev["t_actual"]) + t_offset), 4),
            "kind": ev["kind"],
            "arg": ev["arg"],
            "val": ev["val"],
        })

    frames = []
    for fr in tl:
        p = fr.get("pov") or {}
        # Note: in demo_replay.py, vel_x, vel_y, vel_z are raw Silverback SB units/s
        # where Silverback (X, Y, Z_up) maps to client (X, Z_fwd, Y_up) with worldScale 0.05!
        # Let's store both raw SB velocity and exact m/s components in client axes:
        # Check sign of X/Z from position derivatives below, too!
        a1 = int(p.get("anim") or 0)
        a2 = int(p.get("anim2") or 0)
        flg = int(p.get("flags") or 0)
        frames.append({
            "t": round(float(fr.get("t") or 0.0), 4),
            "x": round(float(p.get("x") or 0.0), 4),
            "y": round(float(p.get("y") or 0.0), 4),
            "z": round(float(p.get("z") or 0.0), 4),
            "vx_sb": round(float(p.get("vel_x") or 0.0), 3),
            "vy_sb": round(float(p.get("vel_y") or 0.0), 3),
            "vz_sb": round(float(p.get("vel_z") or 0.0), 3),
            "yaw": round(float(p.get("yaw") or 0.0), 5),
            "pitch": round(float(p.get("pitch") or 0.0), 5),
            "hp": int(p.get("hp") or 0),
            "maxHp": int(p.get("maxHp") or 1),
            "mana": int(p.get("mana") or 0),
            "stamina": int(p.get("stamina") or 0),
            "maxStamina": int(p.get("maxStamina") or 5000),
            "gold": int(p.get("gold") or 0),
            "slot": int(p.get("slot") or 1),
            "weaponName": str(p.get("weaponName") or ""),
            "typeName": str(p.get("typeName") or meta.get("unit") or ""),
            "team": int(p.get("team") or meta.get("team") or 1),
            "inventory": p.get("inventory") or [],
            "states": p.get("states") or [],
            "anim": a1,
            "anim2": a2,
            "animFamily": spo.canonical_sb_anim_family(a1, a2, math.hypot(float(p.get("vel_x") or 0), float(p.get("vel_y") or 0)) > 5.0),
            "blocking": bool(a2 == 17 or a1 == 17),
            "onGround": bool(flg & 16),
            "btn2Held": bool(flg & 2),
            "flags": flg,
            "weaponState": int(p.get("weaponState") or 0),
            "status": int(p.get("status") or 0),
            "npcs": [
                {
                    "id": n.get("id"),
                    "type": n.get("typeName") or n.get("type"),
                    "x": round(float(n.get("x") or 0), 3),
                    "y": round(float(n.get("y") or 0), 3),
                    "z": round(float(n.get("z") or 0), 3),
                    "hp": int(n.get("hp") or n.get("health") or 0),
                    "dead": bool(n.get("dead")),
                }
                for n in (fr.get("npcs") or [])
            ],
        })

    # Also compute exact finite-difference velocity in client (x, y_up, z) m/s for ground truth
    for i, f in enumerate(frames):
        if i == 0:
            f["vx_mps"] = f["vx_sb"] * SB_TO_METERS
            f["vy_mps"] = f["vz_sb"] * SB_TO_METERS
            f["vz_mps"] = -f["vy_sb"] * SB_TO_METERS
        else:
            dt = max(1e-3, f["t"] - frames[i - 1]["t"])
            # Silverback vel_x -> +X, vel_y -> -Z (confirmed in smoke test: vel_y=+105 moved z from -34.57 to -36.95!), vel_z -> +Y
            f["vx_mps"] = round(f["vx_sb"] * SB_TO_METERS, 3)
            f["vy_mps"] = round(f["vz_sb"] * SB_TO_METERS, 3)
            f["vz_mps"] = round(-f["vy_sb"] * SB_TO_METERS, 3)
            f["fd_speed_xz"] = round(math.hypot(f["x"] - frames[i - 1]["x"], f["z"] - frames[i - 1]["z"]) / dt, 3)

    # Hard Pre-Test Spawn Verification Gate:
    # Ensure the player actually chose a spawn location and spawned in 3D on the map (status == 4, STATUS_UNIT)
    # before any movement or recording began!
    if len(frames) < 5:
        raise RuntimeError(f"PRE-TEST SPAWN GATE FAILED for {meta['name']}: only {len(frames)} frames decoded")
    init_status = int(frames[0]["status"])
    all_statuses = sorted(set(int(f["status"]) for f in frames))
    x0, z0 = frames[0]["x"], frames[0]["z"]
    max_disp_m = max(math.hypot(f["x"] - x0, f["z"] - z0) for f in frames)
    max_vel_sb = max(math.hypot(f["vx_sb"], f["vy_sb"], f["vz_sb"]) for f in frames)
    distinct_anims = len(set((f["anim"], f["anim2"]) for f in frames))
    if init_status != 4:
        raise RuntimeError(
            f"PRE-TEST SPAWN GATE FAILED for {meta['name']}: initial POV status={init_status} "
            f"(statuses={all_statuses}; expected 4=STATUS_UNIT spawned on 3D map, not spawn-select/lobby screen!)"
        )
    if max_disp_m < 0.25 and max_vel_sb < 10.0 and distinct_anims <= 1:
        raise RuntimeError(
            f"PRE-TEST SPAWN GATE FAILED for {meta['name']}: status=4 but zero movement/actions recorded "
            f"(max_disp={max_disp_m:.2f}m, max_vel={max_vel_sb:.1f} SB/s, anims={distinct_anims})"
        )

    slot2_weapon = ""
    init_inv = frames[0].get("inventory") or []
    init_states = frames[0].get("states") or []
    for item in init_inv:
        if int(item.get("slot") or -1) == 1 and item.get("name"):
            slot2_weapon = str(item["name"])
            break
    if not slot2_weapon:
        for fr in frames:
            if fr["slot"] == 2 and fr["weaponName"]:
                slot2_weapon = fr["weaponName"]
                break

    return {
        "name": meta["name"],
        "map": str(decoded.get("map") or meta["map"]),
        "worldHalf": float(decoded.get("worldHalf") or 160.0),
        "duration": round(float(decoded.get("duration") or 0.0), 3),
        "spawn_verified": True,
        "initial_status": init_status,
        "statuses": all_statuses,
        "oracle_max_disp_m": round(max_disp_m, 2),
        "t_offset": t_offset,
        "est_edge": est_edge,
        "cvars": meta.get("cvars") or {},
        "slot2WeaponName": slot2_weapon,
        "initialInventory": init_inv,
        "initialStates": init_states,
        "events": aligned_events,
        "frames": frames,
        "buildings": [
            {
                "id": b.get("id"),
                "typeName": b.get("typeName"),
                "team": b.get("team"),
                "x": round(float(b.get("x") or 0), 3),
                "z": round(float(b.get("z") or 0), 3),
            }
            for b in ((tl[0].get("buildings") or []) if tl else [])
        ],
    }


def _build_jsc_driver_script(bundle_path: str) -> str:
    public_str = str(PUBLIC_DIR)
    return f"""
import {{ GameWorld, evaluateEntityAnimState }} from '{public_str}/src/game/world.js';
import {{
  FACTIONS,
  PHYSICS_PARAMS,
  TACTICAL_ITEMS,
  WEAPON_DEFS,
  applyOfficialParamsJson,
}} from '{public_str}/src/config.js';
import {{ clamp, wrapAngle }} from '{public_str}/src/math.js';

const bundle = JSON.parse(read({json.dumps(bundle_path)}));
const paramsJson = JSON.parse(read(bundle.paramsPath));
applyOfficialParamsJson(paramsJson);

function resolveClassId(typeName, faction) {{
  const low = String(typeName || '').toLowerCase();
  let cls = low.replace(/^(human_|beast_|npc_)/, '');
  if (cls === 'medic') cls = faction === 'beast' ? 'summoner' : 'chaplain';
  const f = FACTIONS[faction] || FACTIONS.human;
  const hit = f.units.find((u) => u.id === cls);
  return hit ? hit.id : f.units[0].id;
}}

function resolveWeapon(weaponName, unitDef) {{
  const low = String(weaponName || '').toLowerCase();
  if (low) {{
    for (const w of Object.values(WEAPON_DEFS)) {{
      if (w.objectKey && w.objectKey.toLowerCase() === low) return w;
      if (w.id && low.includes(w.id.toLowerCase())) return w;
    }}
  }}
  return WEAPON_DEFS[unitDef?.defaultWeapon || 'crossbow'] || WEAPON_DEFS.crossbow;
}}

function canonicalClientFamily(u) {{
  if (u.dead) return 'death';
  if (u.blocking) return 'block';
  if ((u.hitFlinchTimer || 0) > 0 || (u.stunTimer || 0) > 0) return 'wound';
  if (u.activeSwing) return 'melee';
  if (u.activeSlot === 2 && (u.rangedCooldown || 0) > 0.05) return 'ranged';
  if ((u.leapTimer || 0) > 0 || !u.onGround) return 'jump';
  // Locomotion band comes from the real client anim evaluator (speed-banded walk/run/sprint)
  const locoState = u.isMoving ? evaluateEntityAnimState(u).state : null;
  if (locoState === 'walk') return 'walk';
  if (locoState === 'sprint') return 'sprint';
  if (u.isMoving || Math.hypot(u._drxVx || 0, u._drxVz || 0) > 0.25) return 'run';
  return 'idle';
}}

const FIXED_DT = 1.0 / 83.0;
const results = [];

for (const sc of bundle.scenarios) {{
  const mapData = bundle.maps[sc.map];
  const frames = sc.frames || [];
  if (frames.length < 2) {{
    results.push({{ name: sc.name, error: 'insufficient frames' }});
    continue;
  }}
  const f0 = frames[0];
  const faction = (String(f0.typeName || '').toLowerCase().startsWith('beast_') || f0.team === 2) ? 'beast' : 'human';
  const mockSfx = {{
    play() {{}},
    playAt() {{}},
    playUnitJump() {{ return {{}}; }},
    playFootstep() {{ return 'earth'; }},
    setWaterProximity() {{}},
  }};

  const world = new GameWorld({{
    mapId: 'eden2',
    faction,
    teamSize: 1,
    difficulty: 'veteran',
    mode: sc.map.startsWith('duel_') ? 'duel' : 'rts',
  }}, mockSfx);
  world.autoCommander = false;

  if (mapData && mapData.ok) {{
    world.loadDownloadedDrxMap(mapData);
  }}
  // Apply exact server physics cvars broadcast on connect (matches live DRX ss[0] handshake)
  if (sc.cvars && typeof sc.cvars === 'object') {{
    world.drxPhysics = world.drxPhysics || {{}};
    for (const [ck, cv] of Object.entries(sc.cvars)) {{
      if (typeof cv === 'number' && Number.isFinite(cv)) {{
        world.drxPhysics[ck] = cv;
      }}
    }}
  }}
  // Remove synthetic bots/buildings that aren't in the scenario
  world.units = world.units.filter((u) => u === world.player);
  world.buildings = [];

  const p = world.player;
  const clsId = resolveClassId(f0.typeName, faction);
  const rawObj = (paramsJson && paramsJson.objects && paramsJson.objects[f0.typeName]) || null;
  if (clsId !== p.classId) {{
    const uDef = FACTIONS[faction].units.find((u) => u.id === clsId);
    if (uDef) {{
      p.classId = uDef.id;
      p.def = {{ ...uDef }};
      p.meshKey = uDef.meshKey || uDef.id;
      p.speed = uDef.speed || p.speed;
      p.sbSpeed = uDef.sbSpeed || p.sbSpeed;
      p.maxStamina = uDef.maxStamina || p.maxStamina;
      p.staminaRegenRate = uDef.staminaRegenRate || 1.0;
    }}
  }} else if (p.def) {{
    p.def = {{ ...p.def }};
  }}
  p.drxTypeName = f0.typeName || '';
  if (rawObj && p.def) {{
    if (typeof rawObj.maxMana === 'number') p.def.maxMana = rawObj.maxMana;
    if (typeof rawObj.manaRegenRate === 'number') p.def.manaRegenRate = rawObj.manaRegenRate;
    if (typeof rawObj.manaRegenAmount === 'number') p.def.manaRegenAmount = rawObj.manaRegenAmount;
    if (typeof rawObj.speed === 'number' && rawObj.speed > 0) {{
      p.sbSpeed = rawObj.speed;
      p.def.sbSpeed = rawObj.speed;
      p.speed = rawObj.speed * (PHYSICS_PARAMS.p_speed || 2.8) * (PHYSICS_PARAMS.sbTickToMeters || 1.5);
    }}
  }}
  const msPerPt = PHYSICS_PARAMS.staminaMsPerPoint || 50;
  p.x = f0.x;
  p.z = f0.z;
  const gy0 = world.heightAt(p.x, p.z);
  p.y = Number.isFinite(f0.y) ? f0.y : gy0;
  p.onGround = Boolean(f0.onGround);
  p.yaw = f0.yaw;
  p.pitch = f0.pitch;
  p.maxHp = Math.max(1, f0.maxHp || p.maxHp);
  p.hp = Math.max(1, f0.hp || p.maxHp);
  p.maxMana = typeof p.def?.maxMana === 'number' ? p.def.maxMana : (faction === 'beast' ? 100 : 0);
  p.mana = Number.isFinite(f0.mana) && p.maxMana > 0 ? Math.min(p.maxMana, f0.mana) : p.maxMana;
  p.maxStamina = Math.max(1, Math.round((f0.maxStamina || 5000) / msPerPt));
  p.stamina = Math.min(p.maxStamina, (f0.stamina || 0) / msPerPt);
  p.activeSlot = f0.slot || 1;
  p.equippedWeapon = resolveWeapon(sc.slot2WeaponName || f0.weaponName, p.def);
  const initInvNames = (sc.initialInventory || []).map((it) => String(it.name || '').toLowerCase());
  const initStateNames = (sc.initialStates || []).map((st) => String(st || '').toLowerCase());
  if (initInvNames.includes('beast_mana_stone') || initStateNames.includes('beast_mana_stone')) {{
    p.utilityItem = TACTICAL_ITEMS.mana_stone;
    p.utilityCharges = 1;
  }}
  p.personalGold = f0.gold || 5000;
  p.dead = false;
  p.blocking = false;
  p.sprinting = false;
  p.vy = 0;
  p.airVx = 0;
  p.airVz = 0;
  p._drxVx = 0;
  p._drxVz = 0;

  // Apply active mode physics mode (exact local client live controller logic from main.js!)
  const keys = new Set();
  let mouseDownL = false;
  let mouseDownR = false;
  let prevMouseDownR = false;
  let prevMouseDownL = false;
  let prevSpace = false;
  let jumpKeyLocked = false;
  let leapRmbLocked = false;

  const events = sc.events || [];
  let evIdx = 0;
  let simT = f0.t;
  let simLeaps = 0;
  let simLeapTimes = [];
  let simJumps = 0;
  let simJumpTimes = [];
  let simMeleeCount = 0;
  let simRangedCount = 0;

  // Mirror main.js exact player input driver!
  function stepPlayerInput(dt, oracleYaw, oraclePitch) {{
    // Keep yaw/pitch synced to oracle orientation (so mouse sensitivity differences don't confound movement/combat physics)
    p.yaw = oracleYaw;
    p.pitch = oraclePitch;

    // 1. Slot selection (respecting main.js _selectWeaponSlot blocking lockout!)
    if (keys.has('1')) {{
      if (!(p.blocking || (mouseDownR && world.canUnitRaiseBlock(p)))) {{
        p.activeSlot = 1;
      }}
      keys.delete('1');
    }}
    if (keys.has('2')) {{
      if (sc.slot2WeaponName && !(p.blocking || (mouseDownR && world.canUnitRaiseBlock(p)))) {{
        p.activeSlot = 2;
      }}
      keys.delete('2');
    }}

    // 2. RMB rising edge + per-tick buffered Beast Leap (matching main.js PS_LEAP_LOCKED & game64.so Phys_Walk)
    const rmbEdge = mouseDownR && !prevMouseDownR;
    const rmbRel = !mouseDownR && prevMouseDownR;
    if (!mouseDownR) leapRmbLocked = false;
    if (!keys.has('space')) jumpKeyLocked = false;
    if (rmbRel) {{
      p.blockBrokenUntilRelease = false;
      p.blocking = false;
    }}

    let fwd = 0;
    let strafe = 0;
    if (keys.has('w')) fwd += 1;
    if (keys.has('s')) fwd -= 1;
    if (keys.has('d')) strafe += 1;
    if (keys.has('a')) strafe -= 1;
    const fx = Math.sin(p.yaw);
    const fz = Math.cos(p.yaw);
    const rx = -Math.cos(p.yaw);
    const rz = Math.sin(p.yaw);
    let mvX = fx * fwd + rx * strafe;
    let mvZ = fz * fwd + rz * strafe;
    const mvLen = Math.hypot(mvX, mvZ);
    if (mvLen > 1e-4) {{
      mvX /= mvLen;
      mvZ /= mvLen;
    }}

    if (rmbEdge && !p.dead) {{
      if (world.canUnitRaiseBlock(p)) {{
        p.blocking = true;
        p.interruptWindup = 0;
        if (typeof world.cancelComboRecovery === 'function') world.cancelComboRecovery(p);
        p.sprinting = false;
        p.moveDirX = 0;
        p.moveDirZ = 0;
        p.isMoving = false;
      }} else if (p.activeSlot === 1 && p.faction === 'beast') {{
        const wasGrounded = Boolean(p.onGround);
        const leaped = !leapRmbLocked && world.triggerLeap(p, mvLen > 1e-4 ? mvX : fx, mvLen > 1e-4 ? mvZ : fz);
        if (leaped || wasGrounded) leapRmbLocked = true;
        if (leaped) {{
          simLeaps++;
          simLeapTimes.push(Number(simT.toFixed(4)));
        }} else if (!p.comboExhausted && typeof world.cancelComboRecovery === 'function') {{
          world.cancelComboRecovery(p);
        }}
      }}
    }} else if (mouseDownR && !leapRmbLocked && !p.dead && p.activeSlot === 1 && p.faction === 'beast' && p.onGround && p.stunTimer <= 0 && !p.blocking) {{
      leapRmbLocked = true;
      if (world.triggerLeap(p, mvLen > 1e-4 ? mvX : fx, mvLen > 1e-4 ? mvZ : fz)) {{
        simLeaps++;
        simLeapTimes.push(Number(simT.toFixed(4)));
      }}
    }}

    // Continuous Human RMB block check (matching main.js:5615-5628!)
    const humanBlockingNow = Boolean(mouseDownR && world.canUnitRaiseBlock(p));
    if (humanBlockingNow) {{
      p.blocking = true;
      p.sprinting = false;
      p.moveDirX = 0;
      p.moveDirZ = 0;
      p.isMoving = false;
      // Coast any pre-existing horizontal momentum smoothly via p_groundfriction while blocking (game64.so Phys_Walk)
      if (p.onGround && Math.hypot(p._drxVx || 0, p._drxVz || 0) > 0.02) {{
        world.applyPlayerLocomotionStep(p, 0, 0, 0, dt);
      }}
      if (keys.has('space') && !jumpKeyLocked && p.onGround && p.stunTimer <= 0) {{
        if (world.triggerUnitJump(p, 0, 0)) {{
          jumpKeyLocked = true;
          simJumps++;
          simJumpTimes.push(Number(simT.toFixed(4)));
        }}
      }}
      prevMouseDownR = mouseDownR;
      prevMouseDownL = mouseDownL;
      prevSpace = keys.has('space');
      return;
    }}
    p.blocking = false;

    // 3. Jump (Space) with PS_JUMP_LOCKED matching main.js & game64.so Phys_Walk (0x176138)
    if (keys.has('space') && !jumpKeyLocked && p.onGround && p.stunTimer <= 0 && !p.blocking) {{
      if (world.triggerUnitJump(p, mvLen > 1e-4 ? mvX : 0, mvLen > 1e-4 ? mvZ : 0)) {{
        jumpKeyLocked = true;
        simJumps++;
        simJumpTimes.push(Number(simT.toFixed(4)));
      }}
    }}

    // 4. LMB attack (melee slot 1 or ranged slot 2)
    if (mouseDownL && !p.blocking) {{
      if (p.activeSlot === 1) {{
        if (!prevMouseDownL || !p.activeSwing) {{
          if (world.swingMelee(p, {{ timed: true }})) simMeleeCount++;
        }}
      }} else if (p.activeSlot === 2) {{
        const cosP = Math.cos(p.pitch || 0);
        if (world.fireRanged(p, Math.sin(p.yaw) * cosP, Math.sin(p.pitch || 0), Math.cos(p.yaw) * cosP)) {{
          simRangedCount++;
        }}
      }}
    }}

    // 5. Locomotion & sprint (matching main.js:5710-5813!)
    p.sprintInputHeld = Boolean(keys.has('Shift_L') && fwd > 0 && !p.blocking);
    if (mvLen > 0.01 && !p.blocking) {{
      const deadZonePts = (PHYSICS_PARAMS.p_sprintDeadZone || 1000) / msPerPt;
      const minStaminaToSprint = p.sprinting ? 0.5 : deadZonePts;
      const canSprintNow =
        fwd > 0 &&
        (p.onGround || p.sprinting) &&
        keys.has('Shift_L') &&
        !p.sprintExhausted &&
        p.def?.canSprint !== false &&
        !p.def?.isSiege &&
        p.maxStamina > 0 &&
        p.stamina >= minStaminaToSprint &&
        !p.blocking;
      p.sprinting = Boolean(canSprintNow);

      let mult = 1.0;
      if (fwd < 0) mult *= PHYSICS_PARAMS.p_backwardsSpeed;
      else if (fwd === 0 && strafe !== 0) mult *= PHYSICS_PARAMS.p_strafeSpeed;
      if (p.sprinting) mult *= PHYSICS_PARAMS.p_sprintSpeed;
      if (p.activeSlot === 1 && p.meleeCooldown > 0) mult *= PHYSICS_PARAMS.p_attackingSpeed;
      if (p.activeSlot === 2 && (p.rangedCooldown || 0) > 0) {{
        mult *= PHYSICS_PARAMS.p_attackingSpeed;
      }} else if (p.activeSlot === 2 && p.equippedWeapon && typeof p.equippedWeapon.speedPenalty === 'number') {{
        mult *= p.equippedWeapon.speedPenalty;
      }}

      let baseWalkSpeed = p.speed;
      if (typeof world.getEffectiveWalkSpeed === 'function') {{
        baseWalkSpeed = world.getEffectiveWalkSpeed(p);
      }}
      let effSpeed = baseWalkSpeed * mult;
      if (p.onGround && (p.bhopSpeedBonus || 0) > 0 && fwd >= 0) {{
        const maxBhopSpeed = baseWalkSpeed * (PHYSICS_PARAMS.p_bhopMaxSpeedMult || 1.85);
        effSpeed = Math.max(effSpeed, Math.min(maxBhopSpeed, effSpeed + p.bhopSpeedBonus));
      }}
      p.moveDirX = mvX;
      p.moveDirZ = mvZ;
      p.isMoving = world.applyPlayerLocomotionStep(p, mvX, mvZ, effSpeed, dt);
    }} else {{
      p.sprinting = false;
      p.moveDirX = 0;
      p.moveDirZ = 0;
      if (p.onGround && (Math.hypot(p._drxVx || 0, p._drxVz || 0) > 0.02)) {{
        world.applyPlayerLocomotionStep(p, 0, 0, 0, dt);
      }}
      p.isMoving = false;
    }}

    prevMouseDownR = mouseDownR;
    prevMouseDownL = mouseDownL;
    prevSpace = keys.has('space');
  }}

  const trace = [];
  for (let i = 0; i < frames.length; i++) {{
    const fr = frames[i];
    const targetT = fr.t;
    while (simT < targetT - 1e-6) {{
      const nextT = Math.min(targetT, simT + FIXED_DT);
      const dt = Math.max(1e-5, nextT - simT);
      while (evIdx < events.length && events[evIdx].t <= simT + 1e-6) {{
        const ev = events[evIdx++];
        if (ev.kind === 'key') {{
          if (ev.val) keys.add(String(ev.arg));
          else keys.delete(String(ev.arg));
        }} else if (ev.kind === 'btn') {{
          if (Number(ev.arg) === 1) mouseDownL = Boolean(ev.val);
          if (Number(ev.arg) === 3) mouseDownR = Boolean(ev.val);
        }}
      }}
      const prevX = p.x, prevY = p.y, prevZ = p.z;
      stepPlayerInput(dt, fr.yaw, fr.pitch);
      world.update(dt);
      p._lastVx = (p.x - prevX) / dt;
      p._lastVy = (p.y - prevY) / dt;
      p._lastVz = (p.z - prevZ) / dt;
      simT = nextT;
    }}
    trace.push({{
      t: fr.t,
      x: Number(p.x.toFixed(4)),
      y: Number(p.y.toFixed(4)),
      z: Number(p.z.toFixed(4)),
      vx: Number((p._lastVx || 0).toFixed(3)),
      vy: p.onGround ? 0 : Number((p._lastVy || 0).toFixed(3)),
      vz: Number((p._lastVz || 0).toFixed(3)),
      staminaMs: Math.round((p.stamina || 0) * msPerPt),
      maxStaminaMs: Math.round((p.maxStamina || 100) * msPerPt),
      hp: Math.round(p.hp || 0),
      mana: Math.round(p.mana ?? 0),
      maxMana: Math.round(p.maxMana ?? 0),
      slot: p.activeSlot || 1,
      blocking: Boolean(p.blocking),
      onGround: Boolean(p.onGround),
      sprinting: Boolean(p.sprinting),
      leaping: Boolean((p.leapTimer || 0) > 0 || p.hasLeapedInAir),
      animFamily: canonicalClientFamily(p),
    }});
  }}

  results.push({{
    name: sc.name,
    simLeaps,
    simLeapTimes,
    simJumps,
    simJumpTimes,
    simMeleeCount,
    simRangedCount,
    trace,
  }});
}}

print(JSON.stringify(results));
"""


def _analyze_scenario(sc: dict[str, Any], sim: dict[str, Any]) -> dict[str, Any]:
    o_frames = sc["frames"]
    c_trace = sim.get("trace") or []
    n = min(len(o_frames), len(c_trace))
    if n < 2:
        return {"name": sc["name"], "error": "empty trace"}

    sq_xz = 0.0
    sq_y = 0.0
    sq_vel = 0.0
    abs_stam_pct = 0.0
    abs_hp = 0.0
    abs_mana = 0.0
    anim_hits = 0
    block_hits = 0
    ground_hits = 0
    o_mana_vals = [int(f.get("mana") or 0) for f in o_frames[:n]]
    o_mana_span = (max(o_mana_vals) - min(o_mana_vals)) if o_mana_vals else 0

    t_div = None
    t_div_reason = "none"
    max_xz_err = 0.0
    max_y_err = 0.0

    for i in range(n):
        o = o_frames[i]
        c = c_trace[i]
        dx = c["x"] - o["x"]
        dz = c["z"] - o["z"]
        dy = c["y"] - o["y"]
        xz_e = math.hypot(dx, dz)
        y_e = abs(dy)
        max_xz_err = max(max_xz_err, xz_e)
        max_y_err = max(max_y_err, y_e)
        sq_xz += xz_e * xz_e
        sq_y += dy * dy

        dvx = c["vx"] - o["vx_mps"]
        dvy = c["vy"] - o["vy_mps"]
        dvz = c["vz"] - o["vz_mps"]
        sq_vel += dvx * dvx + dvy * dvy + dvz * dvz

        max_s = max(1.0, float(o["maxStamina"] or 5000))
        s_err_pct = abs(c["staminaMs"] - o["stamina"]) / max_s * 100.0
        abs_stam_pct += s_err_pct
        abs_hp += abs(c["hp"] - o["hp"])
        m_err = abs(int(c.get("mana") or 0) - int(o.get("mana") or 0))
        abs_mana += m_err

        if c["animFamily"] == o["animFamily"]:
            anim_hits += 1
        if c["blocking"] == o["blocking"]:
            block_hits += 1
        if c["onGround"] == o["onGround"]:
            ground_hits += 1

        if t_div is None and i > 0:
            if c["blocking"] != o["blocking"] and o["t"] > 0.3:
                t_div = o["t"]
                t_div_reason = f"block_mismatch(client={c['blocking']},oracle={o['blocking']})"
            elif xz_e > 0.35:
                t_div = o["t"]
                t_div_reason = f"xz_pos_err({xz_e:.2f}m, client_v={math.hypot(c['vx'],c['vz']):.2f}, oracle_v={math.hypot(o['vx_mps'],o['vz_mps']):.2f})"
            elif y_e > 0.25:
                t_div = o["t"]
                t_div_reason = f"y_pos_err({y_e:.2f}m, client_gnd={c['onGround']}, oracle_gnd={o['onGround']})"
            elif s_err_pct > 6.0:
                t_div = o["t"]
                t_div_reason = f"stamina_err({s_err_pct:.1f}%, client={c['staminaMs']}, oracle={o['stamina']})"
            elif o_mana_span >= 5 and m_err >= 8:
                t_div = o["t"]
                t_div_reason = f"mana_err({m_err}, client={c.get('mana')}, oracle={o.get('mana')})"

    xz_rmse = math.sqrt(sq_xz / n)
    y_rmse = math.sqrt(sq_y / n)
    vel_rmse = math.sqrt(sq_vel / n)
    stam_mae_pct = abs_stam_pct / n
    hp_mae = abs_hp / n
    mana_mae = abs_mana / n
    anim_match = anim_hits / n
    block_match = block_hits / n
    ground_match = ground_hits / n

    extras: dict[str, Any] = {}

    # Special diagnostics for Human Block Expiry & Prohibited-Action Matrix
    if "block" in sc["name"] or "human_savage" in sc["name"]:
        # Find first block start and expiry in Phase A (t in [0.4, 2.5] or [3.5, 5.8])
        win_lo, win_hi = (0.4, 2.5) if "block" in sc["name"] else (3.5, 5.8)
        def _block_window(seq, key_block="blocking", key_x="x", key_z="z"):
            t_start = None
            t_end = None
            t_move_after = None
            x_at_start = None
            z_at_start = None
            moved_during = 0.0
            for f in seq:
                if f["t"] < win_lo or f["t"] > win_hi:
                    continue
                if f[key_block]:
                    if t_start is None:
                        t_start = f["t"]
                        x_at_start, z_at_start = f[key_x], f[key_z]
                    else:
                        moved_during = max(moved_during, math.hypot(f[key_x] - x_at_start, f[key_z] - z_at_start))
                elif t_start is not None and t_end is None:
                    t_end = f["t"]
                if t_end is not None and t_move_after is None:
                    if math.hypot(f[key_x] - x_at_start, f[key_z] - z_at_start) > 0.15:
                        t_move_after = f["t"]
            dur_ms = round((t_end - t_start) * 1000.0, 1) if (t_start is not None and t_end is not None) else None
            recov_ms = round((t_move_after - t_end) * 1000.0, 1) if (t_end is not None and t_move_after is not None) else None
            return {"t_start": t_start, "t_end": t_end, "dur_ms": dur_ms, "moved_during_m": round(moved_during, 3), "post_block_move_ms": recov_ms}

        ob = _block_window(o_frames)
        cb = _block_window(c_trace)
        extras["oracle_block"] = ob
        extras["client_block"] = cb
        if ob["dur_ms"] is not None:
            c_dur = cb["dur_ms"] if cb["dur_ms"] is not None else (win_hi - (cb["t_start"] or win_lo)) * 1000.0
            extras["block_expiry_err_ms"] = round(abs(c_dur - ob["dur_ms"]), 1)

        # Prohibited-Action Matrix on human_block_expiry_lockouts (Phases B1..B4)
        if "block_expiry_lockouts" in sc["name"]:
            probes = [
                ("B1_sprint_blocked", 3.15, 3.55, lambda f: f["animFamily"] != "sprint" and not f.get("sprinting", False)),
                ("B2_jump_blocked", 4.45, 4.85, lambda f: f["onGround"]),
                ("B3_melee_blocked", 5.75, 6.15, lambda f: f["animFamily"] != "melee"),
                ("B4_slot2_blocked", 7.05, 7.45, lambda f: f["slot"] == 1 and f["animFamily"] != "ranged"),
            ]
            matrix = {}
            matches = 0
            for pname, t0, t1, pred in probes:
                o_win = [f for f in o_frames if t0 <= f["t"] <= t1]
                c_win = [f for f in c_trace if t0 <= f["t"] <= t1]
                o_prohib = all(pred(f) for f in o_win) if o_win else True
                c_prohib = all(pred(f) for f in c_win) if c_win else True
                ok = (o_prohib == c_prohib)
                if ok:
                    matches += 1
                matrix[pname] = {"oracle_prohibited": o_prohib, "client_prohibited": c_prohib, "match": ok}
            extras["prohibited_matrix"] = matrix
            extras["prohibited_match_pct"] = round(100.0 * matches / len(probes), 1)

    # Special diagnostics for Beast Leap & Leap->Jump->Leap Chaining
    if "beast" in sc["name"]:
        # Count oracle leaps via stamina drops of ~1400..1800ms OR airborne transition with vel_z jump
        o_leap_times = []
        o_jump_times = []
        o_max_jump_hspd = 0.0
        c_max_jump_hspd = 0.0
        for i in range(1, n):
            ds = o_frames[i - 1]["stamina"] - o_frames[i]["stamina"]
            if ds >= 1100 and (not o_leap_times or o_frames[i]["t"] - o_leap_times[-1] > 0.25):
                o_leap_times.append(o_frames[i]["t"])
            if o_frames[i]["vy_mps"] > 3.5 and o_frames[i - 1]["vy_mps"] <= 3.5:
                if not o_jump_times or o_frames[i]["t"] - o_jump_times[-1] > 0.35:
                    o_jump_times.append(o_frames[i]["t"])
            if o_frames[i]["y"] > 0.35:
                o_max_jump_hspd = max(o_max_jump_hspd, math.hypot(o_frames[i]["vx_mps"], o_frames[i]["vz_mps"]))
            if c_trace[i]["y"] > 0.35:
                c_max_jump_hspd = max(c_max_jump_hspd, math.hypot(c_trace[i]["vx"], c_trace[i]["vz"]))
        c_leap_times = sim.get("simLeapTimes") or []
        c_jump_times = sim.get("simJumpTimes") or []
        extras["oracle_leaps"] = len(o_leap_times)
        extras["client_leaps"] = len(c_leap_times)
        extras["oracle_leap_times"] = o_leap_times
        extras["client_leap_times"] = c_leap_times
        extras["leap_count_diff"] = abs(len(c_leap_times) - len(o_leap_times))
        if o_jump_times or c_jump_times:
            extras["oracle_jumps"] = len(o_jump_times)
            extras["client_jumps"] = len(c_jump_times)
            extras["oracle_jump_times"] = o_jump_times
            extras["client_jump_times"] = c_jump_times
            extras["oracle_max_jump_hspd_mps"] = round(o_max_jump_hspd, 2)
            extras["client_max_jump_hspd_mps"] = round(c_max_jump_hspd, 2)

    if o_mana_span >= 5 or "mana" in sc["name"]:
        extras["mana_mae"] = round(mana_mae, 2)
        extras["oracle_mana_min"] = min(o_mana_vals) if o_mana_vals else 0
        extras["oracle_mana_end"] = o_mana_vals[-1] if o_mana_vals else 0
        extras["client_mana_min"] = min(int(c.get("mana") or 0) for c in c_trace[:n])
        extras["client_mana_end"] = int(c_trace[n - 1].get("mana") or 0)

    # Composite Loop B score (0..1)
    s_xz = math.exp(-xz_rmse / 4.0)
    s_y = math.exp(-y_rmse / 0.8)
    s_vel = math.exp(-vel_rmse / 3.0)
    s_stam = max(0.0, 1.0 - stam_mae_pct / 40.0)
    s_state = 0.5 * anim_match + 0.25 * block_match + 0.25 * ground_match
    if o_mana_span >= 5 or "mana" in sc["name"]:
        s_mana = max(0.0, 1.0 - mana_mae / 25.0)
        composite = round(0.18 * s_xz + 0.10 * s_y + 0.12 * s_vel + 0.12 * s_stam + 0.13 * s_state + 0.35 * s_mana, 4)
    else:
        composite = round(0.28 * s_xz + 0.14 * s_y + 0.20 * s_vel + 0.18 * s_stam + 0.20 * s_state, 4)

    return {
        "name": sc["name"],
        "map": sc["map"],
        "spawn_verified": bool(sc.get("spawn_verified")),
        "initial_status": int(sc.get("initial_status") or 0),
        "oracle_max_disp_m": float(sc.get("oracle_max_disp_m") or 0.0),
        "frames": n,
        "duration": sc["duration"],
        "t_offset": sc["t_offset"],
        "xz_rmse_m": round(xz_rmse, 3),
        "max_xz_err_m": round(max_xz_err, 3),
        "y_rmse_m": round(y_rmse, 3),
        "vel_rmse_mps": round(vel_rmse, 3),
        "stamina_mae_pct": round(stam_mae_pct, 2),
        "hp_mae": round(hp_mae, 2),
        "mana_mae": round(mana_mae, 2),
        "anim_match": round(anim_match, 4),
        "block_match": round(block_match, 4),
        "ground_match": round(ground_match, 4),
        "t_div_s": t_div,
        "t_div_reason": t_div_reason,
        "composite_loopb": composite,
        "cvars": sc["cvars"],
        "extras": extras,
    }


def run_eval(scenarios_filter: list[str] | None = None, out_json: Path | None = None) -> dict[str, Any]:
    t0 = time.time()
    meta_files = sorted(DEMOS_DIR.glob("loopb_*.inputs.json"))
    if scenarios_filter:
        want = set(scenarios_filter)
        meta_files = [p for p in meta_files if p.name.replace("loopb_", "").replace(".inputs.json", "") in want]
    if not meta_files:
        raise SystemExit(f"No Loop B scenarios found in {DEMOS_DIR}")

    scenarios = []
    maps_cache: dict[str, Any] = {}
    for mf in meta_files:
        meta = json.loads(mf.read_text())
        dp = DEMOS_DIR / f"loopb_{meta['name']}.demo"
        if not dp.exists():
            continue
        sc = _extract_oracle_frames(dp, meta)
        scenarios.append(sc)
        if sc["map"] not in maps_cache:
            maps_cache[sc["map"]] = server.fetch_and_parse_drx_map(sc["map"])

    bundle = {
        "paramsPath": str(ASSETS_DIR / "params.json"),
        "maps": maps_cache,
        "scenarios": scenarios,
    }

    with tempfile.TemporaryDirectory(prefix="loopb_eval_") as tmpd:
        bpath = Path(tmpd) / "bundle.json"
        spath = Path(tmpd) / "driver.mjs"
        bpath.write_text(json.dumps(bundle))
        spath.write_text(_build_jsc_driver_script(str(bpath)))
        proc = subprocess.run([JSC_BIN, "-m", str(spath)], capture_output=True, text=True, check=True)
        raw = proc.stdout
        jsc_stderr_lines = [ln.strip() for ln in (proc.stderr or "").splitlines() if ln.strip()]
        sim_results = json.loads(raw.strip().splitlines()[-1])

    sim_by_name = {r["name"]: r for r in sim_results}
    reports = []
    for sc in scenarios:
        reports.append(_analyze_scenario(sc, sim_by_name.get(sc["name"], {})))

    core_reports = [r for r in reports if r["name"] in CORE_NAMES and "error" not in r]
    heldout_reports = [r for r in reports if r["name"].startswith("heldout_") and "error" not in r]
    specialized_reports = [r for r in reports if r["name"] in SPECIALIZED_NAMES and "error" not in r]

    def _agg(rs: list[dict[str, Any]]) -> dict[str, Any]:
        if not rs:
            return {}
        return {
            "count": len(rs),
            "spawn_verified_all": all(bool(r.get("spawn_verified")) for r in rs),
            "mean_composite_loopb": round(sum(r["composite_loopb"] for r in rs) / len(rs), 4),
            "mean_xz_rmse_m": round(sum(r["xz_rmse_m"] for r in rs) / len(rs), 3),
            "mean_y_rmse_m": round(sum(r["y_rmse_m"] for r in rs) / len(rs), 3),
            "mean_vel_rmse_mps": round(sum(r["vel_rmse_mps"] for r in rs) / len(rs), 3),
            "mean_stamina_mae_pct": round(sum(r["stamina_mae_pct"] for r in rs) / len(rs), 2),
            "mean_anim_match": round(sum(r["anim_match"] for r in rs) / len(rs), 4),
            "mean_block_match": round(sum(r["block_match"] for r in rs) / len(rs), 4),
        }

    summary = {
        "wall_sec": round(time.time() - t0, 2),
        "spawn_verified_count": sum(1 for r in reports if r.get("spawn_verified")),
        "total_scenarios": len(reports),
        "jsc_stderr_lines": jsc_stderr_lines,
        "core": _agg(core_reports),
        "heldout": _agg(heldout_reports),
        "specialized": _agg(specialized_reports),
        "all": _agg(core_reports + heldout_reports + specialized_reports),
        "scenarios": reports,
    }
    if out_json:
        out_json.parent.mkdir(parents=True, exist_ok=True)
        out_json.write_text(json.dumps(summary, indent=2))
    return summary


def main() -> int:
    ap = argparse.ArgumentParser(description="Evaluate Loop B closed-loop input trajectory parity")
    ap.add_argument("--scenarios", nargs="*", default=None)
    ap.add_argument("--out", type=Path, default=None)
    args = ap.parse_args()

    res = run_eval(args.scenarios, args.out)
    print(
        f"\n=== LOOP B INPUT-REPLAY DIFFERENTIAL PARITY ({res['wall_sec']}s | "
        f"spawn_gate={res['spawn_verified_count']}/{res['total_scenarios']} status=4 | "
        f"jsc_stderr={len(res['jsc_stderr_lines'])}) ==="
    )
    if res["jsc_stderr_lines"]:
        print("  [JSC STDERR WARNINGS]:", res["jsc_stderr_lines"][:10])
    for r in res["scenarios"]:
        if "error" in r:
            print(f"  {r['name']:28s} ERROR: {r['error']}")
            continue
        print(
            f"  {r['name']:28s} [spawn=OK(s={r['initial_status']},disp={r['oracle_max_disp_m']:4.1f}m)] "
            f"score={r['composite_loopb']:.4f} | "
            f"xz={r['xz_rmse_m']:5.2f}m y={r['y_rmse_m']:4.2f}m vel={r['vel_rmse_mps']:4.2f}m/s "
            f"stam={r['stamina_mae_pct']:5.1f}% anim={r['anim_match']:.3f} blk={r['block_match']:.3f} | "
            f"t_div={r['t_div_s']}s ({r['t_div_reason']})"
        )
        ex = r.get("extras") or {}
        if "oracle_block" in ex:
            ob, cb = ex["oracle_block"], ex["client_block"]
            print(
                f"     [BLOCK] oracle: dur={ob['dur_ms']}ms moved_during={ob['moved_during_m']}m post_move={ob['post_block_move_ms']}ms | "
                f"client: dur={cb['dur_ms']}ms moved_during={cb['moved_during_m']}m post_move={cb['post_block_move_ms']}ms"
            )
        if "prohibited_match_pct" in ex:
            print(f"     [PROHIBITED MATRIX] {ex['prohibited_match_pct']}%: { {k: (v['oracle_prohibited'], v['client_prohibited']) for k, v in ex['prohibited_matrix'].items()} }")
        if "oracle_leaps" in ex:
            print(f"     [LEAPS] oracle={ex['oracle_leaps']} {ex['oracle_leap_times']} | client={ex['client_leaps']} {ex['client_leap_times']}")
        if "oracle_jumps" in ex:
            print(
                f"     [JUMPS] oracle={ex['oracle_jumps']} (maxHspd={ex['oracle_max_jump_hspd_mps']}m/s) {ex['oracle_jump_times']} | "
                f"client={ex['client_jumps']} (maxHspd={ex['client_max_jump_hspd_mps']}m/s) {ex['client_jump_times']}"
            )
        if "mana_mae" in ex:
            print(
                f"     [MANA] mae={ex['mana_mae']:.2f} | "
                f"oracle(min={ex['oracle_mana_min']}, end={ex['oracle_mana_end']}) | "
                f"client(min={ex['client_mana_min']}, end={ex['client_mana_end']})"
            )
    print("CORE AGG:       ", res["core"])
    print("HELDOUT AGG:    ", res["heldout"])
    if res.get("specialized"):
        print("SPECIALIZED AGG:", res["specialized"])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
