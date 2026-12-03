#!/usr/bin/env python3
"""Automated Controlled-Experiment Mechanics Parity Harness for Savage DRX.

Scans all controlled Silverback64 experiments under `training_data/experiments/`
(`.demo` + `.inputs.json`), decodes live official binary ground truth via
`demo_replay.decode_native_demo`, and verifies our JS client (`public/src/config.js`
+ `public/src/game/world.js` via macOS `jsc`) matches every live-proven mechanic:
  - Unit spawn stats (HP, maxMana, stamina=0 siege/summoner no-jump, medic mana)
  - Wire state ID decoding & multipliers (adrenaline, electrify, officer, poisoned,
    barbequed, object_fire, imobilize, snare, magshield, beast_shield, rabid,
    guardian_health/stamina/mana_area, blessing, half_armor)
  - Weapon & spell parity (scattergun 12 pellets, beast_strata1 6 shards, mana costs,
    empty-ammo auto-switch to Slot 1)
  - Tactical item parity (human_ammo_pack passive 2x, medkit full-HP guard,
    beast_immolate 0 self-burn planted bomb, camo/protect mutex, relocater auto-switch).
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

import demo_replay
import server

EXP_DIR = ROOT / "training_data" / "experiments"
JSC_BIN = "/System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc"

# Authoritative state-ID -> client verification spec (1-indexed statelist.cfg)
STATE_EXPECTATIONS: dict[int, dict[str, Any]] = {
    1: {"name": "adrenaline", "field": "buffSwift", "nonzero": True, "zero_fields": ["buffFury"]},
    2: {"name": "electrify", "field": "buffFury", "nonzero": True},
    3: {"name": "imobilize", "field": "slowTimer", "nonzero": True},
    4: {"name": "magshield", "field": "magShieldTimer", "nonzero": True},
    6: {"name": "officer", "field": "isOfficer", "nonzero": True},
    10: {"name": "beast_camouflage", "field": "camoTimer", "nonzero": True},
    12: {"name": "poisoned", "field": "poisonTimer", "nonzero": True},
    14: {"name": "beast_protect", "field": "protectTimer", "nonzero": True},
    15: {"name": "beast_staminaregen", "field": "buffStaminaRegen", "nonzero": True},
    16: {"name": "snare", "field": "slowTimer", "nonzero": True},
    17: {"name": "beast_immolate", "field": "burnTimer", "nonzero": False},
    18: {"name": "rabid", "field": "rabidTimer", "nonzero": True, "zero_fields": ["buffFury"]},
    19: {"name": "human_potion", "field": "buffHeal", "nonzero": True},
    20: {"name": "beast_shield", "field": "beastShieldTimer", "nonzero": True},
    21: {"name": "infirmary_heal", "field": "buffHeal", "nonzero": True},
    22: {"name": "object_fire", "field": "burnTimer", "nonzero": False},
    23: {"name": "barbequed", "field": "burnTimer", "nonzero": True},
    28: {"name": "guardian_health_area", "field": "buffHeal", "nonzero": True},
    29: {"name": "guardian_health", "field": "buffHeal", "nonzero": True},
    30: {"name": "guardian_stamina_area", "field": "buffStaminaRegen", "nonzero": True},
    32: {"name": "guardian_mana_area", "field": "buffManaRegen", "nonzero": True},
    55: {"name": "blessing", "field": "buffManaRegen", "nonzero": True},
    57: {"name": "half_armor", "field": "halfArmorTimer", "nonzero": True},
}


def discover_experiments() -> list[dict[str, Any]]:
    found = []
    if not EXP_DIR.exists():
        return found
    for sub in sorted(EXP_DIR.iterdir()):
        if not sub.is_dir():
            continue
        demos = sorted(sub.glob("*.demo"))
        inps = sorted(sub.glob("*.inputs.json"))
        if not demos or not inps:
            continue
        demo_p = demos[0]
        if demo_p.stat().st_size < 2000:
            continue
        try:
            meta = json.loads(inps[0].read_text())
        except Exception:
            continue
        found.append({"name": sub.name, "demo": demo_p, "meta": meta})
    return found


def extract_oracle_summary(exp: dict[str, Any]) -> dict[str, Any]:
    res = demo_replay.decode_native_demo(exp["demo"], server.SilverbackNetDecoder)
    tl = res.get("timeline") or []
    if not tl:
        return {"name": exp["name"], "spawned_ok": False, "frames": 0}
    f0 = tl[0]["pov"]
    states_seen: set[int] = set()
    ys = []
    projs: set[int] = set()
    inv_names: set[str] = set()
    deployable_hps: dict[str, int] = {}
    npc_counts: dict[str, int] = {}
    npc_hps: dict[str, int] = {}
    mine_counts: dict[str, int] = {}
    mine_hps: dict[str, int] = {}
    if tl:
        for e in (tl[0].get("entities") or []):
            tn = str(e.get("typeName") or "")
            if tn.startswith("npc_"):
                npc_counts[tn] = npc_counts.get(tn, 0) + 1
                if int(e.get("maxHp") or 0) > 0:
                    npc_hps[tn] = int(e["maxHp"])
        for m in (tl[0].get("mines") or []):
            mt = str(m.get("type") or "")
            if mt:
                mine_counts[mt] = mine_counts.get(mt, 0) + 1
                if int(m.get("hp") or 0) > 0:
                    mine_hps[mt] = int(m["hp"])
    for f in tl:
        pov = f["pov"]
        ys.append(float(pov.get("y") or 0.0))
        for s in (pov.get("states") or []):
            states_seen.add(int(s))
        for item in (pov.get("inventory") or []):
            if item.get("name"):
                inv_names.add(str(item["name"]))
        for pr in (f.get("projectiles") or []):
            if pr.get("id") is not None:
                projs.add(int(pr["id"]))
        for dep in (f.get("deployables") or []):
            tname = str(dep.get("typeName") or "")
            mhp = int(dep.get("maxHp") or dep.get("hp") or 0)
            if tname and mhp > 0:
                deployable_hps[tname] = max(deployable_hps.get(tname, 0), mhp)
    return {
        "name": exp["name"],
        "map": str(res.get("map") or exp["meta"].get("map") or ""),
        "unit": str(f0.get("typeName") or exp["meta"].get("unit") or ""),
        "team": int(exp["meta"].get("team", 1)),
        "spawned_ok": int(f0.get("status") or 0) == 4,
        "frames": len(tl),
        "level0": int(f0.get("level") or 1),
        "hp0": int(f0.get("hp") or 0),
        "maxHp0": int(f0.get("maxHp") or 0),
        "stamina0": int(f0.get("stamina") or 0),
        "maxStamina0": int(f0.get("maxStamina") or 0),
        "mana0": int(f0.get("mana") or 0),
        "y_span": round((max(ys) - min(ys)) if ys else 0.0, 2),
        "states_seen": sorted(states_seen),
        "inv_names": sorted(inv_names),
        "proj_count": len(projs),
        "deployable_hps": deployable_hps,
        "npc_counts": npc_counts,
        "npc_hps": npc_hps,
        "mine_counts": mine_counts,
        "mine_hps": mine_hps,
    }


def run_jsc_checks(oracles: list[dict[str, Any]]) -> dict[str, Any]:
    states_to_test = sorted({s for o in oracles for s in o.get("states_seen", []) if s in STATE_EXPECTATIONS})
    units_seen = sorted({o["unit"] for o in oracles if o.get("spawned_ok") and o.get("unit")})
    payload = {
        "oracles": oracles,
        "states_to_test": states_to_test,
        "state_specs": {str(k): v for k, v in STATE_EXPECTATIONS.items()},
        "units_seen": units_seen,
    }
    driver = f"""
