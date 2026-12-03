// Fast Headless macOS jsc Gym & Self-Play Environment for Savage DRX BC / RL Policy Training
// Exposes reset(config) -> obs[24], step(action) -> { obs, reward, done, info } at 1/83s physics.
// Run directly via:
//   /System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc -m tools/savage_gym.mjs -- '{"episodes":3,"maxSteps":200}'

import {
  FACTIONS,
  WEAPON_DEFS,
  PHYSICS_PARAMS,
  applyOfficialParamsJson,
  applyOfficialMapJson,
} from '../public/src/config.js';
import { GameWorld } from '../public/src/game/world.js';
import { AIController } from '../public/src/game/ai.js';
import { clamp, wrapAngle } from '../public/src/math.js';

export const SIM_DT = 1.0 / 83.0;

const CLASS_TO_IDX = {
  nomad: 0,
  savage: 1,
  chaplain: 2,
  legionnaire: 3,
  ballista: 4,
  catapult: 5,
  human_worker: 6,
  scavenger: 7,
  stalker: 8,
  summoner: 9,
  predator: 10,
  behemoth: 11,
  beast_worker: 12,
};

let _hydrated = false;
function ensureAssetsHydrated(rootDir) {
  if (_hydrated) return;
  try {
    const params = JSON.parse(read(`${rootDir}/public/assets/params.json`));
    applyOfficialParamsJson(params);
  } catch (_) {}
  try {
    const eden2 = JSON.parse(read(`${rootDir}/public/assets/maps/eden2.json`));
    applyOfficialMapJson('eden2', eden2);
  } catch (_) {}
  _hydrated = true;
}

const NOOP_SFX = {
  lastFootstepSurface: 'earth',
  unitJumpHistory: [],
  play() {},
  playAt() {},
  playUnitJump() { return {}; },
  playUnitJumpAt() { return {}; },
  playFootstep(s) { this.lastFootstepSurface = s; return s; },
  setWaterProximity() {},
};

export class SavageGymEnv {
  constructor(opts = {}) {
    this.rootDir = opts.rootDir || '.';
    ensureAssetsHydrated(this.rootDir);
    this.frameSkip = Math.max(1, Number(opts.frameSkip || 4));
    this.maxSteps = Math.max(20, Number(opts.maxSteps || 300));
    this.mode = opts.mode || 'warrior'; // 'warrior' | 'selfplay' | 'commander'
    this.world = null;
    this.ai = null;
    this.stepCount = 0;
    this.prevState = null;
  }

  reset(cfg = {}) {
    const mapId = cfg.mapId || 'eden2';
    const faction = cfg.faction || 'human';
    const gameMode = cfg.gameMode || 'duel';
    const teamSize = Number(cfg.teamSize || (gameMode === 'duel' ? 1 : 3));
    const difficulty = cfg.difficulty || 'veteran';

    this.world = new GameWorld(
      { mapId, faction, gameMode, teamSize, difficulty },
      NOOP_SFX
    );
    this.world.autoCommander = this.mode !== 'commander';
    this.ai = new AIController(this.world);
    this.stepCount = 0;

    // For self-play, also control the first enemy warrior directly
    this.opponent =
      this.mode === 'selfplay'
        ? this.world.units.find((u) => u.team === 'enemy' && !u.isWorker && !u.dead) || null
        : null;
    if (this.opponent) {
      this.opponent.isRemotePeer = true; // Prevent AIController from overriding self-play opponent
    }

    this.prevState = this._snapshotMetrics(this.world.player);
    return this.getObs(this.world.player);
  }

  _snapshotMetrics(u) {
    if (!u) return { hp: 0, gold: 0, kills: 0, deaths: 0, bldgDmg: 0 };
    return {
      hp: u.hp || 0,
      maxHp: u.maxHp || 250,
      gold: u.personalGold || 0,
      kills: u.kills || 0,
      deaths: u.deaths || 0,
      bldgDmg: u.bldgDamageDealt || 0,
    };
  }

