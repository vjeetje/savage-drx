#!/usr/bin/env python3
"""Headless macOS jsc Shadow Differential Replay Harness for Savage DRX.

Slices clean XR/DRX .demo files into tagged micro-episodes (locomotion, melee_duel,
ranged_items, npcs, economy_buildings, commander), drives local GameWorld at fixed
1/83s with reconstructed client actions, and computes quantitative parity metrics
(pos RMSE, Y RMSE, stamina MAE, HP MAE, event F1, economy MAE) + an event-to-SFX
cue trace log for audio cross-validation.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any

ROOT_DIR = Path(__file__).resolve().parent.parent
PUBLIC_DIR = ROOT_DIR / "public"
ASSETS_DIR = PUBLIC_DIR / "assets"
JSC_BIN = "/System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc"

if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))
if str(ROOT_DIR / "tools") not in sys.path:
    sys.path.insert(0, str(ROOT_DIR / "tools"))

import demo_replay  # noqa: E402
import server  # noqa: E402
import demo_action_extractor as extractor  # noqa: E402


def _build_episode_height_grid(ep: dict[str, Any]) -> dict[str, Any]:
    """Synthesize a compact terrain heightGrid for offline maps not bundled in public/assets/maps/."""
    wh = float(ep.get("worldHalf") or 160.0)
    frames = ep.get("frames") or []
    samples: list[tuple[float, float, float]] = []
    seen_cells: set[tuple[int, int]] = set()
    for fr in frames[::max(1, len(frames) // 16)]:
        for grp in ("buildings", "players", "entities"):
            for e in fr.get(grp) or ():
                ex, ey, ez = e.get("x"), e.get("y"), e.get("z")
                if ex is None or ey is None or ez is None:
                    continue
                if -20.0 <= float(ey) <= 100.0:
                    cell = (int(round(float(ex) / 4.0)), int(round(float(ez) / 4.0)))
                    if cell not in seen_cells:
                        seen_cells.add(cell)
                        samples.append((float(ex), float(ey), float(ez)))
        pov = fr.get("pov")
        if pov and pov.get("x") is not None and pov.get("y") is not None:
            anim = int(pov.get("anim") or 0)
            if anim not in extractor.JUMP_AIR_ANIMS:
                cell = (int(round(float(pov["x"]) / 3.0)), int(round(float(pov["z"]) / 3.0)))
                if cell not in seen_cells:
                    seen_cells.add(cell)
                    samples.append((float(pov["x"]), float(pov["y"]), float(pov["z"])))
    gw = gh = 33
    grid: list[float] = []
    if samples:
        for j in range(gh):
            wz = wh - (j / (gh - 1)) * (2.0 * wh)
            for i in range(gw):
                wx = -wh + (i / (gw - 1)) * (2.0 * wh)
                num = 0.0
                den = 0.0
                for px, py, pz in samples:
                    d2 = (wx - px) ** 2 + (wz - pz) ** 2
                    if d2 < 0.25:
                        num = py
                        den = 1.0
                        break
                    w = 1.0 / (d2 + 16.0)
                    num += w * py
                    den += w
                grid.append(round(num / den, 3) if den > 0 else 0.0)
    else:
        grid = [0.0] * (gw * gh)
    return {"gw": gw, "gh": gh, "worldHalf": wh, "heightGrid": grid}


def _pack_episode_for_jsc(ep: dict[str, Any]) -> dict[str, Any]:
    map_name = str(ep.get("map") or "eden2").lower()
    bundled_map = ASSETS_DIR / "maps" / f"{map_name}.json"
    compact_frames = []
    for fr in ep.get("frames") or ():
        pov = fr.get("pov") or {}
        compact_frames.append({
            "t": fr.get("t", 0.0),
            "pov": {
                "x": pov.get("x", 0.0),
                "y": pov.get("y", 0.0),
                "z": pov.get("z", 0.0),
                "yaw": pov.get("yaw", 0.0),
                "pitch": pov.get("pitch", 0.0),
                "hp": pov.get("hp", 250),
                "maxHp": pov.get("maxHp", 250),
                "stamina": pov.get("stamina", 0),
                "gold": pov.get("gold", 0),
                "typeName": pov.get("typeName", ""),
                "weaponName": pov.get("weaponName", ""),
                "team": pov.get("team", 1),
                "anim": pov.get("anim", 0),
                "isCommander": bool(pov.get("isCommander")),
            },
            "teamStats": fr.get("teamStats") or {},
            "events": [
                {"type": ev.get("type"), "entId": ev.get("entId"), "fromPlayerState": bool(ev.get("fromPlayerState"))}
                for ev in (fr.get("events") or ())
            ],
        })
    init_fr = ep["initialFrame"]
    return {
        "tag": ep["tag"],
        "demo": ep["demo"],
        "map": map_name,
        "bundledMapPath": str(bundled_map) if bundled_map.is_file() else "",
        "fallbackHeight": None if bundled_map.is_file() else _build_episode_height_grid(ep),
        "worldHalf": ep["worldHalf"],
        "tStart": ep["tStart"],
        "tEnd": ep["tEnd"],
        "initPlayers": init_fr.get("players") or [],
        "initEntities": init_fr.get("entities") or [],
        "initBuildings": init_fr.get("buildings") or [],
        "initMines": init_fr.get("mines") or [],
        "frames": compact_frames,
        "actions": ep["actions"],
    }


def _run_jsc_batch(
    packed_episodes: list[dict[str, Any]],
    params_override: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Execute a batch of micro-episodes inside macOS jsc at 1/83s and return metrics + SFX trace."""
    with tempfile.NamedTemporaryFile(
        mode="w", suffix=".json", prefix="shadow_batch_", dir=str(PUBLIC_DIR), delete=False
    ) as tf_data:
        payload = {
            "paramsPath": str(ASSETS_DIR / "params.json"),
            "paramsOverride": params_override or {},
            "episodes": packed_episodes,
        }
        json.dump(payload, tf_data)
        data_path = tf_data.name

    js_code = f"""
import {{
  FACTIONS, WEAPON_DEFS, PHYSICS_PARAMS, ECONOMY_PARAMS,
  applyOfficialParamsJson, applyOfficialMapJson
}} from './src/config.js';
import {{ GameWorld }} from './src/game/world.js';

const batch = JSON.parse(read({json.dumps(data_path)}));
const paramsJson = JSON.parse(read(batch.paramsPath));
applyOfficialParamsJson(paramsJson);

if (batch.paramsOverride && typeof batch.paramsOverride === 'object') {{
  for (const [k, v] of Object.entries(batch.paramsOverride)) {{
    if (typeof v === 'number' && Number.isFinite(v)) {{
      PHYSICS_PARAMS[k] = v;
    }}
  }}
}}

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

const FIXED_DT = 1.0 / 83.0;
const results = [];

for (const ep of batch.episodes) {{
  const sfxTrace = [];
  let simClock = ep.tStart || 0;
  const mockSfx = {{
    lastFootstepSurface: 'earth',
    unitJumpHistory: [],
    play(cue, vol = 0.22) {{
      sfxTrace.push({{ t: Number(simClock.toFixed(3)), cue, vol: Number((vol || 0).toFixed(3)), mode: '2d' }});
    }},
    playAt(cue, x, z, vol = 0.22) {{
      sfxTrace.push({{ t: Number(simClock.toFixed(3)), cue, x: Number((x || 0).toFixed(2)), z: Number((z || 0).toFixed(2)), vol: Number((vol || 0).toFixed(3)), mode: '3d' }});
    }},
    playUnitJump(classId, faction, vol = 0.22) {{
      const cue = `unit_jump_${{classId || (faction === 'beast' ? 'scavenger' : 'nomad')}}`;
      sfxTrace.push({{ t: Number(simClock.toFixed(3)), cue, vol: Number((vol || 0).toFixed(3)), mode: 'jump' }});
      return {{ classKey: classId, selectedUrl: `/assets/sfx/${{cue}}.ogg` }};
    }},
    playFootstep(surface = 'earth', vol = 0.12, pan = 0, cueOverride = null) {{
      this.lastFootstepSurface = surface;
      const cue = cueOverride || (surface === 'stone' ? 'step_human_heavy' : surface === 'water' ? 'step_beast_light' : 'step_human_light');
      sfxTrace.push({{ t: Number(simClock.toFixed(3)), cue, surface, vol: Number((vol || 0).toFixed(3)), mode: 'step' }});
      return surface;
    }},
  }};

  const a0 = ep.actions[0];
  const f0 = ep.frames[0];
  const pov0 = f0.pov || {{}};
  const allyTeamNum = Number(pov0.team || a0.team || 1);
  const faction = (String(pov0.typeName || '').toLowerCase().startsWith('beast_') || allyTeamNum === 2) ? 'beast' : 'human';
  const mapId = ep.bundledMapPath ? ep.map : 'eden2';

  if (ep.bundledMapPath) {{
    try {{
      applyOfficialMapJson(ep.map, JSON.parse(read(ep.bundledMapPath)));
    }} catch (_) {{}}
  }}

  const world = new GameWorld({{
    mapId,
    faction,
    teamSize: 2,
    difficulty: 'veteran',
  }}, mockSfx);
  world.autoCommander = false;

  if (!ep.bundledMapPath && ep.fallbackHeight) {{
    world.loadDownloadedDrxMap({{
      ok: true,
      map: ep.map,
      gw: ep.fallbackHeight.gw,
      gh: ep.fallbackHeight.gh,
      worldHalf: ep.fallbackHeight.worldHalf,
      heightGrid: ep.fallbackHeight.heightGrid,
      mines: ep.initMines || [],
      props: [],
      npcs: [],
    }});
  }}

  // Seed initial player state from frame 0
  const p = world.player;
  const clsId = resolveClassId(pov0.typeName, faction);
  if (p && clsId !== p.classId) {{
    const uDef = FACTIONS[faction].units.find((u) => u.id === clsId);
    if (uDef) {{
      p.classId = uDef.id;
      p.def = uDef;
      p.meshKey = uDef.meshKey || uDef.id;
      p.maxHp = Math.max(uDef.hp || 250, Number(pov0.maxHp || 250));
      p.hp = Math.min(p.maxHp, Math.max(1, Number(pov0.hp || p.maxHp)));
      p.maxStamina = uDef.maxStamina || 100;
      p.speed = uDef.speed || 7.35;
    }}
  }}
  if (p) {{
    const msPerPtInit = PHYSICS_PARAMS.staminaMsPerPoint || 50;
    p.dead = Boolean(Number(pov0.hp || 0) <= 0 && !pov0.isCommander);
    p.inCommanderSeat = Boolean(pov0.isCommander);
    p.x = Number(pov0.x || 0);
    p.z = Number(pov0.z || 0);
    const gy0 = world.heightAt(p.x, p.z);
    p.y = Number.isFinite(Number(pov0.y)) ? Math.max(gy0, Number(pov0.y)) : gy0;
    p.onGround = (p.y - gy0) <= 0.25;
    p.yaw = Number(pov0.yaw || 0);
    p.pitch = Number(pov0.pitch || 0);
    p.maxHp = Math.max(p.maxHp || 250, Number(pov0.maxHp || 0));
    p.hp = p.dead ? 0 : Math.max(1, Math.min(p.maxHp, Number(pov0.hp || p.maxHp)));
    const povMaxStamPts = Math.max(
      Number(pov0.maxStamina || 0) / msPerPtInit,
      Number(pov0.stamina || 0) / msPerPtInit
    );
    if (povMaxStamPts > (p.maxStamina || 100)) {{
      p.maxStamina = Math.round(povMaxStamPts);
      p.maxStaminaMs = p.maxStamina * msPerPtInit;
    }}
    if (Number(pov0.stamina || 0) >= 0 && pov0.stamina != null) {{
      p.stamina = Math.min(p.maxStamina, Number(pov0.stamina) / msPerPtInit);
    }}
    p.personalGold = Number(pov0.gold || p.personalGold || 0);
    p.equippedWeapon = resolveWeapon(pov0.weaponName, p.def);
    p.vx = Number(a0.vx || 0);
    p.vy = Number(a0.vy || 0);
    p.vz = Number(a0.vz || 0);
    if (!p.onGround) {{
      p.airVx = p.vx;
      p.airVz = p.vz;
    }}
  }}

  // Seed initial nearby opposing players as dummy sparring units for melee/ranged episodes
  const seededEnemyUnits = [];
  for (const rp of (ep.initPlayers || [])) {{
    if (rp.x == null || rp.z == null) continue;
    const rTeamNum = Number(rp.team || 0);
    if (rTeamNum === 0 || rTeamNum === allyTeamNum) continue;
    if (Math.hypot(rp.x - p.x, rp.z - p.z) > 45.0) continue;
    const eFac = rTeamNum === 2 ? 'beast' : 'human';
    const eCls = resolveClassId(rp.typeName, eFac);
    const eu = world.spawnWarrior('enemy', eCls, false);
    eu.x = Number(rp.x);
    eu.z = Number(rp.z);
    eu.y = Number.isFinite(Number(rp.y)) ? Number(rp.y) : world.heightAt(eu.x, eu.z);
    eu.yaw = Number(rp.yaw || 0);
    eu.hp = Math.max(1, Number(rp.health || eu.maxHp));
    eu.maxHp = Math.max(eu.hp, Number(rp.full_health || eu.maxHp));
    eu.stunTimer = 0.0;
    seededEnemyUnits.push(eu);
  }}

  // Seed initial teamStats
  const ts0 = f0.teamStats?.[String(allyTeamNum)];
  if (ts0) {{
    if (ts0.g > 0) world.teams.ally.gold = Number(ts0.g);
    if (ts0.s > 0) world.teams.ally.redstone = Number(ts0.s);
  }}

  let sqPosErr = 0;
  let sqYErr = 0;
  let absStamErr = 0;
  let absHpErr = 0;
  let absEconErr = 0;
  let econSamples = 0;
  let sampleCount = 0;

  let refEvents = 0;
  let simEvents = 0;
  let matchedEvents = 0;

  const msPerPt = PHYSICS_PARAMS.staminaMsPerPoint || 50;

  for (let k = 1; k < ep.actions.length; k++) {{
    const act = ep.actions[k];
    const refFr = ep.frames[k];
    const refPov = refFr.pov || {{}};
    const segDt = Math.max(0.01, Math.min(0.5, Number(act.dt || 0.05)));
    const steps = Math.max(1, Math.round(segDt / FIXED_DT));
    const stepDt = segDt / steps;

    // Apply instantaneous actions at start of frame interval
    if (p && !p.dead && !act.isCommander) {{
      p.yaw = Number(act.yaw || 0);
      p.pitch = Number(act.pitch || 0);
      p.activeSlot = Number(act.activeSlot || 1);
      p.blocking = Boolean(act.block && p.faction === 'human' && !p.def?.isSiege);

      const sinY = Math.sin(p.yaw);
      const cosY = Math.cos(p.yaw);
      const fwd = Number(act.fwd || 0);
      const strafe = Number(act.strafe || 0);
      const wx = sinY * fwd - cosY * strafe;
      const wz = cosY * fwd + sinY * strafe;
      const wlen = Math.hypot(wx, wz);

      if (act.leap && p.faction === 'beast') {{
        world.triggerLeap(p, wlen > 0.01 ? wx / wlen : sinY, wlen > 0.01 ? wz / wlen : cosY);
      }} else if (act.jump) {{
        world.triggerUnitJump(p, wlen > 0.01 ? wx / wlen : 0, wlen > 0.01 ? wz / wlen : 0);
      }}
      if (act.meleeSwing) {{
        world.swingMelee(p, {{ timed: true }});
      }}
      if (act.meleeCancel && typeof world.cancelComboRecovery === 'function') {{
        world.cancelComboRecovery(p);
      }}
      if (act.rangedRelease) {{
        const cosP = Math.cos(p.pitch);
        world.fireRanged(p, Math.sin(p.yaw) * cosP, Math.sin(p.pitch), Math.cos(p.yaw) * cosP);
      }}
      if (act.useItem && act.itemSlot === 3 && typeof world.useSlot3Kit === 'function') {{
        world.useSlot3Kit(p);
      }} else if (act.useItem && act.itemSlot === 4 && typeof world.useSlot4Item === 'function') {{
        world.useSlot4Item(p);
      }} else if (act.useItem && act.itemSlot === 5 && typeof world.useSlot5Item === 'function') {{
        world.useSlot5Item(p);
      }}
    }}

    // Execute reconstructed commander actions
    for (const ca of (act.commanderActions || [])) {{
      if (ca.team !== allyTeamNum) continue;
      if (ca.type === 'placeBuilding') {{
        world.teams.ally.gold = Math.max(world.teams.ally.gold, 5000);
        world.teams.ally.redstone = Math.max(world.teams.ally.redstone, 5000);
        world.placeBuilding('ally', ca.buildingId, ca.x, ca.z, ca.yaw || 0);
      }} else if (ca.type === 'purchaseTech') {{
        world.teams.ally.redstone = Math.max(world.teams.ally.redstone, 5000);
        world.purchaseTech('ally', ca.techId || 'hq_tier');
      }} else if (ca.type === 'trainWorker') {{
        world.teams.ally.redstone = Math.max(world.teams.ally.redstone, 500);
        world.trainWorkerCmd('ally');
      }} else if (ca.type === 'castPower') {{
        world.teams.ally.mana = 200;
        world.castCommanderPower('ally', ca.powerId, ca.x, ca.z);
      }}
    }}

    const sfxBefore = sfxTrace.length;

    // Step fixed 1/83s physics ticks matching main.js movement pipeline
    for (let s = 0; s < steps; s++) {{
      simClock += stepDt;
      if (p && !p.dead && !act.isCommander) {{
        const sinY = Math.sin(p.yaw);
        const cosY = Math.cos(p.yaw);
        const fwd = Number(act.fwd || 0);
        const strafe = Number(act.strafe || 0);
        const wx = sinY * fwd - cosY * strafe;
        const wz = cosY * fwd + sinY * strafe;
        const wlen = Math.hypot(wx, wz);

        if (wlen > 0.01 && !p.blocking) {{
          const nx = wx / wlen;
          const nz = wz / wlen;
          p.moveDirX = nx;
          p.moveDirZ = nz;
          p.isMoving = true;
          p.sprinting = Boolean(
            act.sprint && fwd > 0 && p.onGround && !p.sprintExhausted && p.stamina > 0.5 && !p.def?.isSiege
          );
          let mult = 1.0;
          if (fwd < 0) mult *= PHYSICS_PARAMS.p_backwardsSpeed;
          else if (fwd === 0 && strafe !== 0) mult *= PHYSICS_PARAMS.p_strafeSpeed;
          else if (p.sprinting) mult *= PHYSICS_PARAMS.p_sprintSpeed;
          if (p.activeSwing || p.meleeCooldown > 0.08) mult *= PHYSICS_PARAMS.p_attackingSpeed;
          if (p.activeSlot === 2 && p.equippedWeapon) mult *= (p.equippedWeapon.speedPenalty || 0.9);
          if (world.mapDef.hasWater && p.y < world.mapDef.waterLevel + 0.15) mult *= PHYSICS_PARAMS.p_waterspeed;
          const effSpeed = (p.speed || 7.35) * mult;
          if (typeof world.applyPlayerLocomotionStep === 'function') {{
            world.applyPlayerLocomotionStep(p, nx, nz, effSpeed, stepDt);
          }} else {{
            const leapMag = Math.hypot(p.leapVx || 0, p.leapVz || 0);
            if (p.onGround || leapMag < 0.25) {{
              world.moveEntityWithCollisionAndSlope(p, nx * effSpeed * stepDt, nz * effSpeed * stepDt, stepDt);
            }}
          }}
        }} else {{
          p.isMoving = false;
          p.sprinting = false;
          p.moveDirX = 0;
          p.moveDirZ = 0;
        }}
      }}
      world.update(stepDt);
    }}

    if (p && !act.isCommander) {{
      const dx = p.x - Number(refPov.x || 0);
      const dz = p.z - Number(refPov.z || 0);
      const dy = p.y - Number(refPov.y || 0);
      sqPosErr += dx * dx + dz * dz;
      sqYErr += dy * dy;

      const refStamPts = Number(refPov.stamina || 0) / msPerPt;
      absStamErr += Math.abs((p.stamina || 0) - refStamPts);
      absHpErr += Math.abs((p.hp || 0) - Number(refPov.hp || 0));
      sampleCount += 1;
    }}

    const tsCur = refFr.teamStats?.[String(allyTeamNum)];
    if (tsCur && (tsCur.g > 0 || tsCur.s > 0)) {{
      absEconErr += Math.abs(world.teams.ally.gold - Number(tsCur.g || 0)) + Math.abs(world.teams.ally.redstone - Number(tsCur.s || 0));
      econSamples += 1;
    }}

    // Event F1 check (did combat/jump/fire/block/mine/build cues align on active frames?)
    const hasRefActEv = Boolean(
      act.jump || act.leap || act.meleeSwing || act.rangedRelease || act.useItem || act.workerMine || act.workerBuild ||
      (refFr.events || []).some((e) => [1, 2, 3, 5, 9, 10, 29, 30, 34, 38].includes(Number(e.type)))
    );
    const newSfx = sfxTrace.slice(sfxBefore).filter((s) => s.mode !== 'step');
    const hasSimActEv = newSfx.length > 0;
    if (hasRefActEv) refEvents += 1;
    if (hasSimActEv) simEvents += 1;
    if (hasRefActEv && hasSimActEv) matchedEvents += 1;
  }}

  const posRmse = sampleCount > 0 ? Math.sqrt(sqPosErr / sampleCount) : 0;
  const yRmse = sampleCount > 0 ? Math.sqrt(sqYErr / sampleCount) : 0;
  const stamMae = sampleCount > 0 ? absStamErr / sampleCount : 0;
  const hpMae = sampleCount > 0 ? absHpErr / sampleCount : 0;
  const econMae = econSamples > 0 ? absEconErr / econSamples : 0;
  const prec = simEvents > 0 ? matchedEvents / simEvents : (refEvents === 0 ? 1.0 : 0.0);
  const rec = refEvents > 0 ? matchedEvents / refEvents : (simEvents === 0 ? 1.0 : 0.0);
  const f1 = (prec + rec) > 0 ? (2 * prec * rec) / (prec + rec) : 0.0;

  results.push({{
    tag: ep.tag,
    demo: ep.demo,
    map: ep.map,
    faction,
    tStart: ep.tStart,
    tEnd: ep.tEnd,
    samples: sampleCount,
    pos_rmse_m: Number(posRmse.toFixed(3)),
    y_rmse_m: Number(yRmse.toFixed(3)),
    stamina_mae: Number(stamMae.toFixed(3)),
    hp_mae: Number(hpMae.toFixed(3)),
    event_f1: Number(f1.toFixed(3)),
    economy_mae: Number(econMae.toFixed(2)),
    sfx_count: sfxTrace.length,
    sfx_trace: sfxTrace.slice(0, 120),
  }});
}}

print('PARITY_JSON:' + JSON.stringify({{ episodes: results }}));
"""

    with tempfile.NamedTemporaryFile(
        mode="w", suffix=".mjs", prefix="shadow_eval_", dir=str(PUBLIC_DIR), delete=False
    ) as tf_js:
        tf_js.write(js_code)
        js_path = tf_js.name

    try:
        proc = subprocess.run(
            [JSC_BIN, "-m", js_path],
            cwd=str(PUBLIC_DIR),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            timeout=120,
        )
        if proc.returncode != 0:
            raise RuntimeError(f"jsc parity runner failed (exit {proc.returncode}):\nSTDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}")
        for line in proc.stdout.splitlines():
            if line.startswith("PARITY_JSON:"):
                return json.loads(line[len("PARITY_JSON:"):])
        raise RuntimeError(f"Missing PARITY_JSON marker in jsc output:\n{proc.stdout}")
    finally:
        for p_del in (data_path, js_path):
            try:
                os.unlink(p_del)
            except OSError:
                pass