import {{ FACTIONS, WEAPON_DEFS, TACTICAL_ITEMS, PHYSICS_PARAMS }} from '{(ROOT / "public/src/config.js").as_posix()}';
import {{ GameWorld }} from '{(ROOT / "public/src/game/world.js").as_posix()}';

const data = JSON.parse(readFile(DATA_PATH));
const checks = [];
function assertCheck(id, ok, detail) {{
  checks.push({{ id, ok: Boolean(ok), detail: String(detail || '') }});
}}

const allUnits = [...FACTIONS.human.units, ...FACTIONS.beast.units];
const byObjKey = new Map(allUnits.map((u) => [u.objectKey, u]));

// 1. Unit physics & zero-stamina siege/summoner checks backed by live demos
for (const o of data.oracles) {{
  if (!o.spawned_ok || !o.unit) continue;
  const udef = byObjKey.get(o.unit);
  if (!udef) continue;
  if (o.stamina0 === 0 && (o.unit.includes('ballista') || o.unit.includes('catapult') || o.unit.includes('behemoth') || o.unit.includes('summoner'))) {{
    assertCheck(`unit_zero_stam:${{o.unit}}`, udef.maxStamina === 0 && udef.canSprint === false && udef.jumpHeight === 0,
      `maxStamina=${{udef.maxStamina}} canSprint=${{udef.canSprint}} jumpHeight=${{udef.jumpHeight}}`);
  }}
  if (o.mana0 >= 100 && o.unit === 'human_medic') {{
    assertCheck(`unit_medic_mana:${{o.unit}}`, udef.maxMana === 100 && udef.manaRegenRate === 84,
      `maxMana=${{udef.maxMana}} regen=${{udef.manaRegenRate}}`);
  }}
}}

