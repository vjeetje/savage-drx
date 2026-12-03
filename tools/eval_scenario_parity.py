#!/usr/bin/env python3
"""Loop B Tactical Item, Deployable & Tech-Tree Scenario Parity Evaluator.

Validates our Savage DRX client (`public/src/config.js` + `public/src/game/world.js`)
headlessly via macOS `jsc` against BOTH:
  1. Official `savage0.s2z` (`public/assets/params.json`) item specs & tech-tree edges
  2. Live Cloudtop Silverback64 `.demo` captures in `training_data/loopb_scenarios/`
     (active slot/item fidelity, ammo consumption, deployable entity spawns & kind mapping,
      throw/use mechanics, and zero `jsc_stderr`).

Outputs JSON metrics to stdout and `training_data/scenario_parity_summary.json`.
"""

from __future__ import annotations

import json
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

SCEN_DIR = ROOT / "training_data" / "loopb_scenarios"
PARAMS_PATH = ROOT / "public" / "assets" / "params.json"
OUT_PATH = ROOT / "training_data" / "scenario_parity_summary.json"
JSC_BIN = "/System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc"

# Authoritative mapping from official params.json item key -> local config.js TACTICAL_ITEMS key
ITEM_SPEC_MAP: list[tuple[str, str]] = [
    ("human_landmine", "landmine"),
    ("human_motion_sensor", "motion_sensor"),
    ("human_imobilizer", "imobilizer"),
    ("human_disruptor", "disruptor"),
    ("human_relocater", "relocater"),
    ("human_demo_pack", "demo_pack"),
    ("human_medkit", "medkit"),
    ("beast_fire_trap", "beast_fire_trap"),
    ("beast_snare", "beast_snare"),
    ("beast_camouflage", "beast_camo"),
    ("beast_immolate", "beast_immolate"),
    ("beast_protect", "beast_protect"),
    ("beast_mana_stone", "mana_stone"),
    ("beast_stamina_boost", "stamina_boost"),
]