def evaluate_demos(
    demo_paths: list[Path],
    window_sec: float = 4.0,
    max_per_tag: int = 2,
    params_override: dict[str, Any] | None = None,
) -> dict[str, Any]:
    packed_eps: list[dict[str, Any]] = []
    for dp in demo_paths:
        if not dp.is_file():
            continue
        decoded = demo_replay.decode_native_demo(dp, server.SilverbackNetDecoder)
        extracted = extractor.extract_actions_from_decoded(decoded)
        eps = extractor.slice_micro_episodes(decoded, extracted, window_sec=window_sec, max_per_tag=max_per_tag)
        for ep in eps:
            packed_eps.append(_pack_episode_for_jsc(ep))

    if not packed_eps:
        return {"episodes": [], "byTag": {}, "overall": {}}

    # Batch in chunks of 24 episodes so jsc stays crisp and fast
    all_results: list[dict[str, Any]] = []
    for start in range(0, len(packed_eps), 24):
        chunk = packed_eps[start : start + 24]
        res = _run_jsc_batch(chunk, params_override=params_override)
        all_results.extend(res.get("episodes") or [])

    by_tag: dict[str, dict[str, float]] = {}
    for tag in ("locomotion", "melee_duel", "ranged_items", "npcs", "economy_buildings", "commander"):
        sub = [r for r in all_results if r["tag"] == tag]
        if not sub:
            continue
        by_tag[tag] = {
            "count": len(sub),
            "pos_rmse_m": round(sum(r["pos_rmse_m"] for r in sub) / len(sub), 3),
            "y_rmse_m": round(sum(r["y_rmse_m"] for r in sub) / len(sub), 3),
            "stamina_mae": round(sum(r["stamina_mae"] for r in sub) / len(sub), 3),
            "hp_mae": round(sum(r["hp_mae"] for r in sub) / len(sub), 3),
            "event_f1": round(sum(r["event_f1"] for r in sub) / len(sub), 3),
            "economy_mae": round(sum(r["economy_mae"] for r in sub) / len(sub), 2),
        }

    n_all = max(1, len(all_results))
    overall = {
        "episodeCount": len(all_results),
        "pos_rmse_m": round(sum(r["pos_rmse_m"] for r in all_results) / n_all, 3),
        "y_rmse_m": round(sum(r["y_rmse_m"] for r in all_results) / n_all, 3),
        "stamina_mae": round(sum(r["stamina_mae"] for r in all_results) / n_all, 3),
        "hp_mae": round(sum(r["hp_mae"] for r in all_results) / n_all, 3),
        "event_f1": round(sum(r["event_f1"] for r in all_results) / n_all, 3),
        "economy_mae": round(sum(r["economy_mae"] for r in all_results) / n_all, 2),
    }
    return {"overall": overall, "byTag": by_tag, "episodes": all_results}