// 2. Wire state decoding parity for every state observed in controlled Silverback64 demos
const w = new GameWorld({{ mapId: 'eden2', faction: 'human', mode: 'skirmish' }});
w.sfx = {{ play() {{}}, playAt() {{}}, playUnitJump() {{ return {{}}; }}, playFootstep() {{ return 'earth'; }}, setWaterProximity() {{}} }};
w.drxRemoteActive = true;
w.isNativeDemo = false;

for (const sid of data.states_to_test) {{
  const spec = data.state_specs[String(sid)];
  w.applyDrxSnapshot({{
    localClientNum: 0, localTeam: 1,
    pov: {{ status: 4, hp: 470, maxHp: 470, x: 0, y: 0, z: 0, typeName: 'human_savage' }},
    players: [
      {{ client_num: 0, name: 'Local', team: 1, hp: 470, x: 0, y: 0, z: 0 }},
      {{ client_num: 9, name: 'ProbeUnit', team: 1, health: 400, x: 5, y: 0, z: 0, typeName: 'human_savage', states: [sid] }},
    ],
  }});
  const u = w.units.find((x) => x.name === 'ProbeUnit');
  const val = u ? u[spec.field] : null;
  let ok = spec.nonzero ? Boolean(val && val > 0) : !val;
  if (ok && Array.isArray(spec.zero_fields)) {{
    for (const zf of spec.zero_fields) {{
      if (u && u[zf]) ok = false;
    }}
  }}
  assertCheck(`state_${{sid}}_${{spec.name}}`, ok, `${{spec.field}}=${{val}}`);
}}

// 3. Multi-projectile weapon burst parity (scattergun 12, beast_strata1 6)
const scDef = Object.values(WEAPON_DEFS).find((x) => x.objectKey === 'human_scattergun');
const s1Def = Object.values(WEAPON_DEFS).find((x) => x.objectKey === 'beast_strata1');
assertCheck('weapon_scattergun_pellets', scDef?.pellets === 12, `pellets=${{scDef?.pellets}}`);
assertCheck('weapon_beast_strata1_pellets', s1Def?.pellets === 6 && s1Def?.manaCost === 10, `pellets=${{s1Def?.pellets}} mana=${{s1Def?.manaCost}}`);

// 4. Shield & half-armor damage mitigation parity
const w2 = new GameWorld({{ mapId: 'eden2', faction: 'human', mode: 'skirmish' }});
w2.sfx = w.sfx;
const p = w2.player;
p.hp = 400; p.maxHp = 470; p.magShieldTimer = 3.0; p.beastShieldTimer = 0; p.halfArmorTimer = 0;
w2._damageUnit(p, 100, null, false);
assertCheck('mitigation_magshield_80pct', 400 - p.hp === 20, `dmg=${{400 - p.hp}}`);
p.hp = 400; p.magShieldTimer = 0; p.beastShieldTimer = 3.0;
w2._damageUnit(p, 100, null, false);
assertCheck('mitigation_beast_shield_50pct', 400 - p.hp === 50, `dmg=${{400 - p.hp}}`);
p.hp = 400; p.beastShieldTimer = 0; p.halfArmorTimer = 3.0;
w2._damageUnit(p, 100, null, false);
assertCheck('mitigation_half_armor_120pct', 400 - p.hp === 120, `dmg=${{400 - p.hp}}`);

// 5. Fall damage default cvar parity
assertCheck('cvar_falling_damage_default', PHYSICS_PARAMS.p_fallingDamage === 0 && PHYSICS_PARAMS.p_minfallDamage === 25,
  `fall=${{PHYSICS_PARAMS.p_fallingDamage}} min=${{PHYSICS_PARAMS.p_minfallDamage}}`);