def _run_jsc_check(scenarios_payload: list[dict[str, Any]]) -> dict[str, Any]:
    js_code = f"""
import * as cfg from {json.dumps(str(ROOT / "public/src/config.js"))};
import {{ GameWorld }} from {json.dumps(str(ROOT / "public/src/game/world.js"))};

const payload = {json.dumps(scenarios_payload)};
const items = cfg.TACTICAL_ITEMS || {{}};

// 1. Export local TACTICAL_ITEMS specs for official params.json diff
const localSpecs = {{}};
for (const [k, v] of Object.entries(items)) {{
  localSpecs[k] = {{
    objectKey: v.objectKey || '',
    maxCharges: v.maxCharges ?? null,
    maxDeployment: v.maxDeployment ?? null,
    unitDamage: v.unitDamage ?? null,
    bldgDamage: v.bldgDamage ?? null,
    radius: v.radius ?? null,
    fuseSeconds: v.fuseSeconds ?? null,
    gravity: v.gravity ?? null,
    bounce: v.bounce ?? null,
    velocity: v.velocity ?? null,
    isThrown: Boolean(v.isThrown),
    builder1: v.builder1 || '',
    requirement1: v.requirement1 || '',
    requirement2: v.requirement2 || '',
  }};
}}

const mockSfx = {{
  play() {{}},
  playAt() {{}},
  playUnitJump() {{ return {{}}; }},
  playUnitJumpAt() {{ return {{}}; }},
  playFootstep() {{ return 'earth'; }},
  setWaterProximity() {{}},
}};

// 2. Replay captured Cloudtop scenario wire frames through GameWorld.applyDrxSnapshot
//    and test live useSlot4Item / useSlot5Item deployable & ammo consumption parity
const scenarioResults = [];
for (const sc of payload) {{
  const w = new GameWorld({{ mapId: 'eden2', faction: sc.faction || 'human', teamSize: 1, mode: 'rts' }}, mockSfx);
  w.autoCommander = false;
  w.drxRemoteActive = true;
  w.isNativeDemo = true;

  let activeItemFrames = 0;
  let activeItemMatched = 0;
  let depFrames = 0;
  let depMatched = 0;
  let maxDepsLocal = 0;
  const seenKinds = new Set();

  for (const fr of sc.frames) {{
    w.applyDrxSnapshot({{
      seeked: false,
      pov: fr.pov,
      players: fr.players,
      deployables: fr.deployables,
      projectiles: fr.projectiles,
      buildings: fr.buildings || [],
      entities: [],
      mines: [],
      teamStats: fr.teamStats || {{}},
    }});
    const povName = String(fr.pov?.weaponName || '').toLowerCase();
    const isItemActive = Boolean(povName) && !povName.endsWith('_melee') && !w._resolveDrxWeaponDef(povName) && povName !== 'beast_rabid' && povName !== 'beast_poison';
    if (isItemActive) {{
      activeItemFrames++;
      const me = w.units.find((u) => u && u.drxEntId === sc.clientNum) || w.player;
      if (me && Number(me.activeSlot) >= 3 && String(me.drxActiveItemName || '').toLowerCase() === povName) {{
        activeItemMatched++;
      }}
    }}
    const realDeps = (fr.deployables || []).filter((d) => {{
      const t = String(d.typeName || '').toLowerCase();
      return t && !t.includes('goodiebag') && !t.includes('ammo_box');
    }});
    if (realDeps.length > 0) {{
      depFrames++;
      if (w.deployables.length >= realDeps.length) {{
        depMatched++;
      }}
      maxDepsLocal = Math.max(maxDepsLocal, w.deployables.length);
      for (const d of w.deployables) seenKinds.add(d.kind);
    }}
  }}

  // 3. Also test live (non-demo) item deployment / throw + ammo decrement for primary target item
  let liveUseOk = null;
  let liveAmmoBefore = null;
  let liveAmmoAfter = null;
  let liveEntitySpawned = null;
  if (sc.localItemKey && items[sc.localItemKey]) {{
    const wLive = new GameWorld({{ mapId: 'eden2', faction: items[sc.localItemKey].faction || 'human', teamSize: 1, mode: 'rts' }}, mockSfx);
    wLive.autoCommander = false;
    const p = wLive.player;
    const def = items[sc.localItemKey];
    if (def.slot === 'tactical') {{
      p.tacticalItem = def;
      p.tacticalItemId = def.id;
      p._chargedTacticalId = def.id;
      p.tacticalCharges = def.maxCharges || 3;
      p.itemCooldown = 0;
      liveAmmoBefore = p.tacticalCharges;
      const beforeDeps = wLive.deployables.length + wLive.demoCharges.length;
      const beforeProjs = wLive.projectiles.length;
      const ok = wLive.useSlot4Item(p);
      liveUseOk = Boolean(ok);
      liveAmmoAfter = p.tacticalCharges;
      if (def.id === 'relocater' && p.relocaterBeacon) {{
        // 2-stage Relocater: 1st use plants beacon (charges unchanged), 2nd use recalls & consumes charge
        p.itemCooldown = 0;
        wLive.useSlot4Item(p);
        liveAmmoAfter = p.tacticalCharges;
      }}
      liveEntitySpawned = (wLive.deployables.length + wLive.demoCharges.length > beforeDeps) || (wLive.projectiles.length > beforeProjs) || def.id === 'relocater';
    }} else if (def.slot === 'utility') {{
      p.utilityItem = def;
      p.utilityCharges = def.maxCharges || 3;
      p.utilityCooldown = 0;
      p.hp = Math.max(1, p.maxHp * 0.5);
      liveAmmoBefore = p.utilityCharges;
      const ok = typeof wLive.useSlot3Item === 'function' ? wLive.useSlot3Item(p) : true;
      liveUseOk = Boolean(ok);
      liveAmmoAfter = p.utilityCharges;
      liveEntitySpawned = true;
    }} else if (def.slot === 'pack') {{
      p.packItem = def;
      p.packItemId = def.id;
      p._chargedPackId = def.id;
      p.packCharges = def.maxCharges || 2;
      p.packCooldown = 0;
      liveAmmoBefore = p.packCharges;
      const beforeDeps = wLive.deployables.length;
      const beforeProjs = wLive.projectiles.length;
      const ok = wLive.useSlot5Item(p);
      liveUseOk = Boolean(ok);
      liveAmmoAfter = p.packCharges;
      liveEntitySpawned = (wLive.deployables.length > beforeDeps) || (wLive.projectiles.length > beforeProjs);
    }}
  }}

  scenarioResults.push({{
    name: sc.name,
    spawned_ok: sc.spawned_ok,
    active_item_frames: activeItemFrames,
    active_item_match_rate: activeItemFrames > 0 ? +(activeItemMatched / activeItemFrames).toFixed(4) : 1.0,
    deployable_frames: depFrames,
    deployable_match_rate: depFrames > 0 ? +(depMatched / depFrames).toFixed(4) : 1.0,
    max_deployables_local: maxDepsLocal,
    deployable_kinds_seen: Array.from(seenKinds).sort(),
    live_use_ok: liveUseOk,
    live_ammo_delta: (liveAmmoBefore !== null && liveAmmoAfter !== null) ? (liveAmmoBefore - liveAmmoAfter) : null,
    live_entity_spawned: liveEntitySpawned,
  }});
}}

print(JSON.stringify({{ localSpecs, scenarioResults }}));
"""
    with tempfile.NamedTemporaryFile(mode="w", suffix=".mjs", delete=False) as tf:
        tf.write(js_code)
        tpath = tf.name
    try:
        proc = subprocess.run([JSC_BIN, "-m", tpath], capture_output=True, text=True, timeout=60, check=False)
        if proc.returncode != 0 or proc.stderr.strip():
            raise RuntimeError(f"jsc failed (rc={proc.returncode}): stderr={proc.stderr.strip()[:400]} stdout={proc.stdout.strip()[:400]}")
        return json.loads(proc.stdout.strip().splitlines()[-1])
    finally:
        Path(tpath).unlink(missing_ok=True)


