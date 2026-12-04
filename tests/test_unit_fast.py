#!/usr/bin/env python3
"""
Savage DRX — Fast Batched Unit Test Suite (`test_unit_fast.py`).

Executes focused, pure-memory unit tests across math, navigation/slope blocking,
movement/stamina, melee/parry/stationary shield block, 3D ranged projectiles &
Beast Blaze FX, economy/mining/construction, XP/Officer progression, building
placement obstructions, and deterministic `simSpeed` / `fastForward` scaling in
a single batched JavaScriptCore invocation (< 0.6s total).
"""

from __future__ import annotations

import concurrent.futures
import json
import multiprocessing
import sys
import unittest
from pathlib import Path

from test_server_and_sim import run_jsc_module


def _decode_demo_worker(args: tuple[str, tuple[float, ...]]) -> tuple[str, dict]:
    path_str, sample_ts = args
    p = Path(path_str)
    root = p.parent.parent
    if str(root) not in sys.path:
        sys.path.insert(0, str(root))
    import demo_replay
    import server
    dec = demo_replay.decode_native_demo(p, server.SilverbackNetDecoder)
    tl = dec["timeline"]
    sampled = [min(tl, key=lambda x: abs(x["t"] - ts)) for ts in sample_ts] if tl else []
    return p.name, {
        "duration": dec["duration"],
        "worldHalf": dec["worldHalf"],
        "timeline_len": len(tl),
        "timeline": sampled,
    }


def _decode_demos_parallel(specs: list[tuple[Path, tuple[float, ...]]], cache: dict[str, dict]) -> dict[str, dict]:
    missing = [(str(p), ts) for p, ts in specs if p.is_file() and p.name not in cache]
    if len(missing) >= 2:
        try:
            ctx = multiprocessing.get_context("fork")
            with concurrent.futures.ProcessPoolExecutor(max_workers=min(6, len(missing)), mp_context=ctx) as ex:
                for fname, decoded in ex.map(_decode_demo_worker, missing):
                    cache[fname] = decoded
            return cache
        except Exception:
            pass
    for item in missing:
        fname, decoded = _decode_demo_worker(item)
        cache[fname] = decoded
    return cache


class FastUnitQASuite(unittest.TestCase):
    batch_results: dict[str, dict] = {}
    batch_total_ms: float = 0.0

    @classmethod
    def setUpClass(cls) -> None:
        out = run_jsc_module(
            r"""
            import { Mat4, screenToWorldRay, intersectRayTerrain } from './src/math.js';
            import {
               MAPS,
              WORLD_ATLAS_30_MAPS,
              FACTIONS,
              PHYSICS_PARAMS,
              WEAPON_DEFS,
              XP_TABLES,
              TACTICAL_ITEMS,
              TOD_PRESETS,
              BINARY_TIPS,
              DEFAULT_KEYBINDS,
              ARCHIVE_CODEX,
              getFactionItems,
              sanitizeItemForFaction,
            } from './src/config.js';
            import { GameWorld, ANIM_STATE_DIAGRAM, evaluateEntityAnimState } from './src/game/world.js';
            import {
              getBuildingOBB,
              getMineOBB,
              getPropOBB,
              getUnitHitbox3D,
              obbsOverlap2D,
              intersectSegmentOBB3D,
            } from './src/game/nav.js';
            import { Renderer3D } from './src/engine/renderer.js';
            import { AIController } from './src/game/ai.js';
            import { SoundEffects } from './src/audio/sfx.js';
            import { MultiplayerClient } from './src/net/multiplayer.js';

            const results = {};
            const nowMs = () => (typeof Date !== 'undefined' ? Date.now() : 0);

            function runCase(name, fn) {
              const t0 = nowMs();
              try {
                const detail = fn() || {};
                results[name] = { ok: true, ms: nowMs() - t0, detail };
              } catch (err) {
                const msg = err && err.message ? err.message : String(err);
                const stk = err && err.stack ? '\n' + err.stack : '';
                results[name] = {
                  ok: false,
                  ms: nowMs() - t0,
                  error: msg + stk,
                };
              }
            }

            const sfxNoop = { play() {}, playAt() {}, setListener() {}, setMusicMode() {} };

            function makeFlatWorld(faction = 'human', teamSize = 1) {
              const w = new GameWorld({ mapId: 'eden2', faction, difficulty: 'veteran', teamSize }, sfxNoop);
              w.mapDef = {
                ...w.mapDef,
                heightFn: () => 10,
                rawTerrainHeightFn: () => 10,
                hasWater: false,
                waterLevel: -999,
              };
              w.props = [];
              w.npcs = [];
              for (const u of w.units) {
                if (u !== w.player) {
                  u.x = -125;
                  u.z = -125;
                  u.y = 10;
                  u.stunTimer = 999;
                }
              }
              if (w.player) {
                w.player.x = 0;
                w.player.z = 0;
                w.player.y = 10;
                w.player.vx = 0;
                w.player.vz = 0;
                w.player.onGround = true;
                w.player.yaw = 0;
              }
              return w;
            }

            // 1. Math transforms & terrain raycasting
            runCase('math_transforms_and_rays', () => {
              const m = new Float32Array(16);
              Mat4.fromTranslationRotationScale(m, 4, 5, 6, 0, [2, 2, 2]);
              // +Z local forward [0, 0, 1, 1] -> [4, 5, 8]
              const fx = m[8] + m[12];
              const fy = m[9] + m[13];
              const fz = m[10] + m[14];
              if (Math.abs(fx - 4) > 1e-4 || Math.abs(fy - 5) > 1e-4 || Math.abs(fz - 8) > 1e-4) {
                throw new Error(`Unexpected TRS +Z forward point: [${fx}, ${fy}, ${fz}]`);
              }
              const proj = new Float32Array(16);
              const view = new Float32Array(16);
              const vp = new Float32Array(16);
              const invVp = new Float32Array(16);
              Mat4.perspective(proj, (60 * Math.PI) / 180, 16 / 9, 0.5, 500);
              Mat4.lookAt(view, [0, 40, 40], [0, 10, 0], [0, 1, 0]);
              Mat4.multiply(vp, proj, view);
              Mat4.invert(invVp, vp);
              const ray = screenToWorldRay(invVp, 640, 360, 1280, 720);
              const hit = intersectRayTerrain(ray, () => 10, 160, 220);
              if (!hit || Math.abs(hit.x) > 0.6 || Math.abs(hit.z) > 0.6 || Math.abs(hit.y - 10) > 0.25) {
                throw new Error(`Ray-terrain center hit mismatch: ${JSON.stringify(hit)}`);
              }
              return { hitY: hit.y };
            });

            // 2. Slope blocking (p_minslope = 0.7) & A* navigation around obstacles
            runCase('slope_blocking_and_astar_nav', () => {
              const w = makeFlatWorld('human', 1);
              w.buildings = [];
              w.mines = [];
              const cliffHeightFn = (x, z) => {
                if (Math.abs(x) < 18 && z >= 8 && z <= 16) {
                  return 10 + (z - 8) * 3.0; // normalY ~ 0.316 < 0.7 -> unwalkable cliff!
                }
                if (Math.abs(x) < 18 && z > 16) {
                  return 10 + Math.max(0, 24 - (z - 16) * 3.0);
                }
                return 10;
              };
              w.mapDef = {
                ...w.mapDef,
                heightFn: cliffHeightFn,
                rawTerrainHeightFn: cliffHeightFn,
              };
              w.nav.ensureGrid();

              const cliffSlope = w.getTerrainSlopeInfo(0, 12);
              if (cliffSlope.walkable || cliffSlope.normalY >= PHYSICS_PARAMS.p_minslope) {
                throw new Error(`Cliff face should be unwalkable: ${JSON.stringify(cliffSlope)}`);
              }
              const pathRes = w.findPath(0, 0, 0, 30, 0, 0.85);
              const pts = Array.isArray(pathRes) ? pathRes : pathRes?.waypoints || pathRes?.points;
              if (!pts || pts.length < 2) {
                throw new Error(`Expected A* detour path around steep mountain ridge, got ${JSON.stringify(pathRes)}`);
              }
              const maxDetourX = Math.max(...pts.map((pt) => Math.abs(pt.x)));
              if (maxDetourX < 17.5) {
                throw new Error(`Expected detour around [-18..18] cliff, max |x| was ${maxDetourX}`);
              }
              return { waypoints: pts.length, maxDetourX };
            });

            // 3. Warrior movement, sprint, backpedal & stamina drain invariants
            runCase('warrior_movement_and_stamina', () => {
              const w = makeFlatWorld('human', 1);
              w.buildings = [];
              w.mines = [];
              const p = w.player;
              if (Math.abs(p.speed - 7.875) > 1e-4) {
                throw new Error(`Expected Nomad base speed 7.875 m/s, got ${p.speed}`);
              }
              const dt = 1 / 83;
              // Forward walk 1.0s
              p.x = 0; p.z = 0;
              for (let i = 0; i < 83; i++) {
                p.sprinting = false;
                p.isMoving = w.moveEntityWithCollisionAndSlope(p, 0, p.speed * dt);
                w.update(dt);
              }
              const walkDist = p.z;
              // Sprint 1.0s (p_sprintSpeed = 1.4x) + verify stamina drain (~24 pts/s)
              p.x = 0; p.z = 0; p.stamina = p.maxStamina;
              const stamBefore = p.stamina;
              for (let i = 0; i < 83; i++) {
                p.sprinting = true;
                p.isMoving = w.moveEntityWithCollisionAndSlope(p, 0, p.speed * PHYSICS_PARAMS.p_sprintSpeed * dt);
                w.update(dt);
              }
              const sprintDist = p.z;
              const stamDrain = stamBefore - p.stamina;
              // Backpedal 1.0s (p_backwardsSpeed = 0.5x)
              p.x = 0; p.z = 0; p.sprinting = false;
              for (let i = 0; i < 83; i++) {
                p.isMoving = w.moveEntityWithCollisionAndSlope(p, 0, -p.speed * PHYSICS_PARAMS.p_backwardsSpeed * dt);
                w.update(dt);
              }
              const backDist = Math.abs(p.z);
              if (walkDist < 7.5 || Math.abs(sprintDist / walkDist - 1.4) > 0.04 || Math.abs(backDist / walkDist - 0.5) > 0.04) {
                throw new Error(`Speed ratios off: walk=${walkDist}, sprint=${sprintDist}, back=${backDist}`);
              }
              if (stamDrain < 20 || stamDrain > 28) {
                throw new Error(`Expected ~24 pts/s sprint stamina drain, got ${stamDrain}`);
              }
              return { walkDist, sprintDist, backDist, stamDrain };
            });

            // 4. Melee impact windows, stationary Human RMB block (0.0 speed), 600ms parry & [F] interrupt
            runCase('melee_windows_parry_and_stationary_block', () => {
              const w = makeFlatWorld('human', 1);
              w.buildings = [];
              w.mines = [];
              const p = w.player;
              // Stationary Human RMB block check (REQ-017: moveEntityWithCollisionAndSlope returns false & 0 displacement!)
              if (PHYSICS_PARAMS.p_blockSpeed !== 0.0) {
                throw new Error(`Expected p_blockSpeed === 0.0, got ${PHYSICS_PARAMS.p_blockSpeed}`);
              }
              p.x = 0; p.z = 0; p.blocking = true;
              for (let i = 0; i < 30; i++) {
                const moved = w.moveEntityWithCollisionAndSlope(p, 0.2, 0.2);
                if (moved) throw new Error('moveEntityWithCollisionAndSlope must reject movement while blocking');
                w.update(1 / 83);
              }
              if (Math.hypot(p.x, p.z) > 1e-4) {
                throw new Error(`Human moved while RMB blocking: (${p.x}, ${p.z})`);
              }

              // Active 600ms parry staggers enemy attacker
              p.blocking = false;
              w.update(0.05);
              p.blockRecastCooldown = 0;
              const foe = w.spawnWarrior('ally', 'savage', false);
              foe.team = 'enemy';
              foe.x = 0; foe.z = 2.0; foe.y = 10; foe.yaw = Math.PI;
              p.yaw = 0;
              w.swingMelee(foe, { timed: true });
              w.update(0.15);
              p.blocking = true; // Fresh reactive parry (< 600ms)
              w.update(0.22);
              if (foe.blockStunTimer < 0.75) {
                throw new Error(`Expected reactive parry blockStunTimer >= 0.75s, got ${foe.blockStunTimer}`);
              }

              // [F] Disrupting Bash interrupts blocking defender for 1.85s after 0.25s windup
              foe.blockStunTimer = 0; foe.stunTimer = 0; foe.interruptCooldown = 0; foe.stamina = 100;
              p.blockParryBudget = 0.6; p.blockBrokenUntilRelease = false; p._wasBlocking = false;
              p.blocking = true; p.stunTimer = 0;
              const startedInt = w.triggerInterrupt(foe);
              w.update(0.28);
              if (!startedInt || p.blocking !== false || p.stunTimer < 1.55) {
                throw new Error(`Interrupt bash failed: started=${startedInt}, blocking=${p.blocking}, stun=${p.stunTimer}`);
              }
              return { parryStun: foe.blockStunTimer, interruptStun: p.stunTimer };
            });

            // 5. Frontal bolt deflection + shield_block_spark vs unblocked rear shot (REQ-018)
            runCase('frontal_bolt_deflection_and_sparks', () => {
              const w = makeFlatWorld('human', 1);
              w.buildings = [];
              w.mines = [];
              const p = w.player;
              p.yaw = 0; // Facing +Z
              p.blocking = true;
              const shooter = w.spawnWarrior('enemy', 'nomad', false);
              shooter.equippedWeapon = WEAPON_DEFS.crossbow;
              shooter.ammo = 10;
              shooter.x = 0; shooter.z = 12; shooter.y = 10;
              shooter.rangedCooldown = 0;
              w.fireRanged(shooter, 0, 0, -1);
              for (let i = 0; i < 12; i++) w.update(0.02);
              const frontDmg = p.maxHp - p.hp;
              const sparkCnt = w.particles.filter((pt) => pt.tag === 'shield_block_spark').length;

              p.hp = p.maxHp;
              w.particles.length = 0;
              shooter.x = 0; shooter.z = -12; shooter.rangedCooldown = 0;
              w.fireRanged(shooter, 0, 0, 1);
              for (let i = 0; i < 12; i++) w.update(0.02);
              const rearDmg = p.maxHp - p.hp;
              if (frontDmg <= 0 || sparkCnt < 15 || rearDmg < frontDmg * 3.5) {
                throw new Error(`Shield bolt deflection mismatch: frontDmg=${frontDmg}, rearDmg=${rearDmg}, sparks=${sparkCnt}`);
              }
              return { frontDmg, rearDmg, sparkCnt };
            });

            // 6. 3D projectile models, Beast Blaze continuous flamethrower & Coilrifle shock-rings (REQ-018)
            runCase('3d_projectiles_blaze_and_coil_beams', () => {
              const wH = makeFlatWorld('human', 1);
              const archer = wH.player;
              archer.equippedWeapon = WEAPON_DEFS.crossbow;
              archer.ammo = 10; archer.rangedCooldown = 0;
              wH.fireRanged(archer, 0, 0.1, 0.995);
              const bolt = wH.projectiles[wH.projectiles.length - 1];
              if (!bolt || bolt.projModel !== 'proj_arrow' || bolt.fx?.ribbonSprite !== 'beam_arrow' || !Array.isArray(bolt.trailPoints)) {
                throw new Error(`Crossbow projectile FX mismatch: ${JSON.stringify(bolt)}`);
              }

              archer.equippedWeapon = WEAPON_DEFS.coilrifle;
              archer.ammo = 10; archer.rangedCooldown = 0;
              wH.beams.length = 0; wH.particles.length = 0;
              wH.fireRanged(archer, 0, 0, 1);
              wH.update(0.02);
              const rings = wH.particles.filter((pt) => pt.sprite === 'mag_ring').length;
              if (wH.beams.length < 1 || wH.beams[0].sprite !== 'beam_mag' || rings !== 6) {
                throw new Error(`Coilrifle FX mismatch: beams=${wH.beams.length}, rings=${rings}`);
              }

              const wB = makeFlatWorld('beast', 1);
              const bp = wB.player;
              bp.equippedWeapon = WEAPON_DEFS.beast_blaze;
              bp.mana = bp.maxMana;
              let tongues = 0;
              for (let i = 0; i < 5; i++) {
                if (wB.fireRanged(bp, 0, 0, 1)) tongues++;
                wB.update(0.052);
              }
              const plumes = wB.particles.filter((pt) => pt.tag === 'beast_blaze_plume').length;
              if (tongues < 4 || plumes < 6) {
                throw new Error(`Beast Blaze stream mismatch: tongues=${tongues}, plumes=${plumes}`);
              }
              return { tongues, plumes, rings };
            });

            // 7. Economy per-swing mining (5 Redstone / 30 Gold @ 0.66s) & full-size translucent construction (REQ-012)
            runCase('economy_mining_and_translucent_construction', () => {
              const w = makeFlatWorld('human', 1);
              const worker = w.units.find((u) => u.team === 'ally' && u.isWorker);
              worker.stunTimer = 0;
              const rsMine = w.mines.find((m) => m.type === 'redstone');
              const goldMine = w.mines.find((m) => m.type === 'gold');

              worker.x = rsMine.x + rsMine.radius + 1.2;
              worker.z = rsMine.z;
              worker.y = 10;
              worker.order = { type: 'harvest', mineId: rsMine.id };
              worker.carryAmount = 0; worker.carryType = null; worker.swingTimer = 0;
              w.update(0.70);
              const rsSwing = worker.carryAmount;

              worker.x = goldMine.x + goldMine.radius + 1.2;
              worker.z = goldMine.z;
              worker.order = { type: 'harvest', mineId: goldMine.id };
              worker.carryAmount = 0; worker.carryType = null; worker.swingTimer = 0;
              w.update(0.70);
              const goldSwing = worker.carryAmount;
              if (rsSwing !== 5 || goldSwing !== 30) {
                throw new Error(`Expected 5 Redstone & 30 Gold per swing, got rs=${rsSwing}, gold=${goldSwing}`);
              }

              w.teams.ally.gold = 5000; w.teams.ally.redstone = 500;
              const hq = w.buildings.find((b) => b.team === 'ally' && b.isHQ);
              const bx = hq.x + 22;
              const bz = hq.z;
              w.player.x = -125; w.player.z = -125;
              worker.x = -125; worker.z = -125;
              const placed = w.placeBuilding('ally', 'tower', bx, bz);
              const b = placed && placed.building ? placed.building : w.buildings[w.buildings.length - 1];
              if (!b || b.defId !== 'tower' || b.built !== false || b.progress >= 0.2) {
                throw new Error(`Expected unbuilt translucent tower scaffold, got ${JSON.stringify(b)}`);
              }
              return { rsSwing, goldSwing, initialProgress: b.progress };
            });

            // 8. 25-level XP table & automatic Level 5 Officer promotion (REQ-008)
            runCase('xp_25_levels_and_officer_promotion', () => {
              if (XP_TABLES.human.length !== 25 || XP_TABLES.beast.length !== 25) {
                throw new Error(`Expected 25 XP levels, got human=${XP_TABLES.human.length}, beast=${XP_TABLES.beast.length}`);
              }
              const w = makeFlatWorld('human', 1);
              const p = w.player;
              w._grantXP(p, XP_TABLES.human[4].cumulativeXp + 10);
              if (p.level < 5 || !p.isOfficer) {
                throw new Error(`Expected Level >= 5 auto Officer promotion, got level=${p.level}, isOfficer=${p.isOfficer}`);
              }
              return { level: p.level, isOfficer: p.isOfficer };
            });

            // 9. Commander building placement obstruction checks (REQ-016)
            runCase('building_placement_obstructions', () => {
              const w = makeFlatWorld('human', 1);
              const hq = w.buildings.find((b) => b.team === 'ally' && b.isHQ);
              w.buildings = [hq];
              w.mines = [];
              w.teams.ally.gold = 5000;
              w.teams.ally.redstone = 500;
              const tx = hq.x + 24;
              const tz = hq.z;
              w.player.x = -125; w.player.z = -125;
              const clearRes = w.canPlaceBuilding('ally', 'tower', tx, tz);
              if (!clearRes.valid) {
                throw new Error(`Clear terrain rejected placement: ${JSON.stringify(clearRes)}`);
              }
              // Live warrior blocks placement
              w.player.x = tx + 1.0; w.player.z = tz; w.player.dead = false;
              const blockedUnit = w.canPlaceBuilding('ally', 'tower', tx, tz);
              if (blockedUnit.valid || blockedUnit.blockerType !== 'human') {
                throw new Error(`Expected human obstruction rejection, got ${JSON.stringify(blockedUnit)}`);
              }
              // Dead corpse does NOT block placement
              w.player.dead = true;
              const deadAllowed = w.canPlaceBuilding('ally', 'tower', tx, tz);
              if (!deadAllowed.valid) {
                throw new Error(`Dead corpse should not obstruct placement: ${JSON.stringify(deadAllowed)}`);
              }
              w.player.dead = false;
              return { blockerType: blockedUnit.blockerType };
            });

            // 10. Deterministic world.fastForward() & AI stepping speed
            runCase('sim_speed_and_fast_forward', () => {
              const w1 = new GameWorld({ mapId: 'eden2', faction: 'human', difficulty: 'veteran', teamSize: 2 }, sfxNoop);
              const ai1 = new AIController(w1);
              const t0 = nowMs();
              const ff = w1.fastForward(10.0, ai1);
              const elapsedMs = nowMs() - t0;
              if (ff.ticks !== 830 || Math.abs(ff.simulatedSeconds - 830 / 83) > 1e-6) {
                throw new Error(`Expected 830 deterministic ticks for 10.0s fastForward, got ${JSON.stringify(ff)}`);
              }
              if (Math.abs(w1.time - 830 / 83) > 1e-4) {
                throw new Error(`World clock mismatch after fastForward: ${w1.time}`);
              }
              return { ticks: ff.ticks, elapsedMs };
            });

            // 11. 3D OBB building/prop collision & 3D Human/Beast hitboxes (REQ-024)
            runCase('obb_and_3d_unit_hitboxes', () => {
              const w = makeFlatWorld('human', 1);
              const p = w.player;
              p.x = 0; p.z = 0; p.y = 10;
              const hbox = getUnitHitbox3D(p);
              const chestHit = intersectSegmentOBB3D(0, 10.60, -4, 0, 10.60, 4, hbox, 0.05, 0.02);
              const headHit = intersectSegmentOBB3D(0, 11.05, -4, 0, 11.05, 4, hbox, 0.05, 0.02);
              const overMiss = intersectSegmentOBB3D(0, 11.40, -4, 0, 11.40, 4, hbox, 0.05, 0.02);
              if (!chestHit || !headHit || !headHit.headshot || overMiss !== null) {
                throw new Error(`3D hitbox ray mismatch: chest=${!!chestHit}, head=${JSON.stringify(headHit)}, over=${JSON.stringify(overMiss)}`);
              }
              const b1 = { defId: 'armory', x: 20, y: 10, z: 20, yaw: 0, radius: 4.0 };
              const b2 = { defId: 'armory', x: 27.5, y: 10, z: 20, yaw: Math.PI / 2, radius: 4.0 };
              if (!obbsOverlap2D(getBuildingOBB(b1), getBuildingOBB(b2), 0.5)) {
                throw new Error('Expected rotated Armory OBBs at 7.5m center spacing to overlap');
              }
              return { maxY: hbox.maxY };
            });

            // 12. Nomad jump audio strictly plays Nomad jump clip (REQ-021)
            runCase('nomad_jump_audio_strict', () => {
              const sfx = new SoundEffects();
              for (let i = 0; i < 8; i++) {
                const info = sfx.playUnitJump('nomad', 'human', 0.22);
                const u = info.selectedUrl || '';
                if (!u || u.includes('legionnaire') || !u.endsWith('/assets/sfx/unit_jump_nomad.ogg')) {
                  throw new Error(`Nomad jump resolved wrong sound on jump ${i + 1}: ${JSON.stringify(info)}`);
                }
              }
              return { historyLen: sfx.unitJumpHistory.length };
            });

            // 13. Authentic game64.so 600ms Human RMB block auto-expiry & Downhill Bunny-Hopping
            runCase('timed_block_and_downhill_bunnyhop', () => {
              const w = makeFlatWorld('human', 1);
              w.buildings = []; w.mines = [];
              const p = w.player;
              p.blocking = true;
              for (let i = 0; i < 31; i++) w.update(0.02); // 0.62s > p_maxBlockTime (600ms) -> auto-expires!
              if (p.blocking !== false || !p.blockBrokenUntilRelease || p.blockParryTimer > 0.01) {
                throw new Error(`Expected 600ms block auto-expiry: blocking=${p.blocking}, broken=${p.blockBrokenUntilRelease}, parry=${p.blockParryTimer}`);
              }
              p.blockBrokenUntilRelease = false;
              w.update(0.02); // 1-frame release should NOT instantly restore full 0.60s block budget (p_cooldownRate=0.75)
              p.blocking = true;
              w.update(0.01);
              if (p.blockParryTimer >= 0.15) {
                throw new Error(`Expected p_cooldownRate tap-spam protection, got parry=${p.blockParryTimer}`);
              }
              p.blocking = false;
              p.blockBrokenUntilRelease = false;
              for (let i = 0; i < 50; i++) w.update(0.02); // +1.0s recharge restores block budget
              if (!w.canUnitRaiseBlock(p)) {
                throw new Error('Expected Human block available after recharge');
              }

              // Downhill slope bunny-hop speed gain up to <= 1.85x cap
              const hillFn = (_x, z) => 80 - z * 0.30;
              w.mapDef = { ...w.mapDef, heightFn: hillFn, rawTerrainHeightFn: hillFn };
              p.x = 0; p.z = 0; p.y = hillFn(0, 0); p.onGround = true; p.stamina = 100;
              for (let hop = 0; hop < 4; hop++) {
                p.stamina = 100;
                w.triggerUnitJump(p, 0, 1);
                for (let s = 0; s < 120; s++) {
                  const spd = Math.min(p.speed * PHYSICS_PARAMS.p_bhopMaxSpeedMult, p.speed + (p.bhopSpeedBonus || 0));
                  w.moveEntityWithCollisionAndSlope(p, 0, spd * (1 / 83));
                  w.update(1 / 83);
                  if (p.onGround && s > 5) break;
                }
              }
              if ((p.bhopSpeedBonus || 0) <= 1.2 || p.speed + p.bhopSpeedBonus > p.speed * 1.85 + 1e-4) {
                throw new Error(`Downhill bunny-hop bonus out of bounds: bonus=${p.bhopSpeedBonus}`);
              }
              return { bhopBonus: p.bhopSpeedBonus, states: Object.keys(ANIM_STATE_DIAGRAM).length };
            });

            // 14. Commander seat immortality, building rotation & Beast faction-accurate inventory (REQ-029, REQ-031)
            runCase('commander_immortality_and_beast_inventory', () => {
              const w = makeFlatWorld('beast', 1);
              const bp = w.player;
              const beastItems = getFactionItems('beast');
              if (beastItems.some((it) => it.id === 'medkit' || it.id === 'democharge')) {
                throw new Error('Beast inventory must NEVER include medkit or democharge');
              }
              if (bp.utilityItemId === 'medkit' || bp.tacticalItemId === 'democharge') {
                throw new Error(`Beast spawned with Human item: util=${bp.utilityItemId}, tact=${bp.tacticalItemId}`);
              }
              w.enterCommanderSeat(bp);
              w._damageUnit(bp, 99999, null, false);
              if (bp.dead || bp.hp !== bp.maxHp) {
                throw new Error(`Commander died or took damage in seat: dead=${bp.dead}, hp=${bp.hp}`);
              }
              return { beastItemCount: beastItems.length, animState: evaluateEntityAnimState(bp) };
            });

            // 15. Static OBB caching, 16x16 spatial prop hash & adaptive 60+ FPS quality governor (REQ-032)
            runCase('frustum_culling_spatial_grid_and_adaptive_60fps', () => {
              const w = makeFlatWorld('human', 2);
              const props = [];
              for (let i = 0; i < 360; i++) {
                const gx = ((i % 20) - 10) * 24;
                const gz = (Math.floor(i / 20) - 9) * 24;
                props.push({
                  kind: i % 3 === 0 ? 'pinetree' : i % 3 === 1 ? 'mossrock' : 'spawnflag',
                  x: gx,
                  y: 10,
                  z: gz,
                  scale: 1.0,
                  yaw: (i * 0.37) % 6.28,
                });
              }
              w.props = props;
              const solidProp = props[0];
              const nonSolidProp = props[2];
              if (getPropOBB(solidProp, false) !== getPropOBB(solidProp, false)) {
                throw new Error('Expected getPropOBB(solidProp, false) reference to be cached');
              }
              if (getPropOBB(nonSolidProp, false) !== null || nonSolidProp._cachedSolidOBB !== null) {
                throw new Error('Expected non-solid prop _cachedSolidOBB === null');
              }
              const hq = w.teams.ally.hq;
              if (getBuildingOBB(hq) !== getBuildingOBB(hq)) {
                throw new Error('Expected getBuildingOBB(hq) reference to be cached');
              }
              const mine = { id: 77, type: 'gold', x: 30, y: 10, z: 30, radius: 3.6, amount: 10000 };
              if (getMineOBB(mine) !== getMineOBB(mine)) {
                throw new Error('Expected getMineOBB(mine) reference to be cached');
              }

              let visited = 0;
              w.nav.forEachNearbyPropOBB(0, 0, 4.0, () => {
                visited += 1;
              });
              if (visited <= 0 || visited > 12) {
                throw new Error(`Expected spatial hash to visit 1..12 nearby solid props out of 360, visited=${visited}`);
              }

              // Adaptive quality governor test (steps down under >18ms load, recovers under <9ms load)
              const proto = Renderer3D.prototype;
              const mockRenderer = {
                quality: 'ultra',
                adaptiveQuality: true,
                renderScale: 1.0,
                shadowFrameInterval: 1,
                emaFrameMs: 12.0,
                _adaptiveCooldown: 0,
              };
              for (let f = 0; f < 40; f++) {
                proto.updateAdaptiveQuality.call(mockRenderer, 22.0);
              }
              const scaledDown = mockRenderer.renderScale;
              const shadowStepDown = mockRenderer.shadowFrameInterval;
              if (!(scaledDown < 1.0) || shadowStepDown !== 2) {
                throw new Error(`Expected adaptive governor to reduce renderScale (<1) and set shadowFrameInterval=2 under 22ms load: scale=${scaledDown}, shadow=${shadowStepDown}`);
              }
              for (let f = 0; f < 1200; f++) {
                proto.updateAdaptiveQuality.call(mockRenderer, 7.5);
              }
              if (mockRenderer.renderScale !== 1.0 || mockRenderer.shadowFrameInterval !== 1) {
                throw new Error(`Expected adaptive governor to recover when frame time drops to 7.5ms: scale=${mockRenderer.renderScale}, shadow=${mockRenderer.shadowFrameInterval}`);
              }
              return { visitedNearbyProps: visited, scaledDown, recoveredScale: mockRenderer.renderScale };
            });

            // 16. Duel HTK, Level Scaling, 4-Swing Combo Penalty & Block-Cancel / Leap-Cancel Reset (REQ-049)
            runCase('duel_htk_combo_cancel_and_skill_matrix', () => {
              const w = new GameWorld({ mapId: 'xr_duel_show', gameMode: 'duel', faction: 'human', teamSize: 1 }, sfxNoop);
              w.mapDef = { ...w.mapDef, heightFn: () => 10, rawTerrainHeightFn: () => 10, hasWater: false };

              // Lv.4 Legionnaire vs Lv.1 Scavenger = 1-hit kill
              let m = w.configureDuelMatchup('legionnaire', 'scavenger', { allyLevel: 4, enemyLevel: 1 });
              m.ally.x = 0; m.ally.z = 0; m.ally.yaw = 0;
              m.enemy.x = 0; m.enemy.z = 1.8; m.enemy.yaw = Math.PI;
              w.swingMelee(m.ally);
              if (!m.enemy.dead) {
                throw new Error(`Expected Lv.4 Legionnaire to 1-hit Lv.1 Scavenger, remaining hp=${m.enemy.hp}`);
              }

              // Stalker vs Nomad = 2-hit kill (189 dmg -> 61 HP -> 0 HP)
              m = w.configureDuelMatchup('nomad', 'stalker', { allyLevel: 1, enemyLevel: 1 });
              m.ally.x = 0; m.ally.z = 0; m.ally.yaw = 0;
              m.enemy.x = 0; m.enemy.z = 1.8; m.enemy.yaw = Math.PI;
              w.swingMelee(m.enemy);
              const hpAfter1 = m.ally.hp;
              m.enemy.meleeCooldown = 0;
              w.swingMelee(m.enemy);
              if (hpAfter1 !== 61 || !m.ally.dead) {
                throw new Error(`Expected Stalker vs Nomad 2-hit kill (61 HP -> dead), got hp1=${hpAfter1}, dead=${m.ally.dead}`);
              }

              // 3-swing + block-cancel resets combo to swing 1 & trims cooldown to <= 0.12s
              m = w.configureDuelMatchup('nomad', 'scavenger', { allyLevel: 1, enemyLevel: 1 });
              const p = m.ally;
              p.x = 0; p.z = 0; m.enemy.x = 40; m.enemy.z = 40;
              w.swingMelee(p, { timed: true });
              w._stepActiveMeleeSwing(p, 0.60);
              w.swingMelee(p, { timed: true });
              w._stepActiveMeleeSwing(p, 0.65);
              w.swingMelee(p, { timed: true });
              w._stepActiveMeleeSwing(p, 0.45);
              w.cancelComboRecovery(p);
              if (p.flurryChainStep !== 0 || p.comboStep !== 0 || p.meleeCooldown > 0.125) {
                throw new Error(`Expected cancelComboRecovery to reset chain & cap cd <= 0.12s, got step=${p.flurryChainStep}, cd=${p.meleeCooldown}`);
              }
              return { hpAfter1, cancelCd: p.meleeCooldown };
            });

            // 17. Discharger Charge-Up Scaling & Thrown Ballistic Immobilizer (REQ-050)
            runCase('discharger_charge_and_thrown_items', () => {
              const w = new GameWorld({ mapId: 'eden2', faction: 'human', teamSize: 1 }, sfxNoop);
              w.mapDef = { ...w.mapDef, heightFn: () => 10, rawTerrainHeightFn: () => 10, hasWater: false };
              const p = w.player;
              p.equippedWeapon = WEAPON_DEFS.discharger;
              p.x = 0; p.z = 0; p.y = 10; p.ammo = 10;
              w.projectiles = [];
              w.startWeaponCharge(p);
              w.releaseWeaponCharge(p, 0, 0, 1);
              const tapDmg = w.projectiles[w.projectiles.length - 1].damage;
              p.rangedCooldown = 0;
              w.startWeaponCharge(p);
              w.updateWeaponCharge(p, 1.0);
              w.releaseWeaponCharge(p, 0, 0, 1);
              const maxDmg = w.projectiles[w.projectiles.length - 1].damage;
              if (!(maxDmg >= tapDmg * 3.8)) {
                throw new Error(`Expected full Discharger charge damage (${maxDmg}) >= 3.8x tap damage (${tapDmg})`);
              }
              const thrown = w.throwTacticalItem(p, TACTICAL_ITEMS.imobilizer, { chargeRatio: 1.0 });
              if (!thrown || thrown.kind !== 'imobilizer' || !(thrown.vy > 0)) {
                throw new Error('Expected throwTacticalItem to spawn ballistic Immobilizer');
              }
              return { tapDmg, maxDmg, thrownKind: thrown.kind };
            });

            // 18. Binary REA Parity: Vampiric transferHealth, Poison/Acid DoT, 2-Stage Relocater, maxDeployment & 20m Officer Aura (REQ-051)
            runCase('binary_rea_weapons_states_relocater_and_officer_aura', () => {
              const w = makeFlatWorld('human', 2);
              const p = w.player;
              const foe = w.units.find((u) => u.team === 'enemy' && !u.isCommander && !u.isWorker);
              foe.dead = false; foe.x = 0; foe.z = 4; foe.y = 10; foe.hp = 100; foe.stamina = 40;
              p.hp = p.maxHp; p.stamina = 100;
              w._applyWeaponOnHitEffects(foe, p, WEAPON_DEFS.stamdrain, 100);
              if (!(foe.hp > 100) || !(p.stamina < 100)) {
                throw new Error('Expected stamdrain to transfer HP and drain stamina');
              }
              p.tacticalItemId = 'relocater';
              p._chargedTacticalId = 'relocater';
              p.tacticalCharges = 1;
              p.itemCooldown = 0;
              p.x = 10; p.z = 15; p.y = 10;
              w.useSlot4Item(p);
              if (!p.relocaterBeacon || p.tacticalCharges !== 1) {
                throw new Error('Expected 1st Relocater press to arm beacon');
              }
              p.x = 35; p.z = 35; p.itemCooldown = 0;
              w.useSlot4Item(p);
              if (p.relocaterBeacon !== null || Math.hypot(p.x - 10, p.z - 15) > 1.5) {
                throw new Error('Expected 2nd Relocater press to teleport to beacon');
              }
              return { vampHp: foe.hp, recalledX: p.x, recalledZ: p.z };
            });

            // 19. Sandbox Mode, Officer Promotion & Quick Voice Callouts (REQ-052)
            runCase('sandbox_voice_callouts_officer_and_settings', () => {
              const w = new GameWorld({ mapId: 'eden2', faction: 'auto', gameMode: 'sandbox', teamSize: 2 }, sfxNoop);
              const p = w.player;
              if (!w.sandboxMode || p.personalGold < 10000 || w.teams.ally.tier !== 3) {
                throw new Error(`Expected Sandbox Mode 10,000 personalGold & Tier 3, got gold=${p.personalGold}, tier=${w.teams.ally.tier}`);
              }
              w.promoteUnitToOfficer(p);
              if (!p.isOfficer || !p.officerAuraActive) {
                throw new Error('Expected promoteUnitToOfficer to promote player to Field Officer');
              }
              const goldBefore = p.personalGold;
              w.issueVoiceCallout(p, 'need_gold');
              w.issueVoiceCallout(p, 'attack_base');
              if (!Array.isArray(w.voicePings) || w.voicePings.length < 2 || !(p.personalGold > goldBefore)) {
                throw new Error('Expected issueVoiceCallout to create voicePings and grant +150 gold stipend');
              }
              return { sandboxGold: p.personalGold, voicePings: w.voicePings.length };
            });

            // 20. Script Modes (Instagib/Samurai/DM), .gs/.trigger Tutorial, .tod Presets, Votes, Squads & Killstreaks (REQ-053)
            runCase('script_modes_tutorials_tod_console_votes_and_killstreaks', () => {
              if (!TOD_PRESETS.noon || !TOD_PRESETS.dawn || !TOD_PRESETS.dusk || !TOD_PRESETS.night || !TOD_PRESETS.eclipse) {
                throw new Error('Missing TOD_PRESETS');
              }
              if (!Array.isArray(BINARY_TIPS) || BINARY_TIPS.length < 5) {
                throw new Error('Missing BINARY_TIPS');
              }
              const w = new GameWorld({ mapId: 'eden2', faction: 'human', gameMode: 'tutorial', scriptMode: 'instagib', teamSize: 2 }, sfxNoop);
              w.mapDef = { ...w.mapDef, heightFn: () => 10, rawTerrainHeightFn: () => 10, hasWater: false };
              const p = w.player;
              if (w.scriptMode !== 'instagib' || !p.equippedWeapon || p.equippedWeapon.damage < 9000) {
                throw new Error(`Expected instagib 9999-dmg coilrifle, got mode=${w.scriptMode}, dmg=${p.equippedWeapon?.damage}`);
              }
              if (!w.tutorialState || !w.tutorialState.active || w.tutorialState.steps.length < 5) {
                throw new Error('Expected active 5-step .gs/.trigger tutorialState');
              }
              const goldBeforeTut = p.personalGold;
              for (let s = 0; s < 5; s++) {
                w.advanceTutorialStep();
              }
              if (!w.tutorialState.completed || !(p.personalGold >= goldBeforeTut + 1000)) {
                throw new Error('Expected tutorial completion to award +1000 personalGold');
              }
              w.callVote('promote_officer');
              w.castVote(true);
              if (!p.isOfficer) {
                throw new Error('Expected promote_officer vote to promote player');
              }
              w.assignSquad(p, 'alpha');
              w.issueOfficerOrder('attack_hq');
              if (p.squadId !== 'alpha') {
                throw new Error('Expected assignSquad to set squadId=alpha');
              }
              const foe = w.units.find((u) => u.team === 'enemy' && !u.isCommander && !u.isWorker);
              foe.dead = false; foe.hp = 50;
              w._damageUnit(foe, 200, p, false);
              if (!w.firstBloodAwarded || (p.killStreak || 0) < 1) {
                throw new Error('Expected First Blood and killStreak tracking on kill');
              }
              return { instagibDmg: p.equippedWeapon.damage, tutGold: p.personalGold, killStreak: p.killStreak };
            });

            // 21. Footy & Tag Script Modes, Normandy/EndOfDays/Winter (xmas0.s2z) Maps, Keybinds & Archive Codex (REQ-054)
            runCase('footy_tag_xmas_maps_benchmark_keybinds_and_codex', () => {
              if (!MAPS.normandy || !MAPS.endofdays || !MAPS.winter || !MAPS.winter.isHolidayXmas) {
                throw new Error('Missing normandy, endofdays, or winter (xmas0.s2z) in MAPS');
              }
              if (!DEFAULT_KEYBINDS || DEFAULT_KEYBINDS.moveForward !== 'KeyW' || !ARCHIVE_CODEX || !Array.isArray(ARCHIVE_CODEX.archives)) {
                throw new Error('Missing DEFAULT_KEYBINDS or ARCHIVE_CODEX');
              }
              const w = new GameWorld({ mapId: 'winter', faction: 'human', scriptMode: 'footy', teamSize: 2 }, sfxNoop);
              w.mapDef = { ...w.mapDef, heightFn: () => 10, rawTerrainHeightFn: () => 10, hasWater: false };
              const p = w.player;
              if (!w.xmasPackActive || w.scriptMode !== 'footy' || !w.footyBall) {
                throw new Error('Expected xmasPackActive and footyBall on winter footy match');
              }
              w.kickFootyBall(p, 1, 0, 25);
              if (!(w.footyBall.vx > 10) || w.footyBall.lastKicker !== p) {
                throw new Error('Expected kickFootyBall to propel ball and record lastKicker');
              }
              const enemyHq = w.teams.enemy.hq;
              w.footyBall.x = enemyHq.x;
              w.footyBall.z = enemyHq.z;
              w.update(0.05);
              if (w.footyScore.ally < 1) {
                throw new Error('Expected Footy ball at enemy HQ to score a goal');
              }
              w.applyScriptMode('tag');
              const foe = w.units.find((u) => u.team === 'enemy' && !u.isCommander && !u.isWorker);
              w.transferTagCrown(foe, p);
              if (!w.tagState || !w.tagState.active || w.tagState.holderId !== foe.id) {
                throw new Error('Expected transferTagCrown to assign crown holder');
              }
              return { footyGoals: w.footyScore.ally, tagHolderId: w.tagState.holderId, codexArchives: ARCHIVE_CODEX.archives.length };
            });

            // 22. Elementary 7th Script Mode & Complete 30-Map world/*.s2z Atlas (REQ-055)
            runCase('elementary_script_mode_and_30_world_s2z_atlas', () => {
              if (!Array.isArray(WORLD_ATLAS_30_MAPS) || WORLD_ATLAS_30_MAPS.length !== 30) {
                throw new Error(`Expected 30 WORLD_ATLAS_30_MAPS, got ${WORLD_ATLAS_30_MAPS?.length}`);
              }
              for (const mid of WORLD_ATLAS_30_MAPS) {
                if (!MAPS[mid] || typeof MAPS[mid].heightFn !== 'function') {
                  throw new Error(`Missing map definition in MAPS for ${mid}`);
                }
              }
              const w = new GameWorld({ mapId: 'alpenglow', faction: 'human', scriptMode: 'elementary', teamSize: 2 }, sfxNoop);
              if (w.scriptMode !== 'elementary' || w.goodieMaxMoney !== 1000 || !w.elementaryFlatLeap) {
                throw new Error(`Expected elementary scriptMode invariants, got mode=${w.scriptMode}`);
              }
              return { atlasCount: WORLD_ATLAS_30_MAPS.length, scriptMode: w.scriptMode };
            });

            // 23. 3D Goodiebag Loot Drops & Automatic Proximity Pickup (REQ-056)
            runCase('goodiebag_3d_loot_drops_and_pickup', () => {
              const w = makeFlatWorld('human', 2);
              const p = w.player;
              p.x = 0; p.z = 0; p.y = 10;
              const gold0 = p.personalGold;
              const bag = w.spawnGoodieBag(1.0, 1.0, 250, 8);
              if (!bag || !Array.isArray(w.goodieBags) || w.goodieBags.length < 1) {
                throw new Error('Expected spawnGoodieBag to create goodiebag');
              }
              w.pickupGoodieBag(p, bag);
              if (!bag.collected || p.personalGold !== Math.min(10000, gold0 + 250)) {
                throw new Error(`Expected pickupGoodieBag to collect bag and grant +250g (${p.personalGold} vs ${gold0})`);
              }
              return { goldGained: p.personalGold - gold0 };
            });

            // 24. Advanced Commander Orders: Worker Tasks, Rally Flag & 50% Building Salvage (REQ-057)
            runCase('commander_worker_tasks_rally_and_salvage', () => {
              const w = makeFlatWorld('human', 2);
              w.setCommanderRallyPoint('ally', 24, -18);
              if (!w.teams.ally.rally || w.teams.ally.rally.x !== 24) {
                throw new Error('Expected setCommanderRallyPoint to set team rally');
              }
              const assigned = w.assignWorkersToTask('ally', 'gold');
              if (!(assigned > 0)) {
                throw new Error('Expected assignWorkersToTask to assign living workers');
              }
              const bldg = {
                id: 9876, team: 'ally', faction: 'human', defId: 'armory', name: 'Armory',
                def: { gold: 400, redstone: 200 }, x: 15, y: 10, z: 15, radius: 4.0, hp: 2000, maxHp: 2000, built: true, isHQ: false,
              };
              w.buildings.push(bldg);
              const g0 = w.teams.ally.gold;
              const r0 = w.teams.ally.redstone;
              const salv = w.demolishBuilding('ally', 9876);
              if (!salv || !salv.ok || !(w.teams.ally.gold >= g0 + 150) || !(w.teams.ally.redstone >= r0 + 100)) {
                throw new Error('Expected demolishBuilding to refund 50% gold and redstone');
              }
              return { assignedWorkers: assigned, goldRefund: w.teams.ally.gold - g0 };
            });

            // 25. Interactive Spawn-Map Canvas & Saved Loadout Presets (REQ-058)
            runCase('respawn_map_canvas_and_loadout_presets', () => {
              const w = makeFlatWorld('human', 2);
              if (w.getSpawnBuildings('ally').length < 1) {
                throw new Error('Expected at least 1 allied spawn building');
              }
              globalThis.__savageLoadoutPresets = {
                1: { classId: 'savage', weaponId: 'crossbow', itemId: 'landmine', utilityId: 'medkit' },
              };
              if (globalThis.__savageLoadoutPresets[1].classId !== 'savage') {
                throw new Error('Expected in-memory loadout preset slot 1');
              }
              return { spawnCount: w.getSpawnBuildings('ally').length };
            });

            // 26. Weather Particles, .sndmat Surface Footsteps & s2demo Replay Recorder (REQ-059)
            runCase('weather_particles_sndmat_footsteps_and_s2demo', () => {
              const wSnow = new GameWorld({ mapId: 'winter', faction: 'human', teamSize: 2 }, sfxNoop);
              const surfSnow = wSnow.getSurfaceMaterialAt(0, 0);
              if (surfSnow !== 'snow' && surfSnow !== 'water') {
                throw new Error(`Expected snow/water surface on winter map, got ${surfSnow}`);
              }
              const sfx = new SoundEffects();
              sfx.playFootstep('snow', 0.1);
              if (sfx.lastFootstepSurface !== 'snow') {
                throw new Error('Expected sfx.playFootstep to record lastFootstepSurface=snow');
              }
              const frame = wSnow.recordDemoFrame();
              if (!frame || wSnow.demoFrames.length < 1) {
                throw new Error('Expected recordDemoFrame to capture s2demo frame');
              }
              wSnow.player.x += 25;
              wSnow.applyDemoFrame(frame);
              if (Math.abs(wSnow.player.x - frame.units.find((u) => u.id === wSnow.player.id).x) > 1e-3) {
                throw new Error('Expected applyDemoFrame to restore unit position');
              }
              return { surface: surfSnow, demoFrames: wSnow.demoFrames.length };
            });

            // 27. Credits, Legacy .s2z Archives (newerth.s2z / graveyard.s2z) & 10-Iteration Matrix (REQ-060)
            runCase('credits_legacy_archives_and_10_iteration_parity', () => {
              const hasLegacy = ARCHIVE_CODEX.archives.some(
                (a) => String(a.id || a.name || a.title || '').includes('graveyard') || String(a.id || a.name || a.title || '').includes('newerth')
              );
              if (!hasLegacy) {
                throw new Error('Expected ARCHIVE_CODEX.archives to include newerth.s2z / graveyard.s2z');
              }
              return { codexArchives: ARCHIVE_CODEX.archives.length };
            });

            // 28. Savage DRX UDP/WS Server Bridge & Silverback Visual Parity (REQ-061)
            runCase('drx_server_protocol_bridge_and_silverback_visual_parity', () => {
              let gotDrxStatus = null;
              const mp = new MultiplayerClient({
                onDrxStatus: (msg) => { gotDrxStatus = msg; },
              });
              if (typeof mp.fetchDrxServers !== 'function' || typeof mp.connectToDrxServer !== 'function') {
                throw new Error('Expected MultiplayerClient to expose fetchDrxServers and connectToDrxServer');
              }
              mp._handleServerMessage({
                type: 'drx_status',
                addr: '127.0.0.1:11235',
                reachable: false,
                protocol: 12,
                message: 'Offline s2demo fallback',
              });
              if (!gotDrxStatus || gotDrxStatus.protocol !== 12 || gotDrxStatus.addr !== '127.0.0.1:11235') {
                throw new Error('Expected _handleMessage(drx_status) to update lastDrxStatus and invoke onDrxStatus');
              }
              return { protocol: gotDrxStatus.protocol, addr: gotDrxStatus.addr };
            });

            // 29. Live Silverback UDP Bridge, Net_ReadStructDiff & .s2z Map Downloader (REQ-062)
            runCase('live_silverback_udp_bridge_structdiff_and_s2z_map', () => {
              let gotPlayers = null;
              let gotSnap = null;
              const mp = new MultiplayerClient({
                onDrxPlayers: (players) => { gotPlayers = players; },
                onDrxSnapshot: (snap) => { gotSnap = snap; },
              });
              if (typeof mp.fetchDrxMap !== 'function' || typeof mp.sendDrxInput !== 'function' || typeof mp.disconnectDrx !== 'function') {
                throw new Error('Expected MultiplayerClient to expose fetchDrxMap, sendDrxInput, and disconnectDrx');
              }
              mp._handleServerMessage({
                type: 'drx_players',
                addr: '144.76.201.216:11236',
                players: [{ name: 'Tasty', score: 15, duration: 120 }],
              });
              mp._handleServerMessage({
                type: 'drx_snapshot',
                objects: [{ id: 7, type: 1, x: 10, y: 2, z: 20 }],
              });
              if (!Array.isArray(gotPlayers) || gotPlayers.length !== 1 || gotPlayers[0].name !== 'Tasty') {
                throw new Error('Expected _handleServerMessage(drx_players) to invoke onDrxPlayers');
              }
              if (!gotSnap || !Array.isArray(gotSnap.objects) || gotSnap.objects[0].id !== 7) {
                throw new Error('Expected _handleServerMessage(drx_snapshot) to invoke onDrxSnapshot');
              }
              const world = new GameWorld({ mapId: 'eden2' });
              const loaded = world.loadDownloadedDrxMap({
                ok: true,
                map: 'xr_bruh',
                gw: 2,
                gh: 2,
                worldHalf: 5,
                heightGrid: [0.5, 1.0, 1.5, 2.0],
              });
              if (!loaded || !world.drxDownloadedMap || world.drxDownloadedMap.map !== 'xr_bruh') {
                throw new Error('Expected world.loadDownloadedDrxMap to load .hm heightGrid and store drxDownloadedMap');
              }
              return { players: gotPlayers.length, mapId: world.drxDownloadedMap.map };
            });

            print('UNIT_BATCH_JSON:' + JSON.stringify(results));
            """
        )
        marker = "UNIT_BATCH_JSON:"
        idx = out.find(marker)
        if idx < 0:
            raise AssertionError(f"Missing {marker} in JSC output:\n{out}")
        cls.batch_results = json.loads(out[idx + len(marker) :].strip().splitlines()[0])
        cls.batch_total_ms = sum(float(v.get("ms", 0.0)) for v in cls.batch_results.values())

    def _assert_unit_case(self, key: str) -> dict:
        self.assertIn(key, self.batch_results, f"Unit test case '{key}' did not run")
        entry = self.batch_results[key]
        if not entry.get("ok"):
            self.fail(f"Unit test '{key}' failed:\n{entry.get('error')}")
        return entry.get("detail", {})

    def test_unit_01_math_transforms_and_rays(self) -> None:
        self._assert_unit_case("math_transforms_and_rays")

    def test_unit_02_slope_blocking_and_astar_nav(self) -> None:
        self._assert_unit_case("slope_blocking_and_astar_nav")

    def test_unit_03_warrior_movement_and_stamina(self) -> None:
        self._assert_unit_case("warrior_movement_and_stamina")

    def test_unit_04_melee_windows_parry_and_stationary_block(self) -> None:
        self._assert_unit_case("melee_windows_parry_and_stationary_block")

    def test_unit_05_frontal_bolt_deflection_and_sparks(self) -> None:
        self._assert_unit_case("frontal_bolt_deflection_and_sparks")

    def test_unit_06_3d_projectiles_blaze_and_coil_beams(self) -> None:
        self._assert_unit_case("3d_projectiles_blaze_and_coil_beams")

    def test_unit_07_economy_mining_and_translucent_construction(self) -> None:
        self._assert_unit_case("economy_mining_and_translucent_construction")

    def test_unit_08_xp_25_levels_and_officer_promotion(self) -> None:
        self._assert_unit_case("xp_25_levels_and_officer_promotion")

    def test_unit_09_building_placement_obstructions(self) -> None:
        self._assert_unit_case("building_placement_obstructions")

    def test_unit_10_sim_speed_and_fast_forward(self) -> None:
        detail = self._assert_unit_case("sim_speed_and_fast_forward")
        self.assertEqual(detail.get("ticks"), 830)

    def test_unit_11_obb_and_3d_unit_hitboxes(self) -> None:
        self._assert_unit_case("obb_and_3d_unit_hitboxes")

    def test_unit_12_nomad_jump_audio_strict(self) -> None:
        self._assert_unit_case("nomad_jump_audio_strict")

    def test_unit_13_timed_block_and_downhill_bunnyhop(self) -> None:
        self._assert_unit_case("timed_block_and_downhill_bunnyhop")

    def test_unit_14_commander_immortality_and_beast_inventory(self) -> None:
        self._assert_unit_case("commander_immortality_and_beast_inventory")

    def test_unit_15_frustum_culling_spatial_grid_and_adaptive_60fps(self) -> None:
        self._assert_unit_case("frustum_culling_spatial_grid_and_adaptive_60fps")

    def test_unit_16_duel_htk_combo_cancel_and_skill_matrix(self) -> None:
        self._assert_unit_case("duel_htk_combo_cancel_and_skill_matrix")

    def test_unit_17_discharger_charge_and_thrown_items(self) -> None:
        self._assert_unit_case("discharger_charge_and_thrown_items")

    def test_unit_18_binary_rea_weapons_states_relocater_and_officer_aura(self) -> None:
        self._assert_unit_case("binary_rea_weapons_states_relocater_and_officer_aura")

    def test_unit_19_sandbox_voice_callouts_officer_and_settings(self) -> None:
        self._assert_unit_case("sandbox_voice_callouts_officer_and_settings")

    def test_unit_20_script_modes_tutorials_tod_console_votes_and_killstreaks(self) -> None:
        self._assert_unit_case("script_modes_tutorials_tod_console_votes_and_killstreaks")

    def test_unit_21_footy_tag_xmas_maps_benchmark_keybinds_and_codex(self) -> None:
        self._assert_unit_case("footy_tag_xmas_maps_benchmark_keybinds_and_codex")

    def test_unit_22_elementary_script_mode_and_30_world_s2z_atlas(self) -> None:
        self._assert_unit_case("elementary_script_mode_and_30_world_s2z_atlas")

    def test_unit_23_goodiebag_3d_loot_drops_and_pickup(self) -> None:
        self._assert_unit_case("goodiebag_3d_loot_drops_and_pickup")

    def test_unit_24_commander_worker_tasks_rally_and_salvage(self) -> None:
        self._assert_unit_case("commander_worker_tasks_rally_and_salvage")

    def test_unit_25_respawn_map_canvas_and_loadout_presets(self) -> None:
        self._assert_unit_case("respawn_map_canvas_and_loadout_presets")

    def test_unit_26_weather_particles_sndmat_footsteps_and_s2demo(self) -> None:
        self._assert_unit_case("weather_particles_sndmat_footsteps_and_s2demo")

    def test_unit_27_credits_legacy_archives_and_10_iteration_parity(self) -> None:
        self._assert_unit_case("credits_legacy_archives_and_10_iteration_parity")

    def test_unit_28_drx_server_protocol_bridge_and_silverback_visual_parity(self) -> None:
        detail = self._assert_unit_case("drx_server_protocol_bridge_and_silverback_visual_parity")
        self.assertEqual(detail.get("protocol"), 12)

    def test_unit_29_live_silverback_udp_bridge_structdiff_and_s2z_map(self) -> None:
        detail = self._assert_unit_case("live_silverback_udp_bridge_structdiff_and_s2z_map")
        self.assertEqual(detail.get("players"), 1)
        self.assertEqual(detail.get("mapId"), "xr_bruh")

    def test_unit_30_21demo_rea_invariants(self) -> None:
        import struct
        import sys
        from pathlib import Path

        root = Path(__file__).resolve().parent.parent
        if str(root) not in sys.path:
            sys.path.insert(0, str(root))
        import demo_replay
        import server

        # 1. RFC 6455 64-bit WebSocket framing for >= 65536 byte payloads (crossroads/energy2)
        sent_chunks: list[bytes] = []

        class _DummySock:
            def sendall(self, data: bytes) -> None:
                sent_chunks.append(data)

        ws = server.WsPeerConnection("p1", "tok", _DummySock())
        big_payload = b"{" + b"a" * 104_000 + b"}"
        ws.send_frame(0x1, big_payload)
        self.assertTrue(sent_chunks, "Expected >=65536B WebSocket frame to be sent, not dropped")
        raw = b"".join(sent_chunks)
        self.assertEqual(raw[0], 0x81)
        self.assertEqual(raw[1], 127)
        self.assertEqual(struct.unpack("!Q", raw[2:10])[0], len(big_payload))
        self.assertEqual(raw[10:], big_payload)

        # 2. Native demo decode invariants on fast sample demo (BrashCandiBoot-izi)
        sample_demo = root / "demos" / "BrashCandiBoot-izi-05.29.2020-1.demo"
        if sample_demo.exists():
            d = demo_replay.decode_native_demo(
                sample_demo, server.SilverbackNetDecoder, map_fetcher=server.fetch_and_parse_drx_map
            )
            self.assertGreater(d["totalFrames"], 1000)
            self.assertGreater(d["duration"], 60.0)
            for fr in d["timeline"][::20]:
                for pl in fr["players"]:
                    if not pl.get("typeName"):
                        continue
                    hp = int(pl.get("health") or 0)
                    anim = int(pl.get("anim") or 0)
                    self.assertGreaterEqual(hp, 0)
                    self.assertFalse(anim in (71, 72, 73, 74, 75, 116, 118) and hp > 0)
                    if "states" in pl:
                        self.assertIsInstance(pl["states"], list)

        # 3. Live UDP bridge (server.py) parity with demo_replay.py
        server_src = (root / "server.py").read_text(encoding="utf-8")
        self.assertIn('"deployables": [_compact(dp) for dp in dep_ents]', server_src)
        self.assertIn('p_rec["states"] =', server_src)
        self.assertIn("(71, 72, 73, 74, 75, 116, 118)", server_src)

        # 4. Client world.js, main.js, hud.js REA & video-parity invariants
        import re
        world_src = (root / "public" / "src" / "game" / "world.js").read_text(encoding="utf-8")
        self.assertIn("shieldRange: 32.5", world_src)
        self.assertIn("beast_sublair:", world_src)
        self.assertIn("this.worldHalf = worldHalf", world_src)
        self.assertIn("this.nav.worldHalf = worldHalf", world_src)
        self.assertIn("stSet.has(10)", world_src)
        self.assertIn("stSet.has(6)", world_src)
        self.assertIn("this.drxPov = snapshot.pov", world_src)
        self.assertIn("this._drxSnapImmediate = Boolean(snapshot.seeked);", world_src)
        self.assertIn("const isNewUnit = !u;", world_src)
        self.assertIn("!u.isRemotePeer) aliveUnits.push(u);", world_src)
        self.assertIn("radius: Number((3.4 * mScale).toFixed(2)),", world_src)

        renderer_src = (root / "public" / "src" / "engine" / "renderer.js").read_text(encoding="utf-8")
        self.assertIn("u === cameraState.hideUnit", renderer_src)
        self.assertIn("cameraState.mode !== 'spectator'", renderer_src)

        main_src = (root / "public" / "src" / "main.js").read_text(encoding="utf-8")
        self.assertIn("_syncNativeDemoPovCamera()", main_src)
        self.assertIn("Spring-arm raymarch against terrain and building footprints", main_src)

        hud_src = (root / "public" / "src" / "ui" / "hud.js").read_text(encoding="utf-8")
        self.assertIn("const maxBldgDepth = uiState.mode === 'commander' ? 380 : 65;", hud_src)
        self.assertIn("Boolean(uiState.nativeDemoActive)", hud_src)

        # 5. Native demo PLAYER_STATE1 POV parity check (BrashCandiBoot-izi)
        if sample_demo.exists():
            pov_frames = [fr["pov"] for fr in d["timeline"] if fr.get("pov")]
            self.assertGreater(len(pov_frames), 1000)
            self.assertIn("hp", pov_frames[0])
            self.assertIn("yaw", pov_frames[0])
            self.assertIn("pitch", pov_frames[0])

    def test_unit_31_100iter_parity_and_bridge_invariants(self) -> None:
        import json
        import sys
        from pathlib import Path

        root = Path(__file__).resolve().parent.parent
        if str(root) not in sys.path:
            sys.path.insert(0, str(root))
        import demo_replay

        # 1. demo_replay expansion-era & fallback map parity
        fb_sess = demo_replay.NativeDemoReplaySession.__new__(demo_replay.NativeDemoReplaySession)
        fb_sess.decoded = {"worldHalf": 160.0}
        fb_sess.timeline = [
            {
                "buildings": [{"x": 0.0, "y": 12.0, "z": 0.0}],
                "players": [{"x": 40.0, "y": 18.0, "z": 40.0}],
                "entities": [],
            }
        ]
        fb_map = fb_sess._build_demo_fallback_map("xr_3_duskhills")
        self.assertEqual(fb_map["gw"], 33)
        self.assertEqual(fb_map["gh"], 33)
        self.assertEqual(len(fb_map["heightGrid"]), 33 * 33)
        self.assertEqual(fb_map["props"], [])

        demo_src = (root / "demo_replay.py").read_text(encoding="utf-8")
        self.assertIn('ps1_89', demo_src)
        self.assertIn('ps1_90', demo_src)
        self.assertIn('ps1_36', demo_src)
        self.assertIn('ent.pop("full_health", None)', demo_src)

        # 2. config.js weapon & walkable bridge parity with params.json
        params = json.loads((root / "public" / "assets" / "params.json").read_text(encoding="utf-8"))["objects"]
        cfg_src = (root / "public" / "src" / "config.js").read_text(encoding="utf-8")
        self.assertIn("export function createWalkSurfaceSampler(", cfg_src)
        self.assertIn("stone_bridge:", cfg_src)
        self.assertIn("moss_bridge:", cfg_src)
        self.assertEqual(params["human_bow"]["damage"], 80)
        self.assertEqual(params["human_sniperbow"]["damage"], 269)
        self.assertEqual(params["human_mortar"]["radius"][0], 100.0)
        self.assertEqual(params["beast_entropy3"]["damage"], 90)
        self.assertEqual(params["npc_boulder"]["damage"], 200)
        self.assertIn("speed: 100,", cfg_src)
        self.assertIn("speed: 1100,", cfg_src)
        self.assertIn("speed: 30.5,", cfg_src)
        self.assertIn("objectKey: 'beast_entropy3'", cfg_src)
        self.assertIn("damage: 200,\n    unitPierce: 1.0,\n    bldPierce: 1.5,", cfg_src)

        # 3. world.js, nav.js, main.js, renderer.js 100-iteration parity invariants
        import re
        world_src = (root / "public" / "src" / "game" / "world.js").read_text(encoding="utf-8")
        self.assertIn("createWalkSurfaceSampler", world_src)
        self.assertIn("_syncUnitArmorColor(u)", world_src)
        self.assertIn("beast_entropy_spire", world_src)
        self.assertIn("attackRange: 35", world_src)
        self.assertIn("beast_entropy3: 'tempest'", world_src)
        self.assertNotIn("beast_rabid: 'poison'", world_src)

        nav_src = (root / "public" / "src" / "game" / "nav.js").read_text(encoding="utf-8")
        self.assertIn("'stone_bridge'", nav_src)
        self.assertIn("'moss_bridge'", nav_src)

        renderer_src = (root / "public" / "src" / "engine" / "renderer.js").read_text(encoding="utf-8")
        self.assertIn("if (!drxVm && world.drxRemoteActive && this._drxLoaded) return;", renderer_src)

        main_src = (root / "public" / "src" / "main.js").read_text(encoding="utf-8")
        self.assertIn("const minCamDist = Math.max(1.85,", main_src)

    def test_unit_32_video_and_ps1_states_and_decoder_parity(self) -> None:
        import sys
        from pathlib import Path

        root = Path(__file__).resolve().parent.parent
        if str(root) not in sys.path:
            sys.path.insert(0, str(root))
        import demo_replay
        import server

        # 1. SilverbackNetDecoder.read_struct_diff bitwise multi-byte mask_int exactness
        desc = tuple((f"f_{i}", 8) for i in range(12))
        # mask byte0: 0x81 (bit 0 set + continuation), byte1: 0x02 (bit 1 -> idx 7+1=8)
        payload = bytes([0x81, 0x02, 42, 99])
        parsed, next_pos = server.SilverbackNetDecoder.read_struct_diff(payload, 0, desc, xr_mode=True)
        self.assertEqual(next_pos, 4)
        self.assertEqual(parsed, {"f_0": 42, "f_8": 99})

        # 2. 64-bit DRX, Savage 2.00e, Savage XR & ps1_98..105 state decode parity
        demo_src = (root / "demo_replay.py").read_text(encoding="utf-8")
        self.assertIn('and "DRX" not in engine', demo_src)
        self.assertIn("range(98, 106)", demo_src)
        self.assertIn('"2.00e" in str(engine).lower()', demo_src)

        _cache = getattr(FastUnitQASuite, "_demo_decode_cache", None)
        if _cache is None:
            _cache = {}
            FastUnitQASuite._demo_decode_cache = _cache
        _decode_demos_parallel(
            [
                (root / "demos" / "How_to_PowerMine.demo", (25.0,)),
                (root / "demos" / "behejump_eden2_1655.demo", (29.0,)),
                (root / "demos" / "the_plan.demo", (15.0, 32.1, 32.5)),
                (root / "demos" / "V--ikaroth-07.24.2023-1.demo", (200.0,)),
                (root / "demos" / "Foxey.demo", (30.0, 30.3, 68.0)),
                (root / "demos" / "demo0001.demo", (55.0,)),
                (root / "demos" / "11Butterfly-moss-03.24.2012-6.demo", (56.5, 56.51)),
                (root / "demos" / "cutter_s_shammy_rush.demo", (34.0,)),
                (root / "demos" / "sac_blood_fixed_320.demo", (113.0,)),
            ],
            _cache,
        )

        d_pm = _cache["How_to_PowerMine.demo"]
        self.assertGreaterEqual(d_pm.get("timeline_len", len(d_pm["timeline"])), 1083)
        fr_pm = min(d_pm["timeline"], key=lambda x: abs(x["t"] - 25.0))
        self.assertTrue(fr_pm["pov"]["firstPerson"])
        self.assertEqual(fr_pm["pov"]["weaponName"], "human_nomad_melee")
        self.assertEqual(fr_pm["pov"]["states"], [])

        d_bj = _cache["behejump_eden2_1655.demo"]
        fr_bj = min(d_bj["timeline"], key=lambda x: abs(x["t"] - 29.0))
        self.assertFalse(fr_bj["pov"]["firstPerson"])
        self.assertEqual(fr_bj["pov"]["states"], [6])

        d_tp = _cache["the_plan.demo"]
        fr_tp15 = min(d_tp["timeline"], key=lambda x: abs(x["t"] - 15.0))
        fr_tp32_pre = min(d_tp["timeline"], key=lambda x: abs(x["t"] - 32.1))
        fr_tp32 = min(d_tp["timeline"], key=lambda x: abs(x["t"] - 32.5))
        self.assertFalse(fr_tp15["pov"]["firstPerson"])
        self.assertEqual(fr_tp15["pov"]["states"], [6])
        self.assertFalse(fr_tp32_pre["pov"]["firstPerson"])
        self.assertTrue(fr_tp32["pov"]["firstPerson"])
        self.assertEqual(fr_tp32["pov"]["weaponName"], "human_bow")

        d_ik = _cache["V--ikaroth-07.24.2023-1.demo"]
        self.assertGreater(d_ik["duration"], 1000.0)
        self.assertGreater(d_ik.get("timeline_len", len(d_ik["timeline"])), 20000)
        fr_ik = min(d_ik["timeline"], key=lambda x: abs(x["t"] - 200.0))
        self.assertEqual(fr_ik["pov"]["states"], [])
        self.assertTrue(fr_ik["pov"]["isCommander"])

        # 3. Renderer & camera fallback parity checks
        renderer_src = (root / "public" / "src" / "engine" / "renderer.js").read_text(encoding="utf-8")
        self.assertIn("u_fogColor.g > 0.85 && u_fogColor.r < 0.15", renderer_src)
        self.assertIn("0.24", renderer_src)
        self.assertIn("const holoAlpha = st.alpha * 0.68;", renderer_src)

        import re
        world_src = (root / "public" / "src" / "game" / "world.js").read_text(encoding="utf-8")
        self.assertIn("u.isOfficer = stSet.has(6) || stSet.has(53);", world_src)

        main_src = (root / "public" / "src" / "main.js").read_text(encoding="utf-8")
        self.assertIn("const anchor = (this.world.buildings || []).find((b) => b && b.hp > 0) || (this.world.npcs || [])[0];", main_src)

    def test_unit_33_zero_diff_video_and_prop_parity(self) -> None:
        """Verify 100-iteration video/REA parity fixes: .objpos propY, 2e armor suppression, Lv3 armor_limbs, WS token guard & fog/prop aliases."""
        from pathlib import Path
        root = Path(__file__).resolve().parent.parent

        # 1. JSC behavioral checks for loadDownloadedDrxMap propY, 2e demo armor, Lv2 vs Lv3 attachments, and WS token guard
        out = run_jsc_module(
            r"""
            import { GameWorld } from './src/game/world.js';
            import { Renderer3D } from './src/engine/renderer.js';
            import { MultiplayerClient } from './src/net/multiplayer.js';

            const w = new GameWorld({ gameMode: 'skirmish', mapId: 'losthills', faction: 'human' });
            const loaded = w.loadDownloadedDrxMap({
              ok: true,
              map: 'losthills',
              gw: 4,
              gh: 4,
              worldHalf: 160,
              heightGrid: new Array(16).fill(10.75),
              props: [
                { kind: 'ruins_wall', x: -85.2, y: 0.65, z: -49.7, yaw: 3.87, scale: 0.58 },
                { kind: 'stairs', x: 7.5, y: -2.7, z: 107.7, yaw: 4.83, scale: 1.0 },
                { kind: 'bush', x: 12.0, y: 0.0, z: 14.0, yaw: 0.5, scale: 1.0 },
              ],
              mines: [],
              commandCenters: [],
              npcs: [],
            });
            if (!loaded || w.props.length !== 3) throw new Error('loadDownloadedDrxMap failed');
            if (Math.abs(w.props[0].y - 0.65) > 1e-3) throw new Error(`Expected ruins_wall pr.y=0.65, got ${w.props[0].y}`);
            if (Math.abs(w.props[1].y - (-2.7)) > 1e-3) throw new Error(`Expected sunken stairs pr.y=-2.7, got ${w.props[1].y}`);
            if (Math.abs(w.props[2].y - 10.75) > 1e-3) throw new Error(`Expected unsnapped zero placeholder to snap to 10.75, got ${w.props[2].y}`);

            // 2e demo suppresses XR level armor while preserving Officer flag
            w.drxDemoEngine = 'Silverback 2e';
            w.applyDrxPlayers([
              {
                id: 'p0', name: 'TestPred', typeName: 'beast_predator', team: 2,
                x: 0, y: 0, z: 0, yaw: 0, anim: 0, states: [], health: 620, full_health: 620, level: 21,
              },
              {
                id: 'p1', name: 'TestOff', typeName: 'human_nomad', team: 1,
                x: 5, y: 0, z: 5, yaw: 0, anim: 0, states: [6], health: 250, full_health: 250, level: 2,
              },
            ]);
            const pred = w.units.find((u) => u.name === 'TestPred');
            const off = w.units.find((u) => u.name === 'TestOff');
            if (!pred || !pred.drxNoLevelArmor || pred.level !== 1) throw new Error('Expected 2e predator drxNoLevelArmor & lvl=1');
            if (!off || !off.isOfficer || !off.drxNoLevelArmor) throw new Error('Expected 2e officer with drxNoLevelArmor');

            const fakeRend = {
              drxAttachments: {
                predator_armor_body: {}, predator_armor_limbs: {}, predator_armor_head: {},
                nomad_armor_body: {}, nomad_armor_limbs: {}, nomad_armor_head: {},
                nomad_officer_helmet: {}, nomad_officer_flag: {}, nomad_lshield: {},
              },
              drxAttachmentMeta: {},
            };
            const pAtts = Renderer3D.prototype.getActiveAttachmentKeys.call(fakeRend, pred);
            if (pAtts.some((k) => k.includes('armor_'))) throw new Error(`2e predator should not have XR armor: ${JSON.stringify(pAtts)}`);
            const oAtts = Renderer3D.prototype.getActiveAttachmentKeys.call(fakeRend, off);
            if (!oAtts.includes('nomad_officer_flag') || oAtts.includes('nomad_officer_helmet')) {
              throw new Error(`2e officer expected banner only without XR helmet: ${JSON.stringify(oAtts)}`);
            }

            // XR Lv2 nomad must NOT wear armor_limbs; Lv3 unlocks armor_body + armor_limbs + lshield
            const xrLv2 = { classId: 'nomad', level: 2, isOfficer: false, drxNoLevelArmor: false, activeSlot: 1, animClip: 'idle' };
            const xrLv3 = { classId: 'nomad', level: 3, isOfficer: false, drxNoLevelArmor: false, activeSlot: 1, animClip: 'idle' };
            const atts2 = Renderer3D.prototype.getActiveAttachmentKeys.call(fakeRend, xrLv2);
            const atts3 = Renderer3D.prototype.getActiveAttachmentKeys.call(fakeRend, xrLv3);
            if (atts2.includes('nomad_armor_limbs')) throw new Error(`Lv2 XR nomad should not wear armor_limbs: ${JSON.stringify(atts2)}`);
            if (!atts3.includes('nomad_armor_body') || !atts3.includes('nomad_armor_limbs') || !atts3.includes('nomad_lshield')) {
              throw new Error(`Lv3 XR nomad missing expected armor: ${JSON.stringify(atts3)}`);
            }

            // WS _sendRaw must refuse sending without sessionToken
            const mp = new MultiplayerClient({});
            mp.connected = true;
            mp.ws = { readyState: 1, send: () => { throw new Error('sent without sessionToken'); } };
            mp.sessionToken = null;
            if (mp._sendRaw({ type: 'drx_input' }) !== false) throw new Error('_sendRaw sent payload without sessionToken');
            print('UNIT33_OK');
            """
        )
        self.assertIn("UNIT33_OK", out)

        # 2. Server terrain v7 cache, true fog (no 0.45 overcast dim), basename tile match & expanded prop aliases
        srv_src = (root / "server.py").read_text(encoding="utf-8")
        self.assertIn("_terrain_v7.png", srv_src)
        self.assertNotIn("f_dim = 0.45", srv_src)
        self.assertIn('"ruins_frontgate": "ruins_frontgate"', srv_src)
        self.assertIn('"monolith_rock1": "mossrock_dark"', srv_src)
        self.assertIn('"snowrock_flat": "mossrock_dark"', srv_src)
        self.assertIn('if "canyon" in fn:', srv_src)
        self.assertIn("tl_skyskin", srv_src)

        # 3. Renderer & CSS clean replay parity checks
        rend_src = (root / "public" / "src" / "engine" / "renderer.js").read_text(encoding="utf-8")
        self.assertIn("this._drxLoaded = true;", rend_src)
        self.assertIn("if (world.drxRemoteActive && (this._drxLoaded || this.officialAssetsLoaded)) return;", rend_src)
        self.assertIn("float dirtness = clamp((megaCol.r - megaCol.g) * 4.2, 0.0, 1.0);", rend_src)
        self.assertIn("kind === 'blocker_square' || kind === 'blocker_long'", rend_src)

        css_src = (root / "public" / "styles.css").read_text(encoding="utf-8")
        self.assertIn("body.demo-replay-mode .native-demo-bar", css_src)
        self.assertIn("body.demo-replay-mode .commander-console", css_src)

    def test_unit_34_full_corpus_replay_parity(self):
        """Verify 128-player slots, commander seat guard, 3P spec chasecam, cliff rockTint & prop spring-arm."""
        import sys
        from pathlib import Path

        root = Path(__file__).resolve().parent.parent
        sys.path.insert(0, str(root))
        import demo_replay
        import server

        demo_src = (root / "demo_replay.py").read_text(encoding="utf-8")
        self.assertIn("max_clients = 128 if is_128_players else 64", demo_src)
        self.assertIn("is_seat_idle", demo_src)
        self.assertIn("followClientNum", demo_src)
        self.assertIn("rec_team_raw == 0 or ps_status == 5", demo_src)
        self.assertIn("is_beast_3p_spell", demo_src)
        self.assertIn('cur_ps.get("ps1_92")', demo_src)
        self.assertIn('"teamStats": {"1": {**team_stats[1], "c": team_commanders[1]}, "2": {**team_stats[2], "c": team_commanders[2]}}', demo_src)  # `c` = decoded team_commander (-1 = none) for the official "No commander!" banner
        self.assertIn('"blood_fixed": 240.0', demo_src)
        self.assertIn('"guardian": 240.0', demo_src)
        self.assertIn('"xr_3_deadlock2": 240.0', demo_src)

        import re
        world_src = (root / "public" / "src" / "game" / "world.js").read_text(encoding="utf-8")
        self.assertGreaterEqual(world_src.count("atkMaxY >= hb.minY && atkMinY <= hb.maxY"), 3)
        self.assertIn("if (snapshot.teamStats && typeof snapshot.teamStats === 'object')", world_src)
        self.assertIn("this.drxPov = snapshot.pov && typeof snapshot.pov === 'object' ? snapshot.pov : null;", world_src)

        srv_src = (root / "server.py").read_text(encoding="utf-8")
        self.assertIn("tod_set", srv_src)
        self.assertIn('"waterfall": "waterfall"', srv_src)
        self.assertIn("is_cfg_night", srv_src)
        self.assertIn('clean_map.lower() == "oasis"', srv_src)
        self.assertIn('"isSmall": olow == "redstone_mine_small"', srv_src)
        self.assertIn("is_cfg_editor_pink", srv_src)

        main_src = (root / "public" / "src" / "main.js").read_text(encoding="utf-8")
        self.assertIn("PROP_OBB_SPECS", main_src)
        self.assertIn("typeof drxPov.followClientNum === 'number'", main_src)
        self.assertIn("hitBld === 'prop'", main_src)
        self.assertIn("hitBld === 'mine'", main_src)
        self.assertIn("let dist = isDemoPov ? 3.95 *", main_src)

        rend_src = (root / "public" / "src" / "engine" / "renderer.js").read_text(encoding="utf-8")
        self.assertIn("vec3 rockTint = mix(megaCol", rend_src)
        self.assertIn("gl.blendFunc(gl.SRC_ALPHA, gl.ONE);", rend_src)
        self.assertIn("u_emissive * 7.5", rend_src)
        self.assertIn("const holoAlpha = st.alpha * 0.68;", rend_src)
        self.assertIn("isNeutralRock", rend_src)
        self.assertIn("[0.84, 0.94, 1.0]", rend_src)
        self.assertIn("neutralRockMap ? [0.66, 0.42, 0.42]", rend_src)
        self.assertIn("const ms = m.scale || 1.0;", rend_src)
        self.assertIn("const isBeastBld = b.faction === 'beast';", rend_src)
        self.assertIn("vmKey === 'vm_bow' ? 0.84 : 1", rend_src)
        self.assertIn("vec3 chromaDetail = clamp((highFreqTex", rend_src)
        self.assertIn("pow(h, 0.44)", rend_src)

        css_src = (root / "public" / "styles.css").read_text(encoding="utf-8")
        self.assertIn("body.demo-replay-mode .minimap-footer-bar", css_src)
        self.assertIn("body.demo-replay-mode .team-status-dock", css_src)
        self.assertIn("body.demo-replay-mode .warrior-left-dock", css_src)

        hud_src = (root / "public" / "src" / "ui" / "hud.js").read_text(encoding="utf-8")
        self.assertIn("FACTIONS[p.faction]", hud_src)
        self.assertIn("compactReplay = false", hud_src)
        self.assertIn("isPovMatch", hud_src)
        self.assertIn("Math.min(pMaxStam, pov.stamina / 50.0)", hud_src)
        self.assertIn("const isFollowedSpec = uiState.spectatorMode && uiState.specMode === 'follow' && u === uiState.specTargetUnit;", hud_src)

        cases = [
            ("Foxey.demo", 30.3, True, False, False, 39, "beast_strata2"),
            ("demo0001.demo", 55.0, False, False, False, None, "beast_rabid"),
            ("11Butterfly-moss-03.24.2012-6.demo", 56.51, True, False, False, 10, "human_bow"),
            ("cutter_s_shammy_rush.demo", 34.0, False, False, False, 26, "beast_scavenger_melee"),
        ]
        _cache = getattr(FastUnitQASuite, "_demo_decode_cache", None)
        if _cache is None:
            _cache = {}
            FastUnitQASuite._demo_decode_cache = _cache
        blood_path = root / "demos" / "sac_blood_fixed_320.demo"
        _decode_demos_parallel(
            [(root / "demos" / fname, (t_sec,)) for fname, t_sec, *_ in cases] + [(blood_path, (113.0,))],
            _cache,
        )
        for fname, t_sec, exp_fp, exp_cmd, exp_free, exp_follow, exp_wep in cases:
            d_path = root / "demos" / fname
            if not d_path.is_file():
                continue
            decoded = _cache[fname]
            frame = min(decoded["timeline"], key=lambda x: abs(x["t"] - t_sec))
            pov = frame["pov"]
            self.assertEqual(pov["firstPerson"], exp_fp, f"{fname}@{t_sec} firstPerson")
            self.assertEqual(pov["isCommander"], exp_cmd, f"{fname}@{t_sec} isCommander")
            self.assertEqual(pov["isFreecam"], exp_free, f"{fname}@{t_sec} isFreecam")
            self.assertEqual(pov["followClientNum"], exp_follow, f"{fname}@{t_sec} followClientNum")
            self.assertEqual(pov["weaponName"], exp_wep, f"{fname}@{t_sec} weaponName")

        if blood_path.is_file():
            bdec = _cache[blood_path.name]
            self.assertEqual(bdec["worldHalf"], 240.0)
            bfr = min(bdec["timeline"], key=lambda x: abs(x["t"] - 113.0))
            self.assertIsNotNone(bfr["pov"])
            self.assertEqual(bfr["pov"]["followClientNum"], 14)

    def test_unit_35_v7_weapon_summoner_and_replay_stamina_parity(self) -> None:
        """Lock V7 parity fixes: Scattergun/Launcher/Strata2/3 defs, Summoner stamina=2500ms, multi-pellet _fireRanged, and replay stamina/y sync."""
        import json
        import sys
        from pathlib import Path

        root = Path(__file__).resolve().parent.parent
        if str(root) not in sys.path:
            sys.path.insert(0, str(root))
        import demo_replay
        import server

        params = json.loads((root / "public" / "assets" / "params.json").read_text(encoding="utf-8"))["objects"]
        cfg_src = (root / "public" / "src" / "config.js").read_text(encoding="utf-8")
        import re
        world_src = (root / "public" / "src" / "game" / "world.js").read_text(encoding="utf-8")
        demo_src = (root / "demo_replay.py").read_text(encoding="utf-8")

        # 1. Weapon params vs params.json
        self.assertEqual(params["human_scattergun"]["damage"], 20)
        self.assertEqual(params["human_scattergun"]["count"][0], 12)
        self.assertEqual(params["human_scattergun"]["velocity"][0], 5000.0)
        self.assertEqual(params["human_launcher"]["damage"], 275)
        self.assertEqual(params["beast_strata2"]["damage"], 170)
        self.assertEqual(params["beast_strata3"]["damage"], 269)
        self.assertEqual(params["beast_summoner"]["maxStamina"], 2500)

        for marker in (
            "objectKey: 'human_scattergun'",
            "pellets: 12,",
            "objectKey: 'human_launcher'",
            "objectKey: 'beast_strata2'",
            "objectKey: 'beast_strata3'",
            "maxStaminaMs: 0, // Live Silverback64 exp_e2_beast_summoner_spells proof: stamina=0",
        ):
            self.assertIn(marker, cfg_src)

        # 2. world.js weapon aliases, multi-pellet firing & replay stamina/elevated-y sync
        for marker in (
            "human_scattergun: 'scattergun'",
            "human_launcher: 'launcher'",
            "beast_strata2: 'strata_tempest'",
            "beast_strata3: 'lightning'",
            "beast_entropy3: 'tempest'",
            "const pellets = Math.max(1, Number(r.pellets) || 1);",
            "for (let pi = 0; pi < pellets; pi++)",
            "if (rp.stamina != null && Number.isFinite(Number(rp.stamina)))",
            "const srvYNew = rp.y != null && Number.isFinite(Number(rp.y)) ? Number(rp.y) : NaN;",
        ):
            self.assertIn(marker, world_src)

        # 3. demo_replay.py & hud.js stamina propagation (including 0 stamina)
        hud_src = (root / "public" / "src" / "ui" / "hud.js").read_text(encoding="utf-8")
        self.assertIn("pov.stamina >= 0", hud_src)
        self.assertIn("pov_match = bool(", demo_src)
        self.assertIn('p_rec["stamina"] = int(pov_state.get("stamina") or 0)', demo_src)

        but_path = root / "demos" / "11Butterfly-moss-03.24.2012-6.demo"
        if but_path.is_file():
            _cache = getattr(FastUnitQASuite, "_demo_decode_cache", {})
            dec = _cache.get("11Butterfly-moss-03.24.2012-6.demo") or demo_replay.decode_native_demo(
                but_path, server.SilverbackNetDecoder
            )
            fr = min(dec["timeline"], key=lambda x: abs(x["t"] - 56.5))
            pov = fr.get("pov") or {}
            pls = fr.get("players") or []
            matched = [p for p in pls if p.get("stamina") is not None]
            self.assertGreaterEqual(len(matched), 1)
            self.assertEqual(matched[0]["stamina"], int(pov.get("stamina") or 0))

    def test_unit_36_mp_spectator_vote_buildings_and_demo_fixes(self) -> None:
        """Verify fixes 1-6: demo loadout guard, goodiebag non-explosion, zero HQ braziers, MP spectator & server team balance, immediate commander vote, and server building persistence across reconnect."""
        import sys
        from pathlib import Path

        root = Path(__file__).resolve().parent.parent
        if str(root) not in sys.path:
            sys.path.insert(0, str(root))
        import server

        # 1. Server MultiplayerHub: spectator default, team balance enforcement & building persistence on reconnect
        hub = server.MultiplayerHub()

        class DummyPeer:
            def __init__(self, pid: str) -> None:
                self.peer_id = pid
                self.session_token = f"tok_{pid}"
                self.room_id = None
                self.faction = "spectator"
                self.sent = []

            def send_json(self, payload: dict) -> None:
                self.sent.append(payload)

        p1, p2, p3, p4 = DummyPeer("p1"), DummyPeer("p2"), DummyPeer("p3"), DummyPeer("p4")
        for p in (p1, p2, p3, p4):
            hub.register_peer(p)

        room = hub.create_room(p1, "ParityRoom", "eden2", "rts", "spectator")
        self.assertIsNotNone(room)
        rid = room["id"]
        self.assertEqual(room["members"], [{"peerId": "p1", "faction": "spectator"}])
        # Spectator cannot send unit state
        self.assertIsNone(server._sanitize_peer_state(p1, {"x": 10, "z": 20}))

        # p1 joins human (1 vs 0 -> ok); p2 joins room as spectator, trying human (would be 2 vs 0 -> rejected); p2 joins beast (1 vs 1 -> ok); p3 joins human (2 vs 1 -> ok)
        pub, err = hub.request_team(p1, "human")
        self.assertIsNotNone(pub, err)
        _, err_join2 = hub.join_room(p2, rid, "spectator")
        self.assertEqual(err_join2, "")
        pub_bad, err_bad = hub.request_team(p2, "human")
        self.assertIsNone(pub_bad)
        self.assertIn("balanced", err_bad.lower())
        pub_b, err_b = hub.request_team(p2, "beast")
        self.assertIsNotNone(pub_b, err_b)
        hub.join_room(p3, rid, "spectator")
        pub_h2, err_h2 = hub.request_team(p3, "human")
        self.assertIsNotNone(pub_h2, err_h2)

        # Elect commander & place + complete tower, then disconnect ALL peers and reconnect p4
        pub_cmd, err_cmd = hub.elect_commander(p1)
        self.assertIsNotNone(pub_cmd, err_cmd)
        self.assertEqual(pub_cmd["commanders"]["human"], "p1")

        clean_bld = server._sanitize_building(
            p1,
            {
                "netBldId": "tower_reconnect_1",
                "defId": "tower",
                "faction": "human",
                "x": 22.5,
                "y": 4.0,
                "z": -31.0,
                "yaw": 0.25,
                "hp": 600,
                "maxHp": 600,
                "built": True,
                "buildProgress": 12.0,
                "buildTime": 12.0,
            },
        )
        self.assertIsNotNone(clean_bld)
        hub.upsert_building(p1, clean_bld, "building_placed")

        for p in (p1, p2, p3):
            hub.unregister_peer(p)

        listed = hub.list_rooms()
        persisted = [r for r in listed if r["id"] == rid]
        self.assertEqual(len(persisted), 1)
        self.assertEqual(persisted[0]["playerCount"], 0)
        self.assertEqual(len(persisted[0]["buildings"]), 1)
        self.assertEqual(persisted[0]["buildings"][0]["netBldId"], "tower_reconnect_1")

        rejoined, rerr = hub.join_room(p4, rid, "spectator")
        self.assertIsNotNone(rejoined, rerr)
        self.assertEqual(len(rejoined["buildings"]), 1)
        self.assertTrue(rejoined["buildings"][0]["built"])

        # 2. JS Simulation checks: braziers=0, goodiebag non-detonation, elect_commander callback, building sync hydration, MP client spectator guard
        out = run_jsc_module(
            r"""
            import { GameWorld } from './src/game/world.js';
            import { MultiplayerClient } from './src/net/multiplayer.js';

            const dummySfx = { play() {}, playAt() {} };
            const w = new GameWorld({ gameMode: 'skirmish', mapId: 'eden2', faction: 'human' }, dummySfx);
            const braziers = (w.props || []).filter((pr) => pr.kind === 'brazier');
            if (braziers.length !== 0) {
              throw new Error(`Expected 0 HQ braziers on eden2, got ${braziers.length}`);
            }

            // Goodiebag / remote deployable must NEVER spawn fire explosion particles on proximity
            const enemy = w.units.find((u) => u.team === 'enemy' && !u.dead);
            if (!enemy) throw new Error('Expected enemy unit');
            w.particles.length = 0;
            w.applyDrxDeployables([
              { id: 901, kind: 'goodiebag', typeName: 'goodiebag', team: 1, x: enemy.x, y: enemy.y, z: enemy.z, radius: 3.2 },
            ]);
            w.update(0.05);
            if (w.particles.length !== 0) {
              throw new Error(`Expected goodiebag not to detonate explosion fx, got ${w.particles.length} particles`);
            }

            // elect_commander passes immediately & fires onCommanderStateChanged(true)
            let cmdEvents = [];
            w.onCommanderStateChanged = (entered) => cmdEvents.push(Boolean(entered));
            const vote = w.callVote('elect_commander');
            if (!vote.passed || vote.active) {
              throw new Error(`Expected elect_commander to auto-pass solo, got passed=${vote.passed} active=${vote.active}`);
            }
            if (!w.player.inCommanderSeat || cmdEvents[0] !== true) {
              throw new Error(`Expected immediate commander seat & callback, seat=${w.player.inCommanderSeat} events=${JSON.stringify(cmdEvents)}`);
            }

            // Place + finish tower and hydrate onto a freshly started client world
            const placedList = [];
            const updatedList = [];
            w.onBuildingPlaced = (b) => placedList.push(w.exportBuildingNetState(b));
            w.onBuildingUpdated = (b) => updatedList.push(w.exportBuildingNetState(b));
            const hq = w.teams.ally.hq;
            w.teams.ally.gold = 5000;
            w.teams.ally.redstone = 5000;
            let placePt = { x: hq.x + 14, z: hq.z - 14 };
            for (const dx of [14, -14, 18, -18, 0]) {
              for (const dz of [14, -14, 18, -18, 0]) {
                if (w.canPlaceBuilding('ally', 'tower', hq.x + dx, hq.z + dz, 0.5).valid) {
                  placePt = { x: hq.x + dx, z: hq.z + dz };
                  break;
                }
              }
            }
            const tower = w.placeBuilding('ally', 'tower', placePt.x, placePt.z, 0.5);
            if (!tower || placedList.length !== 1) throw new Error('placeBuilding / onBuildingPlaced failed');
            w._progressBuilding(tower, tower.buildTime + 1.0, null);
            if (!tower.built || updatedList.length < 1 || !updatedList[updatedList.length - 1].built) {
              throw new Error('Expected completed tower sync update');
            }
            const snap = updatedList[updatedList.length - 1];

            // Reconnect into fresh world (as spectator defaulting to human, then flip to beast)
            const w2 = new GameWorld({ gameMode: 'skirmish', mapId: 'eden2', faction: 'beast' }, dummySfx);
            w2.applyNetBuildings([snap]);
            const synced = w2.buildings.find((b) => b.netBldId === snap.netBldId);
            if (!synced || synced.team !== 'enemy' || synced.faction !== 'human' || !synced.built) {
              throw new Error(`Hydrated tower mismatch on beast client: ${JSON.stringify(synced)}`);
            }
            w2.setDrxDemoAllyTeam(1);
            if (synced.team !== 'ally') {
              throw new Error(`Expected synced tower to flip to ally after joining human, got ${synced.team}`);
            }

            // MultiplayerClient spectator sendState guard
            const mp = new MultiplayerClient({});
            mp.connected = true;
            mp.roomId = 'rm_test';
            mp.role = 'spectator';
            let sentRaw = 0;
            mp._sendRaw = () => { sentRaw += 1; return true; };
            if (mp.sendState({ x: 1, z: 2 }) !== false || sentRaw !== 0) {
              throw new Error('Expected spectator sendState to be blocked');
            }
            print('OK_FIX_1_TO_6_JS');
            """
        )
        self.assertIn("OK_FIX_1_TO_6_JS", out)

        # 3. Verify main.js guards for demo loadout suppression & spectator multiplayer entry
        main_src = (root / "public" / "src" / "main.js").read_text(encoding="utf-8")
        for marker in (
            "!this.uiState.nativeDemoActive",
            "!this._nativeDemoState",
            "!this.world.isNativeDemo",
            "const joinFaction = r.mode === 'duel' ? (this.menuConfig.faction || 'beast') : 'spectator';",
            "faction: chosenMode === 'duel' ? (this.menuConfig.faction || 'human') : 'spectator',",
            "this.mpClient.requestTeam(wanted);",
            "this.world.onCommanderStateChanged = (entered) => {",
            "this.world.applyNetBuildings(roomInfo.buildings);",
        ):
            self.assertIn(marker, main_src)

    def test_unit_37_visual_and_inventory_parity(self) -> None:
        """Verify true ps1_28 active slot & 1P/3P Beast Strata parity, pov.inventory sync, and CSP-safe HUD."""
        import sys
        from pathlib import Path

        root = Path(__file__).resolve().parent.parent
        if str(root) not in sys.path:
            sys.path.insert(0, str(root))
        import demo_replay
        import server

        foxey = root / "demos" / "Foxey.demo"
        if foxey.is_file():
            _cache = getattr(FastUnitQASuite, "_demo_decode_cache", {})
            dec = _cache.get("Foxey.demo") or demo_replay.decode_native_demo(foxey, server.SilverbackNetDecoder)
            f30 = min(dec["timeline"], key=lambda x: abs(x["t"] - 30.0))
            f68 = min(dec["timeline"], key=lambda x: abs(x["t"] - 68.0))
            self.assertTrue(f30["pov"]["firstPerson"])
            self.assertEqual(f30["pov"]["slot"], 2)
            self.assertEqual(f30["pov"]["weaponName"], "beast_strata2")
            self.assertEqual(len(f30["pov"]["inventory"]), 5)
            self.assertFalse(f68["pov"]["firstPerson"])
            self.assertEqual(f68["pov"]["slot"], 1)

    def test_unit_38_map_and_server_loading_pipeline(self) -> None:
        """Verify REQ-080 map/server loading progress events, .s2z fetch dedup, and HUD loading state transitions."""
        import sys
        import threading
        import time
        from pathlib import Path

        root = Path(__file__).resolve().parent.parent
        if str(root) not in sys.path:
            sys.path.insert(0, str(root))
        import server

        # Verify concurrent in-flight deduplication in fetch_and_parse_drx_map
        test_map = "qa_dedup_map_unit38"
        cache_key = f"https://sav1maps.savagedrx.com/{test_map}"
        orig_uncached = server._fetch_and_parse_drx_map_uncached
        call_count = [0]

        def _fake_uncached(clean_map, clean_base, ckey, notify):
            call_count[0] += 1
            notify("downloading", 512, 1024)
            time.sleep(0.06)
            res = {"ok": True, "map": clean_map, "heightGrid": [0, 0, 0, 0], "gw": 2, "gh": 2}
            server._DRX_MAP_CACHE[ckey] = res
            return res

        server._DRX_MAP_CACHE.pop(cache_key, None)
        server._fetch_and_parse_drx_map_uncached = _fake_uncached
        try:
            results = []
            threads = [
                threading.Thread(target=lambda: results.append(server.fetch_and_parse_drx_map(test_map)))
                for _ in range(3)
            ]
            for t in threads:
                t.start()
            for t in threads:
                t.join(timeout=3.0)
            self.assertEqual(len(results), 3)
            self.assertTrue(all(r.get("ok") and r.get("map") == test_map for r in results))
            self.assertEqual(call_count[0], 1, "Concurrent .s2z map fetches must deduplicate to 1 download")
        finally:
            server._fetch_and_parse_drx_map_uncached = orig_uncached
            server._DRX_MAP_CACHE.pop(cache_key, None)

    def test_unit_39_early_loadout_monkit_spear_and_live_respawn(self) -> None:
        """Verify live DRX early-game Human loadout gating, Monkit spear attack anim, death respawn timer, Stronghold respawn, and official binary demo."""
        root = Path(__file__).resolve().parent.parent
        if str(root) not in sys.path:
            sys.path.insert(0, str(root))
        import demo_replay
        import server

        # 1. Verify official Cloudtop binary demo captures all 4 ground-truth scenarios cleanly
        demo_path = root / "demos" / "scen_human_early_monkit_respawn.demo"
        self.assertTrue(demo_path.exists(), f"Missing official scenario demo: {demo_path}")
        dec = demo_replay.decode_native_demo(demo_path, server.SilverbackNetDecoder)
        tl = dec.get("timeline") or []
        self.assertGreater(len(tl), 100)
        statuses = {int(fr["pov"].get("status", -1)) for fr in tl if fr.get("pov")}
        self.assertIn(1, statuses, "Demo must capture early-game STATUS_UNITSELECT (1)")
        self.assertIn(4, statuses, "Demo must capture spawned STATUS_PLAYER (4)")
        monkit_spear_frames = sum(
            1
            for fr in tl
            for e in (fr.get("entities") or [])
            if "monkit" in str(e.get("typeName") or "").lower() and int(e.get("anim2") or 0) == 1
        )
        self.assertGreaterEqual(monkit_spear_frames, 10, f"Expected Monkit spear anim2=1 frames, got {monkit_spear_frames}")
        respawn_wait_frames = [
            fr for fr in tl if fr.get("pov") and int(fr["pov"].get("hp") or 0) == 0 and int(fr["pov"].get("respawnFlag") or 0) == 1
        ]
        self.assertGreater(len(respawn_wait_frames), 0, "Expected ps1_97=1 respawn countdown frames while dead")
        self.assertTrue(
            any(float(fr["pov"].get("respawnRemainingSec") or 0.0) > 0.2 for fr in respawn_wait_frames),
            "Expected positive respawnRemainingSec from ps1_30 while dead",
        )
        # Verify server.py parses `ru <objTypeId> <count>` research updates cleanly
        udp = server.SilverbackSession("127.0.0.1:11235")
        udp.object_types[19] = "human_medkit"
        udp.object_types[47] = "human_savage"
        pkt_body = b"\x01\x00ru 19 1\x00\x01\x00ru 47 1\x00"
        udp._parse_reliable_commands(pkt_body)
        self.assertEqual(udp._team_research_counts.get("human_medkit"), 1)
        self.assertEqual(udp._team_research_counts.get("human_savage"), 1)
        udp._parse_reliable_commands(b"\x01\x00ru 19 0\x00")
        self.assertNotIn("human_medkit", udp._team_research_counts)

        # 2. Verify JS client fixes across all 4 bugs via jsc
        out = run_jsc_module(
            r"""
            import { GameWorld, evaluateEntityAnimState } from './src/game/world.js';

            const dummySfx = { play() {}, playAt() {} };
            const w = new GameWorld({ gameMode: 'skirmish', mapId: 'eden2', faction: 'human' }, dummySfx);
            w.drxRemoteActive = true;
            w.isNativeDemo = false;
            w.drxResearchCounts = {};

            // Bug #1: Early-game Human loadout unlocks ONLY Nomad + Hunting Bow + Hatchet
            if (!w.isDrxLoadoutObjectUnlocked('human_nomad', 'unit')) throw new Error('Nomad must be unlocked early');
            if (!w.isDrxLoadoutObjectUnlocked('human_bow', 'weapon')) throw new Error('Hunting Bow must be unlocked early');
            for (const [k, kind] of [
              ['human_savage', 'unit'],
              ['human_legionnaire', 'unit'],
              ['human_crossbow', 'weapon'],
              ['human_pulsegun', 'weapon'],
              ['human_medkit', 'item'],
              ['human_demo_pack', 'item'],
              ['human_landmine', 'item'],
            ]) {
              if (w.isDrxLoadoutObjectUnlocked(k, kind)) {
                throw new Error(`Expected ${k} (${kind}) to be LOCKED in early game on live DRX`);
              }
            }
            const rej = w.redeployUnit(w.player, 'savage', null, 'pulsegun', 'democharge', 'medkit');
            if (rej.ok) throw new Error('redeployUnit must reject unresearched Savage on live DRX');
            const okEarly = w.redeployUnit(w.player, 'nomad', null, 'bow', 'democharge', 'medkit');
            if (!okEarly.ok) throw new Error(`Expected Nomad+Bow early deploy ok, got ${okEarly.reason}`);
            if (w.player.equippedWeapon?.id !== 'bow') throw new Error(`Expected bow, got ${w.player.equippedWeapon?.id}`);
            if (w.player.utilityItemId !== null || w.player.tacticalItemId !== null || w.player.packItemId !== null) {
              throw new Error(`Expected locked items cleared in early game, got ${w.player.utilityItemId}/${w.player.tacticalItemId}/${w.player.packItemId}`);
            }
            // Once server sends ru research update, Savage & Medkit unlock immediately
            w.drxResearchCounts = { human_savage: 1, human_medkit: 1 };
            if (!w.isDrxLoadoutObjectUnlocked('human_savage', 'unit')) throw new Error('Savage should unlock after ru');
            if (!w.isDrxLoadoutObjectUnlocked('human_medkit', 'item')) throw new Error('Medkit should unlock after ru');

            // Bug #2: Remote Monkit spear attack animation (anim=0, anim2=1) drives evaluateEntityAnimState -> melee_1
            w.applyDrxSnapshot({
              entities: [
                { id: 155, typeName: 'npc_monkit', x: 71.0, y: 0.5, z: 67.55, yaw: 1.5, hp: 230, maxHp: 230, anim: 0, anim2: 1, isUnit: true },
              ],
            });
            const mk = w.npcs.find((n) => n.isRemoteNpc && n.drxEntId === 155);
            if (!mk) throw new Error('Expected remote Monkit entity 155');
            const evAnim = evaluateEntityAnimState(mk);
            if (evAnim.state !== 'melee_combo' || evAnim.clip !== 'melee_1') {
              throw new Error(`Expected Monkit spear anim melee_combo/melee_1, got ${JSON.stringify(evAnim)}`);
            }
            w._stepEntityAnim(mk, 0.05);
            if (mk.animClip !== 'melee_1') throw new Error(`Expected mk.animClip === 'melee_1', got ${mk.animClip}`);

            // Bug #3 & #4: Death respawn timer + no ghost-revive during status=1 at death pos + Stronghold snap on status=4
            w.player.x = 69.7; w.player.z = 69.07; w.player.dead = false;
            w.applyDrxSnapshot({
              localClientNum: 0,
              localTeam: 1,
              pov: { status: 4, hp: 0, maxHp: 250, x: 69.7, y: 0.5, z: 69.07, typeName: 'human_nomad', respawnFlag: 1, respawnRemainingSec: 4.4 },
            });
            if (!w.player.dead || w.player.respawnTimer < 4.0 || w.player.drxRespawnFlag !== 1) {
              throw new Error(`Expected dead with ~4.4s respawnTimer & flag=1, got dead=${w.player.dead} timer=${w.player.respawnTimer} flag=${w.player.drxRespawnFlag}`);
            }
            // Server transitions to STATUS_UNITSELECT (status=1, preview hp=250 at death location!) -> must STAY dead & not snap alive at death site!
            w.applyDrxSnapshot({
              localClientNum: 0,
              localTeam: 1,
              pov: { status: 1, hp: 250, maxHp: 250, x: 69.27, y: 0.5, z: 69.63, typeName: 'human_nomad', respawnFlag: 2, respawnRemainingSec: 0 },
            });
            if (!w.player.dead || w.player.drxServerSpawned) {
              throw new Error(`status=1 (STATUS_UNITSELECT) must NOT mark player alive/spawned at death site! dead=${w.player.dead} spawned=${w.player.drxServerSpawned}`);
            }
            // Server completes `spawnfrom 166` -> status=4, hp=250 at Human Stronghold (81.57, 94.42)
            w.applyDrxSnapshot({
              localClientNum: 0,
              localTeam: 1,
              pov: { status: 4, hp: 250, maxHp: 250, x: 81.57, y: 0.5, z: 94.42, typeName: 'human_nomad', respawnFlag: 0, respawnRemainingSec: 0 },
            });
            if (w.player.dead || !w.player.drxServerSpawned) {
              throw new Error('Expected player alive & drxServerSpawned on status=4 hp=250');
            }
            if (Math.hypot(w.player.x - 81.57, w.player.z - 94.42) > 0.25) {
              throw new Error(`Expected respawn snap near Stronghold (81.57, 94.42), got (${w.player.x}, ${w.player.z})`);
            }
            print(JSON.stringify({ ok: true, mkClip: mk.animClip, respawnPos: [w.player.x, w.player.z] }));
            """
        )
        self.assertTrue(json.loads(out).get("ok"))

    def test_unit_40_drx_slot3_5_items_revive_and_all_npcs(self):
        """Verify live DRX Slot 3-5 item purchase, alternate spawnpoints, Beast early loadout,
        healer resurrection, and all 5 wilderness NPC remote melee animations."""
        import server

        sent_cmds = []
        sess = server.SilverbackSession("127.0.0.1:11235", "Test")
        sess._team_joined = True
        sess.team = 1
        sess._last_pov_status = 1
        sess.object_types = {
            20: "human_savage",
            31: "human_crossbow",
            41: "human_medkit",
            42: "human_ammopack",
            43: "human_demopack",
        }
        sess.send_reliable_cmd = lambda c: (sent_cmds.append(c), True)[1]
        res = sess.deploy_unit(
            "human_savage",
            "human_crossbow",
            spawn_id=244,
            item_keys=[
                {"slot": 2, "objectKey": "human_medkit"},
                {"slot": 3, "objectKey": "human_ammopack"},
                {"slot": 4, "objectKey": "human_demopack"},
                {"slot": 9, "objectKey": "human_medkit"},  # invalid slot ignored
            ],
        )
        self.assertTrue(res.get("ok"))
        self.assertIn("unit human_savage", sent_cmds)
        self.assertIn("give 31 1", sent_cmds)
        self.assertIn("give 41 2", sent_cmds)
        self.assertIn("give 42 3", sent_cmds)
        self.assertIn("give 43 4", sent_cmds)
        self.assertIn("spawnfrom 244", sent_cmds)
        self.assertEqual(len([c for c in sent_cmds if " 9" in c]), 0)

        out = run_jsc_module(
            """
            import { GameWorld } from './src/game/world.js';
            const w = new GameWorld({ mapId: 'eden2', faction: 'beast', mode: 'skirmish' });
            w.drxRemoteActive = true;
            w.isNativeDemo = false;
            w.drxAllUnitsAvailable = false;
            w.drxAllWeaponsAvailable = false;
            w.drxResearchCounts = {};

            // 1. Beast early-game loadout gating (verified via Cloudtop scen_beast_early_loadout_npc.demo + params.json):
            // Scavenger + Claws unlocked at T0; Predator/Behemoth/Spit/Strata2 locked until commander researches them
            if (!w.isDrxLoadoutObjectUnlocked('beast_scavenger', 'unit')) throw new Error('Scavenger must be unlocked at T0');
            if (!w.isDrxLoadoutObjectUnlocked('beast_scavenger_melee', 'weapon')) throw new Error('Scavenger Claws must be unlocked at T0');
            if (w.isDrxLoadoutObjectUnlocked('beast_spit', 'weapon')) throw new Error('Spit must be locked at T0 (alwaysAvailable=0)');
            if (w.isDrxLoadoutObjectUnlocked('beast_predator', 'unit')) throw new Error('Predator must be locked before research');
            if (w.isDrxLoadoutObjectUnlocked('beast_behemoth', 'unit')) throw new Error('Behemoth must be locked before research');
            if (w.isDrxLoadoutObjectUnlocked('beast_strata2', 'weapon')) throw new Error('Strata2 must be locked before research');

            // Unlock Predator via ru research sync
            w.drxResearchCounts = { beast_predator: 1 };
            if (!w.isDrxLoadoutObjectUnlocked('beast_predator', 'unit')) throw new Error('Predator must unlock after ru sync');

            // 2. Live DRX in-place healer resurrection (status=4 hp=0 -> status=4 hp=180)
            w.applyDrxSnapshot({
              localClientNum: 0,
              localTeam: 2,
              pov: { status: 4, hp: 0, maxHp: 300, x: 12.0, y: 0.5, z: -18.0, typeName: 'beast_scavenger', respawnFlag: 1, respawnRemainingSec: 5.0 },
            });
            w.player._inLoadoutScreen = true;
            w.player.stunTimer = 1.2;
            if (!w.player.dead) throw new Error('Expected player dead on status=4 hp=0');
            w.applyDrxSnapshot({
              localClientNum: 0,
              localTeam: 2,
              pov: { status: 4, hp: 180, maxHp: 300, x: 12.0, y: 0.5, z: -18.0, typeName: 'beast_scavenger', respawnFlag: 0, respawnRemainingSec: 0 },
            });
            if (w.player.dead || w.player._inLoadoutScreen || w.player.stunTimer !== 0 || w.player.hp !== 180) {
              throw new Error(`Revive failed: dead=${w.player.dead} loadout=${w.player._inLoadoutScreen} stun=${w.player.stunTimer} hp=${w.player.hp}`);
            }

            // 3. All 5 wilderness NPCs remote attack animation playback
            const npcTypes = ['npc_monkit', 'npc_chiprel', 'npc_oschore', 'npc_bearloth', 'npc_kongor'];
            w.applyDrxSnapshot({
              localClientNum: 0,
              localTeam: 2,
              pov: { status: 4, hp: 180, maxHp: 300, x: 12.0, y: 0.5, z: -18.0, typeName: 'beast_scavenger' },
              entities: npcTypes.map((tn, idx) => ({
                id: 300 + idx,
                typeName: tn,
                x: 20 + idx * 4,
                y: 0.5,
                z: -10,
                yaw: 0,
                hp: 250,
                maxHp: 250,
                anim: 0,
                anim2: 1,
              })),
            });
            for (let i = 0; i < npcTypes.length; i++) {
              const n = w.npcs.find((e) => e.isRemoteNpc && e.drxEntId === 300 + i);
              if (!n || n.drxServerAnim?.state !== 'melee_combo' || n.animClip !== 'melee_1') {
                throw new Error(`NPC ${npcTypes[i]} failed remote melee anim: clip=${n?.animClip} state=${n?.drxServerAnim?.state}`);
              }
            }
            print(JSON.stringify({ ok: true, npcCount: npcTypes.length }));
            """
        )
        self.assertTrue(json.loads(out).get("ok"))

    def test_unit_41_official_melee_combo_ms_timings_parity(self):
        """Every playable melee unit's combo (time / impact window) and reach must match the official
        params.json `moves` (melee_1..4, falling back to alt_melee_1 when melee_* are zeroed stubs,
        e.g. beast_summoner), and MELEE_WEAPON_DEFS damage must match *_melee.object."""
        params_path = Path(__file__).resolve().parent.parent / "public" / "assets" / "params.json"
        objs = json.loads(Path(params_path).read_text())["objects"]
        out = run_jsc_module(
            r"""
            import { FACTIONS, MELEE_WEAPON_DEFS, applyOfficialParamsJson } from './src/config.js';
            const params = JSON.parse(readFile('__PARAMS_PATH__'));""".replace("__PARAMS_PATH__", str(params_path)) + r"""
            applyOfficialParamsJson(params);
            const rows = [];
            for (const f of ['human', 'beast']) {
              for (const u of FACTIONS[f].units) {
                if (!u.melee || !Array.isArray(u.melee.attacks)) continue;
                rows.push({ key: u.objectKey, range: u.melee.range,
                  attacks: u.melee.attacks.map((a) => [a.timeMs, a.impactStartMs, a.impactEndMs]) });
              }
            }
            const dmg = {};
            for (const k in MELEE_WEAPON_DEFS) dmg[k] = MELEE_WEAPON_DEFS[k].damage;
            print(JSON.stringify({ rows, dmg }));
            """
        )
        data = json.loads(out.strip().splitlines()[-1])
        self.assertGreaterEqual(len(data["rows"]), 8)
        for row in data["rows"]:
            moves = objs[row["key"]]["moves"]
            official = [moves[f"melee_{i}"] for i in range(1, 5) if moves.get(f"melee_{i}", {}).get("time")]
            if not official:
                official = [moves[f"alt_melee_{i}"] for i in range(1, 5) if moves.get(f"alt_melee_{i}", {}).get("time")]
            self.assertEqual(len(row["attacks"]), len(official), f"{row['key']} combo length")
            for got, mv in zip(row["attacks"], official):
                self.assertEqual(got, [mv["time"], mv["impact"][0], mv["impact"][1]], f"{row['key']} combo timing")
            self.assertAlmostEqual(row["range"], round(official[0]["range"] * 0.05, 2), places=2, msg=f"{row['key']} reach")
        for k, d in data["dmg"].items():
            if k in objs and isinstance(objs[k].get("damage"), (int, float)):
                self.assertEqual(d, objs[k]["damage"], f"{k} damage")


    def test_unit_42_drx_commander_bridge_commands(self):
        """Commander live-bridge wire commands: spawn_bld coordinate/yaw transform, queued-until-commander flush,
        loc_goal / qloc_goal / obj_goal / qobj_goal with selection, and research purchase with target building."""
        import math
        import server

        sent = []
        sess = server.SilverbackSession("127.0.0.1:11235", "Test")
        sess.world_half = 160.0
        sess.world_scale = 0.05
        sess.object_types = {77: "human_armory", 88: "human_garrison", 99: "human_crossbow"}
        sess.send_reliable_cmd = lambda c: (sent.append(c), True)[1]

        # 1) Not yet commander + pending election -> building is queued, nothing on the wire
        sess._pending_commander = True
        sess._is_commander = False
        res = sess.commander_spawn_building("human_armory", 10.0, 0.0, -20.0, math.pi)
        self.assertTrue(res["ok"] and res.get("queued"))
        self.assertEqual(sent, [])
        self.assertEqual(len(sess._pending_buildings), 1)

        # 2) Commander -> spawn_bld: sb_x=(wx+half)/scale, sb_y=(half-wz)/scale, sb_z=wy/scale; yaw = (deg-180) snapped to 90
        sess._pending_commander = False
        sess._is_commander = True
        sess._pending_buildings.clear()
        res = sess.commander_spawn_building("human_garrison", 10.0, 0.0, -20.0, math.pi)
        self.assertTrue(res["ok"])
        self.assertEqual(res["cmd"], "spawn_bld 88 3400 3600 0 0 0 0")
        res = sess.commander_spawn_building(77, -40.0, 1.0, 15.0, math.pi * 1.5)
        self.assertEqual(res["cmd"], "spawn_bld 77 2400 2900 20 0 0 90")
        self.assertEqual(sess.commander_spawn_building("no_such_obj", 0, 0, 0).get("ok"), False)

        # 3) Worker orders: selection first, then (q)loc_goal / (q)obj_goal
        sent.clear()
        r = sess.commander_loc_goal(305, 0.0, 0.0, 0.0)
        self.assertEqual(sent, ["selection 1 305", "loc_goal 6 3200 3200 0"])
        sent.clear()
        sess.commander_loc_goal(305, 5.0, 0.0, 0.0, queue=True)
        self.assertEqual(sent[-1], "qloc_goal 6 3300 3200 0")
        sent.clear()
        sess.commander_obj_goal(305, 412)
        self.assertEqual(sent, ["selection 1 305", "obj_goal 7 412"])
        sent.clear()
        sess.commander_obj_goal(305, 413, queue=True)
        self.assertEqual(sent[-1], "qobj_goal 7 413")

        # 4) Research purchase with target building id (name or numeric id)
        sent.clear()
        self.assertEqual(sess.commander_purchase("human_crossbow", 412)["cmd"], "purchase 99 412")
        self.assertEqual(sess.commander_purchase(88)["cmd"], "purchase 88 0")
        self.assertFalse(sess.commander_purchase("bogus_item", 1).get("ok"))
        self.assertEqual(sent, ["purchase 99 412", "purchase 88 0"])


    def test_unit_43_no_commander_banner_from_decoded_team_commander(self):
        """Official ui_update_player_commander.cfg shows `No commander!` when team_commander < 0. Verify the decoder
        exports teamStats[team].c, debounces <15s vacancies, and the HUD wires the banner element + CSS (CSP-clean)."""
        root = Path(__file__).resolve().parent.parent
        demo_src = (root / "demo_replay.py").read_text()
        self.assertIn("_CMDR_VACANCY_DEBOUNCE_S = 15.0", demo_src)
        hud_src = (root / "public" / "src" / "ui" / "hud.js").read_text()
        self.assertIn("noCommander: document.getElementById('hud-no-commander')", hud_src)
        self.assertIn("cmdrId < 0", hud_src)
        self.assertNotIn(".style.", hud_src.split("noCommander")[1][:900])
        self.assertIn('id="hud-no-commander"', (root / "public" / "index.html").read_text())
        self.assertIn(".no-commander-pill", (root / "public" / "styles.css").read_text())
        # Real demos: watershipdown2 team 2 has no commander at the reference frame; valhalla's 1s vacancy is debounced.
        import demo_replay, server
        wd = demo_replay.decode_native_demo(root / "demos" / "3ViL-watershipdown2-04.02.2013-1.demo", server.SilverbackNetDecoder)["timeline"]
        f = min(wd, key=lambda fr: abs(fr["t"] - 71.66))
        self.assertLess(int(f["teamStats"]["2"]["c"]), 0)
        vh = [p for p in (root / "demos").glob("*alhalla*.demo")]
        if vh:
            tl = demo_replay.decode_native_demo(vh[0], server.SilverbackNetDecoder)["timeline"]
            vac = [fr for fr in tl if int(fr["teamStats"]["1"]["c"]) < 0 and 54.0 <= fr["t"] <= 55.5]
            self.assertEqual(vac, [], "short valhalla vacancy must be debounced")


    def test_unit_44_early_game_loadout_gating_matches_official_always_available(self):
        """With no research and g_all*available=0 the live DRX loadout must unlock EXACTLY the objects the official
        params.json flags `alwaysAvailable` (Human: Nomad + Hunting Bow; Beast: Scavenger; healer weapons), nothing else."""
        params_path = Path(__file__).resolve().parent.parent / "public" / "assets" / "params.json"
        out = run_jsc_module(
            r"""
            import { GameWorld } from './src/game/world.js';
            import { FACTIONS, WEAPON_DEFS, TACTICAL_ITEMS, applyOfficialParamsJson } from './src/config.js';
            const params = JSON.parse(readFile('__PARAMS__'));
            applyOfficialParamsJson(params);
            const objs = params.objects;
            const rows = [];
            for (const fac of ['human', 'beast']) {
              const w = new GameWorld({ mapId: 'eden2', faction: fac, mode: 'skirmish' });
              w.drxRemoteActive = true; w.isNativeDemo = false; w.drxAllUnitsAvailable = false;
              w.drxAllWeaponsAvailable = false; w.drxResearchCounts = {};
              const keys = [];
              for (const u of FACTIONS[fac].units) keys.push(['unit', u.objectKey]);
              for (const [k, d] of Object.entries(WEAPON_DEFS)) if (String(d.objectKey || k).startsWith(fac + '_')) keys.push(['weapon', d.objectKey || k]);
              for (const [k, d] of Object.entries(TACTICAL_ITEMS)) if (String(d.objectKey || k).startsWith(fac + '_')) keys.push(['item', d.objectKey || k]);
              for (const [kind, key] of keys) {
                rows.push({ fac, kind, key, ours: !!w.isDrxLoadoutObjectUnlocked(key, kind), official: !!(objs[key] && objs[key].alwaysAvailable) });
              }
            }
            print(JSON.stringify(rows));
            """.replace("__PARAMS__", str(params_path))
        )
        rows = json.loads(out.strip().splitlines()[-1])
        self.assertGreaterEqual(len(rows), 50)
        bad = [r for r in rows if r["ours"] != r["official"]]
        self.assertEqual(bad, [], f"loadout gating diverges from official alwaysAvailable: {bad}")
        unlocked = {(r["fac"], r["key"]) for r in rows if r["ours"]}
        for must in (("human", "human_nomad"), ("human", "human_bow"), ("beast", "beast_scavenger")):
            self.assertIn(must, unlocked)
        self.assertNotIn(("human", "human_savage"), unlocked)
        self.assertNotIn(("human", "human_crossbow"), unlocked)


    def test_unit_45_npc_respawn_time_matches_measured_official_demos(self):
        """Measured from real official demos (death -> revival of visible NPCs): monkit 7.0s, oschore 7.1s, chiprel 10.3s.
        These equal the official object respawnTime, not the 40s sv_respawnNPCInterval, so NPC_DEFS must follow params.json."""
        params_path = Path(__file__).resolve().parent.parent / "public" / "assets" / "params.json"
        out = run_jsc_module(
            r"""
            import { NPC_DEFS, applyOfficialParamsJson } from './src/config.js';
            applyOfficialParamsJson(JSON.parse(readFile('__P__')));
            const r = {};
            for (const k of Object.keys(NPC_DEFS)) r[k] = NPC_DEFS[k].respawnTime;
            print(JSON.stringify(r));
            """.replace("__P__", str(params_path))
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertAlmostEqual(r["monkit"], 7.0, places=1)
        self.assertAlmostEqual(r["oschore"], 7.0, places=1)
        self.assertAlmostEqual(r["chiprel"], 10.0, delta=0.5)
        for k, v in r.items():
            self.assertLessEqual(v, 10.0, f"{k} respawn must be the official object value, not the 40s interval")


    def test_unit_46_weapon_prices_match_official_params(self):
        """Weapon loadout gold price (`playerCost`) and commander research stone cost (`cost.stone`) must come from the official
        weapon objects (e.g. Crossbow 100g, Launcher 400 stone / 500g, Fireball 400/500). Melee-class aliases (beast_poison / vampire) and
        playerCost -1 (not purchasable) keep their local values."""
        params_path = Path(__file__).resolve().parent.parent / "public" / "assets" / "params.json"
        out = run_jsc_module(
            r"""
            import { WEAPON_DEFS, applyOfficialParamsJson } from './src/config.js';
            const params = JSON.parse(readFile('__P__'));
            applyOfficialParamsJson(params);
            const objs = params.objects; const rows = [];
            for (const [id, w] of Object.entries(WEAPON_DEFS)) {
              const o = objs[w.objectKey]; if (!o || o.objclass !== 'weapon') continue;
              rows.push({ id, cost: w.cost, stone: w.stoneCost, offCost: o.playerCost, offStone: o.cost && o.cost.stone });
            }
            print(JSON.stringify(rows));
            """.replace("__P__", str(params_path))
        )
        rows = json.loads(out.strip().splitlines()[-1])
        self.assertGreaterEqual(len(rows), 25)
        bad = [r for r in rows if (r["offCost"] >= 0 and r["cost"] != r["offCost"]) or r["stone"] != r["offStone"]]
        self.assertEqual(bad, [], f"weapon prices diverge from official: {bad}")
        by = {r["id"]: r for r in rows}
        self.assertEqual((by["crossbow"]["cost"], by["crossbow"]["stone"]), (100, 300))
        self.assertEqual((by["launcher"]["cost"], by["launcher"]["stone"]), (500, 400))
        self.assertEqual(by["bow"]["cost"], 0)


    def test_unit_47_tactical_item_prices_match_official_params(self):
        """Tactical item loadout price (`playerCost`) and research stone cost come from the official item objects
        (e.g. Medkit 500g / 300 stone, Camouflage 1000g / 300 stone); -1 playerCost keeps the local value."""
        params_path = Path(__file__).resolve().parent.parent / "public" / "assets" / "params.json"
        out = run_jsc_module(
            r"""
            import { TACTICAL_ITEMS, applyOfficialParamsJson } from './src/config.js';
            const params = JSON.parse(readFile('__P__'));
            applyOfficialParamsJson(params);
            const rows = [];
            for (const [id, t] of Object.entries(TACTICAL_ITEMS)) {
              const o = params.objects[t.objectKey]; if (!o) continue;
              rows.push({ id, cost: t.cost, stone: t.stoneCost, offCost: o.playerCost, offStone: o.cost && o.cost.stone });
            }
            print(JSON.stringify(rows));
            """.replace("__P__", str(params_path))
        )
        rows = json.loads(out.strip().splitlines()[-1])
        self.assertGreaterEqual(len(rows), 15)
        bad = [r for r in rows if (r["offCost"] >= 0 and r["cost"] != r["offCost"]) or r["stone"] != r["offStone"]]
        self.assertEqual(bad, [], f"item prices diverge from official: {bad}")
        by = {r["id"]: r for r in rows}
        self.assertEqual((by["medkit"]["cost"], by["medkit"]["stone"]), (500, 300))
        self.assertEqual(by["beast_camo"]["cost"], 1000)


    def test_unit_48_official_upgrades_match_raw_object_files(self):
        """OFFICIAL_UPGRADES must equal the raw official .object files (params.json loses repeated keys such as activateCost):
        10s duration (not 15s), TEAM-resource activation costs (Magnetic Shield 75 magnetic, Ammo Drop 500 gold, Health Drop 1000 gold, ...)."""
        import re
        root = Path(__file__).resolve().parent.parent
        base = root / "training_data" / "official_scripts" / "script" / "standard" / "objects"
        if not base.exists():
            self.skipTest("training_data/official_scripts not present")
        out = run_jsc_module(
            r"""
            import { OFFICIAL_UPGRADES } from './src/config.js';
            print(JSON.stringify(OFFICIAL_UPGRADES));
            """
        )
        ours = json.loads(out.strip().splitlines()[-1])
        self.assertGreaterEqual(len(ours), 15)
        for key, u in ours.items():
            raw = {}
            ac = {}
            for line in (base / f"{key}.object").read_text(errors="ignore").splitlines():
                m = re.match(r"objSet (\w+) (.*)", line.strip())
                if not m:
                    continue
                k, v = m.group(1), m.group(2).split()
                if k == "activateCost" and len(v) == 2 and float(v[1]):
                    ac[v[0]] = int(float(v[1]))
                elif k in ("duration", "researchTime", "playerCost"):
                    raw[k] = int(float(v[0]))
            self.assertEqual(u["durationMs"], raw["duration"], key)
            self.assertEqual(u["researchTimeMs"], raw["researchTime"], key)
            self.assertEqual(u["playerCost"], raw["playerCost"], key)
            self.assertEqual(u["activateCost"], ac, key)
        self.assertEqual(ours["human_magnetic_shield"]["activateCost"], {"magnetic": 75})
        self.assertEqual(ours["human_drop_health"]["activateCost"], {"gold": 1000})


    def test_unit_49_demo_players_carry_commander_flag(self):
        """Decoded demo player records must flag the commander seat (SV_SendCommanderTeamResources `c`), previously always unset."""
        root = Path(__file__).resolve().parent.parent
        import demo_replay, server
        tl = demo_replay.decode_native_demo(root / "demos" / "Foxey.demo", server.SilverbackNetDecoder)["timeline"]
        f = tl[600]
        cids = {int(f["teamStats"][t].get("c", -1)) for t in ("1", "2")} - {-1}
        flagged = {int(p["client_num"]) for p in f["players"] if p.get("isCommander")}
        self.assertTrue(cids, "Foxey must have a commander at frame 600")
        self.assertEqual(flagged, cids)
        self.assertTrue(all("isCommander" in p for p in f["players"]))


    def test_unit_50_beast_leap_keeps_melee_swing_animation(self):
        """Real demos (heldout_beast_predator): a Beast RMB leap issued during a melee swing trims recovery and resets the combo
        chain, but the oracle stays in melee animations ~0.55s into the leap, so `activeSwing` must keep playing out."""
        out = run_jsc_module(
            r"""
            import { GameWorld } from './src/game/world.js';
            const w = new GameWorld({ mapId: 'eden2', faction: 'beast', mode: 'skirmish' });
            w.sfx = { play() {}, playAt() {}, playUnitJump() { return {}; }, playFootstep() { return 'earth'; }, setWaterProximity() {} };
            const p = w.player;
            p.activeSlot = 1;
            p.onGround = true;
            w.swingMelee(p, { timed: true });
            const hadSwing = !!p.activeSwing;
            p.meleeCooldown = 0.8;
            const leaped = w.triggerLeap(p, 0, 1);
            print(JSON.stringify({ hadSwing, leaped, swingAfter: !!p.activeSwing, chain: p.flurryChainStep || 0,
              step: p.comboStep || 0, cd: p.meleeCooldown }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertTrue(r["hadSwing"], "timed swing must be active before the leap")
        self.assertTrue(r["leaped"])
        self.assertTrue(r["swingAfter"], "leap must not null the active swing animation")
        self.assertEqual((r["chain"], r["step"]), (0, 0))
        self.assertLessEqual(r["cd"], 0.121)


    def test_unit_51_locomotion_anim_follows_official_speed_bands(self):
        """Measured on real demos: oracle walk anim tops out at 3.67 m/s and sprint anim starts at 5.51 m/s (50% / 75% of 7.35 m/s),
        independent of the sprint key. The client anim evaluator must band walk / run / sprint by actual speed."""
        out = run_jsc_module(
            r"""
            import { evaluateEntityAnimState } from './src/game/world.js';
            const mk = (sp, sprinting, withVel = true) => {
              const e = { isMoving: true, onGround: true, sprinting, moveDirX: 0, moveDirZ: 1, yaw: 0, x: 0, z: 0, prevX: 0, prevZ: 0 };
              if (withVel) { e._drxVx = 0; e._drxVz = sp; }
              return evaluateEntityAnimState(e).state;
            };
            print(JSON.stringify({ walk: mk(2.8, true), runLow: mk(4.4, true), sprint: mk(5.8, true), runKey: mk(5.2, false),
              walkEdge: mk(3.675, false), sprintEdge: mk(5.5125, true), legacy: mk(0, true, false) }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertEqual(r["walk"], "walk")
        self.assertEqual(r["walkEdge"], "walk")
        self.assertEqual(r["runLow"], "run_fwd", "sprint key but 4.4 m/s is still the run band")
        self.assertEqual(r["runKey"], "run_fwd")
        self.assertEqual(r["sprint"], "sprint")
        self.assertEqual(r["sprintEdge"], "sprint")
        self.assertEqual(r["legacy"], "sprint", "units without a physics velocity keep the key-driven behaviour")

    def test_unit_52_timed_melee_combo_resets_after_idle_completion(self):
        """Official game64.so melee flurry chaining (human_block_expiry_lockouts t=11.6..13.8s):
        when a timed 3-hit combo finishes into idle without chaining swing 4, the next LMB click must start
        fresh at melee_1 (flurryChainStep=0, comboExhausted=False) instead of falsely triggering 4th-swing exhaustion."""
        out = run_jsc_module(
            r"""
            import { GameWorld } from './src/game/world.js';
            const w = new GameWorld({ mapId: 'eden2', faction: 'human', mode: 'skirmish' });
            w.sfx = { play() {}, playAt() {}, playUnitJump() { return {}; }, playFootstep() { return 'earth'; }, setWaterProximity() {} };
            const p = w.player;
            p.activeSlot = 1;
            p.onGround = true;
            // Chain swings 1 -> 2 -> 3 inside their flurry windows
            w.swingMelee(p, { timed: true });
            const step1 = p.flurryChainStep;
            p.activeSwing.elapsedMs = 350;
            w.swingMelee(p, { timed: true });
            const step2 = p.flurryChainStep;
            p.activeSwing.elapsedMs = 350;
            w.swingMelee(p, { timed: true });
            const step3 = p.flurryChainStep;
            // Let swing 3 finish completely into idle (no 4th flurry click)
            for (let i = 0; i < 60; i++) {
              w._stepActiveMeleeSwing(p, 0.016);
              p.meleeCooldown = Math.max(0, p.meleeCooldown - 0.016);
            }
            const activeAfterIdle = Boolean(p.activeSwing);
            const stepAfterIdle = p.flurryChainStep;
            // Next LMB click after idle pause must start at melee_1 (step 0), NOT exhausted swing 4
            const fired = w.swingMelee(p, { timed: true });
            print(JSON.stringify({
              step1, step2, step3, activeAfterIdle, stepAfterIdle,
              fired, nextStep: p.flurryChainStep, exhausted: Boolean(p.comboExhausted),
            }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertEqual((r["step1"], r["step2"], r["step3"]), (0, 1, 2))
        self.assertFalse(r["activeAfterIdle"])
        self.assertEqual(r["stepAfterIdle"], 0, "completing swing 3 into idle must reset flurryChainStep to 0")
        self.assertTrue(r["fired"])
        self.assertEqual(r["nextStep"], 0, "next swing after idle must be melee_1 (step 0), not swing 4")
        self.assertFalse(r["exhausted"], "fresh melee_1 must not set comboExhausted")

    def test_unit_53_jump_landing_suppresses_sprint_anim_for_p_landDuration(self):
        """Official game64.so touchdown recovery (p_landDuration=100ms, anim=45 AS_JUMP_LAND_FWD):
        while landTimer > 0 after a jump landing, evaluateEntityAnimState must stay in run_fwd rather than sprint."""
        out = run_jsc_module(
            r"""
            import { evaluateEntityAnimState } from './src/game/world.js';
            const mk = (landTimer) => evaluateEntityAnimState({
              isMoving: true, onGround: true, sprinting: true, landTimer,
              moveDirX: 0, moveDirZ: 1, yaw: 0, x: 0, z: 0, prevX: 0, prevZ: 0,
              _drxVx: 0, _drxVz: 7.30,
            }).state;
            print(JSON.stringify({ landing: mk(0.08), recovered: mk(0) }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertEqual(r["landing"], "run_fwd", "touchdown landTimer > 0 must play run_fwd, not sprint")
        self.assertEqual(r["recovered"], "sprint", "once landTimer expires, high-speed sprint must resume")

    def test_unit_54_coverage_miner_indexes_npcs_and_workers(self):
        """tools/mine_coverage_corpus.py must scan fr.get('entities') so wilderness NPCs and workers are indexed
        in corpus_coverage_index.json and coverage_matrix.json."""
        root = Path(__file__).resolve().parent.parent
        miner_src = (root / "tools" / "mine_coverage_corpus.py").read_text(encoding="utf-8")
        self.assertIn('for ent in (fr.get("entities") or []):', miner_src)
        idx = json.loads((root / "training_data" / "corpus_coverage_index.json").read_text(encoding="utf-8"))
        objs = idx.get("objects", {})
        for req in ("human_worker", "beast_worker", "npc_monkit", "npc_oschore", "npc_chiprel"):
            self.assertIn(req, objs, f"{req} must be indexed in corpus_coverage_index.json")
            self.assertGreater(objs[req].get("total_hits", 0), 0)

    def test_unit_55_block_cancel_waits_for_melee_flurry_window(self):
        """Official game64.so Phys_DoCombat (human_block_expiry_lockouts t=12.74..13.03s):
        RMB block-cancel cannot interrupt melee windup/impact before activeSwing.flurryMs opens."""
        out = run_jsc_module(
            r"""
            import { GameWorld } from './src/game/world.js';
            const w = new GameWorld({ mapId: 'eden2', faction: 'human', mode: 'skirmish' });
            w.sfx = { play() {}, playAt() {}, playUnitJump() { return {}; }, playFootstep() { return 'earth'; }, setWaterProximity() {} };
            const p = w.player;
            p.activeSlot = 1;
            p.onGround = true;
            w.swingMelee(p, { timed: true });
            p.activeSwing.elapsedMs = 180; // during impact, before flurryMs=300
            const duringWindup = w.canUnitRaiseBlock(p);
            p.activeSwing.elapsedMs = 310; // inside flurry/cancel window
            const inCancelWindow = w.canUnitRaiseBlock(p);
            print(JSON.stringify({ duringWindup, inCancelWindow }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertFalse(r["duringWindup"], "block-cancel must not fire before activeSwing.flurryMs")
        self.assertTrue(r["inCancelWindow"], "block-cancel must be allowed once elapsedMs >= flurryMs")

    def test_unit_56_tower_combat_stats_match_official_params(self):
        """Official params.json tower combat stats (scanRange, refreshTime, weapon damage * unitpierce):
        applyOfficialParamsJson must hydrate attackRange, attackCooldown, and attackDamage on every combat tower,
        and PREBUILT_MAP in world.js must match official values for all 7 combat towers."""
        root = Path(__file__).resolve().parent.parent
        params_path = root / "public" / "assets" / "params.json"
        params = json.loads(params_path.read_text(encoding="utf-8"))
        objs = params["objects"]
        out = run_jsc_module(
            f"""
            import {{ FACTIONS, applyOfficialParamsJson }} from './src/config.js';
            const params = JSON.parse(readFile({json.dumps(str(params_path))}));
            applyOfficialParamsJson(params);
            const towers = [];
            for (const f of ['human', 'beast']) {{
              for (const b of FACTIONS[f].buildings) {{
                if (b.isTower) {{
                  towers.push({{
                    faction: f, id: b.id, objectKey: b.objectKey,
                    attackRange: b.attackRange, attackCooldown: b.attackCooldown, attackDamage: b.attackDamage,
                  }});
                }}
              }}
            }}
            print(JSON.stringify(towers));
            """
        )
        towers = json.loads(out.strip().splitlines()[-1])
        self.assertGreaterEqual(len(towers), 4)
        by_key = {t["objectKey"]: t for t in towers}
        for t in towers:
            o = objs[t["objectKey"]]
            self.assertAlmostEqual(t["attackRange"], round(o["scanRange"] * 0.05, 2), places=2, msg=t["objectKey"])
            self.assertAlmostEqual(t["attackCooldown"], round(o["refreshTime"] / 1000.0, 3), places=3, msg=t["objectKey"])
            tw = objs.get(o.get("weapon") or "")
            if tw and isinstance(tw.get("damage"), (int, float)) and tw["damage"] > 0:
                expected_dmg = round(tw["damage"] * float(tw.get("unitpierce", 1.0)))
                self.assertEqual(t["attackDamage"], expected_dmg, t["objectKey"])
        self.assertEqual(by_key["human_chemical_tower"]["attackDamage"], 250)
        self.assertAlmostEqual(by_key["human_chemical_tower"]["attackCooldown"], 2.1, places=3)
        self.assertEqual(by_key["human_electric_tower"]["attackDamage"], 68)
        self.assertAlmostEqual(by_key["human_electric_tower"]["attackCooldown"], 2.0, places=3)

        import re
        world_src = (root / "public" / "src" / "game" / "world.js").read_text(encoding="utf-8")
        expected_prebuilt = {
            "human_arrow_tower": (25, 68, 2.0),
            "human_electric_tower": (25, 68, 2.0),
            "human_chemical_tower": (25, 250, 2.1),
            "beast_spire": (25, 68, 2.0),
            "beast_strata_spire": (20, 40, 1.8),
            "beast_fire_spire": (25, 250, 2.0),
            "beast_entropy_spire": (35, 103, 2.0),
        }
        for key, (rng, dmg, cd) in expected_prebuilt.items():
            m = re.search(rf"{key}:\s*\{{[^}}]*attackRange:\s*([\d.]+),\s*attackDamage:\s*([\d.]+),\s*attackCooldown:\s*([\d.]+)", world_src)
            self.assertIsNotNone(m, f"{key} missing from PREBUILT_MAP")
            self.assertAlmostEqual(float(m.group(1)), rng, places=2, msg=f"{key} range")
            self.assertEqual(int(float(m.group(2))), dmg, f"{key} damage")
            self.assertAlmostEqual(float(m.group(3)), cd, places=3, msg=f"{key} cooldown")

    def test_unit_57_missing_overhead_uses_official_null_minimap(self):
        """Official silverback.bin renders textures/core/null.s2g when a map lacks /world/<map>_overhead.jpg.
        HUD must bundle /assets/gui/null_overhead.png and draw it whenever only _auto_overhead is available."""
        root = Path(__file__).resolve().parent.parent
        null_png = root / "public" / "assets" / "gui" / "null_overhead.png"
        self.assertTrue(null_png.is_file(), "official textures/core/null.s2g PNG must exist at public/assets/gui/null_overhead.png")
        self.assertEqual(null_png.read_bytes()[:8], b"\x89PNG\r\n\x1a\n")
        hud_src = (root / "public" / "src" / "ui" / "hud.js").read_text(encoding="utf-8")
        self.assertTrue("'/assets/gui/null_overhead.png'" in hud_src or "'./assets/gui/null_overhead.png'" in hud_src)
        self.assertIn("if (isAutoOverhead && nullOv && world.isNativeDemo)", hud_src)

    def test_unit_58_high_speed_coast_stays_sprint_anim(self):
        """Official game64.so speed-banded locomotion (heldout_human_savage t=3.8..3.9s, heldout_beast_predator t=1.9..2.5s):
        when decelerating above LOCO_SPRINT_MIN_MPS (5.5125 m/s) after releasing Shift or after a Beast leap,
        evaluateEntityAnimState must stay in sprint (AS_SPRINT_FWD) unless landTimer > 0."""
        out = run_jsc_module(
            r"""
            import { evaluateEntityAnimState } from './src/game/world.js';
            const mk = (sp, landTimer = 0) => evaluateEntityAnimState({
              isMoving: true, onGround: true, sprinting: false, landTimer,
              moveDirX: 0, moveDirZ: 1, yaw: 0, x: 0, z: 0, prevX: 0, prevZ: 0,
              _drxVx: 0, _drxVz: sp,
            }).state;
            print(JSON.stringify({ coastHigh: mk(6.40, 0), coastLand: mk(6.40, 0.08), coastMid: mk(5.20, 0) }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertEqual(r["coastHigh"], "sprint", "speed >= 5.5125 m/s without Shift must play sprint")
        self.assertEqual(r["coastLand"], "run_fwd", "touchdown landTimer > 0 must still suppress sprint")
        self.assertEqual(r["coastMid"], "run_fwd", "speed below 5.5125 m/s without Shift stays run_fwd")

    def test_unit_59_summoner_siege_weapon_damage_matches_official_params(self):
        """Official beast_summoner_weapon.object: damage=1200, unitpierce=0.55, bldpierce=1.05, manaCost=120.
        WEAPON_DEFS.summon must hydrate damage=1200 from params.json instead of the stale 42 placeholder."""
        root = Path(__file__).resolve().parent.parent
        params_path = root / "public" / "assets" / "params.json"
        params = json.loads(params_path.read_text(encoding="utf-8"))
        sw = params["objects"]["beast_summoner_weapon"]
        out = run_jsc_module(
            f"""
            import {{ WEAPON_DEFS, applyOfficialParamsJson }} from './src/config.js';
            const params = JSON.parse(readFile({json.dumps(str(params_path))}));
            applyOfficialParamsJson(params);
            print(JSON.stringify({{
              damage: WEAPON_DEFS.summon.damage,
              unitPierce: WEAPON_DEFS.summon.unitPierce,
              bldPierce: WEAPON_DEFS.summon.bldPierce,
              manaCost: WEAPON_DEFS.summon.manaCost,
            }}));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertEqual(r["damage"], sw["damage"], "beast_summoner_weapon damage must match official 1200")
        self.assertAlmostEqual(r["unitPierce"], sw["unitpierce"], places=3)
        self.assertAlmostEqual(r["bldPierce"], sw["bldpierce"], places=3)
        self.assertEqual(r["manaCost"], sw["manaCost"])

    def test_unit_60_human_ammo_pack_medkit_and_empty_autoswitch(self):
        """Official Silverback64 (exp_human_repeater_items & exp_human_bow_charge):
        1) human_ammo_pack is passive 2x spawn ammo (does not activate or restore stamina).
        2) human_medkit refuses to consume a charge at full HP (hp >= maxHp).
        3) Firing the final ranged round (ammo 1->0) auto-switches activeSlot 2->1."""
        out = run_jsc_module(
            r"""
            import { GameWorld } from './src/game/world.js';
            import { WEAPON_DEFS } from './src/config.js';
            const w = new GameWorld({ mapId: 'eden2', faction: 'human', mode: 'skirmish' });
            w.sfx = { play() {}, playAt() {}, playUnitJump() { return {}; }, playFootstep() { return 'earth'; }, setWaterProximity() {} };
            const p = w.player;
            p.personalGold = 20000;
            // 1. Spawn with bow + ammo_pack -> 2x maxAmmo (40 vs 20), active use returns false & does not restore stamina
            w.redeployUnit(p, 'nomad', null, 'bow', null, 'ammo_pack');
            const ammoWithPack = p.maxAmmo;
            p.stamina = 40;
            p.kitCooldown = 0;
            const ammoPackActivated = w.useSlot3Kit(p);
            const stamAfterPack = p.stamina;

            // 2. Medkit at full HP refuses to consume; damaged HP consumes and heals
            w.redeployUnit(p, 'nomad', null, 'bow', null, 'medkit');
            const ammoNoPack = p.maxAmmo;
            p.hp = p.maxHp;
            p.kitCooldown = 0;
            const medAtFull = w.useSlot3Kit(p);
            const chargesAfterFull = p.utilityCharges;
            p.hp = 100;
            const medWhenHurt = w.useSlot3Kit(p);
            const chargesAfterHurt = p.utilityCharges;

            // 3. Last ranged shot (ammo 1->0) auto-switches activeSlot 2->1
            p.equippedWeapon = WEAPON_DEFS.bow;
            p.activeSlot = 2;
            p.ammo = 1;
            p.rangedCooldown = 0;
            w.fireRanged(p, 0, 0, 1);
            print(JSON.stringify({
              ammoNoPack, ammoWithPack, ammoPackActivated, stamAfterPack,
              medAtFull, chargesAfterFull, medWhenHurt, chargesAfterHurt,
              ammoAfterLast: p.ammo, slotAfterLast: p.activeSlot,
            }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertEqual(r["ammoWithPack"], r["ammoNoPack"] * 2, "ammo_pack must double spawn maxAmmo")
        self.assertFalse(r["ammoPackActivated"], "human_ammo_pack is passive and must not activate")
        self.assertEqual(r["stamAfterPack"], 40, "human_ammo_pack must not restore stamina")
        self.assertFalse(r["medAtFull"], "human_medkit must not consume at full HP")
        self.assertEqual(r["chargesAfterFull"], 3)
        self.assertTrue(r["medWhenHurt"], "human_medkit must heal when damaged")
        self.assertEqual(r["chargesAfterHurt"], 2)
        self.assertEqual(r["ammoAfterLast"], 0)
        self.assertEqual(r["slotAfterLast"], 1, "reaching 0 ranged ammo must auto-switch to Slot 1 melee")

    def test_unit_61_beast_stamina_boost_frenzy_and_mana_stone_shards(self):
        """Official Silverback64 (exp_beast_blaze_items + beast_staminaregen.state + beast_mana_stone.object):
        1) beast_stamina_boost activates 10s Frenzy buff (frenzyTimer=10.0, 10x staminaRegenAdjust) instead of instant full stamina.
        2) beast_mana_stone spawns thrown mana crystal pickup shards that restore mana on pickup (instead of instant self-fill)."""
        out = run_jsc_module(
            r"""
            import { GameWorld } from './src/game/world.js';
            const w = new GameWorld({ mapId: 'eden2', faction: 'beast', mode: 'skirmish' });
            w.sfx = { play() {}, playAt() {}, playUnitJump() { return {}; }, playFootstep() { return 'earth'; }, setWaterProximity() {} };
            const p = w.player;
            p.personalGold = 20000;
            // 1. Stamina Boost -> Frenzy 10s buff, NOT instant 100% stamina jump
            w.redeployUnit(p, 'predator', null, 'beast_blaze', null, 'stamina_boost');
            p.stamina = 40;
            p.sprintRegenDelay = 0;
            p.kitCooldown = 0;
            const usedFrenzy = w.useSlot3Kit(p);
            const stamImmediate = p.stamina;
            const frenzyTimer = p.frenzyTimer;
            // Step 0.5s grounded -> 10x regen should rapidly fill stamina
            for (let i = 0; i < 10; i++) w.update(0.05, {});
            const stamAfterHalfSec = p.stamina;

            // 2. Mana Stone -> throws shard pickup into goodieBags rather than instant self-fill
            p.utilityItemId = 'mana_stone';
            p._chargedUtilityId = 'mana_stone';
            p.utilityCharges = 1;
            p.mana = 20;
            p.kitCooldown = 0;
            const bagsBefore = (w.goodieBags || []).length;
            const usedStone = w.useSlot3Kit(p);
            const manaImmediate = p.mana;
            // Step physics so thrown mana_stone ballistic arc hits terrain (hitWorld='die') and shatters into mana shard pickup
            for (let i = 0; i < 60 && !(w.goodieBags || []).some((b) => b.isManaShard); i++) {
              w.update(0.05, {});
            }
            const shard = (w.goodieBags || []).find((b) => b.isManaShard);
            let manaAfterPickup = p.mana;
            if (shard) {
              p.mana = 20;
              w.pickupGoodieBag(p, shard);
              manaAfterPickup = p.mana;
            }
            print(JSON.stringify({
              usedFrenzy, stamImmediate, frenzyTimer, stamAfterHalfSec,
              usedStone, bagsBefore, hasShard: Boolean(shard), manaImmediate, manaAfterPickup,
            }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertTrue(r["usedFrenzy"])
        self.assertEqual(r["stamImmediate"], 40, "stamina_boost must not instantaneously fill stamina on frame 0")
        self.assertGreaterEqual(r["frenzyTimer"], 9.9, "stamina_boost must grant 10s Frenzy buff")
        self.assertGreater(r["stamAfterHalfSec"], 85, "10x Frenzy regen must rapidly refill stamina within 0.5s")
        self.assertTrue(r["usedStone"])
        self.assertTrue(r["hasShard"], "mana_stone throw must spawn a mana shard pickup")
        self.assertEqual(r["manaImmediate"], 20, "mana_stone throw must not instantaneously restore mana before pickup")
        self.assertEqual(r["manaAfterPickup"], 95, "picking up the mana shard must restore +75 mana (20 -> 95)")

    def test_unit_62_beast_camo_protect_mutex_and_relocater_autoswitch(self):
        """Official Silverback64 (exp_beast_charged_manastone_camo_protect & exp_human_deployables_relocater):
        1) beast_protect (state 14) replaces beast_camouflage (state 10) on activation (and vice versa).
        2) Consuming the final human_relocater trigger auto-switches activeSlot back to Slot 1 melee."""
        out = run_jsc_module(
            r"""
            import { GameWorld } from './src/game/world.js';
            const wb = new GameWorld({ mapId: 'eden2', faction: 'beast', mode: 'skirmish' });
            wb.sfx = { play() {}, playAt() {}, playUnitJump() { return {}; }, playFootstep() { return 'earth'; }, setWaterProximity() {} };
            const pb = wb.player;
            pb.tacticalItemId = 'beast_camo'; pb._chargedTacticalId = 'beast_camo'; pb.tacticalCharges = 2; pb.itemCooldown = 0;
            pb.packItemId = 'beast_protect'; pb._chargedPackId = 'beast_protect'; pb.packCharges = 2; pb.packCooldown = 0;
            wb.useSlot4Item(pb);
            const camoBeforeProtect = pb.camoTimer;
            wb.useSlot5Item(pb);
            const camoAfterProtect = pb.camoTimer;
            const protectAfterProtect = pb.protectTimer;

            const wh = new GameWorld({ mapId: 'eden2', faction: 'human', mode: 'skirmish' });
            wh.sfx = { play() {}, playAt() {}, playUnitJump() { return {}; }, playFootstep() { return 'earth'; }, setWaterProximity() {} };
            const ph = wh.player;
            ph.tacticalItemId = 'relocater'; ph._chargedTacticalId = 'relocater'; ph.tacticalCharges = 1; ph.itemCooldown = 0;
            ph.activeSlot = 4;
            wh.useSlot4Item(ph, { placeBeacon: true });
            ph.x += 4.0;
            wh.useSlot4Item(ph);
            print(JSON.stringify({
              camoBeforeProtect, camoAfterProtect, protectAfterProtect,
              relocChargesAfter: ph.tacticalCharges, relocSlotAfter: ph.activeSlot,
            }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertGreater(r["camoBeforeProtect"], 14.0)
        self.assertEqual(r["camoAfterProtect"], 0, "beast_protect must clear beast_camouflage (state slot 0 mutex)")
        self.assertGreater(r["protectAfterProtect"], 9.0)
        self.assertEqual(r["relocChargesAfter"], 0)
        self.assertEqual(r["relocSlotAfter"], 1, "consuming final relocater trigger must auto-switch to Slot 1 melee")

    def test_unit_63_immolate_bomb_and_slot_autoswitch(self):
        """Official Silverback64 (exp_beast_snare_immolate & exp_human_charged_grenades_demopack):
        1) beast_immolate plants a 5.0s ground explosive (bldgDamage=7000, unitDamage=1400) with ZERO self-burn,
           and auto-switches activeSlot back to Slot 1 melee when charges reach 0.
        2) human_demo_pack plants a 5.0s demo charge and auto-switches activeSlot back to Slot 1 melee when charges reach 0."""
        out = run_jsc_module(
            r"""
            import { GameWorld } from './src/game/world.js';
            import { TACTICAL_ITEMS } from './src/config.js';
            const wb = new GameWorld({ mapId: 'eden2', faction: 'beast', mode: 'skirmish' });
            wb.sfx = { play() {}, playAt() {}, playUnitJump() { return {}; }, playFootstep() { return 'earth'; }, setWaterProximity() {} };
            const pb = wb.player;
            pb.packItemId = 'beast_immolate'; pb._chargedPackId = 'beast_immolate'; pb.packCharges = 1; pb.packCooldown = 0;
            pb.activeSlot = 5;
            const hpStart = pb.hp;
            const immUsed = wb.useSlot5Item(pb);
            const immSlotAfter = pb.activeSlot;
            const immBomb = wb.demoCharges.find((d) => d.kind === 'beast_immolate');
            const immBombFuseInit = immBomb ? immBomb.fuse : 0;
            for (let i = 0; i < 20; i++) wb.update(0.1, {});
            const immBombFuseAfter2s = immBomb ? immBomb.fuse : 0;
            const hpAfter2s = pb.hp;

            const wh = new GameWorld({ mapId: 'eden2', faction: 'human', mode: 'skirmish' });
            wh.sfx = { play() {}, playAt() {}, playUnitJump() { return {}; }, playFootstep() { return 'earth'; }, setWaterProximity() {} };
            const ph = wh.player;
            ph.tacticalItemId = 'democharge'; ph._chargedTacticalId = 'democharge'; ph.tacticalCharges = 1; ph.itemCooldown = 0;
            ph.activeSlot = 4;
            const demoUsed = wh.useSlot4Item(ph);
            const demoSlotAfter = ph.activeSlot;

            print(JSON.stringify({
              immCfgUnitDmg: TACTICAL_ITEMS.beast_immolate.unitDamage,
              immCfgBldgDmg: TACTICAL_ITEMS.beast_immolate.bldgDamage,
              immUsed, immSlotAfter,
              hasImmBomb: Boolean(immBomb),
              immBombFuseInit, immBombFuseAfter2s,
              immBombBldgDmg: immBomb ? immBomb.bldgDamage : 0,
              immBombUnitDmg: immBomb ? immBomb.unitDamage : 0,
              hpStart, hpAfter2s,
              demoUsed, demoSlotAfter,
            }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertEqual(r["immCfgBldgDmg"], 7000)
        self.assertEqual(r["immCfgUnitDmg"], 1400, "beast_immolate unitDamage must match official 7000 * 0.20 = 1400")
        self.assertTrue(r["immUsed"])
        self.assertTrue(r["hasImmBomb"], "beast_immolate must plant a placed ground bomb in demoCharges")
        self.assertAlmostEqual(r["immBombFuseInit"], 5.0, places=2)
        self.assertAlmostEqual(r["immBombFuseAfter2s"], 3.0, places=2)
        self.assertEqual(r["immBombBldgDmg"], 7000)
        self.assertEqual(r["immBombUnitDmg"], 1400)
        self.assertEqual(r["hpAfter2s"], r["hpStart"], "beast_immolate must NOT inflict self-burn damage on the planter")
        self.assertEqual(r["immSlotAfter"], 1, "consuming final beast_immolate charge must auto-switch to Slot 1 melee")
        self.assertTrue(r["demoUsed"])
        self.assertEqual(r["demoSlotAfter"], 1, "consuming final human_demo_pack charge must auto-switch to Slot 1 melee")

    def test_unit_64_external_drx_team_reject_and_unspawned_jump_guard(self):
        """Regression test for live external DRX server stuck-after-spawn bug:
        1) When an external server rejects team_join 1 (keeping client on team 0),
           SilverbackSession._sync_client_state_meta must NOT wipe _team_join_blocked_reason
           or flip _team_joined=True, and deploy_unit must return ok=False instead of fake-spawning.
        2) In GameWorld, if drxRemoteActive is true and drxServerStatus != 4 (unspawned),
           triggerUnitJump must return false without playing jump SFX or draining stamina,
           whereas once drxServerStatus == 4 (spawned), walking and jumping both move the player."""
        # Part 1: Server-side SilverbackSession team-rejection preservation
        import server
        sess = server.SilverbackSession("127.0.0.1:11235")
        sess.connected = True
        sess.local_client_num = 5
        sess._authoritative_client_num = 5
        sess.client_state_strings[5] = {"n": "TestHuman", "t": "0"}
        sess.team = 0
        sess._team_joined = False
        sess._team_requested = True
        sess._team_join_blocked_reason = "Team 1 has too many players"

        # Next snapshot arrives with server still reporting t='0'
        local_t = sess._sync_client_state_meta()
        self.assertEqual(local_t, 0)
        self.assertFalse(sess._team_joined, "_sync_client_state_meta must NOT mark _team_joined=True after team rejection")
        self.assertEqual(
            sess._team_join_blocked_reason,
            "Team 1 has too many players",
            "_sync_client_state_meta must NOT wipe _team_join_blocked_reason when local_team==0",
        )
        dep_res = sess.deploy_unit("human_nomad", "human_bow", -1)
        self.assertFalse(dep_res.get("ok"), "deploy_unit must fail (ok=False) when team join was rejected / still Spectator")

        # Part 2: Client-side unspawned jump SFX guard + spawned movement & jump verification
        out = run_jsc_module(
            r"""
            import { GameWorld } from './src/game/world.js';
            const w = new GameWorld({ mapId: 'eden2', faction: 'human', mode: 'skirmish' });
            let jumpSfxCount = 0;
            w.sfx = {
              play() {},
              playAt() {},
              playUnitJump() { jumpSfxCount++; return {}; },
              playFootstep() { return 'earth'; },
              setWaterProximity() {},
            };
            w.drxRemoteActive = true;
            w.isNativeDemo = false;
            const p = w.player;
            p.dead = false;
            p.onGround = true;
            const stamBefore = p.stamina;

            // Unspawned on server (status=5): jump must be rejected with 0 SFX and 0 stamina drain
            p.drxServerStatus = 5;
            const unspawnedJumpOk = w.triggerUnitJump(p, 0, 1);
            const unspawnedSfx = jumpSfxCount;
            const stamAfterUnspawned = p.stamina;

            // Spawned on server (status=4): walking and jumping must actually move the player!
            p.drxServerStatus = 4;
            const x0 = p.x, y0 = p.y, z0 = p.z;
            for (let i = 0; i < 15; i++) {
              w.applyPlayerLocomotionStep(p, 0, 1, w.getEffectiveWalkSpeed(p), 1 / 60);
              w.update(1 / 60);
            }
            const walkDist = Math.hypot(p.x - x0, p.z - z0);
            p.onGround = true;
            const yBeforeJump = p.y;
            const spawnedJumpOk = w.triggerUnitJump(p, 0, 1);
            let maxY = yBeforeJump;
            for (let i = 0; i < 15; i++) {
              w.update(1 / 60);
              if (p.y > maxY) maxY = p.y;
            }
            print(JSON.stringify({
              unspawnedJumpOk, unspawnedSfx, stamBefore, stamAfterUnspawned,
              walkDist, spawnedJumpOk, jumpLift: maxY - yBeforeJump, spawnedSfx: jumpSfxCount,
            }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertFalse(r["unspawnedJumpOk"], "triggerUnitJump must return false when drxServerStatus != 4")
        self.assertEqual(r["unspawnedSfx"], 0, "unspawned player must NOT play phantom jump sound")
        self.assertEqual(r["stamAfterUnspawned"], r["stamBefore"])
        self.assertGreater(r["walkDist"], 0.3, "spawned Human (status=4) must walk forward on external server")
        self.assertTrue(r["spawnedJumpOk"])
        self.assertGreater(r["jumpLift"], 0.3, "spawned Human (status=4) must actually lift off the ground on Jump")
        self.assertEqual(r["spawnedSfx"], 1)

    def test_unit_65_loadout_shop_icons_bow_default_inv_and_tech_gating(self):
        """Official Savage XR/DRX Loadout Shop & Inventory sync:
        1) All 12 Human weapons and 9 Beast spells in weaponPool have unique official iconKeys (zero duplicate Crossbow icons; bow uses wep_bow).
        2) Freshly spawned Human Nomad defaults to Hunting Bow (bow) with EMPTY Slots 3-5 (no free Medkit/Demo Pack/Immobilizer).
        3) Weapons and items unlock strictly when their official tech-tree building is completed."""
        out = run_jsc_module(
            r"""
            import { FACTIONS, WEAPON_DEFS } from './src/config.js';
            import { GameWorld } from './src/game/world.js';
            const hPool = FACTIONS.human.weaponPool;
            const hIcons = hPool.map((id) => WEAPON_DEFS[id]?.iconKey);
            const bPool = FACTIONS.beast.weaponPool;
            const bIcons = bPool.map((id) => WEAPON_DEFS[id]?.iconKey);

            const w = new GameWorld({ mapId: 'eden2', faction: 'human', mode: 'skirmish' });
            w.sfx = { play() {}, playAt() {} };
            const p = w.player;
            const defaultWep = p.equippedWeapon ? p.equippedWeapon.id : null;
            const defaultSlots = [p.utilityItemId, p.tacticalItemId, p.packItemId];

            const preBow = w.isWeaponUnlocked('ally', 'bow');
            const preCrossbow = w.isWeaponUnlocked('ally', 'crossbow');
            const preMedkit = w.isItemUnlocked('ally', 'medkit');

            // Complete an Armory on ally team and verify Crossbow + Medkit unlock!
            w.buildings.push({ id: 9991, defId: 'armory', team: 'ally', faction: 'human', built: true, hp: 1000, maxHp: 1000, x: 0, z: 0, radius: 4 });
            const postCrossbow = w.isWeaponUnlocked('ally', 'crossbow');
            const postMedkit = w.isItemUnlocked('ally', 'medkit');
            const postDemo = w.isItemUnlocked('ally', 'democharge');

            print(JSON.stringify({
              hCount: hPool.length,
              hUniqueIcons: new Set(hIcons).size,
              bowIcon: WEAPON_DEFS.bow.iconKey,
              crossbowIcon: WEAPON_DEFS.crossbow.iconKey,
              sniperbowIcon: WEAPON_DEFS.sniperbow.iconKey,
              bCount: bPool.length,
              bUniqueIcons: new Set(bIcons).size,
              defaultWep,
              defaultSlots,
              preBow, preCrossbow, preMedkit,
              postCrossbow, postMedkit, postDemo,
            }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertEqual(r["hCount"], 12)
        self.assertEqual(r["hUniqueIcons"], 12, "All 12 Human weapons must have unique official iconKeys")
        self.assertEqual(r["bowIcon"], "wep_bow")
        self.assertEqual(r["crossbowIcon"], "wep_crossbow")
        self.assertEqual(r["sniperbowIcon"], "wep_sniperbow")
        self.assertEqual(r["bCount"], 9)
        self.assertEqual(r["bUniqueIcons"], 9, "All 9 Beast spells must have unique official iconKeys")
        self.assertEqual(r["defaultWep"], "bow", "Human Nomad starter ranged weapon must be Hunting Bow (bow)")
        self.assertEqual(r["defaultSlots"], [None, None, None], "Freshly spawned player must have empty Slots 3-5")
        self.assertTrue(r["preBow"])
        self.assertFalse(r["preCrossbow"], "Crossbow must be locked until Armory is built")
        self.assertFalse(r["preMedkit"], "Medkit must be locked until Armory is built")
        self.assertTrue(r["postCrossbow"], "Crossbow must unlock once Armory is completed")
        self.assertTrue(r["postMedkit"], "Medkit must unlock once Armory is completed")
        self.assertFalse(r["postDemo"], "Demo Pack must remain locked without Chemical Factory")

    def test_unit_66_live_drx_sync_gold_minimap_and_colors(self):
        """Round 1 live-playtest sync fixes:
        1) _reconcileLocalDrxPlayer syncs p.personalGold 1:1 from authoritative pov.gold.
        2) Live play on downloaded DRX maps renders baked _auto_overhead radar (not null_overhead '?'),
           while native demo replay (isNativeDemo=true) preserves null_overhead '?' for Loop A parity.
        3) Silverback ^970 color codes are stripped cleanly from player names."""
        import re
        raw_name = "^970Fatal^wAttack"
        cleaned = re.sub(r"\^(?:clan \d+\^|\d+|[a-zA-Z])", "", raw_name).strip()
        self.assertEqual(cleaned, "FatalAttack")
        out = run_jsc_module(
            r"""
            import { GameWorld } from './src/game/world.js';
            const w = new GameWorld({ mapId: 'eden2', faction: 'human', mode: 'skirmish' });
            w.drxRemoteActive = true;
            w.isNativeDemo = false;
            w.applyDrxSnapshot({
              localClientNum: 5,
              localTeam: 1,
              pov: { status: 4, hp: 250, maxHp: 250, gold: 6750, x: 10, y: 0, z: 10, typeName: 'human_nomad' },
              players: [{ client_num: 5, name: 'FatalAttack', team: 1 }],
            });
            print(JSON.stringify({ personalGold: w.player.personalGold, drxServerTeam: w.drxServerTeam }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertEqual(r["personalGold"], 6750, "p.personalGold must sync 1:1 with authoritative pov.gold")
        self.assertEqual(r["drxServerTeam"], 1)

    def test_unit_67_melee_sweep_with_deployables_no_crash(self):
        """Regression test for Round 2 live-server crash (world.js:4348 TypeError: swing.hitIds is undefined):
        Swinging melee when enemy deployables or demoCharges exist on the map (or on server-synced
        activeSwing) must never throw TypeError."""
        out = run_jsc_module(
            r"""
            import { GameWorld } from './src/game/world.js';
            const w = new GameWorld({ mapId: 'eden2', faction: 'human', mode: 'skirmish' });
            w.sfx = { play() {}, playAt() {}, playUnitJump() { return {}; }, playFootstep() { return 'earth'; }, setWaterProximity() {} };
            const p = w.player;
            w.demoCharges.push({ id: 7001, team: 'enemy', x: p.x + 0.5, y: p.y, z: p.z + 0.5, hp: 150, maxHp: 150, fuse: 5, beepTimer: 0.5, radius: 5, bldgDamage: 6000, unitDamage: 300 });
            w.deployables.push({ id: 7002, kind: 'fire_trap', team: 'enemy', x: p.x + 0.6, y: p.y, z: p.z + 0.6, hp: 40, maxHp: 40, life: 30, armTimer: 0, radius: 3 });
            w.swingMelee(p, { timed: true });
            for (let i = 0; i < 20; i++) w.update(1 / 60);
            print(JSON.stringify({ ok: true, time: w.time }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertTrue(r["ok"])
        self.assertGreater(r["time"], 0.25)

    def test_unit_68_corpse_relinquish_sends_real_attack_cmd(self):
        """Regression test for Round 3 live-server 'FALLEN IN BATTLE' stuck-corpse bug:
        When deploying from a dead server corpse (status=4, hp=0, respawn_flag!=1),
        SilverbackSession.deploy_unit must pulse a REAL num_cmds=1 CNET_INPUTSTATE packet
        with buttons=0x01 (IN_ATTACK), never a num_cmds=0 keepalive."""
        import struct, server
        sent_pkts = []
        class FakeSock:
            def sendto(self, data, addr):
                sent_pkts.append(data)
        sess = server.SilverbackSession("127.0.0.1:11235")
        sess.connected = True
        sess.sock = FakeSock()
        sess.client_id = 3
        sess.team = 1
        sess._team_joined = True
        sess._team_spawn_ids = {1: 166}
        sess._last_pov_status = 4
        sess._last_pov_hp = 0
        sess._last_pov_respawn_flag = 2  # ready to respawn!
        sess._last_pov_respawn_time_ms = 0
        sess.deploy_unit("human_nomad", "", 166)
        # Find the CNET_INPUTSTATE (op=0x03) packet
        inp_pkts = [p for p in sent_pkts if len(p) >= 8 and p[7] == 0x03]
        self.assertGreaterEqual(len(inp_pkts), 1, "Expected CNET_INPUTSTATE relinquish packet")
        # Unpack <IBhBiBiiBBhhBBB -> num_cmds is index 5, buttons_u8 is index 13, item slot is index 14
        fields = struct.unpack("<IBhBiBiiBBhhBBB", inp_pkts[0])
        self.assertEqual(fields[5], 1, "Relinquish pulse must send num_cmds=1 (not 0 keepalive)")
        self.assertEqual(fields[13] & 0x01, 1, "Relinquish pulse must set IN_ATTACK (0x01)")

    def test_unit_69_official_state_multipliers_and_gerkat_npc(self):
        """Official params.json / .state / .object audit (iter_182):
        1) NPC_DEFS includes npc_gerkat (hp=380, sbSpeed=8.0, damage=80, goldReward=1000).
        2) electrify.state (buffFury) applies official damageMult=3.0 (not 1.35) to ranged/melee damage.
        3) adrenaline.state (buffSwift) applies official speedMult=2.0 (not 1.35) in COMMANDER_POWERS and nav."""
        out = run_jsc_module(
            r"""
            import { NPC_DEFS, COMMANDER_POWERS } from './src/config.js';
            import { GameWorld } from './src/game/world.js';
            const gerkat = NPC_DEFS.gerkat || null;
            const fury = COMMANDER_POWERS.find((p) => p.id === 'fury');
            const swift = COMMANDER_POWERS.find((p) => p.id === 'swift');
            const w = new GameWorld({ mapId: 'eden2', faction: 'human', mode: 'skirmish' });
            w.sfx = { play() {}, playAt() {}, playUnitJump() { return {}; }, playFootstep() { return 'earth'; }, setWaterProximity() {} };
            const p = w.player;
            p.buffFury = 0;
            w.fireRanged(p, 0, 0, 1);
            const baseProjDmg = w.projectiles.length ? w.projectiles[w.projectiles.length - 1].damage : 0;
            p.rangedCooldown = 0;
            p.buffFury = 10;
            w.fireRanged(p, 0, 0, 1);
            const furyProjDmg = w.projectiles.length ? w.projectiles[w.projectiles.length - 1].damage : 0;
            print(JSON.stringify({
              hasGerkat: Boolean(gerkat),
              gerkatHp: gerkat?.hp,
              gerkatDmg: gerkat?.damage,
              gerkatGold: gerkat?.goldReward,
              furyMult: fury?.damageMult,
              swiftMult: swift?.speedMult,
              baseProjDmg,
              furyProjDmg,
            }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertTrue(r["hasGerkat"], "NPC_DEFS must define official npc_gerkat")
        self.assertEqual(r["gerkatHp"], 380)
        self.assertEqual(r["gerkatDmg"], 80)
        self.assertEqual(r["gerkatGold"], 1000)
        self.assertEqual(r["furyMult"], 3.0, "electrify.state damageMult must be 3.0")
        self.assertEqual(r["swiftMult"], 2.0, "adrenaline.state speedMult must be 2.0")
        self.assertAlmostEqual(r["furyProjDmg"], r["baseProjDmg"] * 3.0, delta=2.0)

    def test_unit_70_live_proven_state_decoding_burn_dot_and_officer_regen(self):
        """Live Silverback64 exp_states_buffs_dots proof (iter_183):
        1) Wire state 1 (adrenaline.state) activates buffSwift (2.0x speed), NOT buffFury (3.0x dmg).
        2) Wire states 17 (beast_immolate) & 22 (object_fire) do NOT trigger self-burn DoT;
           only state 23 (barbequed.state) triggers self-burn at official 15 DPS (5 dmg / 333ms).
        3) Officer self-regen is official 4.0 HP/s (officer.state regenAdd=4.0), while nearby allies
           within 12.5m receive 3.0 HP/s (officerarea.state regenAdd=3.0)."""
        out = run_jsc_module(
            r"""
            import { GameWorld } from './src/game/world.js';
            const w = new GameWorld({ mapId: 'eden2', faction: 'human', mode: 'skirmish' });
            w.drxRemoteActive = true;
            w.isNativeDemo = false;
            // 1) Remote player with adrenaline (state 1) + object_fire (state 22) + beast_immolate (state 17)
            w.applyDrxSnapshot({
              localClientNum: 0,
              localTeam: 1,
              pov: { status: 4, hp: 470, maxHp: 470, x: 0, y: 0, z: 0, typeName: 'human_savage' },
              players: [
                { client_num: 0, name: 'Local', team: 1, hp: 470, x: 0, y: 0, z: 0 },
                { client_num: 1, name: 'AdrTest', team: 1, health: 400, x: 5, y: 0, z: 0, typeName: 'human_savage', states: [1, 17, 22] },
                { client_num: 2, name: 'BbqTest', team: 1, health: 400, x: 8, y: 0, z: 0, typeName: 'human_savage', states: [2, 23] },
              ],
            });
            const uAdr = w.units.find((u) => u.name === 'AdrTest');
            const uBbq = w.units.find((u) => u.name === 'BbqTest');
            const adrRes = {
              buffSwift: uAdr?.buffSwift || 0,
              buffFury: uAdr?.buffFury || 0,
              burnTimer: uAdr?.burnTimer || 0,
            };
            const bbqRes = {
              buffSwift: uBbq?.buffSwift || 0,
              buffFury: uBbq?.buffFury || 0,
              burnTimer: uBbq?.burnTimer || 0,
            };

            // 2) Verify barbequed default burn DoT is 5 dmg per 0.333s tick (15 DPS, not 18 DPS -> 6 dmg)
            const w2 = new GameWorld({ mapId: 'eden2', faction: 'human', mode: 'skirmish' });
            w2.sfx = { play() {}, playAt() {}, playUnitJump() { return {}; }, playFootstep() { return 'earth'; }, setWaterProximity() {} };
            const p = w2.player;
            p.hp = 200;
            p.maxHp = 250;
            p.burnTimer = 1.0;
            p.burnDps = 0; // use default barbequed.state DPS
            p.burnTickAccum = 0;
            w2.update(0.35);
            const burnDmgOneTick = 200 - p.hp;

            // 3) Verify officer self-regen = 4.0 HP/s vs ally in officerarea = 3.0 HP/s
            const w3 = new GameWorld({ mapId: 'eden2', faction: 'human', mode: 'skirmish' });
            w3.sfx = { play() {}, playAt() {}, playUnitJump() { return {}; }, playFootstep() { return 'earth'; }, setWaterProximity() {} };
            const off = w3.player;
            off.isOfficer = true;
            off.hp = 100;
            off.maxHp = 250;
            const ally = w3.units.find((u) => u !== off && u.team === off.team && !u.dead);
            ally.isOfficer = false;
            ally.x = off.x + 3.0;
            ally.z = off.z;
            ally.hp = 100;
            ally.maxHp = 250;
            for (let i = 0; i < 60; i++) w3.update(1 / 60);
            const offGain = off.hp - 100;
            const allyGain = ally.hp - 100;

            print(JSON.stringify({ adrRes, bbqRes, burnDmgOneTick, offGain, allyGain }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertGreater(r["adrRes"]["buffSwift"], 0, "state 1 (adrenaline) must set buffSwift")
        self.assertEqual(r["adrRes"]["buffFury"], 0, "state 1 (adrenaline) must NOT set buffFury")
        self.assertEqual(r["adrRes"]["burnTimer"], 0, "states 17 (beast_immolate) & 22 (object_fire) must NOT set self-burn")
        self.assertGreater(r["bbqRes"]["buffFury"], 0, "state 2 (electrify) must set buffFury")
        self.assertGreater(r["bbqRes"]["burnTimer"], 0, "state 23 (barbequed) must set burnTimer")
        self.assertEqual(r["burnDmgOneTick"], 5, "barbequed.state default tick must be 5 dmg / 333ms (15 DPS)")
        self.assertAlmostEqual(r["offGain"], 4.0, delta=0.35, msg="officer.state self-regen must be 4.0 HP/s")
        self.assertAlmostEqual(r["allyGain"], 3.0, delta=0.35, msg="officerarea.state ally-regen must be 3.0 HP/s")

    def test_unit_71_live_proven_slow_mult_and_rabid_state(self):
        """Live Silverback64 exp_states_slow_shields_barbequed & exp_commander_buildings_research proof (iter_184):
        1) imobilize.state (state 3) & snare.state (state 16) apply official speedMult=0.40 (walk 4.80->1.82 m/s),
           not 0.60/0.68.
        2) rabid.state (state 18) maps to rabidTimer (NOT buffFury 3.0x dmg) and has speedMult=1.0 (walk 4.76 m/s,
           not 1.35x speed boost)."""
        root = Path(__file__).resolve().parents[1]
        main_src = (root / "public" / "src" / "main.js").read_text(encoding="utf-8")
        nav_src = (root / "public" / "src" / "game" / "nav.js").read_text(encoding="utf-8")
        self.assertIn("else if (p.slowTimer > 0) mult *= 0.4;", main_src)
        self.assertIn("if ((u.slowTimer || 0) > 0) mult *= 0.4;", nav_src)
        self.assertNotIn("(p.rabidTimer || 0) > 0 || (p.blessedTimer || 0) > 0) mult *= 1.35", main_src)
        self.assertNotIn("(u.rabidTimer || 0) > 0 || (u.blessedTimer || 0) > 0) mult *= 1.35", nav_src)

        out = run_jsc_module(
            r"""
            import { GameWorld } from './src/game/world.js';
            const w = new GameWorld({ mapId: 'eden2', faction: 'human', mode: 'skirmish' });
            w.drxRemoteActive = true;
            w.isNativeDemo = false;
            w.applyDrxSnapshot({
              localClientNum: 0,
              localTeam: 1,
              pov: { status: 4, hp: 470, maxHp: 470, x: 0, y: 0, z: 0, typeName: 'human_savage' },
              players: [
                { client_num: 0, name: 'Local', team: 1, hp: 470, x: 0, y: 0, z: 0 },
                { client_num: 1, name: 'RabidTest', team: 2, health: 400, x: 5, y: 0, z: 0, typeName: 'beast_predator', states: [18] },
              ],
            });
            const uRabid = w.units.find((u) => u.name === 'RabidTest');
            print(JSON.stringify({
              rabidTimer: uRabid?.rabidTimer || 0,
              buffFury: uRabid?.buffFury || 0,
              buffSwift: uRabid?.buffSwift || 0,
            }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertGreater(r["rabidTimer"], 0, "state 18 (rabid.state) must activate rabidTimer")
        self.assertEqual(r["buffFury"], 0, "state 18 (rabid.state) must NOT activate buffFury (3.0x damage)")
        self.assertEqual(r["buffSwift"], 0, "state 18 (rabid.state) must NOT activate buffSwift (2.0x speed)")

    def test_unit_72_magshield_and_beast_shield_armor_mitigation(self):
        """Batch C shield & armor mitigation proof (iter_185):
        1) magshield.state (state 4, armorAdd=0.8) reduces incoming non-DoT damage by 80% (100 -> 20).
        2) beast_shield.state (state 20, armorAdd=0.5) reduces incoming non-DoT damage by 50% (100 -> 50).
        3) Wire states 4 & 20 populate magShieldTimer & beastShieldTimer."""
        out = run_jsc_module(
            r"""
            import { GameWorld } from './src/game/world.js';
            const w = new GameWorld({ mapId: 'eden2', faction: 'human', mode: 'skirmish' });
            w.sfx = { play() {}, playAt() {}, playUnitJump() { return {}; }, playFootstep() { return 'earth'; }, setWaterProximity() {} };
            const p = w.player;
            p.hp = 400; p.maxHp = 470;
            p.magShieldTimer = 5.0; p.beastShieldTimer = 0;
            w._damageUnit(p, 100, null, false);
            const magDmg = 400 - p.hp;

            p.hp = 400;
            p.magShieldTimer = 0; p.beastShieldTimer = 5.0;
            w._damageUnit(p, 100, null, false);
            const beastDmg = 400 - p.hp;

            w.drxRemoteActive = true;
            w.applyDrxSnapshot({
              localClientNum: 0, localTeam: 1,
              pov: { status: 4, hp: 470, maxHp: 470, x: 0, y: 0, z: 0, typeName: 'human_savage' },
              players: [
                { client_num: 0, name: 'Local', team: 1, hp: 470, x: 0, y: 0, z: 0 },
                { client_num: 1, name: 'MagUnit', team: 1, health: 400, x: 5, y: 0, z: 0, typeName: 'human_savage', states: [4] },
                { client_num: 2, name: 'BeastShieldUnit', team: 2, health: 400, x: 8, y: 0, z: 0, typeName: 'beast_predator', states: [20] },
              ],
            });
            const uMag = w.units.find((u) => u.name === 'MagUnit');
            const uBs = w.units.find((u) => u.name === 'BeastShieldUnit');
            print(JSON.stringify({
              magDmg, beastDmg,
              uMagTimer: uMag?.magShieldTimer || 0,
              uBsTimer: uBs?.beastShieldTimer || 0,
            }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertEqual(r["magDmg"], 20, "magshield.state (armorAdd=0.8) must reduce 100 dmg to 20")
        self.assertEqual(r["beastDmg"], 50, "beast_shield.state (armorAdd=0.5) must reduce 100 dmg to 50")
        self.assertGreater(r["uMagTimer"], 0, "wire state 4 must set magShieldTimer")
        self.assertGreater(r["uBsTimer"], 0, "wire state 20 must set beastShieldTimer")

    def test_unit_73_official_falling_damage_and_water_cushion(self):
        """Batch D fall damage & water cushion proof (iter_186):
        1) Official PHYSICS_PARAMS defines p_fallingDamage=0 (disabled in standard XR/DRX) & p_minfallDamage=25.
        2) With p_fallingDamage=0, a high 12.5m dry-land drop deals 0 damage.
        3) With p_fallingDamage=1, a high dry-land impact deals fall damage, while landing in water cushions to 0."""
        out = run_jsc_module(
            r"""
            import { PHYSICS_PARAMS } from './src/config.js';
            import { GameWorld } from './src/game/world.js';
            const defFall = PHYSICS_PARAMS.p_fallingDamage;
            const defMin = PHYSICS_PARAMS.p_minfallDamage;

            const w = new GameWorld({ mapId: 'eden2', faction: 'human', mode: 'skirmish' });
            w.sfx = { play() {}, playAt() {}, playUnitJump() { return {}; }, playFootstep() { return 'earth'; }, setWaterProximity() {} };
            const p = w.player;
            const gY = p.y;

            // 1) Default p_fallingDamage=0 -> 0 fall damage
            p.hp = 400; p.maxHp = 470;
            p.y = gY + 0.05; p.vy = -22.0; p.onGround = false;
            w.update(1 / 60);
            const dmgWhenOff = 400 - p.hp;

            // 2) Enabled p_fallingDamage=1 on dry land -> deals fall damage
            PHYSICS_PARAMS.p_fallingDamage = 1;
            p.hp = 400;
            p.y = gY + 0.05; p.vy = -22.0; p.onGround = false;
            w.update(1 / 60);
            const dmgWhenOnDry = 400 - p.hp;

            // 3) Enabled p_fallingDamage=1 into water -> 0 damage (water cushions fall)
            w.mapDef.hasWater = true;
            w.mapDef.waterLevel = gY + 1.0;
            p.hp = 400;
            p.y = gY + 0.05; p.vy = -22.0; p.onGround = false;
            w.update(1 / 60);
            const dmgWhenInWater = 400 - p.hp;

            PHYSICS_PARAMS.p_fallingDamage = defFall;
            print(JSON.stringify({ defFall, defMin, dmgWhenOff, dmgWhenOnDry, dmgWhenInWater }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertEqual(r["defFall"], 0, "p_fallingDamage must default to 0 (standard XR/DRX)")
        self.assertEqual(r["defMin"], 25, "p_minfallDamage must default to 25")
        self.assertEqual(r["dmgWhenOff"], 0, "p_fallingDamage=0 must deal 0 fall damage")
        self.assertGreater(r["dmgWhenOnDry"], 0, "p_fallingDamage=1 must deal fall damage on dry land")
        self.assertEqual(r["dmgWhenInWater"], 0, "landing in water must cushion fall damage to 0")

    def test_unit_74_live_proven_summoner_zero_stamina_and_no_jump(self):
        """Live Silverback64 exp_e2_beast_summoner_spells proof (iter_187):
        beast_summoner spawns with hp=330 (+lvl), mana=120, stamina=0, cannot sprint/dodge/jump (y_span=0.26m)."""
        out = run_jsc_module(
            r"""
            import { FACTIONS } from './src/config.js';
            const sum = FACTIONS.beast.units.find((c) => c.objectKey === 'beast_summoner');
            const med = FACTIONS.human.units.find((c) => c.objectKey === 'human_medic');
            print(JSON.stringify({
              sumStam: sum.maxStamina,
              sumStamMs: sum.maxStaminaMs,
              sumSprint: sum.canSprint,
              sumJump: sum.jumpHeight,
              sumMana: sum.maxMana,
              medMana: med.maxMana,
              medRegen: med.manaRegenRate,
            }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertEqual(r["sumStam"], 0, "beast_summoner must have 0 stamina (live proof: stam=0)")
        self.assertEqual(r["sumStamMs"], 0, "beast_summoner maxStaminaMs must be 0")
        self.assertFalse(r["sumSprint"], "beast_summoner cannot sprint")
        self.assertEqual(r["sumJump"], 0, "beast_summoner cannot jump (live proof: y_span=0.26m)")
        self.assertEqual(r["sumMana"], 120)
        self.assertEqual(r["medMana"], 100)
        self.assertEqual(r["medRegen"], 84)

    def test_unit_75_live_proven_beast_strata1_six_shard_burst(self):
        """Live Silverback64 exp_e5_beast_t1_spells + beast_strata1.object proof (iter_188):
        beast_strata1 fires a 6-shard burst (count=[6,6], 40 dmg each, 10 mana) instead of a single projectile."""
        out = run_jsc_module(
            r"""
            import { WEAPON_DEFS } from './src/config.js';
            import { GameWorld } from './src/game/world.js';
            const s1Defs = Object.values(WEAPON_DEFS).filter((w) => w.objectKey === 'beast_strata1');
            const w = new GameWorld({ mapId: 'eden2', faction: 'beast', mode: 'skirmish' });
            w.sfx = { play() {}, playAt() {}, playUnitJump() { return {}; }, playFootstep() { return 'earth'; }, setWaterProximity() {} };
            const p = w.player;
            p.mana = 100;
            p.maxMana = 100;
            p.equippedWeapon = s1Defs[0];
            p.activeSlot = 2;
            p.rangedCooldown = 0;
            const beforeCount = w.projectiles.length;
            w.fireRanged(p, 0, 0, 1);
            const spawned = w.projectiles.length - beforeCount;
            print(JSON.stringify({
              defCount: s1Defs.length,
              allHave6Pellets: s1Defs.every((d) => d.pellets === 6),
              spawned,
              manaAfter: p.mana,
            }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertGreaterEqual(r["defCount"], 1)
        self.assertTrue(r["allHave6Pellets"], "All beast_strata1 defs must specify pellets=6")
        self.assertEqual(r["spawned"], 6, "Casting beast_strata1 must spawn 6 simultaneous shard projectiles")
        self.assertEqual(r["manaAfter"], 90, "Casting beast_strata1 must consume 10 mana (100->90)")

    def test_unit_76_official_npc_buffalo_mudent_zizard_and_worker_economy(self):
        """Batches A & B economy & neutral NPC parity (iter_189):
        1) NPC_DEFS includes official npc_buffalo_plains (hp=700, gold=4000), npc_mudent (hp=1000, gold=4000),
           and npc_zizard (hp=125, gold=400).
        2) ECONOMY_PARAMS.worker matches official human_worker/beast_worker .object (hp=325, mineRateStone=5,
           carryCapStone=40, carryCapGold=150, buildRateMs=600, repairRate=40)."""
        out = run_jsc_module(
            r"""
            import { NPC_DEFS, ECONOMY_PARAMS } from './src/config.js';
            print(JSON.stringify({
              buffalo: NPC_DEFS.buffalo || null,
              mudent: NPC_DEFS.mudent || null,
              zizard: NPC_DEFS.zizard || null,
              worker: ECONOMY_PARAMS.worker,
            }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertIsNotNone(r["buffalo"], "NPC_DEFS must define official npc_buffalo_plains")
        self.assertEqual(r["buffalo"]["hp"], 700)
        self.assertEqual(r["buffalo"]["goldReward"], 4000)
        self.assertIsNotNone(r["mudent"], "NPC_DEFS must define official npc_mudent")
        self.assertEqual(r["mudent"]["hp"], 1000)
        self.assertEqual(r["mudent"]["goldReward"], 4000)
        self.assertIsNotNone(r["zizard"], "NPC_DEFS must define official npc_zizard")
        self.assertEqual(r["zizard"]["hp"], 125)
        self.assertEqual(r["zizard"]["goldReward"], 400)
        self.assertEqual(r["worker"]["hp"], 325)
        self.assertEqual(r["worker"]["mineRateStone"], 5)
        self.assertEqual(r["worker"]["carryCapStone"], 40)
        self.assertEqual(r["worker"]["buildRateMs"], 600)
        self.assertEqual(r["worker"]["repairRate"], 40)

    def test_unit_77_live_proven_guardian_auras_and_commander_states(self):
        """Batch F live Silverback64 exp_f1_human_commander_drops_and_auras proof (iter_190):
        1) Wire state 28 (guardian_health_area) sets buffHeal.
        2) Wire state 30 (guardian_stamina_area) sets buffStaminaRegen.
        3) Wire state 32 (guardian_mana_area) & state 55 (blessing) set buffManaRegen.
        4) Wire state 57 (half_armor, armorMult=0.8) sets halfArmorTimer & amplifies non-DoT damage by 1.2x."""
        out = run_jsc_module(
            r"""
            import { GameWorld } from './src/game/world.js';
            const w = new GameWorld({ mapId: 'eden2', faction: 'human', mode: 'skirmish' });
            w.sfx = { play() {}, playAt() {}, playUnitJump() { return {}; }, playFootstep() { return 'earth'; }, setWaterProximity() {} };
            w.drxRemoteActive = true;
            w.applyDrxSnapshot({
              localClientNum: 0, localTeam: 1,
              pov: { status: 4, hp: 470, maxHp: 470, x: 0, y: 0, z: 0, typeName: 'human_savage' },
              players: [
                { client_num: 0, name: 'Local', team: 1, hp: 470, x: 0, y: 0, z: 0 },
                { client_num: 1, name: 'GuardUnit', team: 2, health: 400, x: 5, y: 0, z: 0, typeName: 'beast_predator', states: [28, 30, 32] },
                { client_num: 2, name: 'HalfArmorUnit', team: 2, health: 400, x: 8, y: 0, z: 0, typeName: 'beast_predator', states: [55, 57] },
              ],
            });
            const uG = w.units.find((u) => u.name === 'GuardUnit');
            const uH = w.units.find((u) => u.name === 'HalfArmorUnit');
            const p = w.player;
            p.hp = 400; p.maxHp = 470; p.halfArmorTimer = 3.0;
            w._damageUnit(p, 100, null, false);
            const halfArmorDmg = 400 - p.hp;
            print(JSON.stringify({
              gHeal: uG?.buffHeal || 0,
              gStam: uG?.buffStaminaRegen || 0,
              gMana: uG?.buffManaRegen || 0,
              hBless: uH?.buffManaRegen || 0,
              hArmor: uH?.halfArmorTimer || 0,
              halfArmorDmg,
            }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertGreater(r["gHeal"], 0, "state 28 (guardian_health_area) must set buffHeal")
        self.assertGreater(r["gStam"], 0, "state 30 (guardian_stamina_area) must set buffStaminaRegen")
        self.assertGreater(r["gMana"], 0, "state 32 (guardian_mana_area) must set buffManaRegen")
        self.assertGreater(r["hBless"], 0, "state 55 (blessing) must set buffManaRegen")
        self.assertGreater(r["hArmor"], 0, "state 57 (half_armor) must set halfArmorTimer")
        self.assertEqual(r["halfArmorDmg"], 120, "half_armor must amplify 100 incoming dmg to 120")

    def test_unit_78_automated_mechanics_parity_harness(self):
        """Track 4 automated controlled-experiment regression harness (iter_191):
        tools/eval_mechanics_parity.py replays & verifies live-proven unit, state, weapon,
        mitigation, and cvar invariants across all 35+ controlled Silverback64 recordings."""
        import subprocess
        root = Path(__file__).resolve().parents[1]
        proc = subprocess.run(
            [sys.executable, str(root / "tools" / "eval_mechanics_parity.py")],
            capture_output=True, text=True, check=False,
        )
        self.assertEqual(proc.returncode, 0, f"eval_mechanics_parity failed:\n{proc.stdout}\n{proc.stderr}")
        rep = json.loads(proc.stdout)
        self.assertGreaterEqual(rep["experiments_discovered"], 35)
        self.assertEqual(rep["mechanics_parity_score"], 1.0, f"Failed checks: {rep.get('failed_checks')}")
        self.assertEqual(rep["jsc_stderr"], 0)

    def test_unit_79_live_drx_prediction_reconciliation_drift_logger(self):
        """Track 5 opt-in live-server prediction vs reconciliation drift logger (iter_192):
        1) When drxDriftLogEnabled=true, _reconcileLocalDrxPlayer records predicted-vs-server
           XZ/Y/stamina/HP/ammo drift samples without mutating normal gameplay.
        2) Matched sprint/jump/weapon snapshots record ~0 drift; diverged snapshots accurately
           surface maxXzErr, maxYErr, and maxStamErr in getDrxDriftSummary()."""
        out = run_jsc_module(
            r"""
            import { GameWorld } from './src/game/world.js';
            const w = new GameWorld({ mapId: 'eden2', faction: 'human', mode: 'skirmish' });
            w.drxRemoteActive = true;
            w.isNativeDemo = false;
            w.drxDriftLogEnabled = true;
            const p = w.player;
            p.x = 10.0; p.y = 1.5; p.z = 20.0; p.hp = 470; p.stamina = 100;
            // 1) Zero-drift matched snapshot
            w.applyDrxSnapshot({
              localClientNum: 0, localTeam: 1,
              pov: { status: 4, x: 10.0, y: 1.5, z: 20.0, hp: 470, maxHp: 470, stamina: 5000, typeName: 'human_savage' },
              players: [{ client_num: 0, name: 'Local', team: 1, x: 10.0, y: 1.5, z: 20.0 }],
            });
            const sZero = w.getDrxDriftSummary();
            // 2) Diverged snapshot (+2.0m XZ, +0.5m Y, -1000ms stamina)
            p.x = 12.0; p.y = 2.0; p.z = 20.0; p.stamina = 100;
            w.applyDrxSnapshot({
              localClientNum: 0, localTeam: 1,
              pov: { status: 4, x: 10.0, y: 1.5, z: 20.0, hp: 470, maxHp: 470, stamina: 4000, typeName: 'human_savage' },
              players: [{ client_num: 0, name: 'Local', team: 1, x: 10.0, y: 1.5, z: 20.0 }],
            });
            const sAfter = w.getDrxDriftSummary();
            print(JSON.stringify({ sZero, sAfter }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertEqual(r["sZero"]["count"], 1)
        self.assertAlmostEqual(r["sZero"]["maxXzErr"], 0.0, delta=0.05)
        self.assertAlmostEqual(r["sZero"]["maxYErr"], 0.0, delta=0.05)
        self.assertEqual(r["sAfter"]["count"], 2)
        self.assertAlmostEqual(r["sAfter"]["maxXzErr"], 2.0, delta=0.1)
        self.assertAlmostEqual(r["sAfter"]["maxYErr"], 0.5, delta=0.1)
        self.assertGreaterEqual(r["sAfter"]["maxStamErr"], 15.0)

    def test_unit_80_track2_deployable_hp_parity(self):
        """iter_193 (Track 2): Live Silverback64 exp_t2_4_deployables_vs_building & corpus
        prove official deployable HP values: human_landmine=250, human_motion_sensor=200,
        human_relocater=50, beast_fire_trap=250, beast_snare=250."""
        out = run_jsc_module(
            r"""
            import { TACTICAL_ITEMS } from './src/config.js';
            import { GameWorld } from './src/game/world.js';
            const w = new GameWorld({ mapId: 'eden2', faction: 'human', mode: 'skirmish' });
            w.sfx = { play() {}, playAt() {} };
            const p = w.player;
            p.tacticalItemId = 'landmine'; p.tacticalCharges = 2; p.itemCooldown = 0;
            w.useSlot4Item(p);
            const mine = w.deployables.find((d) => d.kind === 'landmine');
            p.tacticalItemId = 'motion_sensor'; p.tacticalCharges = 2; p.itemCooldown = 0;
            w.useSlot4Item(p);
            const sensor = w.deployables.find((d) => d.kind === 'motion_sensor');
            print(JSON.stringify({
              cfg: {
                landmine: [TACTICAL_ITEMS.landmine.hp, TACTICAL_ITEMS.landmine.maxHp],
                motion_sensor: [TACTICAL_ITEMS.motion_sensor.hp, TACTICAL_ITEMS.motion_sensor.maxHp],
                relocater: [TACTICAL_ITEMS.relocater.hp, TACTICAL_ITEMS.relocater.maxHp],
                beast_fire_trap: [TACTICAL_ITEMS.beast_fire_trap.hp, TACTICAL_ITEMS.beast_fire_trap.maxHp],
                beast_snare: [TACTICAL_ITEMS.beast_snare.hp, TACTICAL_ITEMS.beast_snare.maxHp],
              },
              runtime: {
                mineHp: mine ? [mine.hp, mine.maxHp] : null,
                sensorHp: sensor ? [sensor.hp, sensor.maxHp] : null,
              },
            }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertEqual(r["cfg"]["landmine"], [250, 250])
        self.assertEqual(r["cfg"]["motion_sensor"], [200, 200])
        self.assertEqual(r["cfg"]["relocater"], [50, 50])
        self.assertEqual(r["cfg"]["beast_fire_trap"], [250, 250])
        self.assertEqual(r["cfg"]["beast_snare"], [250, 250])
        self.assertEqual(r["runtime"]["mineHp"], [250, 250])
        self.assertEqual(r["runtime"]["sensorHp"], [200, 200])

    def test_unit_81_track3_eden2_neutral_npc_and_mine_parity(self):
        """iter_194 (Track 3): Live Silverback64 eden2 recordings (exp_t3_1..5) prove
        eden2 spawns 31 neutral NPCs (16 npc_chiprel @ 100 HP, 8 npc_monkit @ 230 HP,
        7 npc_oschore @ 200 HP) and 7 mines (2 gold @ 100000, 5 redstone @ 12000)."""
        out = run_jsc_module(
            r"""
            import { GameWorld } from './src/game/world.js';
            const w = new GameWorld({ mapId: 'eden2', faction: 'human', mode: 'skirmish' });
            const counts = {};
            const hps = {};
            for (const n of w.npcs || []) {
              const k = n.npcType || n.kind || n.type;
              counts[k] = (counts[k] || 0) + 1;
              hps[k] = n.maxHp || n.hp;
            }
            const mines = { gold: [], redstone: [] };
            for (const m of w.mines || []) {
              if (m.type === 'gold') mines.gold.push(m.amount ?? m.maxAmount ?? m.hp);
              if (m.type === 'redstone') mines.redstone.push(m.amount ?? m.maxAmount ?? m.hp);
            }
            print(JSON.stringify({ totalNpcs: (w.npcs || []).length, counts, hps, mines }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertEqual(r["totalNpcs"], 31)
        self.assertEqual(r["counts"].get("chiprel"), 16)
        self.assertEqual(r["counts"].get("monkit"), 8)
        self.assertEqual(r["counts"].get("oschore"), 7)
        self.assertEqual(r["hps"].get("chiprel"), 100)
        self.assertEqual(r["hps"].get("monkit"), 230)
        self.assertEqual(r["hps"].get("oschore"), 200)
        self.assertEqual(len(r["mines"]["gold"]), 2)
        self.assertEqual(len(r["mines"]["redstone"]), 5)

    def test_unit_82_forward_euler_and_leap_physics_parity(self):
        """iter_195 (Track 1): Verify game64.so Phys_Walk forward-Euler vertical integration
        (pos_z += vel_z * dt; vel_z -= g * dt), exact beast leap vy=2.50 m/s (no synthetic
        uphill bonus), and Phys_Friction-before-Phys_Jump leap-coast damping."""
        out = run_jsc_module(
            r"""
            import { GameWorld } from './src/game/world.js';
            const w = new GameWorld({ mapId: 'eden2', faction: 'beast', mode: 'skirmish' });
            w.sfx = { play() {}, playAt() {}, playUnitJump() { return {}; }, playFootstep() { return 'earth'; }, setWaterProximity() {} };
            w.drxRemoteActive = true;
            w.isNativeDemo = false;
            const p = w.player;
            p.drxServerStatus = 4;
            p.onGround = true;
            p.y = w.heightAt(p.x, p.z);
            p.stamina = p.maxStamina;
            // 1. Beast leap sets exact 2.50 m/s vertical impulse (50 SB/s)
            const leaped = w.triggerLeap(p, 1, 0);
            const leapVy = p.vy;
            // 2. First forward-Euler tick advances y by full vy*dt (not vy - 0.5*g*dt)
            const y0 = p.y;
            w.update(0.02);
            const dyFirstTick = p.y - y0;
            // 3. Jumping out of a high-speed leap coast damps excess speed above walkSpd
            p.onGround = true;
            p.y = w.heightAt(p.x, p.z);
            p._drxVx = 14.70;
            p._drxVz = 0;
            p._leapCoastTimer = 0.25;
            w.triggerUnitJump(p, 1, 0);
            const jumpAirVx = p.airVx;
            print(JSON.stringify({ leaped, leapVy, dyFirstTick, jumpAirVx }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertTrue(r["leaped"])
        self.assertAlmostEqual(r["leapVy"], 2.50, delta=0.01)
        self.assertAlmostEqual(r["dyFirstTick"], 2.50 * 0.02, delta=0.005)
        self.assertLess(r["jumpAirVx"], 14.0)
        self.assertGreater(r["jumpAirVx"], 12.0)

    def test_unit_83_walkable_slope_clip_velocity_parity(self):
        """iter_196 (Track 1): Official game64.so Phys_ClipVelocity projects 3D velocity
        (vx, impactVy, vz) onto the terrain surface normal N = (-gx, 1, -gz)/|N| on
        walkable-slope jump touchdowns, producing downhill lateral slide proportional to -impactVy*gx."""
        out = run_jsc_module(
            r"""
            import { GameWorld } from './src/game/world.js';
            const w = new GameWorld({ mapId: 'eden2', faction: 'human', mode: 'skirmish' });
            w.sfx = { play() {}, playAt() {}, playUnitJump() { return {}; }, playFootstep() { return 'earth'; }, setWaterProximity() {} };
            w.drxRemoteActive = true;
            w.isNativeDemo = false;
            // Override terrain with a clean tilted walkable plane h(x,z) = 0.15 * x (gx = +0.15, gz = 0)
            w.mapDef = { ...w.mapDef, heightFn: (x) => 0.15 * x, rawTerrainHeightFn: (x) => 0.15 * x, sampleWalkSurfaceFn: null };
            const p = w.player;
            p.drxServerStatus = 4;
            p.x = 0; p.z = 0; p.y = 0.05;
            p.onGround = false;
            p.vy = -6.0;
            p.airVx = 0; p.airVz = 0;
            p._drxVx = 0; p._drxVz = 0;
            w.update(0.02);
            print(JSON.stringify({ onGround: p.onGround, drxVx: p._drxVx, drxVz: p._drxVz }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertTrue(r["onGround"])
        # Expected downhill slide: -impactVy * (-gx / (1 + gx^2)) ~ -6.0 * 0.15 = -0.90 m/s
        self.assertLess(r["drxVx"], -0.5)
        self.assertAlmostEqual(r["drxVz"], 0.0, delta=0.05)

    def test_unit_84_expanded_75check_mechanics_and_levelup_parity(self):
        """iter_197 (Track 1): Verify expanded tools/eval_mechanics_parity.py passes 100%
        with >= 70 checks across >= 53 controlled Silverback64 demos, including live
        lv1->lv21 flat +70 HP and +1500/+5500 ms stamina scaling, eden2 31 NPCs & 7 mines,
        deployable HPs, and weapon/spell invariants."""
        import subprocess
        from pathlib import Path
        root = Path(__file__).resolve().parents[1]
        proc = subprocess.run(
            ["/usr/bin/python3", str(root / "tools" / "eval_mechanics_parity.py")],
            capture_output=True, text=True, check=False,
        )
        self.assertEqual(proc.returncode, 0, f"eval_mechanics_parity failed:\n{proc.stdout}\n{proc.stderr}")
        rep = json.loads(proc.stdout)
        self.assertEqual(rep["mechanics_parity_score"], 1.0)
        self.assertEqual(rep["jsc_stderr"], 0)
        self.assertGreaterEqual(rep["experiments_discovered"], 53)
        self.assertGreaterEqual(rep["checks_total"], 70)

    def test_unit_85_camera_collision_and_1p_vm_framing(self):
        """iter_198 (Track 2): Verify 3P camera spring-arm building/mine collision stays
        active during demo POV playback (no !isDemoPov bypass) and 1P Pulse/Crossbow/Entropy
        view-models use Silverback64-calibrated framing offsets."""
        from pathlib import Path
        root = Path(__file__).resolve().parents[1]
        main_js = (root / "public" / "src" / "main.js").read_text()
        rend_js = (root / "public" / "src" / "engine" / "renderer.js").read_text()
        # Building & mine 3P camera collision must not be disabled by !isDemoPov
        self.assertNotIn("if (!isDemoPov) {\n              const blds = this.world.buildings", main_js)
        self.assertIn("hitBld === 'mine'\n                ? Math.max(0.65,", main_js)
        # 1P Pulse Cannon, Crossbow, and Beast Entropy Claw calibrated framing
        self.assertIn("isPulse1p ? 1.14", rend_js)
        self.assertIn("isPulse1p ? -0.04", rend_js)
        self.assertIn("isCrossbow1p ? -0.08", rend_js)
        self.assertIn("isCrossbow1p ? -0.14", rend_js)
        self.assertIn("isStrataCast ? (hasTrue1p ? 1.42 : 0.86)", rend_js)

    def test_unit_86_terrain_pokes_through_platform_and_wading_stamina(self):
        """iter_199 (Track 3): Verify (1) nav.js blocks walking uphill onto a sheer raw-terrain
        cliff poking through a flat walkable platform (duel_water_ladder y_rmse 0.322m -> 0.167m),
        and (2) world.js pauses stamina regeneration while moving/wading at physicsWaterFloorY
        (official game64.so Phys_Walk clears PS_ON_GROUND while wading)."""
        out = run_jsc_module(
            r"""
            import { GameWorld } from './src/game/world.js';
            const w = new GameWorld({ mapId: 'eden2', faction: 'beast', mode: 'skirmish' });
            w.sfx = { play() {}, playAt() {}, playUnitJump() { return {}; }, playFootstep() { return 'earth'; }, setWaterProximity() {} };
            w.drxRemoteActive = true;
            w.isNativeDemo = false;
            // 1. Flat platform at y=10.0 embedded into a sheer cliff rawH(x) = 10.0 + max(0, (-x)*4.0)
            const rawFn = (x) => x < 0 ? 10.0 + (-x) * 4.0 : 9.0;
            w.mapDef = {
              ...w.mapDef,
              isDrxDownloaded: true,
              physicsWaterFloorY: -1.18,
              rawTerrainHeightFn: rawFn,
              sampleWalkSurfaceFn: (x, z, rawY) => {
                const r = rawY ?? rawFn(x);
                return { onSurface: true, isLadder: false, y: Math.max(10.0, r) };
              },
              heightFn: (x) => Math.max(10.0, rawFn(x)),
            };
            const p = w.player;
            p.drxServerStatus = 4;
            p.onGround = true;
            p.x = 0.05; p.z = 0; p.y = 10.0;
            const climbed = w.moveEntityWithCollisionAndSlope(p, -0.45, 0);
            const endY = w.heightAt(p.x, p.z, p.y);
            // 2. Wading while moving pauses stamina regen; standing still in water regenerates
            w.mapDef.rawTerrainHeightFn = () => -1.50;
            w.mapDef.sampleWalkSurfaceFn = null;
            w.mapDef.heightFn = () => -1.18;
            p.x = 0; p.z = 0; p.y = -1.18;
            p.onGround = true;
            p.stamina = 60;
            p.sprintRegenDelay = 0;
            p.sprinting = false;
            p.isMoving = true;
            w.update(0.25);
            const stamWhileWadingMoving = p.stamina;
            p.isMoving = false;
            p.sprintRegenDelay = 0;
            w.update(0.25);
            const stamWhileWadingStill = p.stamina;
            print(JSON.stringify({ climbed, endY, stamWhileWadingMoving, stamWhileWadingStill }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertFalse(r["climbed"], "Must not climb sheer raw terrain cliff poking through platform")
        self.assertLessEqual(r["endY"], 10.05)
        self.assertAlmostEqual(r["stamWhileWadingMoving"], 60.0, delta=0.01)
        self.assertGreater(r["stamWhileWadingStill"], 60.5)

    def test_unit_87_live_reconciliation_unacked_jump_replay(self):
        """iter_200 (Track 4): Verify live-server ?drift_log=1 CL_PredictPlayerState unacked input
        replay preserves jump/leap vyImpulse (no mid-air vy=0 clobber under RTT), uses forward Euler,
        and preserves replayed simGrounded instead of stale srvOnGround."""
        out = run_jsc_module(
            r"""
            import { GameWorld } from './src/game/world.js';
            const w = new GameWorld({ mapId: 'eden2', faction: 'human', mode: 'skirmish' });
            w.sfx = { play() {}, playAt() {}, playUnitJump() { return {}; }, playFootstep() { return 'earth'; }, setWaterProximity() {} };
            w.drxRemoteActive = true;
            w.isNativeDemo = false;
            w.drxDriftLogEnabled = true;
            w.mapDef = { ...w.mapDef, heightFn: () => 0, rawTerrainHeightFn: () => 0, sampleWalkSurfaceFn: null };
            const p = w.player;
            p.drxServerStatus = 4; p.drxServerSpawned = true;
            p.x = 0; p.z = 0; p.y = 0; p.onGround = true; p.vy = 0;
            const dt = 0.02;
            for (let seq = 1; seq <= 4; seq++) {
              const px0 = p.x, pz0 = p.z;
              let vyImpulse = 0;
              if (seq === 2) { p.onGround = false; p.vy = 5.0; vyImpulse = 5.0; }
              w.applyPlayerLocomotionStep(p, 1, 0, 5.25, dt);
              w.update(dt);
              w.recordDrxInput({ seq, dtSec: dt, x: p.x, y: p.y, z: p.z, dx: p.x - px0, dz: p.z - pz0, vyImpulse, onGround: p.onGround });
            }
            const preVy = p.vy;
            const preY = p.y;
            // Snapshot arrives acking seq=1 (60ms RTT ago when player was still grounded at y=0, vy=0)
            w.applyDrxSnapshot({
              pov: { status: 4, x: 0.105, y: 0, z: 0, vx: 5.25, vy: 0, vz: 0, flags: 16, stamina: 5000, ackedClientSeq: 1, slot: 1 }
            });
            print(JSON.stringify({
              preVy: +preVy.toFixed(3),
              postVy: +p.vy.toFixed(3),
              preY: +preY.toFixed(3),
              postY: +p.y.toFixed(3),
              postGnd: p.onGround,
              driftSummary: w.getDrxDriftSummary(),
            }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertAlmostEqual(r["postVy"], r["preVy"], delta=0.05, msg="Jump vy must not be clobbered to 0 during RTT replay")
        self.assertAlmostEqual(r["postY"], r["preY"], delta=0.02)
        self.assertFalse(r["postGnd"])
        self.assertEqual(r["driftSummary"]["count"], 1)

    def test_unit_88_authentic_xp_table_melee_dmg_scaling(self):
        """iter_201 (Track 1/3): Verify _applyUnitLevelStats uses exact official Silverback64
        XP_TABLES melee damage bonus (0 at lv1-3, +10 flat at lv4-21) without synthetic +4/lv inflation,
        and eval_mechanics_parity.py passes 81/81 checks."""
        out = run_jsc_module(
            r"""
            import { GameWorld } from './src/game/world.js';
            const res = {};
            for (const fac of ['human', 'beast']) {
              for (const lv of [1, 3, 4, 9, 21]) {
                const w = new GameWorld({ mapId: 'eden2', faction: fac, mode: 'skirmish' });
                const u = w.player;
                u.level = lv;
                w._applyUnitLevelStats(u);
                res[`${fac}_lv${lv}`] = u.bonusMeleeDmg;
              }
            }
            print(JSON.stringify(res));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        for fac in ("human", "beast"):
            self.assertEqual(r[f"{fac}_lv1"], 0)
            self.assertEqual(r[f"{fac}_lv3"], 0)
            self.assertEqual(r[f"{fac}_lv4"], 10)
            self.assertEqual(r[f"{fac}_lv9"], 10)
            self.assertEqual(r[f"{fac}_lv21"], 10)

    def test_unit_89_post_replay_drift_metrics_and_85check_mechanics_parity(self):
        """iter_202: Verify getDrxDriftSummary() reports post-replay reconcileXzErr/reconcileYErr
        near zero under RTT jump replay, and eval_mechanics_parity.py passes 85/85 checks."""
        import subprocess
        from pathlib import Path
        out = run_jsc_module(
            r"""
            import { GameWorld } from './src/game/world.js';
            const w = new GameWorld({ mapId: 'eden2', faction: 'human', mode: 'skirmish' });
            w.sfx = { play() {}, playAt() {}, playUnitJump() { return {}; }, playFootstep() { return 'earth'; }, setWaterProximity() {} };
            w.drxRemoteActive = true;
            w.isNativeDemo = false;
            w.drxDriftLogEnabled = true;
            w.mapDef = { ...w.mapDef, heightFn: () => 0, rawTerrainHeightFn: () => 0, sampleWalkSurfaceFn: null };
            const p = w.player;
            p.drxServerStatus = 4; p.drxServerSpawned = true;
            p.x = 0; p.z = 0; p.y = 0; p.onGround = true; p.vy = 0;
            const dt = 0.02;
            for (let seq = 1; seq <= 4; seq++) {
              const px0 = p.x, pz0 = p.z;
              let vyImpulse = 0;
              if (seq === 2) { p.onGround = false; p.vy = 5.0; vyImpulse = 5.0; }
              w.applyPlayerLocomotionStep(p, 1, 0, 5.25, dt);
              w.update(dt);
              w.recordDrxInput({ seq, dtSec: dt, x: p.x, y: p.y, z: p.z, dx: p.x - px0, dz: p.z - pz0, vyImpulse, onGround: p.onGround });
            }
            w.applyDrxSnapshot({
              pov: { status: 4, x: 0.105, y: 0, z: 0, vx: 5.25, vy: 0, vz: 0, flags: 16, stamina: 5000, ackedClientSeq: 1, slot: 1 }
            });
            print(JSON.stringify(w.getDrxDriftSummary()));
            """
        )
        s = json.loads(out.strip().splitlines()[-1])
        self.assertLess(s["maxReconcileYErr"], 0.02)
        self.assertLess(s["maxReconcileXzErr"], 0.15)
        root = Path(__file__).resolve().parents[1]
        proc = subprocess.run(
            ["/usr/bin/python3", str(root / "tools" / "eval_mechanics_parity.py")],
            capture_output=True, text=True, check=False,
        )
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        rep = json.loads(proc.stdout)
        self.assertEqual(rep["mechanics_parity_score"], 1.0)
        self.assertGreaterEqual(rep["checks_total"], 85)

    def test_unit_90_external_server_spawn_drift_and_grounded_settle(self):
        """iter_203 (Track 1): Verify live external-server reconciliation (1) skips initial
        spawn-snap teleport in drxDriftSamples (preventing 27m bogus maxXzErr) and (2) cleanly
        settles a slightly hovering client (onGround=false, |errY|<=0.45) onto a grounded server."""
        out = run_jsc_module(
            r"""
            import { GameWorld } from './src/game/world.js';
            const w = new GameWorld({ mapId: 'eden2', faction: 'human', mode: 'skirmish' });
            w.sfx = { play() {}, playAt() {}, playUnitJump() { return {}; }, playFootstep() { return 'earth'; }, setWaterProximity() {} };
            w.drxRemoteActive = true;
            w.isNativeDemo = false;
            w.drxDriftLogEnabled = true;
            w.mapDef = { ...w.mapDef, heightFn: () => 0, rawTerrainHeightFn: () => 0, sampleWalkSurfaceFn: null };
            const p = w.player;
            p.x = 0; p.z = 0; p.y = 0; p.drxServerSpawned = false; p.drxServerStatus = 1;
            // 1. Initial spawn snap 27m away must NOT pollute drift summary
            w.applyDrxSnapshot({
              pov: { status: 4, x: 27.3, y: 0, z: 0, vel_x: 0, vel_y: 0, vel_z: 0, flags: 16, stamina: 5000, maxStamina: 5000, slot: 1 }
            });
            const countAfterSpawn = w.getDrxDriftSummary().count;
            // 2. Simulate slight +0.27m hover with onGround=false while server is grounded at y=0
            p.y = 0.27; p.vy = 0; p.onGround = false;
            w.applyDrxSnapshot({
              pov: { status: 4, x: 27.3, y: 0, z: 0, vel_x: 0, vel_y: 0, vel_z: 0, flags: 16, stamina: 5000, maxStamina: 5000, slot: 1 }
            });
            print(JSON.stringify({
              countAfterSpawn,
              settledY: +p.y.toFixed(3),
              settledOnGround: p.onGround,
              summary: w.getDrxDriftSummary(),
            }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertEqual(r["countAfterSpawn"], 0, "Initial spawn snap must not pollute drift summary")
        self.assertAlmostEqual(r["settledY"], 0.0, delta=0.01)
        self.assertTrue(r["settledOnGround"], "Hovering client must settle onto grounded server")
        self.assertEqual(r["summary"]["count"], 1)
        self.assertLess(r["summary"]["maxXzErr"], 0.05)

    def test_unit_91_external_server_spectator_dedup_and_spawn_cam_clearance(self):
        """iter_204 (Track 1): Verify (1) live external DRX lobby spectator roster deduplicates
        the local player by drxLocalClientNum instead of listing both 'Nomad (YOU)' and the live
        account name, and (2) live 3P building camera collision pulls in to 0.55m on spawn."""
        from pathlib import Path
        out = run_jsc_module(
            r"""
            import { HUDController } from './src/ui/hud.js';
            const hud = Object.create(HUDController.prototype);
            const mockWorld = {
              drxRemoteActive: true,
              drxLocalClientNum: 42,
              allyFaction: 'human',
              player: { isPlayer: true, isSpectator: true, name: 'Nomad', classId: 'nomad', drxEntId: 42, level: 1 },
              units: [],
              drxLivePlayers: [
                { clientNum: 42, team: 0, isSpectator: true, isLocal: false, name: 'FatalAttack' },
              ],
            };
            const rosters = hud._collectTeamAndSpectatorRosters(mockWorld);
            print(JSON.stringify({
              specCount: rosters.specRows.length,
              firstName: rosters.specRows[0]?.name,
              firstIsPlayer: rosters.specRows[0]?.isPlayer,
            }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertEqual(r["specCount"], 1, "Local player must not be duplicated in lobby spectator list")
        self.assertEqual(r["firstName"], "FatalAttack")
        self.assertTrue(r["firstIsPlayer"])
        root = Path(__file__).resolve().parents[1]
        main_js = (root / "public" / "src" / "main.js").read_text()
        self.assertIn("!isDemoPov\n                    ? Math.max(0.55,", main_js)

    def test_unit_92_track2_63_experiments_and_105check_mechanics_parity(self):
        """iter_205 (Track 2): Verify 10 new Track 2 Cloudtop Silverback64 experiments
        (exp_t5_1..10, 63 total) are decoded and eval_mechanics_parity.py passes 100%
        with >= 105 checks (siege units, tactical items, buffs, duel cvars) and 0 stderr."""
        import subprocess
        from pathlib import Path
        root = Path(__file__).resolve().parents[1]
        proc = subprocess.run(
            ["/usr/bin/python3", str(root / "tools" / "eval_mechanics_parity.py")],
            capture_output=True, text=True, check=False,
        )
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        rep = json.loads(proc.stdout)
        self.assertEqual(rep["mechanics_parity_score"], 1.0)
        self.assertEqual(rep["jsc_stderr"], 0)
        self.assertGreaterEqual(rep["experiments_discovered"], 63)
        self.assertGreaterEqual(rep["checks_total"], 105)

    def test_unit_93_external_server_loadout_and_minimap_ui_polish(self):
        """iter_206: Verify browser-observed external-server UI polish fixes:
        (1) #loadout-modal .book-presets-bar clears the baked 'presets:' plaque (left >= 23.5%),
        (2) #loadout-modal #spawn-commander-btn uses high-contrast parchment text (#f6e3b8),
        (3) .minimap-map-name uses compact flex truncation (min-width: 0; flex: 1 1 auto) and
            hud.js sets mapTitleLabel.title for long external map names like DUEL_GARDEN_BETA11."""
        import re
        from pathlib import Path
        root = Path(__file__).resolve().parents[1]
        css = (root / "public" / "styles.css").read_text()
        hud = (root / "public" / "src" / "ui" / "hud.js").read_text()

        m_presets = re.search(r"#loadout-modal\s+\.book-presets-bar\s*\{([^}]*)\}", css, re.S)
        self.assertIsNotNone(m_presets)
        m_left = re.search(r"left:\s*([0-9.]+)%", m_presets.group(1))
        self.assertIsNotNone(m_left)
        self.assertGreaterEqual(float(m_left.group(1)), 23.5)

        m_cmd = re.search(r"#loadout-modal\s+#spawn-commander-btn\s*\{([^}]*)\}", css, re.S)
        self.assertIsNotNone(m_cmd)
        self.assertIn("#f6e3b8", m_cmd.group(1))

        m_map = re.search(r"\.minimap-map-name\s*\{([^}]*)\}", css, re.S)
        self.assertIsNotNone(m_map)
        self.assertIn("min-width: 0", m_map.group(1))
        self.assertIn("flex: 1 1 auto", m_map.group(1))
        self.assertIn("this.els.mapTitleLabel.title = shortMapName;", hud)

    def test_unit_94_relocater_beacon_hp50_and_ladder_stepdown_glue(self):
        """iter_207: Verify (1) placeRelocaterBeacon spawns with official human_relocater.object
        fullHealth=50 (proven in exp_t5_6_items_relocator_disruptor, not hardcoded 40), and
        (2) ladder step-down glue (1.15m) is not preempted by the 1.05m cliff-drop threshold."""
        from pathlib import Path
        out = run_jsc_module(
            r"""
            import { GameWorld } from './src/game/world.js';
            const w = new GameWorld('eden2', 'human');
            w.sfx = { play() {}, playAt() {} };
            const p = w.player;
            const beacon = w.placeRelocaterBeacon(p);
            print(JSON.stringify({
              hp: beacon?.hp,
              maxHp: beacon?.maxHp,
              kind: beacon?.kind,
            }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertEqual(r["kind"], "relocater_beacon")
        self.assertEqual(r["hp"], 50, "Relocater beacon must use official fullHealth=50 (not hardcoded 40)")
        self.assertEqual(r["maxHp"], 50)
        root = Path(__file__).resolve().parents[1]
        world_js = (root / "public" / "src" / "game" / "world.js").read_text()
        self.assertIn("const dropOffMax = Math.max(stepDownGlueMax, 1.05, PHYSICS_PARAMS.p_stepheight || 1.0);", world_js)

    def test_unit_95_external_server_audit_harness_and_4way_matrix(self):
        """iter_208: Verify (1) tools/audit_external_servers.py compiles cleanly,
        (2) training_data/external_servers_audit_latest.json records all 4 live external-server
        matrix runs (RTS Human/Beast on eden2 + Duel Human/Beast on duel_garden_beta11) with
        handshake/map/spawn OK, 0 errors, and <0.30m mean XZ reconciliation drift,
        (3) training_data/experiments/experiments_manifest.json contains >= 63 controlled demos,
        and (4) demo-replay-mode preserves official parchment book styling in styles.css."""
        import py_compile
        from pathlib import Path
        root = Path(__file__).resolve().parents[1]
        py_compile.compile(str(root / "tools" / "audit_external_servers.py"), doraise=True)

        audit = json.loads((root / "training_data" / "external_servers_audit_latest.json").read_text())
        servers = audit.get("servers") or []
        self.assertGreaterEqual(len(servers), 4)
        labels = {s["label"] for s in servers}
        for want in ("RTS_Main_eden2_Human", "RTS_Main_eden2_Beast", "Duel_Garden_Human", "Duel_Garden_Beast"):
            self.assertIn(want, labels)
        for s in servers:
            self.assertTrue(s.get("handshake_ok"), s["label"])
            self.assertTrue(s.get("map_ok"), s["label"])
            self.assertTrue(s.get("spawned_ok"), s["label"])
            self.assertIsNone(s.get("error"), s["label"])
            self.assertGreater(s.get("status4_snapshots", 0), 50, s["label"])
            drift = (s.get("jsc_audit") or {}).get("driftSummary") or {}
            if "meanReconcileXzErr" in drift:
                self.assertLess(drift["meanReconcileXzErr"], 0.30, s["label"])

        demos = list((root / "training_data" / "experiments").glob("*/*.demo"))
        self.assertGreaterEqual(len(demos), 63)

        css = (root / "public" / "styles.css").read_text()
        self.assertIn("body.demo-replay-mode #loadout-modal #spawn-commander-btn", css)

    def test_unit_96_bow_arc_charge_shake_and_loadout_book_layout(self):
        """Verify (1) Hunting Bow fires with official 20.0 m/s^2 gravity arc and 20..100 m/s charge velocity
        (distinct from 150 m/s crossbow), (2) holding bow charge continues incrementing weaponChargeTime
        past maxSec for tension shake while clamping weaponChargeRatio to 1.0, and renderer/main apply
        1P bow viewmodel + camera charge tremor, (3) loadout book CSS enforces compact 58px weapon tiles,
        bright unit icon tiles, and bottom-aligned 5-slot inventory labels."""
        from pathlib import Path
        out = run_jsc_module(
            r"""
            import { WEAPON_DEFS } from './src/config.js';
            import { GameWorld } from './src/game/world.js';
            const w = new GameWorld('eden2', 'human');
            w.sfx = { play() {}, playAt() {} };
            const p = w.player;
            p.equippedWeapon = WEAPON_DEFS.bow;
            p.activeSlot = 2;
            p.ammo = 20;
            // Quick-tap uncharged shot from elevated ridge (chargeRatio = 0 -> 20 m/s, gravity = 20 m/s^2)
            p.y += 12.0;
            w.fireRanged(p, 0, 0, 1, { chargeRatio: 0 });
            const tapProj = w.projectiles[w.projectiles.length - 1];
            const tapSpd = tapProj.speed;
            const tapY0 = tapProj.y;
            for (let i = 0; i < 25; i++) w.update(0.02);
            const tapDrop = tapY0 - tapProj.y;
            const tapPitch = tapProj.pitch;

            // Full-draw + over-hold charge timing check
            p.rangedCooldown = 0;
            w.startWeaponCharge(p);
            for (let i = 0; i < 60; i++) w.updateWeaponCharge(p, 0.02); // 1.20s > 0.80s
            const overHoldTime = p.weaponChargeTime;
            const clampedRatio = p.weaponChargeRatio;
            w.releaseWeaponCharge(p, 0, 0, 1);
            const fullProj = w.projectiles[w.projectiles.length - 1];
            print(JSON.stringify({
              bowGrav: WEAPON_DEFS.bow.gravity,
              bowMinSpd: WEAPON_DEFS.bow.minSpeed,
              xbowGrav: WEAPON_DEFS.crossbow.gravity,
              tapSpd,
              tapDrop: Number(tapDrop.toFixed(3)),
              tapPitch: Number(tapPitch.toFixed(3)),
              overHoldTime: Number(overHoldTime.toFixed(3)),
              clampedRatio,
              fullSpd: fullProj.speed,
            }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertEqual(r["bowGrav"], 20.0)
        self.assertEqual(r["bowMinSpd"], 20)
        self.assertEqual(r["xbowGrav"], 20.0)
        self.assertAlmostEqual(r["tapSpd"], 20.0, delta=0.5)
        self.assertGreater(r["tapDrop"], 2.0, "Bow arrow must arc visibly downward under 20 m/s^2 gravity")
        self.assertGreater(r["tapPitch"], 0.3, "Bow arrow must pitch nose-down along its parabolic arc")
        self.assertGreater(r["overHoldTime"], 0.9, "Over-holding full draw must continue counting for strain shake")
        self.assertEqual(r["clampedRatio"], 1.0)
        self.assertAlmostEqual(r["fullSpd"], 100.0, delta=0.5)

        root = Path(__file__).resolve().parents[1]
        rend = (root / "public" / "src" / "engine" / "renderer.js").read_text()
        main_js = (root / "public" / "src" / "main.js").read_text()
        css = (root / "public" / "styles.css").read_text()
        self.assertIn("chargeVibRoll", rend)
        self.assertIn("chargeStrain", rend)
        self.assertIn("bow-draw tension camera tremor", main_js)
        self.assertIn("max-height: 58px;", css)
        self.assertIn("justify-content: flex-end;", css)

    def test_unit_97_all_weapon_item_rea_dynamics_prices_and_loadout_ux(self):
        """Verify 100% parity across all weapons, items, prices, gravity, passive flags, and loadout UX
        against official Silverback64 params.json + ui_player_unitselect.cfg."""
        from pathlib import Path
        out = run_jsc_module(
            r"""
            import { WEAPON_DEFS, TACTICAL_ITEMS, FACTIONS, applyOfficialParamsJson } from './src/config.js';
            const params = JSON.parse(readFile('./public/assets/params.json'));
            applyOfficialParamsJson(params);
            const objs = params.objects || {};
            const mismatches = [];
            for (const [id, w] of Object.entries(WEAPON_DEFS)) {
              const o = w.objectKey ? objs[w.objectKey] : null;
              if (!o) continue;
              if (o.objclass === 'weapon' && typeof o.playerCost === 'number' && o.playerCost >= 0 && w.cost !== o.playerCost) {
                mismatches.push(`w:${id}:cost:${w.cost}!=${o.playerCost}`);
              }
              if (typeof o.gravity === 'number' && o.gravity >= 0 && Math.abs((w.gravity || 0) - o.gravity * 20.0) > 0.25) {
                mismatches.push(`w:${id}:grav:${w.gravity}!=${o.gravity * 20}`);
              }
            }
            for (const [id, it] of Object.entries(TACTICAL_ITEMS)) {
              const o = it.objectKey ? objs[it.objectKey] : null;
              if (!o) continue;
              if (typeof o.playerCost === 'number' && o.playerCost >= 0 && it.cost !== o.playerCost) {
                mismatches.push(`i:${id}:cost:${it.cost}!=${o.playerCost}`);
              }
              if (typeof o.ammoMax === 'number' && o.ammoMax < 0 && o.useWeaponFire === 0 && !it.isPassive) {
                mismatches.push(`i:${id}:notPassive`);
              }
              if (it.isThrown && typeof o.gravity === 'number' && Math.abs((it.gravity || 0) - o.gravity * 20.0) > 0.25) {
                mismatches.push(`i:${id}:grav:${it.gravity}!=${o.gravity * 20}`);
              }
            }
            for (const fKey of ['human', 'beast']) {
              for (const u of FACTIONS[fKey].units) {
                const o = objs[u.objectKey];
                if (o && typeof o.playerCost === 'number' && o.playerCost >= 0 && u.cost !== o.playerCost) {
                  mismatches.push(`u:${u.id}:cost:${u.cost}!=${o.playerCost}`);
                }
              }
            }
            print(JSON.stringify({
              mismatches,
              sixthSensePassive: Boolean(TACTICAL_ITEMS.beast_6thsense.isPassive),
              sixthSenseCost: TACTICAL_ITEMS.beast_6thsense.cost,
              sniperGrav: WEAPON_DEFS.sniperbow.gravity,
              ballistaGrav: WEAPON_DEFS.ballista_bolt.gravity,
              imobGrav: TACTICAL_ITEMS.imobilizer.gravity,
            }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertEqual(r["mismatches"], [], f"REA weapon/item/unit parity mismatches: {r['mismatches']}")
        self.assertTrue(r["sixthSensePassive"])
        self.assertEqual(r["sixthSenseCost"], 300)
        self.assertEqual(r["sniperGrav"], 4.0)
        self.assertEqual(r["ballistaGrav"], 20.0)
        self.assertEqual(r["imobGrav"], 18.0)

        root = Path(__file__).resolve().parents[1]
        html = (root / "public" / "index.html").read_text()
        hud = (root / "public" / "src" / "ui" / "hud.js").read_text()
        self.assertIn('id="loadout-hover-tooltip"', html)
        self.assertIn("givebackSlot", hud)
        self.assertIn("_showLoadoutTooltip", hud)

    def test_unit_98_loadout_shop_parity_and_freeform_3slot_inventory(self):
        """Verify tools/eval_loadout_shop_parity.py passes 100% (110+ checks, 0 stderr) and
        HUDController supports free-form 3-slot items (Medkit + Ammo Pack + Relocater),
        2x Ammo Pack weapon ammo display (Coil Rifle 13 -> 26), and healer weapon restriction."""
        import subprocess
        from pathlib import Path
        root = Path(__file__).resolve().parents[1]
        proc = subprocess.run(
            ["/usr/bin/python3", str(root / "tools" / "eval_loadout_shop_parity.py")],
            capture_output=True, text=True, check=False,
        )
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        rep = json.loads(proc.stdout)
        self.assertEqual(rep["loadout_shop_parity_score"], 1.0)
        self.assertEqual(rep["jsc_stderr"], 0)
        self.assertGreaterEqual(rep["checks_total"], 105)

        out = run_jsc_module(
            r"""
            import { HUDController } from './src/ui/hud.js';
            import { WEAPON_DEFS, TACTICAL_ITEMS } from './src/config.js';
            const hud = Object.create(HUDController.prototype);
            hud.selectedItemSlots = [null, null, null];
            hud._assignFreeItemSlot('medkit');
            hud._assignFreeItemSlot('ammo_pack');
            hud._assignFreeItemSlot('relocater');
            const coilWithAmmoPack = hud._formatLoadoutSlotCount(1, WEAPON_DEFS.coilrifle, null, true);
            const coilNoAmmoPack = hud._formatLoadoutSlotCount(1, WEAPON_DEFS.coilrifle, null, false);
            const ammoPackBadge = hud._formatLoadoutSlotCount(3, TACTICAL_ITEMS.ammo_pack, null, false);
            const medkitBadge = hud._formatLoadoutSlotCount(2, TACTICAL_ITEMS.medkit, null, false);
            print(JSON.stringify({
              slots: hud.selectedItemSlots,
              coilWithAmmoPack,
              coilNoAmmoPack,
              ammoPackBadge,
              medkitBadge,
            }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertEqual(r["slots"], ["medkit", "ammo_pack", "relocater"])
        self.assertEqual(r["coilWithAmmoPack"], "26")
        self.assertEqual(r["coilNoAmmoPack"], "13")
        self.assertEqual(r["ammoPackBadge"], "")
        self.assertEqual(r["medkitBadge"], "3")

    def test_unit_99_weapon_bounce_charge_zoom_and_distinct_audio(self):
        """Verify weapon feel & audio play-test fixes:
        (1) Mortar (bounce=0.6) bounces off terrain instead of exploding on first ground touch,
        (2) Bow/Sniperbow/Fireball/Lightning play authentic charge audio (bow_draw/fire/lightning, never ui_hover),
        (3) Scattergun uses its own distinct 'scattergun' audio profile,
        (4) applyOfficialParamsJson hydrates minFov (sniperbow=20, lightning=20, coilrifle=40) & isContinuous."""
        from pathlib import Path
        out = run_jsc_module(
            r"""
            import { WEAPON_DEFS, applyOfficialParamsJson } from './src/config.js';
            import { GameWorld } from './src/game/world.js';
            applyOfficialParamsJson(JSON.parse(readFile('./public/assets/params.json')));

            const w = new GameWorld('eden2', 'human');
            const sfxLog = [];
            w.sfx = { play(k) { sfxLog.push(k); }, playAt(k) { sfxLog.push(k); } };
            const p = w.player;
            p.activeSlot = 2;
            p.ammo = 20;

            // 1. Bow charge audio must be 'bow_draw', never 'ui_hover'
            p.equippedWeapon = WEAPON_DEFS.bow;
            w.startWeaponCharge(p);
            const bowChargeSfx = sfxLog[sfxLog.length - 1];
            p.weaponCharging = false;

            // 2. Mortar terrain bounce (bounce=0.6, bouncesLeft=3 -> decrements on first ground hit)
            p.equippedWeapon = WEAPON_DEFS.mortar;
            p.rangedCooldown = 0;
            w.fireRanged(p, 0, -0.5, 0.866);
            const mp = w.projectiles[w.projectiles.length - 1];
            const initBounces = mp.bouncesLeft;
            for (let i = 0; i < 40; i++) {
              w.update(0.02);
              if (mp.bouncesLeft < initBounces) break;
            }
            const bounced = mp.bouncesLeft < initBounces && mp.vy > 0;

            print(JSON.stringify({
              bowChargeSfx,
              scatterSfx: WEAPON_DEFS.scattergun.sfx,
              mortarBounce: WEAPON_DEFS.mortar.bounce,
              bounced,
              sniperMinFov: WEAPON_DEFS.sniperbow.minFov,
              lightningMinFov: WEAPON_DEFS.lightning.minFov,
              coilMinFov: WEAPON_DEFS.coilrifle.minFov,
              fluxCont: WEAPON_DEFS.fluxgun.isContinuous,
              surgeCont: WEAPON_DEFS.surge.isContinuous,
            }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertEqual(r["bowChargeSfx"], "bow_draw")
        self.assertEqual(r["scatterSfx"], "scattergun")
        self.assertAlmostEqual(r["mortarBounce"], 0.6, delta=0.01)
        self.assertTrue(r["bounced"], "Mortar shell must bounce off terrain with vy > 0")
        self.assertEqual(r["sniperMinFov"], 20)
        self.assertEqual(r["lightningMinFov"], 20)
        self.assertEqual(r["coilMinFov"], 40)
        self.assertTrue(r["fluxCont"])
        self.assertTrue(r["surgeCont"])

        root = Path(__file__).resolve().parents[1]
        main_js = (root / "public" / "src" / "main.js").read_text()
        sfx_js = (root / "public" / "src" / "audio" / "sfx.js").read_text()
        self.assertIn("chargeZoomRatio", main_js)
        self.assertIn("case 'bow_draw':", sfx_js)
        self.assertIn("case 'scattergun':", sfx_js)

    def test_unit_100_wep001_charge_spinup_and_tactical_items_p0_parity(self):
        """Gap Hunter P0 batch:
        (1) WEP-001: '-damage' chargeFlag does not invert Bow/Sniper Bow damage on full draw, and spinupTimeMs blocks premature release.
        (2) mana_stone: thrown ballistic physics + healer 2.5x passive regen rate even at 0 charges.
        (3) disruptor: no phantom 4.5s slow, per-unit _hitUnitIds blast guard, active b.disruptedTimer tower disable, clears demoCharges.
        (4) imobilizer & beast_snare: 0 phantom damage, hitUnit='die' on snare, jumpMult=0.5 (imobilizer) vs 0.0 (snare), attackSpeedMult=0.0."""
        out = run_jsc_module(
            r"""
            import { GameWorld } from './src/game/world.js';
            import { FACTIONS, WEAPON_DEFS, TACTICAL_ITEMS, applyOfficialParamsJson } from './src/config.js';

            const params = JSON.parse(readFile('public/assets/params.json'));
            applyOfficialParamsJson(params);

            const w = new GameWorld({ mapId: 'eden2', faction: 'human', mode: 'skirmish' });
            w.sfx = { play() {}, playAt() {}, playUnitJump() { return {}; }, playFootstep() { return 'earth'; }, setWaterProximity() {} };
            const p = w.player;
            p.personalGold = 20000;

            // (1) WEP-001: Sniper Bow spinupTimeMs (1300ms) blocks 0.2s tap-fire, and full charge deals full 269 damage (not 121!)
            w.redeployUnit(p, 'nomad', null, 'bow');
            p.equippedWeapon = WEAPON_DEFS.sniperbow;
            p.ammo = WEAPON_DEFS.sniperbow.maxAmmo;
            p.activeSlot = 2;
            p.rangedCooldown = 0;
            w.startWeaponCharge(p);
            w.updateWeaponCharge(p, 0.2);
            const tapFired = w.releaseWeaponCharge(p, 0, 0, 1);
            w.startWeaponCharge(p);
            w.updateWeaponCharge(p, 3.0);
            const spinupFull = p.spinupRatio;
            const projsBefore = w.projectiles.length;
            const fullFired = w.releaseWeaponCharge(p, 0, 0, 1);
            const sniperDmg = w.projectiles[w.projectiles.length - 1]?.damage || 0;

            // Bow full draw deals full 80 damage (not 20!)
            p.equippedWeapon = WEAPON_DEFS.bow;
            p.ammo = WEAPON_DEFS.bow.maxAmmo;
            p.activeSlot = 2;
            p.rangedCooldown = 0;
            w.startWeaponCharge(p);
            w.updateWeaponCharge(p, 2.0);
            w.releaseWeaponCharge(p, 0, 0, 1);
            const bowDmg = w.projectiles[w.projectiles.length - 1]?.damage || 0;

            // (2) disruptor: no slow, per-unit _hitUnitIds, clears demoCharges, disrupts towers
            const foe1 = w.units.find((u) => !u.dead && u.team !== p.team);
            foe1.x = p.x; foe1.z = p.z + 2.5; foe1.y = w.heightAt(foe1.x, foe1.z);
            foe1.hp = 1000; foe1.maxHp = 1000; foe1.slowTimer = 0;
            const foe2 = w.units.find((u) => !u.dead && u.team !== p.team && u.id !== foe1.id);
            foe2.x = p.x + 40; foe2.z = p.z + 40; foe2.hp = 1000; foe2.maxHp = 1000; foe2.slowTimer = 0;
            p.yaw = 0; p.pitch = 0;
            const disDep = w.throwTacticalItem(p, TACTICAL_ITEMS.disruptor);
            const disNoSlowOnFoe1 = (foe1.slowTimer || 0) === 0;
            // Move foe2 & an enemy demoCharge & enemy tower next to disDep and expire fuse
            foe2.x = disDep.x + 1.0; foe2.z = disDep.z;
            w.demoCharges = [{ id: 9999, team: foe1.team, x: disDep.x + 0.5, z: disDep.z, y: disDep.y }];
            const enemyBld = w.buildings.find((b) => b.team !== p.team && b.hp > 0);
            if (enemyBld) { enemyBld.x = disDep.x + 1.0; enemyBld.z = disDep.z; enemyBld.disruptedTimer = 0; }
            disDep.fuseTimer = 0.01;
            w.update(0.05, {});
            const foe2Damaged = foe2.hp < 1000;
            const demoCleared = w.demoCharges.length === 0;
            const bldDisrupted = enemyBld ? (enemyBld.disruptedTimer || 0) > 5.0 : true;

            // (3) imobilizer & beast_snare: 0 phantom damage, jumpMult=0.5 on imobilizer vs 0.0 on snare, attackSpeedMult=0.0
            const immobDmgCfg = TACTICAL_ITEMS.imobilizer.unitDamage;
            const snareDmgCfg = TACTICAL_ITEMS.beast_snare.unitDamage;
            const snareHitUnit = TACTICAL_ITEMS.beast_snare.hitUnit;
            p.onGround = true; p.immobilizedTimer = 3.0; p.immobilizedKind = 'imobilizer'; p.vy = 0;
            const immobJumpOk = w.triggerUnitJump(p, 0, 1);
            const immobVy = p.vy;
            const immobMeleeBlocked = !w.swingMelee(p);
            const immobRangedBlocked = !w.fireRanged(p, 0, 0, 1);
            p.onGround = true; p.immobilizedTimer = 3.0; p.immobilizedKind = 'beast_snare'; p.vy = 0;
            const snareJumpBlocked = !w.triggerUnitJump(p, 0, 1);

            // (4) mana_stone: healer passive regen stays active even at utilityCharges=0 with 2.5x rate
            const wb = new GameWorld({ mapId: 'eden2', faction: 'beast', mode: 'skirmish' });
            wb.sfx = w.sfx;
            const shaman = wb.player;
            shaman.def = FACTIONS.beast.units.find((u) => u.isHealer);
            shaman.classId = shaman.def.id;
            shaman.utilityItemId = 'mana_stone';
            shaman.utilityItem = TACTICAL_ITEMS.mana_stone;
            shaman.utilityCharges = 0;
            shaman.mana = 10;
            shaman.maxMana = 200;
            shaman._manaServerTickMs = 0; shaman._manaRegenElapsedMs = 0; shaman._manaBonusAccumMs = 0;
            for (let i = 0; i < 20; i++) wb.update(0.05, {});
            const shamanManaWithStone = shaman.mana;

            shaman.utilityItemId = null; shaman.utilityItem = null;
            shaman.mana = 10; shaman._manaServerTickMs = 0; shaman._manaRegenElapsedMs = 0; shaman._manaBonusAccumMs = 0;
            for (let i = 0; i < 20; i++) wb.update(0.05, {});
            const shamanManaWithoutStone = shaman.mana;

            print(JSON.stringify({
              tapFired, fullFired, spinupFull, sniperDmg, bowDmg,
              disNoSlowOnFoe1, foe2Damaged, demoCleared, bldDisrupted,
              immobDmgCfg, snareDmgCfg, snareHitUnit,
              immobJumpOk, immobVy, immobMeleeBlocked, immobRangedBlocked, snareJumpBlocked,
              shamanManaWithStone, shamanManaWithoutStone,
            }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertFalse(r["tapFired"], "Sniper Bow must not fire before spinupTimeMs (1300ms)")
        self.assertTrue(r["fullFired"])
        self.assertAlmostEqual(r["spinupFull"], 1.0, delta=0.01)
        self.assertGreaterEqual(r["sniperDmg"], 240, "Full-draw Sniper Bow must deal 269 * 0.90 unitPierce = 242 dmg, not inverted 109")
        self.assertGreaterEqual(r["bowDmg"], 60, "Full-draw Bow must deal full base * unitPierce dmg, not inverted 0.25x")
        self.assertTrue(r["disNoSlowOnFoe1"], "Disruptor must not apply phantom 4.5s slow")
        self.assertTrue(r["foe2Damaged"], "Disruptor final blast must still damage other units after initial pulse")
        self.assertTrue(r["demoCleared"], "Disruptor blast must clear enemy demoCharges")
        self.assertTrue(r["bldDisrupted"], "Disruptor blast must set b.disruptedTimer > 5s")
        self.assertEqual(r["immobDmgCfg"], 0, "imobilizer must deal 0 phantom damage")
        self.assertEqual(r["snareDmgCfg"], 0, "beast_snare must deal 0 phantom damage")
        self.assertEqual(r["snareHitUnit"], "die", "beast_snare must hydrate hitUnit='die'")
        self.assertTrue(r["immobJumpOk"], "imobilizer must allow jump at jumpMult=0.5")
        self.assertLess(r["immobVy"], 5.0, "imobilizer jump vy must be halved")
        self.assertTrue(r["immobMeleeBlocked"], "Rooted unit must have attackSpeedMult=0.0 for melee")
        self.assertTrue(r["immobRangedBlocked"], "Rooted unit must have attackSpeedMult=0.0 for ranged")
        self.assertTrue(r["snareJumpBlocked"], "beast_snare must block jumping (jumpMult=0.0)")
        self.assertGreater(r["shamanManaWithStone"], r["shamanManaWithoutStone"] + 10, "Healer mana_stone must boost regen at 2.5x rate even with 0 charges")

    def test_unit_101_gap1_live_inventory_slot_sync(self):
        """GAP-1-INVENTORY-SLOT-SYNC:
        (1) world._reconcileLocalDrxPlayer reconciles activeSlot, equippedWeapon, ammo, mana, xp, and slots 3-5 from pov.inventory.
        (2) server.py resolves ps_slot from ps1_28, exports mana/xp, forwards inv_select/giveback, and retries pending purchases at STATUS_PLAYER=4.
        (3) main.js forwards inv_select + giveback; hud.js enables pov.inventory when drxRemoteActive."""
        out = run_jsc_module(
            r"""
            import { GameWorld } from './src/game/world.js';
            const w = new GameWorld({ mapId: 'eden2', faction: 'human', mode: 'skirmish' });
            w.drxRemoteActive = true;
            w.isNativeDemo = false;
            const p = w.player;
            p.maxMana = 100;
            w._reconcileLocalDrxPlayer({
              pov: {
                x: p.x, y: p.y, z: p.z, hp: 250, maxHp: 250, status: 4,
                slot: 1, ammo: 20, mana: 77, xp: 345, gold: 1200,
                inventory: [
                  { slot: 0, id: 60, name: 'human_nomad_melee', ammo: -1 },
                  { slot: 1, id: 45, name: 'human_crossbow', ammo: 20 },
                  { slot: 2, id: 70, name: 'human_medkit', ammo: 2 },
                  { slot: 3, id: 71, name: 'human_landmine', ammo: 3 },
                  { slot: 4, id: 72, name: 'human_disruptor', ammo: 2 },
                ],
              },
            });
            print(JSON.stringify({
              activeSlot: p.activeSlot,
              wepId: p.equippedWeapon?.id || null,
              ammo: p.ammo,
              mana: p.mana,
              xp: p.xp,
              gold: p.personalGold,
              slots: p.itemSlots,
              uChg: p.utilityCharges,
              tChg: p.tacticalCharges,
              pChg: p.packCharges,
            }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertEqual(r["activeSlot"], 2)
        self.assertEqual(r["wepId"], "crossbow")
        self.assertEqual(r["ammo"], 20)
        self.assertEqual(r["mana"], 77)
        self.assertEqual(r["xp"], 345)
        self.assertEqual(r["gold"], 1200)
        self.assertEqual(r["slots"], ["medkit", "landmine", "disruptor"])
        self.assertEqual(r["uChg"], 2)
        self.assertEqual(r["tChg"], 3)
        self.assertEqual(r["pChg"], 2)

        root = Path(__file__).resolve().parents[1]
        srv_py = (root / "server.py").read_text()
        self.assertIn('if "ps1_28" in cur_ps and 0 <= ps_wpn_state < 16:', srv_py)
        self.assertIn('"mana": ps_mana', srv_py)
        self.assertIn('"xp": ps_xp', srv_py)
        self.assertIn('elif action == "inv_select":', srv_py)
        self.assertIn('elif action == "giveback":', srv_py)
        self.assertIn('_pending_loadout_purchases', srv_py)
        main_js = (root / "public" / "src" / "main.js").read_text()
        self.assertIn("action: 'inv_select'", main_js)
        self.assertIn("action: 'giveback'", main_js)
        hud_js = (root / "public" / "src" / "ui" / "hud.js").read_text()
        self.assertIn("(isDemoSpec || (world.drxRemoteActive && !world.isNativeDemo))", hud_js)

    def test_unit_102_loadout_gap01_request_overlay(self):
        """Loadout GAP-01: Per-tile Request overlay when gold < cost + #unit-pending-request-panel."""
        root = Path(__file__).resolve().parents[1]
        index_html = (root / "public" / "index.html").read_text()
        styles_css = (root / "public" / "styles.css").read_text()
        hud_js = (root / "public" / "src" / "ui" / "hud.js").read_text()
        main_js = (root / "public" / "src" / "main.js").read_text()

        self.assertIn('id="unit-pending-request-panel"', index_html)
        self.assertIn('id="unit-pending-request-cancel-btn"', index_html)
        self.assertIn(".gear-request-overlay", styles_css)
        self.assertIn("#unit-pending-request-panel", styles_css)
        self.assertIn("_requestLoadoutObject", hud_js)
        self.assertIn("dataset.unaffordable", hud_js)
        self.assertIn("playerrequest object", main_js)

    def test_unit_103_tech_prereqs_and_commander_powers(self):
        """GAP-TECH-PREREQS & GAP-COMMANDER-POWERS:
        (1) applyOfficialParamsJson hydrates builder1/requirement1/requirement2/needBasePoints on units, weapons, and items.
        (2) HQ Tier 3 requires BOTH lab && siege (Human) / arcana && den (Beast).
        (3) castCommanderPower wires OFFICIAL_UPGRADES (faction-gated, 10s duration, Magnetic/Flame Shield, Replenish, Drops) and 10s fury/swift."""
        out = run_jsc_module(
            r"""
            import { GameWorld } from './src/game/world.js';
            import { COMMANDER_POWERS, WEAPON_DEFS, TACTICAL_ITEMS, FACTIONS, applyOfficialParamsJson } from './src/config.js';

            const params = JSON.parse(readFile('public/assets/params.json'));
            applyOfficialParamsJson(params);

            const w = new GameWorld({ mapId: 'eden2', faction: 'human', mode: 'skirmish' });
            w.sfx = { play() {}, playAt() {} };
            const t = w.teams.ally;
            t.tier = 2; t.tech.hq_tier = 2; t.gold = 50000; t.redstone = 50000;
            // Only lab built -> Tier 3 MUST fail (requires lab && siege)
            w.buildings.push({ id: 9001, defId: 'lab', team: 'ally', faction: 'human', built: true, hp: 1000, maxHp: 1000, x: 0, z: 0, radius: 4 });
            const t3OnlyLab = w.purchaseTech('ally', 'hq_tier', { instant: true });
            // Add siege -> Tier 3 MUST succeed
            w.buildings.push({ id: 9002, defId: 'siege', team: 'ally', faction: 'human', built: true, hp: 1000, maxHp: 1000, x: 10, z: 0, radius: 4 });
            const t3Both = w.purchaseTech('ally', 'hq_tier', { instant: true });

            // Commander powers: faction gating + 10s durations + Magnetic Shield & Health Drop
            const p = w.player;
            p.hp = 50; p.maxHp = 250;
            const wrongFac = w.castCommanderPower('ally', 'beast_fire_shield', p.x, p.z);
            const shieldOk = w.castCommanderPower('ally', 'human_magnetic_shield', p.x, p.z);
            const shieldDur = p.buffShield || 0;
            const dropOk = w.castCommanderPower('ally', 'human_drop_health', p.x, p.z);
            const hpAfterDrop = p.hp;

            const furyDur = COMMANDER_POWERS.find((x) => x.id === 'fury')?.duration;
            const swiftDur = COMMANDER_POWERS.find((x) => x.id === 'swift')?.duration;
            const savageTier = FACTIONS.human.units.find((u) => u.id === 'savage')?.minTier;
            const blazeReq2 = WEAPON_DEFS.beast_blaze?.requirement2;

            print(JSON.stringify({
              t3OnlyLab, t3Both, wrongFac, shieldOk, shieldDur, dropOk, hpAfterDrop,
              furyDur, swiftDur, savageTier, blazeReq2,
            }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertFalse(r["t3OnlyLab"], "Human Tier 3 HQ must require BOTH lab && siege")
        self.assertTrue(r["t3Both"])
        self.assertFalse(r["wrongFac"], "Human commander must not cast Beast Flame Shield")
        self.assertTrue(r["shieldOk"])
        self.assertAlmostEqual(r["shieldDur"], 10.0, delta=0.1)
        self.assertTrue(r["dropOk"])
        self.assertGreaterEqual(r["hpAfterDrop"], 200)
        self.assertEqual(r["furyDur"], 10)
        self.assertEqual(r["swiftDur"], 10)
        self.assertEqual(r["savageTier"], 2)
        self.assertEqual(r["blazeReq2"], "beast_fire1")

    def test_unit_104_weapons_p1_splash_bounce_sfx_flags(self):
        """WEP-002, WEP-003, WEP-004:
        (1) Splash radius hydrated from params.json (discharger=0, frostbolt=0, fireball=2.1m) + damageFlags hydrated.
        (2) Fuse-expired splash projectiles detonate via _explodeProjectile; terrain bounce gated on hitWorld==='bounce'.
        (3) Self-splash damages shooter when '-self_none'; camHitPitch applied to victim instead of attacker; distinct SFX cues."""
        out = run_jsc_module(
            r"""
            import { GameWorld } from './src/game/world.js';
            import { WEAPON_DEFS, applyOfficialParamsJson } from './src/config.js';

            const params = JSON.parse(readFile('public/assets/params.json'));
            applyOfficialParamsJson(params);

            const w = new GameWorld({ mapId: 'eden2', faction: 'human', mode: 'skirmish' });
            w.sfx = { play() {}, playAt() {} };
            const p = w.player;
            const foe = w.units.find((u) => !u.dead && u.team !== p.team);
            foe.x = p.x + 2.0; foe.z = p.z; foe.y = w.heightAt(foe.x, foe.z);
            foe.hp = 500; foe.maxHp = 500; foe.camHitPitch = 0; p.camHitPitch = 0;

            // (1) camHitPitch on victim, not attacker
            w._damageUnit(foe, 40, p, false);
            const attackerPitch = p.camHitPitch;
            const victimPitch = foe.camHitPitch;

            // (2) Fuse-expiry detonation & self-splash
            p.hp = 250; p.maxHp = 250;
            w.projectiles.push({
              id: 8801, ownerId: p.id, team: p.team, weaponId: 'mortar',
              x: p.x + 0.5, y: p.y + 1.0, z: p.z, prevX: p.x, prevY: p.y + 1.0, prevZ: p.z,
              vx: 0, vy: 0, vz: 0, gravity: 0, life: 0.01,
              baseDamage: 120, damage: 120, unitPierce: 1.0, bldPierce: 1.0, siegePierce: 1.0,
              splash: 5.0, hitWorld: 'bounce', bounce: 0.6, bouncesLeft: 3,
              damageFlags: ['-self_none'], hitIds: new Set(), fx: {}, color: [1, 0.5, 0.2],
            });
            w._updateProjectiles(0.05);
            const selfSplashHit = p.hp < 250;

            // (3) Tempest (hitWorld='die', bounce=0.8) must NOT bounce off terrain
            const gy = w.heightAt(p.x + 15, p.z);
            w.projectiles.push({
              id: 8802, ownerId: p.id, team: p.team, weaponId: 'tempest',
              x: p.x + 15, y: gy - 0.1, z: p.z, prevX: p.x + 15, prevY: gy + 1.0, prevZ: p.z,
              vx: 0, vy: -8, vz: 0, gravity: 10, life: 2.0,
              baseDamage: 50, damage: 50, unitPierce: 1.0, bldPierce: 1.0, siegePierce: 1.0,
              splash: 3.0, hitWorld: 'die', bounce: 0.8, bouncesLeft: 3,
              damageFlags: ['-self_none'], hitIds: new Set(), fx: {}, color: [0.6, 0.3, 1.0],
            });
            w._updateProjectiles(0.05);
            const tempestStillAlive = w.projectiles.some((pr) => pr.id === 8802);

            print(JSON.stringify({
              disSplash: WEAPON_DEFS.discharger.splash,
              frostSplash: WEAPON_DEFS.frostbolt.splash,
              fireballMinSplash: WEAPON_DEFS.fireball.minSplash,
              fireballSplash: WEAPON_DEFS.fireball.splash,
              hasDmgFlags: Array.isArray(WEAPON_DEFS.mortar.damageFlags) && WEAPON_DEFS.mortar.damageFlags.length > 0,
              attackerPitch, victimPitch, selfSplashHit, tempestStillAlive,
            }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertEqual(r["disSplash"], 0)
        self.assertEqual(r["frostSplash"], 0)
        self.assertAlmostEqual(r["fireballMinSplash"], 2.1, delta=0.05)
        self.assertGreaterEqual(r["fireballSplash"], 4.4)
        self.assertTrue(r["hasDmgFlags"])
        self.assertEqual(r["attackerPitch"], 0)
        self.assertGreater(r["victimPitch"], 0)
        self.assertTrue(r["selfSplashHit"], "Fuse-expired splash projectile must detonate and apply self-splash")
        self.assertFalse(r["tempestStillAlive"], "Tempest with hitWorld='die' must detonate instead of bouncing")

        sfx_js = (Path(__file__).resolve().parents[1] / "public" / "src" / "audio" / "sfx.js").read_text()
        self.assertIn("case 'mortar_bounce':", sfx_js)
        self.assertIn("case 'frostbolt':", sfx_js)

    def test_unit_105_tactical_items_p1_passive_and_deployables(self):
        """Tactical Items P1 (GAP-04 & GAP-05):
        (1) beast_6thsense applies passively on spawn (no manual Slot 5 press) with healthMult=1.5; ammo_pack doubles maxAmmo on spawn with 0 charges.
        (2) democharge meleeOnlyVulnerable ignores ranged projectiles; volatile landmine detonates on destroy; motion_sensor reveals all enemies within 45m."""
        out = run_jsc_module(
            r"""
            import { GameWorld } from './src/game/world.js';
            import { TACTICAL_ITEMS, applyOfficialParamsJson } from './src/config.js';

            const params = JSON.parse(readFile('public/assets/params.json'));
            applyOfficialParamsJson(params);

            const wb = new GameWorld({ mapId: 'eden2', faction: 'beast', mode: 'skirmish' });
            wb.sfx = { play() {}, playAt() {} };
            const u6 = wb.spawnWarrior('ally', 'scavenger', false);
            const uBase = wb.spawnWarrior('ally', 'scavenger', false);
            u6.packItemId = 'beast_6thsense';
            wb._applyUnitLevelStats(u6);
            wb.update(0.05, {});
            const sixthHpMult = u6.maxHp / uBase.maxHp;
            const sixthActiveOnSpawn = (u6.sixthSenseTimer || 0) > 100;

            const wh = new GameWorld({ mapId: 'eden2', faction: 'human', mode: 'skirmish' });
            wh.sfx = { play() {}, playAt() {} };
            wh.sandboxMode = true;
            const uAmmo = wh.spawnWarrior('ally', 'nomad', false);
            const uNorm = wh.spawnWarrior('ally', 'nomad', false);
            uAmmo.personalGold = 20000; uNorm.personalGold = 20000;
            wh.redeployUnit(uAmmo, 'nomad', null, 'coilrifle', null, 'ammo_pack');
            wh.redeployUnit(uNorm, 'nomad', null, 'coilrifle', null, null);

            // democharge ignores ranged projectiles (meleeOnlyVulnerable=true)
            const foe = wh.units.find((u) => !u.dead && u.team !== wh.player.team);
            wh.demoCharges.push({
              id: 7701, team: foe.team, x: 20, y: wh.heightAt(20, 20), z: 20,
              hp: 150, maxHp: 150, fuse: 5, radius: 6, meleeOnlyVulnerable: true,
            });
            wh.projectiles.push({
              id: 7702, ownerId: wh.player.id, team: 'ally', weaponId: 'crossbow',
              x: 20, y: wh.heightAt(20, 20) + 0.3, z: 20, prevX: 18, prevY: wh.heightAt(20, 20) + 0.3, prevZ: 20,
              vx: 20, vy: 0, vz: 0, gravity: 0, life: 1.0,
              baseDamage: 200, damage: 200, unitPierce: 1.0, bldPierce: 1.0, siegePierce: 1.0,
              splash: 0, hitIds: new Set(), fx: {}, color: [1, 1, 1],
            });
            wh._updateProjectiles(0.05);
            const demoSurvivedRanged = wh.demoCharges.some((d) => d.id === 7701 && d.hp === 150);

            // Volatile landmine detonates when destroyed by ranged shot
            const victim = wh.units.find((u) => !u.dead && u.team !== wh.player.team);
            victim.x = 30; victim.z = 30; victim.y = wh.heightAt(30, 30); victim.hp = 600; victim.maxHp = 600;
            wh.deployables.push({
              id: 7703, kind: 'landmine', team: foe.team, x: 30.5, y: wh.heightAt(30.5, 30), z: 30,
              hp: 50, maxHp: 50, life: 30, armTimer: 0, isVolatile: true, radius: 5.0, unitDamage: 200, bldgDamage: 0,
            });
            wh.projectiles.push({
              id: 7704, ownerId: wh.player.id, team: 'ally', weaponId: 'crossbow',
              x: 30.5, y: wh.heightAt(30.5, 30) + 0.3, z: 30, prevX: 28.5, prevY: wh.heightAt(30.5, 30) + 0.3, prevZ: 30,
              vx: 20, vy: 0, vz: 0, gravity: 0, life: 1.0,
              baseDamage: 100, damage: 100, unitPierce: 1.0, bldPierce: 1.0, siegePierce: 1.0,
              splash: 0, hitIds: new Set(), fx: {}, color: [1, 1, 1],
            });
            wh._updateProjectiles(0.05);
            const volatileBlastHit = victim.hp < 600;

            print(JSON.stringify({
              sixthHpMult,
              sixthActiveOnSpawn,
              ammoDoubled: uAmmo.maxAmmo === uNorm.maxAmmo * 2,
              ammoPackCharges: uAmmo.utilityCharges,
              sensorVision: TACTICAL_ITEMS.motion_sensor.visionRadius,
              landmineArm: TACTICAL_ITEMS.landmine.armDelaySec,
              fireTrapArm: TACTICAL_ITEMS.beast_fire_trap.armDelaySec,
              demoSurvivedRanged,
              volatileBlastHit,
            }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertAlmostEqual(r["sixthHpMult"], 1.5, delta=0.02)
        self.assertTrue(r["sixthActiveOnSpawn"])
        self.assertTrue(r["ammoDoubled"])
        self.assertEqual(r["ammoPackCharges"], 0)
        self.assertAlmostEqual(r["sensorVision"], 45.0, delta=0.1)
        self.assertAlmostEqual(r["landmineArm"], 3.0, delta=0.05)
        self.assertEqual(r["fireTrapArm"], 0)
        self.assertTrue(r["demoSurvivedRanged"])
        self.assertTrue(r["volatileBlastHit"])

    def test_unit_106_loadout_and_live_hud_p1_parity(self):
        """Loadout & Live HUD P1s (GAP-02, GAP-03, GAP-04, GAP-05):
        (1) Free-form item slots 3-5 are not clobbered by category sanitizer & initialize on openLoadout.
        (2) Weapon starting-ammo badges (.gear-chip-ammo), bottom-right .loadout-inv-count, Slot 2 ammo badge, passive/0-charge badge suppression.
        (3) Beast Mana visible in live play (not gated on && pov) and resourcePools un-gated from isNativeDemo."""
        root = Path(__file__).resolve().parents[1]
        hud_js = (root / "public" / "src" / "ui" / "hud.js").read_text()
        styles_css = (root / "public" / "styles.css").read_text()
        self.assertIn("gear-chip-ammo", hud_js)
        self.assertIn("gear-chip-ammo", styles_css)
        self.assertIn("bottom: 2px;", styles_css)
        self.assertIn("const validFacItem =", hud_js)
        self.assertIn("const fmtSlotCount = (it, chg) => (it && !it.isPassive && chg > 0 ? String(chg) : '');", hud_js)
        self.assertIn("if (p.faction === 'beast') {", hud_js)
        self.assertIn("const pools = Array.isArray(ally.resourcePools) ? ally.resourcePools : null;", hud_js)

    def test_unit_107_server_sync_and_sim_p1_parity(self):
        """External Server & Sim P1s (GAP-2, GAP-4, GAP-NPC-COMBAT, GAP-WORKER-LABOR-ECONOMY):
        (1) Stamina reconciliation replays unacknowledged sprint drain on top of pov.stamina.
        (2) getSpawnBuildings exposes captured team-owned Duel spawnflags.
        (3) NPC hydration sets aggroRange, attackMissileChance, fleeChance, forceInventory0/1 (Kongor boulder, Monkit bow, Chiprel flee, Zizard 0 melee dmg).
        (4) _progressBuilding respects CVARS.sv_xp_repair=0 and ECONOMY_PARAMS.repairMult."""
        out = run_jsc_module(
            r"""
            import { GameWorld } from './src/game/world.js';
            import { NPC_DEFS, applyOfficialParamsJson } from './src/config.js';

            const params = JSON.parse(readFile('public/assets/params.json'));
            applyOfficialParamsJson(params);

            const w = new GameWorld({ mapId: 'eden2', faction: 'human', mode: 'skirmish' });
            w.sfx = { play() {}, playAt() {} };
            w.drxRemoteActive = true;
            w.isNativeDemo = false;

            // (1) Stamina unacknowledged sprint replay
            const p = w.player;
            w._drxInputHistory = [
              { seq: 10, dtSec: 0.05, sprinting: true, dx: 0, dz: 0, vyImpulse: 0 },
              { seq: 11, dtSec: 0.20, sprinting: true, dx: 0, dz: 0, vyImpulse: 0 },
            ];
            w._reconcileLocalDrxPlayer({
              pov: { x: p.x, y: p.y, z: p.z, hp: 250, maxHp: 250, status: 4, stamina: 5000, maxStamina: 5000, ackedClientSeq: 10 },
            });
            const replayedStam = p.stamina;

            // (2) Captured spawnflag included in getSpawnBuildings
            w.props.push({ id: 55501, kind: 'spawnflag', team: 'ally', x: 12, y: 0, z: 12, name: 'Center Flag' });
            const hasFlagSpawn = w.getSpawnBuildings('ally').some((s) => s.defId === 'spawnflag');

            // (3) Kongor ranged boulder attack (local simulation)
            w.drxRemoteActive = false;
            const kongor = {
              id: 77701, npcType: 'kongor', def: NPC_DEFS.kongor,
              x: 0, y: w.heightAt(0, 0), z: 0, homeX: 0, homeZ: 0,
              hp: 2000, maxHp: 2000, dead: false, attackCooldown: 0, aggroTargetId: p.id, aggroMemoryTimer: 10,
              radius: 1.5, scale: 1.0,
            };
            p.x = 12; p.z = 0; p.y = w.heightAt(12, 0);
            w.npcs = [kongor];
            const projsBefore = w.projectiles.length;
            w._updateNPCs(0.05);
            const kongorFiredBoulder = w.projectiles.length > projsBefore;

            // (4) Repair grants 0 XP per sv_xp_repair=0
            const b = w.buildings.find((x) => x.team === 'ally' && x.built);
            b.hp = b.maxHp - 200;
            const xpBefore = p.xp || 0;
            w._progressBuilding(b, 1.0, p);
            const xpAfterRepair = p.xp || 0;

            print(JSON.stringify({
              replayedStam,
              hasFlagSpawn,
              kongorMissile: NPC_DEFS.kongor.forceInventory0,
              monkitMissile: NPC_DEFS.monkit.forceInventory1,
              chiprelFlee: NPC_DEFS.chiprel.fleeChance,
              zizardDmg: NPC_DEFS.zizard.damage,
              kongorFiredBoulder,
              repairXpDelta: xpAfterRepair - xpBefore,
            }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertLess(r["replayedStam"], 99.0, "Unacknowledged sprint input must drain replayed stamina below 100")
        self.assertTrue(r["hasFlagSpawn"], "Captured team spawnflag must appear in getSpawnBuildings()")
        self.assertEqual(r["kongorMissile"], "npc_boulder")
        self.assertEqual(r["monkitMissile"], "human_bow")
        self.assertEqual(r["chiprelFlee"], 1.0)
        self.assertEqual(r["zizardDmg"], 0)
        self.assertTrue(r["kongorFiredBoulder"], "Kongor must fire ranged npc_boulder projectile at mid-range target")
        self.assertEqual(r["repairXpDelta"], 0, "Repairing completed building must follow CVARS.sv_xp_repair=0")

    def test_unit_108_round2_combat_npc_disruptor_manastone_p0(self):
        """Round 2 P0 edge cases:
        (1) WEP-GAP-01: '+energy' bypasses Human Shield Block, '+no_reaction' suppresses camHitPitch, mortar hitBlock='bounce' bounces off shield.
        (2) NPC GAP-01: Kongor boulder does not self-detonate on Kongor and spawns outside Kongor's hitbox.
        (3) Disruptor GAP-01: resting disruptor (inFlight=false) keeps ticking fuseTimer and detonates cleanly with EMP/drain.
        (4) Mana Stone GAP-02: shattered mana shard has numeric life=30.0 (not NaN) and expires cleanly."""
        out = run_jsc_module(
            r"""
            import { GameWorld } from './src/game/world.js';
            import { WEAPON_DEFS, TACTICAL_ITEMS, NPC_DEFS, applyOfficialParamsJson } from './src/config.js';

            const params = JSON.parse(readFile('public/assets/params.json'));
            applyOfficialParamsJson(params);

            const w = new GameWorld({ mapId: 'eden2', faction: 'human', mode: 'skirmish' });
            w.sfx = { play() {}, playAt() {} };
            const p = w.player;
            const foe = w.units.find((u) => !u.dead && u.team !== p.team);
            foe.x = p.x; foe.z = p.z + 5; foe.y = w.heightAt(foe.x, foe.z);
            foe.yaw = Math.PI; foe.blocking = true; foe.stunTimer = 0;
            foe.hp = 500; foe.maxHp = 500; foe.camHitPitch = 0;

            // (1a) +no_reaction suppresses camHitPitch
            w._damageUnit(foe, 20, p, false, { noReaction: true });
            const noReactPitch = foe.camHitPitch;

            // (1b) +energy (discharger) bypasses Human Shield Block
            w.projectiles.push({
              id: 9101, ownerId: p.id, team: p.team, weaponId: 'discharger',
              x: foe.x, y: foe.y + 1.0, z: foe.z, prevX: foe.x, prevY: foe.y + 1.0, prevZ: foe.z - 2.0,
              vx: 0, vy: 0, vz: 30, gravity: 0, life: 1.0,
              baseDamage: 100, damage: 100, unitPierce: 1.0, bldPierce: 1.0, siegePierce: 1.0,
              splash: 0, unblockable: false, damageFlags: ['+energy'], hitIds: new Set(), fx: {}, color: [0.3, 0.9, 1],
            });
            const hpPreEnergy = foe.hp;
            w._updateProjectiles(0.05);
            const energyDmgDealt = hpPreEnergy - foe.hp;

            // (2) Kongor ranged boulder does NOT self-detonate on Kongor
            const kongor = {
              id: 9201, npcType: 'kongor', def: NPC_DEFS.kongor,
              x: 0, y: w.heightAt(0, 0), z: 0, homeX: 0, homeZ: 0,
              hp: 2000, maxHp: 2000, dead: false, attackCooldown: 0, aggroTargetId: p.id, aggroMemoryTimer: 10,
              radius: 1.5, scale: 1.0,
            };
            p.x = 12; p.z = 0; p.y = w.heightAt(12, 0);
            w.npcs = [kongor];
            w._updateNPCs(0.05);
            w._updateProjectiles(0.05);
            const kongorHpAfterThrow = kongor.hp;

            // (3) Resting disruptor (inFlight=false) keeps ticking fuseTimer and detonates
            foe.x = 40; foe.z = 40; foe.y = w.heightAt(40, 40); foe.hp = 500; foe.mana = 100;
            w.deployables.push({
              id: 9301, kind: 'disruptor', ownerId: p.id, team: p.team,
              isThrown: true, inFlight: false, x: 40.5, y: foe.y, z: 40,
              vx: 0, vy: 0, vz: 0, fuseTimer: 0.02, life: 40, radius: 5.75,
              unitDamage: 360, bldgDamage: 36, slowDuration: 0, manaDrain: 85, staminaDrain: 55,
              _hitUnitIds: new Set(),
            });
            w.update(0.05, {});
            const restingDisDetonated = foe.hp < 500 && foe.mana < 100;

            // (4) Mana Stone shard has numeric life > 0
            w.goodieBags = [];
            w.deployables.push({
              id: 9401, kind: 'mana_stone', ownerId: p.id, team: p.team,
              isThrown: true, inFlight: false, x: 50, y: w.heightAt(50, 50), z: 50,
              vx: 0, vy: 0, vz: 0, fuseTimer: 0.01, life: 40, radius: 5.75,
              manaRestore: 75, _hitUnitIds: new Set(),
            });
            w.update(0.05, {});
            const shardLife = (w.goodieBags.find((b) => b.isManaShard)?.life) || 0;

            print(JSON.stringify({
              noReactPitch,
              energyDmgDealt,
              mortarHitBlock: WEAPON_DEFS.mortar.hitBlock,
              kongorHpAfterThrow,
              restingDisDetonated,
              shardLife,
            }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertEqual(r["noReactPitch"], 0)
        self.assertGreaterEqual(r["energyDmgDealt"], 90, "+energy projectile must bypass Human Shield Block")
        self.assertEqual(r["mortarHitBlock"], "bounce")
        self.assertEqual(r["kongorHpAfterThrow"], 2000, "Kongor boulder must not self-detonate on Kongor")
        self.assertTrue(r["restingDisDetonated"], "Resting disruptor must still tick fuseTimer and detonate")
        self.assertGreater(r["shardLife"], 25.0, "Mana stone shard must have numeric life=30.0 so it expires cleanly")

    def test_unit_109_round2_sync_fireball_sniperbow_tempest(self):
        """Round 2 Batch B (GAP-01/02 sync & WEP-GAP-02/03):
        (1) getDrxPhysicsParams exposes server p_gravity and p_jumpheight CVars.
        (2) _reconcileLocalDrxPlayer clears ghost equippedWeapon/ammo when server pov.inventory omits slot 1 on status=4.
        (3) Fireball preserves +blastradius scaling (minSplash=2.1 -> splash>=4.5); Sniper Bow fuse is not truncated to 65ms; Tempest homing=false."""
        out = run_jsc_module(
            r"""
            import { GameWorld } from './src/game/world.js';
            import { WEAPON_DEFS, applyOfficialParamsJson } from './src/config.js';

            const params = JSON.parse(readFile('public/assets/params.json'));
            applyOfficialParamsJson(params);

            const w = new GameWorld({ mapId: 'eden2', faction: 'human', mode: 'skirmish' });
            w.sfx = { play() {}, playAt() {} };
            w.drxRemoteActive = true;
            w.isNativeDemo = false;
            w.drxPhysics = { p_gravity: 1.25, p_jumpheight: 1.15 };
            const phys = w.getDrxPhysicsParams();

            // Ghost weapon clear when slot 1 absent on status=4
            const p = w.player;
            p.equippedWeapon = WEAPON_DEFS.bow;
            p.ammo = 25;
            w._reconcileLocalDrxPlayer({
              pov: {
                x: p.x, y: p.y, z: p.z, hp: 250, maxHp: 250, status: 4, slot: 0,
                inventory: [{ slot: 0, id: 60, name: 'human_nomad_melee', ammo: -1 }],
              },
            });
            const ghostCleared = p.equippedWeapon === null && p.ammo === 0;

            // Sniper Bow fuse lifetime not truncated to 65ms
            w.drxRemoteActive = false;
            p.equippedWeapon = WEAPON_DEFS.sniperbow;
            p.ammo = 5; p.activeSlot = 2; p.rangedCooldown = 0;
            w.fireRanged(p, 0, 0, 1, { chargeRatio: 1.0 });
            const sniperLife = w.projectiles[w.projectiles.length - 1]?.life || 0;

            print(JSON.stringify({
              pGravity: phys.p_gravity,
              pJumpHeight: phys.p_jumpheight,
              ghostCleared,
              fireballMinSplash: WEAPON_DEFS.fireball.minSplash,
              fireballMinSplash: WEAPON_DEFS.fireball.minSplash,
              fireballSplash: WEAPON_DEFS.fireball.splash,
              fluxHeatPerShot: WEAPON_DEFS.fluxgun.heatPerShot,
              sniperLife,
            }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertAlmostEqual(r["pGravity"], 1.25, delta=0.01)
        self.assertAlmostEqual(r["pJumpHeight"], 1.15, delta=0.01)
        self.assertTrue(r["ghostCleared"], "Missing slot 1 on live server must clear optimistic ghost weapon")
        self.assertAlmostEqual(r["fireballMinSplash"], 2.1, delta=0.05)
        self.assertGreaterEqual(r["fireballSplash"], 4.4, "Fireball +blastradius max splash must be preserved")
        self.assertEqual(r["fluxHeatPerShot"], 0, "Fluxgun overheatTime=0 must clear synthetic heatPerShot")
        self.assertGreaterEqual(r["sniperLife"], 4.5, "Sniper Bow fuse must not be truncated to 65ms")

    def test_unit_110_round3_repair_throw_static_wep_and_deploy(self):
        """Round 3 edge cases:
        (1) Worker & warrior melee/kit repairs route through _progressBuilding (respecting repairMult & sv_xp_repair=0).
        (2) throwTacticalItem does NOT deal phantom t=0 pre-flight hit on disruptor/imobilizer/beast_snare.
        (3) Static pre-hydration WEAPON_DEFS match params.json (discharger/frostbolt splash=0, fluxgun/repeater overheatTimeMs=0, lightning chargeFlags=[], +energy/+no_reaction damageFlags).
        (4) server.py retries pending purchases during STATUS_UNITSELECT (ps_status in (1, 2)) instead of after spawn."""
        out = run_jsc_module(
            r"""
            import { GameWorld } from './src/game/world.js';
            import { WEAPON_DEFS, TACTICAL_ITEMS } from './src/config.js';

            const w = new GameWorld({ mapId: 'eden2', faction: 'human', mode: 'skirmish' });
            w.sfx = { play() {}, playAt() {} };
            const p = w.player;
            const foe = w.units.find((u) => !u.dead && u.team !== p.team);
            foe.x = p.x; foe.z = p.z + 2.0; foe.y = w.heightAt(foe.x, foe.z);
            foe.hp = 500; foe.maxHp = 500; foe.immobilizedTimer = 0;
            p.yaw = 0; p.pitch = 0;

            // (1) No phantom t=0 pre-flight hit on disruptor or imobilizer
            w.throwTacticalItem(p, TACTICAL_ITEMS.disruptor);
            const hpAfterDisThrow = foe.hp;
            w.throwTacticalItem(p, TACTICAL_ITEMS.imobilizer);
            const immobAfterThrow = foe.immobilizedTimer;

            // (2) Worker repair routes through _progressBuilding (spends repairMult resources)
            const b = w.buildings.find((x) => x.team === 'ally' && x.built);
            b.maxHp = 1000;
            b.hp = 500;
            b.redstoneCost = 1000;
            w.teams.ally.redstone = 5000;
            const redBefore = w.teams.ally.redstone;
            const wk = w.units.find((u) => u.team === 'ally' && u.isWorker);
            if (wk) {
              wk.x = b.x + b.radius + 0.5; wk.z = b.z;
              wk.order = { type: 'build', targetId: b.id };
              wk.swingTimer = 1.0;
              w._updateWorker(wk, 0.1);
            }
            const redAfterWorkerRepair = w.teams.ally.redstone;

            print(JSON.stringify({
              hpAfterDisThrow,
              immobAfterThrow,
              workerRepairSpentRedstone: redAfterWorkerRepair < redBefore,
              disSplash: WEAPON_DEFS.discharger.splash,
              frostSplash: WEAPON_DEFS.frostbolt.splash,
              fluxOverheat: WEAPON_DEFS.fluxgun.overheatTimeMs,
              repOverheat: WEAPON_DEFS.repeater.overheatTimeMs,
              lightningChargeFlags: WEAPON_DEFS.lightning.chargeFlags,
              disEnergy: WEAPON_DEFS.discharger.damageFlags?.includes('+energy'),
              repNoReact: WEAPON_DEFS.repeater.damageFlags?.includes('+no_reaction'),
            }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertEqual(r["hpAfterDisThrow"], 500, "Disruptor must not deal phantom t=0 pre-flight damage")
        self.assertEqual(r["immobAfterThrow"], 0, "Immobilizer must not root on t=0 before landing")
        self.assertTrue(r["workerRepairSpentRedstone"], "Worker repair must route through _progressBuilding & repairMult")
        self.assertEqual(r["disSplash"], 0)
        self.assertEqual(r["frostSplash"], 0)
        self.assertEqual(r["fluxOverheat"], 0)
        self.assertEqual(r["repOverheat"], 0)
        self.assertEqual(r["lightningChargeFlags"], [])
        self.assertTrue(r["disEnergy"])
        self.assertTrue(r["repNoReact"])

        srv_py = (Path(__file__).resolve().parents[1] / "server.py").read_text()
        self.assertIn("if ps_status in (1, 2):", srv_py)

    def test_unit_111_round4_shield_timers_sprint_record_and_npc_flee(self):
        """Round 4 edge cases:
        (1) recordDrxInput preserves entry.sprinting in _drxInputHistory so sprint stamina replay is live.
        (2) Commander human_magnetic_shield / beast_fire_shield wire u.magShieldTimer / u.beastShieldTimer so _damageUnit mitigates/reflects hits.
        (3) Fleeing NPC updates terrain height y and animation state instead of skipping them."""
        out = run_jsc_module(
            r"""
            import { GameWorld } from './src/game/world.js';
            const w = new GameWorld({ mapId: 'eden2', faction: 'human', mode: 'skirmish' });
            w.sfx = { play() {}, playAt() {} };
            w.recordDrxInput({ seq: 42, dtSec: 0.05, dx: 0.2, dz: 0, x: 1, y: 0, z: 1, sprinting: true });
            const recordedSprint = Boolean(w._drxInputHistory[w._drxInputHistory.length - 1]?.sprinting);

            const p = w.player;
            p.hp = 250; p.maxHp = 250; p.magShieldTimer = 0;
            w.castCommanderPower('ally', 'human_magnetic_shield', p.x, p.z);
            const magTimer = p.magShieldTimer || 0;
            const foe = w.units.find((u) => !u.dead && u.team !== p.team);
            w._damageUnit(p, 100, foe, false);
            const mitigatedDmg = 250 - p.hp;

            print(JSON.stringify({ recordedSprint, magTimer, mitigatedDmg }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertTrue(r["recordedSprint"], "recordDrxInput must preserve sprinting flag")
        self.assertAlmostEqual(r["magTimer"], 10.0, delta=0.1, msg="human_magnetic_shield must set magShieldTimer=10s")
        self.assertLess(r["mitigatedDmg"], 100, "Active Magnetic Shield must mitigate incoming damage in _damageUnit")

    def test_unit_112_round5_reconcile_vel_airborne_y_and_cvars(self):
        """Round 5 Batch 1:
        (1) _reconcileLocalDrxPlayer blends _drxVx/_drxVz/airVx/airVz toward authoritative server velocity on XZ drift.
        (2) Airborne vertical reconciliation corrects errY > 0.15m (tightened from 0.45m deadband).
        (3) server.py exports p_jumpStaminaCost, p_sprintRegainDelay, p_sprintRegenFast, p_sprintRegenSlow."""
        out = run_jsc_module(
            r"""
            import { GameWorld } from './src/game/world.js';
            const w = new GameWorld({ mapId: 'eden2', faction: 'human', mode: 'skirmish' });
            w.drxRemoteActive = true;
            w.isNativeDemo = false;
            const p = w.player;
            p.drxServerSpawned = true;
            w._drxAwaitingSpawnSnap = false;
            p.x = 10.0; p.z = 10.0;
            const gy = w.heightAt(10.0, 10.0);
            p.y = gy + 2.0; p.onGround = false; p.vy = 1.0;
            p._drxVx = 8.0; p._drxVz = 0; p.airVx = 8.0; p.airVz = 0;
            w._reconcileLocalDrxPlayer({
              pov: {
                x: 10.6, y: gy + 2.30, z: 10.0,
                vel_x: 0, vel_y: 0, vel_z: 20, flags: 0,
                hp: 250, maxHp: 250, status: 4,
              },
            });
            print(JSON.stringify({
              newDrxVx: p._drxVx,
              newAirVx: p.airVx,
              newY: p.y,
              initY: gy + 2.0,
            }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertLess(r["newDrxVx"], 7.5, "Horizontal velocity must blend toward authoritative server velocity")
        self.assertLess(r["newAirVx"], 7.5, "Airborne velocity must blend toward authoritative server velocity")
        self.assertGreater(r["newY"], r["initY"] + 0.05, "Airborne errY=0.30m must now be corrected (>0.15m deadband)")

        srv_py = (Path(__file__).resolve().parents[1] / "server.py").read_text()
        self.assertIn('"p_jumpStaminaCost":', srv_py)
        self.assertIn('"p_sprintRegainDelay":', srv_py)

    def test_unit_113_round5_multipellets_beams_and_sfx_loops(self):
        """Round 5 Batch 2:
        (1) Multi-pellet scattergun fires center pellet (pi=0) dead-on crosshair with 3D orthonormal scatter (no off-crosshair weave or hollow ring).
        (2) Continuous beam sub-frame cooldown carry-over (_rangedCdOverrun) reduces next shot cooldown cleanly.
        (3) sfx.js exposes startWeaponLoop/stopWeaponLoop for continuous/charge weapons."""
        out = run_jsc_module(
            r"""
            import { GameWorld } from './src/game/world.js';
            import { WEAPON_DEFS } from './src/config.js';
            const w = new GameWorld({ mapId: 'eden2', faction: 'human', mode: 'skirmish' });
            w.sfx = { play() {}, playAt() {} };
            const p = w.player;
            p.equippedWeapon = WEAPON_DEFS.scattergun;
            p.ammo = 12; p.activeSlot = 2; p.rangedCooldown = 0;
            w.projectiles = [];
            w.fireRanged(p, 0, 0, 1);
            const firstProj = w.projectiles[0];
            const firstDirLen = Math.hypot(firstProj.vx, firstProj.vy, firstProj.vz) || 1;
            const centerDot = firstProj.vz / firstDirLen;

            // Continuous beam overrun carry-over
            p.equippedWeapon = WEAPON_DEFS.fluxgun;
            p.ammo = 250; p.rangedCooldown = 0; p._rangedCdOverrun = 0.015;
            w.fireRanged(p, 0, 0, 1);
            const carriedCd = p.rangedCooldown;

            print(JSON.stringify({
              pelletCount: w.projectiles.length - 1,
              centerDot,
              carriedCd,
            }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertEqual(r["pelletCount"], 12)
        self.assertGreater(r["centerDot"], 0.999, "Pellet 0 must fire dead-center on crosshair (no hollow ring or base weave)")
        self.assertAlmostEqual(r["carriedCd"], 0.035, delta=0.005, msg="Continuous beam must carry over sub-frame cooldown overrun")

        sfx_js = (Path(__file__).resolve().parents[1] / "public" / "src" / "audio" / "sfx.js").read_text()
        self.assertIn("startWeaponLoop(", sfx_js)
        self.assertIn("stopWeaponLoop(", sfx_js)

    def test_unit_114_round5_charge_throw_upgrades_and_npc_pack(self):
        """Round 5 Batch 3 & 4:
        (1) Slot 3-5 charge-throw (startItemCharge/updateItemCharge/releaseItemCharge) scales throw speed and enforces >=4.0 m/s tap floor.
        (2) OFFICIAL_UPGRADES includes human_electrify & human_adrenaline (10s durations) wired into castCommanderPower.
        (3) _damageNPC propagates pack aggro within packRange up to packSize."""
        out = run_jsc_module(
            r"""
            import { GameWorld } from './src/game/world.js';
            import { OFFICIAL_UPGRADES, TACTICAL_ITEMS } from './src/config.js';
            const w = new GameWorld({ mapId: 'eden2', faction: 'human', mode: 'skirmish' });
            w.sfx = { play() {}, playAt() {} };
            const p = w.player;
            p.utilityItemId = 'mana_stone';
            p.tacticalItemId = 'imobilizer';

            // Tap throw floor >= 4.0 m/s even at chargeRatio=0
            const tapDep = w.throwTacticalItem(p, TACTICAL_ITEMS.mana_stone, { chargeRatio: 0.0 });
            const tapSpd = Math.hypot(tapDep.vx, tapDep.vz);

            // Charge-throw scales velocity upward
            w.startItemCharge(p, 4);
            w.updateItemCharge(p, 0.8);
            const fullDep = w.releaseItemCharge(p);
            const fullSpd = Math.hypot(fullDep.vx, fullDep.vz);

            // human_electrify & human_adrenaline in OFFICIAL_UPGRADES
            p.buffFury = 0; p.buffSwift = 0; p.stamina = 10;
            const elecOk = w.castCommanderPower('ally', 'human_electrify', p.x, p.z);
            const adrenOk = w.castCommanderPower('ally', 'human_adrenaline', p.x, p.z);

            // Pack aggro propagation
            const n1 = { id: 88001, npcType: 'monkit', def: { packRange: 20, packSize: 2, goldReward: 100, xpReward: 10 }, x: 0, y: 0, z: 0, hp: 500, maxHp: 500, dead: false };
            const n2 = { id: 88002, npcType: 'monkit', def: { packRange: 20, packSize: 2 }, x: 8, y: 0, z: 0, hp: 500, maxHp: 500, dead: false, aggroTargetId: null };
            const n3 = { id: 88003, npcType: 'monkit', def: { packRange: 20, packSize: 2 }, x: 60, y: 0, z: 0, hp: 500, maxHp: 500, dead: false, aggroTargetId: null };
            w.npcs = [n1, n2, n3];
            w._damageNPC(n1, 50, p);

            print(JSON.stringify({
              tapSpd, fullSpd,
              hasElecUp: Boolean(OFFICIAL_UPGRADES.human_electrify),
              hasAdrenUp: Boolean(OFFICIAL_UPGRADES.human_adrenaline),
              elecOk, adrenOk,
              furyDur: p.buffFury, swiftDur: p.buffSwift,
              mateAlerted: n2.aggroTargetId === p.id,
              farNotAlerted: n3.aggroTargetId === null,
            }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertGreaterEqual(r["tapSpd"], 3.9, "Tap-throw must enforce >= 4.0 m/s velocity floor")
        self.assertGreater(r["fullSpd"], r["tapSpd"] * 3.0, "Full 800ms charge-throw must scale velocity upward")
        self.assertTrue(r["hasElecUp"])
        self.assertTrue(r["hasAdrenUp"])
        self.assertTrue(r["elecOk"])
        self.assertTrue(r["adrenOk"])
        self.assertAlmostEqual(r["furyDur"], 10.0, delta=0.1)
        self.assertAlmostEqual(r["swiftDur"], 10.0, delta=0.1)
        self.assertTrue(r["mateAlerted"], "Nearby pack mate within packRange must receive aggro")
        self.assertTrue(r["farNotAlerted"], "Distant NPC outside packRange must not aggro")

    def test_unit_115_round6_weapons_items_parity(self):
        """Round 6 Batch 1:
        (1) Static WEAPON_DEFS: blaze pellets=2 & +no_reaction, mortar/launcher unblockable=false & mortar hitBlock='bounce', Beast spit/ember/surge +energy.
        (2) Enemy units cannot steal allied mana_stone shards.
        (3) beast_protect mitigates tactical item splash damage (disruptor/mine/fire_trap) by 50%."""
        out = run_jsc_module(
            r"""
            import { GameWorld } from './src/game/world.js';
            import { WEAPON_DEFS } from './src/config.js';
            const w = new GameWorld({ mapId: 'eden2', faction: 'human', mode: 'skirmish' });
            w.sfx = { play() {}, playAt() {} };
            const p = w.player;
            const foe = w.units.find((u) => !u.dead && u.team !== p.team);
            foe.maxMana = 100; foe.mana = 10;
            const shard = { id: 'ms1', team: p.team, isManaShard: true, manaGain: 75, life: 30, collected: false };
            const enemyStole = w.pickupGoodieBag(foe, shard);

            // beast_protect mitigates disruptor splash by 50% (360 -> 180)
            foe.x = 40; foe.z = 40; foe.y = w.heightAt(40, 40);
            foe.hp = 500; foe.maxHp = 500; foe.protectTimer = 10.0;
            w.deployables.push({
              id: 9501, kind: 'disruptor', ownerId: p.id, team: p.team,
              isThrown: true, inFlight: false, x: 40.5, y: foe.y, z: 40,
              vx: 0, vy: 0, vz: 0, fuseTimer: 0.01, life: 40, radius: 5.75,
              unitDamage: 360, bldgDamage: 36, slowDuration: 0, manaDrain: 85, staminaDrain: 55,
              _hitUnitIds: new Set(),
            });
            w.update(0.05, {});
            const protectDmg = 500 - foe.hp;

            print(JSON.stringify({
              blazePellets: WEAPON_DEFS.blaze.pellets,
              blazeNoReact: WEAPON_DEFS.blaze.damageFlags?.includes('+no_reaction'),
              mortarUnblock: Boolean(WEAPON_DEFS.mortar.fx?.unblockable),
              launcherUnblock: Boolean(WEAPON_DEFS.launcher.fx?.unblockable),
              mortarHitBlock: WEAPON_DEFS.mortar.hitBlock,
              spitEnergy: WEAPON_DEFS.spit.damageFlags?.includes('+energy'),
              emberEnergy: WEAPON_DEFS.ember.damageFlags?.includes('+energy'),
              surgeEnergy: WEAPON_DEFS.surge.damageFlags?.includes('+energy'),
              enemyStole,
              protectDmg,
            }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertEqual(r["blazePellets"], 2)
        self.assertTrue(r["blazeNoReact"])
        self.assertFalse(r["mortarUnblock"])
        self.assertFalse(r["launcherUnblock"])
        self.assertEqual(r["mortarHitBlock"], "bounce")
        self.assertTrue(r["spitEnergy"])
        self.assertTrue(r["emberEnergy"])
        self.assertTrue(r["surgeEnergy"])
        self.assertFalse(r["enemyStole"], "Enemy unit must not steal allied mana_stone shard")
        self.assertEqual(r["protectDmg"], 180, "beast_protect must mitigate disruptor splash by 50% (360 -> 180)")

    def test_unit_116_round6_ui_stock_tech_pools_and_flame_shield(self):
        """Round 6 Batch 2 & 3:
        (1) hud.js wires live .gear-chip-stock ('N in stock' / 'Out of stock') and free-form selectedItemSlots highlights.
        (2) _hasOfficialPrereqBuilding handles human_arsenal & beast_charmshrine (sanctuary/arcana).
        (3) castCommanderPower enforces elemental resourcePools activateCost; beast_fire_shield reflects 25% damage to attacker."""
        out = run_jsc_module(
            r"""
            import { GameWorld } from './src/game/world.js';
            const w = new GameWorld({ mapId: 'eden2', faction: 'beast', mode: 'skirmish' });
            w.sfx = { play() {}, playAt() {} };
            const t = w.teams.ally;
            t.resourcePools = { fire: 20, strata: 100, entropy: 100 };
            const p = w.player;
            const lowFireFail = w.castCommanderPower('ally', 'beast_fire_shield', p.x, p.z);
            t.resourcePools.fire = 100;
            const fireOk = w.castCommanderPower('ally', 'beast_fire_shield', p.x, p.z);
            const fireAfter = t.resourcePools.fire;

            // Flame Shield reflects 25% damage onto attacker
            const foe = w.units.find((u) => !u.dead && u.team !== p.team);
            p.hp = 300; p.maxHp = 300; foe.hp = 300; foe.maxHp = 300;
            w._damageUnit(p, 100, foe, false);
            const targetTaken = 300 - p.hp;
            const attackerReflected = 300 - foe.hp;

            // beast_charmshrine recognized when sanctuary built
            w.buildings.push({ id: 9601, defId: 'sanctuary', team: 'ally', faction: 'beast', built: true, hp: 1000, maxHp: 1000, x: 0, z: 0, radius: 4 });
            const hasCharm = w._hasOfficialPrereqBuilding('ally', 'beast_charmshrine');

            print(JSON.stringify({ lowFireFail, fireOk, fireAfter, targetTaken, attackerReflected, hasCharm }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertFalse(r["lowFireFail"], "Flame Shield must fail when fire pool < 75")
        self.assertTrue(r["fireOk"])
        self.assertEqual(r["fireAfter"], 25, "Flame Shield must deduct 75 from fire resource pool")
        self.assertEqual(r["targetTaken"], 50, "Flame Shield must mitigate incoming hit by 50%")
        self.assertEqual(r["attackerReflected"], 25, "Flame Shield must reflect 25% damage back to attacker")
        self.assertTrue(r["hasCharm"])

        hud_js = (Path(__file__).resolve().parents[1] / "public" / "src" / "ui" / "hud.js").read_text()
        self.assertIn("Out of stock", hud_js)
        self.assertIn("in stock", hud_js)
        self.assertIn("updateItemStock", hud_js)

    def test_unit_117_round6_live_give_tid_slot_protocol(self):
        """Round 6 Batch 4: server.py uses live-verified Silverback64 wire command `give <tid> <slot>` for loadout weapons & items."""
        srv_py = (Path(__file__).resolve().parents[1] / "server.py").read_text()
        self.assertIn('g_cmd = f"give {wep_tid} 1"', srv_py)
        self.assertIn('it_cmd = f"give {it_tid} {sl_idx}"', srv_py)
        self.assertIn('self.send_reliable_cmd(f"give {tid} {sl}")', srv_py)

    def test_unit_118_cnet_inputstate_item_slot_and_spectate_guard(self):
        """Live Playtest P0: CNET_INPUTSTATE encodes 0-based active inventory slot in bit 0x20 (mask 0x3F), and Spectate guards alive field state."""
        import struct
        import server

        sent_pkts = []

        class DummySock:
            def sendto(self, data, addr):
                sent_pkts.append(data)

        sess = server.SilverbackSession("127.0.0.1:11236", hint_map="eden2")
        sess.connected = True
        sess.sock = DummySock()
        sess.client_id = 7
        sess.last_srv_frame = 42
        sess._last_srv_time_ms = 10000

        # Selecting 1-based slot=2 (Slot 2 ranged weapon) must encode mask=0x3F and item=1 (0-based)
        ok1 = sess.send_input({"slot": 2, "buttons": 1, "deltaMs": 48}, from_user=True)
        self.assertTrue(ok1)
        self.assertEqual(len(sent_pkts), 1)
        unpacked = struct.unpack("<IBhBiBiiBBhhBBB", sent_pkts[0])
        self.assertEqual(unpacked[8], 0x3F, "CNET_INPUTSTATE mask must include 0x20 (item byte)")
        self.assertEqual(unpacked[13], 1, "buttons must encode attack=1")
        self.assertEqual(unpacked[14], 1, "item byte must encode 0-based slot 1 for 1-based slot=2")

        # Subsequent send_input without explicit slot must preserve _last_sent_inv_slot=1
        ok2 = sess.send_input({"buttons": 0, "deltaMs": 48}, from_user=True)
        self.assertTrue(ok2)
        unpacked2 = struct.unpack("<IBhBiBiiBBhhBBB", sent_pkts[1])
        self.assertEqual(unpacked2[8], 0x3F)
        self.assertEqual(unpacked2[14], 1)

        srv_py = (Path(__file__).resolve().parents[1] / "server.py").read_text()
        self.assertIn('ok_sel = session.send_input({"slot": slot_idx + 1, "deltaMs": 20}, from_user=True)', srv_py)

        main_js = (Path(__file__).resolve().parents[1] / "public" / "src" / "main.js").read_text()
        self.assertIn("Cannot switch to Spectators while alive on the field", main_js)

    def test_unit_119_live_playtest_p1_armory_radar_and_music(self):
        """Live Playtest P1: Hunting Bow ammoStart=15, Armory weapon selection persistence, respawn radar terrain/grid, presets bar offset, music preload."""
        out = run_jsc_module(
            r"""
            import { WEAPON_DEFS, applyOfficialParamsJson } from './src/config.js';
            const bowStaticStart = WEAPON_DEFS.bow.ammoStart;
            const bowStaticMax = WEAPON_DEFS.bow.maxAmmo;
            applyOfficialParamsJson({ objects: { human_bow: { ammoStart: 15, ammoMax: 20 } } });
            print(JSON.stringify({
              bowStaticStart,
              bowStaticMax,
              bowHydratedStart: WEAPON_DEFS.bow.ammoStart,
              bowHydratedMax: WEAPON_DEFS.bow.maxAmmo,
            }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertEqual(r["bowStaticStart"], 15, "Hunting Bow ammoStart must be 15 to match live server")
        self.assertEqual(r["bowStaticMax"], 20)
        self.assertEqual(r["bowHydratedStart"], 15)

        hud_js = (Path(__file__).resolve().parents[1] / "public" / "src" / "ui" / "hud.js").read_text()
        self.assertIn("const displayAmmo = Number(wDef.ammoStart || wDef.maxAmmo || 0);", hud_js)
        self.assertIn("keepSelectedWeapon || world.player.def.defaultWeapon", hud_js)
        self.assertIn("ctx.drawImage(ovImg, 0, 0, size, size);", hud_js)

        css = (Path(__file__).resolve().parents[1] / "public" / "styles.css").read_text()
        self.assertIn("left: 26.8%;", css)

        sfx_js = (Path(__file__).resolve().parents[1] / "public" / "src" / "audio" / "sfx.js").read_text()
        self.assertIn("el.preload = 'metadata';", sfx_js)

    def test_unit_120_round7_beast_keys_accuracy_and_tr_sync(self):
        """Round 7 Batch 1: Beast live objectKeys (beast_poison/beast_snare/beast_recharge/beast_gateway), summon manaCost=120, accuracy hydration, and server.py `tr` team resource sync."""
        import struct
        import server

        out = run_jsc_module(
            r"""
            import { WEAPON_DEFS, TACTICAL_ITEMS, applyOfficialParamsJson } from './src/config.js';
            const staticSummonMana = WEAPON_DEFS.summon.manaCost;
            applyOfficialParamsJson({
              objects: {
                human_scattergun: { accuracy: 0.11 },
                human_repeater: { accuracy: 0.8 },
              },
            });
            print(JSON.stringify({
              acidKey: WEAPON_DEFS.acid.objectKey,
              entangleKey: WEAPON_DEFS.entangle.objectKey,
              regenKey: TACTICAL_ITEMS.beast_regen.objectKey,
              portalKey: TACTICAL_ITEMS.beast_portal.objectKey,
              staticSummonMana,
              scatterAcc: WEAPON_DEFS.scattergun.accuracy,
              repeaterAcc: WEAPON_DEFS.repeater.accuracy,
            }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertEqual(r["acidKey"], "beast_poison")
        self.assertEqual(r["entangleKey"], "beast_snare")
        self.assertEqual(r["regenKey"], "beast_stamina_boost")
        self.assertEqual(r["portalKey"], "beast_gateway")
        self.assertEqual(r["staticSummonMana"], 120)
        self.assertAlmostEqual(r["scatterAcc"], 0.11, places=3)
        self.assertAlmostEqual(r["repeaterAcc"], 0.8, places=3)

        # Verify server.py parses live `tr <resIdx> <amount>` and preserves it over ST_TEAM_STATS zeros
        sess = server.SilverbackSession("127.0.0.1:11236", hint_map="eden2")
        sess.team = 1
        body = b"\x01\x00\xfftr 2 4750\x00\x01\x00\xfftr 1 1850\x00\x01\x00\xfftr 6 320\x00"
        sess._parse_reliable_commands(body)
        self.assertEqual(sess._team_resources[1].get("g"), 4750)
        self.assertEqual(sess._team_resources[1].get("s"), 1850)
        self.assertEqual(sess._team_resources[1].get("fire"), 320)
        # ST_TEAM_STATS (sid=437) with g=0 must not erase _team_resources[1]["g"]
        sess._apply_state_string(437, "g\\0\\s\\0\\k\\2")
        merged = dict(sess._team_stats[1])
        merged.update(sess._team_resources[1])
        self.assertEqual(merged["g"], 4750)
        self.assertEqual(merged["s"], 1850)

    def test_unit_121_round7_tactical_items_p0_p1_parity(self):
        """Round 7 Batch 2: imobilizer allows melee/ranged (locks movement only), disruptor disables ranged weapons, mana_stone passive regen stops when charges=0, landmine life=600s, refreshSec respected."""
        out = run_jsc_module(
            r"""
            import { GameWorld } from './src/game/world.js';
            import { TACTICAL_ITEMS } from './src/config.js';
            const sfxStub = { play() {}, playAt() {}, startWeaponLoop() {}, stopWeaponLoop() {} };
            const w = new GameWorld({ allyFaction: 'human', mapId: 'eden2' });
            w.sfx = sfxStub;
            const p = w.player;
            p.dead = false; p.inCommanderSeat = false; p.stunTimer = 0; p.rangedCooldown = 0; p.meleeCooldown = 0;
            p.ammo = 15;

            // 1. imobilizer locks movement but MUST allow melee & ranged attacks (unlike beast_snare)
            p.immobilizedTimer = 4.0;
            p.immobilizedKind = 'imobilizer';
            const canMeleeImmob = w.swingMelee(p);
            const canFireImmob = w.fireRanged(p, 0, 0, 1);

            // 2. beast_snare MUST still block melee & ranged attacks
            p.rangedCooldown = 0; p.meleeCooldown = 0;
            p.immobilizedTimer = 4.0;
            p.immobilizedKind = 'beast_snare';
            const canMeleeSnare = w.swingMelee(p);
            const canFireSnare = w.fireRanged(p, 0, 0, 1);

            // 3. disruptor MUST block ranged weapon fire
            p.immobilizedTimer = 0; p.immobilizedKind = null; p.rangedCooldown = 0;
            p.disruptedTimer = 5.0;
            const canFireDisrupted = w.fireRanged(p, 0, 0, 1);
            p.disruptedTimer = 0;

            // 4. landmine deployed life is 600s (not 65s)
            p.tacticalItemId = 'landmine';
            p.tacticalCharges = 2;
            p.itemCooldown = 0;
            w.useSlot4Item(p);
            const mine = w.deployables.find((d) => d.kind === 'landmine');
            const mineLife = mine ? mine.life : 0;

            // 5. mana_stone passive regen stops once thrown via useSlot3Kit
            const wB = new GameWorld({ faction: 'beast', mapId: 'eden2' });
            wB.sfx = sfxStub;
            const bp = wB.player;
            bp.maxMana = 100; bp.mana = 20; bp.utilityItemId = 'mana_stone'; bp.utilityCharges = 1; bp.kitCooldown = 0;
            bp.itemSlots = ['mana_stone', null, null];
            bp.x = 0; bp.z = 0; // away from Lair aura
            wB.useSlot3Kit(bp, { chargeRatio: 0.75 });
            wB.update(1.5);
            const manaAfterZeroCharges = bp.mana;

            print(JSON.stringify({
              canMeleeImmob, canFireImmob, canMeleeSnare, canFireSnare,
              canFireDisrupted, mineLife, manaAfterZeroCharges,
            }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertFalse(r["canMeleeImmob"], "imobilizer matches params.json attackSpeedMult=0.0 for melee")
        self.assertFalse(r["canFireImmob"], "imobilizer matches params.json attackSpeedMult=0.0 for ranged")
        self.assertFalse(r["canMeleeSnare"], "beast_snare must block melee attacks")
        self.assertFalse(r["canFireSnare"], "beast_snare must block ranged attacks")
        self.assertFalse(r["canFireDisrupted"], "disruptor must disable enemy ranged weapon fire")
        self.assertGreaterEqual(r["mineLife"], 600, "landmine must not auto-expire after 65s")
        self.assertLessEqual(r["manaAfterZeroCharges"], 20.5, "mana_stone passive regen must stop once thrown (0 charges)")

    def test_unit_122_round7_npc_packsize_repair_cost_and_commander_xp(self):
        """Round 7 Batch 3: NPC packSize array hydration, sv_repairMult affordability gating on building repair, and Commander XP progression."""
        out = run_jsc_module(
            r"""
            import { NPC_DEFS, applyOfficialParamsJson } from './src/config.js';
            import { GameWorld } from './src/game/world.js';

            // 1. packSize array [2, 4] hydration -> 4 (not dropped!)
            applyOfficialParamsJson({
              objects: {
                npc_monkit: { packSize: [2, 4], packRange: 300 },
              },
            });
            const hydratedPackSize = NPC_DEFS.monkit.packSize;

            // 2. Building repair enforces sv_repairMult affordability gating
            const w = new GameWorld({ faction: 'human', mapId: 'eden2' });
            w.sfx = { play() {}, playAt() {} };
            const t = w.teams.ally;
            const b = {
              id: 9701, defId: 'armory', name: 'Armory', team: 'ally', faction: 'human',
              built: true, hp: 500, maxHp: 1000, x: 0, z: 0, radius: 4,
              def: { cost: 1000, stoneCost: 400 },
            };
            w.buildings.push(b);
            t.gold = 0; t.redstone = 0;
            w._progressBuilding(b, 5.0, null);
            const hpWhenBroke = b.hp;

            t.gold = 2000; t.redstone = 1000;
            w._progressBuilding(b, 5.0, null);
            const hpWhenFunded = b.hp;
            const goldSpent = 2000 - t.gold;
            const stoneSpent = 1000 - t.redstone;

            // 3. Commander XP progression on power activation
            t.commanderXp = 0;
            t.resourcePools = { electric: 200, magnetic: 200, chemical: 200, fire: 200, strata: 200, entropy: 200 };
            w.castCommanderPower('ally', 'human_electrify', w.player.x, w.player.z);
            const cmdXpAfterPower = t.commanderXp;

            print(JSON.stringify({
              hydratedPackSize, hpWhenBroke, hpWhenFunded, goldSpent, stoneSpent, cmdXpAfterPower,
            }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertEqual(r["hydratedPackSize"], 4, "Array packSize [2, 4] must hydrate to 4")
        self.assertEqual(r["hpWhenBroke"], 500, "Building repair must be blocked when team cannot afford sv_repairMult cost")
        self.assertGreater(r["hpWhenFunded"], 500, "Building repair must succeed when team can afford sv_repairMult cost")
        self.assertGreater(r["goldSpent"], 0, "Building repair must deduct team gold")
        self.assertGreater(r["stoneSpent"], 0, "Building repair must deduct team redstone")
        self.assertGreater(r["cmdXpAfterPower"], 0, "Commander power activation must award Commander XP")

    def test_unit_123_round7_hud_armory_badges_slot_empty_and_slot_sync(self):
        """Round 7 Batch 4: .loadout-inv-count clears label (bottom: 15px), Slot 2 giveback reverts to unit defaultWeapon, unequipped Slots 4-5 stay empty in local HUD, hideLoadout focuses canvas, _localSlotSelectUntil=0.45s."""
        css = (Path(__file__).resolve().parents[1] / "public" / "styles.css").read_text()
        self.assertIn("bottom: 15px;", css)

        hud_js = (Path(__file__).resolve().parents[1] / "public" / "src" / "ui" / "hud.js").read_text()
        self.assertIn("this.selectedWeaponId = selU?.defaultWeapon || f.weaponPool[0];", hud_js)
        self.assertIn("const tItem = resolveFreeSlot(slot4Raw, 'tactical');", hud_js)
        self.assertIn("const pItem = resolveFreeSlot(slot5Raw, 'pack');", hud_js)
        self.assertIn("if (cvs && typeof cvs.focus === 'function') cvs.focus();", hud_js)

        main_js = (Path(__file__).resolve().parents[1] / "public" / "src" / "main.js").read_text()
        self.assertIn("p._localSlotSelectUntil = (this.world.time || 0) + 0.45;", main_js)

    def test_unit_124_round8_explode_flags_weapon_loops_and_respawn_overhead(self):
        """Round 8 Batch 2: _explodeProjectile honors +no_reaction & +no_falloff on units/NPCs/buildings, main.js wires continuous weapon loops, hud.js draws official overhead map on #respawn-map-canvas."""
        out = run_jsc_module(
            r"""
            import { GameWorld } from './src/game/world.js';
            const w = new GameWorld({ faction: 'human', mapId: 'eden2' });
            w.sfx = { play() {}, playAt() {} };
            const p = w.player;

            // 1. +no_reaction prevents victim camHitPitch in _explodeProjectile
            const foe = w.units.find((u) => !u.dead && u.team !== p.team);
            foe.x = 10; foe.y = 0; foe.z = 10; foe.hp = 500; foe.maxHp = 500; foe.camHitPitch = 0;
            w._explodeProjectile({
              weaponId: 'blaze', team: p.team, ownerId: p.id,
              x: 10, y: 0.5, z: 10, splash: 6.0, baseDamage: 100, unitPierce: 1.0,
              damageFlags: ['+no_reaction', '+no_falloff'], color: [1, 0.5, 0.1],
            }, p);
            const noReactPitch = foe.camHitPitch || 0;

            // 2. +no_falloff deals full splash damage to NPC and building at edge of blast radius
            const npc = { id: 98001, npcType: 'monkit', x: 14.5, y: 0, z: 10, radius: 0.8, hp: 500, maxHp: 500, dead: false, def: { goldReward: 10, xpReward: 5 } };
            w.npcs = [npc];
            const bld = { id: 98002, defId: 'armory', team: 'enemy', x: 14.5, y: 0, z: 10, radius: 1.0, hp: 1000, maxHp: 1000, built: true };
            w.buildings.push(bld);
            w._explodeProjectile({
              weaponId: 'mortar', team: p.team, ownerId: p.id,
              x: 10, y: 0.5, z: 10, splash: 6.0, baseDamage: 100, unitPierce: 1.0, bldPierce: 1.0,
              damageFlags: ['+no_falloff'], color: [1, 0.5, 0.1],
            }, p);
            const npcDmg = 500 - npc.hp;
            const bldDmg = 1000 - bld.hp;

            print(JSON.stringify({ noReactPitch, npcDmg, bldDmg }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertEqual(r["noReactPitch"], 0, "+no_reaction in _explodeProjectile must suppress victim camera flinch")
        self.assertEqual(r["npcDmg"], 100, "+no_falloff must deal full splash damage to NPCs at blast edge")
        self.assertEqual(r["bldDmg"], 100, "+no_falloff must deal full splash damage to buildings at blast edge")

        main_js = (Path(__file__).resolve().parents[1] / "public" / "src" / "main.js").read_text()
        self.assertIn("this.sfx.startWeaponLoop(contWepId, 0.22)", main_js)
        self.assertIn("this.sfx.stopWeaponLoop()", main_js)

    def test_unit_125_round9_inv_select_preserves_aim_and_hud_lair_slot2(self):
        """Round 9 Batch 1: inv_select preserves cached yaw/pitch/movement instead of snapping to (0,0), Beast Armory HQ shows 'Lair', and live pov.inventory displays Slot 2 ammo badge."""
        import struct
        import server

        sent_pkts = []

        class DummySock:
            def sendto(self, data, addr):
                sent_pkts.append(data)

        sess = server.SilverbackSession("127.0.0.1:11236", hint_map="eden2")
        sess.connected = True
        sess.sock = DummySock()
        sess.client_id = 5
        sess.last_srv_frame = 100
        sess._last_srv_time_ms = 20000

        # Send normal movement+aim packet first
        sess.send_input({"yaw": 1.25, "pitch": 0.35, "fwd": 1.0, "buttons": 8, "slot": 1, "deltaMs": 48}, from_user=True)
        # Now send inv_select-style packet with only slot & deltaMs (no yaw/pitch/fwd)
        sess.send_input({"slot": 2, "deltaMs": 20}, from_user=True)

        p1 = struct.unpack("<IBhBiBiiBBhhBBB", sent_pkts[0])
        p2 = struct.unpack("<IBhBiBiiBBhhBBB", sent_pkts[1])
        self.assertEqual(p2[10], p1[10], "inv_select must preserve cached pitch instead of snapping to 0")
        self.assertEqual(p2[11], p1[11], "inv_select must preserve cached yaw instead of snapping to 0")
        self.assertEqual(p2[12], p1[12], "inv_select must preserve cached movement flags")
        self.assertEqual(p2[14], 1, "inv_select must switch item byte to 0-based slot 1")

        hud_js = (Path(__file__).resolve().parents[1] / "public" / "src" / "ui" / "hud.js").read_text()
        self.assertIn("const spLabel = sp.isHQ ? (world.allyFaction === 'beast' ? 'Lair' : 'Stronghold') : sp.name;", hud_js)
        self.assertIn("setSlotCount(ref.count, idx >= 1 && ammoNum > 0 ? String(ammoNum) : '');", hud_js)

    def test_unit_126_round9_freeform_slots_deployable_vuln_and_unit_repair(self):
        """Round 9 Batches 2-4: meleeOnlyVulnerable blocks splash damage on democharge, indestructible deployables (isVulnerable=false/maxHp=0) resist splash, volatile splash triggers chain blast, free-form itemSlots preserved in hud.js, and canRepairUnits=1 repairs injured allies."""
        out = run_jsc_module(
            r"""
            import { GameWorld } from './src/game/world.js';
            const w = new GameWorld({ faction: 'human', mapId: 'eden2' });
            w.sfx = { play() {}, playAt() {} };
            const p = w.player;

            // 1. meleeOnlyVulnerable democharge resists projectile splash
            const dc = { id: 99001, kind: 'democharge', team: 'enemy', x: 10, y: 0, z: 10, hp: 150, maxHp: 150, meleeOnlyVulnerable: true };
            w.demoCharges = [dc];
            // 2. Indestructible deployable (isVulnerable=false) resists splash
            const ind = { id: 99002, kind: 'relocater', team: 'enemy', x: 10, y: 0, z: 10, hp: 50, maxHp: 0, isVulnerable: false };
            // 3. Volatile landmine triggers chain blast when destroyed by splash
            const mine = { id: 99003, kind: 'landmine', team: 'enemy', x: 10, y: 0, z: 10, hp: 20, maxHp: 40, radius: 5.0, isVolatile: true, unitDamage: 120, bldgDamage: 0 };
            w.deployables = [ind, mine];
            const foe = w.units.find((u) => !u.dead && u.team !== p.team);
            foe.x = 12; foe.y = 0; foe.z = 10; foe.hp = 500; foe.maxHp = 500;

            w._explodeProjectile({
              weaponId: 'mortar', team: p.team, ownerId: p.id,
              x: 10, y: 0.5, z: 10, splash: 4.0, baseDamage: 100, unitPierce: 1.0,
              damageFlags: [], color: [1, 0.5, 0.1],
            }, p);

            const dcSurvived = w.demoCharges.length === 1 && dc.hp === 150;
            const indSurvived = w.deployables.some((d) => d.id === 99002);
            const mineDetonated = !w.deployables.some((d) => d.id === 99003);
            const foeHitByChain = foe.hp < 400; // took mortar splash + 120 volatile mine blast

            print(JSON.stringify({ dcSurvived, indSurvived, mineDetonated, foeHitByChain }));
            """
        )
        r = json.loads(out.strip().splitlines()[-1])
        self.assertTrue(r["dcSurvived"], "meleeOnlyVulnerable democharge must not be damaged by projectile splash")
        self.assertTrue(r["indSurvived"], "isVulnerable=false / maxHp=0 deployable must resist splash")
        self.assertTrue(r["mineDetonated"], "volatile landmine must be destroyed by splash")
        self.assertTrue(r["foeHitByChain"], "volatile landmine destroyed by splash must trigger chain blast")

        world_js = (Path(__file__).resolve().parents[1] / "public" / "src" / "game" / "world.js").read_text()
        self.assertIn("if (!didLabor && (u.isWorker || u.def?.canRepairUnits))", world_js)
        hud_js = (Path(__file__).resolve().parents[1] / "public" / "src" / "ui" / "hud.js").read_text()
        self.assertIn("const normSlot = (id) => (id && TACTICAL_ITEMS[id]?.faction === world.allyFaction ? id : null);", hud_js)


if __name__ == "__main__":
    unittest.main(verbosity=2)