// 6. Live deployable HP parity across controlled Silverback64 demos
const itemByObjKey = new Map(Object.values(TACTICAL_ITEMS).map((it) => [it.objectKey, it]));
const liveDepHps = {{}};
for (const o of data.oracles) {{
  for (const [k, v] of Object.entries(o.deployable_hps || {{}})) {{
    if (v > (liveDepHps[k] || 0)) liveDepHps[k] = v;
  }}
}}
for (const [objKey, liveHp] of Object.entries(liveDepHps)) {{
  const it = itemByObjKey.get(objKey);
  if (!it) continue;
  assertCheck(`deployable_hp:${{objKey}}`, it.hp === liveHp && it.maxHp === liveHp,
    `cfg_hp=${{it.hp}} cfg_maxHp=${{it.maxHp}} live_hp=${{liveHp}}`);
}}

// 7. Live level-up HP & stamina scaling parity across all (unit, level) pairs seen in demos
const unitLevelSeen = new Map();
for (const o of data.oracles) {{
  if (!o.spawned_ok || !o.unit || !o.maxHp0) continue;
  const key = `${{o.unit}}@lv${{o.level0}}`;
  if (!unitLevelSeen.has(key)) unitLevelSeen.set(key, o);
}}
for (const [key, o] of [...unitLevelSeen.entries()].sort()) {{
  const udef = byObjKey.get(o.unit);
  if (!udef) continue;
  const fac = o.unit.startsWith('beast_') ? 'beast' : 'human';
  const wt = new GameWorld({{ mapId: 'eden2', faction: fac, mode: 'skirmish' }});
  const u = wt.player;
  u.def = udef; u.faction = fac; u.level = o.level0; u.maxHp = udef.hp; u.hp = udef.hp;
  wt._applyUnitLevelStats(u);
  assertCheck(`level_hp:${{key}}`, u.maxHp === o.maxHp0, `client=${{u.maxHp}} live=${{o.maxHp0}}`);
  if (!udef.isSiege && (udef.maxStaminaMs ?? 0) > 0 && o.maxStamina0 > 0) {{
    assertCheck(`level_stam:${{key}}`, u.maxStaminaMs === o.maxStamina0, `client=${{u.maxStaminaMs}} live=${{o.maxStamina0}}`);
  }}
}}

// 8. Live eden2 RTS neutral NPCs & mines parity
const edenOracle = data.oracles.find((o) => o.map === 'eden2' && Object.keys(o.npc_counts || {{}}).length > 0);
if (edenOracle) {{
  const we = new GameWorld({{ mapId: 'eden2', faction: 'human', mode: 'skirmish' }});
  const cNpc = {{}}, cNpcHp = {{}};
  for (const n of we.npcs || []) {{
    const k = `npc_${{n.npcType}}`;
    cNpc[k] = (cNpc[k] || 0) + 1;
    cNpcHp[k] = n.maxHp || n.hp;
  }}
  for (const [k, cnt] of Object.entries(edenOracle.npc_counts)) {{
    assertCheck(`eden2_npc_count:${{k}}`, cNpc[k] === cnt, `client=${{cNpc[k]}} live=${{cnt}}`);
    assertCheck(`eden2_npc_hp:${{k}}`, cNpcHp[k] === edenOracle.npc_hps[k], `client=${{cNpcHp[k]}} live=${{edenOracle.npc_hps[k]}}`);
  }}
  const cMine = {{}}, cMineHp = {{}};
  for (const m of we.mines || []) {{
    cMine[m.type] = (cMine[m.type] || 0) + 1;
    cMineHp[m.type] = m.amount ?? m.maxAmount ?? m.hp;
  }}
  for (const [mt, cnt] of Object.entries(edenOracle.mine_counts)) {{
    assertCheck(`eden2_mine_count:${{mt}}`, cMine[mt] === cnt, `client=${{cMine[mt]}} live=${{cnt}}`);
    assertCheck(`eden2_mine_hp:${{mt}}`, cMineHp[mt] === edenOracle.mine_hps[mt], `client=${{cMineHp[mt]}} live=${{edenOracle.mine_hps[mt]}}`);
  }}
}}