def main() -> int:
    ap = argparse.ArgumentParser(description="Headless jsc Shadow Differential Replay Parity Evaluator.")
    ap.add_argument("demos", nargs="*", help="Demo file paths (defaults to clean_training_manifest.json)")
    ap.add_argument("--manifest", default=str(ROOT_DIR / "training_data" / "clean_training_manifest.json"))
    ap.add_argument("--limit", type=int, default=6, help="Max demos to evaluate when reading manifest")
    ap.add_argument("--window", type=float, default=4.0, help="Micro-episode duration in seconds")
    ap.add_argument("--max-per-tag", type=int, default=2, help="Max micro-episodes per tag per demo")
    ap.add_argument("--params-override", help="JSON dict of PHYSICS_PARAMS overrides")
    ap.add_argument("--out", "-o", help="Optional JSON report output path")
    ap.add_argument("--sfx-trace-out", help="Optional JSON output path for event-to-SFX trace log")
    args = ap.parse_args()

    if args.demos:
        demo_paths = [Path(d) for d in args.demos]
    else:
        manifest = json.loads(Path(args.manifest).read_text(encoding="utf-8"))
        demo_paths = [Path(s["demo_file"]) for s in manifest.get("samples", []) if s.get("demo_file")]
        if args.limit > 0:
            demo_paths = demo_paths[: args.limit]

    override = json.loads(args.params_override) if args.params_override else None
    report = evaluate_demos(
        demo_paths,
        window_sec=args.window,
        max_per_tag=args.max_per_tag,
        params_override=override,
    )

    if args.sfx_trace_out:
        traces = [
            {"demo": ep["demo"], "tag": ep["tag"], "tStart": ep["tStart"], "sfx_trace": ep.get("sfx_trace", [])}
            for ep in report.get("episodes", [])
        ]
        Path(args.sfx_trace_out).write_text(json.dumps(traces, indent=2), encoding="utf-8")

    if args.out:
        Path(args.out).write_text(json.dumps(report, indent=2), encoding="utf-8")

    compact_summary = {"overall": report["overall"], "byTag": report["byTag"]}
    print(json.dumps(compact_summary, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