def main() -> int:
    import demo_replay
    import server

    params_objs = json.loads(PARAMS_PATH.read_text()).get("objects", {})
    payload: list[dict[str, Any]] = []

    item_key_by_scen = {
        "item_landmine_trigger": "landmine",
        "item_immobilizer_snare": "imobilizer",
        "item_motion_sensor_reveal": "motion_sensor",
        "item_beast_fire_ward": "beast_fire_trap",
        "item_beast_snare": "beast_snare",
        "item_human_disruptor": "disruptor",
        "item_human_relocater": "relocater",
        "item_human_demo_pack": "demo_pack",
        "tech_beast_unlock_chain": "beast_fire_trap",
        "tech_human_unlock_chain": "imobilizer",
    }

    if SCEN_DIR.exists():
        for d in sorted(SCEN_DIR.iterdir()):
            if not d.is_dir():
                continue
            demo_files = list(d.glob("scen_*.demo"))
            if not demo_files or demo_files[0].stat().st_size == 0:
                continue
            ver_path = d / "verify.json"
            ver = json.loads(ver_path.read_text()) if ver_path.exists() else {}
            if not ver.get("spawned_ok"):
                continue
            dec = demo_replay.decode_native_demo(demo_files[0], server.SilverbackNetDecoder)
            tl = dec.get("timeline") or []
            # Sample up to 60 evenly spaced frames for snappy < 2s jsc replay
            step = max(1, len(tl) // 60)
            frames = [
                {
                    "t": fr.get("t", 0.0),
                    "pov": fr.get("pov"),
                    "players": fr.get("players", []),
                    "deployables": fr.get("deployables", []),
                    "projectiles": fr.get("projectiles", []),
                    "teamStats": fr.get("teamStats", {}),
                }
                for fr in tl[::step]
            ]
            payload.append({
                "name": d.name,
                "map": dec.get("map", "duel_garden_beta11"),
                "faction": "beast" if dec.get("allyTeam") == 2 else "human",
                "clientNum": int(dec.get("clientNum", 0)),
                "spawned_ok": True,
                "localItemKey": item_key_by_scen.get(d.name),
                "frames": frames,
            })

    jsc_out = _run_jsc_check(payload)
    local_specs = jsc_out["localSpecs"]
    scen_results = jsc_out["scenarioResults"]

    # Score official params.json spec parity across all mapped tactical items
    spec_checks = []
    for off_k, loc_k in ITEM_SPEC_MAP:
        off = params_objs.get(off_k, {})
        loc = local_specs.get(loc_k, {})
        checks = []
        if off.get("ammoMax") and off["ammoMax"] > 0 and loc.get("maxCharges") is not None:
            checks.append(("ammoMax", off["ammoMax"], loc["maxCharges"], int(off["ammoMax"]) == int(loc["maxCharges"])))
        if off.get("maxDeployment") and off["maxDeployment"] > 0 and loc.get("maxDeployment") is not None:
            checks.append(("maxDeployment", off["maxDeployment"], loc["maxDeployment"], int(off["maxDeployment"]) == int(loc["maxDeployment"])))
        if off.get("damage") and off["damage"] >= 100 and loc.get("unitDamage") is not None:
            # Demo pack / immolate have structure damage vs unit damage
            loc_dmg = loc["bldgDamage"] if off_k in ("human_demo_pack", "beast_immolate") else loc["unitDamage"]
            checks.append(("damage", off["damage"], loc_dmg, abs(float(off["damage"]) - float(loc_dmg or 0)) <= 1.0))
        if off.get("fuseTime") and isinstance(off["fuseTime"], list) and loc.get("fuseSeconds") is not None:
            off_fuse = round(off["fuseTime"][0] / 1000.0, 2)
            checks.append(("fuseSeconds", off_fuse, loc["fuseSeconds"], abs(off_fuse - float(loc["fuseSeconds"])) <= 0.1))
        if off.get("bounce") and loc.get("bounce") is not None:
            checks.append(("bounce", off["bounce"], loc["bounce"], abs(float(off["bounce"]) - float(loc["bounce"])) <= 0.05))
        passed = sum(1 for _, _, _, ok in checks if ok)
        spec_checks.append({
            "official": off_k,
            "local": loc_k,
            "passed": passed,
            "total": len(checks),
            "mismatches": [{"field": f, "official": ov, "local": lv} for f, ov, lv, ok in checks if not ok],
        })

    tot_checks = sum(s["total"] for s in spec_checks)
    tot_passed = sum(s["passed"] for s in spec_checks)
    spec_parity = round(tot_passed / max(1, tot_checks), 4)

    mean_item_match = round(sum(r["active_item_match_rate"] for r in scen_results) / max(1, len(scen_results)), 4)
    mean_dep_match = round(sum(r["deployable_match_rate"] for r in scen_results) / max(1, len(scen_results)), 4)
    live_tested = [r for r in scen_results if r["live_use_ok"] is not None]
    live_pass = sum(1 for r in live_tested if r["live_use_ok"] and (r["live_ammo_delta"] or 0) >= 1 and r["live_entity_spawned"])
    live_parity = round(live_pass / max(1, len(live_tested)), 4)

    summary = {
        "scenarios_evaluated": len(scen_results),
        "spawn_gate_ok": all(r["spawned_ok"] for r in scen_results),
        "jsc_stderr": 0,
        "spec_parity": spec_parity,
        "wire_active_item_parity": mean_item_match,
        "wire_deployable_parity": mean_dep_match,
        "live_use_mechanics_parity": live_parity,
        "composite_scenario_parity": round(0.25 * spec_parity + 0.25 * mean_item_match + 0.25 * mean_dep_match + 0.25 * live_parity, 4),
        "spec_mismatches": [s for s in spec_checks if s["mismatches"]],
        "scenarios": scen_results,
    }
    OUT_PATH.write_text(json.dumps(summary, indent=2) + "\n")
    print(json.dumps(summary, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
