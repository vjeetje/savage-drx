// Authentic Savage XR / DRX AI:
// Full Tier I-III Build Order, Worker Power-Mining, Early Monkit Gold-Farming & Asymmetric Melee Bots

import { FACTIONS, ECONOMY_PARAMS } from '../config.js';
import { dist2D, clamp } from '../math.js';
import { pointToBuildingOBBDist2D } from './nav.js';

export class AIController {
  constructor(world) {
    this.world = world;
    this.difficulty = world?.difficulty || 'veteran';
    this.cmdTimerAlly = 0.6;
    this.cmdTimerEnemy = 0.4;
  }

  update(dt) {
    const w = this.world;
    this.difficulty = w.difficulty || 'veteran';
    const inDuel = Boolean(w.duelState?.active || w.endgameDuel?.active);
    if (w.matchOver && !w.endgameDuel?.active) return;
    if (w.drxRemoteActive) return; // External DRX server governs live gameplay, units, and bot simulations

    if (!inDuel && w.gameMode !== 'duel') {
      if (w.autoCommander) {
        this.cmdTimerAlly -= dt;
        if (this.cmdTimerAlly <= 0) {
          this.cmdTimerAlly = 1.5;
          this._runCommanderAI('ally');
        }
      }

      this.cmdTimerEnemy -= dt;
      if (this.cmdTimerEnemy <= 0) {
        this.cmdTimerEnemy = w.difficulty === 'savage' ? 1.0 : 1.45;
        this._runCommanderAI('enemy');
      }
    }

    for (const u of w.units) {
      if (
        u.dead ||
        u.isWorker ||
        (u.isPlayer && !u.aiControlledDuel) ||
        u.isRemotePeer ||
        u.duelSpectating
      ) {
        continue;
      }
      this._updateWarriorBot(u, dt);
    }
  }