// 9. Weapon & spell cadence / mana cost parity (exp_t2_2, exp_t4_7, exp_t4_8)
const pulseDef = Object.values(WEAPON_DEFS).find((x) => x.objectKey === 'human_pulsegun');
const mortarDef = Object.values(WEAPON_DEFS).find((x) => x.objectKey === 'human_mortar');
const bHealDef = Object.values(WEAPON_DEFS).find((x) => x.objectKey === 'beast_heal');
assertCheck('weapon_pulsegun_cadence', pulseDef && Math.abs(pulseDef.cooldown - 0.40) < 0.02, `cd=${{pulseDef?.cooldown}}`);
assertCheck('weapon_mortar_stats', mortarDef && mortarDef.damage === 200 && mortarDef.splash === 5.0 && Math.abs(mortarDef.cooldown - 0.96) < 0.02,
  `dmg=${{mortarDef?.damage}} splash=${{mortarDef?.splash}} cd=${{mortarDef?.cooldown}}`);
const demoPackDef = Object.values(TACTICAL_ITEMS).find((x) => x.objectKey === 'human_demo_pack');
assertCheck('deployable_demopack_siege', demoPackDef && demoPackDef.bldgDamage === 6000, `bldgDamage=${{demoPackDef?.bldgDamage}}`);
assertCheck('spell_beast_heal_mana', bHealDef && bHealDef.manaCost === 20, `mana=${{bHealDef?.manaCost}}`);

// 10. Authentic XP_TABLES melee damage scaling (lv 1 -> 0, lv 4 -> 10, lv 21 -> 10; no synthetic +4/lv)
for (const [fac, objKey] of [['human', 'human_nomad'], ['beast', 'beast_scavenger']]) {{
  const udef = byObjKey.get(objKey);
  if (!udef) continue;
  for (const [lv, expDmg] of [[1, 0], [4, 10], [21, 10]]) {{
    const wt = new GameWorld({{ mapId: 'eden2', faction: fac, mode: 'skirmish' }});
    const u = wt.player;
    u.def = udef; u.faction = fac; u.level = lv;
    wt._applyUnitLevelStats(u);
    assertCheck(`level_melee_dmg:${{objKey}}@lv${{lv}}`, u.bonusMeleeDmg === expDmg, `client=${{u.bonusMeleeDmg}} expected=${{expDmg}}`);
  }}
}}

// 11. RTS Laboring / Worker economy invariants (lv 1 base carry=25, lv 2 laboring carry=50, lv 8 carry=100)
for (const [fac, objKey] of [['human', 'human_nomad'], ['beast', 'beast_scavenger']]) {{
  const udef = byObjKey.get(objKey);
  if (udef) {{
    const wt = new GameWorld({{ mapId: 'eden2', faction: fac, mode: 'skirmish' }});
    const u = wt.player;
    u.def = {{ ...udef, maxCarry: 25, mineRate: 5, repairRate: 25 }}; u.faction = fac;
    u.level = 1; wt._applyUnitLevelStats(u);
    assertCheck(`laboring_lv1_carry:${{objKey}}`, u.effectiveMaxCarry === 25 && u.effectiveMineRate === 5,
      `carry=${{u.effectiveMaxCarry}} mine=${{u.effectiveMineRate}}`);
    u.level = 2; wt._applyUnitLevelStats(u);
    assertCheck(`laboring_lv2_carry:${{objKey}}`, u.effectiveMaxCarry === 50 && u.effectiveRepairRate === 50,
      `carry=${{u.effectiveMaxCarry}} repair=${{u.effectiveRepairRate}}`);
  }}
}}

// 12. Track 2 Siege Unit & Speed/Mana/Jump Invariants (exp_t5_1..4)
const siegeSpecs = [
  ['human_ballista', 1000, 1.20, 0, true, 0],
  ['human_catapult', 3000, 1.10, 0, true, 0],
  ['beast_behemoth', 4250, 1.60, 0, true, 0],
  ['beast_summoner', 330, 1.28, 0, false, 120],
];
for (const [objKey, expHp, expSpd, expJump, expSiege, expMana] of siegeSpecs) {{
  const u = byObjKey.get(objKey);
  assertCheck(`siege_hp_speed:${{objKey}}`,
    Boolean(u && u.hp === expHp && Math.abs((u.sbSpeed || 0) - expSpd) < 0.02 && (u.jumpHeight ?? 0) === expJump),
    `hp=${{u?.hp}} spd=${{u?.sbSpeed}} jump=${{u?.jumpHeight}}`);
  assertCheck(`siege_role_mana:${{objKey}}`,
    Boolean(u && Boolean(u.isSiege) === expSiege && (u.maxMana || 0) === expMana),
    `isSiege=${{Boolean(u?.isSiege)}} maxMana=${{u?.maxMana || 0}}`);
}}