  getObs(u) {
    const w = this.world;
    if (!w || !u) return new Array(24).fill(0);
    const wh = Math.max(40, w.worldHalf || 160);
    let neDx = 0;
    let neDz = 0;
    let neDist = 80;
    let neHpNorm = 0;
    let naDist = 80;
    for (const o of w.units) {
      if (o === u || o.dead || o.inCommanderSeat) continue;
      const d = Math.hypot(o.x - u.x, o.z - u.z);
      if (o.team !== u.team) {
        if (d < neDist) {
          neDist = d;
          neDx = o.x - u.x;
          neDz = o.z - u.z;
          neHpNorm = clamp((o.hp || 0) / Math.max(1, o.maxHp || 250), 0, 1);
        }
      } else if (d < naDist) {
        naDist = d;
      }
    }
    let nbDist = 120;
    for (const b of w.buildings) {
      if (b.hp <= 0) continue;
      const d = Math.hypot(b.x - u.x, b.z - u.z);
      if (d < nbDist) nbDist = d;
    }
    const tm = w.teams[u.team] || w.teams.ally;
    const clsIdx = CLASS_TO_IDX[u.classId] ?? (u.faction === 'beast' ? 7 : 0);

    return [
      clamp(u.x / wh, -1.5, 1.5),
      clamp((u.y || 0) / 40, -1, 2),
      clamp(u.z / wh, -1.5, 1.5),
      clamp((u.vx || u.airVx || 0) / 18, -2, 2),
      clamp((u.vy || 0) / 18, -2, 2),
      clamp((u.vz || u.airVz || 0) / 18, -2, 2),
      Math.sin(u.yaw || 0),
      Math.cos(u.yaw || 0),
      clamp((u.pitch || 0) / 1.5, -1, 1),
      clamp((u.hp || 0) / Math.max(1, u.maxHp || 250), 0, 1),
      clamp((u.stamina || 0) / Math.max(1, u.maxStamina || 100), 0, 1),
      clamp((u.personalGold || 0) / 5000, 0, 3),
      clamp((u.activeSlot || 1) / 5, 0.2, 1),
      u.onGround ? 1 : 0,
      u.faction === 'beast' ? 1 : 0,
      clsIdx / 12,
      clamp(neDx / 40, -2, 2),
      clamp(neDz / 40, -2, 2),
      clamp(neDist / 80, 0, 1),
      neHpNorm,
      clamp(naDist / 80, 0, 1),
      clamp(nbDist / 120, 0, 1),
      clamp((tm?.gold || 0) / 10000, 0, 3),
      clamp((tm?.redstone || 0) / 5000, 0, 3),
    ];
  }

  _applyWarriorAction(u, act) {
    if (!u || u.dead || !act) return;
    const w = this.world;
    const isArr = Array.isArray(act);
    const fwd = isArr ? clamp(Number(act[0] || 0), -1, 1) : clamp(Number(act.fwd || 0), -1, 1);
    const strafe = isArr ? clamp(Number(act[1] || 0), -1, 1) : clamp(Number(act.strafe || 0), -1, 1);
    const yawDelta = isArr ? clamp(Number(act[2] || 0), -1.5, 1.5) : clamp(Number(act.yawDelta || 0), -1.5, 1.5);
    const pitchDelta = isArr ? clamp(Number(act[3] || 0), -1.0, 1.0) : clamp(Number(act.pitchDelta || 0), -1.0, 1.0);
    const sprint = isArr ? Number(act[4] || 0) > 0.5 : Boolean(act.sprint);
    const jump = isArr ? Number(act[5] || 0) > 0.5 : Boolean(act.jump);
    const leap = isArr ? Number(act[6] || 0) > 0.5 : Boolean(act.leap);
    const block = isArr ? Number(act[7] || 0) > 0.5 : Boolean(act.block);
    const meleeSwing = isArr ? Number(act[8] || 0) > 0.5 : Boolean(act.meleeSwing);
    const meleeCancel = isArr ? Number(act[9] || 0) > 0.5 : Boolean(act.meleeCancel);
    const rangedRelease = isArr ? Number(act[11] || 0) > 0.5 : Boolean(act.rangedRelease);
    const slot = isArr ? Math.round(clamp(Number(act[12] || 1), 1, 5)) : Math.round(clamp(Number(act.activeSlot || 1), 1, 5));
    const useItem = isArr ? Number(act[13] || 0) > 0.5 : Boolean(act.useItem);

    u.yaw = wrapAngle((u.yaw || 0) + yawDelta);
    u.pitch = clamp((u.pitch || 0) + pitchDelta, -1.35, 1.35);
    u.activeSlot = slot;
    u.blocking = Boolean(block && u.faction === 'human' && !u.def?.isSiege);

    const sinY = Math.sin(u.yaw);
    const cosY = Math.cos(u.yaw);
    const wx = sinY * fwd - cosY * strafe;
    const wz = cosY * fwd + sinY * strafe;
    const wlen = Math.hypot(wx, wz);

    if (leap && u.faction === 'beast') {
      w.triggerLeap(u, wlen > 0.01 ? wx / wlen : sinY, wlen > 0.01 ? wz / wlen : cosY);
    } else if (jump) {
      w.triggerUnitJump(u, wlen > 0.01 ? wx / wlen : 0, wlen > 0.01 ? wz / wlen : 0);
    }
    if (meleeSwing) w.swingMelee(u, { timed: true });
    if (meleeCancel && typeof w.cancelComboRecovery === 'function') w.cancelComboRecovery(u);
    if (rangedRelease) {
      const cosP = Math.cos(u.pitch);
      w.fireRanged(u, Math.sin(u.yaw) * cosP, Math.sin(u.pitch), Math.cos(u.yaw) * cosP);
    }
    if (useItem) {
      if (slot === 3) w.useSlot3Kit(u);
      else if (slot === 4) w.useSlot4Item(u);
      else if (slot === 5) w.useSlot5Item(u);
    }
    return { fwd, strafe, sprint, wx, wz, wlen };
  }