  _runCommanderAI(teamKey) {
    const w = this.world;
    const t = w.teams[teamKey];
    if (!t.hq || t.hq.hp <= 0) return;

    // 1. Direct Workers to construct foundations or balance Gold & Redstone mines
    const workers = w.units.filter((u) => u.team === teamKey && u.isWorker && !u.dead);
    const unbuilt = w.buildings.find(
      (b) => b.team === teamKey && b.hp > 0 && (!b.built || b.hp < b.maxHp * 0.72)
    );

    let goldHarvesters = 0;
    let redHarvesters = 0;
    for (const wk of workers) {
      if (wk.order.type === 'harvest') {
        const m = w.mines.find((x) => x.id === wk.order.mineId);
        if (m?.type === 'redstone') redHarvesters++;
        else goldHarvesters++;
      }
    }

    for (const wk of workers) {
      if (wk.order.type !== 'idle') continue;
      if (unbuilt) {
        wk.order = { type: 'build', targetId: unbuilt.id };
        continue;
      }
      const wantType = redHarvesters < goldHarvesters ? 'redstone' : 'gold';
      const mine = this._findBestMine(t.baseX, t.baseZ, wantType);
      if (mine) {
        wk.order = { type: 'harvest', mineId: mine.id };
        if (mine.type === 'redstone') redHarvesters++;
        else goldHarvesters++;
      }
    }

    const wkCfg = ECONOMY_PARAMS.worker;
    const targetWorkers = Math.min(6, wkCfg.maxPopulation || 10);
    if (workers.length < targetWorkers && t.redstone >= wkCfg.costStone && t.gold >= wkCfg.costGold) {
      w.trainWorkerCmd(teamKey);
    }

    // 2. Full Tier I -> Tier II (750R) -> Tier III (1500R) Savage XR/DRX Build Order!
    const activeFoundations = w.buildings.filter(
      (b) => b.team === teamKey && b.hp > 0 && !b.built
    ).length;

    if (activeFoundations < 2) {
      const isHuman = t.faction === 'human';
      const bPrimary = isHuman ? 'armory' : 'nexus';
      const bSpawn = isHuman ? 'garrison' : 'sublair';
      const bSupport = isHuman ? 'monastery' : 'sanctuary';
      const bTech = isHuman ? 'lab' : 'arcana';
      const bFactory = isHuman ? 'magnetic_factory' : 'strata_shrine';
      const bFactory2 = isHuman ? 'chemical_factory' : 'fire_shrine';
      const bSiege = isHuman ? 'siege' : 'den';
      const bTower = isHuman ? 'tower' : 'spire';

      const towerCount = w.buildings.filter(
        (b) => b.team === teamKey && b.defId === bTower && b.hp > 0
      ).length;

      if (!this._hasAnyBuilding(teamKey, bPrimary)) {
        this._tryAutoPlace(teamKey, bPrimary, 16, 26, false);
      } else if (!this._hasAnyBuilding(teamKey, bSpawn)) {
        this._tryAutoPlace(teamKey, bSpawn, 24, 42, true);
      } else if (towerCount < 1) {
        this._tryAutoPlace(teamKey, bTower, 20, 32, true);
      } else if (!this._hasAnyBuilding(teamKey, bSupport)) {
        this._tryAutoPlace(teamKey, bSupport, 18, 30, false);
      } else if (!this._hasAnyBuilding(teamKey, bTech)) {
        this._tryAutoPlace(teamKey, bTech, 16, 28, false);
      } else if (t.tier < 2 && !t.hqUpgrade && t.redstone >= (ECONOMY_PARAMS.hqTierStoneCost[1] || 750)) {
        w.purchaseTech(teamKey, 'hq_tier');
      } else if (!this._hasAnyBuilding(teamKey, bFactory)) {
        this._tryAutoPlace(teamKey, bFactory, 18, 32, false);
      } else if (t.tier >= 2 && !this._hasAnyBuilding(teamKey, bSiege)) {
        this._tryAutoPlace(teamKey, bSiege, 20, 34, true);
      } else if (towerCount < 2) {
        this._tryAutoPlace(teamKey, bTower, 24, 38, true);
      } else if (t.tier >= 2 && !this._hasAnyBuilding(teamKey, bFactory2)) {
        this._tryAutoPlace(teamKey, bFactory2, 18, 34, false);
      } else if (t.tier < 3 && !t.hqUpgrade && t.redstone >= (ECONOMY_PARAMS.hqTierStoneCost[2] || 1500)) {
        w.purchaseTech(teamKey, 'hq_tier');
      } else {
        for (const techId of ['melee_tech', 'ranged_tech', 'armor_tech']) {
          if (w.purchaseTech(teamKey, techId)) break;
        }
      }
    }

    // 3. Tactical Commander Powers
    if (t.mana >= 38) {
      const allies = w.units.filter((u) => u.team === teamKey && !u.isWorker && !u.dead);
      const wounded = allies.find((u) => u.hp < u.maxHp * 0.55);
      if (wounded) {
        w.castCommanderPower(teamKey, 'heal', wounded.x, wounded.z);
      } else {
        const fighter = allies.find(
          (u) => u.buffFury <= 0 && w._findNearestEnemyUnit(teamKey, u.x, u.z, 18) !== null
        );
        if (fighter && t.mana >= 45) {
          w.castCommanderPower(teamKey, 'fury', fighter.x, fighter.z);
        }
      }
    }
  }

  _hasAnyBuilding(teamKey, defId) {
    return this.world.buildings.some((b) => b.team === teamKey && b.defId === defId && b.hp > 0);
  }

  _findBestMine(bx, bz, preferredType) {
    let best = null;
    let bestScore = Infinity;
    for (const m of this.world.mines) {
      if (m.amount <= 0) continue;
      const d = dist2D(bx, bz, m.x, m.z);
      const penalty = m.type === preferredType ? 0 : 60;
      if (d + penalty < bestScore) {
        bestScore = d + penalty;
        best = m;
      }
    }
    return best;
  }

  _tryAutoPlace(teamKey, defId, minR, maxR, towardCenter) {
    const w = this.world;
    const t = w.teams[teamKey];
    const f = FACTIONS[t.faction];
    const bDef = f.buildings.find((b) => b.id === defId);
    if (!bDef || t.gold < bDef.gold || t.redstone < bDef.redstone) return false;

    const lim = (w.worldHalf || 160) - 18;
    const baseAngle = Math.atan2(-t.baseZ, -t.baseX);
    for (let attempt = 0; attempt < 36; attempt++) {
      const spread = towardCenter ? (Math.random() - 0.5) * 1.6 : Math.random() * Math.PI * 2;
      const ang = baseAngle + spread;
      const dist = minR + Math.random() * (maxR - minR);
      const px = clamp(t.baseX + Math.cos(ang) * dist, -lim, lim);
      const pz = clamp(t.baseZ + Math.sin(ang) * dist, -lim, lim);
      if (w.placeBuilding(teamKey, defId, px, pz)) return true;
    }
    return false;
  }