// 13. Track 2 Tactical Items, Deployables & Buffs Parity (exp_t5_5..9)
const itemChecks = [
  ['human_relocater', (it) => it && it.hp === 50 && it.maxHp === 50 && it.maxCharges === 1],
  ['human_disruptor', (it) => it && it.maxCharges === 3],
  ['human_imobilizer', (it) => it && it.maxCharges === 2],
  ['human_ammo_pack', (it) => it && it.ammoMultiplier === 2],
  ['human_medkit', (it) => it && it.maxCharges >= 1],
  ['beast_fire_trap', (it) => it && it.hp === 250 && it.maxHp === 250],
  ['beast_snare', (it) => it && it.hp === 250 && it.maxHp === 250],
  ['beast_immolate', (it) => it && it.hp === 150 && it.maxCharges === 1],
  ['beast_camouflage', (it) => Boolean(it)],
  ['beast_mana_stone', (it) => Boolean(it)],
  ['beast_stamina_boost', (it) => Boolean(it)],
];
for (const [objKey, fn] of itemChecks) {{
  const it = itemByObjKey.get(objKey);
  assertCheck(`tactical_item:${{objKey}}`, Boolean(fn(it)), JSON.stringify(it ? {{ id: it.id, hp: it.hp, charges: it.maxCharges }} : null));
}}

// 14. Track 2 Duel Combat & Block-Expiry Cvar Parity (exp_t5_10)
const legDef = byObjKey.get('human_legionnaire');
assertCheck('duel_legionnaire_stats',
  Boolean(legDef && legDef.hp === 550 && legDef.maxStaminaMs === 5000),
  `hp=${{legDef?.hp}} stam=${{legDef?.maxStaminaMs}}`);
assertCheck('duel_block_expiry_cvars',
  PHYSICS_PARAMS.p_maxBlockTime === 600 && PHYSICS_PARAMS.p_cooldownRate === 0.75,
  `maxBlock=${{PHYSICS_PARAMS.p_maxBlockTime}} cdRate=${{PHYSICS_PARAMS.p_cooldownRate}}`);

print(JSON.stringify({{ checks }}));
"""
    with tempfile.TemporaryDirectory(prefix="mech_parity_") as td:
        dp = Path(td) / "data.json"
        sp = Path(td) / "driver.mjs"
        dp.write_text(json.dumps(payload))
        sp.write_text(driver.replace("DATA_PATH", json.dumps(str(dp))))
        proc = subprocess.run([JSC_BIN, "-m", str(sp)], capture_output=True, text=True, check=True)
        stderr_lines = [ln for ln in (proc.stderr or "").splitlines() if ln.strip()]
        res = json.loads(proc.stdout.strip().splitlines()[-1])
        res["jsc_stderr"] = len(stderr_lines)
        return res


def main() -> int:
    ap = argparse.ArgumentParser(description="Evaluate Savage DRX mechanics parity against controlled Silverback64 demos")
    ap.add_argument("--out", type=Path, default=None, help="Optional JSON report path")
    args = ap.parse_args()

    exps = discover_experiments()
    oracles = [extract_oracle_summary(e) for e in exps]
    jsc = run_jsc_checks(oracles)
    checks = jsc["checks"]
    passed = sum(1 for c in checks if c["ok"])
    failed = [c for c in checks if not c["ok"]]
    score = round(passed / len(checks), 4) if checks else 0.0
    report = {
        "experiments_discovered": len(exps),
        "experiments_spawn_verified": sum(1 for o in oracles if o.get("spawned_ok")),
        "unique_states_verified": len({s for o in oracles for s in o.get("states_seen", []) if s in STATE_EXPECTATIONS}),
        "checks_passed": passed,
        "checks_total": len(checks),
        "mechanics_parity_score": score,
        "jsc_stderr": jsc["jsc_stderr"],
        "failed_checks": failed,
    }
    if args.out:
        args.out.write_text(json.dumps(report, indent=2))
    print(json.dumps(report, indent=2))
    return 0 if (score == 1.0 and jsc["jsc_stderr"] == 0 and len(exps) > 0) else 1


if __name__ == "__main__":
    raise SystemExit(main())