  _stepMoveTick(u, mv, dt) {
    if (!u || u.dead || !mv) return;
    if (mv.wlen > 0.01 && !u.blocking) {
      const nx = mv.wx / mv.wlen;
      const nz = mv.wz / mv.wlen;
      u.moveDirX = nx;
      u.moveDirZ = nz;
      u.isMoving = true;
      u.sprinting = Boolean(mv.sprint && mv.fwd > 0 && u.onGround && !u.sprintExhausted && u.stamina > 0.5);
      let mult = 1.0;
      if (mv.fwd < 0) mult *= PHYSICS_PARAMS.p_backwardsSpeed;
      else if (mv.fwd === 0 && mv.strafe !== 0) mult *= PHYSICS_PARAMS.p_strafeSpeed;
      else if (u.sprinting) mult *= PHYSICS_PARAMS.p_sprintSpeed;
      if (u.activeSwing || u.meleeCooldown > 0.08) mult *= PHYSICS_PARAMS.p_attackingSpeed;
      if (u.activeSlot === 2 && u.equippedWeapon) mult *= u.equippedWeapon.speedPenalty || 0.9;
      if (this.world.mapDef.hasWater && u.y < this.world.mapDef.waterLevel + 0.15) {
        mult *= PHYSICS_PARAMS.p_waterspeed;
      }
      this.world.applyPlayerLocomotionStep(u, nx, nz, (u.speed || 7.35) * mult, dt);
    } else {
      u.isMoving = false;
      u.sprinting = false;
      u.moveDirX = 0;
      u.moveDirZ = 0;
    }
  }

  step(action, oppAction = null) {
    const p = this.world.player;
    const mvP = this._applyWarriorAction(p, action);
    const mvO = this.opponent && oppAction ? this._applyWarriorAction(this.opponent, oppAction) : null;

    for (let i = 0; i < this.frameSkip; i++) {
      this._stepMoveTick(p, mvP, SIM_DT);
      if (this.opponent && mvO) this._stepMoveTick(this.opponent, mvO, SIM_DT);
      this.ai.update(SIM_DT);
      this.world.update(SIM_DT);
    }
    this.stepCount += 1;

    const cur = this._snapshotMetrics(p);
    const prev = this.prevState || cur;
    let reward = 0;
    reward += (cur.hp - prev.hp) / Math.max(1, cur.maxHp || 250);
    reward += clamp((cur.gold - prev.gold) / 250, 0, 3.0);
    reward += (cur.kills - prev.kills) * 2.5;
    reward -= (cur.deaths - prev.deaths) * 2.0;
    reward += clamp((cur.bldgDmg - prev.bldgDmg) / 500, 0, 1.5);
    this.prevState = cur;

    const done = Boolean(
      this.stepCount >= this.maxSteps || this.world.matchOver || (p && p.dead)
    );
    return {
      obs: this.getObs(p),
      oppObs: this.opponent ? this.getObs(this.opponent) : null,
      reward: Number(reward.toFixed(4)),
      done,
      info: {
        step: this.stepCount,
        simTime: Number(this.world.time.toFixed(3)),
        hp: p ? p.hp : 0,
        kills: p ? p.kills : 0,
        gold: p ? p.personalGold : 0,
      },
    };
  }
}