  _updateWarriorBot(u, dt) {
    const w = this.world;
    u.isMoving = false;
    u.sprinting = false;
    if ((u.aiParryHold || 0) > 0) {
      u.aiParryHold = Math.max(0, u.aiParryHold - dt);
    }
    if (u.stunTimer > 0 || u.interruptWindup > 0) {
      u.blocking = false;
      u.aiParryHold = 0;
      return;
    }

    const canBotSprint =
      u.def?.canSprint !== false && u.maxStamina > 0 && u.stamina > u.maxStamina * 0.45;

    if (u.hp < u.maxHp * 0.55 && u.kitCooldown <= 0) {
      w.useSlot3Kit(u);
    }

    if (u.order.type === 'move') {
      u.blocking = false;
      u.sprinting = canBotSprint;
      if (w._steerTowards(u, u.order.x, u.order.z, 2.2, dt)) u.order = { type: 'auto' };
      return;
    }

    // Chaplain / Summoner healer priority
    if (u.def.isHealer && u.rangedCooldown <= 0) {
      const hurtAlly = w.units.find(
        (a) =>
          !a.dead &&
          a.team === u.team &&
          a.id !== u.id &&
          a.hp < a.maxHp * 0.84 &&
          dist2D(u.x, u.z, a.x, a.z) < 26
      );
      if (hurtAlly) {
        const dx = hurtAlly.x - u.x;
        const dy = hurtAlly.y + 1.2 - (u.y + 1.4);
        const dz = hurtAlly.z - u.z;
        u.yaw = Math.atan2(dx, dz);
        w.fireRanged(u, dx, dy, dz);
      }
    }

    // 1. Engage nearby enemy warriors (Authentic Savage XR / DRX Duel AI!)
    const enemyUnit = w._findNearestEnemyUnit(u.team, u.x, u.z, 42);
    if (enemyUnit && !u.def.isSiege) {
      const d = dist2D(u.x, u.z, enemyUnit.x, enemyUnit.z);
      const dx = enemyUnit.x - u.x;
      const dz = enemyUnit.z - u.z;
      const baseYaw = Math.atan2(dx, dz);
      const meleeReach = u.def.melee.range + Math.max(0.25, (enemyUnit.radius || 0.30) * 0.85);

      // Fair Human-Like Pacing when fighting a real human player (REQ-050 Item 1):
      // Prevents frame-perfect aimbot, instant parry-locks, combo-chaining & multi-bot dogpiling!
      // Preserves 100% of AI-vs-AI (bot vs bot & aiControlledDuel) skill simulation!
      const isHumanPlayerTarget = Boolean(enemyUnit.isPlayer && !enemyUnit.aiControlledDuel);
      if (isHumanPlayerTarget) {
        if ((u.aiHumanSwingPause || 0) > 0) {
          u.aiHumanSwingPause = Math.max(0, u.aiHumanSwingPause - dt);
        }
        if (u._aiLastHumanTargetId !== enemyUnit.id) {
          u._aiLastHumanTargetId = enemyUnit.id;
          u.aiHumanReactionTimer =
            this.difficulty === 'easy' || this.difficulty === 'novice'
              ? 0.52
              : this.difficulty === 'hard' || this.difficulty === 'savage'
                ? 0.28
                : 0.42;
        }
        if ((u.aiHumanReactionTimer || 0) > 0) {
          u.aiHumanReactionTimer = Math.max(0, u.aiHumanReactionTimer - dt);
          u.yaw = baseYaw;
          return;
        }

        // Anti-dogpile: at most 1 AI warrior actively presses melee against the human player at a time!
        let closerAttackerExists = false;
        for (const other of w.units) {
          if (
            other.id === u.id ||
            other.dead ||
            other.team !== u.team ||
            other.isWorker ||
            other.def?.isSiege
          ) {
            continue;
          }
          const od = dist2D(other.x, other.z, enemyUnit.x, enemyUnit.z);
          if (od < meleeReach + 3.2 && (od + 0.35 < d || (Math.abs(od - d) <= 0.35 && other.id < u.id))) {
            closerAttackerExists = true;
            break;
          }
        }
        if (closerAttackerExists && d <= 8.5) {
          u.blocking = false;
          u.yaw = baseYaw;
          const orbitSign = u.id % 2 === 0 ? 1 : -1;
          const orbitAng = baseYaw + Math.PI + orbitSign * 0.65;
          const ox = enemyUnit.x + Math.sin(orbitAng) * 6.8;
          const oz = enemyUnit.z + Math.cos(orbitAng) * 6.8;
          w._steerTowards(u, ox, oz, 0.8, dt);
          return;
        }
      } else {
        u._aiLastHumanTargetId = null;
      }

      // 1. Engage nearby enemy warriors (Authentic Savage XR / DRX Skill-Based Duel AI!)
      const skill = isHumanPlayerTarget ? 'novice' : u.duelSkill || 'veteran';
      const isNovice = skill === 'novice';
      const isMaster = !isHumanPlayerTarget && skill === 'master';
      if (!isNovice || !u.activeSwing) {
        u.yaw = baseYaw;
      }

      // When a skilled Beast flank-leaps behind an opponent in close quarters, brake upon reaching their rear backstab sweet-spot!
      if (!isNovice && u.faction === 'beast' && (u.leapTimer || 0) > 0) {
        const tfx = Math.sin(enemyUnit.yaw);
        const tfz = Math.cos(enemyUnit.yaw);
        const rearDot = (-(enemyUnit.x - u.x) * tfx + -(enemyUnit.z - u.z) * tfz) / (d || 1);
        if (rearDot < -0.2 && d >= 1.5 && d <= meleeReach) {
          u.leapVx *= 0.2;
          u.leapVz *= 0.2;
          u.yaw = baseYaw;
          w.swingMelee(u, { timed: true });
        }
      }

      // Recovering from parried blockStun: drop block and back-strafe out of punish range
      if ((u.blockStunTimer || 0) > 0) {
        u.blocking = false;
        u.aiParryHold = 0;
        if (!isNovice) {
          const strafeSign = u.id % 2 === 0 ? 1 : -1;
          const rx = u.x - Math.sin(baseYaw) * 3.5 + Math.cos(baseYaw) * 3.0 * strafeSign;
          const rz = u.z - Math.cos(baseYaw) * 3.5 - Math.sin(baseYaw) * 3.0 * strafeSign;
          w._steerTowards(u, rx, rz, 0.4, dt);
        }
        return;
      }

      // Stalker / Beast duel burst: pop Rabid Adrenaline (1.5x alt_melee speed!) before clashing
      if (
        !isNovice &&
        u.classId === 'stalker' &&
        d < 9.5 &&
        u.kitCooldown <= 0 &&
        (u.buffSwift || 0) <= 0
      ) {
        w.useSlot3Kit(u);
      }

      // Authentic Savage XR 3-Swing + Block-Cancel (Human) / Leap-Cancel (Beast) Rhythm:
      // Skilled duelists cancel recovery right after the penultimate swing's impact window (before committing to the
      // 4th-swing max-combo exhaustion penalty) so their combo resets to swing 1 (melee_1) with only 120ms delay!
      if (
        !isNovice &&
        u.activeSwing &&
        u.activeSwing.maxSwings >= 3 &&
        u.activeSwing.swingIndex === u.activeSwing.maxSwings - 1 &&
        u.activeSwing.elapsedMs >= u.activeSwing.impactEndMs + 12
      ) {
        if (w.canUnitRaiseBlock(u)) {
          u.blocking = true;
          w.cancelComboRecovery(u);
          u.aiParryHold = 0.04;
          return;
        }
        if (u.faction === 'beast') {
          if (u.leapCooldown <= 0 && !u.hasLeapedInAir && u.stamina >= 32) {
            const behindX = enemyUnit.x - Math.sin(enemyUnit.yaw) * 2.2 - u.x;
            const behindZ = enemyUnit.z - Math.cos(enemyUnit.yaw) * 2.2 - u.z;
            u.yaw = Math.atan2(behindX, behindZ);
            w.triggerLeap(u, behindX, behindZ);
          } else {
            w.cancelComboRecovery(u);
          }
          return;
        }
      }

      // Human Duelist Reactive 600ms Timed Parry: raise shield right as enemy enters wind-up/impact!
      const canRaiseShield = w.canUnitRaiseBlock(u);
      const foeTimeToImpact = enemyUnit.activeSwing
        ? enemyUnit.activeSwing.impactStartMs - enemyUnit.activeSwing.elapsedMs
        : 9999;
      const myTimeToImpact = u.activeSwing
        ? u.activeSwing.impactStartMs - u.activeSwing.elapsedMs
        : 9999;
      const foeSwinging =
        enemyUnit.activeSwing &&
        enemyUnit.activeSwing.elapsedMs >=
          Math.max(0, enemyUnit.activeSwing.impactStartMs - (isMaster ? 150 : 90)) &&
        enemyUnit.activeSwing.elapsedMs <= enemyUnit.activeSwing.impactEndMs;
      if (
        !isNovice &&
        canRaiseShield &&
        d <= meleeReach + 1.45 &&
        foeSwinging &&
        u.stamina > (isMaster ? 8 : 16)
      ) {
        if (
          isMaster &&
          u.activeSwing &&
          u.activeSwing.elapsedMs < u.activeSwing.impactStartMs &&
          foeTimeToImpact <= myTimeToImpact + 35
        ) {
          w.cancelComboRecovery(u);
        }
        if (!u.activeSwing) {
          u.aiParryHold = Math.max(u.aiParryHold || 0, 0.22);
        }
      }

      // Master Beast Evasive Backstep / Flank-Behind when enemy swings in close quarters!
      if (
        isMaster &&
        u.faction === 'beast' &&
        foeSwinging &&
        d <= meleeReach + 0.9
      ) {
        const behindX = enemyUnit.x - Math.sin(enemyUnit.yaw) * 1.85;
        const behindZ = enemyUnit.z - Math.cos(enemyUnit.yaw) * 1.85;
        if (u.leapCooldown <= 0 && !u.hasLeapedInAir && u.stamina >= 32) {
          w.triggerLeap(u, behindX - u.x, behindZ - u.z);
        } else {
          u.sprinting = canBotSprint;
          const bAng = enemyUnit.yaw + Math.PI;
          u.x = enemyUnit.x + Math.sin(bAng) * 1.82;
          u.z = enemyUnit.z + Math.cos(bAng) * 1.82;
        }
        u.yaw = Math.atan2(enemyUnit.x - u.x, enemyUnit.z - u.z);
        w.swingMelee(u, { timed: true });
        return;
      }

      // Immediately release parry and punish-slash the instant enemy gets block-staggered or combo-exhausted!
      if (
        !isNovice &&
        ((enemyUnit.blockStunTimer || 0) > 0 || (enemyUnit.comboExhaustTimer || 0) > 0.2) &&
        d <= meleeReach + 0.85
      ) {
        u.aiParryHold = 0;
        u.blocking = false;
        if (d > meleeReach * 0.82) {
          u.sprinting = canBotSprint;
          w._steerTowards(u, enemyUnit.x, enemyUnit.z, meleeReach * 0.65, dt);
        }
        if (d <= meleeReach) {
          if (u.activeSwing && u.activeSwing.elapsedMs >= u.activeSwing.flurryMs) {
            w.swingMelee(u, { timed: true });
          } else if (!u.activeSwing) {
            w.swingMelee(u, { timed: true });
          }
        }
        return;
      }

      if (!isNovice && (u.aiParryHold || 0) > 0 && canRaiseShield && u.stamina > 6) {
        u.blocking = true;
        return;
      }

      if (d <= meleeReach) {
        u.activeSlot = 1;
        // Beast Flank-Leap: leap behind a blocking Human's 180-deg shield arc (or dodge a master's swing) for a 1.25x rear backstab!
        if (
          !isNovice &&
          (enemyUnit.blocking || (isMaster && foeSwinging)) &&
          u.faction === 'beast' &&
          u.leapCooldown <= 0 &&
          !u.hasLeapedInAir &&
          u.stamina >= 32
        ) {
          u.blocking = false;
          const behindX = enemyUnit.x - Math.sin(enemyUnit.yaw) * 2.35 - u.x;
          const behindZ = enemyUnit.z - Math.cos(enemyUnit.yaw) * 2.35 - u.z;
          u.yaw = Math.atan2(behindX, behindZ);
          w.triggerLeap(u, behindX, behindZ);
          w.swingMelee(u, { timed: true });
        } else if (!isNovice && enemyUnit.blocking && u.interruptCooldown <= 0 && u.stamina >= 22) {
          u.blocking = false;
          w.triggerInterrupt(u);
        } else if (
          !isNovice &&
          canRaiseShield &&
          u.stamina < 18 &&
          u.hp < u.maxHp * 0.55
        ) {
          u.blocking = true;
        } else {
          u.blocking = false;
          // If mid-leap behind enemy, snap yaw toward enemy's back before striking!
          if (!isNovice && u.faction === 'beast' && (u.leapTimer || 0) > 0) {
            u.yaw = Math.atan2(enemyUnit.x - u.x, enemyUnit.z - u.z);
          }
          if (!isHumanPlayerTarget || (u.aiHumanSwingPause || 0) <= 0) {
            const swung = w.swingMelee(u, { timed: true });
            if (swung && isHumanPlayerTarget) {
              // Human-like pause between swings so a real player has clear windows to block, counter-attack, or disengage
              const pauseSec =
                this.difficulty === 'easy' || this.difficulty === 'novice'
                  ? 1.05
                  : this.difficulty === 'hard' || this.difficulty === 'savage'
                    ? 0.58
                    : 0.78;
              u.aiHumanSwingPause = pauseSec;
              u.comboResetTimer = 0; // Do not chain relentless multi-hit flurry combos on real human players
            }
          }
          // Lateral duel circle-strafe footwork (or rear-circle for Master Beasts) while waiting between swings!
          if (!isNovice && !u.activeSwing && u.meleeCooldown > 0.08) {
            const strafeRad = Math.max(0.95, (u.def.melee.range + (enemyUnit.radius || 0.30)) * 0.55);
            if (isMaster && u.faction === 'beast') {
              const bx = enemyUnit.x - Math.sin(enemyUnit.yaw) * strafeRad;
              const bz = enemyUnit.z - Math.cos(enemyUnit.yaw) * strafeRad;
              w._steerTowards(u, bx, bz, 0.35, dt);
            } else {
              const strafeSign = Math.sin(w.time * 1.9 + u.id) >= 0 ? 1 : -1;
              const sx = enemyUnit.x + Math.cos(baseYaw) * strafeRad * strafeSign;
              const sz = enemyUnit.z - Math.sin(baseYaw) * strafeRad * strafeSign;
              w._steerTowards(u, sx, sz, 0.45, dt);
            }
          }
        }
      } else if (
        !isNovice &&
        d < 17 &&
        u.faction === 'beast' &&
        u.leapCooldown <= 0 &&
        !u.hasLeapedInAir &&
        u.stamina >= 32
      ) {
        u.blocking = false;
        u.activeSlot = 1;
        const leapYaw = enemyUnit.blocking
          ? baseYaw + (u.id % 2 === 0 ? 0.42 : -0.42)
          : baseYaw;
        w.triggerLeap(u, Math.sin(leapYaw), Math.cos(leapYaw));
      } else {
        u.blocking = false;
        const meleeOnly = Boolean(
          (w.duelState?.active && w.duelState.meleeOnly) ||
            (w.endgameDuel?.active && w.endgameDuel.meleeOnly)
        );
        const r = u.equippedWeapon;
        // Authentic Savage XR/DRX Bot Aggression: infantry close directly into melee range instead of getting stuck in ranged standoffs!
        if (!meleeOnly && r && d > 10.5 && d < 36 && u.rangedCooldown <= 0) {
          const leadT = isHumanPlayerTarget ? (d / r.speed) * 0.45 : d / r.speed;
          const targetChestY = enemyUnit.y + (enemyUnit.def?.eyeHeight || 1.25) * 0.55;
          const shooterMuzzleY = u.y + (u.def?.eyeHeight || 1.25) * 0.76;
          const dy = targetChestY - shooterMuzzleY + 0.5 * r.gravity * leadT * leadT;
          let aimDx = dx;
          let aimDz = dz;
          if (isHumanPlayerTarget) {
            const jitter = (Math.sin(w.time * 3.7 + u.id * 1.9) * 0.14) * d;
            aimDx += Math.cos(baseYaw) * jitter;
            aimDz -= Math.sin(baseYaw) * jitter;
          }
          u.activeSlot = 2;
          w.fireRanged(u, aimDx, dy, aimDz);
          if (isHumanPlayerTarget) {
            u.rangedCooldown = Math.max(u.rangedCooldown || 0, 1.65);
          }
        } else if (d <= 10.5) {
          u.activeSlot = 1;
        }
        const minClose = u.radius + enemyUnit.radius + 0.25;
        const inDuel = Boolean(w.duelState?.active || w.endgameDuel?.active);
        const preferDist =
          u.def.isHealer && !inDuel && !meleeOnly ? 8.5 : Math.max(minClose, u.def.melee.range * 0.68);
        if (d > preferDist) {
          u.sprinting = canBotSprint && d > meleeReach + 2.2;
          w._steerTowards(u, enemyUnit.x, enemyUnit.z, preferDist, dt);
        }
      }
      return;
    }

    if (w.duelState?.active || w.endgameDuel?.active) return;

    u.blocking = false;

    // 2. Monkit / Oschore gold-farming (+600g / +200g) when saving Personal Gold for warforms!
    if (u.personalGold < 2500 && !u.def.isSiege) {
      const monkit = w.npcs.find(
        (n) =>
          !n.dead &&
          (n.npcType === 'monkit' || n.npcType === 'oschore') &&
          dist2D(u.x, u.z, n.x, n.z) < 28
      );
      if (monkit) {
        const d = dist2D(u.x, u.z, monkit.x, monkit.z);
        u.yaw = Math.atan2(monkit.x - u.x, monkit.z - u.z);
        if (d <= u.def.melee.range + monkit.radius - 0.1) {
          u.activeSlot = 1;
          w.swingMelee(u, { timed: true });
        } else {
          const stopNpc = Math.max(
            u.radius + monkit.radius + 0.2,
            (u.def.melee.range + monkit.radius) * 0.72
          );
          w._steerTowards(u, monkit.x, monkit.z, stopNpc, dt);
        }
        return;
      }
    }

    // 3. Base Defense, Officer Rally, or Structure Siege (plus Demo Charge sabotage!)
    const t = w.teams[u.team];
    if (t.hq && t.hq.hitFlash > 0 && dist2D(u.x, u.z, t.hq.x, t.hq.z) > 22) {
      w._steerTowards(u, t.hq.x, t.hq.z, 14, dt);
      return;
    }

    if (t.rally.until > w.time && dist2D(u.x, u.z, t.rally.x, t.rally.z) > 16) {
      w._steerTowards(u, t.rally.x, t.rally.z, 10, dt);
      return;
    }

    let targetBldg = null;
    let bestD = Infinity;
    for (const b of w.buildings) {
      if (b.hp <= 0 || b.team === u.team) continue;
      const d = dist2D(u.x, u.z, b.x, b.z);
      if (d < bestD) {
        bestD = d;
        targetBldg = b;
      }
    }

    if (targetBldg) {
      const dx = targetBldg.x - u.x;
      const dz = targetBldg.z - u.z;
      u.yaw = Math.atan2(dx, dz);
      const edgeDist = pointToBuildingOBBDist2D(u.x, u.z, targetBldg);

      const canUseSiegeItem =
        u.itemCooldown <= 0 &&
        (u.tacticalCharges || 0) > 0 &&
        (u.tacticalItemId === 'democharge' ||
          u.tacticalItemId === 'landmine' ||
          u.tacticalItemId === 'beast_fire_trap' ||
          u.tacticalItemId === 'beast_snare' ||
          u.tacticalItemId === 'beast_camo');
      if (edgeDist <= 3.2 && canUseSiegeItem && Math.random() < 0.015) {
        w.useSlot4Item(u);
      } else if (!u.def.isSiege && edgeDist <= u.def.melee.range + 0.25) {
        u.activeSlot = 1;
        w.swingMelee(u, { timed: true });
      } else if ((u.def.isSiege || edgeDist > 12.0) && bestD <= 36 && u.rangedCooldown <= 0 && u.equippedWeapon) {
        const r = u.equippedWeapon;
        const leadT = bestD / r.speed;
        const dy = targetBldg.y + 2.3 - (u.y + 1.5) + 0.5 * r.gravity * leadT * leadT;
        w.fireRanged(u, dx, dy, dz);
      }
      if (u.def.isSiege ? bestD > 28 : edgeDist > u.def.melee.range * 0.72) {
        u.sprinting = canBotSprint && edgeDist > 5.0;
        w._steerTowards(u, targetBldg.x, targetBldg.z, u.def.isSiege ? 28 : Math.max(1.5, targetBldg.radius * 0.6), dt);
      }
    }
  }
}