// Optional CLI rollout / benchmark mode when invoked directly via macOS jsc
if (typeof arguments !== 'undefined' && Array.isArray(arguments) && arguments.length > 0) {
  let cfg = {};
  try {
    cfg = JSON.parse(arguments[0]);
  } catch (_) {}
  const env = new SavageGymEnv({
    rootDir: cfg.rootDir || '.',
    frameSkip: cfg.frameSkip || 4,
    maxSteps: cfg.maxSteps || 250,
    mode: cfg.mode || 'selfplay',
  });
  const weights = cfg.policyWeights || null; // optional [actionDim x (obsDim+1)] linear BC policy
  const episodes = Math.max(1, Number(cfg.episodes || 3));

  function evalPolicy(obs) {
    if (weights && Array.isArray(weights)) {
      const out = new Array(weights.length).fill(0);
      for (let a = 0; a < weights.length; a++) {
        const row = weights[a];
        let s = row[row.length - 1] || 0;
        for (let j = 0; j < obs.length && j < row.length - 1; j++) {
          s += row[j] * obs[j];
        }
        out[a] = s;
      }
      out[0] = clamp(out[0], -1, 1);
      out[1] = clamp(out[1], -1, 1);
      out[2] = clamp(out[2], -0.45, 0.45);
      out[3] = clamp(out[3], -0.25, 0.25);
      out[12] = Math.round(clamp(out[12] || 1, 1, 5));
      return out;
    }
    // Simple reactive heuristic sparring baseline (turn toward nearest enemy, close distance, swing)
    const dx = obs[16] * 40;
    const dz = obs[17] * 40;
    const dist = obs[18] * 80;
    const curYaw = Math.atan2(obs[6], obs[7]);
    const targetYaw = Math.atan2(dx, dz);
    const dyaw = clamp(wrapAngle(targetYaw - curYaw), -0.35, 0.35);
    return [
      dist > 1.8 ? 1.0 : 0.0,
      dist < 3.0 ? 0.5 : 0.0,
      dyaw,
      0.0,
      dist > 6.0 ? 1.0 : 0.0,
      0.0,
      obs[14] > 0.5 && dist > 4.0 && dist < 9.0 ? 1.0 : 0.0,
      obs[14] < 0.5 && dist < 2.2 && Math.sin(env.stepCount * 0.4) > 0.6 ? 1.0 : 0.0,
      dist < 2.8 ? 1.0 : 0.0,
      0.0,
      0.0,
      dist > 8.0 ? 1.0 : 0.0,
      dist > 8.0 ? 2 : 1,
      0.0,
    ];
  }

  const t0 = Date.now();
  let totalEnvSteps = 0;
  let totalSimTicks = 0;
  const epSummaries = [];
  for (let e = 0; e < episodes; e++) {
    let obs = env.reset({
      mapId: cfg.mapId || 'eden2',
      faction: e % 2 === 0 ? 'human' : 'beast',
      gameMode: cfg.gameMode || 'duel',
    });
    let oppObs = env.opponent ? env.getObs(env.opponent) : null;
    let ret = 0;
    let done = false;
    let info = {};
    while (!done) {
      const act = evalPolicy(obs);
      const oppAct = oppObs ? evalPolicy(oppObs) : null;
      const stepRes = env.step(act, oppAct);
      obs = stepRes.obs;
      oppObs = stepRes.oppObs;
      ret += stepRes.reward;
      done = stepRes.done;
      info = stepRes.info;
      totalEnvSteps += 1;
      totalSimTicks += env.frameSkip;
    }
    epSummaries.push({ episode: e, steps: info.step, return: Number(ret.toFixed(3)), hp: info.hp, kills: info.kills });
  }
  const elapsedSec = Math.max(0.001, (Date.now() - t0) / 1000);
  print(
    'GYM_JSON:' +
      JSON.stringify({
        episodes,
        totalEnvSteps,
        totalSimTicks,
        elapsedSec: Number(elapsedSec.toFixed(3)),
        envStepsPerSec: Math.round(totalEnvSteps / elapsedSec),
        simTicksPerSec: Math.round(totalSimTicks / elapsedSec),
        usedPolicyWeights: Boolean(weights),
        epSummaries,
      })
  );
}
