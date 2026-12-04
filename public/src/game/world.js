// Authentic Savage 2.0e + XR/DRX Simulation Engine:
// 1:1 Official Parameters (game64.so CVars, discrete per-swing 5R / 30G mining, buildRate/repairRate,
// Silverback movement/sprint/stamina physics, unit/bld/siege pierce, XP tables & NPC bounties)

import {
  FACTIONS,
  WEAPON_DEFS,
  TACTICAL_ITEMS,
  getFactionItems,
  sanitizeItemForFaction,
  NPC_DEFS,
  MAPS,
  TECH_UPGRADES,
  COMMANDER_POWERS,
  OFFICIAL_UPGRADES,
  WORLD_HALF,
  CVARS,
  PHYSICS_PARAMS,
  ECONOMY_PARAMS,
  XP_TABLES,
  TOD_PRESETS,
  ARCHIVE_CODEX,
  STATE_TABLE,
  createWalkSurfaceSampler,
  OFFICIAL_ALWAYS_AVAILABLE,
} from '../config.js';
import { clamp, dist2D, wrapAngle } from '../math.js';
import { resolveBridgeAssetUrl } from '../net/bridgeConfig.js';
import {
  NavSystem,
  getSolidPropRadius,
  getTerrainSlopeInfo,
  isWalkableTerrain,
  getBuildingOBB,
  getBuildingOBBs,
  getMineOBB,
  getMineOBBs,
  getPropOBB,
  getPropOBBs,
  getUnitHitbox3D,
  pointToOBBSignedDist2D,
  pointToBuildingOBBDist2D,
  pointToMineOBBDist2D,
  resolveCircleOBB2D,
  obbsOverlap2D,
  intersectSegmentOBB3D,
  intersectSegmentBuildingOBBs3D,
} from './nav.js';

// Meticulous Silverback / game64.so Character Animation & Combat State Machine (Item 13)
export const ANIM_STATE_DIAGRAM = {
  death: { clip: 'death', priority: 100, loop: false, locksMove: true, transitionsTo: [] },
  wound: { clip: 'wound', priority: 90, loop: false, locksMove: true, transitionsTo: ['idle', 'block', 'melee_1', 'run_fwd'] },
  leap: { clip: 'jump', priority: 84, loop: false, locksMove: false, transitionsTo: ['melee_1', 'run_fwd', 'sprint', 'idle'] },
  interrupt: { clip: 'melee_3', priority: 82, loop: false, locksMove: false, transitionsTo: ['idle', 'melee_1', 'block', 'run_fwd'] },
  melee_combo: { clip: 'melee_1', priority: 78, loop: false, locksMove: false, transitionsTo: ['melee_2', 'melee_3', 'block', 'wound', 'idle', 'run_fwd'] },
  ranged_fire: { clip: 'ranged_fire', priority: 74, loop: false, locksMove: false, transitionsTo: ['ranged_idle', 'run_fwd', 'idle'] },
  labor: { clip: 'construct', priority: 70, loop: true, locksMove: false, transitionsTo: ['idle', 'walk_bag', 'run_fwd'] },
  block: { clip: 'block', priority: 66, loop: true, locksMove: true, transitionsTo: ['wound', 'melee_1', 'idle', 'run_fwd'] },
  jump: { clip: 'jump', priority: 58, loop: false, locksMove: false, transitionsTo: ['sprint', 'run_fwd', 'idle', 'melee_1'] },
  sprint: { clip: 'sprint', priority: 46, loop: true, locksMove: false, transitionsTo: ['jump', 'leap', 'melee_1', 'block', 'run_fwd', 'idle'] },
  strafe_left: { clip: 'strafe_left', priority: 42, loop: true, locksMove: false, transitionsTo: ['melee_1', 'block', 'jump', 'run_fwd', 'idle'] },
  strafe_right: { clip: 'strafe_right', priority: 42, loop: true, locksMove: false, transitionsTo: ['melee_1', 'block', 'jump', 'run_fwd', 'idle'] },
  run_back: { clip: 'run_back', priority: 40, loop: true, locksMove: false, transitionsTo: ['block', 'melee_1', 'jump', 'idle'] },
  walk_bag: { clip: 'walk_bag', priority: 38, loop: true, locksMove: false, transitionsTo: ['idle', 'labor'] },
  run_fwd: { clip: 'run_fwd', priority: 36, loop: true, locksMove: false, transitionsTo: ['sprint', 'jump', 'leap', 'melee_1', 'block', 'idle'] },
  ranged_idle: { clip: 'ranged_idle', priority: 14, loop: true, locksMove: false, transitionsTo: ['ranged_fire', 'run_fwd', 'sprint', 'jump', 'idle'] },
  idle: { clip: 'idle', priority: 10, loop: true, locksMove: false, transitionsTo: ['run_fwd', 'sprint', 'jump', 'leap', 'melee_1', 'block', 'ranged_idle'] },
};

export function mapDrxAnimToState(a1 = 0, a2 = 0, isWorker = false) {
  const lo = Number(a1) || 0;
  const hi = Number(a2) || 0;
  // Exact 1:1 mapping from game64.so animNames[0..142]
  if ((lo >= 71 && lo <= 75) || lo === 116 || lo === 118) {
    return { state: 'death', clip: 'death', rate: 1.0 };
  }
  if (lo === 17 || hi === 17) {
    return { state: 'block', clip: 'block', rate: 1.0 };
  }
  const meleeCode = hi >= 1 && hi <= 16 ? hi : lo >= 1 && lo <= 16 ? lo : 0;
  if (meleeCode > 0) {
    const clip =
      meleeCode === 1 || meleeCode === 5 || meleeCode === 11 || meleeCode === 4 || meleeCode === 8 || meleeCode === 14
        ? 'melee_1'
        : meleeCode === 2 || meleeCode === 6 || meleeCode === 12
          ? 'melee_2'
          : 'melee_3';
    return { state: 'melee_combo', clip, rate: 1.0 };
  }
  if ((hi >= 83 && hi <= 94) || hi === 104 || hi === 108 || (lo >= 83 && lo <= 94)) {
    return { state: 'ranged_fire', clip: 'ranged_fire', rate: 1.0 };
  }
  if (
    lo === 64 || hi === 64 || lo === 117 || hi === 117 ||
    (lo >= 131 && lo <= 134) || (hi >= 131 && hi <= 134)
  ) {
    return { state: 'labor', clip: 'mine', rate: 1.0 };
  }
  if (
    lo === 65 || hi === 65 || lo === 66 || hi === 66 ||
    (lo >= 112 && lo <= 115) || (hi >= 112 && hi <= 115) ||
    lo === 126 || hi === 126 || (lo >= 127 && lo <= 130) || (hi >= 127 && hi <= 130)
  ) {
    return { state: 'labor', clip: 'construct', rate: 1.0 };
  }
  if ((lo >= 67 && lo <= 70) || (hi >= 67 && hi <= 70)) {
    return { state: 'wound', clip: 'wound', rate: 1.0 };
  }
  if ((lo >= 46 && lo <= 57) || (hi >= 46 && hi <= 57)) {
    const dj = lo >= 46 && lo <= 57 ? lo : hi;
    const djClip = dj === 50 ? 'jump_mid_left' : dj === 51 ? 'jump_mid_right' : dj === 53 ? 'jump_mid_back' : dj >= 50 ? 'jump_mid' : 'jump';
    return { state: 'leap', clip: djClip, rate: 1.22 };
  }
  if ((lo >= 30 && lo <= 44) || (hi >= 30 && hi <= 44)) {
    const ja = lo >= 30 && lo <= 44 ? lo : hi;
    let jClip = 'jump';
    if (ja === 34) jClip = 'jump_mid_left';
    else if (ja === 35) jClip = 'jump_mid_right';
    else if (ja === 36 || ja === 43) jClip = 'jump_mid';
    else if (ja === 37) jClip = 'jump_mid_back';
    else if ((ja >= 38 && ja <= 41) || ja === 44) jClip = 'jump_end';
    return { state: 'jump', clip: jClip, rate: 1.0 };
  }
  if (lo === 63) {
    return { state: 'walk_bag', clip: 'walk_bag', rate: 1.08 };
  }
  if (lo === 18 || lo === 22 || lo === 26 || lo === 59) {
    return { state: 'strafe_left', clip: 'strafe_left', rate: lo === 26 ? 1.28 : 1.0 };
  }
  if (lo === 19 || lo === 23 || lo === 27 || lo === 60) {
    return { state: 'strafe_right', clip: 'strafe_right', rate: lo === 27 ? 1.28 : 1.0 };
  }
  if (lo === 21 || lo === 25 || lo === 29 || lo === 62) {
    return { state: 'run_back', clip: 'run_back', rate: lo === 29 ? 1.16 : 1.0 };
  }
  if (lo === 28) {
    return { state: 'sprint', clip: 'sprint', rate: 1.0 };
  }
  if (lo === 20) {
    return { state: 'walk', clip: 'walk', rate: 1.0 };
  }
  if (lo === 24 || lo === 61) {
    return { state: 'run_fwd', clip: 'run_fwd', rate: 1.0 };
  }
  if ((lo === 0 || lo === 58 || lo === 45) && ((hi >= 77 && hi <= 82) || hi === 102)) {
    return { state: 'ranged_idle', clip: 'ranged_idle', rate: 1.0 };
  }
  if (lo === 45) {
    return { state: 'idle', clip: 'idle', rate: 1.0 };
  }
  return null;
}

export function evaluateEntityAnimState(ent) {
  if (!ent) return { state: 'idle', clip: 'idle', rate: 1.0 };
  if (ent.dead) return { state: 'death', clip: 'death', rate: 1.0 };
  if ((ent.isRemotePeer || ent.isRemoteNpc) && ent.drxServerAnim) {
    return ent.drxServerAnim;
  }
  if ((ent.stunTimer || 0) > 0 || (ent.blockStunTimer || 0) > 0) {
    return { state: 'wound', clip: 'wound', rate: 1.0 };
  }
  if ((ent.interruptWindup || 0) > 0) {
    return { state: 'interrupt', clip: 'melee_3', rate: 0.85 };
  }
  // RMB Guard Block strictly overrides active swings in Silverback state priority!
  if (ent.blocking) {
    return { state: 'block', clip: 'block', rate: 1.0 };
  }
  if (ent.isWorker && ent.isWorking) {
    return { state: 'labor', clip: ent.isWorking, rate: 1.0 };
  }
  if ((ent.leapTimer || 0) > 0 && (!ent.activeSwing || ent.actionAnimClip === 'jump')) {
    return { state: 'leap', clip: 'jump', rate: 1.22 };
  }
  if ((ent.actionAnimTimer || 0) > 0 && ent.actionAnimClip) {
    const c = ent.actionAnimClip;
    const st =
      c === 'melee_1' || c === 'melee_2' || c === 'melee_3'
        ? 'melee_combo'
        : c === 'ranged_fire'
          ? 'ranged_fire'
          : c === 'construct' || c === 'mine'
            ? 'labor'
            : c === 'wound'
              ? 'wound'
              : 'melee_combo';
    return { state: st, clip: c, rate: ent.actionAnimRate || 1.0 };
  }
  if (ent.onGround === false) {
    return { state: 'jump', clip: 'jump', rate: 1.0 };
  }
  if (ent.isMoving) {
    if (ent.isWorker && (ent.carryAmount || 0) > 0) {
      return { state: 'walk_bag', clip: 'walk_bag', rate: 1.08 };
    }
    let rate = 1.0;
    let mx = ent.moveDirX || 0;
    let mz = ent.moveDirZ || 0;
    let mLen = Math.hypot(mx, mz);
    if (mLen < 0.05) {
      mx = ent.x - (ent.prevX ?? ent.x);
      mz = ent.z - (ent.prevZ ?? ent.z);
      mLen = Math.hypot(mx, mz);
    }
    let state = 'run_fwd';
    let clip = 'run_fwd';
    if (mLen > 1e-4) {
      mx /= mLen;
      mz /= mLen;
      const sinY = Math.sin(ent.yaw || 0);
      const cosY = Math.cos(ent.yaw || 0);
      const fwdDot = mx * sinY + mz * cosY;
      const rightDot = -mx * cosY + mz * sinY;
      const prevMode = ent._locoMode || 'run_fwd';
      const isSprinting =
        ent.sprinting ||
        (ent.buffSwift || 0) > 0 ||
        (ent.leapTimer || 0) > 0 ||
        (ent.bhopSpeedBonus || 0) > 0.6;
      const wasStrafe = prevMode === 'strafe_left' || prevMode === 'strafe_right';
      const strafeThresh = wasStrafe ? 0.84 : 1.16;
      const backDotThresh = prevMode === 'run_back' ? -0.26 : -0.38;
      const backRatio = prevMode === 'run_back' ? 0.72 : 0.85;

      if (fwdDot < backDotThresh && Math.abs(fwdDot) >= Math.abs(rightDot) * backRatio) {
        state = 'run_back';
        clip = 'run_back';
        rate = isSprinting ? 1.16 : 1.0;
      } else if (Math.abs(rightDot) > Math.abs(fwdDot) * strafeThresh) {
        state = rightDot > 0 ? 'strafe_right' : 'strafe_left';
        clip = state;
        rate = isSprinting ? 1.28 : 1.0;
      } else if (isSprinting && !(ent.landTimer > 0)) {
        // Official game64.so touchdown recovery (p_landDuration=100ms, anim=45 AS_JUMP_LAND_FWD):
        // stay in run/jump_end instead of sprint while landTimer > 0.
        state = 'sprint';
        clip = 'sprint';
        rate = 1.18;
      }
      // Official locomotion anim bands follow actual horizontal speed (measured on real demos: walk <= 50% / sprint >= 75% of the
      // 7.35 m/s top speed -> walk max 3.67, sprint min 5.51), not just the sprint key. Only for units with a physics velocity.
      if ((state === 'run_fwd' || state === 'sprint') && Number.isFinite(ent._drxVx)) {
        const locoSpeed = Math.hypot(ent._drxVx, ent._drxVz || 0);
        if (locoSpeed <= LOCO_WALK_MAX_MPS) {
          state = 'walk';
          clip = 'walk';
          rate = 1.0;
        } else if (state === 'sprint' && locoSpeed < LOCO_SPRINT_MIN_MPS) {
          state = 'run_fwd';
          clip = 'run_fwd';
          rate = 1.0;
        } else if (state === 'run_fwd' && locoSpeed >= LOCO_SPRINT_MIN_MPS && !(ent.landTimer > 0)) {
          state = 'sprint';
          clip = 'sprint';
          rate = 1.18;
        }
      }
      ent._locoMode = state;
    }
    if ((ent.slowTimer || 0) > 0) rate *= 0.4;
    return { state, clip, rate };
  }
  ent._locoMode = 'idle';
  const rangedIdle = !ent.isWorker && !ent.isNPC && ent.activeSlot === 2 && !ent.def?.isSiege;
  return {
    state: rangedIdle ? 'ranged_idle' : 'idle',
    clip: rangedIdle ? 'ranged_idle' : 'idle',
    rate: 1.0,
  };
}

// Official locomotion anim speed bands (m/s), fractions 0.5 / 0.75 of the 7.35 m/s top ground speed (see evaluateEntityAnimState)
const LOCO_WALK_MAX_MPS = 3.675;
const LOCO_SPRINT_MIN_MPS = 5.5125;

const PREBUILT_MAP = {
  human_arrow_tower: { defId: 'tower', meshKey: 'tower', name: 'Guard Tower', faction: 'human', hp: 2500, radius: 3.58, isTower: true, attackRange: 25, attackDamage: 68, attackCooldown: 2.0 },
  human_magnetic_tower: { defId: 'tower', meshKey: 'mag_tower', name: 'Shield Tower', faction: 'human', hp: 4000, radius: 3.58, isTower: false, attackRange: 0, attackDamage: 0, attackCooldown: 0, shieldRange: 32.5 },
  human_electric_tower: { defId: 'tower', meshKey: 'elec_tower', name: 'Shock Tower', faction: 'human', hp: 2750, radius: 3.58, isTower: true, attackRange: 25, attackDamage: 68, attackCooldown: 2.0, thornDamage: 150 },
  human_chemical_tower: { defId: 'tower', meshKey: 'chem_tower', name: 'Mortar Tower', faction: 'human', hp: 4000, radius: 3.58, isTower: true, attackRange: 25, attackDamage: 250, attackCooldown: 2.1 },
  human_arsenal: { defId: 'armory', meshKey: 'armory', name: 'Armory', faction: 'human', hp: 15000, radius: 6.12 },
  human_garrison: { defId: 'garrison', meshKey: 'garrison', name: 'Garrison', faction: 'human', hp: 15000, radius: 3.91, isSpawn: true, isDropoff: true },
  human_monastery: { defId: 'monastery', meshKey: 'lab', name: 'Monastery Sanctuary', faction: 'human', hp: 15000, radius: 5.46 },
  human_research_center: { defId: 'lab', meshKey: 'research', name: 'Research Center', faction: 'human', hp: 15000, radius: 6.76 },
  human_magnetic_factory: { defId: 'magnetic_factory', meshKey: 'magnetic', name: 'Magnetic Factorium', faction: 'human', hp: 15000, radius: 3.14 },
  human_electric_factory: { defId: 'electric_factory', meshKey: 'electric', name: 'Electrical Factorium', faction: 'human', hp: 15000, radius: 4.45 },
  human_chemical_factory: { defId: 'chemical_factory', meshKey: 'chemical', name: 'Chemical Factorium', faction: 'human', hp: 15000, radius: 2.53 },
  human_siege: { defId: 'siege', meshKey: 'siege', name: 'Siege Workshop', faction: 'human', hp: 15000, radius: 6.78, isSpawn: true },
  beast_spire: { defId: 'spire', meshKey: 'spire', name: 'Defense Spire', faction: 'beast', hp: 2500, radius: 3.4, isTower: true, attackRange: 25, attackDamage: 68, attackCooldown: 2.0 },
  beast_strata_spire: { defId: 'spire', meshKey: 'strata_spire', name: 'Wind Spire', faction: 'beast', hp: 4400, radius: 3.4, isTower: true, attackRange: 20, attackDamage: 40, attackCooldown: 1.8 },
  beast_fire_spire: { defId: 'spire', meshKey: 'fire_spire', name: 'Flame Spire', faction: 'beast', hp: 4000, radius: 3.4, isTower: true, attackRange: 25, attackDamage: 250, attackCooldown: 2.0 },
  beast_entropy_spire: { defId: 'spire', meshKey: 'entropy_spire', name: 'Healing Spire', faction: 'beast', hp: 4400, radius: 3.4, isTower: true, attackRange: 35, attackDamage: 103, attackCooldown: 2.0, healStructureRange: 38.5 },
  beast_sublair: { defId: 'sublair', meshKey: 'sublair', name: 'Sublair', faction: 'beast', hp: 15000, radius: 5.78, isSpawn: true, isDropoff: true },
  beast_sanctuary: { defId: 'sanctuary', meshKey: 'sanctuary', name: 'Sanctuary', faction: 'beast', hp: 15000, radius: 4.67 },
  beast_arcana: { defId: 'arcana', meshKey: 'arcana', name: 'Arcana', faction: 'beast', hp: 15000, radius: 6.56 },
  beast_nexus: { defId: 'nexus', meshKey: 'nexus', name: 'Nexus', faction: 'beast', hp: 15000, radius: 5.62, isSpawn: true },
  beast_charmshrine: { defId: 'den', meshKey: 'den', name: 'Charm Shrine', faction: 'beast', hp: 15000, radius: 7.67, isSpawn: true },
  beast_strata_shrine: { defId: 'strata_shrine', meshKey: 'strata_shrine', name: 'Strata Shrine', faction: 'beast', hp: 15000, radius: 5.47 },
  beast_fire_shrine: { defId: 'fire_shrine', meshKey: 'fire_shrine', name: 'Fire Shrine', faction: 'beast', hp: 15000, radius: 5.96 },
  beast_entropy_shrine: { defId: 'entropy_shrine', meshKey: 'entropy_shrine', name: 'Entropy Shrine', faction: 'beast', hp: 15000, radius: 5.8 },
};

function distPointToSeg2D(px, pz, ax, az, bx, bz) {
  const vx = bx - ax;
  const vz = bz - az;
  const lenSq = vx * vx + vz * vz;
  if (lenSq <= 1e-6) return { dist: Math.hypot(px - ax, pz - az), t: 0 };
  const t = clamp(((px - ax) * vx + (pz - az) * vz) / lenSq, 0, 1);
  const cx = ax + vx * t;
  const cz = az + vz * t;
  return { dist: Math.hypot(px - cx, pz - cz), t };
}

export class GameWorld {
  constructor(options, sfx) {
    this.sfx = sfx;
    this.effectsEngine = options.effectsEngine || null;
    this.gameMode =
      options.gameMode === 'duel' ||
      options.gameMode === 'multiplayer' ||
      options.gameMode === 'sandbox' ||
      options.gameMode === 'tutorial'
        ? options.gameMode
        : 'rts';
    this.sandboxMode = this.gameMode === 'sandbox' || Boolean(options.sandbox);
    this.scriptMode =
      options.scriptMode === 'instagib' ||
      options.scriptMode === 'samurai' ||
      options.scriptMode === 'deathmatch' ||
      options.scriptMode === 'footy' ||
      options.scriptMode === 'tag' ||
      options.scriptMode === 'elementary'
        ? options.scriptMode
        : 'standard';
    this.todPreset =
      typeof options.todPreset === 'string' && TOD_PRESETS[options.todPreset]
        ? options.todPreset
        : 'noon';
    this.meleeDamageMult = this.scriptMode === 'samurai' ? 1.75 : 1.0;
    this.fragLimit = this.scriptMode === 'deathmatch' ? 30 : this.scriptMode === 'footy' ? 5 : 0;
    this.goodieMaxMoney =
      this.scriptMode === 'elementary' ? 1000 : Number(CVARS.sv_goodieMaxMoney) || 3000;
    this.elementaryFlatLeap = Boolean(this.scriptMode === 'elementary');
    this.tutorialState = null;
    this.activeVote = null;
    this.firstBloodAwarded = false;
    this.footyBall = null;
    this.footyScore = { ally: 0, enemy: 0, limit: 5 };
    this.tagState = null;
    this.benchmarkState = null;
    this.goodieBags = [];
    this.demoHeader = 's2demo_v14_Silverback_DRX';
    this.demoFrames = [];
    this.demoRecording = false;
    this.demoPlaying = false;
    this.demoPlayIndex = 0;
    this.isNativeDemo = Boolean(options.isNativeDemo);
    this.meleeOnlyOption = Boolean(
      options.meleeOnly || this.scriptMode === 'samurai' || this.scriptMode === 'tag'
    );
    const defaultMapId = this.gameMode === 'duel' && !options.mapId ? 'xr_duel_show' : options.mapId;
    this.mapDef = MAPS[defaultMapId] || MAPS.eden2;
    this.xmasPackActive = Boolean(this.mapDef.isHolidayXmas || options.xmasPack);
    this.worldHalf = this.mapDef.worldHalf || WORLD_HALF;
    this.allyFaction =
      options.faction === 'beast'
        ? 'beast'
        : options.faction === 'auto'
          ? Math.random() < 0.5
            ? 'human'
            : 'beast'
          : 'human';
    this.enemyFaction =
      options.enemyFaction === 'human' || options.enemyFaction === 'beast'
        ? options.enemyFaction
        : this.allyFaction === 'human'
          ? 'beast'
          : 'human';
    this.teamSize = clamp(Number(options.teamSize) || 10, 1, 16);
    this.difficulty = options.difficulty || 'veteran';
    this.autoCommander = this.gameMode !== 'duel';

    this.time = 0;
    this.nextEntityId = 1;
    this.matchOver = false;
    this.winner = null;
    this.duelState = null;
    this.endgameDuel = null;
    this.remotePeers = new Map();
    this.voicePings = [];

    // On pre-built skirmish maps (xr_skirmish), allyBase is Human-fortified and enemyBase is Beast-fortified
    const hasPrebuilt = Boolean(this.mapDef.prebuiltBuildings && this.mapDef.prebuiltBuildings.length > 0);
    const allyBasePos = hasPrebuilt && this.allyFaction === 'beast' ? this.mapDef.enemyBase : this.mapDef.allyBase;
    const enemyBasePos = hasPrebuilt && this.allyFaction === 'beast' ? this.mapDef.allyBase : this.mapDef.enemyBase;

    this.teams = {
      ally: this._createTeamState('ally', this.allyFaction, allyBasePos),
      enemy: this._createTeamState('enemy', this.enemyFaction, enemyBasePos),
    };

    this.mines = [];
    this.props = [];
    this.buildings = [];
    this.units = [];
    this.npcs = [];
    this.demoCharges = [];
    this.deployables = [];
    this.projectiles = [];
    this.particles = [];
    this.beams = [];
    this.aoeZones = [];
    this.floatingTexts = [];
    this.events = [];
    this.eventVersion = 0;
    this._fxShotSeq = 0;
    this._particleEvictIdx = 0;
    this.thrownItems = [];
    this._officersScratch = [];
    this._aliveUnitsScratch = [];
    this._aliveNpcsScratch = [];
    this._structuralPropOBBs = null;
    this._structuralPropsRef = null;
    this._structuralPropsLen = -1;
    this._structuralPropsLast = null;

    this.player = null;
    this.selectedBuilding = null;
    this.hitmarkerTimer = 0;
    this.nav = new NavSystem(this, 4.0);

    this.stats = {
      kills: 0,
      npcKills: 0,
      deaths: 0,
      structureDamage: 0,
      buildingsBuilt: 0,
    };

    this._initWorld();
  }

  _createTeamState(teamKey, factionId, basePos) {
    const diffMult =
      teamKey === 'enemy'
        ? this.difficulty === 'savage'
          ? 1.32
          : this.difficulty === 'veteran'
            ? 1.12
            : 0.95
        : 1.0;
    return {
      key: teamKey,
      faction: factionId,
      baseX: basePos.x,
      baseZ: basePos.z,
      baseYaw: basePos.yaw || 0,
      baseScale: basePos.scale || 1.0,
      gold: Math.round(ECONOMY_PARAMS.startingTeamGold * diffMult),
      redstone: Math.round(ECONOMY_PARAMS.startingTeamStone * diffMult),
      incomeMult: diffMult,
      tier: 1,
      mana: 80,
      maxMana: 100,
      tech: {
        hq_tier: 1,
        melee_tech: 0,
        ranged_tech: 0,
        armor_tech: 0,
      },
      rally: { x: 0, z: 0, until: 0 },
      hq: null,
    };
  }

  getTeamColor(teamKey) {
    const fId = this.teams[teamKey].faction;
    if (teamKey === 'ally') {
      return fId === 'human' ? [0.22, 0.64, 0.98] : [0.18, 0.88, 0.54];
    }
    return fId === 'human' ? [0.92, 0.36, 0.28] : [0.95, 0.26, 0.34];
  }

  heightAt(x, z, entY = null) {
    const wf = !this.isNativeDemo && this.mapDef?.isDrxDownloaded && Number.isFinite(this.mapDef.physicsWaterFloorY)
      ? this.mapDef.physicsWaterFloorY
      : null;
    if (entY !== null && entY !== undefined && Number.isFinite(entY) && typeof this.mapDef?.sampleWalkSurfaceFn === 'function') {
      const rawY = typeof this.mapDef.rawTerrainHeightFn === 'function' ? this.mapDef.rawTerrainHeightFn(x, z) : this.mapDef.heightFn(x, z);
      const surf = this.mapDef.sampleWalkSurfaceFn(x, z, rawY, entY);
      const yOut = surf ? surf.y : rawY;
      return wf !== null && yOut < wf ? wf : yOut;
    }
    const yOut = this.mapDef.heightFn(x, z);
    return wf !== null && yOut < wf ? wf : yOut;
  }

  isWalkableTerrain(x, z) {
    return isWalkableTerrain(this, x, z);
  }

  getTerrainSlopeInfo(x, z) {
    return getTerrainSlopeInfo(this, x, z, 1.0);
  }

  findPath(startX, startZ, goalX, goalZ, stopDist = 0, entityRadius = 0.88) {
    return this.nav.findPath(startX, startZ, goalX, goalZ, stopDist, entityRadius);
  }

  moveEntityWithCollisionAndSlope(ent, dx, dz, opts = null) {
    if (!ent || (ent.blocking && !opts?.allowBlockingSlide)) return false;
    if (!ent.onGround && !opts?.fromInternalAir && (Math.abs(dx) > 1e-6 || Math.abs(dz) > 1e-6)) {
      ent._movedExternallyAirTick = true;
    }
    return this.nav.moveEntity(ent, dx, dz, opts);
  }

  getDrxPhysicsParams() {
    const srv = this.drxPhysics && typeof this.drxPhysics === 'object' ? this.drxPhysics : null;
    const mapScale =
      Number(srv?.worldScale) > 0
        ? Number(srv.worldScale)
        : Number(this.mapDef?.worldScale) > 0
          ? Number(this.mapDef.worldScale)
          : PHYSICS_PARAMS.sbToMeters || 0.05;
    return {
      worldScale: mapScale,
      p_speed: Number(srv?.p_speed) > 0 ? Number(srv.p_speed) : PHYSICS_PARAMS.p_speed,
      p_sprintSpeed: Number(srv?.p_sprintSpeed) > 0 ? Number(srv.p_sprintSpeed) : PHYSICS_PARAMS.p_sprintSpeed,
      p_autoRunSpeed: Number(srv?.p_autoRunSpeed) > 0 ? Number(srv.p_autoRunSpeed) : PHYSICS_PARAMS.p_autoRunSpeed,
      p_autoRunTime: Number(srv?.p_autoRunTime) > 0 ? Number(srv.p_autoRunTime) : PHYSICS_PARAMS.p_autoRunTime,
      p_backwardsSpeed: Number(srv?.p_backwardsSpeed) > 0 ? Number(srv.p_backwardsSpeed) : PHYSICS_PARAMS.p_backwardsSpeed,
      p_strafeSpeed: Number(srv?.p_strafeSpeed) > 0 ? Number(srv.p_strafeSpeed) : PHYSICS_PARAMS.p_strafeSpeed,
      p_attackingSpeed: Number(srv?.p_attackingSpeed) > 0 ? Number(srv.p_attackingSpeed) : PHYSICS_PARAMS.p_attackingSpeed,
      p_blockSpeed: srv?.p_blockSpeed !== undefined ? Number(srv.p_blockSpeed) : PHYSICS_PARAMS.p_blockSpeed,
      p_waterspeed: Number(srv?.p_waterspeed) > 0 ? Number(srv.p_waterspeed) : PHYSICS_PARAMS.p_waterspeed,
      p_groundfriction: Number(srv?.p_groundfriction) > 0 ? Number(srv.p_groundfriction) : (PHYSICS_PARAMS.p_groundfriction || 10.0),
      p_aircontrol: Number(srv?.p_aircontrol) > 0 ? Number(srv.p_aircontrol) : (PHYSICS_PARAMS.p_aircontrol || 1.5),
      p_gravity: Number(srv?.p_gravity) > 0 ? Number(srv.p_gravity) : (PHYSICS_PARAMS.p_gravity || 1.0),
      p_jumpheight: Number(srv?.p_jumpheight) > 0 ? Number(srv.p_jumpheight) : (PHYSICS_PARAMS.p_jumpheight || 1.0),
      p_jumpStaminaCost:
        srv?.p_jumpStaminaCost !== undefined
          ? Number(srv.p_jumpStaminaCost)
          : PHYSICS_PARAMS.p_jumpStaminaCost,
      p_sprintRegainDelay:
        Number(srv?.p_sprintRegainDelay) > 0
          ? Number(srv.p_sprintRegainDelay)
          : PHYSICS_PARAMS.p_sprintRegainDelay,
      p_staminaDepleteSpeed:
        Number(srv?.p_staminaDepleteSpeed) > 0
          ? Number(srv.p_staminaDepleteSpeed)
          : PHYSICS_PARAMS.p_staminaDepleteSpeed,
      p_sprintDeadZone:
        Number(srv?.p_sprintDeadZone) > 0
          ? Number(srv.p_sprintDeadZone)
          : PHYSICS_PARAMS.p_sprintDeadZone,
    };
  }

  // Unified Silverback64 base walk speed: exact game64.so Phys_Walk (sbSpeed * p_speed * 20.0 * worldScale)
  // on live/DRX worlds (e.g. Nomad 1.875 * 2.8 * 1.0 = 5.25 m/s = 105 SB/s; Scavenger 4.90 m/s = 98 SB/s).
  getEffectiveWalkSpeed(u) {
    if (!u) return 5.25;
    if (this.drxRemoteActive && !this.isNativeDemo) {
      const drxPhys = this.getDrxPhysicsParams();
      const sbSpd =
        Number(u.def?.sbSpeed) > 0
          ? Number(u.def.sbSpeed)
          : (u.speed || 7.35) / ((PHYSICS_PARAMS.p_speed || 2.8) * (PHYSICS_PARAMS.sbTickToMeters || 1.5));
      return sbSpd * drxPhys.p_speed * 20.0 * drxPhys.worldScale;
    }
    return u.speed || 7.35;
  }

  // Unified single horizontal locomotion integrator (prevents double horizontal integration during jumps/leaps/bhop & applies p_aircontrol)
  applyPlayerLocomotionStep(u, nx, nz, effSpeed, dt) {
    if (!u || u.dead) {
      if (u) {
        u._drxVx = 0;
        u._drxVz = 0;
      }
      return false;
    }
    if (u.blocking) {
      // Official game64.so Phys_Walk: raising block sets wishVel = (0, 0) while p_groundfriction (10.0)
      // smoothly coasts any pre-existing horizontal momentum to 0 instead of freezing/teleporting velocity.
      if (this.drxRemoteActive && !this.isNativeDemo && u === this.player && u.onGround) {
        const curSpd = Math.hypot(u._drxVx || 0, u._drxVz || 0);
        if (curSpd > 0.02) {
          const drxPhys = this.getDrxPhysicsParams();
          const factor = Math.min(1.0, dt * Math.max(0.5, drxPhys.p_groundfriction || 10.0));
          u._drxVx = (u._drxVx || 0) * (1.0 - factor);
          u._drxVz = (u._drxVz || 0) * (1.0 - factor);
          u.airVx = u._drxVx;
          u.airVz = u._drxVz;
          this.moveEntityWithCollisionAndSlope(u, u._drxVx * dt, u._drxVz * dt, { allowBlockingSlide: true });
        } else {
          u._drxVx = 0;
          u._drxVz = 0;
          u.airVx = 0;
          u.airVz = 0;
        }
      } else {
        u._drxVx = 0;
        u._drxVz = 0;
      }
      return false;
    }
    const isLeaping = (u.leapTimer || 0) > 0 || (!u.onGround && u.hasLeapedInAir && (Math.abs(u.leapVx || 0) > 0.05 || Math.abs(u.leapVz || 0) > 0.05));
    if (isLeaping) {
      // world.update() integrates leapVx/leapVz once with p_aircontrol steering using u.moveDirX/Z
      return false;
    }
    if (u.onGround) {
      if (this.drxRemoteActive && !this.isNativeDemo && u === this.player) {
        // Exact game64.so Phys_Walk (0x175cc4..0x175cf2) ground friction acceleration/coasting:
        // vel += (wishVel - vel) * min(1.0, dt * p_groundfriction)
        const drxPhys = this.getDrxPhysicsParams();
        const friction = Math.max(0.5, drxPhys.p_groundfriction || 10.0);
        const factor = Math.min(1.0, dt * friction);
        const wishVx = (nx || 0) * effSpeed;
        const wishVz = (nz || 0) * effSpeed;
        u._drxVx = (u._drxVx || 0) + (wishVx - (u._drxVx || 0)) * factor;
        u._drxVz = (u._drxVz || 0) + (wishVz - (u._drxVz || 0)) * factor;
        const curSpd = Math.hypot(u._drxVx, u._drxVz);
        if (curSpd < 0.02 && effSpeed <= 0.001) {
          u._drxVx = 0;
          u._drxVz = 0;
          u.airVx = 0;
          u.airVz = 0;
          return false;
        }
        u.airVx = u._drxVx;
        u.airVz = u._drxVz;
        // Official game64.so Phys_Slide (0x17d57e): grounded movement uphill into a terrain slope
        // projects the swept displacement onto the terrain tangent plane V' = V - (V·N)N (when V·N < 0),
        // without mutating horizontal ps->velocity (matching downhill full speed vs uphill slowdown & lateral drift).
        let stepVx = u._drxVx;
        let stepVz = u._drxVz;
        const sInfo = getTerrainSlopeInfo(this, u.x, u.z, 0.75, u.y);
        if (sInfo && !sInfo.onWalkSurface && sInfo.normalY < 0.999) {
          const sNx = -sInfo.gx * sInfo.normalY;
          const sNz = -sInfo.gz * sInfo.normalY;
          const dotN = stepVx * sNx + stepVz * sNz;
          if (dotN < 0) {
            stepVx -= dotN * sNx;
            stepVz -= dotN * sNz;
          }
        }
        const moved = this.moveEntityWithCollisionAndSlope(u, stepVx * dt, stepVz * dt);
        if (!moved) {
          u._drxVx = 0;
          u._drxVz = 0;
        }
        return moved;
      }
      const localMomentumSpd = Math.hypot(u._drxVx || 0, u._drxVz || 0);
      if ((u._leapCoastTimer || 0) > 0 && localMomentumSpd > effSpeed + 0.15) {
        // Coast residual Leap touchdown velocity smoothly via p_groundfriction (10.0) in local play too,
        // enabling authentic Leap -> Jump -> Leap horizontal momentum chaining without affecting normal walk/backpedal!
        const friction = Math.max(0.5, PHYSICS_PARAMS.p_groundfriction || 10.0);
        const factor = Math.min(1.0, dt * friction);
        const wishVx = (nx || 0) * effSpeed;
        const wishVz = (nz || 0) * effSpeed;
        u._drxVx = (u._drxVx || 0) + (wishVx - (u._drxVx || 0)) * factor;
        u._drxVz = (u._drxVz || 0) + (wishVz - (u._drxVz || 0)) * factor;
        u.airVx = u._drxVx;
        u.airVz = u._drxVz;
        const movedCoast = this.moveEntityWithCollisionAndSlope(u, u._drxVx * dt, u._drxVz * dt);
        if (!movedCoast) {
          u._drxVx = 0;
          u._drxVz = 0;
          u._leapCoastTimer = 0;
        }
        return movedCoast;
      }
      u._leapCoastTimer = 0;
      u._drxVx = (nx || 0) * effSpeed;
      u._drxVz = (nz || 0) * effSpeed;
      u.airVx = u._drxVx;
      u.airVz = u._drxVz;
      return this.moveEntityWithCollisionAndSlope(u, (nx || 0) * effSpeed * dt, (nz || 0) * effSpeed * dt);
    }
    // Airborne (normal jump / fall / bhop / Leap->Jump momentum carry): exact game64.so Phys_Walk (0x175cab) p_aircontrol * dt.
    // Preserves forward horizontal momentum when steering forward in BOTH DRX and local modes!
    const drxPhys = this.drxRemoteActive && !this.isNativeDemo && u === this.player ? this.getDrxPhysicsParams() : null;
    const curVx = Number.isFinite(u.airVx) ? u.airVx : (nx || 0) * effSpeed;
    const curVz = Number.isFinite(u.airVz) ? u.airVz : (nz || 0) * effSpeed;
    const curSpd = Math.hypot(curVx, curVz);
    const wishDot = (nx || 0) * curVx + (nz || 0) * curVz;
    const targetAirSpd = wishDot > 0.1 && curSpd > effSpeed ? curSpd : effSpeed;
    let wishVx = (nx || 0) * targetAirSpd;
    let wishVz = (nz || 0) * targetAirSpd;
    if ((u._physSlideTimer || 0) > 0) {
      const slideSlope = getTerrainSlopeInfo(this, u.x, u.z, 0.35);
      if (!slideSlope.walkable && slideSlope.grad > 1e-4) {
        const upDot = (wishVx * slideSlope.gx + wishVz * slideSlope.gz) / (slideSlope.grad * slideSlope.grad);
        if (upDot > 0) {
          wishVx -= upDot * slideSlope.gx;
          wishVz -= upDot * slideSlope.gz;
        }
      }
    }
    const airCtrl = Math.min(1.0, (drxPhys?.p_aircontrol || PHYSICS_PARAMS.p_aircontrol || 1.5) * dt);
    u.airVx = curVx + (wishVx - curVx) * airCtrl;
    u.airVz = curVz + (wishVz - curVz) * airCtrl;
    if (drxPhys) {
      u._drxVx = u.airVx;
      u._drxVz = u.airVz;
    }
    // world.update() integrates (airVx, airVz) + bhopSpeedBonus once per tick!
    return true;
  }

  getXpGoalForLevel(level, faction = 'human') {
    const table = XP_TABLES[faction] || XP_TABLES.human;
    const nextRow = table.find((r) => r.level === level + 1);
    if (nextRow && typeof nextRow.cumulativeXp === 'number') {
      return nextRow.cumulativeXp;
    }
    const last = table[table.length - 1];
    const base = last ? last.cumulativeXp : 0;
    const extraLevels = Math.max(1, level + 1 - (last ? last.level : 1));
    return base + extraLevels * 80;
  }

  _awardPersonalGold(unit, amount) {
    if (!unit || unit.isWorker || unit.isNPC || amount <= 0) return;
    const cap = Math.max(unit.personalGold, ECONOMY_PARAMS.maxMoney);
    unit.personalGold = Math.min(cap, unit.personalGold + amount);
  }

  _syncUnitArmorColor(u) {
    if (!u || u.isWorker || u.isNPC) return;
    const table = XP_TABLES[u.faction] || XP_TABLES.human;
    let armorColor = null;
    let armorRainbow = false;
    for (const row of table) {
      if (row.level <= (u.level || 1) && typeof row.armorRed === 'number') {
        armorColor = [row.armorRed, row.armorGreen ?? 0, row.armorBlue ?? 0];
        armorRainbow = (row.armorColAnim || 0) > 0;
      }
    }
    u.armorColor = armorColor;
    u.armorRainbow = armorRainbow;
  }

  _applyUnitLevelStats(u) {
    if (!u || u.isWorker || u.isNPC) return;
    const t = this.teams[u.team];
    const def = u.def;
    const table = XP_TABLES[u.faction] || XP_TABLES.human;
    const msPerPt = PHYSICS_PARAMS.staminaMsPerPoint || 50;

    let bonusHp = 0;
    let bonusDmg = 0;
    let bonusStaminaMs = 0;
    let bonusBlock = 0;
    let bonusBldPierce = 0;
    let bonusBuildRateMs = 0;
    let bonusRepairRate = 0;
    let bonusMaxCarry = 0;
    let bonusMineRate = 0;

    for (const row of table) {
      if (row.level <= u.level) {
        if (typeof row.health === 'number') bonusHp += row.health;
        if (typeof row.damage === 'number') bonusDmg += row.damage;
        if (typeof row.stamina === 'number') bonusStaminaMs += row.stamina;
        if (typeof row.blockPower === 'number') bonusBlock += row.blockPower;
        if (typeof row.bldPierce === 'number') bonusBldPierce += row.bldPierce;
        if (typeof row.buildRate === 'number') bonusBuildRateMs += row.buildRate;
        if (typeof row.repairRate === 'number') bonusRepairRate += row.repairRate;
        if (typeof row.maxCarry === 'number') bonusMaxCarry += row.maxCarry;
        if (typeof row.mineRate === 'number') bonusMineRate += row.mineRate;
      }
    }
    this._syncUnitArmorColor(u);

    const armorMult = 1 + (t ? t.tech.armor_tech : 0) * 0.18;
    const hasSixthSense =
      u.packItemId === 'beast_6thsense' ||
      u.utilityItemId === 'beast_6thsense' ||
      u.tacticalItemId === 'beast_6thsense' ||
      (Array.isArray(u.itemSlots) && u.itemSlots.includes('beast_6thsense'));
    const sixthSenseHpMult = hasSixthSense ? 1.5 : 1.0;
    const prevMaxHp = u.maxHp || def.hp;
    const nextMaxHp = Math.round((def.hp + bonusHp) * armorMult * sixthSenseHpMult);
    u.maxHp = nextMaxHp;
    if (u.hp > nextMaxHp) u.hp = nextMaxHp;
    else if (nextMaxHp > prevMaxHp && !u.dead) u.hp = Math.min(nextMaxHp, u.hp + (nextMaxHp - prevMaxHp));

    // Authentic Silverback64 XP_TABLES melee damage bonus (+10 flat at lv 4; no synthetic per-level inflation)
    u.bonusMeleeDmg = bonusDmg;
    u.bonusBlockPower = bonusBlock;
    u.bonusBldPierce = bonusBldPierce;
    u.effectiveMineRate = (def.mineRate || 0) > 0 ? (def.mineRate || 5) + bonusMineRate : 0;
    u.effectiveMaxCarry = (def.maxCarry || 0) > 0 ? (def.maxCarry || 25) + bonusMaxCarry : 0;
    u.effectiveBuildRateMs = (def.buildRateMs || 0) > 0 ? (def.buildRateMs || 150) + bonusBuildRateMs : 0;
    u.effectiveRepairRate = (def.repairRate || 0) > 0 ? (def.repairRate || 25) + bonusRepairRate : 0;

    if ((def.maxStaminaMs ?? 5000) > 0) {
      const totalStamMs = (def.maxStaminaMs ?? 5000) + bonusStaminaMs;
      u.maxStaminaMs = totalStamMs;
      u.maxStamina = Math.round(totalStamMs / msPerPt);
    } else {
      u.maxStaminaMs = 0;
      u.maxStamina = 0;
    }
  }

  _initWorld() {
    // 1. Gold & Redstone Mines (100,000 Gold / 12,000 Redstone from gold_mine.object & redstone_mine.object)
    for (const m of this.mapDef.mines) {
      const defaultAmt =
        m.type === 'gold'
          ? ECONOMY_PARAMS.goldMineAmount
          : m.amount === 2000
            ? ECONOMY_PARAMS.redstoneMineSmallAmount
            : ECONOMY_PARAMS.redstoneMineAmount;
      const amt = m.amount && m.amount !== 14000 ? m.amount : defaultAmt;
      const isSmall = Boolean(m.isSmall || amt === 2000);
      this.mines.push({
        id: this.nextEntityId++,
        type: m.type,
        x: m.x,
        y: typeof m.y === 'number' ? m.y : this.heightAt(m.x, m.z),
        z: m.z,
        amount: amt,
        maxAmount: amt,
        isSmall,
        radius: isSmall ? 1.45 : 3.67,
        scale: m.scale || 1.0,
        yaw: typeof m.yaw === 'number' ? m.yaw : (m.x * 0.7 + m.z * 0.3) % (Math.PI * 2),
      });
    }

    // 2. Headquarters (Stronghold / Lair: 25,000 HP Tier 1)
    this.teams.ally.hq = this._spawnHQ('ally');
    this.teams.enemy.hq = this._spawnHQ('enemy');

    // 2b. Official Pre-Built Fortified Structures (xr_skirmish: 30 shrines, factories & defense towers!)
    if (Array.isArray(this.mapDef.prebuiltBuildings) && this.mapDef.prebuiltBuildings.length > 0) {
      this.teams.ally.tier = 2;
      this.teams.ally.tech.hq_tier = 2;
      this.teams.enemy.tier = 2;
      this.teams.enemy.tech.hq_tier = 2;
      this.teams.ally.hq.maxHp = ECONOMY_PARAMS.hqTierHp[1];
      this.teams.ally.hq.hp = ECONOMY_PARAMS.hqTierHp[1];
      this.teams.enemy.hq.maxHp = ECONOMY_PARAMS.hqTierHp[1];
      this.teams.enemy.hq.hp = ECONOMY_PARAMS.hqTierHp[1];

      for (const pb of this.mapDef.prebuiltBuildings) {
        const spec = PREBUILT_MAP[pb.objType];
        if (!spec) continue;
        const teamKey = spec.faction === this.allyFaction ? 'ally' : 'enemy';
        this.buildings.push({
          id: this.nextEntityId++,
          team: teamKey,
          faction: spec.faction,
          defId: spec.defId,
          name: spec.name,
          meshKey: spec.meshKey,
          x: pb.x,
          y: typeof pb.y === 'number' ? pb.y : this.heightAt(pb.x, pb.z),
          z: pb.z,
          yaw: pb.yaw || 0,
          scale: pb.scale || 1.0,
          radius: spec.radius,
          hp: spec.hp,
          maxHp: spec.hp,
          built: true,
          buildProgress: 1,
          buildTime: 1,
          isHQ: false,
          isSpawn: Boolean(spec.isSpawn),
          isDropoff: Boolean(spec.isDropoff),
          isTower: Boolean(spec.isTower),
          attackRange: spec.attackRange || 0,
          attackDamage: spec.attackDamage || 0,
          attackCooldown: spec.attackCooldown || 0.80,
          fireTimer: Math.random() * 0.6,
          hitFlash: 0,
        });
      }
    }

    // 3. Wilderness NPCs (Official .objpos Monkits [1000g], Chiprels [20g], Oschores [500g], Bearloths [4500g], Kongor [8000g]!)
    if (Array.isArray(this.mapDef.npcs) && this.mapDef.npcs.length > 0) {
      for (const n of this.mapDef.npcs) {
        if (!NPC_DEFS[n.type]) continue;
        this._spawnNPC(n.type, n.x, n.z, n.yaw, n.scale);
      }
    } else {
      for (const camp of this.mapDef.npcCamps || []) {
        for (let i = 0; i < (camp.monkitCount || 0); i++) {
          this._spawnNPC('monkit', camp.x + (i - 0.5) * 4.5, camp.z + (i % 2) * 3.5);
        }
        for (let j = 0; j < (camp.chiprelCount || 0); j++) {
          this._spawnNPC('chiprel', camp.x + (j - 0.5) * 6.0, camp.z - 4.0);
        }
        for (let k = 0; k < (camp.oschoreCount || 0); k++) {
          this._spawnNPC('oschore', camp.x + (k - 1.0) * 5.0, camp.z + 4.0);
        }
      }
    }

    // 4. Official Silverback .objpos World Props (synthetic HQ braziers omitted for parity)

    if (Array.isArray(this.mapDef.props) && this.mapDef.props.length > 0) {
      for (const pr of this.mapDef.props) {
        this.props.push({
          kind: pr.kind,
          x: pr.x,
          y: typeof pr.y === 'number' ? pr.y : this.heightAt(pr.x, pr.z),
          z: pr.z,
          yaw: pr.yaw || 0,
          scale: pr.scale || 1.0,
        });
      }
    } else {
      let seed = 4242;
      const rand = () => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return seed / 4294967296;
      };
      for (let i = 0; i < 240; i++) {
        const px = (rand() * 2 - 1) * (this.worldHalf - 8);
        const pz = (rand() * 2 - 1) * (this.worldHalf - 8);
        const py = this.heightAt(px, pz);
        if (this.mapDef.hasWater && py < this.mapDef.waterLevel + 0.65) continue;
        if (dist2D(px, pz, this.teams.ally.baseX, this.teams.ally.baseZ) < 29) continue;
        if (dist2D(px, pz, this.teams.enemy.baseX, this.teams.enemy.baseZ) < 29) continue;
        if (this.mines.some((m) => dist2D(px, pz, m.x, m.z) < 11)) continue;

        const roll = rand();
        const kind = roll < 0.56 ? 'pinetree' : roll < 0.80 ? 'oak_tree' : 'mossrock';
        this.props.push({
          kind,
          x: px,
          y: py,
          z: pz,
          yaw: rand() * Math.PI * 2,
          scale: 0.85 + rand() * 0.72,
        });
      }
    }

    if (this.gameMode === 'duel') {
      this.npcs.length = 0;
      for (const b of this.buildings) {
        b.isTower = false;
        b.attackDamage = 0;
      }
      this.teams.ally.tier = 3;
      this.teams.enemy.tier = 3;
      this.teams.ally.gold = 25000;
      this.teams.ally.redstone = 9999;
      this.teams.enemy.gold = 25000;
      this.teams.enemy.redstone = 9999;

      const starterClass = FACTIONS[this.allyFaction].units[0].id;
      this.player = this.spawnWarrior('ally', starterClass, true);
      this.player.personalGold = 25000;

      const enemyUnits = FACTIONS[this.enemyFaction].units.filter((u) => !u.isSiege);
      const rosterCount = Math.max(1, Math.min(4, enemyUnits.length));
      for (let i = 0; i < rosterCount; i++) {
        const ew = this.spawnWarrior('enemy', enemyUnits[i % enemyUnits.length].id, false);
        ew.personalGold = 25000;
      }
      this.startDuelMode('standalone', { meleeOnly: this.meleeOnlyOption });
      return;
    }

    // 5. Harvesters (spawnAtStartNum = 3 per team from human_worker.object / beast_worker.object!)
    const startWorkers = ECONOMY_PARAMS.worker.spawnAtStartNum || 3;
    for (let i = 0; i < startWorkers; i++) {
      this.spawnWorker('ally');
      this.spawnWorker('enemy');
    }

    // 6. Player + Squad Warrior Bots (sv_clientConnectMoney = 5000 starting Personal Gold!)
    const starterClass = FACTIONS[this.allyFaction].units[0].id;
    this.player = this.spawnWarrior('ally', starterClass, true);
    this.player.personalGold = ECONOMY_PARAMS.clientConnectMoney;

    for (let i = 1; i < this.teamSize; i++) {
      const w = this.spawnWarrior('ally', starterClass, false);
      w.personalGold = ECONOMY_PARAMS.clientConnectMoney;
    }
    const enemyStarter = FACTIONS[this.enemyFaction].units[0].id;
    for (let i = 0; i < this.teamSize; i++) {
      const ew = this.spawnWarrior('enemy', enemyStarter, false);
      ew.personalGold = ECONOMY_PARAMS.clientConnectMoney;
    }

    if (this.sandboxMode) {
      this.teams.ally.gold = Math.max(this.teams.ally.gold, 15000);
      this.teams.ally.redstone = Math.max(this.teams.ally.redstone, 15000);
      this.teams.ally.tier = 3;
      this.teams.ally.tech.hq_tier = 3;
      this.teams.ally.tech.melee_tech = 3;
      this.teams.ally.tech.ranged_tech = 3;
      this.teams.ally.tech.armor_tech = 3;
      if (this.teams.ally.hq) {
        const tier3Hp = ECONOMY_PARAMS.hqTierHp?.[2] || 45000;
        this.teams.ally.hq.maxHp = tier3Hp;
        this.teams.ally.hq.hp = tier3Hp;
      }
      if (this.player) {
        this.player.personalGold = 10000;
        this.player.level = 10;
        this.player.xp = this.getXpGoalForLevel(9, this.player.faction);
        this._applyUnitLevelStats(this.player);
        this.player.hp = this.player.maxHp;
        this.player.stamina = this.player.maxStamina;
      }
      if (this.scriptMode && this.scriptMode !== 'standard') {
        this.applyScriptMode(this.scriptMode);
      }
      this.pushEvent(
        'SANDBOX MODE ACTIVE: 10,000 Gold & All Tier 3 Arsenal Unlocked!',
        'ally'
      );
      return;
    }

    if (this.scriptMode && this.scriptMode !== 'standard') {
      this.applyScriptMode(this.scriptMode);
    }

    if (this.gameMode === 'tutorial') {
      this.startTutorial(
        this.allyFaction === 'beast' ? 'beast_basic' : 'human_basic'
      );
      return;
    }

    if (!this.drxRemoteActive && !this.isNativeDemo) {
      this.pushEvent(
        `Welcome to ${this.mapDef.name}! Hunt Monkits (+${NPC_DEFS.monkit.goldReward}g) & shatter the enemy ${FACTIONS[this.enemyFaction].hqName}!`,
        'ally'
      );
    }
  }

  _spawnHQ(teamKey) {
    const t = this.teams[teamKey];
    const f = FACTIONS[t.faction];
    const hqHp = ECONOMY_PARAMS.hqTierHp[0] || 25000;
    const b = {
      id: this.nextEntityId++,
      team: teamKey,
      faction: t.faction,
      defId: 'hq',
      name: f.hqName,
      meshKey: t.faction === 'human' ? 'stronghold' : 'lair',
      x: t.baseX,
      y: this.heightAt(t.baseX, t.baseZ),
      z: t.baseZ,
      yaw: t.baseYaw || 0,
      scale: t.baseScale || 1.0,
      radius: t.faction === 'human' ? 10.64 : 13.35,
      hp: hqHp,
      maxHp: hqHp,
      built: true,
      buildProgress: 1,
      buildTime: 1,
      isHQ: true,
      isSpawn: true,
      isDropoff: true,
      isTower: false,
      attackRange: 0,
      attackDamage: 0,
      attackCooldown: 0.90,
      fireTimer: 0,
      hitFlash: 0,
    };
    this.buildings.push(b);
    return b;
  }

  _spawnNPC(npcType, homeX, homeZ, yaw = null, mapScale = 1.0) {
    const def = NPC_DEFS[npcType] || NPC_DEFS.monkit;
    const npc = {
      id: this.nextEntityId++,
      isNPC: true,
      npcType,
      name: def.name,
      rigKey: npcType,
      meshKey: npcType,
      homeX,
      homeZ,
      x: homeX,
      y: this.heightAt(homeX, homeZ),
      z: homeZ,
      vy: 0,
      onGround: true,
      yaw: typeof yaw === 'number' ? yaw : Math.random() * Math.PI * 2,
      radius: def.radius,
      scale: def.scale,
      drxScale: (def.drxScale || 1.0) * (mapScale || 1.0),
      hp: def.hp,
      maxHp: def.hp,
      speed: def.speed,
      def,
      dead: false,
      respawnTimer: 0,
      attackCooldown: 0,
      attackAnim: 0,
      walkPhase: Math.random() * 6,
      isMoving: false,
      hitFlash: 0,
      stunTimer: 0,
      slowTimer: 0,
      wanderAngle: Math.random() * Math.PI * 2,
      wanderTimer: 1 + Math.random() * 3,
    };
    this._initAnimState(npc);
    this.npcs.push(npc);
    return npc;
  }

  // Computes a clear walkable spawn point right around the outer OBB perimeter of Stronghold/Lair/Garrison/Sublair (Item 8)
  findPerimeterSpawnPoint(bldg, unitRadius = 0.92, preferredAngle = null) {
    const half = this.worldHalf || 160;
    if (!bldg) {
      return this.nav.findNearestWalkablePoint(0, 0, unitRadius, 20);
    }
    const obb = getBuildingOBB(bldg);
    const baseAng =
      typeof preferredAngle === 'number' && Number.isFinite(preferredAngle)
        ? preferredAngle
        : Math.atan2(-obb.x, -obb.z);
    const margins = [unitRadius + 1.45, unitRadius + 2.35, unitRadius + 3.45];
    const angleOffsets = [
      0, 0.35, -0.35, 0.72, -0.72, 1.12, -1.12, 1.55, -1.55, 2.05, -2.05, 2.55, -2.55, Math.PI,
    ];
    for (let m = 0; m < margins.length; m++) {
      const margin = margins[m];
      const ehx = obb.halfX + margin;
      const ehz = obb.halfZ + margin;
      for (let a = 0; a < angleOffsets.length; a++) {
        const ang = baseAng + angleOffsets[a];
        const dirW_x = Math.sin(ang);
        const dirW_z = Math.cos(ang);
        // Convert world ray direction to OBB local axes so ray lands cleanly on the OBB perimeter!
        const ldx = dirW_x * obb.cosYaw - dirW_z * obb.sinYaw;
        const ldz = dirW_x * obb.sinYaw + dirW_z * obb.cosYaw;
        const tx = Math.abs(ldx) > 1e-5 ? ehx / Math.abs(ldx) : Infinity;
        const tz = Math.abs(ldz) > 1e-5 ? ehz / Math.abs(ldz) : Infinity;
        const distOut = Math.min(tx, tz);
        const wx = clamp(obb.x + dirW_x * distOut, -half + 6, half - 6);
        const wz = clamp(obb.z + dirW_z * distOut, -half + 6, half - 6);
        if (
          isWalkableTerrain(this, wx, wz) &&
          pointToBuildingOBBDist2D(wx, wz, bldg) >= unitRadius &&
          !this.nav.isPointBlockedByStatic(wx, wz, unitRadius * 0.92)
        ) {
          return { x: wx, z: wz, found: true };
        }
      }
    }
    return this.nav.findNearestWalkablePoint(
      clamp(obb.x + Math.sin(baseAng) * (obb.boundRadius + unitRadius + 1.8), -half + 6, half - 6),
      clamp(obb.z + Math.cos(baseAng) * (obb.boundRadius + unitRadius + 1.8), -half + 6, half - 6),
      unitRadius,
      24
    );
  }

  // Alive warriors can enter Inventory/Loadout [B] ONLY at the edge of their team's Stronghold / Lair (Item 8 + A3)
  canEnterLoadoutAtHQ(u = this.player) {
    if (!u || u.isWorker) {
      return { allowed: false, hq: null, hqName: 'Stronghold', edgeDist: Infinity, reason: 'Unavailable.' };
    }
    if (u.dead || this.gameMode === 'duel' || this.endgameDuel?.active) {
      const hq = this.teams[u.team]?.hq || null;
      return { allowed: true, hq, hqName: hq?.name || 'Duel Arena', edgeDist: 0, reason: '' };
    }
    const t = this.teams[u.team];
    const hq = t?.hq;
    const hqName = FACTIONS[u.faction]?.hqName || (u.faction === 'beast' ? 'Lair' : 'Stronghold');
    if (!hq || hq.hp <= 0 || !hq.built) {
      return { allowed: false, hq: null, hqName, edgeDist: Infinity, reason: `Your ${hqName} has fallen!` };
    }
    const partDist = pointToBuildingOBBDist2D(u.x, u.z, hq);
    const envDist = pointToOBBSignedDist2D(u.x, u.z, getBuildingOBB(hq));
    const edgeDist = Math.min(partDist, Math.max(-1.25, envDist));
    const allowed = partDist >= -1.25 && (partDist <= 5.8 || envDist <= 5.8);
    return {
      allowed,
      hq,
      hqName,
      edgeDist,
      reason: allowed ? '' : `Walk to the edge of your ${hqName} and press [B] to open Inventory.`,
    };
  }

  // Commander Seat Immortality & Spawn-As-Commander Management (Item 12)
  enterCommanderSeat(u = this.player) {
    if (!u) return false;
    if (u.dead) {
      u.dead = false;
      u.respawnTimer = 0;
      u.hp = u.maxHp || 1000;
      u.stamina = u.maxStamina || 100;
      this._initAnimState(u);
    }
    u.inCommanderSeat = true;
    u.blocking = false;
    u._wasBlocking = false;
    u.sprinting = false;
    u.isMoving = false;
    u.activeSwing = null;
    u.queuedFlurry = false;
    u.moveDirX = 0;
    u.moveDirZ = 0;
    u.knockVx = 0;
    u.knockVz = 0;
    if (u === this.player && typeof this.onCommanderStateChanged === 'function') {
      this.onCommanderStateChanged(true, u);
    }
    return true;
  }

  exitCommanderSeat(u = this.player, spawnBuildingId = null) {
    if (!u) return false;
    const wasInSeat = Boolean(u.inCommanderSeat);
    u.inCommanderSeat = false;
    if (u.dead || wasInSeat) {
      const t = this.teams[u.team];
      const spawners = this.getSpawnBuildings(u.team);
      const chosen = spawners.find((b) => b.id === spawnBuildingId) || t?.hq || spawners[0];
      if (u.dead) {
        u.dead = false;
        u.respawnTimer = 0;
        u.hp = u.maxHp;
        u.stamina = u.maxStamina;
        this._initAnimState(u);
      }
      if (chosen) {
        const pt = this.findPerimeterSpawnPoint(chosen, u.radius || 0.92);
        u.x = pt.x;
        u.z = pt.z;
        u.y = this.heightAt(u.x, u.z);
        u.vy = 0;
        u.onGround = true;
      }
    }
    if (wasInSeat && u === this.player && typeof this.onCommanderStateChanged === 'function') {
      this.onCommanderStateChanged(false, u);
    }
    return true;
  }

  canUnitRaiseBlock(u) {
    return Boolean(
      u &&
        !u.dead &&
        !u.inCommanderSeat &&
        u.faction === 'human' &&
        !u.isWorker &&
        !u.def?.isSiege &&
        u.def?.canBlock !== false &&
        u.activeSlot === 1 &&
        (u.stunTimer || 0) <= 0 &&
        (u.blockStunTimer || 0) <= 0 &&
        (u.blockRecastCooldown || 0) <= 0 &&
        !u.blockBrokenUntilRelease &&
        // Official game64.so Phys_DoCombat (human_block_expiry_lockouts t=12.74..13.03s):
        // RMB block-cancel cannot interrupt melee windup/impact before the flurry/cancel window opens.
        !(u.activeSwing && u.activeSwing.flurryMs > 0 && u.activeSwing.elapsedMs < u.activeSwing.flurryMs) &&
        (u.blocking
          ? u.blockParryBudget === undefined || u.blockParryBudget > 0
          : u.blockParryBudget === undefined || u.blockParryBudget > 0.015)
    );
  }

  spawnWorker(teamKey) {
    const t = this.teams[teamKey];
    const f = FACTIONS[t.faction];
    const wkCfg = ECONOMY_PARAMS.worker;
    const angle = Math.random() * Math.PI * 2;
    const clear = t.hq
      ? this.findPerimeterSpawnPoint(t.hq, 0.85, angle)
      : this.nav.findNearestWalkablePoint(t.baseX + Math.cos(angle) * 9.8, t.baseZ + Math.sin(angle) * 9.8, 0.85, 16);
    const sx = clear.x;
    const sz = clear.z;
    const unit = {
      id: this.nextEntityId++,
      team: teamKey,
      faction: t.faction,
      isWorker: true,
      isPlayer: false,
      inCommanderSeat: false,
      classId: 'worker',
      rigKey: 'worker',
      meshKey: t.faction === 'human' ? 'human_worker' : 'beast_worker',
      name: f.workerName,
      x: sx,
      y: this.heightAt(sx, sz),
      z: sz,
      vy: 0,
      onGround: true,
      yaw: angle,
      pitch: 0,
      radius: 0.85,
      scale: 0.88,
      drxScale: 1.0,
      hp: wkCfg.hp,
      maxHp: wkCfg.hp,
      stamina: 100,
      maxStamina: 100,
      staminaRegenRate: 1.0,
      sbSpeed: wkCfg.sbSpeed,
      speed: wkCfg.speed,
      mineSwingTime: wkCfg.mineSwingTime,
      mineRateStone: wkCfg.mineRateStone,
      mineRateGold: wkCfg.mineRateGold,
      carryCapStone: wkCfg.carryCapStone,
      carryCapGold: wkCfg.carryCapGold,
      buildRateMs: wkCfg.buildRateMs,
      repairRate: wkCfg.repairRate,
      swingTimer: 0,
      dead: false,
      respawnTimer: 0,
      selected: false,
      isMoving: false,
      walkPhase: Math.random() * 6,
      carryType: null,
      carryAmount: 0,
      order: { type: 'idle' },
      hitFlash: 0,
      attackAnim: 0,
      stunTimer: 0,
      slowTimer: 0,
      blocking: false,
      sprinting: false,
      sprintRegenDelay: 0,
      interruptWindup: 0,
      buffFury: 0,
      buffSwift: 0,
      kills: 0,
      deaths: 0,
      bldgDamageDealt: 0,
      goldGathered: 0,
      hpHealed: 0,
      pingMs: 18 + ((this.nextEntityId * 7) % 34),
    };
    this._initAnimState(unit);
    this.units.push(unit);
    return unit;
  }

  spawnWarrior(teamKey, classId, isPlayer = false, spawnBuilding = null) {
    const t = this.teams[teamKey];
    const f = FACTIONS[t.faction];
    const def = f.units.find((u) => u.id === classId) || f.units[0];
    const anchor = spawnBuilding && spawnBuilding.hp > 0 ? spawnBuilding : t.hq;
    const ax = anchor ? anchor.x : t.baseX;
    const az = anchor ? anchor.z : t.baseZ;
    const towardCenter = Math.atan2(-ax, -az);
    const spread = isPlayer ? (Math.random() - 0.5) * 0.65 : (Math.random() - 0.5) * 2.1;
    const angle = towardCenter + spread;
    const clear = anchor
      ? this.findPerimeterSpawnPoint(anchor, def.radius, angle)
      : this.nav.findNearestWalkablePoint(
          clamp(ax + Math.sin(angle) * 8.5, -this.worldHalf + 8, this.worldHalf - 8),
          clamp(az + Math.cos(angle) * 8.5, -this.worldHalf + 8, this.worldHalf - 8),
          def.radius,
          18
        );
    const sx = clear.x;
    const sz = clear.z;

    const armorMult = 1 + t.tech.armor_tech * 0.18;
    const maxHp = Math.round(def.hp * armorMult);
    const wep = WEAPON_DEFS[def.defaultWeapon] || WEAPON_DEFS.bow || WEAPON_DEFS.crossbow;
    const maxStam = typeof def.maxStamina === 'number' ? def.maxStamina : 100;
    // Official Savage XR/DRX default spawn inventory: players spawn with Melee [1] + Starter Weapon [2] ONLY;
    // Slots [3]-[5] start EMPTY until unlocked via the tech tree and purchased in the Loadout shop.
    const utilId = isPlayer ? null : sanitizeItemForFaction(null, t.faction, 'utility');
    const tactId = isPlayer ? null : sanitizeItemForFaction(null, t.faction, 'tactical');
    const packId = isPlayer ? null : sanitizeItemForFaction(null, t.faction, 'pack');

    const u = {
      id: this.nextEntityId++,
      team: teamKey,
      faction: t.faction,
      isWorker: false,
      isPlayer,
      inCommanderSeat: false,
      def,
      classId: def.id,
      rigKey: def.isSiege ? null : def.rigKey,
      meshKey: def.id,
      name: def.name,
      x: sx,
      y: this.heightAt(sx, sz),
      z: sz,
      vy: 0,
      onGround: true,
      yaw: Math.atan2(-sx, -sz),
      pitch: 0,
      radius: def.radius,
      scale: def.scale,
      drxScale: def.drxScale || 1.0,
      hp: maxHp,
      maxHp,
      stamina: maxStam,
      maxStamina: maxStam,
      maxStaminaMs: def.maxStaminaMs ?? maxStam * 50,
      staminaRegenRate: def.staminaRegenRate ?? 1.0,
      mana: typeof def.maxMana === 'number' ? def.maxMana : (t.faction === 'beast' || def.id === 'chaplain' ? 100 : 0),
      maxMana: typeof def.maxMana === 'number' ? def.maxMana : (t.faction === 'beast' || def.id === 'chaplain' ? 100 : 0),
      sbSpeed: def.sbSpeed || 1.75,
      speed: def.speed,
      carryType: null,
      carryAmount: 0,
      dead: false,
      respawnTimer: 0,
      personalGold: ECONOMY_PARAMS.clientConnectMoney,
      xp: 0,
      level: 1,
      isOfficer: false,
      officerAuraActive: false,
      kills: 0,
      deaths: 0,
      killStreak: 0,
      multiKillCount: 0,
      multiKillTimer: 0,
      bldgDamageDealt: 0,
      goldGathered: 0,
      hpHealed: 0,
      pingMs: isPlayer ? 12 : 18 + ((this.nextEntityId * 7) % 34),
      squadId: null,
      squadCohesionBonus: false,
      godMode: false,
      equippedWeapon: wep,
      maxAmmo: (wep?.maxAmmo || wep?.ammoMax || 100) * (utilId === 'ammo_pack' || tactId === 'ammo_pack' || packId === 'ammo_pack' ? 2 : 1),
      ammo: (wep?.maxAmmo || wep?.ammoMax || 100) * (utilId === 'ammo_pack' || tactId === 'ammo_pack' || packId === 'ammo_pack' ? 2 : 1),
      utilityItemId: utilId,
      _chargedUtilityId: utilId,
      utilityCharges: utilId ? (TACTICAL_ITEMS[utilId]?.maxCharges ?? 3) : 0,
      tacticalItemId: tactId,
      _chargedTacticalId: tactId,
      tacticalCharges: tactId ? (TACTICAL_ITEMS[tactId]?.maxCharges ?? 1) : 0,
      packItemId: packId,
      _chargedPackId: packId,
      packCharges: packId ? (TACTICAL_ITEMS[packId]?.maxCharges ?? 1) : 0,
      packCooldown: 0,
      protectTimer: 0,
      sixthSenseTimer: (packId === 'beast_6thsense' || utilId === 'beast_6thsense' || tactId === 'beast_6thsense') ? 9999 : 0,
      immolateTimer: 0,
      activeSlot: def.isSiege ? 2 : 1,
      comboStep: 0,
      flurryChainStep: 0,
      comboResetTimer: 0,
      comboExhausted: false,
      comboExhaustTimer: 0,
      lastSwingRecoverySec: 0,
      activeSwing: null,
      queuedFlurry: false,
      lastSlashSlot: 1,
      rangedCooldown: 0,
      meleeCooldown: 0,
      interruptCooldown: 0,
      interruptWindup: 0,
      kitCooldown: 0,
      itemCooldown: 0,
      leapCooldown: 0,
      leapTimer: 0,
      leapUphillTimer: 0,
      hasLeapedInAir: false,
      isJumpAirborne: false,
      landTimer: 0,
      lastShotDuration: 0,
      lastHitRelAngle: 0,
      lastHitIndicatorTimer: 0,
      lastHitWasBlocked: false,
      leapVx: 0,
      leapVz: 0,
      lastLandedAt: -99,
      bhopChain: 0,
      bhopSpeedBonus: 0,
      bhopDirX: 0,
      bhopDirZ: 0,
      blocking: false,
      _wasBlocking: false,
      blockBrokenUntilRelease: false,
      blockParryTimer: 0,
      blockHeldDuration: 0,
      blockRecastCooldown: 0,
      blockStunTimer: 0,
      hitFlinchTimer: 0,
      knockVx: 0,
      knockVz: 0,
      autoRunTimer: 0,
      autoRunning: false,
      ammoHasteTimer: 0,
      camoTimer: 0,
      camHitPitch: 0,
      camLandDip: 0,
      sprinting: false,
      sprintRegenDelay: 0,
      stunTimer: 0,
      slowTimer: 0,
      immobilizedTimer: 0,
      entangledTimer: 0,
      poisonTimer: 0,
      poisonDps: 15,
      poisonTickAccum: 0,
      acidTimer: 0,
      acidDps: 30,
      acidTickAccum: 0,
      rabidTimer: 0,
      blessedTimer: 0,
      vampiricTimer: 0,
      inOfficerAura: false,
      officerAuraTimer: 0,
      camoFade: 0,
      weaponCharging: false,
      weaponChargeTime: 0,
      weaponChargeRatio: 0,
      weaponHeat: 0,
      weaponSpinupTimer: 0,
      weaponOverheatTimer: 0,
      playerAiGraceTimer: 0,
      buffFury: 0,
      buffSwift: 0,
      attackAnim: 0,
      walkPhase: Math.random() * 6,
      hitFlash: 0,
      isMoving: false,
      selected: false,
      order: { type: 'auto' },
    };
    this._applyUnitLevelStats(u);
    u.hp = u.maxHp;
    u.stamina = u.maxStamina;
    this._applyScriptModeToUnit(u);
    this._initAnimState(u);
    this.units.push(u);
    return u;
  }

  _hasOfficialPrereqBuilding(teamKey, objKey) {
    if (!objKey) return true;
    const low = String(objKey).toLowerCase();
    // Stronghold / Lair tier builders
    if (low === 'human_stronghold' || low === 'beast_lair') return true;
    if (low === 'human_stronghold2' || low === 'beast_lair2') return (this.teams[teamKey]?.tier || 1) >= 2;
    if (low === 'human_stronghold3' || low === 'beast_lair3') return (this.teams[teamKey]?.tier || 1) >= 3;
    const OBJ_TO_DEF = {
      human_armory: 'armory',
      human_arsenal: 'armory',
      human_garrison: 'garrison',
      human_research_center: 'lab',
      human_siege: 'siege',
      human_monastery: 'monastery',
      human_chemical_factory: 'chemical_factory',
      human_electric_factory: 'electric_factory',
      human_magnetic_factory: 'magnetic_factory',
      beast_nexus: 'nexus',
      beast_sublair: 'sublair',
      beast_sanctuary: 'sanctuary',
      beast_arcana: 'arcana',
      beast_charmshrine: 'sanctuary',
      beast_den: 'den',
      beast_fire_shrine: 'fire_shrine',
      beast_strata_shrine: 'strata_shrine',
      beast_entropy_shrine: 'entropy_shrine',
    };
    const defId = OBJ_TO_DEF[low];
    if (low === 'beast_charmshrine') {
      return this.hasCompletedBuilding(teamKey, 'sanctuary') || this.hasCompletedBuilding(teamKey, 'arcana');
    }
    if (defId) return this.hasCompletedBuilding(teamKey, defId);
    // If prerequisite is another weapon/item (e.g. beast_fire1 or beast_tracking_sense), check its unlock recursively
    const reqWep = Object.values(WEAPON_DEFS).find((w) => w?.objectKey?.toLowerCase() === low);
    if (reqWep) return this.isWeaponUnlocked(teamKey, reqWep.id);
    const reqItem = Object.values(TACTICAL_ITEMS).find((it) => it?.objectKey?.toLowerCase() === low);
    if (reqItem) return this.isItemUnlocked(teamKey, reqItem.id);
    return true;
  }

  isWeaponUnlocked(teamKey, weaponId) {
    const t = this.teams[teamKey];
    const wDef = WEAPON_DEFS[weaponId];
    if (!wDef) return false;
    if (
      (this.sandboxMode && teamKey === 'ally') ||
      this.scriptMode === 'deathmatch' ||
      this.scriptMode === 'instagib' ||
      this.scriptMode === 'footy' ||
      this.scriptMode === 'tag'
    ) {
      return true;
    }
    const reqTier = Math.max(wDef.minTier || 1, wDef.needBasePoints || 1);
    if (t.tier < reqTier) return false;
    if (wDef.reqBuilding && !this.hasCompletedBuilding(teamKey, wDef.reqBuilding)) return false;
    if (wDef.builder1 && !this._hasOfficialPrereqBuilding(teamKey, wDef.builder1)) return false;
    if (wDef.requirement1 && !this._hasOfficialPrereqBuilding(teamKey, wDef.requirement1)) return false;
    if (wDef.requirement2 && !this._hasOfficialPrereqBuilding(teamKey, wDef.requirement2)) return false;
    return true;
  }

  // Official Savage XR/DRX tech-tree gating for Slot [3]-[5] shop items (synced with official .object builder1/requirement1)
  isItemUnlocked(teamKey, itemId) {
    const itemDef = itemId ? TACTICAL_ITEMS[itemId] : null;
    if (!itemDef) return false;
    const isLiveDrx = Boolean(this.drxRemoteActive && !this.isNativeDemo);
    if (isLiveDrx) {
      return this.isDrxLoadoutObjectUnlocked(itemDef.objectKey, 'item', itemDef);
    }
    const t = this.teams[teamKey];
    if (!t) return false;
    if (
      (this.sandboxMode && teamKey === 'ally') ||
      this.gameMode === 'duel' ||
      Boolean(this.endgameDuel?.active) ||
      this.scriptMode === 'deathmatch' ||
      this.scriptMode === 'instagib' ||
      this.scriptMode === 'footy' ||
      this.scriptMode === 'tag'
    ) {
      return true;
    }
    const ITEM_REQ_MAP = {
      medkit: { bldg: 'armory', tier: 1 },
      ammo_pack: { bldg: 'armory', tier: 1 },
      blessed_potion: { bldg: 'monastery', tier: 1 },
      democharge: { bldg: 'chemical_factory', tier: 1 },
      landmine: { bldg: 'chemical_factory', tier: 2 },
      motion_sensor: { bldg: 'magnetic_factory', tier: 1 },
      imobilizer: { bldg: 'magnetic_factory', tier: 2 },
      disruptor: { bldg: 'electric_factory', tier: 1 },
      relocater: { bldg: 'electric_factory', tier: 2 },
      stamina_boost: { bldg: 'sanctuary', tier: 1 },
      mana_stone: { bldg: 'sanctuary', tier: 1 },
      beast_6thsense: { bldg: 'sanctuary', tier: 2 },
      beast_fire_trap: { bldg: 'fire_shrine', tier: 1 },
      beast_immolate: { bldg: 'fire_shrine', tier: 2 },
      beast_snare: { bldg: 'entropy_shrine', tier: 1 },
      beast_portal: { bldg: 'entropy_shrine', tier: 2 },
      beast_protect: { bldg: 'strata_shrine', tier: 1 },
      beast_camo: { bldg: 'strata_shrine', tier: 2 },
    };
    const req = ITEM_REQ_MAP[itemDef.id];
    const reqTier = Math.max(req?.tier || 1, itemDef.needBasePoints || 1);
    if (t.tier < reqTier) return false;
    if (itemDef.builder1) {
      const okBuilder =
        this._hasOfficialPrereqBuilding(teamKey, itemDef.builder1) ||
        (req?.bldg && this.hasCompletedBuilding(teamKey, req.bldg));
      if (!okBuilder) return false;
    } else if (req?.bldg && !this.hasCompletedBuilding(teamKey, req.bldg)) {
      return false;
    }
    if (itemDef.requirement1 && !this._hasOfficialPrereqBuilding(teamKey, itemDef.requirement1)) return false;
    if (itemDef.requirement2 && !this._hasOfficialPrereqBuilding(teamKey, itemDef.requirement2)) return false;
    return true;
  }

  redeployUnit(
    unit,
    classId,
    spawnBuildingId = null,
    weaponId = null,
    itemId = null,
    utilityItemId = null,
    packItemId = null
  ) {
    const t = this.teams[unit.team];
    const f = FACTIONS[t.faction];
    const def = f.units.find((c) => c.id === classId) || f.units[0];
    const isLiveDrx = Boolean(this.drxRemoteActive && !this.isNativeDemo);
    const freeUnlock =
      isLiveDrx ||
      this.gameMode === 'duel' ||
      Boolean(this.endgameDuel?.active) ||
      this.scriptMode === 'deathmatch' ||
      this.scriptMode === 'instagib' ||
      this.scriptMode === 'footy' ||
      this.scriptMode === 'tag';
    const techUnlocked = (!isLiveDrx && freeUnlock) || (this.sandboxMode && unit.team === 'ally');

    if (isLiveDrx) {
      if (!this.isDrxLoadoutObjectUnlocked(def.objectKey, 'unit', def)) {
        return { ok: false, reason: `${def.name} is not researched yet.` };
      }
    } else {
      if (!techUnlocked && t.tier < (def.minTier || 1)) {
        return { ok: false, reason: `Requires HQ Tier ${def.minTier}.` };
      }
      if (!techUnlocked && def.reqBuilding && !this.hasCompletedBuilding(unit.team, def.reqBuilding)) {
        return { ok: false, reason: 'Required structure not constructed yet.' };
      }
    }

    let chosenWep = WEAPON_DEFS[isLiveDrx ? (t.faction === 'beast' ? 'spit' : 'bow') : def.defaultWeapon];
    let wepCost = 0;
    if (def.allowCustomWeapon && weaponId && WEAPON_DEFS[weaponId]) {
      const candidate = WEAPON_DEFS[weaponId];
      const wepAllowed = isLiveDrx
        ? this.isDrxLoadoutObjectUnlocked(candidate.objectKey, 'weapon', candidate)
        : techUnlocked || this.isWeaponUnlocked(unit.team, weaponId);
      if (candidate.faction === t.faction && wepAllowed) {
        chosenWep = candidate;
        wepCost = freeUnlock || candidate.id === def.defaultWeapon ? 0 : candidate.cost;
      }
    } else if (!isLiveDrx && !techUnlocked && !this.isWeaponUnlocked(unit.team, chosenWep.id)) {
      chosenWep = WEAPON_DEFS[f.weaponPool[0]];
    }

    const isLoadoutObj = Boolean(itemId && typeof itemId === 'object');
    let reqUtil = utilityItemId;
    let reqTact = itemId;
    let reqPack = packItemId;
    if (isLoadoutObj) {
      reqUtil = itemId.utilityItemId ?? null;
      reqTact = itemId.tacticalItemId ?? null;
      reqPack = itemId.packItemId ?? null;
    } else if (typeof itemId === 'string' && TACTICAL_ITEMS[itemId]?.slot === 'utility' && !utilityItemId) {
      reqUtil = itemId;
      reqTact = unit.tacticalItemId;
    } else if (typeof itemId === 'string' && TACTICAL_ITEMS[itemId]?.slot === 'pack' && !packItemId) {
      reqPack = itemId;
      reqTact = unit.tacticalItemId;
    }

    const rawUtil = isLoadoutObj ? reqUtil : (reqUtil || unit.utilityItemId);
    const rawTact = isLoadoutObj ? reqTact : (reqTact || unit.tacticalItemId);
    const rawPack = isLoadoutObj ? reqPack : (reqPack || unit.packItemId);
    let nextUtil = rawUtil ? sanitizeItemForFaction(rawUtil, t.faction, 'utility') : null;
    let nextItem = rawTact ? sanitizeItemForFaction(rawTact, t.faction, 'tactical') : null;
    let nextPack = rawPack ? sanitizeItemForFaction(rawPack, t.faction, 'pack') : null;
    if (isLiveDrx || (isLoadoutObj && !techUnlocked)) {
      if (nextUtil && !this.isItemUnlocked(unit.team, nextUtil)) nextUtil = null;
      if (nextItem && !this.isItemUnlocked(unit.team, nextItem)) nextItem = null;
      if (nextPack && !this.isItemUnlocked(unit.team, nextPack)) nextPack = null;
    }

    let itemCost = 0;
    if (!freeUnlock) {
      if (nextUtil !== unit.utilityItemId && TACTICAL_ITEMS[nextUtil]) {
        itemCost += TACTICAL_ITEMS[nextUtil].cost;
      }
      if (nextItem !== unit.tacticalItemId && TACTICAL_ITEMS[nextItem]) {
        itemCost += TACTICAL_ITEMS[nextItem].cost;
      }
      if (nextPack !== unit.packItemId && TACTICAL_ITEMS[nextPack]) {
        itemCost += TACTICAL_ITEMS[nextPack].cost;
      }
    }

    const classCost = freeUnlock || (unit.classId === def.id && !unit.dead) ? 0 : def.cost;
    const totalCost = classCost + wepCost + itemCost;
    if (unit.personalGold < totalCost) {
      return { ok: false, reason: 'Insufficient Personal Gold.' };
    }
    unit.personalGold -= totalCost;

    const inActiveDuel = Boolean(this.duelState?.active || this.endgameDuel?.active);
    const wasAliveAtHq = !unit.dead && this.canEnterLoadoutAtHQ(unit).allowed;
    const spawners = this.getSpawnBuildings(unit.team);
    const chosen = spawners.find((b) => b.id === spawnBuildingId) || t.hq || spawners[0];
    if (!inActiveDuel) {
      if (!wasAliveAtHq || (spawnBuildingId && chosen && chosen.id !== t.hq?.id)) {
        const cx = chosen ? chosen.x : t.baseX;
        const cz = chosen ? chosen.z : t.baseZ;
        const angle = Math.atan2(-cx, -cz) + (Math.random() - 0.5) * 0.85;
        const clear = chosen
          ? this.findPerimeterSpawnPoint(chosen, def.radius, angle)
          : this.nav.findNearestWalkablePoint(cx, cz, def.radius, 18);
        unit.x = clear.x;
        unit.z = clear.z;
      } else if (chosen) {
        // Ensure larger warforms (Legionnaire/Catapult/Behemoth) pushed outside HQ compound OBB edge cleanly
        if (pointToBuildingOBBDist2D(unit.x, unit.z, chosen) < def.radius) {
          const pt = this.findPerimeterSpawnPoint(
            chosen,
            def.radius,
            Math.atan2(unit.x - chosen.x, unit.z - chosen.z)
          );
          unit.x = pt.x;
          unit.z = pt.z;
        }
      }
    }
    unit.y = this.heightAt(unit.x, unit.z);
    unit.vy = 0;
    unit.onGround = true;
    unit.inCommanderSeat = false;
    if (this.drxRemoteActive) this.ensureUnitClearOfBuildings(unit);

    unit.faction = t.faction;
    unit.def = def;
    unit.classId = def.id;
    unit.rigKey = def.isSiege ? null : def.rigKey;
    unit.meshKey = def.id;
    unit.name = def.name;
    unit.equippedWeapon = chosenWep;
    const baseMaxAmmo = chosenWep?.maxAmmo || chosenWep?.ammoMax || 100;
    const hasAmmoPack =
      t.faction === 'human' &&
      (nextUtil === 'ammo_pack' || nextItem === 'ammo_pack' || nextPack === 'ammo_pack');
    unit.maxAmmo = hasAmmoPack ? baseMaxAmmo * (TACTICAL_ITEMS.ammo_pack?.ammoMultiplier || 2) : baseMaxAmmo;
    unit.ammo = unit.maxAmmo;
    unit.maxMana = typeof def.maxMana === 'number' ? def.maxMana : (t.faction === 'beast' || def.id === 'chaplain' ? 100 : 0);
    unit.mana = unit.maxMana;
    unit._manaServerTickMs = 0;
    unit._manaRegenElapsedMs = 0;
    unit._manaBonusAccumMs = 0;
    unit.utilityItemId = nextUtil;
    unit._chargedUtilityId = nextUtil;
    unit.utilityCharges = nextUtil ? (TACTICAL_ITEMS[nextUtil]?.maxCharges ?? 3) : 0;
    unit.tacticalItemId = nextItem;
    unit._chargedTacticalId = nextItem;
    unit.tacticalCharges = nextItem ? (TACTICAL_ITEMS[nextItem]?.maxCharges ?? 1) : 0;
    unit.packItemId = nextPack;
    unit._chargedPackId = nextPack;
    unit.packCharges = nextPack ? (TACTICAL_ITEMS[nextPack]?.maxCharges ?? 1) : 0;
    unit.packCooldown = 0;
    unit.protectTimer = 0;
    unit.sixthSenseTimer = 0;
    unit.immolateTimer = 0;
    unit.frenzyTimer = 0;
    unit.activeSlot = def.isSiege ? 2 : 1;
    unit.radius = def.radius;
    unit.scale = def.scale;
    unit.drxScale = def.drxScale || 1.0;
    unit.sbSpeed = def.sbSpeed || 1.75;
    unit.speed = def.speed;
    unit.staminaRegenRate = def.staminaRegenRate ?? 1.0;
    this._applyUnitLevelStats(unit);
    unit.hp = unit.maxHp;
    unit.stamina = unit.maxStamina;
    unit.mana = unit.maxMana || 100;
    unit.dead = false;
    unit.respawnTimer = 0;
    unit.stunTimer = 0;
    unit.blockStunTimer = 0;
    unit.hitFlinchTimer = 0;
    unit.slowTimer = 0;
    unit.blocking = false;
    unit._wasBlocking = false;
    unit.blockBrokenUntilRelease = false;
    unit.blockParryTimer = 0;
    unit.blockHeldDuration = 0;
    unit.blockRecastCooldown = 0;
    unit.kitCooldown = 0;
    unit.itemCooldown = 0;
    unit.activeSwing = null;
    unit.queuedFlurry = false;
    unit.flurryChainStep = 0;
    unit.comboStep = 0;
    unit.comboResetTimer = 0;
    unit.comboExhausted = false;
    unit.comboExhaustTimer = 0;
    unit.lastSwingRecoverySec = 0;
    unit.knockVx = 0;
    unit.knockVz = 0;
    unit.bhopChain = 0;
    unit.bhopSpeedBonus = 0;
    unit.hasLeapedInAir = false;
    unit.isJumpAirborne = false;
    unit.landTimer = 0;
    unit.lastShotDuration = 0;
    unit.lastHitRelAngle = 0;
    unit.lastHitIndicatorTimer = 0;
    unit.lastHitWasBlocked = false;
    unit.autoRunTimer = 0;
    unit.autoRunning = false;
    unit.ammoHasteTimer = 0;
    unit.camoTimer = 0;
    unit.camHitPitch = 0;
    unit.camLandDip = 0;
    unit.sprinting = false;
    unit.sprintRegenDelay = 0;
    unit.interruptWindup = 0;
    unit.immobilizedTimer = 0;
    unit.entangledTimer = 0;
    unit.poisonTimer = 0;
    unit.poisonDps = 15;
    unit.poisonTickAccum = 0;
    unit.acidTimer = 0;
    unit.acidDps = 30;
    unit.acidTickAccum = 0;
    unit.rabidTimer = 0;
    unit.blessedTimer = 0;
    unit.vampiricTimer = 0;
    unit.inOfficerAura = false;
    unit.officerAuraTimer = 0;
    unit.camoFade = 0;
    unit.weaponCharging = false;
    unit.weaponChargeTime = 0;
    unit.weaponChargeRatio = 0;
    unit.weaponHeat = 0;
    unit.weaponSpinupTimer = 0;
    unit.weaponOverheatTimer = 0;
    unit.playerAiGraceTimer = 0;
    this._applyScriptModeToUnit(unit);
    this._initAnimState(unit);
    return { ok: true };
  }

  _applyScriptModeToUnit(u) {
    if (!u || u.isWorker || u.isNPC) return;
    const baseSpeed = u.def?.speed || 8.75;
    if (this.scriptMode === 'instagib') {
      u.equippedWeapon = {
        ...WEAPON_DEFS.coilrifle,
        id: 'coilrifle',
        damage: 9999,
        unitPierce: 1.0,
        bldPierce: 1.0,
        siegePierce: 1.0,
        cooldown: 0.90,
        maxAmmo: 100,
        gravity: 0,
        fx: { ...(WEAPON_DEFS.coilrifle.fx || {}), unblockable: true },
      };
      u.ammo = 100;
      u.maxAmmo = 100;
      u.activeSlot = 2;
      u.speed = baseSpeed * 1.3;
      u.personalGold = Math.max(u.personalGold || 0, 10000);
    } else if (this.scriptMode === 'samurai') {
      u.activeSlot = 1;
      u.speed = baseSpeed * 1.25;
    } else if (this.scriptMode === 'deathmatch') {
      u.speed = baseSpeed * 1.15;
      u.personalGold = Math.max(u.personalGold || 0, 10000);
    } else if (this.scriptMode === 'footy') {
      u.speed = baseSpeed * 1.2;
      u.personalGold = Math.max(u.personalGold || 0, 10000);
    } else if (this.scriptMode === 'tag') {
      u.activeSlot = 1;
      u.speed = baseSpeed * 1.25;
      u.personalGold = Math.max(u.personalGold || 0, 10000);
    } else if (this.scriptMode === 'elementary') {
      u.speed = baseSpeed;
      u.personalGold = Math.min(10000, u.personalGold || ECONOMY_PARAMS.clientConnectMoney);
    } else {
      u.speed = baseSpeed;
    }
  }

  applyScriptMode(modeId = 'standard') {
    const valid =
      modeId === 'instagib' ||
      modeId === 'samurai' ||
      modeId === 'deathmatch' ||
      modeId === 'footy' ||
      modeId === 'tag' ||
      modeId === 'elementary'
        ? modeId
        : 'standard';
    this.scriptMode = valid;
    this.meleeDamageMult = valid === 'samurai' ? 1.75 : 1.0;
    this.fragLimit = valid === 'deathmatch' ? 30 : valid === 'footy' ? 5 : 0;
    this.goodieMaxMoney = valid === 'elementary' ? 1000 : Number(CVARS.sv_goodieMaxMoney) || 3000;
    this.elementaryFlatLeap = Boolean(valid === 'elementary');

    if (
      valid === 'deathmatch' ||
      valid === 'instagib' ||
      valid === 'footy' ||
      valid === 'tag'
    ) {
      for (const tk of ['ally', 'enemy']) {
        const tm = this.teams[tk];
        if (!tm) continue;
        tm.tier = 3;
        tm.tech.hq_tier = 3;
        tm.tech.melee_tech = 3;
        tm.tech.ranged_tech = 3;
        tm.tech.armor_tech = 3;
        tm.gold = Math.max(tm.gold, 15000);
        tm.redstone = Math.max(tm.redstone, 15000);
      }
    }

    if (valid === 'footy') {
      this.footyBall = {
        x: 0,
        y: this.heightAt(0, 0) + 0.9,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        radius: 1.6,
        lastKicker: null,
        lastTeam: null,
      };
      this.footyScore = { ally: 0, enemy: 0, limit: 5 };
    } else {
      this.footyBall = null;
    }

    if (valid === 'tag') {
      const firstHolder =
        this.player || this.units.find((u) => !u.isWorker && !u.isNPC && !u.dead);
      this.tagState = {
        active: true,
        holderId: firstHolder ? firstHolder.id : null,
        tagTimer: 10.0,
        scores: { ally: 0, enemy: 0 },
        transferCooldown: 0,
      };
    } else {
      this.tagState = null;
    }

    for (const u of this.units) {
      if (!u.isWorker && !u.isNPC) {
        this._applyScriptModeToUnit(u);
      }
    }

    const modeLabels = {
      standard: 'Standard Rules (script/standard)',
      instagib: 'INSTAGIB MODE ACTIVE (script/instagib: 9,999-dmg Infinite Rail-Coil & 1.3x Speed)!',
      samurai: 'SAMURAI BUSHIDO MODE ACTIVE (script/samurai: 1.75x Katana Melee & Parry Stamina/HP Surge)!',
      deathmatch: 'DEATHMATCH MODE ACTIVE (script/deathmatch: All Tier 3 Free & Kill Goodie-Bag Drops)!',
      footy: 'ARTIFACT FOOTY SOCCER ACTIVE (script/footy: Kick the Artifact Ball into the Enemy HQ Goal)!',
      tag: 'CROWN TAG ARENA ACTIVE (script/tag: Strike to Capture the Tag Crown & Score Every 10s)!',
      elementary: '[SCRIPT/ELEMENTARY] Classic Savage 1.0 Elementary Ruleset Active!',
    };
    this.pushEvent(modeLabels[valid] || modeLabels.standard, 'ally');
    return this.scriptMode;
  }

  spawnGoodieBag(x, z, goldAmt = 150, ammoAmt = 10, team = null) {
    const clampedGold = clamp(Math.round(Number(goldAmt) || 150), 10, this.goodieMaxMoney || 1000);
    const bag = {
      id: this.nextEntityId++,
      x,
      y: this.heightAt(x, z) + 0.35,
      z,
      gold: clampedGold,
      ammo: Math.max(0, Math.round(Number(ammoAmt) || 10)),
      team,
      armTimer: 0.2,
      life: 30.0,
      maxLife: 30.0,
      collected: false,
    };
    this.goodieBags.push(bag);
    if (this.goodieBags.length > 24) {
      this.goodieBags.shift();
    }
    return bag;
  }

  pickupGoodieBag(unit, bag) {
    const u = unit || this.player;
    if (!u || u.dead || u.isWorker || u.isNPC || !bag || bag.collected) return false;
    if (bag.isManaShard && bag.team && u.team !== bag.team) return false;
    if (bag.isManaShard && ((u.maxMana || 0) <= 0 || (u.mana ?? 0) >= u.maxMana)) return false;
    bag.collected = true;
    bag.life = 0;
    if (bag.isManaShard) {
      const gain = bag.manaGain || 75;
      u.mana = Math.min(u.maxMana, (u.mana ?? 0) + gain);
      if (typeof this.sfx?.play === 'function') this.sfx.play('mana_kit', 0.22);
      this.addFloatingText(u.x, u.y + 2.35, u.z, `+${gain} MANA`, '#a855f7');
      return true;
    }
    const isDroppedItem = Boolean(bag.droppedItemId && TACTICAL_ITEMS[bag.droppedItemId]);
    if (isDroppedItem && bag.droppedFaction === u.faction) {
      const itemDef = TACTICAL_ITEMS[bag.droppedItemId];
      const addCh = Math.max(1, Number(bag.droppedCharges) || 1);
      const maxCh = itemDef.maxCharges || 3;
      if (bag.droppedSlot === 3) {
        u.utilityItemId = itemDef.id;
        u._chargedUtilityId = itemDef.id;
        u.utilityCharges = Math.min(maxCh, Math.max(0, u.utilityCharges || 0) + addCh);
      } else if (bag.droppedSlot === 4) {
        u.tacticalItemId = itemDef.id;
        u._chargedTacticalId = itemDef.id;
        u.tacticalCharges = Math.min(maxCh, Math.max(0, u.tacticalCharges || 0) + addCh);
      } else if (bag.droppedSlot === 5) {
        u.packItemId = itemDef.id;
        u._chargedPackId = itemDef.id;
        u.packCharges = Math.min(maxCh, Math.max(0, u.packCharges || 0) + addCh);
      }
      if (typeof this.sfx?.play === 'function') this.sfx.play('buy', 0.22);
      this.addFloatingText(u.x, u.y + 2.35, u.z, `[PICKUP] ${itemDef.name} x${addCh}`, '#38bdf8');
      if (bag.dropperId === u.id) {
        return true;
      }
    }
    const goldGain = bag.gold || 150;
    const ammoGain = bag.ammo || 10;
    this._awardPersonalGold(u, goldGain);
    if (typeof u.ammo === 'number') {
      const cap = u.maxAmmo || u.equippedWeapon?.maxAmmo || u.equippedWeapon?.ammoMax || 100;
      u.ammo = Math.min(cap, u.ammo + ammoGain);
    } else {
      u.ammo = ammoGain;
    }
    if (u.maxStamina > 0) {
      u.stamina = Math.min(u.maxStamina, (u.stamina || 0) + 35);
    }
    if (this.sfx) {
      this.sfx.play('gold', 0.24);
    }
    this.addFloatingText(u.x, u.y + 2.35, u.z, `[GOODIEBAG] +${goldGain}g`, '#facc15');
    return true;
  }

  getMappedInventorySlot(unit, hotbarSlot) {
    const s = Number(hotbarSlot);
    if (s < 3 || s > 5) return s;
    const ord = unit?.invSlotOrder;
    const mapped = ord && Number(ord[s]);
    return mapped >= 3 && mapped <= 5 ? mapped : s;
  }

  swapInventorySlots(unit, slotA, slotB) {
    const u = unit || this.player;
    const a = Number(slotA);
    const b = Number(slotB);
    if (!u || u.dead || a < 3 || a > 5 || b < 3 || b > 5 || a === b) {
      return { ok: false, reason: 'Invalid inventory slots to swap.' };
    }
    if (!u.invSlotOrder) u.invSlotOrder = { 3: 3, 4: 4, 5: 5 };
    const tmp = u.invSlotOrder[a] ?? a;
    u.invSlotOrder[a] = u.invSlotOrder[b] ?? b;
    u.invSlotOrder[b] = tmp;
    if (u.isPlayer) {
      this.pushEvent(`Swapped inventory slots [${a}] <-> [${b}].`, 'ally');
      if (typeof this.sfx?.play === 'function') this.sfx.play('click', 0.18);
    }
    return { ok: true, swapped: [a, b], invSlotOrder: { ...u.invSlotOrder } };
  }

  activateInventorySlot(unit, hotbarSlot, opts = undefined) {
    const u = unit || this.player;
    const canonical = this.getMappedInventorySlot(u, hotbarSlot);
    if (canonical === 3) return this.useSlot3Kit(u, opts);
    if (canonical === 4) return this.useSlot4Item(u, opts);
    if (canonical === 5) return this.useSlot5Item(u, opts);
    return false;
  }

  dropInventorySlot(unit, hotbarSlot = null) {
    const u = unit || this.player;
    if (!u || u.dead || u.inCommanderSeat || u.isWorker || u.isNPC) {
      return { ok: false, reason: 'Unit cannot drop items right now.' };
    }
    const candidates =
      hotbarSlot != null
        ? [Number(hotbarSlot)]
        : u.activeSlot >= 3 && u.activeSlot <= 5
          ? [u.activeSlot]
          : [3, 4, 5];
    for (const hs of candidates) {
      if (hs < 3 || hs > 5) continue;
      const canonical = this.getMappedInventorySlot(u, hs);
      let itemId = null;
      let charges = 0;
      if (canonical === 3 && !u.def?.isHealer) {
        itemId = sanitizeItemForFaction(u.utilityItemId, u.faction, 'utility');
        charges = Math.max(0, Number(u.utilityCharges ?? 0));
      } else if (canonical === 4) {
        itemId = sanitizeItemForFaction(u.tacticalItemId, u.faction, 'tactical');
        charges = Math.max(0, Number(u.tacticalCharges ?? 0));
      } else if (canonical === 5) {
        itemId = sanitizeItemForFaction(u.packItemId, u.faction, 'pack');
        charges = Math.max(0, Number(u.packCharges ?? 0));
      }
      const itemDef = itemId ? TACTICAL_ITEMS[itemId] : null;
      if (!itemDef || charges <= 0) continue;

      if (canonical === 3) u.utilityCharges = 0;
      else if (canonical === 4) u.tacticalCharges = 0;
      else if (canonical === 5) u.packCharges = 0;
      if (u.activeSlot === hs) u.activeSlot = 1;

      const fx = u.x + Math.sin(u.yaw || 0) * 1.45;
      const fz = u.z + Math.cos(u.yaw || 0) * 1.45;
      const halfGold = Math.max(25, Math.round(((itemDef.cost || 100) * charges) / Math.max(1, itemDef.maxCharges || 1) * 0.5));
      const bag = this.spawnGoodieBag(fx, fz, halfGold, 0, u.team);
      bag.armTimer = 0.75;
      bag.droppedItemId = itemDef.id;
      bag.droppedSlot = canonical;
      bag.droppedCharges = charges;
      bag.droppedFaction = u.faction;
      bag.dropperId = u.id;

      if (u.isPlayer) {
        this.pushEvent(`Dropped ${itemDef.name} (x${charges}) from slot [${hs}].`, 'ally');
        this.addFloatingText(u.x, u.y + 2.2, u.z, `DROPPED ${itemDef.name.toUpperCase()}`, '#cbd5e1');
        if (typeof this.sfx?.play === 'function') this.sfx.play('click', 0.22);
      }
      return { ok: true, hotbarSlot: hs, canonicalSlot: canonical, itemId: itemDef.id, charges, bag };
    }
    return { ok: false, reason: 'No droppable item charges in slot.' };
  }

  swapInventoryItemAtBase(unit, slotNum, nextItemId = null) {
    const u = unit || this.player;
    const s = this.getMappedInventorySlot(u, slotNum);
    if (!u || u.dead || s < 3 || s > 5) return { ok: false, reason: 'Invalid slot.' };
    const freeUnlock = this.gameMode === 'duel' || Boolean(this.endgameDuel?.active) || Boolean(this.sandboxMode && u.team === 'ally');
    if (!freeUnlock && !this.canEnterLoadoutAtHQ(u).allowed) {
      return { ok: false, reason: 'Must be at Stronghold/Lair/Armory to swap gear.' };
    }
    const cat = s === 3 ? 'utility' : s === 4 ? 'tactical' : 'pack';
    const pool = getFactionItems(u.faction, cat);
    if (!pool.length) return { ok: false, reason: 'No faction items for slot.' };
    const curId = s === 3 ? u.utilityItemId : s === 4 ? u.tacticalItemId : u.packItemId;
    const curCharges = s === 3 ? (u.utilityCharges ?? 0) : s === 4 ? (u.tacticalCharges ?? 0) : (u.packCharges ?? 0);
    let targetDef = nextItemId ? pool.find((it) => it.id === nextItemId) : null;
    if (!targetDef) {
      const idx = pool.findIndex((it) => it.id === curId);
      targetDef = pool[(idx + 1) % pool.length];
    }
    if (!targetDef || targetDef.id === curId) return { ok: false, reason: 'Already equipped.' };
    const oldDef = TACTICAL_ITEMS[curId];
    const refund =
      !freeUnlock && oldDef && curCharges > 0
        ? Math.round((oldDef.cost || 0) * 0.5 * (curCharges / Math.max(1, oldDef.maxCharges || 1)))
        : 0;
    const cost = freeUnlock ? 0 : targetDef.cost || 0;
    const netCost = Math.max(0, cost - refund);
    if (u.personalGold < netCost) {
      return { ok: false, reason: `Need ${netCost}g (have ${Math.floor(u.personalGold)}g).` };
    }
    u.personalGold = Math.max(0, u.personalGold + refund - cost);
    if (s === 3) {
      u.utilityItemId = targetDef.id;
      u._chargedUtilityId = targetDef.id;
      u.utilityCharges = targetDef.maxCharges || 3;
      u.kitCooldown = 0;
    } else if (s === 4) {
      u.tacticalItemId = targetDef.id;
      u._chargedTacticalId = targetDef.id;
      u.tacticalCharges = targetDef.maxCharges || 1;
      u.itemCooldown = 0;
    } else {
      u.packItemId = targetDef.id;
      u._chargedPackId = targetDef.id;
      u.packCharges = targetDef.maxCharges || 1;
      u.packCooldown = 0;
    }
    if (u.isPlayer) {
      this.pushEvent(`Equipped ${targetDef.name} (${cost}g, refunded ${refund}g).`, 'ally');
      if (typeof this.sfx?.play === 'function') this.sfx.play('buy', 0.22);
    }
    return { ok: true, slot: s, itemId: targetDef.id, cost, refund, personalGold: u.personalGold };
  }

  setCommanderRallyPoint(team = 'ally', x = 0, z = 0) {
    const tm = this.teams[team] || this.teams.ally;
    const rx = clamp(Number(x) || 0, -this.worldHalf + 6, this.worldHalf - 6);
    const rz = clamp(Number(z) || 0, -this.worldHalf + 6, this.worldHalf - 6);
    tm.rally = { x: rx, z: rz, until: this.time + 45 };
    this.aoeZones.push({
      x: rx,
      y: this.heightAt(rx, rz),
      z: rz,
      radius: 9.0,
      color: [1.0, 0.82, 0.24],
      life: 1.8,
      maxLife: 1.8,
    });
    for (const u of this.units) {
      if (u.team === team && !u.dead && !u.isWorker && !u.isPlayer) {
        u.order = { type: 'move', x: rx, z: rz };
      }
    }
    if (this.sfx) {
      this.sfx.play('horn', 0.22);
    }
    this.pushEvent(
      `[COMMANDER] Rally Point set at (${Math.round(rx)}, ${Math.round(rz)})!`,
      team
    );
    return tm.rally;
  }

  assignWorkersToTask(team = 'ally', taskType = 'gold') {
    const workers = this.units.filter((u) => u.team === team && u.isWorker && !u.dead);
    let count = 0;
    const normTask = String(taskType || 'gold').toLowerCase();

    for (const w of workers) {
      if (normTask === 'gold' || normTask === 'redstone') {
        const wantType = normTask === 'redstone' ? 'redstone' : 'gold';
        let bestMine = null;
        let bestD = Infinity;
        for (const m of this.mines) {
          if (m.amount <= 0) continue;
          if (m.type !== wantType) continue;
          const d = dist2D(w.x, w.z, m.x, m.z);
          if (d < bestD) {
            bestD = d;
            bestMine = m;
          }
        }
        if (!bestMine) {
          bestMine = this.mines.find((m) => m.amount > 0) || null;
        }
        if (bestMine) {
          w.order = { type: 'harvest', mineId: bestMine.id };
          count += 1;
        }
      } else {
        // 'build' or 'repair'
        let bestBldg = null;
        let bestD = Infinity;
        for (const b of this.buildings) {
          if (b.team !== team || b.hp <= 0) continue;
          if (!b.built || b.hp < b.maxHp) {
            const d = dist2D(w.x, w.z, b.x, b.z);
            if (d < bestD) {
              bestD = d;
              bestBldg = b;
            }
          }
        }
        if (!bestBldg) {
          bestBldg = this.teams[team]?.hq || this.buildings.find((b) => b.team === team && b.hp > 0);
        }
        if (bestBldg) {
          w.order = { type: 'build', targetId: bestBldg.id };
          count += 1;
        }
      }
    }
    if (this.sfx) {
      this.sfx.play(
        this.teams[team]?.faction === 'beast' ? 'worker_confirm_beast' : 'worker_confirm_human',
        0.22
      );
    }
    this.pushEvent(
      `[COMMANDER] Assigned ${count} workers to ${normTask.toUpperCase()}!`,
      team
    );
    return count;
  }

  demolishBuilding(team = 'ally', bldgId = null) {
    const tm = this.teams[team] || this.teams.ally;
    const f = FACTIONS[tm.faction] || FACTIONS.human;
    let targetBldg = null;
    if (bldgId !== null && bldgId !== undefined) {
      targetBldg = this.buildings.find(
        (b) => b.id === bldgId && b.team === team && !b.isHQ && b.hp > 0
      );
    }
    if (!targetBldg && this.selectedBuilding && this.selectedBuilding.team === team && !this.selectedBuilding.isHQ && this.selectedBuilding.hp > 0) {
      targetBldg = this.selectedBuilding;
    }
    if (!targetBldg) {
      for (let i = this.buildings.length - 1; i >= 0; i--) {
        const b = this.buildings[i];
        if (b.team === team && !b.isHQ && b.hp > 0) {
          targetBldg = b;
          break;
        }
      }
    }
    if (!targetBldg) {
      return { ok: false, reason: 'No salvageable structure selected.' };
    }
    const bDef = f.buildings.find((d) => d.id === targetBldg.defId) || null;
    const baseGold = targetBldg.def?.gold ?? bDef?.gold ?? 0;
    const baseStone = targetBldg.def?.redstone ?? bDef?.redstone ?? 0;
    const goldRefund = Math.round(Math.max(0, baseGold) * 0.5);
    const stoneRefund = Math.round(Math.max(0, baseStone) * 0.5);
    tm.gold += goldRefund;
    tm.redstone += stoneRefund;
    targetBldg.hp = 0;
    const idx = this.buildings.indexOf(targetBldg);
    if (idx >= 0) {
      this.buildings.splice(idx, 1);
    }
    if (this.selectedBuilding && this.selectedBuilding.id === targetBldg.id) {
      this.selectedBuilding = null;
    }
    if (this.sfx) {
      this.sfx.play('building_collapse', 0.26);
    }
    this.pushEvent(
      `[SALVAGE] Demolished ${targetBldg.name} — Refunded +${goldRefund} Gold & +${stoneRefund} Redstone!`,
      team
    );
    return {
      ok: true,
      buildingId: targetBldg.id,
      name: targetBldg.name,
      goldRefund,
      stoneRefund,
    };
  }

  getSurfaceMaterialAt(x, z) {
    const h = this.heightAt(x, z);
    if (this.mapDef.hasWater && h <= (this.mapDef.waterLevel ?? -2.0) + 0.35) {
      return 'water';
    }
    if (
      this.mapDef.isHolidayXmas ||
      this.mapDef.isSnow ||
      this.mapDef.id === 'winter' ||
      this.mapDef.id === 'snowblind' ||
      this.mapDef.id === 'glacierpeak' ||
      this.mapDef.id === 'glacierpoint'
    ) {
      return 'snow';
    }
    if (typeof this.mapDef.sampleWalkSurfaceFn === 'function') {
      const ws = this.mapDef.sampleWalkSurfaceFn(x, z, h);
      if (ws && ws.onSurface) return 'stone';
    }
    return 'earth';
  }

  recordDemoFrame() {
    const frame = {
      header: this.demoHeader,
      time: Number((this.time || 0).toFixed(3)),
      allyGold: this.teams.ally.gold,
      allyRedstone: this.teams.ally.redstone,
      units: this.units.map((u) => ({
        id: u.id,
        x: Number(u.x.toFixed(2)),
        y: Number(u.y.toFixed(2)),
        z: Number(u.z.toFixed(2)),
        yaw: Number((u.yaw || 0).toFixed(3)),
        hp: Math.round(u.hp),
        dead: Boolean(u.dead),
        animClip: u.animClip || 'idle',
      })),
    };
    this.demoFrames.push(frame);
    if (this.demoFrames.length > 600) {
      this.demoFrames.shift();
    }
    return frame;
  }

  applyDemoFrame(frame) {
    if (!frame || typeof frame !== 'object') return false;
    if (typeof frame.time === 'number') this.time = frame.time;
    if (typeof frame.allyGold === 'number') this.teams.ally.gold = frame.allyGold;
    if (typeof frame.allyRedstone === 'number') this.teams.ally.redstone = frame.allyRedstone;
    if (Array.isArray(frame.units)) {
      for (const fu of frame.units) {
        const u = this.units.find((x) => x.id === fu.id);
        if (!u) continue;
        u.x = fu.x;
        u.y = fu.y;
        u.z = fu.z;
        u.yaw = fu.yaw;
        u.hp = fu.hp;
        u.dead = Boolean(fu.dead);
        if (fu.animClip) u.animClip = fu.animClip;
      }
    }
    return true;
  }

  kickFootyBall(attacker, dirX = 0, dirZ = 0, force = 22) {
    if (!this.footyBall) {
      this.footyBall = {
        x: 0,
        y: this.heightAt(0, 0) + 0.9,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        radius: 1.6,
        lastKicker: null,
        lastTeam: null,
      };
    }
    const fb = this.footyBall;
    let dx = Number(dirX) || 0;
    let dz = Number(dirZ) || 0;
    if (Math.hypot(dx, dz) < 1e-4 && attacker) {
      dx = Math.sin(attacker.yaw || 0);
      dz = Math.cos(attacker.yaw || 0);
    }
    const len = Math.hypot(dx, dz) || 1;
    dx /= len;
    dz /= len;
    const effForce = Math.max(4, Number(force) || 22);
    fb.vx = dx * effForce;
    fb.vz = dz * effForce;
    fb.vy = 4.5;
    if (attacker) {
      fb.lastKicker = attacker;
      fb.lastTeam = attacker.team || 'ally';
    }
    if (this.sfx) {
      this.sfx.play('impact_structure', 0.22);
    }
    return fb;
  }

  transferTagCrown(newHolder, prevHolder = null) {
    const holder = newHolder || this.player;
    if (!holder || holder.isWorker || holder.isNPC) return null;
    if (!this.tagState) {
      this.tagState = {
        active: true,
        holderId: null,
        tagTimer: 10.0,
        scores: { ally: 0, enemy: 0 },
        transferCooldown: 0,
      };
    }
    this.tagState.active = true;
    this.tagState.holderId = holder.id;
    this.tagState.tagTimer = 10.0;
    this.tagState.transferCooldown = 1.0;
    const tk = holder.team || 'ally';
    this.tagState.scores[tk] = (this.tagState.scores[tk] || 0) + 1;
    holder.personalGold = (holder.personalGold || 0) + 150;
    if (this.sfx) {
      this.sfx.play('gold', 0.24);
    }
    const fromTxt = prevHolder && prevHolder.name ? ` from ${prevHolder.name}` : '';
    this.pushEvent(`[TAG!] ${holder.name} captured the Tag Crown${fromTxt}!`, tk);
    return this.tagState;
  }

  startTutorial(trackId = 'human_basic') {
    const validTrack =
      trackId === 'beast_basic' || trackId === 'duel_masterclass'
        ? trackId
        : 'human_basic';
    const p = this.player || this.units.find((u) => u.team === 'ally' && !u.isWorker);
    const px = p ? p.x : 0;
    const pz = p ? p.z : 0;
    const pyaw = p ? p.yaw || 0 : 0;
    const trigX = clamp(px + Math.sin(pyaw) * 10, -this.worldHalf + 10, this.worldHalf - 10);
    const trigZ = clamp(pz + Math.cos(pyaw) * 10, -this.worldHalf + 10, this.worldHalf - 10);

    const steps = [
      {
        id: '01_waypoint.trigger',
        title: 'Step 1/5: Spatial Trigger Navigation',
        objective: 'Walk or Sprint into the glowing Waypoint Trigger Ring ahead.',
        triggerX: trigX,
        triggerZ: trigZ,
        radius: 5.5,
      },
      {
        id: '02_bunnyhop.gs',
        title: 'Step 2/5: Sprint & Downhill Bunny-Hop',
        objective: 'Hold Shift to Sprint and press Space to Jump / Bunny-Hop.',
      },
      {
        id: '03_defense.gs',
        title: 'Step 3/5: Active Defense (Shield Block / Beast Leap)',
        objective:
          'Press Right-Mouse (or Ctrl+Click) in Slot [1] to Block (Human) or Pounce-Leap (Beast).',
      },
      {
        id: '04_ranged_item.gs',
        title: 'Step 4/5: Ranged Fire & Tactical Gadget',
        objective: 'Switch to Slot [2] Ranged (or Slot [4]/[5] Item) and fire/use your weapon.',
      },
      {
        id: '05_armory_complete.gs',
        title: 'Step 5/5: Economy & Armory Mastery',
        objective: 'Open the [B] Armory Loadout or click Advance to graduate with +1,000 Gold!',
      },
    ];

    this.tutorialState = {
      active: true,
      trackId: validTrack,
      stepIndex: 0,
      completed: false,
      steps,
      currentStep: steps[0],
    };
    this.pushEvent(
      `[TUTORIAL] Started ${validTrack.replace('_', ' ').toUpperCase()} — ${steps[0].title}`,
      'ally'
    );
    return this.tutorialState;
  }

  selectTutorialTrack(trackId = 'human_basic') {
    return this.startTutorial(trackId);
  }

  advanceTutorialStep() {
    if (!this.tutorialState || !this.tutorialState.active) {
      this.startTutorial(this.allyFaction === 'beast' ? 'beast_basic' : 'human_basic');
    }
    const tut = this.tutorialState;
    if (tut.completed) return tut;
    tut.stepIndex += 1;
    if (tut.stepIndex >= tut.steps.length) {
      tut.stepIndex = tut.steps.length - 1;
      tut.completed = true;
      tut.currentStep = tut.steps[tut.stepIndex];
      if (this.player) {
        this.player.personalGold = (this.player.personalGold || 0) + 1000;
      }
      if (this.sfx) {
        this.sfx.play(this.allyFaction === 'beast' ? 'levelup_beast' : 'levelup', 0.28);
      }
      this.pushEvent('[TUTORIAL] Training Complete! +1,000 Gold Awarded!', 'ally');
    } else {
      tut.currentStep = tut.steps[tut.stepIndex];
      if (this.sfx) {
        this.sfx.play('ui_forward', 0.22);
      }
      this.pushEvent(`[TUTORIAL] ${tut.currentStep.title} — ${tut.currentStep.objective}`, 'ally');
    }
    return tut;
  }

  callVote(voteType = 'promote_officer', arg = null) {
    const titles = {
      elect_commander: 'Elect Player as Team Commander',
      impeach_commander: 'Impeach Commander (Enable AI Auto-Commander)',
      promote_officer: `Promote ${this.player?.name || 'Player'} to Field Officer ★`,
      cycle_tod: 'Cycle Time-of-Day (.tod) Atmospheric Preset',
      concede_draw: 'Declare Sudden Death / Match Draw',
    };
    const title = titles[voteType] || `Vote: ${voteType}`;
    this.activeVote = {
      active: true,
      type: voteType,
      arg,
      title,
      yesVotes: 1,
      noVotes: 0,
      timeLeft: 15.0,
      passed: false,
    };
    if (this.sfx) {
      this.sfx.play('horn', 0.22);
    }
    this.pushEvent(`[VOTE] Called Vote: ${title} (Press [F1] Yes / [F2] No)`, 'ally');
    if (voteType === 'elect_commander') {
      const hasAllyRemotePeers = Boolean(
        !this.drxRemoteActive &&
          this.remotePeers &&
          Array.from(this.remotePeers.values()).some((rp) => rp && rp.team === 'ally')
      );
      if (!hasAllyRemotePeers) {
        this.activeVote.yesVotes = 2;
        this._executePassedVote(this.activeVote);
      }
    }
    return this.activeVote;
  }

  castVote(voteYes = true) {
    if (!this.activeVote || !this.activeVote.active) return false;
    if (voteYes) {
      this.activeVote.yesVotes += 1;
    } else {
      this.activeVote.noVotes += 1;
    }
    if (this.activeVote.yesVotes >= 2) {
      this._executePassedVote(this.activeVote);
    } else if (this.activeVote.noVotes >= 2) {
      this.activeVote.active = false;
      this.activeVote.passed = false;
      this.pushEvent(`[VOTE] Vote Failed: ${this.activeVote.title}`, 'warn');
    }
    return this.activeVote;
  }

  _executePassedVote(vote) {
    if (!vote || !vote.active) return false;
    vote.active = false;
    vote.passed = true;
    const type = vote.type;
    if (type === 'elect_commander') {
      this.autoCommander = false;
      if (this.player) this.enterCommanderSeat(this.player);
      if (typeof this.onCommanderElected === 'function') {
        this.onCommanderElected(vote);
      }
    } else if (type === 'impeach_commander') {
      this.autoCommander = true;
      if (this.player && this.player.inCommanderSeat) {
        this.exitCommanderSeat(this.player);
      }
    } else if (type === 'promote_officer') {
      this.promoteUnitToOfficer(this.player);
    } else if (type === 'cycle_tod') {
      const order = ['noon', 'dawn', 'dusk', 'night', 'eclipse'];
      const curIdx = Math.max(0, order.indexOf(this.todPreset || 'noon'));
      this.todPreset = order[(curIdx + 1) % order.length];
    } else if (type === 'concede_draw') {
      this.matchOver = true;
      this.winner = 'ally';
    }
    if (this.sfx) {
      this.sfx.play('levelup', 0.24);
    }
    this.pushEvent(`[VOTE PASSED] ${vote.title}!`, 'ally');
    return true;
  }

  assignSquad(unitOrSquadId = 'alpha', maybeSquadId = null) {
    const isUnitObj =
      unitOrSquadId && typeof unitOrSquadId === 'object' && typeof unitOrSquadId.id === 'number';
    const targetUnit = isUnitObj ? unitOrSquadId : this.player;
    const rawSquad = isUnitObj ? maybeSquadId || 'alpha' : String(unitOrSquadId || 'alpha');
    const squadId =
      rawSquad === 'bravo' || rawSquad === 'siege' ? rawSquad : 'alpha';
    if (!targetUnit) return null;

    targetUnit.squadId = squadId;
    targetUnit.squadCohesionBonus = true;
    let assignedBots = 0;
    for (const u of this.units) {
      if (u.team === targetUnit.team && !u.isWorker && u.id !== targetUnit.id && assignedBots < 3) {
        u.squadId = squadId;
        u.squadCohesionBonus = true;
        assignedBots += 1;
      }
    }
    this.pushEvent(
      `[SQUAD] ${targetUnit.name} joined ${squadId.toUpperCase()} Squad (+10% Stamina Cohesion)!`,
      targetUnit.team || 'ally'
    );
    return squadId;
  }

  issueOfficerOrder(orderType = 'follow_me') {
    const leader = this.player || this.units.find((u) => u.team === 'ally' && !u.isWorker);
    if (!leader) return false;
    if (!leader.squadId) {
      this.assignSquad(leader, 'alpha');
    }
    const sqId = leader.squadId || 'alpha';
    const tm = this.teams[leader.team || 'ally'];
    const enemyTm = this.teams[leader.team === 'enemy' ? 'ally' : 'enemy'];

    let targetX = leader.x;
    let targetZ = leader.z;
    if (orderType === 'attack_hq' && enemyTm) {
      targetX = enemyTm.hq ? enemyTm.hq.x : enemyTm.baseX;
      targetZ = enemyTm.hq ? enemyTm.hq.z : enemyTm.baseZ;
      if (tm) tm.rally = { x: targetX, z: targetZ, until: this.time + 25 };
    } else if (orderType === 'defend_hq' && tm) {
      targetX = tm.hq ? tm.hq.x : tm.baseX;
      targetZ = tm.hq ? tm.hq.z : tm.baseZ;
      tm.rally = { x: targetX, z: targetZ, until: this.time + 25 };
    } else if (tm) {
      tm.rally = { x: leader.x, z: leader.z, until: this.time + 20 };
    }

    for (const u of this.units) {
      if (u.team === leader.team && !u.isWorker && u.id !== leader.id && u.squadId === sqId) {
        u.order = { type: 'move', x: targetX, z: targetZ };
      }
    }
    if (this.sfx) {
      this.sfx.play(
        leader.faction === 'beast' ? 'cmd_attack_beast' : 'cmd_attack_human',
        0.24
      );
    }
    this.pushEvent(
      `[SQUAD] Officer Order (${sqId.toUpperCase()}): ${orderType}!`,
      leader.team || 'ally'
    );
    return true;
  }

  execCfgCommand(rawCmd = '') {
    const raw = String(rawCmd || '').trim();
    if (!raw) return '';
    const statements = raw
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean);
    const outLines = [];

    for (const stmt of statements) {
      const parts = stmt.split(/\s+/);
      const cmd = (parts[0] || '').toLowerCase();
      const arg1 = parts[1] || '';
      const arg2 = parts.slice(2).join(' ');

      if (cmd === 'help') {
        outLines.push(
          'Silverback Commands: help, cvarlist, set <cvar> <val>, exec <cfg>, give gold <amt>, give exp <amt>, levelup, heal, god, tod <preset>, scriptmode <mode>, tutorial <track>, callvote <type>, squad <id>, status'
        );
      } else if (cmd === 'cvarlist') {
        outLines.push(
          `p_speed=${PHYSICS_PARAMS.p_speed} p_gravity=${PHYSICS_PARAMS.p_gravity} p_jumpheight=${PHYSICS_PARAMS.p_jumpheight} p_sprintSpeed=${PHYSICS_PARAMS.p_sprintSpeed} p_maxBlockTime=${PHYSICS_PARAMS.p_maxBlockTime} p_maxBlockHoldMs=${PHYSICS_PARAMS.p_maxBlockHoldMs}`
        );
      } else if (cmd === 'set' || cmd === 'createvar') {
        const cvar = arg1;
        const valNum = Number(arg2);
        if (cvar && Object.prototype.hasOwnProperty.call(PHYSICS_PARAMS, cvar) && Number.isFinite(valNum)) {
          PHYSICS_PARAMS[cvar] = valNum;
          outLines.push(`${cvar} set to ${valNum}`);
        } else if (cvar === 'tod' || cvar === 'gfx_tod') {
          const preset = TOD_PRESETS[arg2] ? arg2 : 'noon';
          this.todPreset = preset;
          outLines.push(`${cvar} set to ${preset}`);
        } else {
          outLines.push(`${cvar} set to ${arg2}`);
        }
      } else if (cmd === 'exec') {
        const cfgName = arg1.toLowerCase();
        if (cfgName.includes('instagib')) {
          this.applyScriptMode('instagib');
          outLines.push('Executed script/instagib/Instagib.cfg (scriptMode=instagib)');
        } else if (cfgName.includes('samurai')) {
          this.applyScriptMode('samurai');
          outLines.push('Executed script/samurai/Samurai_normal.cfg (scriptMode=samurai)');
        } else if (cfgName.includes('dm') || cfgName.includes('deathmatch')) {
          this.applyScriptMode('deathmatch');
          outLines.push('Executed script/deathmatch/DM.cfg (scriptMode=deathmatch)');
        } else if (cfgName.includes('footy')) {
          this.applyScriptMode('footy');
          outLines.push('Executed script/footy/Footy.cfg (scriptMode=footy)');
        } else if (cfgName.includes('tag')) {
          this.applyScriptMode('tag');
          outLines.push('Executed script/tag/Tag.cfg (scriptMode=tag)');
        } else if (cfgName.includes('elementary')) {
          this.applyScriptMode('elementary');
          outLines.push('Executed script/elementary/elementary_normal.cfg (scriptMode=elementary)');
        } else if (cfgName.includes('dusk')) {
          this.todPreset = 'dusk';
          outLines.push('Executed world/eden2/1045.tod (todPreset=dusk)');
        } else if (cfgName.includes('night')) {
          this.todPreset = 'night';
          outLines.push('Executed world/eden2/0.tod (todPreset=night)');
        } else {
          this.applyScriptMode('standard');
          outLines.push(`Executed ${arg1 || 'main.cfg'} (scriptMode=standard)`);
        }
      } else if (cmd === 'give') {
        const what = arg1.toLowerCase();
        const amt = Math.max(1, Number(arg2) || 1000);
        if (what === 'gold' && this.player) {
          this.player.personalGold = (this.player.personalGold || 0) + amt;
          outLines.push(`Granted +${amt} Personal Gold (Total: ${this.player.personalGold})`);
        } else if ((what === 'exp' || what === 'xp') && this.player) {
          this._grantXP(this.player, amt);
          outLines.push(`Granted +${amt} XP (Lv.${this.player.level})`);
        } else {
          outLines.push(`Granted ${what} ${amt}`);
        }
      } else if (cmd === 'levelup') {
        if (this.player) {
          const nextGoal = this.getXpGoalForLevel(this.player.level, this.player.faction);
          this._grantXP(this.player, Math.max(100, nextGoal - (this.player.xp || 0) + 5));
          outLines.push(`Player leveled up to Lv.${this.player.level}`);
        }
      } else if (cmd === 'heal') {
        if (this.player) {
          this.player.hp = this.player.maxHp;
          this.player.stamina = this.player.maxStamina;
          outLines.push(`Restored ${this.player.name} to ${this.player.hp} HP / ${this.player.stamina} Stamina`);
        }
      } else if (cmd === 'god') {
        if (this.player) {
          this.player.godMode = !this.player.godMode;
          outLines.push(`God Mode: ${this.player.godMode ? 'ON' : 'OFF'}`);
        }
      } else if (cmd === 'tod') {
        const preset = TOD_PRESETS[arg1.toLowerCase()] ? arg1.toLowerCase() : 'noon';
        this.todPreset = preset;
        outLines.push(`Time-of-Day (.tod) preset set to ${preset} (${TOD_PRESETS[preset].todFile})`);
      } else if (cmd === 'scriptmode') {
        const m = this.applyScriptMode(arg1.toLowerCase());
        outLines.push(`Script mode set to ${m}`);
      } else if (cmd === 'tutorial') {
        const tut = this.startTutorial(arg1.toLowerCase() || 'human_basic');
        outLines.push(`Tutorial started: ${tut.trackId} (${tut.currentStep.id})`);
      } else if (cmd === 'callvote') {
        const v = this.callVote(arg1.toLowerCase() || 'promote_officer');
        outLines.push(`Vote called: ${v.title}`);
      } else if (cmd === 'squad') {
        const sq = this.assignSquad(this.player, arg1.toLowerCase() || 'alpha');
        outLines.push(`Assigned to ${String(sq).toUpperCase()} Squad`);
      } else if (cmd === 'codex') {
        outLines.push(
          `Savage DRX Codex: 14,193 Archive Files | 64 Extensions | 34 .s2z Archives (${ARCHIVE_CODEX.archives.length} groups, ${ARCHIVE_CODEX.objects.length} object families, ${ARCHIVE_CODEX.states.length} state families) | 6 Script Modes (standard, instagib, samurai, deathmatch, footy, tag)`
        );
      } else if (cmd === 'status') {
        outLines.push(
          `Map=${this.mapDef?.id || 'eden2'} Mode=${this.gameMode} Script=${this.scriptMode} TOD=${this.todPreset} Units=${this.units.length} Time=${this.time.toFixed(1)}s`
        );
      } else {
        outLines.push(`Executed: ${stmt}`);
      }
    }

    return outLines.join('\n');
  }

  promoteOfficer(unit) {
    if (!unit || unit.isWorker || unit.isNPC || unit.dead) return false;
    const wasOfficer = Boolean(unit.isOfficer);
    unit.isOfficer = true;
    unit.officerAuraActive = true;
    unit.inOfficerAura = true;
    unit.officerAuraTimer = 0.5;
    if (!wasOfficer && unit.isPlayer) {
      this.pushEvent('Promoted to SQUAD OFFICER! Nearby allies gain regeneration!', 'ally');
    }
    return true;
  }

  promoteUnitToOfficer(unit = this.player) {
    const target = unit || this.player;
    if (!target || target.isNPC || target.dead) return false;
    for (const u of this.units) {
      if (u.team === target.team && u.id !== target.id) {
        u.isOfficer = false;
        u.officerAuraActive = false;
      }
    }
    target.isOfficer = true;
    target.officerAuraActive = true;
    target.inOfficerAura = true;
    target.officerAuraTimer = 0.5;
    if (this.sfx) {
      this.sfx.play(target.faction === 'beast' ? 'levelup_beast' : 'levelup', 0.26);
    }
    this.pushEvent(
      `[OFFICER] ${target.name} promoted to Field Officer (+15% Command Aura)!`,
      target.team || 'ally'
    );
    return true;
  }

  issueVoiceCallout(unit = this.player, calloutId = 'need_medic') {
    const caller = unit || this.player;
    if (!caller) return false;
    const teamKey = caller.team || 'ally';
    const enemyKey = teamKey === 'ally' ? 'enemy' : 'ally';
    const tm = this.teams[teamKey];
    const enemyTm = this.teams[enemyKey];
    const allyHq = tm?.hq;
    const enemyHq = enemyTm?.hq;
    const isBeast = caller.faction === 'beast';

    let pingX = caller.x || 0;
    let pingZ = caller.z || 0;
    let pingColor = [0.22, 0.74, 0.97];
    let pingLabel = 'VOICE PING';
    let msg = '';
    let sfxCue = isBeast ? 'cmd_defend_beast' : 'cmd_defend_human';

    if (calloutId === 'need_medic') {
      msg = `[VOICE] ${caller.name}: Need a Medic / Healer at my position!`;
      pingColor = [0.29, 0.87, 0.5];
      pingLabel = 'NEED MEDIC';
      sfxCue = isBeast ? 'cmd_defend_beast' : 'cmd_defend_human';
      let nearestHelper = null;
      let bestD = Infinity;
      for (const ally of this.units) {
        if (ally.dead || ally.inCommanderSeat || ally.isWorker || ally.team !== teamKey || ally.id === caller.id) {
          continue;
        }
        const d = dist2D(caller.x, caller.z, ally.x, ally.z);
        const weight = ally.def?.isHealer ? d * 0.45 : d;
        if (weight < bestD) {
          bestD = weight;
          nearestHelper = ally;
        }
      }
      if (nearestHelper) {
        nearestHelper.order = { type: 'move', x: caller.x, z: caller.z };
        if (caller.hp < caller.maxHp && dist2D(caller.x, caller.z, nearestHelper.x, nearestHelper.z) <= 24) {
          const healAmt = Math.min(caller.maxHp - caller.hp, 65);
          caller.hp += healAmt;
          nearestHelper.hpHealed = (nearestHelper.hpHealed || 0) + healAmt;
          this.addFloatingText(caller.x, caller.y + 2.3, caller.z, `+${healAmt} MEDIC`, '#4ade80');
        }
      }
    } else if (calloutId === 'attack_base') {
      pingX = enemyHq ? enemyHq.x : enemyTm?.baseX || 0;
      pingZ = enemyHq ? enemyHq.z : enemyTm?.baseZ || 0;
      pingColor = [0.97, 0.44, 0.44];
      pingLabel = 'ATTACK BASE';
      msg = `[VOICE] ${caller.name}: Attack the Enemy ${FACTIONS[enemyTm?.faction]?.hqName || 'Stronghold'}!`;
      sfxCue = isBeast ? 'cmd_attack_beast' : 'cmd_attack_human';
      if (tm) {
        tm.rally = { x: pingX, z: pingZ, until: this.time + 25 };
      }
    } else if (calloutId === 'defend_base') {
      pingX = allyHq ? allyHq.x : tm?.baseX || 0;
      pingZ = allyHq ? allyHq.z : tm?.baseZ || 0;
      pingColor = [0.22, 0.74, 0.97];
      pingLabel = 'DEFEND BASE';
      msg = `[VOICE] ${caller.name}: Defend our ${FACTIONS[tm?.faction]?.hqName || 'Stronghold'}!`;
      sfxCue = isBeast ? 'cmd_defend_beast' : 'cmd_defend_human';
      if (tm) {
        tm.rally = { x: pingX, z: pingZ, until: this.time + 25 };
      }
    } else if (calloutId === 'need_gold') {
      pingColor = [0.98, 0.8, 0.08];
      pingLabel = 'NEED GOLD';
      msg = `[VOICE] ${caller.name}: Requesting Personal Gold for Loadout upgrade!`;
      sfxCue = 'gold';
      if (tm && tm.gold >= 300 && this.time - (caller.lastVoiceGoldAt ?? -99) >= 15) {
        tm.gold -= 150;
        this._awardPersonalGold(caller, 150);
        caller.lastVoiceGoldAt = this.time;
        this.pushEvent('[VOICE] Commander granted +150 Gold supply stipend!', teamKey);
      }
    } else if (calloutId === 'enemy_spotted') {
      const lookDist = 14;
      pingX = clamp(caller.x + Math.sin(caller.yaw || 0) * lookDist, -this.worldHalf + 6, this.worldHalf - 6);
      pingZ = clamp(caller.z + Math.cos(caller.yaw || 0) * lookDist, -this.worldHalf + 6, this.worldHalf - 6);
      pingColor = [0.98, 0.57, 0.24];
      pingLabel = 'ENEMY SPOTTED';
      msg = `[VOICE] ${caller.name}: Enemy forces spotted ahead!`;
      sfxCue = 'enemy_ping';
    } else if (calloutId === 'incoming_siege') {
      const foeSiege =
        this.units.find((u) => !u.dead && u.team !== teamKey && u.def?.isSiege) ||
        this._findNearestEnemyUnit(teamKey, caller.x, caller.z, 120);
      if (foeSiege) {
        pingX = foeSiege.x;
        pingZ = foeSiege.z;
      }
      pingColor = [0.94, 0.27, 0.27];
      pingLabel = 'INCOMING SIEGE';
      msg = `[VOICE] ${caller.name}: Incoming enemy Siege unit! Focus fire!`;
      sfxCue = 'horn';
      if (tm) {
        tm.rally = { x: pingX, z: pingZ, until: this.time + 20 };
      }
    } else {
      msg = `[VOICE] ${caller.name}: Tactical callout (${calloutId})!`;
    }

    const pingObj = {
      id: this.nextEntityId++,
      calloutId,
      team: teamKey,
      callerId: caller.id,
      x: pingX,
      y: this.heightAt(pingX, pingZ),
      z: pingZ,
      color: pingColor,
      label: pingLabel,
      life: 6.0,
      maxLife: 6.0,
    };
    this.voicePings.push(pingObj);
    if (this.voicePings.length > 16) {
      this.voicePings.shift();
    }
    if (this.sfx) {
      this.sfx.play(sfxCue, 0.24);
    }
    this.pushEvent(msg, teamKey);
    return pingObj;
  }

  _grantXP(unit, amount) {
    if (!unit || unit.isWorker || unit.isNPC) return;
    unit.xp += amount;
    while (unit.level < 25 && unit.xp >= this.getXpGoalForLevel(unit.level, unit.faction)) {
      unit.level += 1;
      this._applyUnitLevelStats(unit);
      unit.hp = Math.min(unit.maxHp, unit.hp + 35);
      if (unit.level >= 5 && !unit.isOfficer) {
        this.promoteOfficer(unit);
      }
      if (unit.isPlayer) {
        this.sfx.play(unit.faction === 'beast' ? 'levelup_beast' : 'levelup', 0.28);
        this.addFloatingText(unit.x, unit.y + 2.8, unit.z, `LEVEL ${unit.level}!`, '#38bdf8');
      }
    }
  }

  // DRX Sixth Sense: returns angle offset if an enemy assassin is sneaking behind player within 16m!
  getSixthSenseWarning() {
    const p = this.player;
    if (!p || p.dead) return null;
    if (this.drxRemoteActive) {
      const hasSixthSense =
        p.packItemId === 'beast_6thsense' ||
        p.utilityItemId === 'beast_6thsense' ||
        p.tacticalItemId === 'beast_6thsense' ||
        (Array.isArray(p.itemSlots) && p.itemSlots.includes('beast_6thsense'));
      if (!hasSixthSense) return null;
    }
    const fx = Math.sin(p.yaw);
    const fz = Math.cos(p.yaw);
    let closest = null;
    let bestD = 16.5;
    for (const u of this.units) {
      if (u.dead || u.team === p.team || u.isWorker) continue;
      if (this.drxRemoteActive && !u.isRemotePeer) continue;
      const dx = u.x - p.x;
      const dz = u.z - p.z;
      const d = Math.hypot(dx, dz);
      if (d < bestD) {
        const dot = (dx * fx + dz * fz) / (d || 1);
        if (dot < 0.15) {
          bestD = d;
          const worldAng = Math.atan2(dx, dz);
          closest = { relAngle: wrapAngle(worldAng - p.yaw), dist: d, name: u.name };
        }
      }
    }
    return closest;
  }

  // Authentic beast_6thsense.state enemy & trap sense radar query (radius = 45m)
  getDetectedEnemiesForSixthSense(u = this.player, radius = 45) {
    if (!u || u.dead) return { enemies: [], traps: [] };
    const enemies = [];
    const traps = [];
    for (const foe of this.units) {
      if (foe.dead || foe.inCommanderSeat || foe.team === u.team) continue;
      const d = dist2D(u.x, u.z, foe.x, foe.z);
      if (d <= radius) {
        enemies.push({ id: foe.id, x: foe.x, y: foe.y, z: foe.z, dist: d, name: foe.name, classId: foe.classId });
      }
    }
    for (const dep of this.deployables) {
      if (dep.team === u.team) continue;
      const d = dist2D(u.x, u.z, dep.x, dep.z);
      if (d <= radius) {
        traps.push({ id: dep.id, kind: dep.kind, x: dep.x, y: dep.y, z: dep.z, dist: d });
      }
    }
    return { enemies, traps };
  }

  getSpawnBuildings(teamKey) {
    const bSpawns = this.buildings.filter((b) => b.team === teamKey && b.hp > 0 && b.built && b.isSpawn);
    if (Array.isArray(this.props) && this.props.length > 0) {
      for (let i = 0; i < this.props.length; i++) {
        const pr = this.props[i];
        if (pr && pr.kind === 'spawnflag' && pr.team === teamKey) {
          bSpawns.push({
            id: pr.drxEntId ?? pr.id ?? (90000 + i),
            defId: 'spawnflag',
            name: pr.name || 'Spawn Flag',
            team: teamKey,
            x: pr.x,
            y: pr.y ?? this.heightAt(pr.x, pr.z),
            z: pr.z,
            hp: 1000,
            maxHp: 1000,
            radius: 2.0,
            built: true,
            isSpawn: true,
            isSpawnFlag: true,
          });
        }
      }
    }
    return bSpawns;
  }

  hasCompletedBuilding(teamKey, defId) {
    return this.buildings.some(
      (b) => b.team === teamKey && b.defId === defId && b.hp > 0 && b.built
    );
  }

  canPlaceBuilding(teamKey, bDefOrId, x, z, yaw = 0) {
    const t = this.teams[teamKey];
    if (!t) return { valid: false, reason: 'Invalid team.', blockerType: 'invalid' };
    const f = FACTIONS[t.faction];
    const bDef =
      typeof bDefOrId === 'string'
        ? f.buildings.find((b) => b.id === bDefOrId)
        : bDefOrId;
    if (!bDef) return { valid: false, reason: 'Unknown structure.', blockerType: 'invalid' };

    const bRad = bDef.radius || 4.0;
    const gy = this.heightAt(x, z);
    const candObb = getBuildingOBB(null, bDef, x, z, yaw, gy);
    const candParts = getBuildingOBBs(null, bDef, x, z, yaw, gy);
    const edgeMargin = Math.max(12, candObb.boundRadius + 3.5);
    if (Math.abs(x) > this.worldHalf - edgeMargin || Math.abs(z) > this.worldHalf - edgeMargin) {
      return { valid: false, reason: 'Too close to battlefield boundary.', blockerType: 'boundary' };
    }

    // Check center AND 8 rotated foundation pad points against water & slopes
    if (this.mapDef.hasWater && gy < this.mapDef.waterLevel + 0.35) {
      return { valid: false, reason: 'Cannot build in deep water.', blockerType: 'water' };
    }
    if (!this.isWalkableTerrain(x, z)) {
      return { valid: false, reason: 'Terrain incline is too steep for construction.', blockerType: 'slope' };
    }
    const probeX = Math.min(candObb.halfX, bRad * 1.15) * 0.85;
    const probeZ = Math.min(candObb.halfZ, bRad * 1.15) * 0.85;
    const localProbes = [
      [probeX, 0],
      [-probeX, 0],
      [0, probeZ],
      [0, -probeZ],
      [probeX * 0.92, probeZ * 0.92],
      [probeX * 0.92, -probeZ * 0.92],
      [-probeX * 0.92, probeZ * 0.92],
      [-probeX * 0.92, -probeZ * 0.92],
    ];
    for (let k = 0; k < localProbes.length; k++) {
      const lx = localProbes[k][0];
      const lz = localProbes[k][1];
      const px = x + lx * candObb.cosYaw + lz * candObb.sinYaw;
      const pz = z - lx * candObb.sinYaw + lz * candObb.cosYaw;
      if (this.mapDef.hasWater && this.heightAt(px, pz) < this.mapDef.waterLevel + 0.35) {
        return { valid: false, reason: 'Cannot build in deep water.', blockerType: 'water' };
      }
      if (!this.isWalkableTerrain(px, pz)) {
        return { valid: false, reason: 'Terrain incline is too steep for construction.', blockerType: 'slope' };
      }
    }

    if (t.tier < (bDef.minTier || 1)) {
      return { valid: false, reason: `Requires HQ Tier ${bDef.minTier}.`, blockerType: 'tier' };
    }
    if (bDef.reqBuilding) {
      const hasReq = this.buildings.some(
        (b) => b.team === teamKey && b.built && b.hp > 0 && b.defId === bDef.reqBuilding
      );
      if (!hasReq) {
        const reqDef = FACTIONS[t.faction]?.buildings?.find((d) => d.id === bDef.reqBuilding);
        const reqName = reqDef ? reqDef.name : bDef.reqBuilding;
        return { valid: false, reason: `Requires ${reqName}.`, blockerType: 'prereq' };
      }
    }
    if (t.gold < bDef.gold || t.redstone < bDef.redstone) {
      return { valid: false, reason: 'Insufficient Team Gold or Redstone.', blockerType: 'resources' };
    }

    const scaleSpan = Math.max(1, this.worldHalf / 160);
    const maxTerritory = (bDef.isDropoff || bDef.isSpawn ? 210 : 90) * scaleSpan;
    let nearFriendly = false;
    for (const b of this.buildings) {
      if (b.team === teamKey && b.hp > 0 && dist2D(x, z, b.x, b.z) <= maxTerritory) {
        nearFriendly = true;
        break;
      }
    }
    if (!nearFriendly) {
      return { valid: false, reason: 'Outside friendly command territory.', blockerType: 'territory' };
    }

    // 1. Existing structures (compound SMDL 2D SAT OBB non-overlap check — respects building rotation!)
    for (const b of this.buildings) {
      if (b.hp <= 0) continue;
      const bParts = getBuildingOBBs(b);
      let overlapB = false;
      for (let ci = 0; ci < candParts.length && !overlapB; ci++) {
        for (let bi = 0; bi < bParts.length; bi++) {
          if (obbsOverlap2D(candParts[ci], bParts[bi], 0.22)) {
            overlapB = true;
            break;
          }
        }
      }
      if (overlapB) {
        return {
          valid: false,
          reason: `Blocked by existing structure (${b.name || b.defId}).`,
          blockerType: 'building',
          blockerId: b.id,
        };
      }
    }

    // 2. Active Gold & Redstone mines (compound SMDL OBBs)
    for (const m of this.mines) {
      if (m.amount <= 0) continue;
      const mParts = getMineOBBs(m);
      let overlapM = dist2D(x, z, m.x, m.z) < m.radius + bRad + 2.2;
      for (let ci = 0; ci < candParts.length && !overlapM; ci++) {
        for (let mi = 0; mi < mParts.length; mi++) {
          if (obbsOverlap2D(candParts[ci], mParts[mi], 1.2)) {
            overlapM = true;
            break;
          }
        }
      }
      if (overlapM) {
        return {
          valid: false,
          reason: 'Too close to resource vein.',
          blockerType: 'mine',
          blockerId: m.id,
        };
      }
    }

    // 3. Living Units: Workers (Peon/Opus), Human warriors/siege, Beast warriors/siege (both teams)
    for (const u of this.units) {
      if (u.dead || u.hp <= 0 || u.inCommanderSeat) continue;
      const uRad = u.radius || 0.88;
      if (
        pointToBuildingOBBDist2D(u.x, u.z, null, bDef, x, z, yaw, gy) < uRad + 0.65
      ) {
        const blockerType = u.isWorker ? 'worker' : u.faction === 'beast' ? 'beast' : 'human';
        const label = u.isWorker
          ? u.name || 'Worker'
          : u.name || (u.faction === 'beast' ? 'Beast unit' : 'Human unit');
        return {
          valid: false,
          reason: `Cannot build on top of ${label}.`,
          blockerType,
          blockerId: u.id,
        };
      }
    }

    // 4. Living Wilderness NPCs (Monkit, Chiprel, Oschore, Bearloth, Kongor)
    for (const npc of this.npcs) {
      if (npc.dead || npc.hp <= 0) continue;
      const nRad = npc.radius || 0.9;
      if (
        pointToBuildingOBBDist2D(npc.x, npc.z, null, bDef, x, z, yaw, gy) < nRad + 0.65
      ) {
        return {
          valid: false,
          reason: `Cannot build on top of ${npc.name || 'NPC'}.`,
          blockerType: 'npc',
          blockerId: npc.id,
        };
      }
    }

    // 5. Scenery Props & Walkable Structures (trees, rocks, ruins, fences, bridges, stairs)
    for (const prop of this.props) {
      if (prop.kind === 'fordBridge') {
        const bridgeR = 4.8 * Math.max(0.5, prop.scale || 1.0);
        if (dist2D(x, z, prop.x, prop.z) < bRad + bridgeR) {
          return { valid: false, reason: 'Cannot build on bridge.', blockerType: 'prop' };
        }
        continue;
      }
      const prObbs = getPropOBBs(prop, true);
      if (prObbs.length > 0) {
        const pad = prop.kind.endsWith('tree') ? 0.0 : 0.35;
        let overlapPr = false;
        for (let pi = 0; pi < prObbs.length && !overlapPr; pi++) {
          const prObb = prObbs[pi];
          for (let ci = 0; ci < candParts.length; ci++) {
            if (obbsOverlap2D(candParts[ci], prObb, pad)) {
              overlapPr = true;
              break;
            }
          }
        }
        if (overlapPr) {
          return {
            valid: false,
            reason:
              prop.kind === 'rope_bridge02' || prop.kind === 'stairs'
                ? 'Cannot build on bridge or stairs.'
                : 'Blocked by terrain obstacle.',
            blockerType: 'prop',
          };
        }
      }
    }

    // 6. Planted Demo Charges & Tactical Deployables
    for (const dc of this.demoCharges) {
      if (
        pointToBuildingOBBDist2D(dc.x, dc.z, null, bDef, x, z, yaw, gy) < 1.35 ||
        dist2D(x, z, dc.x, dc.z) < bRad + 1.2
      ) {
        return {
          valid: false,
          reason: 'Blocked by planted explosive.',
          blockerType: 'item',
        };
      }
    }
    for (const dep of this.deployables) {
      if (pointToBuildingOBBDist2D(dep.x, dep.z, null, bDef, x, z, yaw, gy) < 1.15) {
        return {
          valid: false,
          reason: 'Blocked by deployed tactical device.',
          blockerType: 'item',
        };
      }
    }

    return { valid: true };
  }

  placeBuilding(teamKey, defId, x, z, yaw = 0) {
    const t = this.teams[teamKey];
    const f = FACTIONS[t.faction];
    const bDef = f.buildings.find((b) => b.id === defId);
    if (!bDef) return null;
    const normYaw = wrapAngle(Number(yaw) || 0);
    const check = this.canPlaceBuilding(teamKey, bDef, x, z, normYaw);
    if (!check.valid) return null;

    t.gold -= bDef.gold;
    t.redstone -= bDef.redstone;

    const initHpPct = clamp(ECONOMY_PARAMS.buildingInitialHealthPercent || 0.05, 0.01, 0.5);
    const eid = this.nextEntityId++;
    const b = {
      id: eid,
      netBldId: `bld_${Date.now().toString(36)}_${Math.floor(Math.random() * 90000 + 10000)}_${eid}`,
      team: teamKey,
      faction: t.faction,
      defId: bDef.id,
      name: bDef.name,
      meshKey: bDef.meshKey || bDef.id,
      x,
      y: this.heightAt(x, z),
      z,
      yaw: normYaw,
      scale: 1.0,
      radius: bDef.radius,
      hp: Math.max(1, Math.round(bDef.hp * initHpPct)),
      maxHp: bDef.hp,
      built: false,
      buildProgress: 0,
      buildTime: bDef.buildTime,
      buildTimeMs: bDef.buildTimeMs || bDef.buildTime * 1000,
      isHQ: false,
      isNetSynced: true,
      isDrxPending: Boolean(this.drxRemoteActive && !this.isNativeDemo),
      drxPendingUntil: this.drxRemoteActive && !this.isNativeDemo ? (this.time || 0) + 12.0 : 0,
      isSpawn: Boolean(bDef.isSpawn),
      isDropoff: Boolean(bDef.isDropoff),
      isTower: Boolean(bDef.isTower),
      attackRange: bDef.attackRange || 0,
      attackDamage: bDef.attackDamage || 0,
      attackCooldown: bDef.attackCooldown || 0.80,
      fireTimer: 0,
      hitFlash: 0,
    };
    this.buildings.push(b);
    if (teamKey === 'ally' && typeof this.onBuildingPlaced === 'function') {
      this.onBuildingPlaced(b);
    }
    if (teamKey === 'ally') {
      this.sfx.play('build', 0.22);
      this.sfx.play(t.faction === 'beast' ? 'cmd_build_beast' : 'cmd_build_human', 0.22);
      this.pushEvent(`Placed ${b.name} foundation`, 'ally');
    }

    const workers = this.units.filter((u) => u.team === teamKey && u.isWorker && !u.dead);
    let best = null;
    let bestD = Infinity;
    for (const w of workers) {
      if (w.order.type === 'build') continue;
      const d = dist2D(w.x, w.z, x, z);
      if (d < bestD) {
        bestD = d;
        best = w;
      }
    }
    if (best) best.order = { type: 'build', targetId: b.id };
    return b;
  }

  _completeHqTierUpgrade(teamKey, nextTier) {
    const t = this.teams[teamKey];
    if (!t) return;
    t.tech.hq_tier = nextTier;
    t.tier = nextTier;
    t.hqUpgrade = null;
    if (t.hq && t.hq.hp > 0) {
      const nextHqHp = ECONOMY_PARAMS.hqTierHp[t.tier - 1] || t.hq.maxHp + 12000;
      const delta = Math.max(0, nextHqHp - t.hq.maxHp);
      t.hq.maxHp = nextHqHp;
      t.hq.hp = Math.min(t.hq.maxHp, t.hq.hp + delta);
    }
    this.pushEvent(
      `${teamKey === 'ally' ? 'Allied' : 'Enemy'} ${FACTIONS[t.faction].hqName} upgraded to Tier ${t.tier}!`,
      teamKey
    );
    if (teamKey === 'ally') {
      this.sfx.play(t.faction === 'beast' ? 'levelup_beast' : 'levelup', 0.26);
    }
  }

  purchaseTech(teamKey, techId, opts = undefined) {
    const t = this.teams[teamKey];
    const up = TECH_UPGRADES.find((u) => u.id === techId);
    if (!up) return false;
    const cur = t.tech[techId] || 0;
    if (cur >= up.maxLevel) return false;

    let goldCost = 0;
    let redCost = 0;
    if (techId === 'hq_tier') {
      if (!t.hq || t.hq.hp <= 0 || t.hqUpgrade) return false;
      const nextTier = cur + 1;
      const isHuman = t.faction === 'human';
      if (nextTier === 2) {
        const reqB = isHuman ? 'armory' : 'nexus';
        if (!this.hasCompletedBuilding(teamKey, reqB)) return false;
      } else if (nextTier === 3) {
        if (t.tier < 2) return false;
        // Official human_stronghold3 & beast_lair3 require BOTH requirement1 AND requirement2
        const hasTechB = isHuman
          ? this.hasCompletedBuilding(teamKey, 'lab') && this.hasCompletedBuilding(teamKey, 'siege')
          : this.hasCompletedBuilding(teamKey, 'arcana') && this.hasCompletedBuilding(teamKey, 'den');
        if (!hasTechB) return false;
      }
      // Tier 1->2 = 750 Redstone (human_stronghold2/beast_lair2), Tier 2->3 = 1500 Redstone
      const idx = Math.max(0, cur - 1);
      redCost = up.tierCostsRedstone ? (up.tierCostsRedstone[idx] ?? 750) : ECONOMY_PARAMS.hqTierStoneCost[cur] || 750;
      goldCost = up.tierCostsGold ? (up.tierCostsGold[idx] ?? 0) : 0;
    } else {
      const mult = cur + 1;
      goldCost = Math.round(up.gold * (1 + (mult - 1) * 0.45));
      redCost = Math.round(up.redstone * (1 + (mult - 1) * 0.45));
    }
    if (t.gold < goldCost || t.redstone < redCost) return false;

    t.gold -= goldCost;
    t.redstone -= redCost;

    if (techId === 'hq_tier') {
      const nextTier = cur + 1;
      const researchMs =
        ECONOMY_PARAMS.hqTierResearchTimeMs?.[nextTier - 1] ?? (nextTier === 2 ? 80000 : 120000);
      if (opts && opts.instant) {
        this._completeHqTierUpgrade(teamKey, nextTier);
      } else {
        const researchSec = Math.max(0.1, researchMs / 1000);
        t.hqUpgrade = { targetTier: nextTier, remaining: researchSec, total: researchSec };
        if (teamKey === 'ally') {
          this.pushEvent(
            `Upgrading ${FACTIONS[t.faction].hqName} to Tier ${nextTier} (${Math.round(researchSec)}s)...`,
            'ally'
          );
        }
      }
      if (teamKey === 'ally') this.sfx.play('buy', 0.24);
      return true;
    }

    t.tech[techId] = cur + 1;
    if (techId === 'armor_tech') {
      for (const u of this.units) {
        if (u.team === teamKey && !u.isWorker && !u.dead) {
          this._applyUnitLevelStats(u);
        }
      }
      if (teamKey === 'ally') this.pushEvent(`Researched ${up.name} Lv.${t.tech[techId]}`, 'ally');
    } else if (teamKey === 'ally') {
      this.pushEvent(`Researched ${up.name} Lv.${t.tech[techId]}`, 'ally');
    }
    if (teamKey === 'ally') this.sfx.play('buy', 0.24);
    return true;
  }

  _countTeamWorkers(teamKey) {
    const t = this.teams[teamKey];
    let existing = 0;
    for (const u of this.units) {
      if (u.team === teamKey && u.isWorker) existing++;
    }
    return existing + (Array.isArray(t?.workerQueue) ? t.workerQueue.length : 0);
  }

  trainWorkerCmd(teamKey) {
    const t = this.teams[teamKey];
    const wkCfg = ECONOMY_PARAMS.worker;
    if (!Array.isArray(t.workerQueue)) t.workerQueue = [];
    if (this._countTeamWorkers(teamKey) >= (wkCfg.maxPopulation || 10)) return false;
    if (t.redstone < wkCfg.costStone || t.gold < wkCfg.costGold) return false;
    t.redstone -= wkCfg.costStone;
    t.gold -= wkCfg.costGold;
    const trainSecs = Math.max(0.1, (wkCfg.researchTimeMs || 10000) / 1000);
    t.workerQueue.push({ remaining: trainSecs, total: trainSecs });
    if (teamKey === 'ally') {
      this.sfx.play(
        t.faction === 'beast' ? 'worker_confirm_beast' : 'worker_confirm_human',
        0.22
      );
      this.pushEvent(
        `Training ${FACTIONS[t.faction].workerName} (${Math.round(trainSecs)}s)... (${wkCfg.costStone}R)`,
        'ally'
      );
    }
    return true;
  }

  castCommanderPower(teamKey, powerId, x, z) {
    const t = this.teams[teamKey];
    if (!t) return false;
    // 1. Official faction-specific commander upgrades from OFFICIAL_UPGRADES (params.json objclass='upgrade')
    const offUp = OFFICIAL_UPGRADES[powerId];
    if (offUp) {
      if (offUp.faction && offUp.faction !== t.faction) return false;
      const actCost = offUp.activateCost || {};
      const goldCost = Number(actCost.gold || 0);
      const stoneCost = Number(actCost.stone || 0);
      if (goldCost > 0 && (t.gold || 0) < goldCost) return false;
      if (stoneCost > 0 && (t.redstone || 0) < stoneCost) return false;
      // Enforce elemental resource pool costs when team resourcePools object tracks them
      const elemKeys = ['chemical', 'electric', 'magnetic', 'fire', 'strata', 'entropy'];
      if (t.resourcePools && typeof t.resourcePools === 'object' && !Array.isArray(t.resourcePools)) {
        for (const ek of elemKeys) {
          const eCost = Number(actCost[ek] || 0);
          if (eCost > 0 && typeof t.resourcePools[ek] === 'number' && t.resourcePools[ek] < eCost) {
            return false;
          }
        }
        for (const ek of elemKeys) {
          const eCost = Number(actCost[ek] || 0);
          if (eCost > 0 && typeof t.resourcePools[ek] === 'number') {
            t.resourcePools[ek] = Math.max(0, t.resourcePools[ek] - eCost);
          }
        }
      }
      if (goldCost > 0) t.gold -= goldCost;
      if (stoneCost > 0) t.redstone -= stoneCost;
      const durSec = Math.max(1, (offUp.durationMs || 10000) / 1000);
      const rad = offUp.radius || 14;
      const gy = this.heightAt(x, z);
      const col =
        offUp.faction === 'beast'
          ? [0.96, 0.48, 0.16]
          : [0.35, 0.78, 1.0];
      this.aoeZones.push({ x, y: gy, z, radius: rad, color: col, life: 1.8, maxLife: 1.8 });
      if (powerId === 'human_drop_ammo' || powerId === 'human_drop_health') {
        if (!Array.isArray(this.goodieBags)) this.goodieBags = [];
        this.goodieBags.push({
          id: `cmd_drop_${Date.now()}_${Math.floor(Math.random() * 1e6)}`,
          x,
          y: gy,
          z,
          team: teamKey,
          dropperId: null,
          gold: 0,
          ammo: powerId === 'human_drop_ammo' ? 20 : 0,
          healAmt: powerId === 'human_drop_health' ? (offUp.heal || 150) : 0,
          ttl: 45.0,
        });
      }
      for (const u of this.units) {
        if (u.team !== teamKey || u.dead) continue;
        if (dist2D(u.x, u.z, x, z) <= rad) {
          if (powerId === 'human_magnetic_shield' || powerId === 'beast_fire_shield') {
            u.buffShield = Math.max(u.buffShield || 0, durSec);
            u.shieldType = powerId;
            if (powerId === 'human_magnetic_shield') {
              u.magShieldTimer = Math.max(u.magShieldTimer || 0, durSec);
            } else {
              u.beastShieldTimer = Math.max(u.beastShieldTimer || 0, durSec);
            }
          } else if (powerId === 'human_electrify') {
            u.buffFury = Math.max(u.buffFury || 0, durSec);
          } else if (powerId === 'human_adrenaline') {
            u.buffSwift = Math.max(u.buffSwift || 0, durSec);
            u.stamina = Math.max(u.stamina || 0, u.maxStamina || 100);
          } else if (powerId === 'beast_recharge') {
            if ((u.maxMana || 0) > 0) u.mana = Math.min(u.maxMana, (u.mana || 0) + (offUp.manaRestore || 60));
          } else if (powerId === 'beast_guardian_health') {
            u.hp = Math.min(u.maxHp, u.hp + (offUp.healPerSec || 8) * durSec);
          } else if (powerId === 'beast_guardian_mana') {
            if ((u.maxMana || 0) > 0) u.mana = Math.min(u.maxMana, (u.mana || 0) + (offUp.manaPerSec || 4) * durSec);
          } else if (powerId === 'beast_guardian_stamina') {
            u.stamina = Math.min(u.maxStamina || 100, (u.stamina || 0) + (offUp.staminaPerSec || 12) * durSec);
          } else if (powerId === 'human_drop_health') {
            u.hp = Math.min(u.maxHp, u.hp + (offUp.heal || 150));
          } else if (powerId === 'human_drop_ammo') {
            if (u.equippedWeapon?.maxAmmo > 0) u.ammo = u.equippedWeapon.maxAmmo;
          }
        }
      }
      if (offUp.pool && offUp.amount) {
        if (!t.resourcePools) t.resourcePools = {};
        t.resourcePools[offUp.pool] = (t.resourcePools[offUp.pool] || 0) + offUp.amount;
      }
      if (powerId === 'human_eject_vehicle' || powerId === 'ejectvehicle') {
        for (const foe of this.units) {
          if (foe.dead || foe.team === teamKey || !foe.def?.isSiege) continue;
          if (dist2D(x, z, foe.x, foe.z) <= rad + (foe.radius || 1.2)) {
            foe.stunTimer = Math.max(foe.stunTimer || 0, 4.0);
          }
        }
      }
      const cmdXp = Number(CVARS?.sv_xp_commander_power ?? 15);
      t.commanderXp = (t.commanderXp || 0) + cmdXp;
      if (this.player && this.player.team === teamKey && this.player.inCommanderSeat && typeof this._grantXp === 'function') {
        this._grantXp(this.player, cmdXp);
      }
      if (teamKey === 'ally') {
        this.pushEvent(`Commander activated ${offUp.name} (${durSec}s)!`, 'ally');
        this.sfx?.play?.(t.faction === 'beast' ? 'cmd_defend_beast' : 'cmd_defend_human', 0.24);
      }
      return true;
    }

    const pow = COMMANDER_POWERS.find((p) => p.id === powerId);
    if (!pow || t.mana < pow.mana) return false;
    t.mana -= pow.mana;

    const gy = this.heightAt(x, z);
    this.aoeZones.push({
      x,
      y: gy,
      z,
      radius: pow.radius,
      color: pow.color,
      life: 1.8,
      maxLife: 1.8,
    });

    if (powerId === 'rally') {
      t.rally = { x, z, until: this.time + pow.duration };
      const hasNearbyOfficer = this.units.some(
        (u) => !u.dead && u.team === teamKey && u.isOfficer && dist2D(u.x, u.z, x, z) <= pow.radius
      );
      if (!hasNearbyOfficer) {
        let bestUnit = null;
        for (const u of this.units) {
          if (u.dead || u.team !== teamKey || u.isWorker || u.isNPC) continue;
          if (dist2D(u.x, u.z, x, z) <= pow.radius) {
            if (!bestUnit || u.level > bestUnit.level || (u.level === bestUnit.level && u.isPlayer)) {
              bestUnit = u;
            }
          }
        }
        if (bestUnit) this.promoteOfficer(bestUnit);
      }
      if (teamKey === 'ally') {
        this.sfx.play('horn', 0.24);
        this.sfx.play(t.faction === 'beast' ? 'cmd_attack_beast' : 'cmd_attack_human', 0.24);
        this.pushEvent('Officer Assault Beacon projected onto battlefield!', 'ally');
      }
      return true;
    }

    for (const u of this.units) {
      if (u.team !== teamKey || u.dead) continue;
      if (dist2D(u.x, u.z, x, z) <= pow.radius) {
        if (powerId === 'heal') {
          u.hp = Math.min(u.maxHp, u.hp + 155);
          this.addFloatingText(u.x, u.y + 2.4, u.z, '+155', '#4ade80');
        } else if (powerId === 'fury') {
          u.buffFury = pow.duration;
        } else if (powerId === 'swift') {
          u.buffSwift = pow.duration;
          u.stamina = Math.max(u.stamina, u.maxStamina || 100);
        }
      }
    }
    if (teamKey === 'ally') {
      if (powerId === 'heal') {
        this.sfx.play('arise', 0.26);
      } else {
        this.sfx.play(t.faction === 'beast' ? 'cmd_defend_beast' : 'cmd_defend_human', 0.24);
      }
      this.pushEvent(`Commander cast ${pow.name}!`, 'ally');
    }
    return true;
  }

  // --- COMBAT & ITEMS ---
  // Authentic game64.so / .object Weapon Charge-Up System (human_discharger.object chargeTime 1000ms +damage;
  // beast_fire3.object chargeTime 2250ms +velocity +damage +blastradius; human_bow.object chargeTime 800ms +velocity)
  startWeaponCharge(u) {
    if (
      !u ||
      u.dead ||
      u.inCommanderSeat ||
      u.duelSpectating ||
      u.isWorker ||
      u.blocking ||
      u.stunTimer > 0 ||
      u.rangedCooldown > 0
    ) {
      return false;
    }
    const r = u.equippedWeapon || WEAPON_DEFS[u.def?.defaultWeapon];
    if (!r || !r.chargeTimeMs) return false;
    if (this.scriptMode !== 'instagib') {
      if ((r.maxAmmo || 0) > 0) {
        if (typeof u.ammo !== 'number') u.ammo = r.maxAmmo;
        if (u.ammo <= 0) return false;
      }
      if ((r.manaCost || 0) > 0 && (u.mana ?? 0) < r.manaCost) {
        return false;
      }
    }
    if (!u.weaponCharging) {
      u.activeSlot = 2;
      u.weaponCharging = true;
      u.weaponChargeTime = 0;
      u.weaponChargeRatio = 0;
      u.spinupRatio = (r.spinupTimeMs || 0) > 0 ? 0 : 1;
      u.weaponChargeMaxMs = r.chargeTimeMs;
      u.weaponChargeWepId = r.id;
      if (u.isPlayer && this.sfx) {
        const chgSfx =
          r.id === 'discharger'
            ? 'flux'
            : r.id === 'bow' || r.id === 'sniperbow'
              ? 'bow_draw'
              : r.id === 'fireball'
                ? 'fire'
                : r.id === 'lightning'
                  ? 'lightning'
                  : 'bow_draw';
        this.sfx.play(chgSfx, 0.16);
      }
    }
    return true;
  }

  updateWeaponCharge(u, dt) {
    if (!u || !u.weaponCharging) return 0;
    const r = u.equippedWeapon || WEAPON_DEFS[u.def?.defaultWeapon];
    if (
      !r ||
      !r.chargeTimeMs ||
      u.dead ||
      u.inCommanderSeat ||
      u.blocking ||
      u.stunTimer > 0 ||
      u.activeSlot !== 2
    ) {
      u.weaponCharging = false;
      u.weaponChargeTime = 0;
      u.weaponChargeRatio = 0;
      return 0;
    }
    const maxSec = Math.max(0.1, r.chargeTimeMs / 1000);
    u.weaponChargeTime = Math.min(maxSec + 4.0, (u.weaponChargeTime || 0) + dt);
    u.weaponChargeRatio = clamp(u.weaponChargeTime / maxSec, 0, 1);
    const spinMs = r.spinupTimeMs || 0;
    u.spinupRatio = spinMs > 0 ? clamp((u.weaponChargeTime * 1000) / spinMs, 0, 1) : 1;
    return u.weaponChargeRatio;
  }

  releaseWeaponCharge(u, aimDirX, aimDirY, aimDirZ) {
    if (!u || !u.weaponCharging) return false;
    const r = u.equippedWeapon || WEAPON_DEFS[u.def?.defaultWeapon];
    const spinMs = r?.spinupTimeMs || 0;
    const heldMs = (u.weaponChargeTime || 0) * 1000;
    const ratio = clamp(u.weaponChargeRatio || 0, 0, 1);
    u.weaponCharging = false;
    u.weaponChargeTime = 0;
    u.weaponChargeRatio = 0;
    u.spinupRatio = 0;
    if (spinMs > 0 && heldMs + 1e-3 < spinMs) {
      return false;
    }
    return this.fireRanged(u, aimDirX, aimDirY, aimDirZ, { chargeRatio: ratio });
  }

  fireRanged(u, aimDirX, aimDirY, aimDirZ, opts = undefined) {
    if (
      u.dead ||
      u.inCommanderSeat ||
      u.duelSpectating ||
      u.isWorker ||
      u.blocking ||
      u.stunTimer > 0 ||
      (u.immobilizedTimer || 0) > 0 ||
      (u.disruptedTimer || 0) > 0 ||
      u.rangedCooldown > 0 ||
      (u.weaponOverheatTimer || 0) > 0
    ) {
      return false;
    }
    if (
      (this.duelState?.active && this.duelState.meleeOnly) ||
      (this.endgameDuel?.active && this.endgameDuel.meleeOnly) ||
      this.scriptMode === 'samurai' ||
      this.scriptMode === 'tag'
    ) {
      if (u.isPlayer) {
        u.rangedCooldown = 0.45;
        const msg =
          this.scriptMode === 'samurai'
            ? 'Samurai Bushido Mode: Melee Katana/Blade Combat Only!'
            : this.scriptMode === 'tag'
              ? 'Crown Tag Mode: Melee Combat Only!'
              : 'MELEE ONLY DUEL!';
        this.addFloatingText(u.x, u.y + 2.35, u.z, msg, '#facc15');
        if (this.scriptMode === 'samurai' || this.scriptMode === 'tag') {
          this.pushEvent(msg, 'warn');
        }
      }
      return false;
    }
    if (this.scriptMode === 'instagib') {
      u.equippedWeapon = {
        ...WEAPON_DEFS.coilrifle,
        id: 'coilrifle',
        damage: 9999,
        unitPierce: 1.0,
        bldPierce: 1.0,
        siegePierce: 1.0,
        cooldown: 0.90,
        maxAmmo: 100,
        gravity: 0,
        fx: { ...(WEAPON_DEFS.coilrifle.fx || {}), unblockable: true },
      };
      u.ammo = 100;
    }
    const r = u.equippedWeapon || WEAPON_DEFS[u.def.defaultWeapon];
    // Enforce ammo (Human ranged) & mana (Beast spells / Chaplain heal rod) checks & consumption
    if ((r.maxAmmo || 0) > 0 && typeof u.ammo === 'number') {
      if (u.ammo <= 0) {
        if (u.isPlayer) {
          u.rangedCooldown = 0.35;
          this.addFloatingText(u.x, u.y + 2.25, u.z, 'OUT OF AMMO!', '#f97316');
        }
        return false;
      }
      u.ammo = Math.max(0, u.ammo - 1);
      // Official game64.so (exp_human_repeater_items, exp_human_bow_charge): auto-switch back to Slot 1 melee when ranged ammo hits 0
      if (u.ammo === 0 && !u.def?.isSiege && u.activeSlot === 2) {
        u.activeSlot = 1;
      }
    }
    if ((r.manaCost || 0) > 0 && (u.maxMana || 0) > 0 && typeof u.mana === 'number') {
      if (u.mana < r.manaCost) {
        if (u.isPlayer) {
          u.rangedCooldown = 0.35;
          this.addFloatingText(u.x, u.y + 2.25, u.z, 'LOW MANA!', '#38bdf8');
        }
        return false;
      }
      u.mana = Math.max(0, u.mana - r.manaCost);
    }

    const cFlags = Array.isArray(r.chargeFlags) ? r.chargeFlags : [];
    const hasChargeFlag = (tok) => cFlags.includes(tok) || cFlags.includes('+' + tok);
    let chargeRatio = (r.chargeTimeMs || 0) > 0 ? 0.0 : 1.0;
    if (opts && typeof opts.chargeRatio === 'number') {
      chargeRatio = clamp(opts.chargeRatio, 0, 1);
    } else if (u.weaponCharging) {
      chargeRatio = clamp(u.weaponChargeRatio || 0, 0, 1);
    }
    u.weaponCharging = false;
    u.weaponChargeTime = 0;
    u.weaponChargeRatio = 0;

    // Silverback chargeFlags use '-flag' to disable a modifier and '+flag' to enable it.
    // Only '+damage' scales damage with chargeRatio; '-damage' (bow, sniperbow) keeps full base damage.
    const minDmgFrac = typeof r.minDamageRatio === 'number' ? r.minDamageRatio : 0.25;
    const dmgChargeScale = hasChargeFlag('damage')
      ? minDmgFrac + (1 - minDmgFrac) * chargeRatio
      : 1.0;
    const projSpeed = hasChargeFlag('velocity')
      ? (r.minSpeed ?? r.speed * 0.5) + (r.speed - (r.minSpeed ?? r.speed * 0.5)) * chargeRatio
      : r.speed;
    const projSplash = hasChargeFlag('blastradius')
      ? (r.minSplash ?? (r.splash || 0) * 0.5) +
        ((r.splash || 0) - (r.minSplash ?? (r.splash || 0) * 0.5)) * chargeRatio
      : r.splash || 0;

    const hasteMult = (u.ammoHasteTimer || 0) > 0 ? 0.75 : 1.0;
    const baseRangedCd = r.cooldown * hasteMult;
    // Sub-frame remainder carry-over for continuous 50ms beams (fluxgun, surge) & 64ms streams (blaze, beast_blaze)
    const cdOverrun = r.isContinuous && (u._rangedCdOverrun || 0) > 0 ? Math.min(baseRangedCd * 0.5, u._rangedCdOverrun) : 0;
    u._rangedCdOverrun = 0;
    // On live 20Hz (50ms) Silverback64 servers, SV_WeaponFire checks gametime >= nextFireTime on discrete 50ms ticks
    // (empirically verified: beast_fire1 700ms -> ~735ms, beast_heal 850ms -> ~875ms).
    u.rangedCooldown =
      this.drxRemoteActive && !this.isNativeDemo && u === this.player
        ? Math.ceil(baseRangedCd / 0.05 - 1e-6) * 0.05 + 0.025
        : Math.max(0.01, baseRangedCd - cdOverrun);
    u.lastShotDuration = u.rangedCooldown;
    u.camoTimer = 0;
    u.attackAnim = 0.45;
    u.lastSlashSlot = 2;
    this._triggerActionAnim(u, 'ranged_fire', u.def?.isSiege ? 1.05 : 0.44, 0.09);

    const t = this.teams[u.team];
    const dmgMult =
      (1 + t.tech.ranged_tech * 0.2) * (u.buffFury > 0 ? 3.0 : 1.0) * dmgChargeScale;

    const muzzleY = u.y + (u.def?.eyeHeight || 1.25) * 0.76 * (u.scale || 1);
    const len = Math.hypot(aimDirX, aimDirY, aimDirZ) || 1;
    let dx = aimDirX / len;
    let dy = aimDirY / len;
    let dz = aimDirZ / len;
    const seq = ++this._fxShotSeq;

    // Authentic human_repeater.object & human_fluxgun.object heatFlags (+accuracy +inverse: spread SHRINKS as heat builds!)
    const hFlags = Array.isArray(r.heatFlags) ? r.heatFlags : [];
    const isInverseHeat = hFlags.includes('inverse') || hFlags.includes('+inverse');
    const heatNorm = clamp(u.weaponHeat || 0, 0, 1);
    const heatSpread =
      r.heatPerShot > 0 ? (isInverseHeat ? 1.0 - heatNorm : heatNorm) * (r.maxHeatSpread || 0.14) : 0;
    if (r.heatPerShot > 0) {
      u.weaponHeat = clamp((u.weaponHeat || 0) + r.heatPerShot, 0, 1);
      if (u.weaponHeat >= 1.0 && r.overheatTimeMs > 0) {
        u.weaponOverheatTimer = r.overheatTimeMs / 1000;
      }
    }
    if ((r.spinupTimeMs || 0) > 0 && !(r.chargeTimeMs > 0)) {
      u.spinupRatio = clamp((u.spinupRatio || 0) + Math.max(0.25, ((r.cooldown || 0.08) * 1000) / r.spinupTimeMs), 0, 1);
    }

    const fxCfg = r.fx || {};
    const pellets = Math.max(1, Number(r.pellets) || 1);
    // Hydrated params.json accuracy (0..1): accuracy < 1 introduces authentic angular spread
    const accSpread =
      typeof r.accuracy === 'number' && r.accuracy > 0 && r.accuracy < 1.0
        ? (1.0 - r.accuracy) * 0.14
        : 0;
    // Deterministic organic cone weave for single-stream flamethrowers + Repeater heat spread + accuracy spread;
    // skip global base-aim weave when pellets > 1 so multi-pellet patterns stay centered on the crosshair!
    const totalSpread = (accSpread > 0 ? accSpread : (r.spread || 0)) + heatSpread;
    if (totalSpread > 0 && pellets === 1) {
      const rightX = dz;
      const rightZ = -dx;
      const rLen = Math.hypot(rightX, rightZ) || 1;
      const rx = rightX / rLen;
      const rz = rightZ / rLen;
      const wHoriz = Math.sin(seq * 1.85) * totalSpread * 0.72;
      const wVert = Math.cos(seq * 2.35) * totalSpread * 0.36;
      dx += rx * wHoriz;
      dy += wVert;
      dz += rz * wHoriz;
      const nLen = Math.hypot(dx, dy, dz) || 1;
      dx /= nLen;
      dy /= nLen;
      dz /= nLen;
    }

    const baseDx = dx;
    const baseDy = dy;
    const baseDz = dz;
    // Full 3D orthonormal right/up basis so steep pitch angles never collapse multi-pellet vertical scatter
    let refX = 0, refY = 1, refZ = 0;
    if (Math.abs(baseDy) > 0.96) { refX = 1; refY = 0; refZ = 0; }
    let baseRx = baseDy * refZ - baseDz * refY;
    let baseRy = baseDz * refX - baseDx * refZ;
    let baseRz = baseDx * refY - baseDy * refX;
    const baseRLen = Math.hypot(baseRx, baseRy, baseRz) || 1;
    baseRx /= baseRLen; baseRy /= baseRLen; baseRz /= baseRLen;
    const baseUx = baseRy * baseDz - baseRz * baseDy;
    const baseUy = baseRz * baseDx - baseRx * baseDz;
    const baseUz = baseRx * baseDy - baseRy * baseDx;

    for (let pi = 0; pi < pellets; pi++) {
      let pdx = baseDx;
      let pdy = baseDy;
      let pdz = baseDz;
      if (pellets > 1) {
        // Centered multi-pellet shotgun spread (pi=0 fires dead-center; remaining pellets fill inner & outer rings)
        const cone = accSpread > 0 ? accSpread : (r.spread || 0.08);
        const ang = (pi / pellets) * Math.PI * 2 + (seq % 7) * 0.41;
        const ring = pi === 0 ? 0.0 : 0.28 + 0.72 * (((pi - 1) % 3) / 2);
        const offH = Math.cos(ang) * cone * ring;
        const offV = Math.sin(ang) * cone * ring;
        pdx += baseRx * offH + baseUx * offV;
        pdy += baseRy * offH + baseUy * offV;
        pdz += baseRz * offH + baseUz * offV;
        const pLen = Math.hypot(pdx, pdy, pdz) || 1;
        pdx /= pLen;
        pdy /= pLen;
        pdz /= pLen;
      }
      const sx = u.x + pdx * (u.radius + 0.5);
      const sy = muzzleY + pdy * 0.4;
      const sz = u.z + pdz * (u.radius + 0.5);
      const horiz = Math.hypot(pdx, pdz);

      this.projectiles.push({
        ownerId: u.id,
        team: u.team,
        weaponId: r.id,
        chargeRatio,
        originX: u.x,
        originZ: u.z,
        x: sx,
        y: sy,
        z: sz,
        prevX: sx,
        prevY: sy,
        prevZ: sz,
        vx: pdx * projSpeed,
        vy: pdy * projSpeed,
        vz: pdz * projSpeed,
        speed: projSpeed,
        gravity: r.gravity,
        bounce: Number(r.bounce || 0),
        bouncesLeft: Number(r.bounce || 0) > 0 ? 3 : 0,
        hitWorld: r.hitWorld || (Number(r.bounce || 0) > 0 ? 'bounce' : 'die'),
        hitBlock: r.hitBlock || null,
        damageFlags: Array.isArray(r.damageFlags) ? r.damageFlags : [],
        baseDamage: r.damage > 0 ? Math.max(1, Math.round(r.damage * dmgMult)) : 0,
        damage: r.damage > 0 ? Math.max(1, Math.round(r.damage * (r.unitPierce ?? 1.0) * dmgMult)) : 0,
        unitPierce: r.unitPierce ?? 1.0,
        bldPierce: r.bldPierce ?? r.bldgMult ?? 0.5,
        siegePierce: r.siegePierce ?? 1.0,
        healAlly: r.healAlly || 0,
        splash: projSplash,
        pierce: Boolean(r.pierce),
        distScale: Boolean(r.distScale),
        homing: Boolean(r.homing),
        unblockable: Boolean(fxCfg.unblockable),
        slowDuration: r.slowDuration || 0,
        transferHealth: r.transferHealth || 0,
        staminaDrain: r.staminaDrain || 0,
        manaTransfer: r.manaTransfer || 0,
        poisonDps: r.poisonDps || 0,
        poisonDuration: r.poisonDuration || 0,
        acidDps: r.acidDps || 0,
        acidDuration: r.acidDuration || 0,
        burnDps: r.burnDps || 0,
        burnDuration: r.burnDuration || 0,
        entangleDuration: r.entangleDuration || 0,
        velocityDamp: r.velocityDamp ?? 0.25,
        noFalloff: Boolean(r.noFalloff),
        hitIds: new Set(),
        bldgMult: r.bldPierce ?? r.bldgMult ?? 0.5,
        color: r.color,
        scale:
          (fxCfg.modelScale || (projSplash > 3.5 ? 1.4 : 0.85)) *
          (cFlags.length > 0 ? 0.65 + 0.5 * chargeRatio : 1.0),
        projModel: fxCfg.projModel || null,
        fx: fxCfg,
        spinRoll: ((seq + pi) % 12) * 0.52,
        spinSpeed: fxCfg.spinSpeed || 0,
        plumeTimer: 0,
        trailTimer: 0,
        trailPoints: fxCfg.ribbonSprite ? [{ x: sx, y: sy, z: sz }] : null,
        yaw: Math.atan2(pdx, pdz),
        pitch: -Math.atan2(pdy, horiz),
        life: r.fuseSeconds > 0 && projSpeed > 500 ? r.fuseSeconds : (r.range && projSpeed > 1 ? Math.min(r.fuseSeconds || 3.5, r.range / projSpeed) : (r.fuseSeconds || 3.5)),
        maxLife: r.fuseSeconds > 0 && projSpeed > 500 ? r.fuseSeconds : (r.range && projSpeed > 1 ? Math.min(r.fuseSeconds || 3.5, r.range / projSpeed) : (r.fuseSeconds || 3.5)),
      });

      if (pi === 0) {
        this._spawnMuzzleAndBeamFx(r, sx, sy, sz, pdx, pdy, pdz, seq, chargeRatio);
      }
    }

    if (u.isPlayer) {
      this.sfx.play(r.sfx, 0.25);
    } else if (typeof this.sfx.playAt === 'function') {
      this.sfx.playAt(r.sfx, u.x, u.z, 0.14, 58);
    } else if (dist2D(u.x, u.z, this.player?.x || 0, this.player?.z || 0) < 40) {
      this.sfx.play(r.sfx, 0.07);
    }
    if (r.id === 'ballista_bolt' || r.id === 'catapult_boulder') {
      u.reloadSfxCue = r.id === 'ballista_bolt' ? 'ballista_reload' : 'catapult_reload';
      u.reloadSfxTimer = 0.45;
    }
    return true;
  }

  // Authentic game64.so / .object On-Hit Status Effects:
  // Vampiric transferHealth (beast_vampire.object / beast_summoner_weapon.object / rabid), staminaDrain,
  // Poison DoT (poisoned.state), Acid Armor Corrosion DoT (glider_acid.state), and Entangle Root (snare.state)!
  _applyWeaponOnHitEffects(shooter, target, wepOrProj, dealtDmg) {
    if (!target || target.dead) return;
    const wp = wepOrProj || {};
    const hasRabidOrVamp = Boolean(
      shooter && !shooter.dead && ((shooter.rabidTimer || 0) > 0 || (shooter.vampiricTimer || 0) > 0)
    );
    const transferRatio = wp.transferHealth || (hasRabidOrVamp ? 0.35 : 0);
    if (transferRatio > 0 && shooter && !shooter.dead && dealtDmg > 0) {
      const leachHp = Math.max(1, Math.round(dealtDmg * transferRatio));
      shooter.hp = Math.min(shooter.maxHp, shooter.hp + leachHp);
      if (shooter.isPlayer) {
        this.addFloatingText(shooter.x, shooter.y + 2.35, shooter.z, `+${leachHp} VAMP`, '#4ade80');
      }
    }
    if ((wp.manaTransfer || 0) > 0 && shooter && !shooter.dead) {
      shooter.mana = Math.min(shooter.maxMana || 100, (shooter.mana ?? 100) + wp.manaTransfer);
    }
    const stamDrain = wp.staminaDrain || (shooter && (shooter.rabidTimer || 0) > 0 ? 16 : 0);
    if (stamDrain > 0) {
      target.stamina = Math.max(0, (target.stamina || 0) - stamDrain);
      if (shooter && !shooter.dead && shooter.maxStamina > 0) {
        shooter.stamina = Math.min(shooter.maxStamina, (shooter.stamina || 0) + stamDrain * 0.6);
      }
    }
    if ((wp.poisonDuration || 0) > 0) {
      target.poisonTimer = Math.max(target.poisonTimer || 0, wp.poisonDuration);
      target.poisonDps = wp.poisonDps || 15;
      if (shooter?.id != null) target.poisonAttackerId = shooter.id;
    }
    if ((wp.acidDuration || 0) > 0) {
      target.acidTimer = Math.max(target.acidTimer || 0, wp.acidDuration);
      target.acidDps = wp.acidDps || 30;
      if (shooter?.id != null) target.acidAttackerId = shooter.id;
    }
    if ((wp.burnDuration || 0) > 0 && (wp.burnDps || 0) > 0) {
      target.burnTimer = Math.max(target.burnTimer || 0, wp.burnDuration);
      target.burnDps = wp.burnDps;
      if (shooter?.id != null) target.burnAttackerId = shooter.id;
    }
    if ((wp.entangleDuration || 0) > 0) {
      target.entangledTimer = Math.max(target.entangledTimer || 0, wp.entangleDuration);
      target.slowTimer = Math.max(target.slowTimer || 0, wp.entangleDuration);
      const damp = wp.velocityDamp ?? 0.25;
      target.knockVx = (target.knockVx || 0) * damp;
      target.knockVz = (target.knockVz || 0) * damp;
      if (target.vy > 0) target.vy = 0;
      target.bhopSpeedBonus = 0;
      target.bhopChain = 0;
      target.sprinting = false;
    }
  }

  swingMelee(u, opts = undefined) {
    if (
      u.dead ||
      u.isWorker ||
      u.stunTimer > 0 ||
      (u.immobilizedTimer || 0) > 0 ||
      (u.blockStunTimer || 0) > 0 ||
      u.interruptWindup > 0
    ) {
      return false;
    }

    const timed = Boolean(opts && opts.timed);
    const m = u.def.melee;
    const stamCost = m.staminaCost || 0;
    if (stamCost > 0 && u.stamina < stamCost) return false;

    // Authentic Savage XR / DRX Flurry Chaining (atkSet flurry / flurryTime):
    // Clicking or holding LMB during [flurryMs, flurryMs + flurryWindowMs] chains immediately into the next swing!
    if (u.meleeCooldown <= 0) {
      u.comboExhaustTimer = 0;
      u.comboExhausted = false;
    }
    let isChainedFlurry = false;
    if (timed && u.activeSwing) {
      const fMs = u.activeSwing.flurryMs || 0;
      const fWin = u.activeSwing.flurryWindowMs || 0;
      if (fMs > 0 && u.activeSwing.elapsedMs >= fMs && u.activeSwing.elapsedMs <= fMs + fWin) {
        isChainedFlurry = true;
      } else if (
        !(this.drxRemoteActive && !this.isNativeDemo && u.isPlayer) &&
        fMs > 0 &&
        u.activeSwing.elapsedMs >= fMs * 0.55 &&
        u.activeSwing.elapsedMs < fMs
      ) {
        // Offline/local convenience buffer; disabled on live DRX servers because game64.so Phys_DoCombat discards pre-flurry clicks.
        u.queuedFlurry = true;
        return false;
      } else {
        return false;
      }
    } else if (u.meleeCooldown > 0 || (u.comboExhaustTimer || 0) > 0) {
      return false;
    }

    u.blocking = false;
    u._wasBlocking = false;
    u.blockParryTimer = 0;
    u.autoRunTimer = 0;
    u.autoRunning = false;
    u.queuedFlurry = false;
    if (u.isPlayer && this.drxRemoteActive && !this.isNativeDemo) {
      u._lastLocalSwingAt = this.time;
      u._lastLocalSwingConsumed = false;
    }
    if (stamCost > 0) {
      u.stamina -= stamCost;
      u.sprintRegenDelay = Math.max(
        u.sprintRegenDelay || 0,
        (PHYSICS_PARAMS.p_sprintRegainDelay || 200) / 1000
      );
    }

    // Official game64.so melee flurry chaining: timed swings ONLY continue the combo chain when
    // chained inside the active swing's flurry window; once a swing finishes into idle, the next
    // click starts fresh at melee_1 (never advancing to the 4th-swing exhaustion lockout).
    const wasComboActive = !u.comboExhausted && (timed ? isChainedFlurry : (isChainedFlurry || u.comboResetTimer > 0));
    u.comboStep = wasComboActive ? ((u.comboStep || 0) + 1) % 3 : 0;
    const attacks = Array.isArray(m.attacks) && m.attacks.length > 0 ? m.attacks : null;
    u.flurryChainStep = attacks
      ? wasComboActive
        ? ((u.flurryChainStep || 0) + 1) % attacks.length
        : 0
      : u.comboStep;

    const atkSpec = attacks ? attacks[u.flurryChainStep] : null;
    const isFinalComboSwing = Boolean(
      attacks && attacks.length > 1 && u.flurryChainStep === attacks.length - 1
    );
    const hasFrenzy =
      u.buffSwift > 0 ||
      u.buffFury > 0 ||
      (u.rabidTimer || 0) > 0 ||
      (u.blessedTimer || 0) > 0;
    const rabidMult = hasFrenzy ? m.rabidSpeedMult || 1.25 : 1.0;
    const timeMs = atkSpec
      ? atkSpec.timeMs / rabidMult
      : (wasComboActive && typeof m.flurryCooldown === 'number' ? m.flurryCooldown : m.cooldown) *
        1000;
    const impactStartMs = atkSpec ? atkSpec.impactStartMs / rabidMult : timeMs * 0.25;
    const impactEndMs = atkSpec ? atkSpec.impactEndMs / rabidMult : timeMs * 0.5;
    const flurryMs = atkSpec && atkSpec.flurryMs ? atkSpec.flurryMs / rabidMult : 0;
    const flurryWindowMs =
      atkSpec && atkSpec.flurryWindowMs ? atkSpec.flurryWindowMs / rabidMult : 0;
    const maxSwingPenaltySec = isFinalComboSwing
      ? (PHYSICS_PARAMS.p_comboMaxSwingPenaltyMs || 450) / 1000 / rabidMult
      : 0;

    if (timed) {
      u.meleeCooldown = timeMs / 1000 + maxSwingPenaltySec;
    } else {
      const inFlurry = wasComboActive && typeof m.flurryCooldown === 'number';
      u.meleeCooldown = (inFlurry ? m.flurryCooldown : m.cooldown) + maxSwingPenaltySec;
    }
    u.comboExhausted = isFinalComboSwing;
    u.comboExhaustTimer = isFinalComboSwing ? u.meleeCooldown : 0;
    u.lastSwingRecoverySec = u.meleeCooldown;
    u.comboResetTimer = isFinalComboSwing ? 0 : Math.max(1.35, timeMs / 1000 + 0.45);
    u.lastSlashSlot = 1;
    u.attackAnim = 1.0;

    const isMidLeapLunge = u.faction === 'beast' && (u.leapTimer || 0) > 0;
    const swingClip = isMidLeapLunge
      ? 'melee_3'
      : timed && atkSpec?.clip
        ? atkSpec.clip
        : u.comboStep === 1
          ? 'melee_2'
          : u.comboStep === 2
            ? 'melee_3'
            : 'melee_1';
    const animDur = timed ? clamp(timeMs / 1000, 0.34, 2.8) : 0.54;
    const animRate = timed ? clamp(0.62 / Math.max(0.28, timeMs / 1000), 0.42, 1.85) : 1.0;
    this._triggerActionAnim(u, swingClip, animDur, 0.08, animRate);

    const classSlashMap = {
      nomad: 'slash_nomad',
      savage: 'slash_savage',
      chaplain: 'slash_chaplain',
      legionnaire: 'slash_legionnaire',
      scavenger: 'slash_scavenger',
      stalker: 'slash_stalker',
      summoner: 'slash_summoner',
      predator: 'slash_predator',
      behemoth: 'slash_behemoth',
    };
    const swingCue = classSlashMap[u.classId] || 'slash';
    if (u.isPlayer) {
      this.sfx.play(swingCue, 0.25);
      if (u.faction === 'human' && (u.comboStep === 2 || isFinalComboSwing)) {
        this.sfx.play('grunt_human', 0.16);
      }
    } else if (typeof this.sfx.playAt === 'function') {
      this.sfx.playAt(swingCue, u.x, u.z, 0.14, 42);
    } else if (dist2D(u.x, u.z, this.player?.x || 0, this.player?.z || 0) < 32) {
      this.sfx.play('slash', 0.08);
    }

    const swingState = {
      elapsedMs: 0,
      timeMs,
      impactStartMs,
      impactEndMs,
      flurryMs,
      flurryWindowMs,
      timed,
      clip: swingClip,
      swingIndex: (u.flurryChainStep || 0) + 1,
      maxSwings: attacks ? attacks.length : 3,
      isFinalSwing: isFinalComboSwing,
      phase: 'windup',
      hitUnitIds: new Set(),
      hitNpcIds: new Set(),
      hitBldgIds: new Set(),
      hitCombatTarget: false,
      didLabor: false,
    };

    if (timed) {
      u.activeSwing = swingState;
    } else {
      u.activeSwing = null;
      this._sweepMeleeImpactTick(u, swingState);
    }
    return true;
  }

  // Authentic Savage XR / DRX Combo Recovery Cancel (Human Block-Cancel / Beast Leap or Feint Cancel):
  // Canceling after swing 1, 2, or 3 (before the final max-swing exhaustion penalty) trims post-attack recovery
  // to p_blockCancelCooldownMs (120ms) and resets the combo chain back to swing 1 (melee_1)!
  cancelComboRecovery(u, keepActiveSwing = false) {
    if (!u || u.dead) return false;
    const hadComboOrSwing = Boolean(
      u.activeSwing ||
        (u.comboResetTimer || 0) > 0 ||
        (u.flurryChainStep || 0) > 0 ||
        (u.comboStep || 0) > 0
    );
    // A Beast leap trims recovery / resets the chain but the swing animation plays out (real demos: oracle stays in melee anims ~0.55s into the leap)
    if (!keepActiveSwing) u.activeSwing = null;
    u.queuedFlurry = false;
    u.actionAnimTimer = 0;
    u.flurryChainStep = 0;
    u.comboStep = 0;
    u.comboResetTimer = 0;
    if (!u.comboExhausted) {
      const cancelCd = (PHYSICS_PARAMS.p_blockCancelCooldownMs || 120) / 1000;
      u.meleeCooldown = Math.min(u.meleeCooldown || 0, cancelCd);
    }
    return hadComboOrSwing;
  }

  // Sweeps the live weapon arc along u.yaw during [impactStartMs, impactEndMs] against 3D Hitboxes & OBBs!
  _sweepMeleeImpactTick(u, swing) {
    if (!u || u.dead || u.inCommanderSeat || !swing) return;
    // On live external DRX servers, melee damage/blood/hitmarkers are 100% server-authoritative
    // (SV_ClientMeleeAttack @ game64.so 0x22ba70); never apply fake client-side damage or hitmarkers.
    if (this.drxRemoteActive && !this.isNativeDemo) return;
    if (!swing.hitUnitIds) swing.hitUnitIds = new Set();
    if (!swing.hitNpcIds) swing.hitNpcIds = new Set();
    if (!swing.hitBldgIds) swing.hitBldgIds = new Set();
    if (!swing.hitIds) swing.hitIds = new Set();
    u.camoTimer = 0;
    const m = u.def.melee;
    const t = this.teams[u.team];
    const baseWeaponDmg = (m.baseDamage || m.damage) + (u.bonusMeleeDmg || 0);
    const bushidoMult = this.scriptMode === 'samurai' ? this.meleeDamageMult || 1.75 : 1.0;
    const stateMult = (1 + t.tech.melee_tech * 0.2) * (u.buffFury > 0 ? 3.0 : 1.0) * bushidoMult;
    const rawMeleeDmg = baseWeaponDmg * stateMult;
    const fx = Math.sin(u.yaw);
    const fz = Math.cos(u.yaw);
    const atkMinY = (u.y || 0) - 0.85;
    const atkMaxY = (u.y || 0) + 2.95 * (u.scale || 1);

    if (this.footyBall && !swing._kickedFooty) {
      const fb = this.footyBall;
      const distFb = dist2D(u.x, u.z, fb.x, fb.z);
      if (distFb <= m.range + (fb.radius || 1.6) + 1.4) {
        swing._kickedFooty = true;
        this.kickFootyBall(u, fx, fz, 26);
      }
    }

    // 1. Hit enemy units (strict .object 3D Hitbox reach + SV_GetMeleeDamage unitpierce / siegepierce, timed 600ms Parry & blockStunTime!)
    for (const target of this.units) {
      if (
        target.dead ||
        target.inCommanderSeat ||
        target.duelSpectating ||
        target.team === u.team ||
        swing.hitUnitIds.has(target.id)
      ) {
        continue;
      }
      const dx = target.x - u.x;
      const dz = target.z - u.z;
      const d = Math.hypot(dx, dz);
      const hb = getUnitHitbox3D(target);
      const hbDist = hb ? pointToOBBSignedDist2D(u.x, u.z, hb) : d - (target.radius || 0.85);
      const inVert = !hb || (atkMaxY >= hb.minY && atkMinY <= hb.maxY);
      const atkEdgePad = Math.max(u.radius || 0.30, 0.90);
      if (!inVert || hbDist > m.range + atkEdgePad) continue;
      const dot = (dx * fx + dz * fz) / (d || 1);
      if (dot < 0.25) continue;

      swing.hitUnitIds.add(target.id);
      swing.hitCombatTarget = true;
      const pierce = target.def?.isSiege ? (u.def.siegePierce ?? 1.0) : (u.def.unitPierce ?? 1.0);
      const levelGap = Math.max(0, (u.level || 1) - (target.level || 1));
      const levelGapMult = levelGap > 0 ? 1 + Math.min(0.36, levelGap * 0.06) : 1.0;
      const unitDmg = Math.max(1, Math.round(rawMeleeDmg * pierce * levelGapMult));

      const tfx = Math.sin(target.yaw);
      const tfz = Math.cos(target.yaw);
      const faceDot = (-dx * tfx + -dz * tfz) / (d || 1);
      // blockArc = 180 deg -> faceDot >= 0; blockPower = 0.75 base (+0.10 Lv.7 shield = 0.85)
      if (target.blocking && target.stunTimer <= 0 && faceDot >= 0.0) {
        const blockPower = clamp(
          (target.def?.blockPower ?? 0.75) + (target.bonusBlockPower || 0),
          0,
          0.92
        );
        const chip = Math.max(1, Math.round(unitDmg * (1 - blockPower)));
        target.stamina = Math.max(0, target.stamina - 12);
        this._damageUnit(target, chip, u, true);

        // Timed 600ms (p_maxBlockTime) Active Parry staggers attacker for blockStunMs (650..1050ms)!
        const activeParry = swing.timed && (target.blockParryTimer ?? 0) > 0;
        const blockStunMs = m.blockStunMs || 0;
        this._spawnShieldBlockEffect(target, u.x, u.z, activeParry && blockStunMs > 0);
        if (activeParry && blockStunMs > 0) {
          const bStunSec = blockStunMs / 1000;
          u.blockStunTimer = Math.max(u.blockStunTimer || 0, bStunSec);
          u.meleeCooldown = Math.max(u.meleeCooldown || 0, bStunSec);
          u.activeSwing = null;
          u.queuedFlurry = false;
          u.comboResetTimer = 0;
          u.flurryChainStep = 0;
          u.comboStep = 0;
          target.meleeCooldown = 0;
          target.comboExhaustTimer = 0;
          target.comboExhausted = false;
          if (this.scriptMode === 'samurai') {
            target.stamina = Math.min(target.maxStamina || 100, (target.stamina || 0) + 45);
            target.hp = Math.min(target.maxHp, target.hp + 35);
            this.pushEvent('[BUSHIDO] Perfect Parry/Dodge — +45 Stamina & +35 HP!', target.team);
          }
          u.camHitPitch = Math.min(0.14, (u.camHitPitch || 0) + 0.06);
          this._triggerActionAnim(u, 'wound', Math.min(0.58, bStunSec), 0.06, 1.15);
          if (u.isPlayer || target.isPlayer) {
            this.sfx.play('block', 0.32);
            this.addFloatingText(target.x, target.y + 2.35, target.z, 'PARRIED!', '#38bdf8');
          } else if (typeof this.sfx.playAt === 'function') {
            this.sfx.playAt('block', target.x, target.z, 0.18, 38);
          }
          return;
        }

        if (u.isPlayer || target.isPlayer) {
          this.sfx.play('block', 0.28);
          this.addFloatingText(target.x, target.y + 2.3, target.z, 'BLOCKED!', '#38bdf8');
        } else if (typeof this.sfx.playAt === 'function') {
          this.sfx.playAt('block', target.x, target.z, 0.16, 36);
        }
      } else {
        const wasBlockingAtImpact = Boolean(target.blocking);
        const isLeapBackstab = u.faction === 'beast' && (u.leapTimer || 0) > 0 && faceDot < -0.15;
        const isPunish = target.stunTimer > 0 || (target.blockStunTimer || 0) > 0 || isLeapBackstab;
        const bonus = isPunish ? Math.round(unitDmg * 1.25) : unitDmg;
        if (swing.timed) {
          const flinchSec = (PHYSICS_PARAMS.sv_hitStunTime || 150) / 1000;
          target.hitFlinchTimer = Math.max(target.hitFlinchTimer || 0, flinchSec);
          if (PHYSICS_PARAMS.sv_hitCancelBlock && target.blocking) {
            target.blocking = false;
            target._wasBlocking = false;
            target.blockParryTimer = 0;
            target.blockRecastCooldown = Math.max(target.blockRecastCooldown || 0, flinchSec);
            if (u.isPlayer || target.isPlayer) {
              this.addFloatingText(target.x, target.y + 2.45, target.z, 'FLANKED!', '#fb923c');
            }
          }
          if (!wasBlockingAtImpact && !target.blocking) {
            const pushSpd = clamp(
              (bonus / 120) * 4.0 * (PHYSICS_PARAMS.sv_damagePushScale || 0.35),
              0.5,
              3.0
            );
            target.knockVx = (dx / (d || 1)) * pushSpd;
            target.knockVz = (dz / (d || 1)) * pushSpd;
          }
          target.camHitPitch = Math.min(
            0.14,
            (target.camHitPitch || 0) + 0.09 * (PHYSICS_PARAMS.p_damageCameraThrowAngleMult || 0.3)
          );
        }
        this._damageUnit(target, bonus, u, false);
        this._applyWeaponOnHitEffects(u, target, null, bonus);
      }
    }

    // 2. Hit Wilderness NPCs (strict .object 3D Hitbox reach)
    for (const npc of this.npcs) {
      if (npc.dead || swing.hitNpcIds.has(npc.id)) continue;
      const dx = npc.x - u.x;
      const dz = npc.z - u.z;
      const d = Math.hypot(dx, dz);
      const hb = getUnitHitbox3D(npc);
      const hbDist = hb ? pointToOBBSignedDist2D(u.x, u.z, hb) : d - (npc.radius || 0.85);
      const inVert = !hb || (atkMaxY >= hb.minY && atkMinY <= hb.maxY);
      if (!inVert || hbDist > m.range) continue;
      const dot = (dx * fx + dz * fz) / (d || 1);
      if (dot < 0.2) continue;
      swing.hitNpcIds.add(npc.id);
      swing.hitCombatTarget = true;
      const npcDmg = Math.max(1, Math.round(rawMeleeDmg * (u.def.unitPierce ?? 1.0)));
      this._damageNPC(npc, npcDmg, u);
    }

    // 3. Hit enemy buildings (compound SMDL 3D OBB perimeter distance + bldpierce!)
    for (const b of this.buildings) {
      if (b.hp <= 0 || b.team === u.team || swing.hitBldgIds.has(b.id)) continue;
      const dx = b.x - u.x;
      const dz = b.z - u.z;
      const d = Math.hypot(dx, dz);
      const edgeDist = pointToBuildingOBBDist2D(u.x, u.z, b);
      if (edgeDist > m.range + 0.42) continue;
      const dot = (dx * fx + dz * fz) / (d || 1);
      if (dot < 0.16) continue;
      swing.hitBldgIds.add(b.id);
      swing.hitCombatTarget = true;
      const bldPierce = (u.def.bldPierce ?? 1.0) + (u.bonusBldPierce || 0);
      this._damageBuilding(b, Math.max(1, Math.round(rawMeleeDmg * bldPierce)), u);
    }

    // 3b. Melee disarm/destruction of enemy demo charges & deployables (landmines, traps, sensors, beacons)
    const depReach = m.range + (u.radius || 0.3) + 1.1;
    for (let i = this.demoCharges.length - 1; i >= 0; i--) {
      const dc = this.demoCharges[i];
      if (!dc || dc.team === u.team) continue;
      const dKey = `dc:${dc.id}`;
      if (swing.hitIds.has(dKey)) continue;
      const dx = dc.x - u.x;
      const dz = dc.z - u.z;
      const d = Math.hypot(dx, dz);
      if (d > depReach || Math.abs((dc.y || 0) - (u.y || 0)) > 2.4) continue;
      if (d > 0.35 && (dx * fx + dz * fz) / d < 0.25) continue;
      swing.hitIds.add(dKey);
      swing.hitCombatTarget = true;
      dc.hp = (dc.hp ?? 150) - Math.max(1, Math.round(rawMeleeDmg));
      this._spawnParticles(dc.x, dc.y + 0.3, dc.z, [1.0, 0.72, 0.2], 6);
      if (dc.hp <= 0) {
        this.demoCharges.splice(i, 1);
        this.addFloatingText(dc.x, dc.y + 1.2, dc.z, 'DEMO DISARMED!', '#38bdf8');
        if (u.isPlayer) this.sfx.play('impact_structure', 0.2);
      }
    }
    for (let i = this.deployables.length - 1; i >= 0; i--) {
      const dep = this.deployables[i];
      if (!dep || dep.team === u.team || dep.inFlight) continue;
      const dKey = `dep:${dep.id}`;
      if (swing.hitIds.has(dKey)) continue;
      const dx = dep.x - u.x;
      const dz = dep.z - u.z;
      const d = Math.hypot(dx, dz);
      if (d > depReach || Math.abs((dep.y || 0) - (u.y || 0)) > 2.4) continue;
      if (d > 0.35 && (dx * fx + dz * fz) / d < 0.25) continue;
      swing.hitIds.add(dKey);
      swing.hitCombatTarget = true;
      dep.hp = (dep.hp ?? 40) - Math.max(1, Math.round(rawMeleeDmg));
      this._spawnParticles(dep.x, dep.y + 0.3, dep.z, [0.95, 0.68, 0.25], 5);
      if (dep.hp <= 0) {
        this.deployables.splice(i, 1);
        this.addFloatingText(dep.x, dep.y + 1.1, dep.z, 'DESTROYED', '#facc15');
        if (u.isPlayer) this.sfx.play('impact_structure', 0.18);
      }
    }

    // 4. Authentic Warrior Laboring: swing at friendly foundation/damaged building or mine!
    if (!swing.hitCombatTarget && !swing.didLabor && (u.effectiveBuildRateMs > 0 || u.effectiveMineRate > 0)) {
      let didLabor = false;
      if (u.effectiveBuildRateMs > 0) {
        for (const b of this.buildings) {
          if (b.team !== u.team || b.hp <= 0 || (b.built && b.hp >= b.maxHp)) continue;
          const dx = b.x - u.x;
          const dz = b.z - u.z;
          const d = Math.hypot(dx, dz);
          const edgeDist = pointToBuildingOBBDist2D(u.x, u.z, b);
          if ((edgeDist <= m.range + 1.2 || d <= m.range + b.radius + 1.2) && (dx * fx + dz * fz) / (d || 1) >= 0.1) {
            this._progressBuilding(b, u.effectiveBuildRateMs / 1000, u);
            this._triggerActionAnim(u, 'construct', 0.52, 0.08);
            if (u.isPlayer) this.sfx.play('worker_repair', 0.2);
            didLabor = true;
            swing.didLabor = true;
            break;
          }
        }
      }
      // Official canRepairUnits=1: workers & builders can repair injured allied siege/units via melee strike
      if (!didLabor && (u.isWorker || u.def?.canRepairUnits)) {
        const repAmt = Math.max(10, Math.round(u.repairRate || u.effectiveRepairRate || ECONOMY_PARAMS.worker?.repairRate || 25));
        for (const ally of this.units) {
          if (ally === u || ally.dead || ally.team !== u.team || ally.hp >= ally.maxHp) continue;
          const dx = ally.x - u.x;
          const dz = ally.z - u.z;
          const d = Math.hypot(dx, dz);
          if (d <= m.range + (ally.radius || 0.8) + 1.2 && (dx * fx + dz * fz) / (d || 1) >= 0.1) {
            const actualRep = Math.min(ally.maxHp - ally.hp, repAmt);
            ally.hp += actualRep;
            this._triggerActionAnim(u, 'construct', 0.52, 0.08);
            this.addFloatingText(ally.x, ally.y + 2.0, ally.z, `+${actualRep} REPAIR`, '#38bdf8');
            if (u.isPlayer) this.sfx.play('worker_repair', 0.2);
            didLabor = true;
            swing.didLabor = true;
            break;
          }
        }
      }
      if (!didLabor && u.effectiveMineRate > 0 && u.effectiveMaxCarry > 0) {
        for (const mine of this.mines) {
          if (mine.amount <= 0) continue;
          const dx = mine.x - u.x;
          const dz = mine.z - u.z;
          const d = Math.hypot(dx, dz);
          const edgeDist = pointToMineOBBDist2D(u.x, u.z, mine);
          if ((edgeDist <= m.range + 1.0 || d <= m.range + mine.radius + 1.0) && (dx * fx + dz * fz) / (d || 1) >= 0.1) {
            if (u.carryType && u.carryType !== mine.type) u.carryAmount = 0;
            const room = Math.max(0, u.effectiveMaxCarry - (u.carryAmount || 0));
            const take = Math.min(mine.amount, u.effectiveMineRate, room);
            if (take > 0) {
              mine.amount -= take;
              u.carryType = mine.type;
              u.carryAmount = (u.carryAmount || 0) + take;
              swing.didLabor = true;
              this._triggerActionAnim(u, 'mine', 0.52, 0.08);
              if (u.isPlayer) {
                this.sfx.play('worker_mine', 0.22);
                const label = mine.type === 'gold' ? `+${take}g` : `+${take}R`;
                this.addFloatingText(mine.x, mine.y + 2.2, mine.z, `${label} (${u.carryAmount}/${u.effectiveMaxCarry})`, '#facc15');
              }
            }
            break;
          }
        }
      }
    }
  }

  _stepActiveMeleeSwing(u, dt) {
    if (!u.activeSwing) return;
    if (
      u.dead ||
      u.stunTimer > 0 ||
      (u.blockStunTimer || 0) > 0 ||
      u.interruptWindup > 0
    ) {
      u.activeSwing = null;
      u.queuedFlurry = false;
      return;
    }
    const sw = u.activeSwing;
    const prevMs = sw.elapsedMs;
    sw.elapsedMs += dt * 1000;
    const curMs = sw.elapsedMs;
    sw.phase =
      curMs < sw.impactStartMs ? 'windup' : curMs <= sw.impactEndMs ? 'impact' : 'recovery';

    if (prevMs <= sw.impactEndMs && curMs >= sw.impactStartMs) {
      this._sweepMeleeImpactTick(u, sw);
      if (!u.activeSwing) return;
    }

    if (u.queuedFlurry && sw.flurryMs > 0 && curMs >= sw.flurryMs && curMs <= sw.flurryMs + sw.flurryWindowMs) {
      u.queuedFlurry = false;
      this.swingMelee(u, { timed: true });
      return;
    }

    if (curMs >= sw.timeMs) {
      u.activeSwing = null;
      u.queuedFlurry = false;
      u.flurryChainStep = 0;
      u.comboStep = 0;
      u.comboResetTimer = 0;
    }
  }

  triggerInterrupt(u) {
    if (
      u.dead ||
      u.inCommanderSeat ||
      u.isWorker ||
      u.blocking ||
      u.stunTimer > 0 ||
      u.interruptCooldown > 0 ||
      u.interruptWindup > 0 ||
      u.stamina < 20
    ) {
      return false;
    }
    u.blocking = false;
    u.stamina -= 20;
    u.interruptCooldown = 3.0;
    u.interruptWindup = 0.25;
    this._triggerActionAnim(u, 'melee_3', 0.62, 0.08);
    if (u.isPlayer) this.sfx.play('interrupt', 0.25);
    return true;
  }

  _resolveInterruptStrike(u) {
    u.attackAnim = 1.0;
    const fx = Math.sin(u.yaw);
    const fz = Math.cos(u.yaw);
    const reach = (u.def?.melee.range || 1.0) + (u.radius || 0.30) + 1.15;
    const atkMinY = (u.y || 0) - 0.85;
    const atkMaxY = (u.y || 0) + 2.95 * (u.scale || 1);

    for (const target of this.units) {
      if (target.dead || target.inCommanderSeat || target.team === u.team) continue;
      const dx = target.x - u.x;
      const dz = target.z - u.z;
      const d = Math.hypot(dx, dz);
      const hb = getUnitHitbox3D(target);
      const hbDist = hb ? pointToOBBSignedDist2D(u.x, u.z, hb) : d - (target.radius || 0.3);
      const inVert = !hb || (atkMaxY >= hb.minY && atkMinY <= hb.maxY);
      if (!inVert || hbDist > reach) continue;
      const dot = (dx * fx + dz * fz) / (d || 1);
      if (dot < 0.22) continue;

      if (target.blocking) {
        target.blocking = false;
        target.blockBrokenUntilRelease = true;
        target.blockRecastCooldown = Math.max(
          target.blockRecastCooldown || 0,
          (PHYSICS_PARAMS.p_blockBreakCooldownMs || 850) / 1000
        );
        target.stunTimer = 1.85;
        this._damageUnit(target, 52, u, false);
        this.addFloatingText(target.x, target.y + 2.6, target.z, 'GUARD BROKEN!', '#f97316');
        if (u.isPlayer || target.isPlayer) this.sfx.play('guardbreak', 0.32);
      } else {
        target.stunTimer = Math.max(target.stunTimer, 0.45);
        this._damageUnit(target, 32, u, false);
      }
    }
  }

  // Authentic game64.so Beast RMB Leap (Phys_Walk 0x175ed8-0x176056: hvel = walkSpeed * 3.0, vz = +50 SB/s = +2.50 m/s,
  // p_dodgeStaminaCost = 1600ms = 32 pts, p_noDoubleLeap = 1, 0ms artificial cooldown on ground!)
  triggerLeap(u, moveX, moveZ) {
    const isBeast = u.faction === 'beast';
    const msPerPt = PHYSICS_PARAMS.staminaMsPerPoint || 50;
    const dodgePts = Math.round(PHYSICS_PARAMS.p_dodgeStaminaCost / msPerPt); // 1600ms / 50ms = 32 pts
    const stamCost = isBeast ? dodgePts : 25;
    if (
      u.dead ||
      u.inCommanderSeat ||
      u.isWorker ||
      u.def?.isSiege ||
      u.def?.canDodge === false ||
      (u.entangledTimer || 0) > 0 ||
      (u.immobilizedTimer || 0) > 0 ||
      u.stunTimer > 0 ||
      (!isBeast && ((u.landTimer || 0) > 0 || u.leapCooldown > 0)) ||
      u.stamina < stamCost ||
      (!u.onGround && (PHYSICS_PARAMS.p_noDoubleLeap || u.isJumpAirborne || u.hasLeapedInAir))
    ) {
      return false;
    }
    // Official game64.so Phys_Walk (0x1760b4): in-water (terrain at/below wading floor)
    // clears PS_ON_GROUND (0x10), preventing Beast RMB leaps while wading.
    if (isBeast && this.drxRemoteActive && !this.isNativeDemo && u === this.player) {
      const wf = Number.isFinite(this.mapDef?.physicsWaterFloorY) ? this.mapDef.physicsWaterFloorY : null;
      const rawH = typeof this.mapDef?.rawTerrainHeightFn === 'function' ? this.mapDef.rawTerrainHeightFn(u.x, u.z) : u.y;
      if (wf !== null && rawH <= wf + 0.05) {
        return false;
      }
    }
    // Beast RMB Leap cancels active melee recovery & resets combo chain to swing 1 (if not in 4th-swing exhaustion)!
    if (!u.comboExhausted) {
      this.cancelComboRecovery(u, true);
    }
    u.stamina -= stamCost;
    u.sprintRegenDelay = PHYSICS_PARAMS.p_sprintRegainDelay / 1000;
    u.leapCooldown = isBeast ? 0 : 1.45;
    u.hasLeapedInAir = true;
    u.leapUphillTimer = (PHYSICS_PARAMS.p_leapUphillTime || 150) / 1000;
    let dx = moveX;
    let dz = moveZ;
    const len = Math.hypot(dx, dz);
    if (len < 0.05) {
      dx = Math.sin(u.yaw);
      dz = Math.cos(u.yaw);
    } else {
      dx /= len;
      dz /= len;
    }
    // Official game64.so Phys_Walk (0x175fab): horizontal leap velocity = baseWalkSpeed * 3.0 (e.g. Scavenger 4.90 * 3 = 14.70 m/s = 294 SB/s)
    const drxPhys = this.drxRemoteActive && !this.isNativeDemo ? this.getDrxPhysicsParams() : null;
    const sbSpd =
      Number(u.def?.sbSpeed) > 0
        ? Number(u.def.sbSpeed)
        : (u.speed || 7.35) / ((PHYSICS_PARAMS.p_speed || 2.8) * (PHYSICS_PARAMS.sbTickToMeters || 1.5));
    const walkSpd = drxPhys
      ? sbSpd * drxPhys.p_speed * 20.0 * drxPhys.worldScale
      : sbSpd * (PHYSICS_PARAMS.p_speed || 2.8) * 20.0 * (PHYSICS_PARAMS.sbToMeters || 0.05);
    const burst = isBeast ? walkSpd * 3.0 : 14.5;
    u.leapVx = dx * burst;
    u.leapVz = dz * burst;
    u.leapTimer = isBeast ? 0.30 : 0.28;
    this._triggerActionAnim(u, 'jump', u.leapTimer + 0.14, 0.06, 1.18);
    if (u.onGround) {
      const sInfo = getTerrainSlopeInfo(this, u.x, u.z, 1.0);
      const uphillDot = Math.max(0, sInfo.gx * dx + sInfo.gz * dz);
      // Official game64.so Phys_Walk (0x175f7f): vel_z = 50.0 SB/s = +2.50 m/s (no synthetic uphill bonus)
      u.vy = isBeast ? 2.50 : 5.8;
      u.onGround = false;
    }
    if (u.isPlayer) this.sfx.play('leap', 0.24);
    else if (typeof this.sfx.playAt === 'function') this.sfx.playAt('leap', u.x, u.z, 0.14, 38);
    if (this.scriptMode === 'samurai') {
      u.stamina = Math.min(u.maxStamina || 100, (u.stamina || 0) + 45);
      u.hp = Math.min(u.maxHp, u.hp + 35);
      this.pushEvent('[BUSHIDO] Perfect Parry/Dodge — +45 Stamina & +35 HP!', u.team);
    }
    return true;
  }

  // Class-specific Jump Audio (Item 3: Nomad ONLY plays Nomad jump SFX) + Downhill Slope Bunny-Hopping (Item 14)!
  triggerUnitJump(u, moveDirX = 0, moveDirZ = 0) {
    const unitJumpH = u?.def?.jumpHeight !== undefined ? Number(u.def.jumpHeight) : 6.0;
    const isLiveDrxLocalUnspawned =
      this.drxRemoteActive &&
      !this.isNativeDemo &&
      u === this.player &&
      u.drxServerStatus !== null &&
      u.drxServerStatus !== undefined &&
      u.drxServerStatus !== 4;
    if (
      !u ||
      u.dead ||
      u.inCommanderSeat ||
      isLiveDrxLocalUnspawned ||
      !u.onGround ||
      u.stunTimer > 0 ||
      u.def?.isSiege ||
      unitJumpH <= 0.01 ||
      (u.entangledTimer || 0) > 0 ||
      ((u.immobilizedTimer || 0) > 0 && u.immobilizedKind !== 'imobilizer')
    ) {
      return false;
    }
    const jumpPhys = this.drxRemoteActive && !this.isNativeDemo ? this.getDrxPhysicsParams() : PHYSICS_PARAMS;
    const jumpCost =
      u.maxStamina > 0
        ? Math.round((jumpPhys.p_jumpStaminaCost ?? PHYSICS_PARAMS.p_jumpStaminaCost) / (PHYSICS_PARAMS.staminaMsPerPoint || 50))
        : 0;
    // Official game64.so Phys_Walk (0x1765f2..0x17661d): jumping always succeeds even at 0 stamina
    // (p_jumpStaminaRequired = 0), subtracting p_jumpStaminaCost clamped at 0.
    if (jumpCost > 0) {
      u.stamina = Math.max(0, u.stamina - jumpCost);
      u.sprintRegenDelay = Math.max(
        u.sprintRegenDelay || 0,
        (jumpPhys.p_sprintRegainDelay ?? PHYSICS_PARAMS.p_sprintRegainDelay) / 1000
      );
    }

    let dx = moveDirX;
    let dz = moveDirZ;
    const dLen = Math.hypot(dx, dz);
    if (dLen > 1e-4) {
      dx /= dLen;
      dz /= dLen;
    } else {
      dx = Math.sin(u.yaw || 0);
      dz = Math.cos(u.yaw || 0);
    }

    // Classic Silverback Downhill Slope Bunny-Hopping (feature from original binary):
    // Jumping down a hill & timing consecutive jumps within p_bhopWindowMs compounds horizontal speed up to p_bhopMaxSpeedMult!
    const hasMoveIntent = dLen > 0.01;
    const sInfo = getTerrainSlopeInfo(this, u.x, u.z, 1.0);
    const downhillDot = hasMoveIntent ? -(sInfo.gx * dx + sInfo.gz * dz) : 0;
    const sinceLandMs = (this.time - (u.lastLandedAt ?? -99)) * 1000;
    const inBhopWindow = sinceLandMs >= 0 && sinceLandMs <= (PHYSICS_PARAMS.p_bhopWindowMs || 165);
    const maxBonus = u.speed * Math.max(0, (PHYSICS_PARAMS.p_bhopMaxSpeedMult || 1.85) - 1.0);

    const drxPhysJ = this.drxRemoteActive && !this.isNativeDemo ? this.getDrxPhysicsParams() : null;
    if (!drxPhysJ && hasMoveIntent && (downhillDot > 0.04 || (inBhopWindow && (u.bhopSpeedBonus || 0) > 0.05 && downhillDot >= -0.02))) {
      u.bhopChain = (inBhopWindow ? (u.bhopChain || 0) : 0) + 1;
      const slopeGain = Math.max(0, downhillDot) * (PHYSICS_PARAMS.p_bhopSlopeGain || 2.35) * u.speed * 0.44;
      const chainKeep = inBhopWindow && (u.bhopSpeedBonus || 0) > 0 ? u.speed * 0.12 : 0;
      u.bhopSpeedBonus = clamp((u.bhopSpeedBonus || 0) + slopeGain + chainKeep, 0, maxBonus);
      u.bhopDirX = dx;
      u.bhopDirZ = dz;
    } else {
      u.bhopChain = 0;
      u.bhopSpeedBonus = 0;
    }

    if (drxPhysJ) {
      // Official game64.so Phys_Walk (0x17656e): vel_z = jumpHeight * p_jumpheight * 20.0 * worldScale (6.0 * 1.0 = 6.00 m/s = 120 SB/s)
      u.vy = unitJumpH * (drxPhysJ.p_jumpheight || PHYSICS_PARAMS.p_jumpheight || 1.0) * 20.0 * (drxPhysJ.worldScale || 0.05);
      const curSpd = Math.hypot(u._drxVx || 0, u._drxVz || 0);
      if (curSpd > 0.05) {
        // Official game64.so Phys_Walk runs Phys_Friction + Phys_Accelerate before Phys_Jump on the takeoff tick,
        // so jumping out of a high-speed leap coast damps excess speed above walk speed (~14.7 -> 12.9 m/s).
        const coastDamp = (u._leapCoastTimer || 0) > 0 ? Math.exp(-(drxPhysJ.p_groundfriction || 10.0) * 0.015) : 1.0;
        const baseWalk = (Number(u.def?.sbSpeed) || 1.6) * (drxPhysJ.p_speed || 2.8) * 20.0 * (drxPhysJ.worldScale || 0.05);
        const effSpd = curSpd > baseWalk ? baseWalk + (curSpd - baseWalk) * coastDamp : curSpd;
        const scale = effSpd / curSpd;
        u.airVx = u._drxVx * scale;
        u.airVz = u._drxVz * scale;
      } else {
        const effWalk = this.getEffectiveWalkSpeed(u);
        u.airVx = hasMoveIntent ? dx * effWalk * (u.sprinting ? (drxPhysJ.p_sprintSpeed || PHYSICS_PARAMS.p_sprintSpeed) : 1.0) : 0;
        u.airVz = hasMoveIntent ? dz * effWalk * (u.sprinting ? (drxPhysJ.p_sprintSpeed || PHYSICS_PARAMS.p_sprintSpeed) : 1.0) : 0;
      }
    } else {
      const jumpScale = Math.sqrt(Math.max(0.05, unitJumpH / 6.0));
      const immobJumpMult = (u.immobilizedTimer || 0) > 0 && u.immobilizedKind === 'imobilizer' ? 0.5 : 1.0;
      u.vy = 7.85 * PHYSICS_PARAMS.p_jumpheight * jumpScale * immobJumpMult;
      const walkAirSpd = (u.speed || 7.35) * (u.sprinting ? PHYSICS_PARAMS.p_sprintSpeed : 1.0);
      const curCoastSpd = Math.hypot(u._drxVx || 0, u._drxVz || 0);
      if (curCoastSpd > walkAirSpd * 1.02) {
        // Preserve high Leap touchdown velocity (~12.94 m/s) across the entire Leap -> Jump arc in local play too!
        u.airVx = u._drxVx;
        u.airVz = u._drxVz;
      } else {
        u.airVx = hasMoveIntent ? dx * walkAirSpd : 0;
        u.airVz = hasMoveIntent ? dz * walkAirSpd : 0;
      }
    }
    // Official game64.so Phys_Walk (0x176612): jumping explicitly terminates active leap state (ps->isLeaping = 0)
    u.leapTimer = 0;
    u.leapVx = 0;
    u.leapVz = 0;
    u.onGround = false;
    u.isJumpAirborne = true;
    u.hasLeapedInAir = true;

    if (u.isPlayer && this.sfx && typeof this.sfx.playUnitJump === 'function') {
      this.sfx.playUnitJump(u.classId, u.faction, 0.22);
    } else if (this.sfx && typeof this.sfx.playUnitJumpAt === 'function') {
      this.sfx.playUnitJumpAt(u.classId, u.faction, u.x, u.z, 0.18, 48);
    } else if (this.sfx && typeof this.sfx.playAt === 'function') {
      this.sfx.playAt(u.faction === 'beast' ? 'jump_beast' : 'jump_human', u.x, u.z, 0.18, 48);
    } else if (this.sfx) {
      this.sfx.play(u.faction === 'beast' ? 'jump_beast' : 'jump_human', 0.22);
    }
    return true;
  }

  useSlot3Kit(u, opts = undefined) {
    if (u.dead || u.inCommanderSeat || u.isWorker || u.stunTimer > 0) return false;
    const kit = u.def.kit;

    // 1. Warriors standing next to a friendly foundation or hurt building construct/repair per swing!
    if (u.def.canBuild && u.effectiveBuildRateMs > 0) {
      for (const b of this.buildings) {
        if (b.team === u.team && b.hp > 0 && (!b.built || b.hp < b.maxHp)) {
          if (dist2D(u.x, u.z, b.x, b.z) <= b.radius + 4.8) {
            if (u.meleeCooldown <= 0) {
              u.meleeCooldown = u.def.melee.cooldown || 0.767;
              u.attackAnim = 1.0;
              this._triggerActionAnim(u, 'construct', 0.52, 0.10);
              this._progressBuilding(b, u.effectiveBuildRateMs / 1000, u);
              if (u.isPlayer) this.sfx.play('worker_repair', 0.22);
              else if (typeof this.sfx.playAt === 'function') {
                this.sfx.playAt('worker_repair', u.x, u.z, 0.11, 30);
              }
              return true;
            }
            return false;
          }
        }
      }
    }

    if (u.kitCooldown > 0) return false;

    // 2. Chaplain / Summoner AoE Mending Aura takes priority when injured allies are nearby
    if (kit && kit.type === 'aoe_heal') {
      u.kitCooldown = kit.cooldown;
      this.aoeZones.push({
        x: u.x,
        y: u.y,
        z: u.z,
        radius: kit.radius,
        color: [0.3, 0.98, 0.62],
        life: 1.2,
        maxLife: 1.2,
      });
      for (const ally of this.units) {
        if (ally.team === u.team && !ally.dead && dist2D(u.x, u.z, ally.x, ally.z) <= kit.radius) {
          const allyHeal = Math.max(kit.heal || 100, Math.round(ally.maxHp * 0.33));
          const actualHeal = Math.max(0, Math.min(ally.maxHp - ally.hp, allyHeal));
          ally.hp = Math.min(ally.maxHp, ally.hp + allyHeal);
          u.hpHealed = (u.hpHealed || 0) + (actualHeal || allyHeal);
          this.addFloatingText(ally.x, ally.y + 2.3, ally.z, `+${allyHeal}`, '#4ade80');
        }
      }
      const healCue = u.faction === 'human' ? 'arise' : 'mana_kit';
      if (u.isPlayer) this.sfx.play(healCue, 0.24);
      else if (typeof this.sfx.playAt === 'function') this.sfx.playAt(healCue, u.x, u.z, 0.14, 34);
      return true;
    }

    // 3. Faction-Accurate Slot 3 Utility Inventory Item (Human: Medkit / Ammo Pack; Beast: Stamina Crystal / Mana Stone — NO Beast Medkits!)
    const utilId = sanitizeItemForFaction(u.utilityItemId, u.faction, 'utility');
    u.utilityItemId = utilId;
    const utilDef = TACTICAL_ITEMS[utilId];
    if (utilDef && u._chargedUtilityId !== utilId) {
      u._chargedUtilityId = utilId;
      u.utilityCharges = utilDef.maxCharges ?? 3;
    }
    if (utilDef && utilId === 'ammo_pack') {
      // Official human_ammo_pack.object (ammoMax -1, useWeaponFire 0, exp_human_repeater_items):
      // passive 2x spawn ammo capacity item — cannot be actively consumed or used to restore stamina.
      return false;
    }
    if (utilDef && (u.utilityCharges ?? 0) > 0) {
      if (utilId === 'medkit' && u.hp >= u.maxHp) {
        // Official game64.so (exp_human_repeater_items t=7.97..8.80s): medkit refuses to consume at full HP
        return false;
      }
      u.utilityCharges -= 1;
      u.kitCooldown =
        typeof utilDef.refreshSec === 'number' && utilDef.refreshSec > 0
          ? utilDef.refreshSec
          : utilDef.cooldown || 8;
      if (utilId === 'medkit') {
        const healAmt = Math.max(50, Math.round(u.maxHp * (utilDef.healPct || 0.35)));
        u.hp = Math.min(u.maxHp, u.hp + healAmt);
        u.hpHealed = (u.hpHealed || 0) + healAmt;
        this.addFloatingText(u.x, u.y + 2.3, u.z, `+${healAmt} HP`, '#4ade80');
        if (u.isPlayer) this.sfx.play('medkit', 0.24);
        else if (typeof this.sfx.playAt === 'function') this.sfx.playAt('medkit', u.x, u.z, 0.14, 34);
      } else if (utilId === 'stamina_boost') {
        // Official beast_staminaregen.state (state 15, exp_beast_blaze_items t=6.87..8.14s):
        // 10s Frenzy buff with staminaRegenAdjust = 10.0 (does NOT instantaneously fill stamina on frame 0).
        u.frenzyTimer = Math.max(u.frenzyTimer || 0, utilDef.duration || 10.0);
        u.sprintRegenDelay = 0;
        this.addFloatingText(u.x, u.y + 2.3, u.z, 'FRENZY (10s)!', '#34d399');
        if (u.isPlayer) this.sfx.play('mana_kit', 0.24);
        else if (typeof this.sfx.playAt === 'function') this.sfx.playAt('mana_kit', u.x, u.z, 0.14, 34);
      } else if (utilId === 'mana_stone') {
        // Official beast_mana_stone.object: useWeaponFire=1 thrown ballistic crystal (gravity 0.9, bounce 0.65,
        // hitWorld='die', fuseTime=5000ms) that shatters into a mana shard pickup on impact/detonation.
        const thrown = this.throwTacticalItem(u, utilDef, opts);
        if (thrown) {
          thrown.manaRestore = utilDef.manaRestore || 75;
        }
        // Throwing the last mana_stone removes it from inventory so passive regen ceases immediately.
        if (u.utilityCharges <= 0) {
          u.utilityItemId = null;
          u.utilityItem = null;
          if (Array.isArray(u.itemSlots)) {
            u.itemSlots = u.itemSlots.map((sid) => (sid === 'mana_stone' ? null : sid));
          }
        }
        this.addFloatingText(u.x, u.y + 2.1, u.z, 'MANA STONE!', '#a855f7');
        if (u.isPlayer) this.sfx.play('mana_kit', 0.24);
        else if (typeof this.sfx.playAt === 'function') this.sfx.playAt('mana_kit', u.x, u.z, 0.14, 34);
      } else if (utilId === 'blessed_potion') {
        const healAmt = Math.max(45, Math.round(u.maxHp * (utilDef.healPct || 0.30)));
        const stamAmt = Math.round(u.maxStamina * (utilDef.staminaRestorePct || 0.50));
        u.hp = Math.min(u.maxHp, u.hp + healAmt);
        u.hpHealed = (u.hpHealed || 0) + healAmt;
        u.stamina = Math.min(u.maxStamina, u.stamina + stamAmt);
        u.blessedTimer = 10.0;
        u.rabidTimer = Math.max(u.rabidTimer || 0, utilDef.rabidDuration || 8.0);
        u.buffSwift = Math.max(u.buffSwift || 0, utilDef.rabidDuration || 8.0);
        this.addFloatingText(u.x, u.y + 2.3, u.z, `+${healAmt} HP & FERVOR!`, '#facc15');
        if (u.isPlayer) this.sfx.play('arise', 0.24);
      } else if (utilId === 'beast_regen') {
        const healAmt = Math.max(45, Math.round(u.maxHp * (utilDef.healPct || 0.35)));
        u.hp = Math.min(u.maxHp, u.hp + healAmt);
        u.hpHealed = (u.hpHealed || 0) + healAmt;
        u.buffSwift = Math.max(u.buffSwift || 0, 4.5);
        this.addFloatingText(u.x, u.y + 2.3, u.z, `+${healAmt} REGEN!`, '#34d399');
        if (u.isPlayer) this.sfx.play('mana_kit', 0.24);
      }
      return true;
    }

    // 4. Innate Beast Rabid / Adrenaline roar fallback when crystals are depleted
    if (kit && (kit.type === 'leap_burst' || kit.type === 'feral_roar')) {
      u.kitCooldown = kit.cooldown || 9;
      u.buffSwift = Math.max(u.buffSwift || 0, 5.5);
      u.rabidTimer = Math.max(u.rabidTimer || 0, 6.0);
      u.stamina = Math.min(u.maxStamina, u.stamina + Math.round(u.maxStamina * (kit.staminaPct || 0.5)));
      if (u.isPlayer) this.sfx.play('mana_kit', 0.24);
      return true;
    }

    return false;
  }

  // Enforces per-player maxDeployment cap from Silverback .object definitions (recycling oldest active instance)
  _enforceMaxDeployment(ownerId, kind, maxDep, list = this.deployables) {
    if (!Array.isArray(list) || !(maxDep > 0)) return;
    while (true) {
      let count = 0;
      let oldestIdx = -1;
      for (let i = 0; i < list.length; i++) {
        const it = list[i];
        if (it.ownerId === ownerId && (kind === null || it.kind === kind)) {
          count += 1;
          if (oldestIdx === -1) oldestIdx = i;
        }
      }
      if (count >= maxDep && oldestIdx !== -1) {
        list.splice(oldestIdx, 1);
      } else {
        break;
      }
    }
  }

  startItemCharge(u, slotNum = 4) {
    if (!u || u.dead || u.inCommanderSeat || u.stunTimer > 0) return false;
    const itemId =
      slotNum === 3 ? u.utilityItemId : slotNum === 5 ? u.packItemId : u.tacticalItemId;
    const itemDef = itemId ? TACTICAL_ITEMS[itemId] : null;
    if (!itemDef || !itemDef.isThrown) return false;
    u.itemCharging = true;
    u.itemChargeSlot = slotNum;
    u.itemChargeId = itemDef.id;
    u.itemChargeTime = 0;
    u.itemChargeRatio = 0;
    return true;
  }

  updateItemCharge(u, dt) {
    if (!u || !u.itemCharging) return 0;
    const itemDef = u.itemChargeId ? TACTICAL_ITEMS[u.itemChargeId] : null;
    const maxSec = Math.max(0.1, (itemDef?.chargeTimeMs || 800) / 1000);
    u.itemChargeTime = Math.min(maxSec + 2.0, (u.itemChargeTime || 0) + dt);
    u.itemChargeRatio = clamp(u.itemChargeTime / maxSec, 0, 1);
    return u.itemChargeRatio;
  }

  releaseItemCharge(u) {
    if (!u || !u.itemCharging) return null;
    const itemDef = u.itemChargeId ? TACTICAL_ITEMS[u.itemChargeId] : null;
    const ratio = clamp(u.itemChargeRatio || 0, 0, 1);
    u.itemCharging = false;
    u.itemChargeTime = 0;
    u.itemChargeRatio = 0;
    if (!itemDef) return null;
    return this.throwTacticalItem(u, itemDef, { chargeRatio: ratio });
  }

  // Authentic Savage XR / DRX Thrown Ballistic Items (human_imobilizer.object, human_disruptor.object, beast_snare.object, beast_mana_stone.object):
  // Items with useWeaponFire=1 are hurled on a 3D ballistic arc with gravity=0.90 (18.0 m/s^2), bounce=0.65,
  // chargeTime=800ms (+velocity), and fuseTime=3000..5000ms!
  throwTacticalItem(u, itemDef, opts = undefined) {
    if (!u || !itemDef) return null;
    const chargeRatio =
      opts && typeof opts.chargeRatio === 'number' ? clamp(opts.chargeRatio, 0, 1) : 0.45;
    const minVel = Math.max(4.0, itemDef.minVelocity || 4.0);
    const maxVel = Math.max(minVel + 4.0, itemDef.maxVelocity || 32.0);
    const baseHorizSpd =
      opts && typeof opts.chargeRatio === 'number'
        ? minVel + (maxVel - minVel) * chargeRatio
        : itemDef.velocity || 15.0;
    const pitch = u.pitch || 0;
    const cosP = Math.cos(pitch);
    const dx = Math.sin(u.yaw) * cosP;
    const dz = Math.cos(u.yaw) * cosP;
    const dy = Math.sin(pitch);
    const startX = u.x + Math.sin(u.yaw) * 0.65;
    const startZ = u.z + Math.cos(u.yaw) * 0.65;
    const startY = u.y + (u.def?.eyeHeight || 1.25) * 0.85 * (u.scale || 1);
    const vyBoost = (itemDef.vertVelocity || 4.0) + Math.max(0, dy) * baseHorizSpd * 0.55;

    const dep = {
      id: this.nextEntityId++,
      kind: itemDef.id,
      name: itemDef.name || itemDef.id,
      ownerId: u.id,
      team: u.team,
      faction: u.faction,
      isThrown: true,
      inFlight: true,
      bounceCount: 0,
      chargeRatio,
      x: startX,
      y: startY,
      z: startZ,
      prevX: startX,
      prevY: startY,
      prevZ: startZ,
      vx: dx * baseHorizSpd,
      vy: vyBoost,
      vz: dz * baseHorizSpd,
      gravity: itemDef.gravity || 16.2,
      bounce: itemDef.bounce || 0.65,
      fuseTimer: itemDef.fuseSeconds || 3.0,
      hitWorld: itemDef.hitWorld || 'bounce',
      hitBuilding: itemDef.hitBuilding || 'bounce',
      hitUnit: itemDef.hitUnit || 'bounce',
      armTimer: 0.25,
      life: itemDef.duration || 45,
      radius: itemDef.radius || 4.6,
      unitDamage: itemDef.unitDamage ?? 0,
      bldgDamage: itemDef.bldgDamage ?? 0,
      slowDuration: itemDef.slowDuration || 0,
      manaDrain: itemDef.manaDrain || 80,
      staminaDrain: itemDef.staminaDrain || 50,
      manaRestore: itemDef.manaRestore || 0,
      _hitUnitIds: new Set(),
    };

    if ((itemDef.maxDeployment || 0) > 0) {
      this._enforceMaxDeployment(u.id, itemDef.id, itemDef.maxDeployment, this.deployables);
    }
    this.deployables.push(dep);
    if (Array.isArray(this.thrownItems)) {
      this.thrownItems.push(dep);
    }
    this._triggerActionAnim(u, 'ranged_fire', 0.42, 0.08);

    if (u.isPlayer) {
      this.sfx.play('mine_place', 0.25);
      this.pushEvent(`Threw ${itemDef.name}!`, 'ally');
    } else if (typeof this.sfx.playAt === 'function') {
      this.sfx.playAt('mine_place', u.x, u.z, 0.14, 38);
    }
    return dep;
  }

  // Authentic 2-stage Relocater Beacon support (human_relocater.object + human_relocater_trigger.object)
  placeRelocaterBeacon(u) {
    if (!u || u.dead) return null;
    this._enforceMaxDeployment(u.id, 'relocater_beacon', 1, this.deployables);
    const bx = u.x + Math.sin(u.yaw) * 1.2;
    const bz = u.z + Math.cos(u.yaw) * 1.2;
    const by = this.heightAt(bx, bz);
    const beacon = {
      id: this.nextEntityId++,
      kind: 'relocater_beacon',
      ownerId: u.id,
      team: u.team,
      faction: u.faction,
      x: bx,
      y: by,
      z: bz,
      armTimer: 0,
      life: 60.0,
      maxLife: 60.0,
      maxRange: 180.0,
      radius: 1.5,
      hp: TACTICAL_ITEMS.relocater?.hp || 50,
      maxHp: TACTICAL_ITEMS.relocater?.maxHp || TACTICAL_ITEMS.relocater?.hp || 50,
    };
    u.relocaterBeacon = beacon;
    this.deployables.push(beacon);
    this._spawnParticles(bx, by + 0.8, bz, [0.35, 0.92, 1.0], 10);
    if (u.isPlayer) {
      this.sfx.play('mine_place', 0.24);
      this.pushEvent('Relocater Beacon placed! Activate Relocater again to teleport back.', 'ally');
    }
    return beacon;
  }

  // Faction-Accurate Slot 4 Tactical Item (Human: Demo Pack, Relocater, Landmine, Motion Sensor;
  // Beast: Fire Ward, Entropy Snare, Predator Shroud, Lair Recall — NO Demo Charges on Beasts!)
  useSlot4Item(u, opts = undefined) {
    if (
      u.dead ||
      u.inCommanderSeat ||
      u.isWorker ||
      u.blocking ||
      u.stunTimer > 0 ||
      u.itemCooldown > 0
    ) {
      return false;
    }
    const prevChargedTactId = u._chargedTacticalId;
    const tactId = sanitizeItemForFaction(u.tacticalItemId, u.faction, 'tactical');
    u.tacticalItemId = tactId;
    const itemDef = TACTICAL_ITEMS[tactId];
    if (itemDef && u._chargedTacticalId !== tactId) {
      u._chargedTacticalId = tactId;
      u.tacticalCharges = itemDef.maxCharges || 1;
    }
    if (!itemDef || (u.tacticalCharges ?? 1) <= 0) return false;

    if (itemDef.id === 'relocater' || itemDef.id === 'beast_portal') {
      const activeBeacon =
        u.relocaterBeacon &&
        u.relocaterBeacon.life > 0 &&
        this.deployables.includes(u.relocaterBeacon)
          ? u.relocaterBeacon
          : null;
      if (itemDef.id === 'relocater' && !activeBeacon) {
        const wasDirectSwitchFromDemo =
          prevChargedTactId === 'democharge' && !(opts && opts.placeBeacon);
        if (!wasDirectSwitchFromDemo && !(opts && opts.forceRecall)) {
          this.placeRelocaterBeacon(u);
          if (opts && opts.stage1Cooldown) u.itemCooldown = 0.5;
          return true;
        }
      } else if (opts && opts.placeBeacon && !activeBeacon) {
        this.placeRelocaterBeacon(u);
        return true;
      }
      const beacon = activeBeacon;
      const hq = this.teams[u.team].hq;
      if (!beacon && (!hq || hq.hp <= 0)) return false;
      u.tacticalCharges -= 1;
      u.itemCooldown = itemDef.cooldown;
      const fxCol = itemDef.id === 'beast_portal' ? [0.28, 0.96, 0.58] : [0.35, 0.92, 1.0];
      this._spawnParticles(u.x, u.y + 1.2, u.z, fxCol, 14);
      if (beacon && dist2D(u.x, u.z, beacon.x, beacon.z) <= (beacon.maxRange || 180.0)) {
        u.x = beacon.x;
        u.z = beacon.z;
        u.relocaterBeacon = null;
        const bIdx = this.deployables.indexOf(beacon);
        if (bIdx >= 0) this.deployables.splice(bIdx, 1);
      } else {
        if (beacon) {
          u.relocaterBeacon = null;
          const bIdx = this.deployables.indexOf(beacon);
          if (bIdx >= 0) this.deployables.splice(bIdx, 1);
        }
        const pt = this.findPerimeterSpawnPoint(hq, u.radius || 0.92);
        u.x = pt.x;
        u.z = pt.z;
      }
      u.y = this.heightAt(u.x, u.z);
      u.vy = 0;
      u.onGround = true;
      if (itemDef.id === 'relocater') {
        u.hp = Math.min(u.maxHp, u.hp + Math.round(u.maxHp * 0.5));
      } else {
        u.stamina = Math.min(u.maxStamina, u.stamina + Math.round(u.maxStamina * 0.5));
        u.mana = Math.min(u.maxMana || 100, (u.mana ?? 100) + 50);
      }
      this._spawnParticles(u.x, u.y + 1.2, u.z, fxCol, 14);
      // Official game64.so (exp_human_deployables_relocater t=8.80->9.37s): auto-switch back to Slot 1 melee when relocater trigger is consumed
      if (u.tacticalCharges <= 0 && !u.def?.isSiege && u.activeSlot >= 3) {
        u.activeSlot = 1;
      }
      if (u.isPlayer) {
        this.sfx.play('teleport', 0.28);
        this.pushEvent(`Recalled to ${beacon ? 'Relocater Beacon' : hq.name + ' perimeter'}!`, 'ally');
      } else if (typeof this.sfx.playAt === 'function') {
        this.sfx.playAt('teleport', u.x, u.z, 0.16, 48);
      }
      return true;
    }

    u.tacticalCharges -= 1;
    u.itemCooldown = itemDef.cooldown;
    // Official game64.so (exp_human_charged_grenades_demopack t=12.29->12.83s): auto-switch to Slot 1 melee when charges reach 0
    if (u.tacticalCharges <= 0 && !u.def?.isSiege && u.activeSlot >= 3) {
      u.activeSlot = 1;
    }

    if (itemDef.isThrown) {
      this.throwTacticalItem(u, itemDef, opts);
      return true;
    }

    const plantX = u.x + Math.sin(u.yaw) * 1.4;
    const plantZ = u.z + Math.cos(u.yaw) * 1.4;
    const plantY = this.heightAt(plantX, plantZ);

    if (itemDef.id === 'democharge') {
      this._enforceMaxDeployment(u.id, null, itemDef.maxDeployment || 1, this.demoCharges);
      this.demoCharges.push({
        id: this.nextEntityId++,
        ownerId: u.id,
        team: u.team,
        x: plantX,
        y: plantY,
        z: plantZ,
        fuse: itemDef.fuseSeconds,
        beepTimer: 0.5,
        radius: itemDef.radius,
        bldgDamage: itemDef.bldgDamage,
        unitDamage: itemDef.unitDamage,
        hp: itemDef.hp || 150,
        maxHp: itemDef.maxHp || 150,
        meleeOnlyVulnerable: itemDef.meleeOnlyVulnerable ?? (itemDef.id === 'democharge'),
      });
      if (u.isPlayer) {
        this.sfx.play('mine_place', 0.26);
        this.pushEvent(`DEMO PACK ARMED (${itemDef.fuseSeconds}s)! Clear the blast zone!`, 'ally');
      } else if (typeof this.sfx.playAt === 'function') {
        this.sfx.playAt('mine_place', u.x, u.z, 0.16, 40);
      }
      return true;
    }

    if (itemDef.id === 'beast_camo') {
      u.camoTimer = itemDef.duration || 15.0;
      u.protectTimer = 0; // Official game64.so (exp_beast_charged_manastone_camo_protect): state 10 & state 14 share state slot 0
      this._spawnParticles(u.x, u.y + 1.1, u.z, [0.32, 0.92, 0.54], 10);
      if (u.isPlayer) {
        this.sfx.play('mana_kit', 0.24);
        this.pushEvent('Predator Shroud active (+18% stalk speed & stealth)!', 'ally');
      }
      return true;
    }

    // Tactical World Deployables: Human Landmine / Motion Sensor & Beast Fire Ward
    this._enforceMaxDeployment(u.id, itemDef.id, itemDef.maxDeployment || 3, this.deployables);
    this.deployables.push({
      id: this.nextEntityId++,
      kind: itemDef.id,
      ownerId: u.id,
      team: u.team,
      faction: u.faction,
      x: plantX,
      y: plantY,
      z: plantZ,
      armTimer: typeof itemDef.armDelaySec === 'number'
        ? itemDef.armDelaySec
        : (itemDef.id === 'landmine' ? 3.0 : (itemDef.id === 'beast_fire_trap' || itemDef.id === 'motion_sensor' ? 0 : 0.85)),
      isVolatile: itemDef.isVolatile ?? (itemDef.id === 'landmine' || itemDef.id === 'beast_fire_trap'),
      life: itemDef.duration || (itemDef.id === 'landmine' || itemDef.id === 'beast_fire_trap' ? 600 : 65),
      radius: itemDef.radius || itemDef.visionRadius || 4.5,
      unitDamage: itemDef.unitDamage || 0,
      bldgDamage: itemDef.bldgDamage || 0,
      slowDuration: itemDef.slowDuration || 0,
      hp: itemDef.hp || 40,
      maxHp: itemDef.maxHp || itemDef.hp || 40,
    });
    if (u.isPlayer) {
      this.sfx.play('mine_place', 0.24);
      this.pushEvent(`Deployed ${itemDef.name}!`, 'ally');
    } else if (typeof this.sfx.playAt === 'function') {
      this.sfx.playAt('mine_place', u.x, u.z, 0.14, 38);
    }
    return true;
  }

  // Authentic Savage XR / DRX 5th Inventory Slot [5] (Human: Thrown Immobilizer & Disruptor; Beast: Immolate, Protect, 6th Sense)
  useSlot5Item(u, opts = undefined) {
    if (
      !u ||
      u.dead ||
      u.inCommanderSeat ||
      u.duelSpectating ||
      u.isWorker ||
      u.blocking ||
      u.stunTimer > 0 ||
      (u.packCooldown || 0) > 0
    ) {
      return false;
    }
    const packId = sanitizeItemForFaction(u.packItemId, u.faction, 'pack');
    u.packItemId = packId;
    const itemDef = TACTICAL_ITEMS[packId];
    if (itemDef?.isPassive) {
      // Official game64.so (beast_tracking_sense.object ammoMax=-1, useWeaponFire=0): passive carry item
      u.sixthSenseTimer = Math.max(u.sixthSenseTimer || 0, itemDef.duration || 45.0);
      return false;
    }
    if (itemDef && u._chargedPackId !== packId) {
      u._chargedPackId = packId;
      u.packCharges = itemDef.maxCharges || 1;
    }
    if (!itemDef || (u.packCharges ?? 1) <= 0) return false;

    u.packCharges -= 1;
    u.packCooldown = itemDef.cooldown || 14;
    // Official game64.so (exp_beast_snare_immolate t=6.29->7.13s): auto-switch to Slot 1 melee when charges reach 0
    if (u.packCharges <= 0 && !u.def?.isSiege && u.activeSlot >= 3) {
      u.activeSlot = 1;
    }

    if (itemDef.id === 'beast_protect') {
      u.protectTimer = itemDef.duration || itemDef.shieldSeconds || 10.0;
      u.camoTimer = 0; // Official game64.so (exp_beast_charged_manastone_camo_protect t=9.29s): state 14 replaces state 10
      const healAmt = Math.round(u.maxHp * 0.18);
      u.hp = Math.min(u.maxHp, u.hp + healAmt);
      this._spawnParticles(u.x, u.y + 1.2, u.z, [0.35, 0.95, 0.72], 12);
      if (u.isPlayer) {
        this.sfx.play('mana_kit', 0.25);
        this.addFloatingText(u.x, u.y + 2.35, u.z, 'PROTECT SHIELD!', '#34d399');
      }
      return true;
    }

    if (itemDef.id === 'beast_6thsense') {
      u.sixthSenseTimer = itemDef.duration || 45.0;
      this._spawnParticles(u.x, u.y + 1.4, u.z, [0.76, 0.45, 1.0], 10);
      if (u.isPlayer) {
        this.sfx.play('mana_kit', 0.24);
        this.addFloatingText(u.x, u.y + 2.35, u.z, '6TH SENSE ACTIVE!', '#c084fc');
      }
      return true;
    }

    if (itemDef.id === 'beast_immolate') {
      // Official game64.so (exp_beast_snare_immolate + beast_immolate.object):
      // useWeaponFire=0 placed 5.0s ground explosive (7000 bldg / 1400 unit, zero self-burn)
      const plantX = u.x + Math.sin(u.yaw) * 1.4;
      const plantZ = u.z + Math.cos(u.yaw) * 1.4;
      const plantY = this.heightAt(plantX, plantZ);
      this._enforceMaxDeployment(u.id, null, itemDef.maxDeployment || 1, this.demoCharges);
      this.demoCharges.push({
        id: this.nextEntityId++,
        kind: 'beast_immolate',
        ownerId: u.id,
        team: u.team,
        x: plantX,
        y: plantY,
        z: plantZ,
        fuse: itemDef.fuseSeconds || 5.0,
        beepTimer: 0.5,
        radius: itemDef.radius || 5.8,
        bldgDamage: itemDef.bldgDamage || 7000,
        unitDamage: itemDef.unitDamage || 1400,
        hp: itemDef.hp || 150,
        maxHp: itemDef.maxHp || 150,
        meleeOnlyVulnerable: itemDef.meleeOnlyVulnerable ?? (itemDef.id === 'democharge'),
      });
      if (u.isPlayer) {
        this.sfx.play('mine_place', 0.26);
        this.pushEvent(`SACRIFICIAL WARD ARMED (${itemDef.fuseSeconds || 5.0}s)!`, 'ally');
      } else if (typeof this.sfx.playAt === 'function') {
        this.sfx.playAt('mine_place', u.x, u.z, 0.16, 40);
      }
      return true;
    }

    // Thrown Ballistic Pack Items: Human Immobilizer (human_imobilizer.object) & Disruptor (human_disruptor.object)
    this.throwTacticalItem(u, itemDef, opts);
    return true;
  }

  _progressBuilding(b, secondsAdded, builder) {
    const initPct = clamp(ECONOMY_PARAMS.buildingInitialHealthPercent || 0.05, 0.01, 0.5);
    const wasBuilt = Boolean(b.built);
    const prevHp = b.hp;
    if (!b.built) {
      b.buildProgress = Math.min(b.buildTime, b.buildProgress + secondsAdded);
      const hpGain = (b.maxHp * (1 - initPct) * secondsAdded) / Math.max(0.01, b.buildTime);
      b.hp = Math.min(b.maxHp, Math.round(b.hp + hpGain));
      if (b.buildProgress >= b.buildTime) {
        b.built = true;
        b.hp = b.maxHp;
        const bt = this.teams[b.team];
        if (bt) {
          const buildCmdXp = Number(CVARS?.sv_xp_commander_build ?? 25);
          bt.commanderXp = (bt.commanderXp || 0) + buildCmdXp;
          if (this.player && this.player.team === b.team && this.player.inCommanderSeat && typeof this._grantXp === 'function') {
            this._grantXp(this.player, buildCmdXp);
          }
        }
        if (b.team === 'ally') {
          this.stats.buildingsBuilt += 1;
          this.pushEvent(`${b.name} construction complete!`, 'ally');
          this.sfx.play(
            b.faction === 'beast' ? 'building_complete_beast' : 'building_complete_human',
            0.26
          );
        }
      }
    } else if (b.hp < b.maxHp) {
      const repairHp =
        builder && builder.isWorker
          ? builder.repairRate || ECONOMY_PARAMS.worker.repairRate
          : (builder?.effectiveRepairRate || Math.round(40 * secondsAdded));
      const repMult = typeof ECONOMY_PARAMS.repairMult === 'number' ? ECONOMY_PARAMS.repairMult : 0.5;
      const t = this.teams[b.team];
      const baseGold = Number(b.goldCost ?? b.def?.cost ?? 0);
      const baseStone = Number(b.redstoneCost ?? b.def?.stoneCost ?? 0);
      if (t && repMult > 0 && b.maxHp > 0 && (baseStone > 0 || baseGold > 0)) {
        const hpFrac = Math.min(repairHp, b.maxHp - b.hp) / b.maxHp;
        const rCost = Math.floor(baseStone * hpFrac * repMult);
        const gCost = Math.floor(baseGold * hpFrac * repMult);
        if ((rCost > 0 && t.redstone < rCost) || (gCost > 0 && t.gold < gCost)) {
          return false;
        }
        if (rCost > 0) t.redstone -= rCost;
        if (gCost > 0) t.gold -= gCost;
      }
      b.hp = Math.min(b.maxHp, b.hp + repairHp);
    }
    const justCompleted = !wasBuilt && Boolean(b.built);
    if (
      b &&
      !b.isHQ &&
      typeof this.onBuildingUpdated === 'function' &&
      (justCompleted || (b.hp !== prevHp && this.time - (b._lastNetSyncTime || -1) >= 0.45))
    ) {
      b._lastNetSyncTime = this.time;
      this.onBuildingUpdated(b, { completed: justCompleted });
    }
    if (builder && !builder.isWorker) {
      const xpPerUnit = wasBuilt
        ? Number(CVARS?.sv_xp_repair ?? 0)
        : Number(CVARS?.sv_xp_build ?? 0.0015);
      const hpDelta = Math.max(0, b.hp - prevHp);
      const xpGain = xpPerUnit > 0 ? Math.max(1, Math.round(hpDelta * xpPerUnit)) : 0;
      if (!wasBuilt) this._awardPersonalGold(builder, 6);
      if (xpGain > 0) this._grantXP(builder, xpGain);
    }
  }

  _damageNPC(npc, amount, attacker) {
    if (npc.dead || this.matchOver) return;
    npc.hp -= amount;
    npc.hitFlash = 0.15;
    if (attacker && !attacker.dead && !attacker.isWorker && !npc.returningHome) {
      npc.aggroTargetId = attacker.id;
      npc.aggroMemoryTimer = 6.0;
      // Official packSize / packRange aggro propagation for social wilderness NPCs
      const packRad = Number(npc.def?.packRange || 0);
      const packLim = Math.max(0, Number(npc.def?.packSize || 0));
      if (packRad > 0 && packLim > 0 && Array.isArray(this.npcs)) {
        let alerted = 0;
        for (const mate of this.npcs) {
          if (mate === npc || mate.dead || mate.npcType !== npc.npcType) continue;
          if (dist2D(npc.x, npc.z, mate.x, mate.z) <= packRad) {
            mate.aggroTargetId = attacker.id;
            mate.aggroMemoryTimer = 6.0;
            alerted += 1;
            if (alerted >= packLim) break;
          }
        }
      }
    }
    if (attacker?.isPlayer) {
      this.hitmarkerTimer = 0.14;
      this.sfx.play('hitmarker', 0.2);
      this.addFloatingText(npc.x, npc.y + 2.0, npc.z, `-${amount}`, '#fbbf24');
    }
    this._spawnBloodSplatter(npc.x, npc.y + 0.95 * (npc.scale || 1), npc.z, 5);
    if (npc.hp > 0 && typeof this.sfx.playAt === 'function') {
      const hitCue =
        npc.npcType === 'oschore'
          ? 'npc_oschore_hit'
          : npc.npcType === 'monkit'
            ? 'npc_monkit_hit'
            : null;
      if (hitCue) this.sfx.playAt(hitCue, npc.x, npc.z, 0.2, 48);
    }

    if (npc.hp <= 0) {
      npc.hp = 0;
      npc.dead = true;
      npc.deathAnimTimer = 1.45;
      this._triggerActionAnim(npc, 'death', 1.45, 0.10);
      npc.respawnTimer = npc.def.respawnTime || ECONOMY_PARAMS.respawnNPCIntervalMs / 1000;
      const npcDeathCue =
        npc.npcType === 'kongor'
          ? 'npc_kongor_death'
          : npc.npcType === 'bearloth'
            ? 'npc_bearloth_death'
            : npc.npcType === 'oschore'
              ? 'npc_oschore_hit'
              : 'npc_monkit_hit';
      if (typeof this.sfx.playAt === 'function') {
        this.sfx.playAt(npcDeathCue, npc.x, npc.z, 0.28, 72);
      }
      if (attacker && !attacker.isWorker) {
        const g = npc.def.goldReward;
        this._awardPersonalGold(attacker, g);
        this._grantXP(attacker, npc.def.xpReward);
        if (npc.def.healSnack) {
          attacker.hp = Math.min(attacker.maxHp, attacker.hp + npc.def.healSnack);
        }
        if (attacker.isPlayer) {
          this.stats.npcKills += 1;
          if (g > 0) this.sfx.play('gold', 0.24);
          this.addFloatingText(npc.x, npc.y + 2.4, npc.z, `+${g} GOLD!`, '#facc15');
          if (g >= 500) {
            this.pushEvent(`Slain ${npc.name} for +${g} Personal Gold!`, 'ally');
          }
        }
      }
    }
  }

  _damageUnit(target, amount, attacker, wasBlocked, opts = undefined) {
    if (
      target.dead ||
      target.godMode ||
      target.inCommanderSeat ||
      target.duelSpectating ||
      (this.matchOver && !this.endgameDuel?.active)
    ) {
      return;
    }
    const isDot = Boolean(opts && opts.isDot);
    const isSplash = Boolean(opts && opts.isSplash);
    if (!isDot && (target.camoTimer || 0) > 0) {
      target.camoTimer = 0;
      target.camoFade = 0;
    }
    if (!wasBlocked && (target.protectTimer || 0) > 0) {
      // beast_protect.state: splashProtect = 1 (50% splash protection)
      if (isSplash) {
        amount = Math.max(1, Math.round(amount * 0.50));
      }
    }
    if (!wasBlocked && !isDot && (target.magShieldTimer || 0) > 0) {
      // Official magshield.state (state 4): armorAdd = 0.8 (80% damage reduction)
      amount = Math.max(1, Math.round(amount * 0.20));
    } else if (!wasBlocked && !isDot && (target.beastShieldTimer || 0) > 0) {
      // Official beast_shield.state (state 20, Flame Shield): 50% damage reduction + 25% flame reflection to attacker
      const reflectAmt = Math.max(1, Math.round(amount * 0.25));
      amount = Math.max(1, Math.round(amount * 0.50));
      if (attacker && !attacker.dead && attacker !== target && !(opts && opts.isReflected)) {
        if (attacker.isNPC) {
          this._damageNPC(attacker, reflectAmt, target);
        } else {
          this._damageUnit(attacker, reflectAmt, target, false, { isReflected: true, noReaction: true });
        }
      }
    }
    // officerarea.state has armorAdd=0, armorMult=1.0 (HP regen only, 0% armor mitigation; superseded REQ-051 per user A1)
    if (!wasBlocked && !isDot && (target.acidTimer || 0) > 0) {
      // glider_acid.state: corroded armor increases incoming physical/ranged damage by 25%
      amount = Math.max(1, Math.round(amount * 1.25));
    }
    if (!wasBlocked && !isDot && (target.halfArmorTimer || 0) > 0) {
      // Official half_armor.state (state 57): armorMult = 0.8 (+20% incoming non-DoT damage)
      amount = Math.max(1, Math.round(amount * 1.20));
    }
    // Fair AI-vs-Human-Player Combat Moderation (REQ-050 Item 1):
    // Prevents AI bots from burst-killing a real human player while keeping AI-vs-AI duels (aiControlledDuel) 100% unchanged!
    if (
      !wasBlocked &&
      target.isPlayer &&
      !target.aiControlledDuel &&
      attacker &&
      !attacker.isPlayer &&
      !attacker.isRemotePeer &&
      !attacker.isNPC &&
      attacker.activeSwing?.timed
    ) {
      if ((target.playerAiGraceTimer || 0) > 0) {
        amount = Math.max(1, Math.round(amount * 0.35));
      } else {
        const diffScale =
          this.difficulty === 'easy' || this.difficulty === 'novice'
            ? 0.45
            : this.difficulty === 'hard' || this.difficulty === 'savage'
              ? 0.68
              : 0.55;
        amount = Math.max(1, Math.round(amount * diffScale));
        target.playerAiGraceTimer = 0.38;
      }
    }
    target.hp -= amount;
    target.hitFlash = 0.14;
    if (!wasBlocked) {
      target.autoRunTimer = 0;
      target.autoRunning = false;
    }

    if (attacker && typeof attacker.x === 'number' && typeof attacker.z === 'number') {
      const incomingAng = Math.atan2(attacker.x - target.x, attacker.z - target.z);
      target.lastHitRelAngle = wrapAngle(incomingAng - (target.yaw || 0));
      target.lastHitIndicatorTimer = 0.65;
      target.lastHitWasBlocked = Boolean(wasBlocked);
    }

    if (
      !wasBlocked &&
      this.scriptMode === 'tag' &&
      this.tagState?.active &&
      (this.tagState.transferCooldown || 0) <= 0 &&
      attacker &&
      !attacker.isNPC &&
      !attacker.isWorker
    ) {
      if (
        target.id === this.tagState.holderId ||
        attacker.id === this.tagState.holderId ||
        !this.tagState.holderId
      ) {
        this.transferTagCrown(attacker, target);
      }
    }

    const noReaction = Boolean(opts && opts.noReaction);
    if (attacker && attacker.isPlayer) {
      this.hitmarkerTimer = 0.14;
      if (!wasBlocked) {
        if (target && !noReaction) {
          target.camHitPitch = Math.min(0.14, (target.camHitPitch || 0) + 0.032);
        }
        this.sfx.play('hitmarker', 0.2);
        this.addFloatingText(
          target.x,
          target.y + 2.2 * target.scale,
          target.z,
          `-${amount}`,
          '#fbbf24'
        );
      }
    } else if (!wasBlocked && typeof this.sfx.playAt === 'function') {
      this.sfx.playAt('hitmarker', target.x, target.z, 0.14, 34);
    }
    if (!wasBlocked && !noReaction) {
      if (target.def?.isSiege) {
        this._spawnImpactEffect('boulder_impact', target.x, target.y + 1.1, target.z, [1.0, 0.72, 0.32]);
      } else {
        this._spawnBloodSplatter(target.x, target.y + 1.22 * (target.scale || 1), target.z, 5);
        if (target.faction === 'human' && target.hp > 0 && typeof this.sfx.playAt === 'function') {
          this.sfx.playAt('grunt_human', target.x, target.z, 0.15, 34);
        }
      }
    }

    if (target.hp <= 0) {
      target.hp = 0;
      target.dead = true;
      target.deaths = (target.deaths || 0) + 1;
      target.killStreak = 0;
      target.multiKillCount = 0;
      target.multiKillTimer = 0;
      target.selected = false;
      target.blocking = false;
      target.sprinting = false;
      target.deathAnimTimer = 1.45;
      this._triggerActionAnim(target, 'death', 1.45, 0.10);
      target.respawnTimer = target.isWorker
        ? 10
        : this.scriptMode === 'instagib'
          ? 2.0
          : this.scriptMode === 'deathmatch'
            ? 2.5
            : 7.5;

      const deathCue =
        target.classId === 'behemoth'
          ? 'death_behemoth'
          : target.faction === 'beast'
            ? 'death_beast'
            : 'death_human';
      if (target.isPlayer) {
        this.sfx.play('player_death', 0.28);
        this.sfx.play(deathCue, 0.26);
      } else {
        if (attacker?.isPlayer && target.team !== attacker.team) {
          this.sfx.play('enemy_death', 0.24);
        }
        if (typeof this.sfx.playAt === 'function') {
          this.sfx.playAt(deathCue, target.x, target.z, 0.22, 54);
          if (!attacker?.isPlayer && target.team !== (this.player?.team || 'ally')) {
            this.sfx.playAt('enemy_death', target.x, target.z, 0.16, 44);
          }
        }
      }

      if (! target.isWorker) {
        const dropGold = Math.max(75, Math.round((target.personalGold || 200) * 0.25));
        this.spawnGoodieBag(target.x, target.z, dropGold, 12, target.team);
      }

      if (attacker && !attacker.isNPC) {
        attacker.kills = (attacker.kills || 0) + 1;
        attacker.killStreak = (attacker.killStreak || 0) + 1;
        attacker.multiKillCount =
          (attacker.multiKillTimer || 0) > 0 ? (attacker.multiKillCount || 0) + 1 : 1;
        attacker.multiKillTimer = 6.0;

        if (!this.firstBloodAwarded) {
          this.firstBloodAwarded = true;
          this.pushEvent(
            `[FIRST BLOOD!] ${attacker.name} drew First Blood!`,
            attacker.team || 'ally'
          );
        }
        if (attacker.multiKillCount === 2) {
          this.pushEvent(
            `[DOUBLEKILL!!] ${attacker.name} scored a Double Kill!`,
            attacker.team || 'ally'
          );
        } else if (attacker.multiKillCount === 3) {
          this.pushEvent(
            `[MULTIKILL!!!] ${attacker.name} scored a Multi Kill!`,
            attacker.team || 'ally'
          );
        } else if (attacker.multiKillCount === 4) {
          this.pushEvent(
            `[ULTRAKILL!!!] ${attacker.name} scored an Ultra Kill!`,
            attacker.team || 'ally'
          );
        } else if (attacker.multiKillCount >= 5) {
          this.pushEvent(
            `[M O N S T E R K I L L !] ${attacker.name} is unstoppable!`,
            attacker.team || 'ally'
          );
        }

        if (attacker.killStreak === 3) {
          this.pushEvent(
            `${attacker.name}: 3 kills in a row! (honors his tribe with 3 kills)`,
            attacker.team || 'ally'
          );
        } else if (attacker.killStreak === 5) {
          this.pushEvent(`${attacker.name}: 5 kills in a row!`, attacker.team || 'ally');
        } else if (attacker.killStreak === 10) {
          this.pushEvent(
            `${attacker.name}: 10 kills in a row! — is a hero with 10 kills!`,
            attacker.team || 'ally'
          );
        } else if (attacker.killStreak === 15) {
          this.pushEvent(
            `${attacker.name}: 15 kills in a row! — is a legend with 15 kills!`,
            attacker.team || 'ally'
          );
        }

        if (this.scriptMode === 'deathmatch' && !attacker.dead) {
          attacker.hp = Math.min(attacker.maxHp, attacker.hp + 90);
          if (attacker.maxStamina > 0) {
            attacker.stamina = Math.min(attacker.maxStamina, (attacker.stamina || 0) + 60);
          }
          this.addFloatingText(
            attacker.x,
            attacker.y + 2.5,
            attacker.z,
            '+90 HP / +60 STAM',
            '#4ade80'
          );
        }

        if (this.xmasPackActive && !attacker.dead) {
          attacker.personalGold = (attacker.personalGold || 0) + 100;
          attacker.hp = Math.min(attacker.maxHp, attacker.hp + 75);
          this.pushEvent(
            '[XMAS0.S2Z] Holiday Gift Goodiebag opened (+100 Gold & +75 HP)!',
            attacker.team || 'ally'
          );
        }
      }
      if (attacker && !attacker.isWorker && !attacker.isNPC) {
        const bounty = target.isWorker
          ? ECONOMY_PARAMS.worker.killGoldReward
          : target.def?.killGoldReward || 2400;
        this._awardPersonalGold(attacker, bounty);
        this._grantXP(attacker, 45);
        this.teams[attacker.team].gold += 25;
        if (attacker.isPlayer) {
          this.stats.kills += 1;
          this.sfx.play('gold', 0.22);
          this.addFloatingText(target.x, target.y + 2.7, target.z, `+${bounty}g`, '#facc15');
        }
      }
      if (target.isPlayer) {
        this.stats.deaths += 1;
        this.pushEvent(`You were slain by ${attacker ? attacker.name : 'the enemy'}!`, 'enemy');
      } else if (attacker && attacker.isPlayer) {
        this.pushEvent(`Eliminated enemy ${target.name}!`, 'ally');
      }
      if (this.duelState?.active || this.endgameDuel?.active) {
        this._onDuelistKilled(target, attacker);
      }
    }
  }

  _damageBuilding(b, amount, attacker) {
    if (b.hp <= 0 || this.matchOver) return;
    if ((b.corrodedTimer || 0) > 0) {
      amount = Math.max(1, Math.round(amount * 1.15));
    }
    // Shield Tower (human_magnetic_tower) structure damage-reduction aura (32.5m scanRange)
    if (b.meshKey !== 'mag_tower') {
      for (const shield of this.buildings) {
        if (
          shield.hp > 0 &&
          shield.built &&
          shield.team === b.team &&
          shield.meshKey === 'mag_tower' &&
          dist2D(b.x, b.z, shield.x, shield.z) <= (shield.shieldRange || 32.5)
        ) {
          amount = Math.max(1, Math.round(amount * 0.65));
          break;
        }
      }
    }
    // Shock Tower (human_electric_tower) melee thorn damage reflection (150 dmg)
    if (
      b.meshKey === 'elec_tower' &&
      b.built &&
      attacker &&
      !attacker.dead &&
      !attacker.isNPC &&
      attacker.team !== b.team &&
      dist2D(attacker.x, attacker.z, b.x, b.z) <= (b.radius || 3.58) + 4.5 &&
      this.time - (attacker._lastThornTime || -10) >= 0.8
    ) {
      attacker._lastThornTime = this.time;
      const thornDmg = b.thornDamage || 150;
      this._damageUnit(attacker, thornDmg, null, false);
      this._spawnParticles(attacker.x, attacker.y + 1.1, attacker.z, [0.42, 0.86, 1.0], 7);
    }
    b.hp -= amount;
    b.hitFlash = 0.14;

    if (attacker && !attacker.isNPC) {
      attacker.bldgDamageDealt = (attacker.bldgDamageDealt || 0) + amount;
    }
    if (attacker && !attacker.isWorker && !attacker.isNPC) {
      this._awardPersonalGold(attacker, Math.max(1, Math.round(amount * 0.12)));
      this._grantXP(attacker, Math.max(1, Math.round(amount * 0.04)));
      if (attacker.isPlayer) {
        this.stats.structureDamage += amount;
        this.hitmarkerTimer = 0.12;
        this.sfx.play('impact_structure', 0.2);
        this.addFloatingText(b.x, b.y + 4.4, b.z, `-${amount}`, '#fb923c');
      }
    }

    if (b.hp <= 0) {
      b.hp = 0;
      b.destroyed = true;
      this._spawnExplosionFx(b.x, b.y + 2.4, b.z, 3.8, [1.0, 0.48, 0.14], false);
      if (typeof this.sfx.playAt === 'function') {
        this.sfx.playAt('building_collapse', b.x, b.z, 0.34, 95);
      } else {
        this.sfx.play('building_collapse', 0.28);
      }
      if (this.selectedBuilding && this.selectedBuilding.id === b.id) {
        this.selectedBuilding = null;
      }
      this.pushEvent(
        `${b.team === 'ally' ? 'Allied' : 'Enemy'} ${b.name} destroyed!`,
        b.team === 'ally' ? 'enemy' : 'ally'
      );
      if (b.isHQ) {
        this.matchOver = true;
        this.winner = b.team === 'ally' ? 'enemy' : 'ally';
        this.sfx.play('duel', 0.34);
        this.startEndgameDuelArena();
      }
    }
    if (
      !b.isHQ &&
      typeof this.onBuildingUpdated === 'function' &&
      (b.hp <= 0 || this.time - (b._lastNetSyncTime || -1) >= 0.45)
    ) {
      b._lastNetSyncTime = this.time;
      this.onBuildingUpdated(b, { destroyed: b.hp <= 0 });
    }
  }

  _pushFxParticle(fx) {
    if (this.particles.length >= 680) {
      const idx = (this._particleEvictIdx = ((this._particleEvictIdx || 0) + 1) % 680);
      this.particles[idx] = fx;
      return;
    }
    this.particles.push(fx);
  }

  _spawnParticles(x, y, z, color, count, sprite = 'spark', blend = 'add') {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const spd = 2.5 + Math.random() * 8;
      const life = 0.36 + Math.random() * 0.28;
      this._pushFxParticle({
        x,
        y,
        z,
        vx: Math.cos(a) * spd,
        vy: 2.2 + Math.random() * 6.4,
        vz: Math.sin(a) * spd,
        color,
        sprite,
        blend,
        size: 0.34 + Math.random() * 0.32,
        sizeStart: 0.38,
        sizeEnd: 0.10,
        gravity: 12.5,
        drag: 1.4,
        angle: a,
        spin: (Math.random() - 0.5) * 5.0,
        stretchVel: sprite === 'spark' || sprite === 'spark_alt' ? 0.045 : 0,
        yaw: a,
        life,
        maxLife: life,
      });
    }
  }

  _spawnBloodSplatter(x, y, z, count = 5) {
    if (this.effectsEngine) {
      this.effectsEngine.spawnEffect(this, 'blood_spray', x, y, z, 0, 0.75);
    }
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const spd = 1.4 + Math.random() * 3.8;
      const life = 0.28 + Math.random() * 0.20;
      this._pushFxParticle({
        x: x + (Math.random() - 0.5) * 0.28,
        y: y + (Math.random() - 0.5) * 0.24,
        z: z + (Math.random() - 0.5) * 0.28,
        vx: Math.cos(a) * spd,
        vy: 1.0 + Math.random() * 2.8,
        vz: Math.sin(a) * spd,
        color: [0.76, 0.09, 0.08],
        sprite: i % 2 === 0 ? 'blood_1' : 'blood_2',
        blend: 'alpha',
        alphaPeak: 0.90,
        size: 0.42,
        sizeStart: 0.32 + Math.random() * 0.16,
        sizeEnd: 0.72 + Math.random() * 0.26,
        gravity: 11.0,
        drag: 2.2,
        angle: Math.random() * Math.PI * 2,
        spin: (Math.random() - 0.5) * 4.5,
        yaw: a,
        life,
        maxLife: life,
      });
    }
  }

  // Authentic Silverback block.effect + block2.effect on raised Human left-forearm shield!
  _spawnShieldBlockEffect(target, srcX, srcZ, isActiveParry = false) {
    const scale = target.scale || 1.0;
    const fx = Math.sin(target.yaw);
    const fz = Math.cos(target.yaw);
    // Raised Bip01 L Forearm shield position in front-left of warrior chest/shoulder
    const leftX = -fz * 0.14 * scale;
    const leftZ = fx * 0.14 * scale;
    const bx = target.x + fx * 0.58 * scale + leftX;
    const by = target.y + 1.28 * scale;
    const bz = target.z + fz * 0.58 * scale + leftZ;
    if (this.effectsEngine) {
      this.effectsEngine.spawnEffect(this, isActiveParry ? 'block2' : 'block', bx, by, bz, target.yaw, 0.85);
    }

    // 1. block2.effect: crisp metallic parry starburst flashes (blockspark1.png & blockspark2.png)
    const burstSizeEnd = isActiveParry ? 1.85 : 1.38;
    const burstColor = isActiveParry ? [1.0, 0.96, 0.80] : [1.0, 0.88, 0.58];
    for (let s = 0; s < 2; s++) {
      const life = isActiveParry ? 0.14 : 0.10;
      this._pushFxParticle({
        x: bx + fx * 0.04,
        y: by,
        z: bz + fz * 0.04,
        vx: 0,
        vy: 0,
        vz: 0,
        color: burstColor,
        sprite: s === 0 ? 'blockspark1' : 'blockspark2',
        blend: 'add',
        alphaPeak: 1.0,
        size: 0.95,
        sizeStart: 0.72,
        sizeEnd: burstSizeEnd,
        gravity: 0,
        drag: 0,
        angle: s * 0.78 + (this.time * 7.0) % 6.28,
        spin: s === 0 ? 5.5 : -5.5,
        yaw: target.yaw,
        life,
        maxLife: life,
        tag: 'shield_block_flash',
      });
    }
    if (isActiveParry) {
      this._pushFxParticle({
        x: bx,
        y: by,
        z: bz,
        vx: 0,
        vy: 0,
        vz: 0,
        color: [1.0, 0.92, 0.62],
        sprite: 'impact_glow',
        blend: 'add',
        alphaPeak: 0.95,
        size: 1.2,
        sizeStart: 0.55,
        sizeEnd: 2.15,
        gravity: 0,
        drag: 0,
        angle: 0,
        spin: 0,
        yaw: target.yaw,
        life: 0.16,
        maxLife: 0.16,
        tag: 'shield_block_flash',
      });
    }

    // 2. block.effect: 18..26 golden-white sparks (1_nl_spark0005 / 0004) ricocheting off the shield plane!
    let outX = srcX - target.x;
    let outZ = srcZ - target.z;
    const oLen = Math.hypot(outX, outZ);
    if (oLen > 0.05) {
      outX /= oLen;
      outZ /= oLen;
    } else {
      outX = fx;
      outZ = fz;
    }
    const tangentX = -outZ;
    const tangentZ = outX;
    const sparkCount = isActiveParry ? 24 : 18;
    for (let i = 0; i < sparkCount; i++) {
      const spread = (Math.random() - 0.5) * 2.2;
      const fwdSpd = 2.0 + Math.random() * 5.8;
      const sideSpd = spread * (3.2 + Math.random() * 4.5);
      const life = 0.36 + Math.random() * 0.44;
      this._pushFxParticle({
        x: bx + (Math.random() - 0.5) * 0.16,
        y: by + (Math.random() - 0.5) * 0.18,
        z: bz + (Math.random() - 0.5) * 0.16,
        vx: outX * fwdSpd + tangentX * sideSpd,
        vy: 1.8 + Math.random() * 6.2,
        vz: outZ * fwdSpd + tangentZ * sideSpd,
        color: [1.0, 0.88, 0.46],
        colorStart: [1.0, 0.95, 0.72],
        colorEnd: [1.0, 0.45, 0.08],
        sprite: i % 2 === 0 ? 'spark' : 'spark_alt',
        blend: 'add',
        alphaPeak: 1.0,
        size: 0.24,
        sizeStart: isActiveParry ? 0.30 : 0.24,
        sizeEnd: 0.06,
        gravity: 11.8,
        drag: 1.2,
        stretchVel: 0.058,
        angle: 0,
        spin: 0,
        yaw: target.yaw,
        life,
        maxLife: life,
        tag: 'shield_block_spark',
      });
    }
  }

  _spawnMuzzleAndBeamFx(r, sx, sy, sz, dx, dy, dz, seq, chargeRatio = 1.0) {
    const fxCfg = r.fx || {};
    if (r.id === 'beast_blaze' || r.id === 'blaze') {
      const isBeastBlaze = r.id === 'beast_blaze';
      this._pushFxParticle({
        x: sx + dx * 0.25,
        y: sy + dy * 0.25,
        z: sz + dz * 0.25,
        vx: dx * 6.0,
        vy: dy * 6.0 + 0.5,
        vz: dz * 6.0,
        color: isBeastBlaze ? [1.0, 0.86, 0.38] : [1.0, 0.76, 0.28],
        sprite: 'fire_core',
        blend: 'add',
        alphaPeak: 0.95,
        size: 0.55,
        sizeStart: 0.42,
        sizeEnd: 0.95,
        gravity: -1.5,
        drag: 4.0,
        angle: (seq * 1.3) % 6.28,
        spin: 4.0,
        yaw: 0,
        life: 0.09,
        maxLife: 0.09,
        tag: isBeastBlaze ? 'beast_blaze_muzzle' : 'incin_muzzle',
      });
      if (seq % 2 === 0) {
        this._pushFxParticle({
          x: sx,
          y: sy,
          z: sz,
          vx: dx * (16 + Math.random() * 10) + (Math.random() - 0.5) * 3.5,
          vy: dy * 16 + 1.5 + Math.random() * 3.0,
          vz: dz * (16 + Math.random() * 10) + (Math.random() - 0.5) * 3.5,
          color: [1.0, 0.82, 0.32],
          sprite: 'star',
          blend: 'add',
          size: 0.22,
          sizeStart: 0.24,
          sizeEnd: 0.06,
          gravity: 5.5,
          drag: 1.5,
          stretchVel: 0.04,
          angle: 0,
          spin: 6.0,
          yaw: 0,
          life: 0.34,
          maxLife: 0.34,
        });
      }
      return;
    }

    if (fxCfg.muzzleFx === 'muzzle_mag') {
      this._pushFxParticle({
        x: sx,
        y: sy,
        z: sz,
        vx: dx * 3.0,
        vy: dy * 3.0,
        vz: dz * 3.0,
        color: [1.0, 0.90, 0.52],
        sprite: 'impact_glow',
        blend: 'add',
        size: 0.45,
        sizeStart: 0.38,
        sizeEnd: 0.68,
        gravity: 0,
        drag: 0,
        angle: seq * 0.9,
        spin: 0,
        yaw: 0,
        life: 0.07,
        maxLife: 0.07,
      });
    }

    // Beam weapons: Coilrifle rail + shock rings, Discharger arc, Fluxgun twin stream, Heal beam, Surge bio-beam
    if (fxCfg.beamFx === 'coil_rail') {
      const reach = 58;
      this.beams.push({
        x0: sx,
        y0: sy,
        z0: sz,
        x1: sx + dx * reach,
        y1: sy + dy * reach,
        z1: sz + dz * reach,
        width: 0.30,
        sprite: 'beam_mag',
        color: [0.62, 0.95, 1.0, 0.98],
        tileLen: 6.0,
        jitter: 0,
        life: 0.28,
        maxLife: 0.28,
      });
      for (let k = 1; k <= 6; k++) {
        const dist = k * 5.2;
        this._pushFxParticle({
          x: sx + dx * dist,
          y: sy + dy * dist,
          z: sz + dz * dist,
          vx: 0,
          vy: 0,
          vz: 0,
          color: [0.58, 0.94, 1.0],
          sprite: 'mag_ring',
          blend: 'add',
          alphaPeak: 0.90,
          size: 0.5,
          sizeStart: 0.34,
          sizeEnd: 1.55,
          gravity: 0,
          drag: 0,
          angle: k * 0.5,
          spin: 2.5,
          yaw: 0,
          life: 0.30,
          maxLife: 0.30,
        });
      }
    } else if (fxCfg.beamFx === 'electric_arc' || fxCfg.beamFx === 'flux_stream') {
      const fluxReach = r?.speed && r?.fuseSeconds ? clamp(r.speed * r.fuseSeconds, 6, 35) : 11.25;
      const reach = fxCfg.beamFx === 'flux_stream' ? fluxReach : 16.5;
      const life = fxCfg.beamFx === 'flux_stream' ? 0.085 : 0.14 + 0.10 * chargeRatio;
      this.beams.push({
        x0: sx,
        y0: sy,
        z0: sz,
        x1: sx + dx * reach,
        y1: sy + dy * reach,
        z1: sz + dz * reach,
        width: fxCfg.beamFx === 'flux_stream' ? 0.36 : 0.22 + 0.32 * chargeRatio,
        sprite: 'beam_elec3',
        color: [0.38, 0.95, 1.0, 0.96],
        tileLen: 4.5,
        jitter: fxCfg.beamFx === 'flux_stream' ? 0.22 : 0.24 + 0.18 * chargeRatio,
        seed: seq * 1.7,
        life,
        maxLife: life,
      });
    } else if (fxCfg.beamFx === 'heal_beam') {
      this.beams.push({
        x0: sx,
        y0: sy,
        z0: sz,
        x1: sx + dx * 15.0,
        y1: sy + dy * 15.0,
        z1: sz + dz * 15.0,
        width: 0.30,
        sprite: 'beam_heal',
        color: [0.46, 1.0, 0.82, 0.90],
        tileLen: 4.0,
        jitter: 0.08,
        seed: seq * 1.3,
        life: 0.13,
        maxLife: 0.13,
      });
    } else if (fxCfg.beamFx === 'entropy_stream') {
      const surgeReach = r?.speed && r?.fuseSeconds ? clamp(r.speed * r.fuseSeconds, 10, 35) : 30.0;
      this.beams.push({
        x0: sx,
        y0: sy,
        z0: sz,
        x1: sx + dx * surgeReach,
        y1: sy + dy * surgeReach,
        z1: sz + dz * surgeReach,
        width: 0.36,
        sprite: 'beam_entropy',
        color: [0.74, 0.46, 1.0, 0.92],
        tileLen: 4.5,
        jitter: 0.24,
        seed: seq * 1.9,
        life: 0.09,
        maxLife: 0.09,
      });
    }
  }

  _spawnImpactEffect(kind, x, y, z, baseColor) {
    if (kind === 'arrow_impact' || kind === 'mag_spark') {
      for (let i = 0; i < 4; i++) {
        const a = Math.random() * Math.PI * 2;
        this._pushFxParticle({
          x,
          y: y + 0.1,
          z,
          vx: Math.cos(a) * (0.8 + Math.random() * 1.8),
          vy: 0.6 + Math.random() * 1.4,
          vz: Math.sin(a) * (0.8 + Math.random() * 1.8),
          color: [0.76, 0.70, 0.58],
          sprite: i % 2 === 0 ? 'dust_1' : 'dust_2',
          blend: 'alpha',
          alphaPeak: 0.62,
          size: 0.45,
          sizeStart: 0.30,
          sizeEnd: 0.95,
          gravity: -0.6,
          drag: 2.6,
          angle: a,
          spin: (Math.random() - 0.5) * 2.0,
          yaw: a,
          life: 0.42,
          maxLife: 0.42,
        });
      }
      this._spawnParticles(x, y + 0.1, z, [1.0, 0.88, 0.48], kind === 'mag_spark' ? 7 : 4, 'spark', 'add');
      return;
    }

    if (kind === 'blaze_scorch' || kind === 'incinerator_scorch') {
      const groundY = Math.max(y, this.heightAt(x, z));
      this._pushFxParticle({
        x: x + (Math.random() - 0.5) * 0.4,
        y: groundY + 0.45,
        z: z + (Math.random() - 0.5) * 0.4,
        vx: (Math.random() - 0.5) * 0.8,
        vy: 1.2 + Math.random() * 1.4,
        vz: (Math.random() - 0.5) * 0.8,
        color: [1.0, 0.58, 0.14],
        colorStart: [1.0, 0.84, 0.36],
        colorEnd: [0.85, 0.22, 0.04],
        sprite: 'flames',
        blend: 'add',
        alphaPeak: 0.88,
        size: 0.95,
        sizeStart: 0.68,
        sizeEnd: 1.45,
        gravity: -2.0,
        drag: 2.5,
        angle: (Math.random() - 0.5) * 0.5,
        spin: (Math.random() - 0.5) * 1.8,
        yaw: 0,
        life: 0.46,
        maxLife: 0.46,
      });
      if (Math.random() < 0.35) {
        this._pushFxParticle({
          x,
          y: groundY + 0.7,
          z,
          vx: (Math.random() - 0.5) * 1.1,
          vy: 1.8 + Math.random() * 1.4,
          vz: (Math.random() - 0.5) * 1.1,
          color: [0.20, 0.18, 0.17],
          sprite: 'black_smoke',
          blend: 'alpha',
          alphaPeak: 0.46,
          size: 0.85,
          sizeStart: 0.55,
          sizeEnd: 1.85,
          gravity: -1.8,
          drag: 1.8,
          angle: Math.random() * 6.28,
          spin: (Math.random() - 0.5) * 1.5,
          yaw: 0,
          life: 0.72,
          maxLife: 0.72,
        });
      }
      return;
    }

    if (kind === 'electric_burst' || kind === 'coil_impact' || kind === 'frost_impact') {
      const col = kind === 'frost_impact' ? [0.52, 0.90, 1.0] : [0.38, 0.94, 1.0];
      this._pushFxParticle({
        x,
        y: y + 0.15,
        z,
        vx: 0,
        vy: 0,
        vz: 0,
        color: col,
        sprite: kind === 'coil_impact' ? 'mag_ring' : 'exp_blast_blue',
        blend: 'add',
        alphaPeak: 0.95,
        size: 0.9,
        sizeStart: 0.45,
        sizeEnd: 1.75,
        gravity: 0,
        drag: 0,
        angle: Math.random() * 6.28,
        spin: 3.5,
        yaw: 0,
        life: 0.24,
        maxLife: 0.24,
      });
      this._spawnParticles(x, y + 0.15, z, col, 7, 'spark', 'add');
      return;
    }

    if (kind === 'entropy_impact' || kind === 'heal_burst' || kind === 'spore_burst') {
      const col = baseColor || [0.38, 0.98, 0.56];
      this._pushFxParticle({
        x,
        y: y + 0.2,
        z,
        vx: 0,
        vy: 0.6,
        vz: 0,
        color: col,
        sprite: kind === 'spore_burst' ? 'shamanskull' : 'entropy_swirl',
        blend: kind === 'spore_burst' ? 'alpha' : 'add',
        alphaPeak: 0.90,
        size: 0.85,
        sizeStart: 0.55,
        sizeEnd: 1.55,
        gravity: -1.2,
        drag: 2.0,
        angle: 0,
        spin: kind === 'spore_burst' ? 0.6 : 6.0,
        yaw: 0,
        life: 0.38,
        maxLife: 0.38,
      });
      this._spawnParticles(x, y + 0.2, z, col, 6, 'star', 'add');
      return;
    }

    // Boulder / generic dust + spark impact
    for (let i = 0; i < 5; i++) {
      const a = Math.random() * Math.PI * 2;
      this._pushFxParticle({
        x,
        y: y + 0.2,
        z,
        vx: Math.cos(a) * (1.5 + Math.random() * 2.8),
        vy: 1.0 + Math.random() * 2.2,
        vz: Math.sin(a) * (1.5 + Math.random() * 2.8),
        color: [0.72, 0.66, 0.56],
        sprite: i % 2 === 0 ? 'dust_1' : 'dust_2',
        blend: 'alpha',
        alphaPeak: 0.68,
        size: 0.65,
        sizeStart: 0.45,
        sizeEnd: 1.55,
        gravity: -0.5,
        drag: 2.2,
        angle: a,
        spin: (Math.random() - 0.5) * 2.0,
        yaw: a,
        life: 0.52,
        maxLife: 0.52,
      });
    }
    this._spawnParticles(x, y + 0.2, z, baseColor || [1.0, 0.78, 0.36], 6, 'spark', 'add');
  }

  _spawnExplosionFx(x, y, z, radius = 3.0, color = [1.0, 0.48, 0.14], isBlue = false) {
    const scale = clamp(radius / 3.0, 0.65, 2.2);
    // 1. Blazing core flash
    this._pushFxParticle({
      x,
      y: y + 0.35,
      z,
      vx: 0,
      vy: 0.4,
      vz: 0,
      color: isBlue ? [0.55, 0.88, 1.0] : [1.0, 0.86, 0.42],
      sprite: isBlue ? 'exp_blast_blue' : 'exp_orange_blast',
      blend: 'add',
      alphaPeak: 1.0,
      size: 1.4 * scale,
      sizeStart: 0.8 * scale,
      sizeEnd: 3.2 * scale,
      gravity: 0,
      drag: 0,
      angle: Math.random() * 6.28,
      spin: 2.5,
      yaw: 0,
      life: 0.30,
      maxLife: 0.30,
    });
    // 2. Rolling fireballs
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + Math.random() * 0.5;
      const spd = (1.8 + Math.random() * 3.2) * scale;
      const life = 0.42 + Math.random() * 0.24;
      this._pushFxParticle({
        x: x + Math.cos(a) * 0.35 * scale,
        y: y + 0.3 + Math.random() * 0.4,
        z: z + Math.sin(a) * 0.35 * scale,
        vx: Math.cos(a) * spd,
        vy: 1.6 + Math.random() * 2.8,
        vz: Math.sin(a) * spd,
        color: isBlue ? [0.38, 0.78, 1.0] : color,
        flipbook: isBlue ? null : ['blaze_exp_0', 'blaze_exp_1', 'blaze_exp_2'],
        sprite: isBlue ? 'pulse_orb' : 'fire_core',
        blend: 'add',
        alphaPeak: 0.95,
        size: 1.1 * scale,
        sizeStart: 0.65 * scale,
        sizeEnd: 2.35 * scale,
        gravity: -2.2,
        drag: 2.6,
        angle: a,
        spin: (Math.random() - 0.5) * 4.0,
        yaw: a,
        life,
        maxLife: life,
      });
    }
    // 3. Rising dark smoke column (for non-electric explosions)
    if (!isBlue) {
      for (let i = 0; i < 5; i++) {
        const a = Math.random() * Math.PI * 2;
        const life = 0.78 + Math.random() * 0.38;
        this._pushFxParticle({
          x: x + Math.cos(a) * 0.4 * scale,
          y: y + 0.55,
          z: z + Math.sin(a) * 0.4 * scale,
          vx: Math.cos(a) * (0.9 + Math.random() * 1.8),
          vy: 2.2 + Math.random() * 2.4,
          vz: Math.sin(a) * (0.9 + Math.random() * 1.8),
          color: [0.18, 0.17, 0.16],
          sprite: 'black_smoke',
          blend: 'alpha',
          alphaPeak: 0.58,
          size: 1.2 * scale,
          sizeStart: 0.85 * scale,
          sizeEnd: 2.85 * scale,
          gravity: -1.8,
          drag: 1.9,
          angle: a,
          spin: (Math.random() - 0.5) * 1.6,
          yaw: a,
          life,
          maxLife: life,
        });
      }
    }
    this._spawnParticles(x, y + 0.4, z, isBlue ? [0.45, 0.90, 1.0] : [1.0, 0.82, 0.36], 12, 'spark', 'add');
  }

  addFloatingText(x, y, z, text, color) {
    if (this._drxSnapImmediate && text === 'LEVEL UP!') return;
    if (this.drxRemoteActive && text === 'LEVEL UP!') return;
    for (let i = this.floatingTexts.length - 1; i >= 0; i--) {
      const f = this.floatingTexts[i];
      if (f && f.text === text && f.life > 0.65 && Math.hypot(f.x - x, f.z - z) < 2.5) {
        return;
      }
    }
    if (this.floatingTexts.length > 32) this.floatingTexts.shift();
    this.floatingTexts.push({ x, y, z, text, color, life: 0.95, maxLife: 0.95 });
  }

  pushEvent(message, kind = 'ally') {
    this.events.unshift({ id: this.nextEntityId++, message, kind, until: this.time + 8.0 });
    if (this.events.length > 6) this.events.length = 6;
    this.eventVersion = (this.eventVersion || 0) + 1;
  }

  // Captures sub-tick pose snapshot before fixed 83.3Hz physics step for 60..240Hz render interpolation (REQ-042)
  captureRenderPrevState() {
    for (let i = 0; i < this.units.length; i++) {
      const u = this.units[i];
      u.renderPrevX = u.x;
      u.renderPrevY = u.y;
      u.renderPrevZ = u.z;
      u.renderPrevYaw = u.yaw;
      u.renderPrevAnimTime = u.animTime;
      u.renderPrevAnimClip = u.animClip;
    }
    for (let i = 0; i < this.npcs.length; i++) {
      const n = this.npcs[i];
      n.renderPrevX = n.x;
      n.renderPrevY = n.y;
      n.renderPrevZ = n.z;
      n.renderPrevYaw = n.yaw;
      n.renderPrevAnimTime = n.animTime;
      n.renderPrevAnimClip = n.animClip;
    }
  }

  // --- AUTHENTIC SAVAGE XR / DRX DUEL MODE (STANDALONE & POST-GAME ENDGAME DUEL ARENA — REQ-046) ---
  _findDuelRingCenter() {
    if (this.mapId === 'xr_duel_show') {
      return { x: 0, z: 0, radius: 18.0 };
    }
    const midX = ((this.teams.ally.baseX || 0) + (this.teams.enemy.baseX || 0)) * 0.5;
    const midZ = ((this.teams.ally.baseZ || 0) + (this.teams.enemy.baseZ || 0)) * 0.5;
    const clear = this.nav.findNearestWalkablePoint(midX, midZ, 1.8, 56);
    return { x: clear.x, z: clear.z, radius: 16.5 };
  }

  startDuelMode(kind = 'standalone', options = undefined) {
    const ring = this._findDuelRingCenter();
    const meleeOnly =
      options?.meleeOnly !== undefined ? Boolean(options.meleeOnly) : Boolean(this.meleeOnlyOption);
    const state = {
      active: true,
      kind,
      round: 1,
      allyWins: 0,
      enemyWins: 0,
      meleeOnly,
      arenaX: ring.x,
      arenaZ: ring.z,
      arenaRadius: ring.radius,
      challengerIdx: 0,
      roundResetTimer: 0,
      opponentId: null,
      opponentName: 'Challenger',
      bannerText: '',
    };
    if (kind === 'endgame') {
      this.endgameDuel = state;
      this.duelState = null;
    } else {
      this.duelState = state;
      this.endgameDuel = null;
    }
    this._setupDuelRound(state);
    return state;
  }

  startEndgameDuelArena() {
    for (const b of this.buildings) {
      b.isTower = false;
      b.attackDamage = 0;
    }
    this.projectiles.length = 0;
    this.demoCharges.length = 0;
    this.deployables.length = 0;
    const st = this.startDuelMode('endgame', { meleeOnly: false });
    this.pushEvent(
      `${this.winner === 'ally' ? 'VICTORY' : 'DEFEAT'}! Post-Game DUEL ARENA is LIVE — clash 1v1 in the ring!`,
      'ally'
    );
    return st;
  }

  getActiveDuelInfo() {
    return this.endgameDuel?.active ? this.endgameDuel : this.duelState?.active ? this.duelState : null;
  }

  _setupDuelRound(state) {
    if (!state) return;
    const p = this.player;
    if (!p) return;
    if (p.inCommanderSeat) p.inCommanderSeat = false;

    const enemyCandidates = this.units.filter((u) => u.team === 'enemy' && !u.isWorker);
    if (enemyCandidates.length === 0) {
      const f = FACTIONS[this.enemyFaction];
      const spawned = this.spawnWarrior('enemy', f.units[0].id, false);
      enemyCandidates.push(spawned);
    }

    const foe = enemyCandidates[state.challengerIdx % enemyCandidates.length];
    const enemyRoster = FACTIONS[this.enemyFaction].units.filter((u) => !u.isSiege);
    if (!foe.isRemotePeer && enemyRoster.length > 0) {
      const pickDef = enemyRoster[(state.round - 1 + state.challengerIdx) % enemyRoster.length];
      foe.personalGold = Math.max(foe.personalGold || 0, 25000);
      this.redeployUnit(foe, pickDef.id, null, pickDef.defaultWeapon);
    }

    for (const u of this.units) {
      if (u.id === p.id || u.id === foe.id) {
        u.duelSpectating = false;
      } else {
        u.duelSpectating = true;
        u.blocking = false;
        u.sprinting = false;
        u.activeSwing = null;
      }
    }

    const sep = 6.2;
    const ax = clamp(state.arenaX - sep, -this.worldHalf + 8, this.worldHalf - 8);
    const az = clamp(state.arenaZ, -this.worldHalf + 8, this.worldHalf - 8);
    const bx = clamp(state.arenaX + sep, -this.worldHalf + 8, this.worldHalf - 8);
    const bz = clamp(state.arenaZ, -this.worldHalf + 8, this.worldHalf - 8);

    const resetFighter = (u, fx, fz, fyaw) => {
      u.dead = false;
      u.respawnTimer = 0;
      u.duelSpectating = false;
      u.inCommanderSeat = false;
      u.hp = u.maxHp;
      u.stamina = u.maxStamina;
      u.mana = u.maxMana || 100;
      u.stunTimer = 0;
      u.blockStunTimer = 0;
      u.hitFlinchTimer = 0;
      u.blockRecastCooldown = 0;
      u.blockHeldDuration = 0;
      u.blockBrokenUntilRelease = false;
      u.blocking = false;
      u._wasBlocking = false;
      u.activeSwing = null;
      u.queuedFlurry = false;
      u.meleeCooldown = 0;
      u.comboExhausted = false;
      u.comboExhaustTimer = 0;
      u.flurryChainStep = 0;
      u.comboStep = 0;
      u.comboResetTimer = 0;
      u.rangedCooldown = 0;
      u.leapCooldown = 0;
      u.kitCooldown = 0;
      u.itemCooldown = 0;
      u.packCooldown = 0;
      u.activeSlot = 1;
      u.x = fx;
      u.z = fz;
      u.y = this.heightAt(fx, fz);
      u.vy = 0;
      u.onGround = true;
      u.yaw = fyaw;
      u.knockVx = 0;
      u.knockVz = 0;
      u.buffSwift = 0;
      u.buffFury = 0;
      u.rabidTimer = 0;
      u.blessedTimer = 0;
      u.vampiricTimer = 0;
      u.poisonTimer = 0;
      u.acidTimer = 0;
      u.slowTimer = 0;
      u.immobilizedTimer = 0;
      u.entangledTimer = 0;
      u.protectTimer = 0;
      u.immolateTimer = 0;
      u.aiParryHold = 0;
      u.aiHumanSwingPause = 0;
      this._initAnimState(u);
    };

    resetFighter(p, ax, az, Math.PI * 0.5);
    resetFighter(foe, bx, bz, -Math.PI * 0.5);

    state.opponentId = foe.id;
    state.opponentName = foe.name;
    state.roundResetTimer = 0;
    state.bannerText = `Round ${state.round}: ${p.name} vs ${foe.name}`;
    this.projectiles.length = 0;
  }

  // Direct Duel Matchup Configurator: select any unit class vs any unit class (including cross-faction & mirror duels)
  // with optional level and duelSkill ('master' | 'veteran' | 'novice') overrides!
  configureDuelMatchup(allyClassId, enemyClassId, opts = {}) {
    let st = this.getActiveDuelInfo();
    if (!st) {
      st = this.startDuelMode('standalone', { meleeOnly: opts.meleeOnly });
    }
    if (opts.meleeOnly !== undefined) {
      st.meleeOnly = Boolean(opts.meleeOnly);
    }
    const findUnitFaction = (classId) => {
      for (const [fKey, fDef] of Object.entries(FACTIONS)) {
        if (fDef.units.some((u) => u.id === classId)) return fKey;
      }
      return null;
    };

    const p = this.player;
    let foe = this.units.find((u) => u.id === st.opponentId);
    if (!foe) {
      foe = this.units.find((u) => u.team === 'enemy' && !u.isWorker);
    }
    if (!foe) {
      const f = FACTIONS[this.enemyFaction];
      foe = this.spawnWarrior('enemy', f.units[0].id, false);
    }

    if (p && allyClassId) {
      const fKey = findUnitFaction(allyClassId);
      if (fKey) this.teams[p.team].faction = fKey;
      p.personalGold = Math.max(p.personalGold || 0, 50000);
      this.redeployUnit(p, allyClassId, null, opts.allyWeapon || p.def?.defaultWeapon);
    }
    if (foe && enemyClassId) {
      const fKey = findUnitFaction(enemyClassId);
      if (fKey) this.teams[foe.team].faction = fKey;
      foe.personalGold = Math.max(foe.personalGold || 0, 50000);
      this.redeployUnit(foe, enemyClassId, null, opts.enemyWeapon || foe.def?.defaultWeapon);
    }

    const sep = 6.2;
    const ax = clamp(st.arenaX - sep, -this.worldHalf + 8, this.worldHalf - 8);
    const az = clamp(st.arenaZ, -this.worldHalf + 8, this.worldHalf - 8);
    const bx = clamp(st.arenaX + sep, -this.worldHalf + 8, this.worldHalf - 8);
    const bz = clamp(st.arenaZ, -this.worldHalf + 8, this.worldHalf - 8);

    const prepFighter = (u, fx, fz, fyaw, lvl, skill) => {
      if (!u) return;
      if (typeof lvl === 'number' && lvl >= 1) {
        u.level = Math.max(1, Math.floor(lvl));
        this._applyUnitLevelStats(u);
      }
      u.duelSkill = skill || 'veteran';
      u.dead = false;
      u.respawnTimer = 0;
      u.duelSpectating = false;
      u.inCommanderSeat = false;
      u.hp = u.maxHp;
      u.stamina = u.maxStamina;
      u.mana = u.maxMana || 100;
      u.stunTimer = 0;
      u.blockStunTimer = 0;
      u.hitFlinchTimer = 0;
      u.blockRecastCooldown = 0;
      u.blockHeldDuration = 0;
      u.blockBrokenUntilRelease = false;
      u.blocking = false;
      u._wasBlocking = false;
      u.activeSwing = null;
      u.queuedFlurry = false;
      u.meleeCooldown = 0;
      u.comboExhausted = false;
      u.comboExhaustTimer = 0;
      u.flurryChainStep = 0;
      u.comboStep = 0;
      u.comboResetTimer = 0;
      u.rangedCooldown = 0;
      u.leapCooldown = 0;
      u.kitCooldown = 0;
      u.itemCooldown = 0;
      u.packCooldown = 0;
      u.activeSlot = 1;
      u.x = fx;
      u.z = fz;
      u.y = this.heightAt(fx, fz);
      u.vy = 0;
      u.onGround = true;
      u.yaw = fyaw;
      u.knockVx = 0;
      u.knockVz = 0;
      u.buffSwift = 0;
      u.buffFury = 0;
      u.rabidTimer = 0;
      u.blessedTimer = 0;
      u.vampiricTimer = 0;
      u.poisonTimer = 0;
      u.acidTimer = 0;
      u.slowTimer = 0;
      u.immobilizedTimer = 0;
      u.entangledTimer = 0;
      u.protectTimer = 0;
      u.immolateTimer = 0;
      u.aiParryHold = 0;
      u.aiHumanSwingPause = 0;
      this._initAnimState(u);
    };

    prepFighter(p, ax, az, Math.PI * 0.5, opts.allyLevel, opts.allySkill);
    prepFighter(foe, bx, bz, -Math.PI * 0.5, opts.enemyLevel, opts.enemySkill);

    for (const u of this.units) {
      u.duelSpectating = u.id !== p?.id && u.id !== foe?.id;
    }

    st.opponentId = foe ? foe.id : null;
    st.opponentName = foe ? foe.name : 'Challenger';
    st.roundResetTimer = 0;
    st.bannerText = `Round ${st.round}: ${p?.name || 'Player'} vs ${foe?.name || 'Challenger'}`;
    this.projectiles.length = 0;
    this.aoeZones.length = 0;
    this.deployables.length = 0;
    return { ally: p, enemy: foe, state: st };
  }

  _onDuelistKilled(victim, killer) {
    const st = this.getActiveDuelInfo();
    if (!st || st.roundResetTimer > 0) return;
    if (victim.id !== this.player?.id && victim.id !== st.opponentId) return;
    if (victim.team === 'enemy') {
      st.allyWins += 1;
      this.pushEvent(
        `Duel Round ${st.round} WON vs ${victim.name}! (${st.allyWins} - ${st.enemyWins})`,
        'ally'
      );
    } else {
      st.enemyWins += 1;
      this.pushEvent(
        `Duel Round ${st.round} LOST to ${killer?.name || st.opponentName}! (${st.allyWins} - ${st.enemyWins})`,
        'enemy'
      );
    }
    st.roundResetTimer = 1.85;
  }

  nextDuelChallenger() {
    const st = this.getActiveDuelInfo();
    if (!st) return false;
    st.challengerIdx += 1;
    st.round += 1;
    this._setupDuelRound(st);
    this.sfx.play('duel', 0.26);
    return true;
  }

  toggleDuelMeleeOnly() {
    const st = this.getActiveDuelInfo();
    if (!st) return false;
    st.meleeOnly = !st.meleeOnly;
    if (st.meleeOnly && this.player) {
      this.player.activeSlot = 1;
    }
    return st.meleeOnly;
  }

  _stepDuelArena(dt) {
    if (this.drxRemoteActive) return;
    const st = this.getActiveDuelInfo();
    if (!st) return;
    if (st.roundResetTimer > 0) {
      st.roundResetTimer -= dt;
      if (st.roundResetTimer <= 0) {
        st.round += 1;
        st.challengerIdx += 1;
        this._setupDuelRound(st);
      }
      return;
    }
    // Keep active duelists inside the arena ring
    const fighters = [this.player, this.units.find((u) => u.id === st.opponentId)];
    const maxR = st.arenaRadius || 17.5;
    for (let i = 0; i < fighters.length; i++) {
      const f = fighters[i];
      if (!f || f.dead) continue;
      const dx = f.x - st.arenaX;
      const dz = f.z - st.arenaZ;
      const d = Math.hypot(dx, dz);
      if (d > maxR) {
        f.x = st.arenaX + (dx / d) * maxR;
        f.z = st.arenaZ + (dz / d) * maxR;
        if (f.onGround) f.y = this.heightAt(f.x, f.z);
      }
    }
  }

  // --- REAL-TIME MULTIPLAYER STATE SNAPSHOT & EVENT SYNC (REQ-047) ---
  exportLocalNetState() {
    const p = this.player;
    if (!p) return null;
    return {
      team: p.team,
      faction: p.faction,
      classId: p.classId,
      weaponId: p.equippedWeapon?.id || p.def?.defaultWeapon || 'crossbow',
      x: Math.round(p.x * 100) / 100,
      y: Math.round(p.y * 100) / 100,
      z: Math.round(p.z * 100) / 100,
      yaw: Math.round(p.yaw * 1000) / 1000,
      pitch: Math.round((p.pitch || 0) * 1000) / 1000,
      hp: Math.round(p.hp),
      maxHp: Math.round(p.maxHp),
      dead: Boolean(p.dead),
      blocking: Boolean(p.blocking),
      sprinting: Boolean(p.sprinting),
      isMoving: Boolean(p.isMoving),
      activeSlot: p.activeSlot || 1,
      animClip: p.animClip || 'idle',
    };
  }

  exportBuildingNetState(b) {
    if (!b || b.isHQ) return null;
    const faction =
      b.faction === 'beast' || b.faction === 'human'
        ? b.faction
        : b.team === 'ally'
          ? this.allyFaction
          : this.enemyFaction;
    return {
      netBldId: b.netBldId || `bld_${Math.round(b.x * 10)}_${Math.round(b.z * 10)}_${b.defId}`,
      faction,
      defId: b.defId,
      x: Math.round(b.x * 100) / 100,
      y: Math.round(b.y * 100) / 100,
      z: Math.round(b.z * 100) / 100,
      yaw: Math.round((b.yaw || 0) * 1000) / 1000,
      hp: Math.max(0, Math.round(b.hp)),
      maxHp: Math.max(1, Math.round(b.maxHp)),
      built: Boolean(b.built),
      buildProgress: Math.round((b.buildProgress || 0) * 1000) / 1000,
      buildTime: Math.max(1, Number(b.buildTime) || 10),
      destroyed: Boolean(b.destroyed || b.hp <= 0),
    };
  }

  applyNetBuilding(sb, assignWorker = false) {
    if (!sb || !sb.defId) return null;
    const faction = sb.faction === 'beast' ? 'beast' : 'human';
    const teamKey = faction === this.allyFaction ? 'ally' : 'enemy';
    const bDef = FACTIONS[faction]?.buildings?.find((d) => d.id === sb.defId);
    if (!bDef) return null;
    const netBldId = String(
      sb.netBldId || `bld_${Math.round((Number(sb.x) || 0) * 10)}_${Math.round((Number(sb.z) || 0) * 10)}_${sb.defId}`
    );
    let existing = this.buildings.find((b) => !b.isHQ && b.netBldId === netBldId);
    if (!existing) {
      const sx = Number(sb.x) || 0;
      const sz = Number(sb.z) || 0;
      existing = this.buildings.find(
        (b) =>
          !b.isHQ &&
          b.defId === sb.defId &&
          b.faction === faction &&
          Math.hypot(b.x - sx, b.z - sz) < 0.65
      );
      if (existing && !existing.netBldId) existing.netBldId = netBldId;
    }

    const destroyed = Boolean(sb.destroyed || Number(sb.hp) <= 0);
    if (destroyed) {
      if (existing) {
        existing.hp = 0;
        existing.destroyed = true;
      }
      return existing || null;
    }

    const x = Number(sb.x) || 0;
    const z = Number(sb.z) || 0;
    const yaw = wrapAngle(Number(sb.yaw) || 0);
    const maxHp = Math.max(1, Math.round(Number(sb.maxHp) || bDef.hp || 500));
    const hp = clamp(Math.round(Number(sb.hp) ?? maxHp), 1, maxHp);
    const built = Boolean(sb.built);
    const buildTime = Math.max(1, Number(sb.buildTime) || bDef.buildTime || 10);
    const buildProgress = built
      ? buildTime
      : clamp(Number(sb.buildProgress) || 0, 0, buildTime);

    if (!existing) {
      existing = {
        id: this.nextEntityId++,
        netBldId,
        team: teamKey,
        faction,
        defId: bDef.id,
        name: bDef.name,
        meshKey: bDef.meshKey || bDef.id,
        x,
        y: this.heightAt(x, z),
        z,
        yaw,
        scale: 1.0,
        radius: bDef.radius,
        hp,
        maxHp,
        built,
        buildProgress,
        buildTime,
        buildTimeMs: bDef.buildTimeMs || buildTime * 1000,
        isHQ: false,
        isNetSynced: true,
        isSpawn: Boolean(bDef.isSpawn),
        isDropoff: Boolean(bDef.isDropoff),
        isTower: Boolean(bDef.isTower),
        attackRange: bDef.attackRange || 0,
        attackDamage: bDef.attackDamage || 0,
        attackCooldown: bDef.attackCooldown || 0.8,
        fireTimer: 0,
        hitFlash: 0,
      };
      this.buildings.push(existing);
      if (!built && assignWorker && teamKey === 'ally') {
        const w = this.units.find((u) => u.team === 'ally' && u.isWorker && !u.dead && u.order?.type !== 'build');
        if (w) w.order = { type: 'build', targetId: existing.id, x: existing.x, z: existing.z };
      }
    } else {
      existing.netBldId = netBldId;
      existing.isNetSynced = true;
      existing.team = teamKey;
      existing.faction = faction;
      existing.x = x;
      existing.y = this.heightAt(x, z);
      existing.z = z;
      existing.yaw = yaw;
      existing.hp = hp;
      existing.maxHp = maxHp;
      existing.built = built;
      existing.buildProgress = buildProgress;
    }
    return existing;
  }

  applyNetBuildings(list = []) {
    if (!Array.isArray(list)) return 0;
    let applied = 0;
    for (const sb of list) {
      if (this.applyNetBuilding(sb, true)) applied += 1;
    }
    return applied;
  }

  setDrxDemoAllyTeam(teamNum) {
    const wanted = Number(teamNum) === 2 ? 'beast' : 'human';
    if (this.allyFaction === wanted) return false;
    this.allyFaction = wanted;
    this.enemyFaction = wanted === 'human' ? 'beast' : 'human';
    const flip = (t) => (t === 'ally' ? 'enemy' : t === 'enemy' ? 'ally' : t);
    if (this.teams?.ally) {
      this.teams.ally.faction = this.allyFaction;
      if (this.teams.ally.hq) {
        this.teams.ally.hq.faction = this.allyFaction;
        this.teams.ally.hq.meshKey = this.allyFaction === 'beast' ? 'lair' : 'stronghold';
      }
    }
    if (this.teams?.enemy) {
      this.teams.enemy.faction = this.enemyFaction;
      if (this.teams.enemy.hq) {
        this.teams.enemy.hq.faction = this.enemyFaction;
        this.teams.enemy.hq.meshKey = this.enemyFaction === 'beast' ? 'lair' : 'stronghold';
      }
    }
    for (const u of this.units || []) {
      if (u && u !== this.player && u.isRemotePeer) u.team = flip(u.team);
    }
    for (const b of this.buildings || []) {
      if (b && !b.isHQ && (b.isRemoteBuilding || b.isNetSynced)) {
        if (b.faction === 'human' || b.faction === 'beast') {
          b.team = b.faction === this.allyFaction ? 'ally' : 'enemy';
        } else {
          b.team = flip(b.team);
        }
      }
    }
    for (const dep of this.deployables || []) {
      if (dep && dep.isRemoteDeployable) dep.team = flip(dep.team);
    }
    return true;
  }

  loadDownloadedDrxMap(mapPayload) {
    if (!mapPayload || !mapPayload.ok || !Array.isArray(mapPayload.heightGrid)) {
      return false;
    }
    this.drxDownloadedMap = mapPayload;
    this.drxRemoteActive = true;
    const gw = Math.max(2, Number(mapPayload.gw) || 64);
    const gh = Math.max(2, Number(mapPayload.gh) || 64);
    const grid = mapPayload.heightGrid;
    const worldHalf = Number(mapPayload.worldHalf) || this.mapDef?.worldHalf || 160;
    const sampleHm = (wx, wz) => {
      // Silverback .hm row 0 is South (sy=0 -> wz=+worldHalf), row gh-1 is North (sy=worldH -> wz=-worldHalf).
      // Exact cell spacing = (2 * worldHalf) / gw (100 SB = 5.0m per cell, matching config.js:4559 & silverback.bin).
      const u = clamp(((wx + worldHalf) / (2 * worldHalf)) * gw, 0, gw - 1.0001);
      const v = clamp(((worldHalf - wz) / (2 * worldHalf)) * gh, 0, gh - 1.0001);
      const x0 = Math.floor(u);
      const z0 = Math.floor(v);
      const x1 = Math.min(gw - 1, x0 + 1);
      const z1 = Math.min(gh - 1, z0 + 1);
      const tx = u - x0;
      const tz = v - z0;
      const h00 = grid[z0 * gw + x0] ?? 0;
      const h10 = grid[z0 * gw + x1] ?? h00;
      const h01 = grid[z1 * gw + x0] ?? h00;
      const h11 = grid[z1 * gw + x1] ?? h00;
      // Silverback64 World_CalcPos triangulates each terrain quad along the (0,1)-(1,0) diagonal (tx + tz <= 1).
      if (tx + tz <= 1.0) {
        return h00 + tx * (h10 - h00) + tz * (h01 - h00);
      }
      return h11 + (1.0 - tx) * (h01 - h11) + (1.0 - tz) * (h10 - h11);
    };

    const physWaterFloorY = Number.isFinite(Number(mapPayload.physicsWaterFloorY))
      ? Number(mapPayload.physicsWaterFloorY)
      : null;
    const samplePhysicsHm = (wx, wz) => {
      const h = sampleHm(wx, wz);
      return !this.isNativeDemo && physWaterFloorY !== null && h < physWaterFloorY ? physWaterFloorY : h;
    };

    this.mapId = mapPayload.map || this.mapId;
    this.mapDef = {
      ...this.mapDef,
      id: mapPayload.map || this.mapDef.id,
      name: `${mapPayload.map} (Live DRX)`,
      worldHalf,
      isDrxDownloaded: true,
      hasWater: false,
      waterLevel: -999,
      physicsWaterFloorY: physWaterFloorY,
      bridges: [],
      river: null,
      terrainTex: resolveBridgeAssetUrl(mapPayload.terrainTex) || null,
      splatTex: resolveBridgeAssetUrl(mapPayload.splatTex) || null,
      cmTex: resolveBridgeAssetUrl(mapPayload.cmTex) || null,
      hasOfficialTerrain: Boolean(mapPayload.terrainTex),
      fogColor: Array.isArray(mapPayload.fogColor) ? mapPayload.fogColor : this.mapDef.fogColor,
      skyHorizon: Array.isArray(mapPayload.skyHorizon) ? mapPayload.skyHorizon : this.mapDef.skyHorizon,
      skyZenith: Array.isArray(mapPayload.skyZenith) ? mapPayload.skyZenith : this.mapDef.skyZenith,
      sunColor: Array.isArray(mapPayload.sunColor) ? mapPayload.sunColor : this.mapDef.sunColor,
      sunDir: Array.isArray(mapPayload.sunDir) ? mapPayload.sunDir : null,
      backFillColor: Array.isArray(mapPayload.backFillColor) ? mapPayload.backFillColor : this.mapDef.backFillColor,
      ambientBoost: Number.isFinite(Number(mapPayload.ambientBoost)) ? Number(mapPayload.ambientBoost) : this.mapDef.ambientBoost,
      terLight: mapPayload.terLight && typeof mapPayload.terLight === 'object' ? mapPayload.terLight : (this.mapDef.terLight || null),
      _defaultAtmosphere: null,
      fogScale: Number.isFinite(Number(mapPayload.fogScale)) ? Number(mapPayload.fogScale) : 1.0,
      fogNear: Number.isFinite(Number(mapPayload.fogNear)) ? Number(mapPayload.fogNear) : null,
      fogFar: Number.isFinite(Number(mapPayload.fogFar)) ? Number(mapPayload.fogFar) : null,
      props: [],
      walkSurfaces: [],
      sampleWalkSurfaceFn: null,
      heightFn: samplePhysicsHm,
      rawTerrainHeightFn: sampleHm,
    };
    this.mapDef._lodChunksCache = null;
    this.worldHalf = worldHalf;
    this.terrainHalf = worldHalf;
    if (this.nav) {
      this.nav.worldHalf = worldHalf;
    }

    const resolveObjY = (rawY, groundY) => {
      const yNum = rawY != null && Number.isFinite(Number(rawY)) ? Number(rawY) : NaN;
      const isUnsnappedZero = Number.isFinite(yNum) && Math.abs(yNum) < 0.02 && Math.abs(groundY) > 1.5;
      return Number.isFinite(yNum) && !isUnsnappedZero ? { y: yNum, explicit: true } : { y: groundY, explicit: false };
    };

    // Replace Stronghold / Lair HQ coordinates from downloaded .objpos commandCenters
    if (Array.isArray(mapPayload.commandCenters) && mapPayload.commandCenters.length >= 2) {
      const c0 = mapPayload.commandCenters[0];
      const c1 = mapPayload.commandCenters[1];
      const c0Y = resolveObjY(c0.y, sampleHm(c0.x, c0.z));
      const c1Y = resolveObjY(c1.y, sampleHm(c1.x, c1.z));
      this.mapDef.allyBase = { x: c0.x, y: c0Y.y, z: c0.z, yaw: c0.yaw || 0 };
      this.mapDef.enemyBase = { x: c1.x, y: c1Y.y, z: c1.z, yaw: c1.yaw || 0 };
      if (this.teams?.ally?.hq) {
        this.teams.ally.hq.x = c0.x;
        this.teams.ally.hq.z = c0.z;
        this.teams.ally.hq.yaw = c0.yaw || 0;
        this.teams.ally.hq.y = c0Y.y;
        this.teams.ally.hq.hasServerY = c0Y.explicit;
        this.teams.ally.baseX = c0.x;
        this.teams.ally.baseZ = c0.z;
      }
      if (this.teams?.enemy?.hq) {
        this.teams.enemy.hq.x = c1.x;
        this.teams.enemy.hq.z = c1.z;
        this.teams.enemy.hq.yaw = c1.yaw || 0;
        this.teams.enemy.hq.y = c1Y.y;
        this.teams.enemy.hq.hasServerY = c1Y.explicit;
        this.teams.enemy.baseX = c1.x;
        this.teams.enemy.baseZ = c1.z;
      }
    }

    // Clear non-HQ buildings, loot bags, and projectiles from the initial placeholder map
    const hqSet = new Set([this.teams?.ally?.hq, this.teams?.enemy?.hq].filter(Boolean));
    this.buildings = this.buildings.filter((b) => hqSet.has(b));
    this.goodieBags = [];
    this.projectiles = [];

    // Replace mines from downloaded .objpos (always clear stale placeholder mines & preserve exact .s2z scale & elevation!)
    this.mines = Array.isArray(mapPayload.mines)
      ? mapPayload.mines.map((m, idx) => {
          const mScale = Number.isFinite(Number(m.scale)) && Number(m.scale) > 0 ? Number(m.scale) : 1.0;
          const mY = resolveObjY(m.y, sampleHm(m.x, m.z));
          return {
            id: 8000 + idx,
            type: m.type === 'redstone' ? 'redstone' : 'gold',
            x: m.x,
            y: mY.y,
            hasObjY: mY.explicit,
            z: m.z,
            yaw: m.yaw || 0,
            scale: mScale,
            radius: Number((3.4 * mScale).toFixed(2)),
            amount: m.amount || (m.type === 'gold' ? 14000 : 12000),
            maxAmount: m.amount || (m.type === 'gold' ? 14000 : 12000),
          };
        })
      : [];

    // Replace trees, bridges & props from downloaded .objpos (always clear stale eden2 bridges/trees)
    this.props = Array.isArray(mapPayload.props)
      ? mapPayload.props.map((pr) => {
          const groundY = sampleHm(pr.x, pr.z);
          // Use Silverback .objpos world Y (sz * 0.05) across structural, sunken, and bridge props;
          // fall back to terrain groundY only for unsnapped zero placeholders (wy == 0 on steep hills).
          const propY = resolveObjY(pr.y, groundY).y;
          return {
            kind: pr.kind,
            x: pr.x,
            y: propY,
            z: pr.z,
            yaw: pr.yaw || 0,
            scale: pr.scale || 1.0,
          };
        })
      : [];
    this.mapDef.props = this.props;
    const drxWalkSurfaces = this.props.filter(
      (pr) =>
        pr.kind === 'rope_bridge02' ||
        pr.kind === 'stone_bridge' ||
        pr.kind === 'moss_bridge' ||
        pr.kind === 'stairs' ||
        pr.kind === 'mossrock_flat' ||
        pr.kind === 'ladder2' ||
        pr.kind === 'ladder' ||
        pr.kind === 'moss_ladder'
    );
    const prevTemplates = this.mapDef.walkSurfaceTemplates || {};
    const walkSampler = createWalkSurfaceSampler(drxWalkSurfaces, sampleHm, prevTemplates);
    this.mapDef.walkSurfaces = drxWalkSurfaces;
    this.mapDef.sampleWalkSurfaceFn = walkSampler;
    this.mapDef.heightFn = (wx, wz) => {
      const ry = samplePhysicsHm(wx, wz);
      const ws = walkSampler(wx, wz, ry);
      return ws ? ws.y : ry;
    };

    // Replace NPCs from downloaded .objpos when offline/demo; on a live external DRX server,
    // NPCs are streamed authoritatively from SNET_FRAME rather than spawned as static local dummies.
    this.npcs = [];
    if (!(this.drxRemoteActive && !this.isNativeDemo) && Array.isArray(mapPayload.npcs)) {
      for (const n of mapPayload.npcs) {
        this._spawnNPC(n.type, n.x, n.z, n.yaw || 0, n.scale || 1.0);
      }
    }

    if (this.nav && typeof this.nav.rebuild === 'function') {
      this.nav.rebuild(this.mapDef);
    }
    for (const u of this.units) {
      u.y = this.heightAt(u.x, u.z);
    }
    for (const b of this.buildings) {
      if (!b.hasServerY) {
        b.y = this.heightAt(b.x, b.z);
      }
    }
    for (const m of this.mines) {
      if (!m.hasObjY) {
        m.y = this.heightAt(m.x, m.z);
      }
    }
    if (this.player && this.teams?.ally?.hq) {
      const hq = this.teams.ally.hq;
      const pt = this.findPerimeterSpawnPoint(hq, this.player.radius || 0.85, 0);
      this.player.x = pt.x;
      this.player.z = pt.z;
      this.player.y = this.heightAt(this.player.x, this.player.z);
      this.ensureUnitClearOfBuildings(this.player);
    } else if (this.player) {
      this.player.y = this.heightAt(this.player.x, this.player.z);
    }
    // Relocate workers to their downloaded HQs (both ally and enemy) so no workers ever stay stranded
    let allyWIdx = 0;
    let enemyWIdx = 0;
    for (const u of this.units) {
      if (u.isWorker) {
        const teamKey = u.team;
        const hq = this.teams?.[teamKey]?.hq;
        if (hq) {
          const wIdx = teamKey === 'ally' ? allyWIdx++ : enemyWIdx++;
          const pt = this.findPerimeterSpawnPoint(hq, u.radius || 0.7, wIdx);
          u.x = pt.x;
          u.z = pt.z;
          u.y = this.heightAt(u.x, u.z);
          u.task = 'idle';
          u.targetMine = null;
          u.path = null;
        }
      }
    }
    // When connected to a live external DRX server, clear offline local bots & enemy workers
    // (the live remote server streams entities and players across UDP/SNET_FRAME)
    if (this.drxRemoteActive) {
      this.units = this.units.filter(
        (u) => u === this.player || u.isRemotePeer || (u.isWorker && u.team === 'ally')
      );
      if (this.teams?.enemy) {
        this.teams.enemy.workerQueue = [];
      }
    }
    this.pushEvent(`Loaded live DRX .s2z map: ${mapPayload.map} (${gw}x${gh}, ±${worldHalf}m)`, 'ally');
    return true;
  }

  applyDrxPlayers(players = [], serverInfo = null) {
    this.drxLivePlayers = Array.isArray(players) ? players.slice() : [];
    if (serverInfo && typeof serverInfo === 'object') {
      this.drxServerInfo = serverInfo;
    }
    if (this.drxRemoteActive) {
      // Replace offline AI filler units & workers with live players/workers from the external DRX server
      this.units = this.units.filter((u) => u === this.player || u.isRemotePeer);
      const seenPeerIds = new Set();
      const localNameNorm = String(this.player?.name || '').replace(/\^./g, '').trim().toLowerCase();
      this.drxLivePlayers.forEach((rp, idx) => {
        const cleanName = String(rp.name || `Player${idx + 1}`).slice(0, 48);
        const plainName = cleanName.replace(/\^./g, '').trim().toLowerCase();
        const peerId = `drx_${cleanName}`;
        const entPeerId = rp.client_num != null ? `drx_ent_${rp.client_num}` : null;
        if (
          (this.drxLocalClientNum != null && Number(rp.client_num) === Number(this.drxLocalClientNum)) ||
          plainName === 'project-x' ||
          (localNameNorm && plainName === localNameNorm)
        ) {
          // Local client in-game representation — never spawn a duplicate remote ghost
          this.removeRemotePeer(peerId);
          if (entPeerId) this.removeRemotePeer(entPeerId);
          this.units = this.units.filter(
            (x) =>
              x === this.player ||
              (x.remotePeerId !== peerId &&
                x.peerId !== peerId &&
                (!entPeerId || (x.remotePeerId !== entPeerId && x.drxEntId !== rp.client_num)))
          );
          return;
        }
        const hasCoords =
          rp.x != null &&
          rp.z != null &&
          Number.isFinite(Number(rp.x)) &&
          Number.isFinite(Number(rp.z));
        const hasType = Boolean(String(rp.typeName || '').trim());

        // When a player has no live server coordinates or no active unit type (e.g. spectator, in loadout via B, or despawned),
        // do NOT spawn a phantom warrior, and immediately clear ALL lingering units for this peer.
        if (!hasCoords || !hasType) {
          this.removeRemotePeer(peerId);
          if (entPeerId) this.removeRemotePeer(entPeerId);
          this.units = this.units.filter(
            (x) =>
              x === this.player ||
              (x.remotePeerId !== peerId &&
                x.peerId !== peerId &&
                (!entPeerId || (x.remotePeerId !== entPeerId && x.drxEntId !== rp.client_num)))
          );
          return;
        }

        seenPeerIds.add(peerId);
        const typeStr = String(rp.typeName || '').toLowerCase();
        const inferredFaction = typeStr.startsWith('beast_')
          ? 'beast'
          : typeStr.startsWith('human_')
            ? 'human'
            : rp.team === 2
              ? 'beast'
              : 'human';
        const assignedTeam =
          rp.team === 1
            ? this.allyFaction === 'human'
              ? 'ally'
              : 'enemy'
            : rp.team === 2
              ? this.allyFaction === 'beast'
                ? 'ally'
                : 'enemy'
              : inferredFaction === this.allyFaction
                ? 'ally'
                : 'enemy';
        let rawClass = typeStr.replace(/^(human_|beast_|npc_)/, '');
        const isGerkat = rawClass === 'gerkat';
        if (rawClass === 'medic') {
          rawClass = inferredFaction === 'beast' ? 'summoner' : 'chaplain';
        } else if (isGerkat) {
          rawClass = 'stalker';
        }
        const validUnit = FACTIONS[assignedTeam === 'ally' ? this.allyFaction : this.enemyFaction]?.units.find(
          (c) => c.id === rawClass
        );
        const templateClassId = validUnit ? validUnit.id : inferredFaction === 'beast' ? 'scavenger' : 'nomad';
        const classId = isGerkat ? 'gerkat' : templateClassId;
        const px = Number(rp.x);
        const pz = Number(rp.z);
        const groundYNew = this.heightAt(px, pz);
        const srvYNew = rp.y != null && Number.isFinite(Number(rp.y)) ? Number(rp.y) : NaN;
        const py =
          Number.isFinite(srvYNew) && (!this.mapDef?.isDrxDownloaded || srvYNew > groundYNew + 0.15)
            ? srvYNew
            : groundYNew;

        let u = this.units.find((x) => x.remotePeerId === peerId || x.peerId === peerId);
        if (u && (u.classId !== classId || u.team !== assignedTeam)) {
          this.removeRemotePeer(peerId);
          this.units = this.units.filter((x) => x !== u);
          u = null;
        }
        const isNewUnit = !u;
        if (isNewUnit) {
          u = this.spawnWarrior(assignedTeam, templateClassId, false);
          if (isGerkat) {
            // Official npc_gerkat.object / models/npc/gerkat/gerkat.model (quadruped Gerkat, bmin/bmax +-10x20 sb = 0.50m r x 1.0m h)
            u.classId = 'gerkat';
            u.meshKey = 'gerkat';
            u.rigKey = 'gerkat';
            u.drxScale = 1.0;
            u.scale = 1.0;
            u.radius = 0.5;
            u.height = 1.0;
          }
          u.isPlayer = false;
          u.x = px;
          u.z = pz;
          u.y = py;
          u.netTargetX = px;
          u.netTargetZ = pz;
          u.netTargetY = py;
          u.remotePeerId = peerId;
          u.peerId = peerId;
          u.isRemotePeer = true;
          if (rp.client_num != null) u.drxEntId = Number(rp.client_num);
          u.name = cleanName;
          if (rp.health !== undefined && Number(rp.health) > 0) {
            u.hp = Number(rp.health);
            u.maxHp = Math.max(u.hp, Number(rp.full_health || u.maxHp || 250));
          }
          const is2eEng = Boolean(this.drxDemoEngine && String(this.drxDemoEngine).includes('2e'));
          const noLvlArmor = is2eEng || Boolean(this.isNativeDemo && !this.showDemoLevelArmor);
          u.drxNoLevelArmor = noLvlArmor;
          if (rp.level != null && Number(rp.level) >= 1) {
            u.level = is2eEng ? 1 : Math.max(1, Math.floor(Number(rp.level)));
            this._syncUnitArmorColor(u);
          }
        }
        {
          this.remotePeers.set(peerId, u);
          const is2eEng = Boolean(this.drxDemoEngine && String(this.drxDemoEngine).includes('2e'));
          const noLvlArmor = is2eEng || Boolean(this.isNativeDemo && !this.showDemoLevelArmor);
          u.drxNoLevelArmor = noLvlArmor;
          const dist = Math.hypot(px - u.x, pz - u.z);
          const velMag = Math.hypot(Number(rp.vel_x || 0), Number(rp.vel_y || 0));
          const a1 = Number(rp.anim || 0);
          const a2 = Number(rp.anim2 || 0);
          const isDeathAnimPlayer = (a1 >= 71 && a1 <= 75) || a1 === 116 || a1 === 118;
          const wasDeadBefore = Boolean(u.dead);
          if (isDeathAnimPlayer) {
            u.hp = 0;
            u.dead = true;
            if (!wasDeadBefore) {
              u.deathAnimTimer = 1.45;
              if (typeof this.sfx?.playAt === 'function') {
                const dCue =
                  u.classId === 'behemoth'
                    ? 'death_behemoth'
                    : u.faction === 'beast'
                      ? 'death_beast'
                      : 'death_human';
                this.sfx.playAt(dCue, u.x, u.z, 0.28, 56);
              }
            }
          }
          if (Array.isArray(rp.states)) {
            u.drxStates = rp.states;
            const stSet = new Set(rp.states);
            // Official savage0.s2z script/standard/states/statelist.cfg (1-indexed)
            u.isOfficer = stSet.has(6) || stSet.has(53);
            u.camoTimer = stSet.has(10) ? Math.max(u.camoTimer || 0, 0.5) : 0;
            u.buffSwift = stSet.has(1) ? Math.max(u.buffSwift || 0, 0.5) : 0;
            u.buffFury = stSet.has(2) ? Math.max(u.buffFury || 0, 0.5) : 0;
            u.rabidTimer = stSet.has(18) ? Math.max(u.rabidTimer || 0, 0.5) : 0;
            u.buffElectrify = stSet.has(2) ? Math.max(u.buffElectrify || 0, 0.5) : 0;
            u.buffStaminaRegen = (stSet.has(15) || stSet.has(30) || stSet.has(31)) ? Math.max(u.buffStaminaRegen || 0, 0.5) : 0;
            u.buffHeal = (stSet.has(19) || stSet.has(21) || stSet.has(28) || stSet.has(29) || stSet.has(39) || stSet.has(40) || stSet.has(41)) ? Math.max(u.buffHeal || 0, 0.5) : 0;
            u.buffManaRegen = (stSet.has(32) || stSet.has(33) || stSet.has(55)) ? Math.max(u.buffManaRegen || 0, 0.5) : 0;
            u.halfArmorTimer = stSet.has(57) ? Math.max(u.halfArmorTimer || 0, 0.5) : 0;
            u.slowTimer = (stSet.has(3) || stSet.has(16)) ? Math.max(u.slowTimer || 0, 0.5) : 0;
            u.poisonTimer = stSet.has(12) ? Math.max(u.poisonTimer || 0, 0.5) : 0;
            u.shieldTimer = (stSet.has(4) || stSet.has(11) || stSet.has(14) || stSet.has(20)) ? Math.max(u.shieldTimer || 0, 0.5) : 0;
            u.magShieldTimer = stSet.has(4) ? Math.max(u.magShieldTimer || 0, 0.5) : 0;
            u.beastShieldTimer = stSet.has(20) ? Math.max(u.beastShieldTimer || 0, 0.5) : 0;
            u.protectTimer = stSet.has(14) ? Math.max(u.protectTimer || 0, 0.5) : 0;
            // Live Silverback64 proof: only state 23 (barbequed.state) deals self-burn DoT; states 17 (beast_immolate) & 22 (object_fire) have 0 self-damage
            u.burnTimer = stSet.has(23) ? Math.max(u.burnTimer || 0, 0.5) : 0;
          }
          if (rp.level != null && Number(rp.level) >= 1) {
            u.level = is2eEng ? 1 : Math.max(1, Math.floor(Number(rp.level)));
            this._syncUnitArmorColor(u);
          }
          const animMoving = !isDeathAnimPlayer && ((a1 >= 18 && a1 <= 29) || (a1 >= 59 && a1 <= 63));
          const nextDeadPlayer =
            isDeathAnimPlayer ||
            (rp.health !== undefined ? Number(rp.health) <= 0 : Boolean(u.dead));
          u.drxRawAnim = a1;
          u.drxServerAnim = mapDrxAnimToState(a1, a2, u.isWorker);
          u.sprinting = a1 >= 26 && a1 <= 29;
          u.onGround = !(a1 >= 30 && a1 <= 44);
          const rawTerY = typeof this.mapDef?.rawTerrainHeightFn === 'function' ? this.mapDef.rawTerrainHeightFn(px, pz) : py;
          let targetY = py;
          if (rp.y != null && Number.isFinite(Number(rp.y))) {
            const srvY = Number(rp.y);
            const isZeroPlaceholder = Math.abs(srvY) < 0.02 && Math.abs(rawTerY) > 1.2;
            const onElevated = srvY > rawTerY + 0.85;
            const underWalkSurface = py > rawTerY + 1.0 && srvY >= rawTerY - 0.6 && srvY < py - 0.8;
            if (!isZeroPlaceholder && (this._drxSnapImmediate || u.onGround || u._drxGroundY === undefined)) {
              u._drxGroundY = srvY;
              if (underWalkSurface || onElevated || !this.mapDef?.isDrxDownloaded || Math.abs(srvY - rawTerY) <= 2.4) {
                targetY = srvY;
              }
            } else if (!isZeroPlaceholder) {
              const groundBase = underWalkSurface ? rawTerY : (u._drxGroundY > rawTerY + 0.85 ? u._drxGroundY : py);
              const jumpLift = Math.max(0, Math.min(8.0, srvY - u._drxGroundY));
              targetY = underWalkSurface ? srvY : (groundBase + jumpLift);
            }
          }
          u.netTargetX = px;
          u.netTargetZ = pz;
          u.netTargetY = targetY;
          if (rp.yaw !== undefined && Number.isFinite(Number(rp.yaw))) {
            u.netTargetYaw = Number(rp.yaw);
          }
          if (isNewUnit || this._drxSnapImmediate || dist > 6.0) {
            u.x = px;
            u.z = pz;
            u.y = targetY;
            if (u.netTargetYaw !== undefined) u.yaw = u.netTargetYaw;
            u.renderPrevX = px;
            u.renderPrevY = targetY;
            u.renderPrevZ = pz;
            u.renderPrevYaw = u.yaw;
            if (nextDeadPlayer) {
              u.animState = 'death';
              u.animClip = 'death';
              u.prevAnimClip = 'death';
              u.animBlend = 1.0;
              u.deathAnimTimer = Math.max(u.deathAnimTimer || 0, this.isNativeDemo ? 20.0 : 1.45);
              u.animTime = typeof rp.animAge === 'number' ? rp.animAge : (this._drxSnapImmediate ? 5.0 : 0.0);
            } else if (u.drxServerAnim && u.drxServerAnim.clip) {
              u.animState = u.drxServerAnim.state;
              u.animClip = u.drxServerAnim.clip;
              u.animBlend = 1.0;
              if (a2 === 0) u.actionAnimTimer = 0;
              if (typeof rp.animAge === 'number') {
                u.animTime = rp.animAge;
              } else if (u.drxServerAnim.state === 'melee_combo' || u.drxServerAnim.state === 'ranged_fire') {
                u.animTime = 0.24;
              }
            } else {
              u.animState = 'idle';
              u.animClip = 'idle';
              u.animBlend = 1.0;
              u.actionAnimTimer = 0;
            }
          } else if (nextDeadPlayer) {
            if (u.animClip !== 'death') {
              u.animState = 'death';
              u.animClip = 'death';
              u.animBlend = 1.0;
              u.animTime = typeof rp.animAge === 'number' ? rp.animAge : 0.0;
            }
          } else if (a2 > 0 && u._drxLastAnim2 !== a2 && u.drxServerAnim?.clip) {
            u.prevAnimClip = u.animClip || 'idle';
            u.prevAnimTime = u.animTime || 0;
            u.animState = u.drxServerAnim.state;
            u.animClip = u.drxServerAnim.clip;
            u.animTime = 0;
            u.animBlend = 0.0;
          } else if (u.drxServerAnim && u.drxServerAnim.clip && (u.animClip === 'death' || (this.isNativeDemo && u.animClip !== u.drxServerAnim.clip))) {
            u.animState = u.drxServerAnim.state;
            u.animClip = u.drxServerAnim.clip;
            u.animBlend = 1.0;
            if (a2 === 0) u.actionAnimTimer = 0;
            if (typeof rp.animAge === 'number') u.animTime = rp.animAge;
          } else if (!u.drxServerAnim && (u.animClip === 'death' || (this.isNativeDemo && u.animClip !== 'idle'))) {
            u.animState = 'idle';
            u.animClip = 'idle';
            u.animBlend = 1.0;
            u.actionAnimTimer = 0;
          }
          u._drxLastAnim2 = a2;
          if (dist > 0.08 || velMag > 4.0 || animMoving) {
            u.isMoving = true;
            u.moveDirX = rp.vel_x !== undefined ? Number(rp.vel_x) : px - u.x;
            u.moveDirZ = rp.vel_y !== undefined ? -Number(rp.vel_y) : pz - u.z;
          } else {
            u.isMoving = false;
          }
          if (rp.full_health != null && Number(rp.full_health) > 0) {
            u.maxHp = Number(rp.full_health);
          }
          if (rp.stamina != null && Number.isFinite(Number(rp.stamina))) {
            const msPerPt = PHYSICS_PARAMS.staminaMsPerPoint || 50.0;
            const baseMaxSt = u.def?.maxStamina || 100;
            const maxSt = Math.max(baseMaxSt, Math.round(Number(rp.stamina) / msPerPt));
            u.maxStamina = maxSt;
            u.stamina = Math.max(0, Math.min(maxSt, Number(rp.stamina) / msPerPt));
          }
          if (rp.health !== undefined) {
            const newHp = Number(rp.health);
            if (newHp < u.hp && u.hp > 0) {
              u.hitFlash = 0.22;
              if (
                this.drxRemoteActive &&
                !this.isNativeDemo &&
                this.player &&
                !this.player.dead &&
                u.team !== this.player.team &&
                (Math.hypot(u.x - this.player.x, u.z - this.player.z) <= 12.0 || this.player.activeSlot === 2)
              ) {
                this.hitmarkerTimer = 0.14;
              }
              if (typeof this._spawnBloodSplatter === 'function') {
                this._spawnBloodSplatter(u.x, u.y + 1.0, u.z, 4);
              }
              if (typeof this.sfx?.playAt === 'function') {
                this.sfx.playAt('hitmarker', u.x, u.z, 0.28, 48);
                if (u.faction === 'human') {
                  this.sfx.playAt('grunt_human', u.x, u.z, 0.20, 42);
                }
              }
            }
            const wasDead = u.dead;
            u.dead = newHp <= 0 || (a1 >= 71 && a1 <= 75) || a1 === 116 || a1 === 118;
            if (!u.dead && rp.full_health == null && newHp > (u.maxHp || 0)) {
              u.maxHp = newHp;
            }
            u.hp = u.dead ? 0 : Math.min(u.maxHp || newHp, Math.max(0, newHp));
            if (u.dead && !wasDead) {
              u.deathAnimTimer = 1.45;
              if (typeof this.sfx?.playAt === 'function') {
                const dCue =
                  u.classId === 'behemoth'
                    ? 'death_behemoth'
                    : u.faction === 'beast'
                      ? 'death_beast'
                      : 'death_human';
                this.sfx.playAt(dCue, u.x, u.z, 0.28, 56);
              }
            } else if (!u.dead && wasDead) {
              u.deathAnimTimer = 0;
              u.hitFlash = 0;
            }
          }
          const prevBlocking = Boolean(u.blocking);
          u.blocking = a2 === 17 || a1 === 17;
          if (u.blocking && !prevBlocking && typeof this.sfx?.playAt === 'function') {
            this.sfx.playAt('block', u.x, u.z, 0.22, 40);
          }
          const curMelee = a2 >= 1 && a2 <= 16 ? a2 : a1 >= 1 && a1 <= 16 ? a1 : 0;
          if (curMelee > 0 && curMelee !== u._prevDrxMelee && typeof this.sfx?.playAt === 'function') {
            const cId = String(u.classId || '');
            const swingCue =
              cId === 'nomad' ||
              cId === 'savage' ||
              cId === 'chaplain' ||
              cId === 'legionnaire' ||
              cId === 'scavenger' ||
              cId === 'stalker' ||
              cId === 'summoner' ||
              cId === 'predator' ||
              cId === 'behemoth'
                ? `slash_${cId}`
                : 'slash';
            this.sfx.playAt(swingCue, u.x, u.z, 0.20, 42);
          }
          u._prevDrxMelee = curMelee;
          if (rp.weaponName) {
            const wName = String(rp.weaponName).toLowerCase();
            if (
              wName.endsWith('_melee') ||
              wName === 'beast_rabid' ||
              wName === 'beast_poison' ||
              wName === 'beast_revive' ||
              wName === 'human_revive'
            ) {
              u.activeSlot = 1;
              u.drxActiveItemName = '';
            } else {
              const wDef = this._resolveDrxWeaponDef(wName);
              if (wDef) {
                u.equippedWeapon = wDef;
                u.maxAmmo = wDef.maxAmmo || wDef.ammoMax || 100;
                u.activeSlot = 2;
                u.drxActiveItemName = '';
              } else {
                // Tactical / utility item held in slots 3..5 (e.g. human_imobilizer, human_landmine, human_motion_sensor, beast_fire_trap, beast_stamina_boost)
                const povSlot =
                  this.drxPov &&
                  String(this.drxPov.weaponName || '').toLowerCase() === wName &&
                  Number(this.drxPov.slot) >= 3
                    ? clamp(Number(this.drxPov.slot), 3, 5)
                    : 4;
                u.activeSlot = povSlot;
                u.drxActiveItemName = wName;
              }
            }
          }
          const curJumpAnim = a1 === 48 || a1 === 49 || a1 === 50 ? a1 : 0;
          if (curJumpAnim > 0 && curJumpAnim !== u._prevDrxJump) {
            if (typeof this.sfx?.playUnitJumpAt === 'function') {
              this.sfx.playUnitJumpAt(u.classId, u.faction, u.x, u.z, 0.18, 46);
            } else if (typeof this.sfx?.playAt === 'function') {
              this.sfx.playAt(u.faction === 'beast' ? 'jump_beast' : 'jump_human', u.x, u.z, 0.18, 46);
            }
          }
          u._prevDrxJump = curJumpAnim;
          const curRangedFire = (a2 >= 89 && a2 <= 94) || a2 === 108 ? a2 : 0;
          if (curRangedFire > 0 && curRangedFire !== u._prevDrxRanged && typeof this.sfx?.playAt === 'function') {
            const wId = String(u.equippedWeapon?.id || '').toLowerCase();
            const fCue =
              u.equippedWeapon?.sfx ||
              (wId.includes('coil')
                ? 'coil'
                : wId.includes('flux')
                  ? 'flux'
                  : wId.includes('discharger')
                    ? 'discharger'
                    : wId.includes('blaze') || wId.includes('ember') || wId === 'fire'
                      ? 'fire'
                      : wId.includes('fire') || wId.includes('incinerator')
                        ? 'fireball'
                        : 'crossbow');
            this.sfx.playAt(fCue, u.x, u.z, 0.24, 52);
          }
          u._prevDrxRanged = curRangedFire;
        }
        u.kills = Number(rp.score || 0);
      });

      // Prune remote player units whose players disconnected, entered loadout, or are no longer active
      for (const [pId, pUnit] of Array.from(this.remotePeers.entries())) {
        if (pId.startsWith('drx_') && !pId.startsWith('drx_ent_') && !seenPeerIds.has(pId)) {
          this.removeRemotePeer(pId);
          this.units = this.units.filter((x) => x !== pUnit);
        }
      }
      // Also sweep this.units directly in case a remote player unit was orphaned outside this.remotePeers
      this.units = this.units.filter((u) => {
        if (u === this.player) return true;
        const rid = String(u.remotePeerId || u.peerId || '');
        if (rid.startsWith('drx_') && !rid.startsWith('drx_ent_') && !seenPeerIds.has(rid)) {
          return false;
        }
        return true;
      });
    }
    return this.drxLivePlayers.length;
  }

  recordDrxInput(entry) {
    if (!entry || !Number.isFinite(Number(entry.seq))) return;
    if (!Array.isArray(this._drxInputHistory)) this._drxInputHistory = [];
    this._drxInputHistory.push({
      seq: Number(entry.seq),
      dtSec: Math.max(0.001, Math.min(0.255, Number(entry.dtSec) || 0.016)),
      dx: Number(entry.dx) || 0,
      dz: Number(entry.dz) || 0,
      x: Number(entry.x) || 0,
      y: Number(entry.y) || 0,
      z: Number(entry.z) || 0,
      vyImpulse: Number(entry.vyImpulse) > 0.1 ? Number(entry.vyImpulse) : 0,
      onGround: entry.onGround === undefined ? null : Boolean(entry.onGround),
      sprinting: Boolean(entry.sprinting),
    });
    if (this._drxInputHistory.length > 128) {
      this._drxInputHistory.splice(0, this._drxInputHistory.length - 128);
    }
  }

  isDrxLoadoutObjectUnlocked(objectKey, kind = 'item', def = null) {
    if (!this.drxRemoteActive || this.isNativeDemo) return true;
    const key = String(objectKey || def?.objectKey || '').trim().toLowerCase();
    if (!key) return false;
    if (kind === 'unit' && this.drxAllUnitsAvailable) return true;
    if (kind === 'weapon' && this.drxAllWeaponsAvailable) return true;
    // Official Silverback64 alwaysAvailable early-game starters (verified via params.json + Cloudtop early-game demos):
    // Human: Nomad + Hunting Bow + Hatchet; Beast: Scavenger + Claws (Beast ranged weapons require Nexus/Shrine research!).
    if (
      key === 'human_nomad' ||
      key === 'human_bow' ||
      key === 'human_nomad_melee' ||
      key === 'beast_scavenger' ||
      key === 'beast_scavenger_melee'
    ) {
      return true;
    }
    // Any other object the official params.json flags `alwaysAvailable` (e.g. healer weapons human_heal / beast_heal).
    if (OFFICIAL_ALWAYS_AVAILABLE.has(key)) return true;
    const counts = this.drxResearchCounts;
    if (counts && Number(counts[key] || 0) > 0) {
      return true;
    }
    return false;
  }

  recordDrxReconciliationDrift(sample) {
    if (!this.drxDriftLogEnabled || !sample) return;
    if (!Array.isArray(this.drxDriftSamples)) this.drxDriftSamples = [];
    this.drxDriftSamples.push(sample);
    if (this.drxDriftSamples.length > 240) this.drxDriftSamples.shift();
  }

  getDrxDriftSummary() {
    const arr = Array.isArray(this.drxDriftSamples) ? this.drxDriftSamples : [];
    const n = arr.length;
    if (n === 0) {
      return {
        count: 0,
        meanXzErr: 0,
        maxXzErr: 0,
        meanYErr: 0,
        maxYErr: 0,
        meanReconcileXzErr: 0,
        maxReconcileXzErr: 0,
        meanReconcileYErr: 0,
        maxReconcileYErr: 0,
        meanStamErr: 0,
        maxStamErr: 0,
        stateMismatches: 0,
      };
    }
    let sxz = 0, mxz = 0, sy = 0, my = 0, srxz = 0, mrxz = 0, sry = 0, mry = 0, sst = 0, mst = 0, sm = 0;
    for (const s of arr) {
      const xz = Number(s.xzErr) || 0;
      const ye = Number(s.yErr) || 0;
      const rxz = s.reconcileXzErr != null ? Number(s.reconcileXzErr) : xz;
      const rye = s.reconcileYErr != null ? Number(s.reconcileYErr) : ye;
      const se = Number(s.stamErr) || 0;
      sxz += xz; if (xz > mxz) mxz = xz;
      sy += ye; if (ye > my) my = ye;
      srxz += rxz; if (rxz > mrxz) mrxz = rxz;
      sry += rye; if (rye > mry) mry = rye;
      sst += se; if (se > mst) mst = se;
      if (s.stateMismatch) sm++;
    }
    return {
      count: n,
      meanXzErr: Number((sxz / n).toFixed(4)),
      maxXzErr: Number(mxz.toFixed(4)),
      meanYErr: Number((sy / n).toFixed(4)),
      maxYErr: Number(my.toFixed(4)),
      meanReconcileXzErr: Number((srxz / n).toFixed(4)),
      maxReconcileXzErr: Number(mrxz.toFixed(4)),
      meanReconcileYErr: Number((sry / n).toFixed(4)),
      maxReconcileYErr: Number(mry.toFixed(4)),
      meanStamErr: Number((sst / n).toFixed(4)),
      maxStamErr: Number(mst.toFixed(4)),
      stateMismatches: sm,
    };
  }

  _reconcileLocalDrxPlayer(snapshot) {
    if (!this.drxRemoteActive || this.isNativeDemo || !this.player || !snapshot) return;
    const p = this.player;
    const localCid = snapshot.localClientNum != null ? Number(snapshot.localClientNum) : this.drxLocalClientNum;
    if (localCid != null && Number.isFinite(localCid)) {
      this.drxLocalClientNum = localCid;
      p.drxEntId = localCid;
    }
    const pov = snapshot.pov && typeof snapshot.pov === 'object' ? snapshot.pov : null;
    const preReconcileStamPts = p.stamina || 0;
    const preReconcileHp = p.hp || 0;
    const localRec =
      Array.isArray(snapshot.players) && localCid != null
        ? snapshot.players.find((rp) => Number(rp?.client_num) === localCid)
        : null;
    const srvTeamRaw =
      snapshot.localTeam !== undefined && snapshot.localTeam !== null
        ? Number(snapshot.localTeam)
        : localRec && localRec.team !== undefined && localRec.team !== null
          ? Number(localRec.team)
          : NaN;
    if (Number.isFinite(srvTeamRaw)) {
      this.drxServerTeam = srvTeamRaw;
      p.drxServerTeam = srvTeamRaw;
    }
    const authX = pov && Number.isFinite(Number(pov.x)) ? Number(pov.x) : localRec && Number.isFinite(Number(localRec.x)) ? Number(localRec.x) : NaN;
    const authZ = pov && Number.isFinite(Number(pov.z)) ? Number(pov.z) : localRec && Number.isFinite(Number(localRec.z)) ? Number(localRec.z) : NaN;
    const authY = pov && Number.isFinite(Number(pov.y)) ? Number(pov.y) : localRec && Number.isFinite(Number(localRec.y)) ? Number(localRec.y) : NaN;
    const authHp = pov && pov.hp !== undefined ? Number(pov.hp) : localRec && localRec.health !== undefined ? Number(localRec.health) : NaN;
    const authMaxHp = pov && Number(pov.maxHp) > 0 ? Number(pov.maxHp) : localRec && Number(localRec.full_health) > 0 ? Number(localRec.full_health) : NaN;
    const authType = String(pov?.typeName || localRec?.typeName || '').trim();
    const authStatus = pov && pov.status !== undefined ? Number(pov.status) : NaN;
    const deployGraceActive =
      (this._drxLastDeployAt != null && this.time - this._drxLastDeployAt < 3.5) ||
      (this._drxConnectGraceUntil != null && this.time < this._drxConnectGraceUntil);

    if (!pov && !localRec && !Number.isFinite(srvTeamRaw)) return;

    const prevSpawned = Boolean(p.drxServerSpawned);
    p.drxServerStatus = Number.isFinite(authStatus) ? authStatus : null;
    const isAliveOnServer = Boolean(authStatus === 4 && Number.isFinite(authHp) && authHp > 0);
    p.drxServerSpawned = Boolean(authType && isAliveOnServer);
    const hasTeamCooldown = Number(snapshot.teamCooldownSec || 0) > 0;
    if (Number.isFinite(srvTeamRaw)) {
      const blockedReason = String(snapshot.teamBlockedReason || '').trim();
      if (blockedReason && blockedReason !== this._drxLastTeamBlockedMsg) {
        this._drxLastTeamBlockedMsg = blockedReason;
        this.pushEvent(`[DRX] ${blockedReason}`, 'warn');
      } else if (!blockedReason) {
        this._drxLastTeamBlockedMsg = '';
      }
      if (
        srvTeamRaw === 0 &&
        !hasTeamCooldown &&
        (blockedReason || !deployGraceActive || Number(snapshot.requestedTeam ?? 0) === 0)
      ) {
        p.isSpectator = true;
        p.drxServerSpawned = false;
        if (blockedReason && !this._drxWarnedTeamBlocked) {
          this._drxWarnedTeamBlocked = true;
          this.pushEvent(`[DRX] Server kept you in Spectators: ${blockedReason}`, 'warn');
        }
      } else if (srvTeamRaw === 1 || srvTeamRaw === 2) {
        this._drxWarnedTeamBlocked = false;
        const teamSwitchRefused = Boolean(blockedReason);
        if (teamSwitchRefused || !deployGraceActive || Number(snapshot.requestedTeam ?? srvTeamRaw) === srvTeamRaw) {
          p.isSpectator = false;
          if (!snapshot.isCommander && !this.drxIsCommander && p.inCommanderSeat) {
            p.inCommanderSeat = false;
          }
          const wantedFaction = srvTeamRaw === 2 ? 'beast' : 'human';
          if (this.allyFaction !== wantedFaction && typeof this.setDrxDemoAllyTeam === 'function') {
            this.setDrxDemoAllyTeam(srvTeamRaw);
          }
          p.team = 'ally';
          p.faction = wantedFaction;
        }
      }
    }
    // Allow live-server in-place healer resurrection (status=4, hp>0) to pull a dead player out of the loadout modal!
    if (p.isSpectator || p.inCommanderSeat || (p._inLoadoutScreen && !(p.dead && isAliveOnServer))) return;

    // Sync local player unit class/stats/mesh/speed from authoritative server pov.typeName
    if (authType) {
      const tLow = authType.toLowerCase();
      const authFac = tLow.startsWith('beast_') ? 'beast' : tLow.startsWith('human_') ? 'human' : (p.faction || this.allyFaction || 'human');
      let authCls = tLow.replace(/^(human_|beast_|npc_)/, '');
      if (authCls === 'medic') authCls = authFac === 'beast' ? 'summoner' : 'chaplain';
      const facObj = FACTIONS[authFac] || FACTIONS.human;
      const uDef = facObj?.units?.find((u) => u.id === authCls) || null;
      if (uDef && (p.classId !== uDef.id || p.faction !== authFac || p.def !== uDef)) {
        p.faction = authFac;
        p.classId = uDef.id;
        p.def = uDef;
        p.meshKey = uDef.meshKey || uDef.id;
        p.rigKey = uDef.rigKey || uDef.meshKey || uDef.id;
        p.speed = uDef.speed || p.speed;
        p.scale = uDef.scale || 1.0;
        p.radius = uDef.radius || p.radius;
        if (!uDef.isSiege && uDef.maxStamina) {
          p.maxStamina = uDef.maxStamina;
        }
      }
    }

    if (Number.isFinite(authMaxHp) && authMaxHp > 0) {
      p.maxHp = authMaxHp;
    }
    const authRespawnFlag = pov && pov.respawnFlag !== undefined ? Number(pov.respawnFlag) : 0;
    const authRespawnRem = pov && pov.respawnRemainingSec !== undefined ? Math.max(0, Number(pov.respawnRemainingSec) || 0) : 0;
    p.drxRespawnFlag = Number.isFinite(authRespawnFlag) ? authRespawnFlag : 0;
    if (authStatus === 4 && Number.isFinite(authHp) && authHp <= 0) {
      // Authoritative dead corpse on battlefield (STATUS_PLAYER with hp=0, ps1_30=respawnTime, ps1_97=respawnFlag)
      p.hp = 0;
      p.dead = true;
      p.activeSwing = null;
      if (authRespawnRem > 0) {
        p.respawnTimer = authRespawnRem;
      } else if (p.drxRespawnFlag === 1) {
        p.respawnTimer = Math.max(0.25, Number(p.respawnTimer || 0));
      } else {
        p.respawnTimer = 0;
      }
    } else if (authStatus === 1 || authStatus === 2 || authStatus === 5) {
      // Official Silverback64 STATUS_UNITSELECT (1) / STATUS_SPAWNPOINTSELECT (2) / STATUS_DEAD (5):
      // Server sends preview unit maxHp (e.g. 250) and the previous death location until `spawnfrom <stronghold>`
      // transitions the player to status=4. Never treat status 1/2/5 as alive in the 3D world!
      if (!deployGraceActive || authStatus === 5) {
        p.dead = true;
        p.activeSwing = null;
      }
      if (authRespawnRem > 0) {
        p.respawnTimer = authRespawnRem;
      } else if (p.drxRespawnFlag === 1) {
        p.respawnTimer = Math.max(0.25, Number(p.respawnTimer || 0));
      } else {
        p.respawnTimer = 0;
      }
    } else if (isAliveOnServer) {
      const wasDead = Boolean(p.dead);
      p.hp = Math.min(p.maxHp || authHp, authHp);
      p.dead = false;
      p.respawnTimer = 0;
      p.drxRespawnFlag = 0;
      if (wasDead) {
        p._inLoadoutScreen = false;
        p.activeSwing = null;
        p.stunTimer = 0;
        p.blockStunTimer = 0;
        p.meleeCooldown = 0;
        p.rangedCooldown = 0;
        if (prevSpawned || p.drxServerStatus === 4) {
          this.pushEvent('[DRX] Back in combat!', 'ally');
          this.sfx?.play?.('heal', 0.2);
        }
      }
    } else if (Number.isFinite(authHp) && !Number.isFinite(authStatus)) {
      if (authHp <= 0 && !deployGraceActive) {
        p.hp = 0;
        p.dead = true;
      } else if (authHp > 0) {
        p.hp = Math.min(p.maxHp || authHp, authHp);
        p.dead = false;
      }
    }
    if (pov) {
      const prevWp = p.drxServerWpState ?? 0;
      const prevWpTime = p.drxServerWpStateTime ?? 0;
      if (pov.wpState !== undefined) p.drxServerWpState = Number(pov.wpState);
      if (pov.wpStateTime !== undefined) p.drxServerWpStateTime = Number(pov.wpStateTime);
      if (pov.flags !== undefined) p.drxServerFlags = Number(pov.flags);
      if (pov.inputSequence !== undefined) p.drxServerInputSeq = Number(pov.inputSequence);
      const curWp = p.drxServerWpState ?? 0;
      const curWpTime = p.drxServerWpStateTime ?? 0;
      // Sync local melee visual swing directly to authoritative server wpState/wpStateTime
      // transitions (AS_MELEE_1..4 = 1..4) so hold-LMB swings match server swings 1:1.
      if (
        !p.dead &&
        p.activeSlot === 1 &&
        curWp >= 1 &&
        curWp <= 4 &&
        (curWp !== prevWp || (curWpTime > 0 && curWpTime !== prevWpTime))
      ) {
        const mDef = p.def?.melee || {};
        const stepIdx = Math.max(0, Math.min(3, curWp - 1));
        const clip = stepIdx === 0 ? 'melee_1' : stepIdx === 1 ? 'melee_2' : 'melee_3';
        const timeMs = (mDef.atkSet?.[stepIdx]?.timeMs || mDef.timeMs || 520);
        const impactStartMs = (mDef.atkSet?.[stepIdx]?.impactStartMs || mDef.impactStartMs || 140);
        const impactEndMs = (mDef.atkSet?.[stepIdx]?.impactEndMs || mDef.impactEndMs || 300);
        const flurryMs = (mDef.atkSet?.[stepIdx]?.flurryMs || mDef.flurryMs || 260);
        const flurryWindowMs = (mDef.atkSet?.[stepIdx]?.flurryWindowMs || mDef.flurryWindowMs || 260);
        const alreadyPlayedLocalSwing = Boolean(
          (p.activeSwing && !p.activeSwing.fromDrxServer && (p.activeSwing.elapsedMs || 0) < 550) ||
          (!p._lastLocalSwingConsumed && (this.time - (p._lastLocalSwingAt ?? -999)) < 0.65)
        );
        if (alreadyPlayedLocalSwing) {
          p._lastLocalSwingConsumed = true;
        }
        p.activeSwing = {
          step: curWp,
          elapsedMs: alreadyPlayedLocalSwing ? (p.activeSwing.elapsedMs || 0) : 0,
          timeMs,
          impactStartMs,
          impactEndMs,
          flurryMs,
          flurryWindowMs,
          phase: 'windup',
          hitTargets: new Set(),
          hitUnitIds: new Set(),
          hitNpcIds: new Set(),
          hitBldgIds: new Set(),
          hitIds: new Set(),
          fromDrxServer: true,
        };
        p.comboStep = curWp;
        p.attackAnim = 1.0;
        if (!alreadyPlayedLocalSwing) {
          if (typeof this._triggerActionAnim === 'function') {
            this._triggerActionAnim(p, clip, Math.max(0.28, timeMs / 1000), 0.05);
          }
          if (typeof this.sfx?.play === 'function') {
            const cId = String(p.classId || '');
            const sCue =
              cId === 'nomad' || cId === 'savage' || cId === 'chaplain' || cId === 'legionnaire' ||
              cId === 'scavenger' || cId === 'stalker' || cId === 'summoner' || cId === 'predator' || cId === 'behemoth'
                ? `slash_${cId}`
                : 'slash';
            this.sfx.play(sCue, 0.2);
          }
        }
      }
    }
    if (pov && typeof pov.gold === 'number' && Number.isFinite(pov.gold)) {
      p.personalGold = Math.max(0, Math.floor(pov.gold));
    }
    if (pov && typeof pov.mana === 'number' && Number.isFinite(pov.mana) && (p.maxMana || 0) > 0) {
      p.mana = clamp(pov.mana, 0, p.maxMana);
    }
    if (pov && typeof pov.xp === 'number' && Number.isFinite(pov.xp)) {
      p.xp = Math.max(0, Math.floor(pov.xp));
    }
    if (pov && Array.isArray(pov.inventory)) {
      // Reconcile active inventory slot (0-based ps1_28 -> 1-based p.activeSlot 1..5)
      if (typeof pov.slot === 'number' && pov.slot >= 0 && pov.slot < 5) {
        const srvActiveSlot = pov.slot + 1;
        if (!(p._localSlotSelectUntil > this.time)) {
          p.activeSlot = srvActiveSlot;
        }
      }
      // Slot 1 (0-based) = Ranged weapon + ammo (clear optimistic ghost weapon if absent on live spawned player)
      const wepEntry = pov.inventory.find((x) => Number(x.slot) === 1);
      if (wepEntry && wepEntry.name) {
        const lowName = String(wepEntry.name).toLowerCase();
        const matchWep = Object.values(WEAPON_DEFS).find(
          (w) => w && w.objectKey && String(w.objectKey).toLowerCase() === lowName
        );
        if (matchWep) {
          p.equippedWeapon = matchWep;
          p.weaponId = matchWep.id;
        }
        if (typeof wepEntry.ammo === 'number' && wepEntry.ammo >= 0) {
          p.ammo = wepEntry.ammo;
        }
      } else if (pov.inventory.length > 0 && authStatus === 4) {
        p.equippedWeapon = null;
        p.weaponId = null;
        p.ammo = 0;
      } else if (typeof pov.ammo === 'number' && pov.ammo >= 0 && p.activeSlot === 2) {
        p.ammo = pov.ammo;
      }
      // Slots 2..4 (0-based) = Inventory items in slots 3..5
      const nextSlots = [null, null, null];
      const slotProps = [
        ['utilityItemId', 'utilityItem', 'utilityCharges'],
        ['tacticalItemId', 'tacticalItem', 'tacticalCharges'],
        ['packItemId', 'packItem', 'packCharges'],
      ];
      const itemObjAliases = {
        human_ammo_box: 'ammo_pack',
        human_ammopack: 'ammo_pack',
        human_medpack: 'medkit',
        human_medkit: 'medkit',
        human_mine: 'landmine',
        human_landmine: 'landmine',
        human_relocator: 'relocater',
        human_relocater: 'relocater',
        human_demopack: 'demo_pack',
        human_demo_pack: 'demo_pack',
        human_imobilizer: 'imobilizer',
        human_immobilizer: 'imobilizer',
        human_disruptor: 'disruptor',
        human_disrupter: 'disruptor',
        human_sensor: 'motion_sensor',
        human_motion_sensor: 'motion_sensor',
        beast_manastone: 'mana_stone',
        beast_mana_stone: 'mana_stone',
        beast_stamina_crystal: 'stamina_crystal',
        beast_fireward: 'fire_trap',
        beast_fire_trap: 'fire_trap',
        beast_snare: 'snare',
        beast_6thsense: 'beast_6thsense',
      };
      for (let si = 0; si < 3; si++) {
        const invE = pov.inventory.find((x) => Number(x.slot) === si + 2);
        const [idKey, objKey, chgKey] = slotProps[si];
        if (invE && invE.name) {
          const lowIt = String(invE.name).toLowerCase();
          const aliasId = itemObjAliases[lowIt];
          const matchIt =
            Object.values(TACTICAL_ITEMS).find(
              (it) => it && it.objectKey && String(it.objectKey).toLowerCase() === lowIt
            ) ||
            (aliasId ? TACTICAL_ITEMS[aliasId] : null) ||
            TACTICAL_ITEMS[lowIt.replace(/^(human_|beast_)/, '')] ||
            null;
          if (matchIt) {
            nextSlots[si] = matchIt.id;
            p[idKey] = matchIt.id;
            p[objKey] = matchIt;
          } else {
            p[idKey] = null;
            p[objKey] = null;
          }
          if (typeof invE.ammo === 'number' && invE.ammo >= 0) {
            p[chgKey] = invE.ammo;
          }
        } else {
          p[idKey] = null;
          p[objKey] = null;
          p[chgKey] = 0;
        }
      }
      p.itemSlots = nextSlots;
    }
    const msPerPt = PHYSICS_PARAMS.staminaMsPerPoint || 50;
    if (pov && Number(pov.maxStamina) > 0) {
      const srvMaxStamPts = Math.round(Number(pov.maxStamina) / msPerPt);
      if (srvMaxStamPts > 0) {
        p.maxStaminaMs = Number(pov.maxStamina);
        p.maxStamina = srvMaxStamPts;
      }
    }
    if (pov && Number.isFinite(Number(pov.stamina)) && p.maxStamina > 0) {
      let predStam = clamp(Number(pov.stamina) / msPerPt, 0, p.maxStamina);
      // Replay unacknowledged sprint drain & jump costs on top of authoritative pov.stamina
      const ackSeqS = pov && Number.isFinite(Number(pov.ackedClientSeq)) ? Number(pov.ackedClientSeq) : 0;
      if (Array.isArray(this._drxInputHistory) && this._drxInputHistory.length > 0 && ackSeqS > 0) {
        const sPhys = this.getDrxPhysicsParams();
        const drainRate = ((sPhys.p_staminaDepleteSpeed ?? PHYSICS_PARAMS.p_staminaDepleteSpeed ?? 1.2) * 1000) / msPerPt;
        const jCost = Math.round((sPhys.p_jumpStaminaCost ?? PHYSICS_PARAMS.p_jumpStaminaCost ?? 0) / msPerPt);
        for (let hi = 0; hi < this._drxInputHistory.length; hi++) {
          const h = this._drxInputHistory[hi];
          if (h.seq <= ackSeqS) continue;
          const hDt = Number(h.dtSec || 0.05);
          if (h.vyImpulse > 0 && jCost > 0) predStam = Math.max(0, predStam - jCost);
          if (h.sprinting) predStam = Math.max(0, predStam - drainRate * hDt);
        }
      }
      p.stamina = clamp(predStam, 0, p.maxStamina);
    }
    if (!p.dead && (!Number.isFinite(authStatus) || authStatus === 4) && Number.isFinite(authX) && Number.isFinite(authZ)) {
      const worldHalf = this.mapDef?.worldHalf || 160;
      if (Math.abs(authX) <= worldHalf && Math.abs(authZ) <= worldHalf) {
        const drxPhys = this.getDrxPhysicsParams();
        const wScale = drxPhys.worldScale || PHYSICS_PARAMS.sbToMeters || 0.05;
        const srvVxM = pov && Number.isFinite(Number(pov.vel_x)) ? Number(pov.vel_x) * wScale : 0;
        const srvVzM = pov && Number.isFinite(Number(pov.vel_y)) ? -Number(pov.vel_y) * wScale : 0;
        const srvVyM = pov && Number.isFinite(Number(pov.vel_z)) ? Number(pov.vel_z) * wScale : 0;
        // Official game64.so Phys_GetSurfaceInfo (0x174920): PS_ON_GROUND is bit 0x10 of ps->flags (+0x02)
        const srvOnGround = pov && pov.flags !== undefined ? Boolean(Number(pov.flags) & 0x10) : null;
        p._drxServerVelX = srvVxM;
        p._drxServerVelZ = srvVzM;
        p._drxServerVelY = srvVyM;
        const groundY = this.heightAt(authX, authZ, Number.isFinite(authY) ? authY : null);
        const rawTerrainY = typeof this.mapDef?.rawTerrainHeightFn === 'function' ? this.mapDef.rawTerrainHeightFn(authX, authZ) : groundY;
        const authIsZeroPlaceholder = Number.isFinite(authY) && Math.abs(authY) < 0.02 && Math.abs(rawTerrainY) > 1.2;
        const authUnderWalkSurface = Number.isFinite(authY) && groundY > rawTerrainY + 1.0 && authY >= rawTerrainY - 0.6 && authY < groundY - 0.8;
        const targetY =
          Number.isFinite(authY) && !authIsZeroPlaceholder && (authUnderWalkSurface || !this.mapDef?.isDrxDownloaded || authY > rawTerrainY - 0.5)
            ? authY
            : groundY;
        const ackedSeq = pov && Number.isFinite(Number(pov.ackedClientSeq)) ? Number(pov.ackedClientSeq) : 0;
        let expectedX = authX;
        let expectedZ = authZ;
        let expectedY = targetY;
        let expectedVy = srvVyM;
        // Official game64.so Phys_Walk (0x1761a0): vel[2] -= 400.0 * objData.gravity * p_gravity * dt
        const gravAccelM = 400.0 * wScale * (drxPhys.p_gravity || 1.0);
        let simGrounded = srvOnGround !== null ? srvOnGround : expectedY <= groundY + 0.08;
        let replayedAny = false;
        if (ackedSeq > 0 && Array.isArray(this._drxInputHistory) && this._drxInputHistory.length > 0) {
          // Silverback CL_PredictPlayerState (game64.so 0x138b10): replay unacknowledged inputs
          // (seq > ackedSeq) on top of authoritative server pos instead of yanking back by RTT lag!
          let keepIdx = 0;
          while (keepIdx < this._drxInputHistory.length && this._drxInputHistory[keepIdx].seq <= ackedSeq) {
            keepIdx++;
          }
          if (keepIdx > 0) {
            this._drxInputHistory.splice(0, keepIdx);
          }
          for (let i = 0; i < this._drxInputHistory.length; i++) {
            const h = this._drxInputHistory[i];
            replayedAny = true;
            expectedX += h.dx;
            expectedZ += h.dz;
            if (simGrounded && (h.vyImpulse || 0) > 0.1) {
              // Replay unacknowledged jump/leap takeoff impulse so RTT snapshots never clobber p.vy to 0 mid-jump!
              simGrounded = false;
              expectedVy = h.vyImpulse;
            }
            const gH = this.heightAt(expectedX, expectedZ, expectedY);
            const hSurf = typeof this.mapDef?.sampleWalkSurfaceFn === 'function'
              ? this.mapDef.sampleWalkSurfaceFn(expectedX, expectedZ, null, expectedY)
              : null;
            const stepGlue = hSurf?.isLadder ? 1.15 : (hSurf?.onSurface ? 0.45 : 0.28);
            if (simGrounded && expectedY >= gH && expectedY <= gH + stepGlue) {
              expectedY = gH;
              expectedVy = 0;
            } else if (!simGrounded || expectedY > gH + stepGlue) {
              simGrounded = false;
              // Forward Euler matching game64.so Phys_Walk & world.js update() (pos += vy*dt; vy -= g*dt)
              expectedY += expectedVy * h.dtSec;
              expectedVy -= gravAccelM * h.dtSec;
              if (expectedY <= gH) {
                expectedY = gH;
                expectedVy = 0;
                simGrounded = true;
              }
            } else {
              expectedY = gH;
              expectedVy = 0;
            }
          }
        }
        const errX = expectedX - p.x;
        const errZ = expectedZ - p.z;
        const err = Math.hypot(errX, errZ);
        const errY = expectedY - p.y;
        const expectedGrounded = replayedAny
          ? simGrounded
          : srvOnGround !== null
            ? srvOnGround
            : Boolean(p.onGround && Math.abs(srvVyM) < 0.1);
        const isSpawnTeleport = Boolean(
          this._drxAwaitingSpawnSnap ||
          err > 6.0 ||
          (!prevSpawned && p.drxServerSpawned && err > 2.0) ||
          (Number.isFinite(authStatus) && authStatus !== 4)
        );
        if (!isSpawnTeleport && this.drxDriftLogEnabled && pov && Number(pov.status) === 4 && Number.isFinite(Number(pov.x)) && Number.isFinite(Number(pov.z))) {
          const srvStamPts = pov.stamina != null ? Number(pov.stamina) / msPerPt : preReconcileStamPts;
          this.recordDrxReconciliationDrift({
            t: this.time,
            xzErr: Math.hypot((p.x || 0) - Number(pov.x), (p.z || 0) - Number(pov.z)),
            yErr: pov.y != null ? Math.abs((p.y || 0) - Number(pov.y)) : 0,
            reconcileXzErr: err,
            reconcileYErr: Math.abs(errY),
            stamErr: Math.abs(preReconcileStamPts - srvStamPts),
            hpErr: pov.hp != null ? Math.abs(preReconcileHp - Number(pov.hp)) : 0,
            stateMismatch: false,
          });
        }
        if ((!prevSpawned && p.drxServerSpawned) || this._drxAwaitingSpawnSnap || err > 6.0 || (Number.isFinite(authStatus) && authStatus !== 4)) {
          p.x = expectedX;
          p.z = expectedZ;
          p.y = expectedY;
          p.vy = Number.isFinite(authStatus) && authStatus !== 4 ? 0 : expectedVy;
          p.onGround = Number.isFinite(authStatus) && authStatus !== 4 ? true : expectedGrounded;
          p._drxVx = Number.isFinite(authStatus) && authStatus !== 4 ? 0 : srvVxM;
          p._drxVz = Number.isFinite(authStatus) && authStatus !== 4 ? 0 : srvVzM;
          p.renderPrevX = p.x;
          p.renderPrevY = p.y;
          p.renderPrevZ = p.z;
          p._drxVisErrX = 0;
          p._drxVisErrY = 0;
          p._drxVisErrZ = 0;
          p._drxReconcileShiftX = 0;
          p._drxReconcileShiftZ = 0;
          p._drxJustSnapped = true;
          if (Array.isArray(this._drxInputHistory)) this._drxInputHistory.length = 0;
          this._drxAwaitingSpawnSnap = false;
        } else {
          if (err > 0.18) {
            // Absorb residual prediction discrepancy into smooth visual error offset (_drxVisErrX/Z)
            // and shift renderPrevX/Z in lockstep so sub-tick camera & player never jerk backward!
            const gain = err > 1.8 ? 0.35 : err > 0.6 ? 0.18 : 0.10;
            const corrX = errX * gain;
            const corrZ = errZ * gain;
            p.x += corrX;
            p.z += corrZ;
            if (typeof p.renderPrevX === 'number') p.renderPrevX += corrX;
            if (typeof p.renderPrevZ === 'number') p.renderPrevZ += corrZ;
            p._drxReconcileShiftX = (p._drxReconcileShiftX || 0) + corrX;
            p._drxReconcileShiftZ = (p._drxReconcileShiftZ || 0) + corrZ;
            p._drxVisErrX = clamp((p._drxVisErrX || 0) - corrX, -3.5, 3.5);
            p._drxVisErrZ = clamp((p._drxVisErrZ || 0) - corrZ, -3.5, 3.5);
            // Only blend local velocity toward 1-RTT-old server velocity when no unacked inputs were replayed
            // or drift is large (> 0.9m), so strafing/turning never rubber-bands toward old velocity!
            if (!replayedAny || err > 0.9) {
              const velBlend = err > 1.5 ? 0.35 : 0.2;
              p._drxVx = (p._drxVx || 0) + (srvVxM - (p._drxVx || 0)) * velBlend;
              p._drxVz = (p._drxVz || 0) + (srvVzM - (p._drxVz || 0)) * velBlend;
              if (!p.onGround) {
                p.airVx = (p.airVx || 0) + (srvVxM - (p.airVx || 0)) * velBlend;
                p.airVz = (p.airVz || 0) + (srvVzM - (p.airVz || 0)) * velBlend;
              }
            }
          }
          // Official game64.so CL_PredictPlayerState (0x139180): smooth pos[2] with cl_zlerp ONLY when grounded;
          // while airborne, match server vy & only gently nudge large vertical drift so falling/landing never jitters!
          // If the server is firmly grounded right below a slightly hovering client (|errY| <= 0.45, |expectedVy| < 0.1),
          // settle cleanly onto expectedY & resync onGround=true instead of leaving the player hovering!
          if (expectedGrounded && !p.onGround && Math.abs(expectedVy) < 0.1 && Math.abs(errY) <= 0.45) {
            const corrY = errY;
            p.y = expectedY;
            p.vy = 0;
            p.onGround = true;
            if (typeof p.renderPrevY === 'number') p.renderPrevY += corrY;
            p._drxVisErrY = clamp((p._drxVisErrY || 0) - corrY, -2.0, 2.0);
          } else if (!expectedGrounded || !p.onGround) {
            if (Math.abs(expectedVy - (p.vy || 0)) > 0.45) {
              p.vy = expectedVy;
            }
            if (Math.abs(errY) > 0.18) {
              const corrY = errY * 0.25;
              p.y += corrY;
              if (typeof p.renderPrevY === 'number') p.renderPrevY += corrY;
              p._drxVisErrY = clamp((p._drxVisErrY || 0) - corrY, -2.0, 2.0);
            }
          } else if (Math.abs(errY) > 0.12) {
            const corrY = errY * 0.25;
            p.y += corrY;
            if (typeof p.renderPrevY === 'number') p.renderPrevY += corrY;
            p._drxVisErrY = clamp((p._drxVisErrY || 0) - corrY, -2.0, 2.0);
          }
        }
      }
    }
  }

  applyDrxSnapshot(snapshot = null) {
    if (!snapshot || typeof snapshot !== 'object') return false;
    this._drxSnapImmediate = Boolean(snapshot.seeked);
    if (snapshot.physics && typeof snapshot.physics === 'object') {
      this.drxPhysics = snapshot.physics;
    }
    this.drxPov = snapshot.pov && typeof snapshot.pov === 'object' ? snapshot.pov : null;
    if (snapshot.isCommander !== undefined) this.drxIsCommander = Boolean(snapshot.isCommander);
    if (snapshot.voteActive !== undefined) this.drxVoteActive = Boolean(snapshot.voteActive);
    if (snapshot.teamJoined !== undefined) this.drxTeamJoined = Boolean(snapshot.teamJoined);
    if (snapshot.teamBlockedReason !== undefined) this.drxTeamBlockedReason = String(snapshot.teamBlockedReason || '');
    if (snapshot.teamCooldownSec !== undefined) this.drxTeamCooldownSec = Number(snapshot.teamCooldownSec || 0);
    if (snapshot.teamStats && typeof snapshot.teamStats === 'object') this.drxTeamStats = snapshot.teamStats;
    if (snapshot.researchCounts && typeof snapshot.researchCounts === 'object') {
      this.drxResearchCounts = snapshot.researchCounts;
    }
    if (snapshot.allUnitsAvailable !== undefined) {
      this.drxAllUnitsAvailable = Boolean(snapshot.allUnitsAvailable);
    }
    if (snapshot.allWeaponsAvailable !== undefined) {
      this.drxAllWeaponsAvailable = Boolean(snapshot.allWeaponsAvailable);
    }
    if (Array.isArray(snapshot.chatLog)) this.drxChatLog = snapshot.chatLog;
    if (Array.isArray(snapshot.killFeed)) this.drxKillFeed = snapshot.killFeed;
    this._reconcileLocalDrxPlayer(snapshot);
    if (snapshot.teamStats && typeof snapshot.teamStats === 'object') {
      const povTeamNum = Number(this.drxPov?.team || 0);
      const allyNum =
        povTeamNum === 1 || povTeamNum === 2
          ? String(povTeamNum)
          : (this.allyFaction === 'beast' ? '2' : '1');
      const enemyNum = allyNum === '1' ? '2' : '1';
      const isSpectatingOther = Boolean(
        this.isNativeDemo &&
        typeof this.drxPov?.followName === 'string' &&
        this.drxPov.followName.trim().length > 0
      );
      const ts = snapshot.teamStats[allyNum] || snapshot.teamStats[Number(allyNum)];
      if (ts && this.teams?.ally) {
        const gVal = isSpectatingOther ? 0 : (Number(ts.g) || 0);
        const sVal = isSpectatingOther ? 0 : (Number(ts.s) || 0);
        if (this.drxRemoteActive) {
          this.teams.ally.gold = gVal;
          this.teams.ally.redstone = sVal;
          if (!isSpectatingOther && (ts.p0 !== undefined || ts.p1 !== undefined || ts.p2 !== undefined)) {
            this.teams.ally.resourcePools = [Number(ts.p0) || 0, Number(ts.p1) || 0, Number(ts.p2) || 0];
          } else {
            this.teams.ally.resourcePools = null;
          }
        }
        if (gVal > 0) this.teams.ally.minedGoldTotal = 1500 + gVal;
        if (sVal > 0) {
          this.teams.ally.minedStoneTotal = 1500 + sVal;
          this.teams.ally.redstone = Number(ts.s);
        }
      }
      const ets = snapshot.teamStats[enemyNum] || snapshot.teamStats[Number(enemyNum)];
      if (ets && Number(ets.s) > 0 && this.teams?.enemy) {
        this.teams.enemy.redstone = Number(ets.s);
      }
    }
    if (Array.isArray(snapshot.players)) {
      this.applyDrxPlayers(snapshot.players);
    }
    if (Array.isArray(snapshot.entities)) {
      const worldHalf = this.mapDef?.worldHalf || 160;
      const playerEntIds = new Set(
        (snapshot.players || []).map((p) => p.entity_id).filter((id) => id != null)
      );
      const seenEntIds = new Set();
      const seenNpcIds = new Set();
      const NPC_TYPE_RE = /(?:^npc_|monkit|chiprel|oschore|bearloth|kongor|gerkat)/;
      for (const ent of snapshot.entities) {
        // Client slots 0..63 are exclusively player entities managed by applyDrxPlayers;
        // skipping them here prevents duplicate/ghost drx_ent_<id> units when a player enters loadout.
        if (!ent || ent.id == null || Number(ent.id) < 64 || playerEntIds.has(ent.id)) continue;
        if (ent.isUnit === false) continue;
        if (
          Number.isFinite(ent.x) &&
          Number.isFinite(ent.z) &&
          Math.abs(ent.x) <= worldHalf &&
          Math.abs(ent.z) <= worldHalf
        ) {
          const typeStr = String(ent.typeName || '').toLowerCase();
          if (NPC_TYPE_RE.test(typeStr)) {
            // Sync wilderness NPCs into this.npcs (never as Human Nomads in this.units!)
            seenNpcIds.add(ent.id);
            let npcType = typeStr.replace(/^npc_/, '');
            if (!NPC_DEFS[npcType]) {
              if (npcType.includes('kongor')) npcType = 'kongor';
              else if (npcType.includes('bearloth')) npcType = 'bearloth';
              else if (npcType.includes('oschore')) npcType = 'oschore';
              else if (npcType.includes('chiprel')) npcType = 'chiprel';
              else npcType = 'monkit';
            }
            const rawHp = ent.hp !== undefined ? Number(ent.hp) : ent.health !== undefined ? Number(ent.health) : (NPC_DEFS[npcType]?.hp || 200);
            const rawMaxHp = ent.maxHp !== undefined ? Number(ent.maxHp) : ent.full_health !== undefined ? Number(ent.full_health) : Math.max(NPC_DEFS[npcType]?.hp || 200, rawHp);
            let npc = this.npcs.find((n) => n.isRemoteNpc && n.drxEntId === ent.id);
            const isNewNpc = !npc;
            if (!npc) {
              npc = this._spawnNPC(npcType, ent.x, ent.z, Number.isFinite(Number(ent.yaw)) ? Number(ent.yaw) : 0);
              npc.isRemoteNpc = true;
              npc.drxEntId = ent.id;
            }
            const nx = Number(ent.x);
            const nz = Number(ent.z);
            const npcGroundY = this.heightAt(nx, nz);
            const srvNpcY = ent.y != null && Number.isFinite(Number(ent.y)) ? Number(ent.y) : NaN;
            const ny = Number.isFinite(srvNpcY) && (!this.mapDef?.isDrxDownloaded || srvNpcY > npcGroundY + 0.15)
              ? srvNpcY
              : npcGroundY;
            const movedDist = Math.hypot(nx - npc.x, nz - npc.z);
            npc.netTargetX = nx;
            npc.netTargetZ = nz;
            npc.netTargetY = ny;
            if (Number.isFinite(Number(ent.yaw))) npc.netTargetYaw = Number(ent.yaw);
            if (this._drxSnapImmediate || movedDist > 18.0 || npc.renderPrevX === undefined) {
              npc.x = nx;
              npc.z = nz;
              npc.y = ny;
              if (npc.netTargetYaw !== undefined) npc.yaw = npc.netTargetYaw;
              npc.renderPrevX = nx;
              npc.renderPrevY = ny;
              npc.renderPrevZ = nz;
              npc.renderPrevYaw = npc.yaw;
            }
            if (Number.isFinite(rawMaxHp) && rawMaxHp > 0) npc.maxHp = rawMaxHp;
            if (Number.isFinite(rawHp)) {
              const prevHp = npc.hp;
              npc.hp = Math.max(0, Math.min(npc.maxHp, rawHp));
              if (npc.hp < prevHp) {
                npc.hitFlash = 0.25;
                if (
                  this.drxRemoteActive &&
                  !this.isNativeDemo &&
                  this.player &&
                  !this.player.dead &&
                  (Math.hypot(npc.x - this.player.x, npc.z - this.player.z) <= 12.0 || this.player.activeSlot === 2)
                ) {
                  this.hitmarkerTimer = 0.14;
                }
              }
              const a1Npc = Number(ent.anim || 0);
              const isDeathAnimNpc = (a1Npc >= 71 && a1Npc <= 75) || a1Npc === 116 || a1Npc === 118;
              const wasDead = npc.dead;
              npc.dead = npc.hp <= 0 || isDeathAnimNpc;
              if (npc.dead && (!wasDead || this._drxSnapImmediate)) {
                npc.drxIsServerCorpse = true;
                npc.deathAnimTimer = 20.0;
                if (this._drxSnapImmediate || (this.isNativeDemo && isNewNpc)) {
                  npc.animState = 'death';
                  npc.animClip = 'death';
                  npc.prevAnimClip = 'death';
                  npc.animTime = typeof ent.animAge === 'number' ? ent.animAge : 5.0;
                  npc.animBlend = 1.0;
                  npc.actionAnimTimer = 0;
                  npc.actionAnimClip = null;
                } else {
                  this._triggerActionAnim(npc, 'death', 10.0, 0.08);
                }
              } else if (npc.dead && npc.drxIsServerCorpse) {
                npc.deathAnimTimer = Math.max(npc.deathAnimTimer || 0, 1.0);
              } else if (!npc.dead && wasDead) {
                npc.drxIsServerCorpse = false;
                npc.deathAnimTimer = 0;
              }
            }
            const velMag = Math.hypot(Number(ent.vel_x || 0), Number(ent.vel_y || 0));
            npc.isMoving = !npc.dead && Boolean(ent.isMoving || velMag > 4.0 || movedDist > 0.08);
            const a1 = Number(ent.anim || 0);
            const a2 = Number(ent.anim2 || 0);
            const prevNpcA2 = Number(npc._drxRawAnim2 || 0);
            npc._drxRawAnim1 = a1;
            npc._drxRawAnim2 = a2;
            npc.drxServerAnim = mapDrxAnimToState(a1, a2, false);
            if (npc.drxServerAnim?.state === 'melee_combo') {
              npc.attackAnim = 1.0;
              if (a2 !== prevNpcA2 && !npc.dead) {
                // Fresh spear/melee swing from official Silverback64 (anim2 = 1..16): restart clip from frame 0 + spatial SFX
                npc.animClip = npc.drxServerAnim.clip || 'melee_1';
                npc.animTime = 0;
                npc.animBlend = 0.0;
                npc.animBlendDur = 0.06;
                if (typeof this.sfx?.playAt === 'function') {
                  const atkCue =
                    npc.npcType === 'kongor'
                      ? 'npc_kongor_atk'
                      : npc.npcType === 'bearloth'
                        ? 'npc_bearloth_atk'
                        : npc.npcType === 'oschore'
                          ? 'npc_oschore_atk'
                          : 'npc_monkit_atk';
                  this.sfx.playAt(atkCue, npc.x, npc.z, 0.24, 52);
                }
              }
            }
            continue;
          }

          const peerId = `drx_ent_${ent.id}`;
          seenEntIds.add(peerId);
          const faction = typeStr.startsWith('beast_')
            ? 'beast'
            : typeStr.startsWith('human_')
              ? 'human'
              : ent.team === 2
                ? 'beast'
                : 'human';
          let rawClass = typeStr.replace(/^(human_|beast_)/, '');
        if (rawClass === 'medic') {
          rawClass = faction === 'beast' ? 'summoner' : 'chaplain';
        }
          const teamStr =
            ent.team === 1
              ? this.allyFaction === 'human'
                ? 'ally'
                : 'enemy'
              : ent.team === 2
                ? this.allyFaction === 'beast'
                  ? 'ally'
                  : 'enemy'
                : faction === this.allyFaction
                  ? 'ally'
                  : 'enemy';
          const a1Ent = Number(ent.anim || 0);
          const isDeathAnimEnt = (a1Ent >= 71 && a1Ent <= 75) || a1Ent === 116 || a1Ent === 118;
          const rawHp = isDeathAnimEnt
            ? 0
            : ent.hp !== undefined
              ? Number(ent.hp)
              : ent.health !== undefined
                ? Number(ent.health)
                : 250;
          const rawMaxHp = ent.maxHp !== undefined ? Number(ent.maxHp) : ent.full_health !== undefined ? Number(ent.full_health) : Math.max(250, rawHp);
          const velMag = Math.hypot(Number(ent.vel_x || 0), Number(ent.vel_y || 0));
          const groundEntY = this.heightAt(ent.x, ent.z);
          const rawEntTerY = typeof this.mapDef?.rawTerrainHeightFn === 'function' ? this.mapDef.rawTerrainHeightFn(ent.x, ent.z) : groundEntY;
          const srvEntY = ent.y != null && Number.isFinite(Number(ent.y)) ? Number(ent.y) : NaN;
          const entZeroPlaceholder = Number.isFinite(srvEntY) && Math.abs(srvEntY) < 0.02 && Math.abs(rawEntTerY) > 1.2;
          const entUnderBridge = Number.isFinite(srvEntY) && groundEntY > rawEntTerY + 1.0 && srvEntY >= rawEntTerY - 0.6 && srvEntY < groundEntY - 0.8;
          const unitEntY = Number.isFinite(srvEntY) && !entZeroPlaceholder && (entUnderBridge || srvEntY > groundEntY + 0.15 || !this.mapDef?.isDrxDownloaded || (a1Ent >= 30 && a1Ent <= 44))
            ? srvEntY
            : groundEntY;
          const normalizedSnap = {
            x: ent.x,
            z: ent.z,
            y: unitEntY,
            yaw: Number.isFinite(Number(ent.yaw)) ? Number(ent.yaw) : 0,
            pitch: Number.isFinite(Number(ent.pitch)) ? Number(ent.pitch) : 0,
            faction,
            team: teamStr,
            classId: rawClass || (faction === 'beast' ? 'scavenger' : 'nomad'),
            hp: Number.isFinite(rawHp) ? rawHp : 250,
            maxHp: Number.isFinite(rawMaxHp) && rawMaxHp > 0 ? rawMaxHp : 250,
            dead: isDeathAnimEnt || (Number.isFinite(rawHp) ? rawHp <= 0 : false),
            isMoving: !isDeathAnimEnt && Boolean(ent.isMoving || velMag > 4.0),
            animAge: typeof ent.animAge === 'number' ? ent.animAge : undefined,
          };
          const existedBefore = this.remotePeers.has(peerId);
          const peerUnit = this.applyNetSnapshot(peerId, normalizedSnap);
          if (peerUnit) {
            peerUnit.isWorker = rawClass === 'worker';
            peerUnit.drxEntId = ent.id;
            if (this._drxSnapImmediate || (!existedBefore && normalizedSnap.dead)) {
              peerUnit.x = normalizedSnap.x;
              peerUnit.z = normalizedSnap.z;
              peerUnit.y = normalizedSnap.y;
              peerUnit.yaw = normalizedSnap.yaw;
              peerUnit.renderPrevX = peerUnit.x;
              peerUnit.renderPrevY = peerUnit.y;
              peerUnit.renderPrevZ = peerUnit.z;
              peerUnit.renderPrevYaw = peerUnit.yaw;
            }
            if (peerUnit.isWorker && !peerUnit.dead) {
              const a1 = Number(ent.anim || 0);
              const a2 = Number(ent.anim2 || 0);
              peerUnit.drxRawAnim = a1;
              peerUnit.drxServerAnim = mapDrxAnimToState(a1, a2, true);
              const serverMineAnim =
                a1 === 64 || a2 === 64 || a1 === 117 || a2 === 117 ||
                (a1 >= 131 && a1 <= 134) || (a2 >= 131 && a2 <= 134);
              const serverBuildAnim =
                a1 === 65 || a2 === 65 || a1 === 66 || a2 === 66 ||
                (a1 >= 112 && a1 <= 115) || (a2 >= 112 && a2 <= 115) ||
                a1 === 126 || a2 === 126 || (a1 >= 127 && a1 <= 130) || (a2 >= 127 && a2 <= 130);
              const serverWorkAnim = serverMineAnim || serverBuildAnim;
              let nearWorkTarget = null;
              if (!this.isNativeDemo && !peerUnit.isMoving) {
                for (const mine of this.mines || []) {
                  if (mine.amount <= 0) continue;
                  const edgeD = pointToMineOBBDist2D(peerUnit.x, peerUnit.z, mine);
                  const cenD = Math.hypot(mine.x - peerUnit.x, mine.z - peerUnit.z);
                  if (edgeD <= 4.8 || cenD <= (mine.radius || 3.2) + 4.8) {
                    nearWorkTarget = { x: mine.x, z: mine.z, clip: 'mine' };
                    break;
                  }
                }
                if (!nearWorkTarget) {
                  for (const b of this.buildings || []) {
                    if (b.hp <= 0 || b.team !== peerUnit.team) continue;
                    if (b.built && b.hp >= b.maxHp) continue;
                    const cenD = Math.hypot(b.x - peerUnit.x, b.z - peerUnit.z);
                    if (cenD <= (b.radius || 3.5) + 4.8) {
                      nearWorkTarget = { x: b.x, z: b.z, clip: 'construct' };
                      break;
                    }
                  }
                }
              }
              if (serverWorkAnim || nearWorkTarget) {
                const clip = serverBuildAnim ? 'construct' : serverMineAnim ? 'mine' : nearWorkTarget.clip;
                peerUnit.isWorking = clip;
                peerUnit.animState = 'labor';
                peerUnit.animClip = clip;
                peerUnit.animBlend = 1.0;
                if ((peerUnit.actionAnimTimer || 0) <= 0.08) {
                  this._triggerActionAnim(peerUnit, clip, 0.65, 0.08);
                }
                if (nearWorkTarget) {
                  peerUnit.netTargetYaw = Math.atan2(
                    nearWorkTarget.x - peerUnit.x,
                    nearWorkTarget.z - peerUnit.z
                  );
                }
              } else {
                peerUnit.isWorking = null;
                if (peerUnit.drxServerAnim && peerUnit.drxServerAnim.clip) {
                  peerUnit.animState = peerUnit.drxServerAnim.state;
                  peerUnit.animClip = peerUnit.drxServerAnim.clip;
                  peerUnit.animBlend = 1.0;
                  peerUnit.actionAnimTimer = 0;
                } else if (this.isNativeDemo) {
                  peerUnit.animState = 'idle';
                  peerUnit.animClip = 'idle';
                  peerUnit.animBlend = 1.0;
                  peerUnit.actionAnimTimer = 0;
                }
              }
            }
          }
        }
      }
      for (const [pId, pUnit] of Array.from(this.remotePeers.entries())) {
        if (pId.startsWith('drx_ent_') && !seenEntIds.has(pId)) {
          this.removeRemotePeer(pId);
          this.units = this.units.filter((x) => x !== pUnit);
        }
      }
      // Replace local offline NPCs with server/demo-synced NPCs when remote NPCs are active,
      // and on live external DRX servers always prune static non-remote placeholder NPCs.
      if (seenNpcIds.size > 0 || (this.drxRemoteActive && !this.isNativeDemo)) {
        this.npcs = this.npcs.filter((n) => n.isRemoteNpc && seenNpcIds.has(n.drxEntId));
      } else if (this.drxRemoteActive) {
        this.npcs = this.npcs.filter((n) => !n.isRemoteNpc);
      }
    }
    if (Array.isArray(snapshot.buildings)) {
      this.applyDrxBuildings(snapshot.buildings);
    }
    if (Array.isArray(snapshot.mines)) {
      this.applyDrxMines(snapshot.mines);
    }
    if (Array.isArray(snapshot.deployables)) {
      this.applyDrxDeployables(snapshot.deployables);
    }
    if (Array.isArray(snapshot.projectiles)) {
      this.applyDrxProjectiles(snapshot.projectiles);
    }
    if (Array.isArray(snapshot.events) && snapshot.events.length > 0) {
      this.applyDrxEvents(snapshot.events);
    }
    return true;
  }

  applyDrxMines(serverMines = []) {
    if (!this.drxRemoteActive || !Array.isArray(serverMines) || serverMines.length === 0) return 0;
    let updated = 0;
    for (const sm of serverMines) {
      if (!sm || !Number.isFinite(Number(sm.x)) || !Number.isFinite(Number(sm.z))) continue;
      let best = null;
      let bestD = 8.0;
      for (const m of this.mines || []) {
        const d = Math.hypot(m.x - Number(sm.x), m.z - Number(sm.z));
        if (d < bestD) {
          bestD = d;
          best = m;
        }
      }
      if (best) {
        if (sm.hp !== undefined) {
          best.amount = Math.max(0, Number(sm.hp));
          updated++;
        }
        const srvMineY = sm.y != null && Number.isFinite(Number(sm.y)) ? Number(sm.y) : NaN;
        if (Number.isFinite(srvMineY)) {
          const groundY = this.heightAt(best.x, best.z);
          const isZeroPh = Math.abs(srvMineY) < 0.02 && Math.abs(groundY) > 1.5;
          if (!isZeroPh && Math.abs(srvMineY - groundY) <= 12.0) {
            best.y = srvMineY;
            best.hasObjY = true;
          }
        }
      }
    }
    return updated;
  }

  _resolveDrxWeaponDef(weaponName = '') {
    const key = String(weaponName || '').trim().toLowerCase();
    if (!key) return null;
    for (const def of Object.values(WEAPON_DEFS)) {
      if (def && def.objectKey && def.objectKey.toLowerCase() === key) {
        return def;
      }
    }
    const aliasMap = {
      human_bow: 'bow',
      human_crossbow: 'crossbow',
      human_sniperbow: 'sniperbow',
      human_scattergun: 'scattergun',
      human_launcher: 'launcher',
      human_incinerator: 'blaze',
      human_fluxgun: 'fluxgun',
      human_pulsegun: 'pulsegun',
      human_disruptor: 'discharger',
      human_demo_pack: 'mortar',
      arrow_tower_weapon: 'crossbow',
      chem_tower_weapon: 'mortar',
      spire_weapon: 'strata',
      beast_fire_spire_weapon: 'fireball',
      ballista_weapon: 'ballista_bolt',
      catapult_weapon: 'catapult_boulder',
      beast_strata1: 'frostbolt',
      beast_strata2: 'strata_tempest',
      beast_strata3: 'lightning',
      beast_entangle: 'entangle',
      beast_fire1: 'ember',
      beast_fire2: 'beast_blaze',
      beast_fire3: 'fireball',
      beast_summoner_weapon: 'summon',
      beast_entropy1: 'spit',
      beast_entropy1b: 'spit',
      beast_entropy1split: 'spit',
      beast_entropy2: 'surge',
      beast_entropy3: 'tempest',
      beast_vampire: 'stamdrain',
      beast_immolate: 'beast_blaze',
    };
    const mappedId = aliasMap[key] || key.replace(/^(human_|beast_)/, '');
    return WEAPON_DEFS[mappedId] || null;
  }

  applyDrxDeployables(serverDeps = []) {
    if (!this.drxRemoteActive || !Array.isArray(serverDeps)) return 0;
    const worldHalf = this.mapDef?.worldHalf || 160;
    const seenIds = new Set();
    for (const sd of serverDeps) {
      if (!sd || sd.id == null || !Number.isFinite(sd.x) || !Number.isFinite(sd.z)) continue;
      if (Math.abs(sd.x) > worldHalf || Math.abs(sd.z) > worldHalf) continue;
      seenIds.add(sd.id);
      const tLow = String(sd.typeName || '').toLowerCase();
      const kind = tLow.includes('landmine')
        ? 'landmine'
        : tLow.includes('fire_trap') || tLow.includes('fireward')
          ? 'fire_trap'
          : tLow.includes('snare')
            ? 'snare'
            : tLow.includes('sensor') || tLow.includes('electric_eye')
              ? 'motion_sensor'
              : tLow.includes('imobilizer') || tLow.includes('immobilizer')
                ? 'imobilizer'
                : tLow.includes('disruptor') || tLow.includes('disrupter')
                  ? 'disruptor'
                  : tLow.includes('demo_pack') || tLow.includes('demopack')
                    ? 'demo_pack'
                    : tLow.includes('medkit') || tLow.includes('medpack')
                      ? 'medkit'
                      : tLow.includes('relocater') || tLow.includes('relocator')
                        ? 'relocater_beacon'
                        : 'goodiebag';
      const teamKey =
        sd.team === 1
          ? this.allyFaction === 'human'
            ? 'ally'
            : 'enemy'
          : this.allyFaction === 'beast'
            ? 'ally'
            : 'enemy';
      if ((Number(sd.exflags) & 0x200) !== 0) continue;
      const groundPy = this.heightAt(sd.x, sd.z) + 0.04;
      const srvDepY = sd.y != null && Number.isFinite(Number(sd.y)) ? Number(sd.y) : NaN;
      const py = Number.isFinite(srvDepY) && Math.abs(srvDepY - groundPy) <= 8.0 && srvDepY > groundPy - 0.5 ? srvDepY : groundPy;
      const isLootDrop = kind === 'goodiebag' || tLow.includes('ammo_box') || tLow.includes('ammo_pack');
      if (isLootDrop && Array.isArray(this.goodieBags)) {
        let bag = this.goodieBags.find((b) => b.isRemoteBag && b.drxEntId === sd.id);
        if (!bag) {
          this.goodieBags.push({
            id: this.nextEntityId++,
            drxEntId: sd.id,
            isRemoteBag: true,
            kind: tLow.includes('ammo') ? 'ammo_box' : 'goodiebag',
            team: teamKey,
            x: sd.x,
            y: py,
            z: sd.z,
            yaw: Number(sd.yaw) || 0,
            gold: 150,
            ammo: 10,
            life: 60,
            collected: false,
          });
        } else {
          bag.x = sd.x;
          bag.y = py;
          bag.z = sd.z;
          bag.yaw = Number(sd.yaw) || 0;
          bag.life = 60;
          bag.collected = false;
        }
        continue;
      }
      let existing = this.deployables.find((d) => d.isRemoteDeployable && d.drxEntId === sd.id);
      if (!existing) {
        this.deployables.push({
          id: this.nextEntityId++,
          drxEntId: sd.id,
          isRemoteDeployable: true,
          ownerId: -1,
          kind,
          typeName: tLow,
          team: teamKey,
          x: sd.x,
          y: py,
          z: sd.z,
          yaw: Number(sd.yaw) || 0,
          life: 60,
          armTimer: 0,
          radius: kind === 'motion_sensor' ? 12.0 : 3.2,
        });
      } else {
        existing.x = sd.x;
        existing.y = py;
        existing.z = sd.z;
        existing.yaw = Number(sd.yaw) || existing.yaw || 0;
        existing.life = 60;
      }
    }
    for (let i = this.deployables.length - 1; i >= 0; i--) {
      const d = this.deployables[i];
      if (d.isRemoteDeployable && !seenIds.has(d.drxEntId)) {
        if ((d.kind === 'landmine' || d.kind === 'fire_trap') && typeof this.spawnParticles === 'function') {
          this.spawnParticles(d.x, d.y + 0.8, d.z, [1.0, 0.45, 0.1], 10, 5.0, 0.35);
        }
        this.deployables.splice(i, 1);
      }
    }
    if (Array.isArray(this.goodieBags)) {
      for (let i = this.goodieBags.length - 1; i >= 0; i--) {
        const b = this.goodieBags[i];
        if (b && b.isRemoteBag && !seenIds.has(b.drxEntId)) {
          this.goodieBags.splice(i, 1);
        }
      }
    }
    return seenIds.size;
  }

  applyDrxProjectiles(serverProjectiles = []) {
    if (!this.drxRemoteActive || !Array.isArray(serverProjectiles)) return 0;
    const worldHalf = this.mapDef?.worldHalf || 160;
    const seenIds = new Set();
    for (const sp of serverProjectiles) {
      if (!sp || sp.id == null || !Number.isFinite(sp.x) || !Number.isFinite(sp.z)) continue;
      if (Math.abs(sp.x) > worldHalf || Math.abs(sp.z) > worldHalf) continue;
      seenIds.add(sp.id);
      const tLow = String(sp.typeName || '').toLowerCase();
      const px = Number(sp.x);
      const pz = Number(sp.z);
      const groundY = this.heightAt(px, pz);
      const py = Number.isFinite(Number(sp.y)) ? Math.max(groundY + 0.35, Number(sp.y)) : groundY + 1.2;
      const vx = Number(sp.vel_x || 0) * 0.05;
      const vy = Number(sp.vel_z || 0) * 0.05;
      const vz = -Number(sp.vel_y || 0) * 0.05;
      const wDef = this._resolveDrxWeaponDef(sp.typeName);
      const fxCfg = wDef?.fx || {};
      const speedMag = Math.hypot(vx, vy, vz);
      let existing = this.projectiles.find((p) => p.isRemoteProjectile && p.drxEntId === sp.id);
      if (!existing) {
        let color = wDef?.color || [1.0, 0.85, 0.35];
        let scale = fxCfg.modelScale || 0.24;
        if (!wDef) {
          if (tLow.includes('fire') || tLow.includes('incinerator') || tLow.includes('mortar')) {
            color = [1.0, 0.42, 0.12];
            scale = tLow.includes('mortar') ? 0.38 : 0.30;
          } else if (tLow.includes('coil') || tLow.includes('flux') || tLow.includes('discharger') || tLow.includes('pulse')) {
            color = [0.25, 0.82, 1.0];
            scale = 0.26;
          } else if (tLow.includes('entropy') || tLow.includes('vampire')) {
            color = [0.76, 0.28, 1.0];
            scale = 0.28;
          } else if (tLow.includes('poison') || tLow.includes('acid') || tLow.includes('rabid')) {
            color = [0.35, 0.95, 0.25];
            scale = 0.26;
          } else if (tLow.includes('strata')) {
            color = [0.45, 0.88, 1.0];
            scale = 0.28;
          } else if (tLow.includes('catapult') || tLow.includes('boulder')) {
            color = [0.58, 0.52, 0.45];
            scale = 0.52;
          }
        }
        const horiz = Math.hypot(vx, vz);
        const yaw = speedMag > 0.05 ? Math.atan2(vx, vz) : Number(sp.yaw || 0);
        const pitch = speedMag > 0.05 ? -Math.atan2(vy, horiz) : Number(sp.pitch || 0);
        existing = {
          ownerId: -1,
          drxEntId: sp.id,
          isRemoteProjectile: true,
          team: sp.team === 1 ? (this.allyFaction === 'human' ? 'ally' : 'enemy') : (this.allyFaction === 'beast' ? 'ally' : 'enemy'),
          weaponId: wDef?.id || tLow || 'drx_proj',
          x: px,
          y: py,
          z: pz,
          prevX: px,
          prevY: py,
          prevZ: pz,
          netTargetX: px,
          netTargetY: py,
          netTargetZ: pz,
          vx,
          vy,
          vz,
          yaw,
          pitch,
          projModel: fxCfg.projModel || null,
          fx: fxCfg,
          spinRoll: 0,
          spinSpeed: fxCfg.spinSpeed || 0,
          plumeTimer: 0,
          trailTimer: 0,
          trailPoints: [{ x: px, y: py, z: pz }],
          color,
          scale,
          life: 2.0,
        };
        this.projectiles.push(existing);
      } else {
        const dxStep = px - existing.x;
        const dyStep = py - existing.y;
        const dzStep = pz - existing.z;
        existing.netTargetX = px;
        existing.netTargetY = py;
        existing.netTargetZ = pz;
        existing.vx = vx;
        existing.vy = vy;
        existing.vz = vz;
        if (speedMag > 0.05) {
          existing.yaw = Math.atan2(vx, vz);
          existing.pitch = -Math.atan2(vy, Math.hypot(vx, vz));
        } else if (Math.hypot(dxStep, dyStep, dzStep) > 0.05) {
          existing.yaw = Math.atan2(dxStep, dzStep);
          existing.pitch = -Math.atan2(dyStep, Math.hypot(dxStep, dzStep));
        }
        if (wDef && !existing.projModel && fxCfg.projModel) {
          existing.projModel = fxCfg.projModel;
          existing.fx = fxCfg;
          existing.scale = fxCfg.modelScale || existing.scale;
          existing.color = wDef.color || existing.color;
        }
        if (Array.isArray(existing.trailPoints)) {
          existing.trailPoints.push({ x: px, y: py, z: pz });
          const maxPts = fxCfg.ribbonMaxPoints || 8;
          if (existing.trailPoints.length > maxPts) existing.trailPoints.shift();
        }
        existing.life = 2.0;
      }
    }
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const p = this.projectiles[i];
      if (p.isRemoteProjectile && !seenIds.has(p.drxEntId)) {
        if (typeof this.spawnParticles === 'function') {
          this.spawnParticles(p.x, p.y, p.z, p.color || [1, 0.75, 0.3], 5, 3.0, 0.25);
        }
        this.projectiles.splice(i, 1);
      }
    }
    return seenIds.size;
  }

  applyDrxEvents(events = []) {
    if (!this.drxRemoteActive || !Array.isArray(events)) return;
    for (const ev of events) {
      if (!ev || !ev.type) continue;
      const t = Number(ev.type);
      const u =
        this.units.find((x) => x.drxEntId === ev.entId || x.remotePeerId === `drx_ent_${ev.entId}`) ||
        this.npcs.find((n) => n.isRemoteNpc && n.drxEntId === ev.entId);
      const bld = !u
        ? this.buildings.find((b) => b && (b.drxEntId === ev.entId || b.id === `drx_bld_${ev.entId}`))
        : null;
      const ex = u ? u.x : bld ? bld.x : Number.isFinite(Number(ev.x)) ? Number(ev.x) : null;
      const ez = u ? u.z : bld ? bld.z : Number.isFinite(Number(ev.z)) ? Number(ev.z) : null;
      const ey = u ? u.y : bld ? bld.y : ex != null && ez != null ? this.heightAt(ex, ez) : 0.0;
      if (t === 1 || t === 4 || t === 16 || t === 17 || t === 32 || t === 39 || t === 40 || t === 50) {
        // EV_WOUND (1), EV_FALLING_DAMAGE (4), EV_DEATH* (16,17,32,39,40), EV_SPLATTER (50)
        const isDeathEv = t === 16 || t === 17 || t === 32 || t === 39 || t === 40;
        const dmg = Number(ev.p2 || 0);
        if (u) {
          u.hitFlash = 0.22;
          if (isDeathEv) {
            const wasDead = Boolean(u.dead);
            u.hp = 0;
            u.dead = true;
            if (!wasDead) {
              u.deathAnimTimer = 1.45;
              if (u.animClip !== 'death' && typeof this._triggerActionAnim === 'function') {
                this._triggerActionAnim(u, 'death', 1.45, 0.08);
              }
            }
            if (!wasDead && u.def?.isSiege && ex != null && ez != null && typeof this._spawnExplosionFx === 'function') {
              this._spawnExplosionFx(ex, ey + 1.0, ez, 3.6, [1.0, 0.48, 0.14], false);
            }
          }
        } else if (bld) {
          bld.hitFlash = 0.22;
          if (isDeathEv && ex != null && ez != null && typeof this._spawnExplosionFx === 'function') {
            this._spawnExplosionFx(ex, ey + 2.2, ez, Math.max(3.2, (bld.radius || 3.5) * 0.85), [1.0, 0.48, 0.14], false);
          }
        }
        if (ex != null && ez != null) {
          if (dmg > 0 && typeof this.addFloatingText === 'function') {
            this.addFloatingText(ex, ey + 2.2 * (u?.scale || 1), ez, `-${dmg}`, isDeathEv ? '#ef4444' : t === 4 ? '#f97316' : '#fbbf24');
          }
          if (typeof this._spawnBloodSplatter === 'function') {
            this._spawnBloodSplatter(ex, ey + 1.1, ez, t === 32 ? 12 : isDeathEv ? 7 : 4);
          }
          if (typeof this.sfx?.playAt === 'function') {
            if (isDeathEv) {
              if (bld) {
                this.sfx.playAt('building_collapse', ex, ez, 0.34, 92);
              } else if (u?.isNPC) {
                const npcDCue =
                  u.npcType === 'kongor'
                    ? 'npc_kongor_death'
                    : u.npcType === 'bearloth'
                      ? 'npc_bearloth_death'
                      : u.npcType === 'oschore'
                        ? 'npc_oschore_hit'
                        : 'npc_monkit_hit';
                this.sfx.playAt(npcDCue, ex, ez, 0.26, 68);
              } else if (u?.def?.isSiege) {
                this.sfx.playAt('explosion', ex, ez, 0.32, 82);
              } else if (u) {
                const dCue =
                  u.classId === 'behemoth'
                    ? 'death_behemoth'
                    : u.faction === 'beast'
                      ? 'death_beast'
                      : 'death_human';
                this.sfx.playAt(dCue, ex, ez, 0.28, 56);
                if (u.team !== (this.player?.team || 'ally')) {
                  this.sfx.playAt('enemy_death', ex, ez, 0.18, 46);
                }
              }
            } else if (bld) {
              this.sfx.playAt('impact_structure', ex, ez, 0.22, 54);
            } else {
              this.sfx.playAt('hitmarker', ex, ez, 0.22, 46);
              if (u && u.faction === 'human') {
                this.sfx.playAt('grunt_human', ex, ez, 0.18, 40);
              }
            }
          }
        }
      } else if (t === 14) {
        // EV_LEVEL_UP
        if (ex != null && ez != null && typeof this.spawnParticles === 'function') {
          this.spawnParticles(ex, ey + 1.4, ez, [1.0, 0.9, 0.3], 10, 4.0, 0.5);
        }
        if (ex != null && ez != null && typeof this.addFloatingText === 'function') {
          this.addFloatingText(ex, ey + 2.6, ez, 'LEVEL UP!', '#fde047');
        }
        if (ex != null && ez != null && typeof this.sfx?.playAt === 'function') {
          this.sfx.playAt(u?.faction === 'beast' ? 'levelup_beast' : 'levelup', ex, ez, 0.26, 56);
        }
      } else if (t === 15 || t === 37) {
        // EV_SPAWN (15) / EV_RESURRECTED (37)
        if (u) {
          u.dead = false;
          u.deathAnimTimer = 0;
        }
        if (t === 37 && ex != null && ez != null && typeof this.spawnParticles === 'function') {
          this.spawnParticles(ex, ey + 1.0, ez, [0.4, 0.95, 1.0], 12, 4.5, 0.55);
        }
        if (ex != null && ez != null && typeof this.sfx?.playAt === 'function') {
          this.sfx.playAt(t === 37 ? 'arise' : 'respawn', ex, ez, 0.22, 48);
        }
      } else if (t === 34) {
        // EV_ATTACK_POUND (Behemoth ground pound)
        if (ex != null && ez != null && typeof this.spawnParticles === 'function') {
          this.spawnParticles(ex, ey + 0.3, ez, [0.78, 0.62, 0.42], 14, 7.0, 0.45);
        }
        if (ex != null && ez != null && typeof this.sfx?.playAt === 'function') {
          this.sfx.playAt('slash_behemoth', ex, ez, 0.26, 62);
          this.sfx.playAt('explosion', ex, ez, 0.22, 68);
        }
      } else if (t === 9 || t === 38) {
        // EV_MINE / EV_MINE2 (FX/SFX event — never clobber authoritative Silverback ent.anim/anim2)
        if (u && !u.drxServerAnim) {
          u.isWorking = 'mine';
          this._triggerActionAnim(u, 'mine', 0.65, 0.08);
        }
        if (ex != null && ez != null && typeof this.sfx?.playAt === 'function') {
          this.sfx.playAt('worker_mine', ex, ez, 0.14, 30);
        }
      } else if (t === 10) {
        // EV_BUILD (FX/SFX event — never clobber authoritative Silverback ent.anim/anim2)
        if (u && !u.drxServerAnim) {
          u.isWorking = 'construct';
          this._triggerActionAnim(u, 'construct', 0.65, 0.08);
        }
        if (ex != null && ez != null && typeof this.sfx?.playAt === 'function') {
          this.sfx.playAt('worker_repair', ex, ez, 0.14, 30);
        }
      } else if (t === 29 || t === 48) {
        // EV_WEAPON_FIRE / EV_BEGIN_FIRE (FX/SFX event — never clobber authoritative Silverback ent.anim/anim2)
        if (u && !u.drxServerAnim) {
          this._triggerActionAnim(u, 'ranged_fire', 0.36, 0.05);
        }
        if (ex != null && ez != null && typeof this.spawnParticles === 'function') {
          this.spawnParticles(ex, ey + 0.6, ez, [1.0, 0.82, 0.32], 4, 2.5, 0.16);
        }
        if (ex != null && ez != null && typeof this.sfx?.playAt === 'function') {
          const wCue = u?.equippedWeapon?.sfx || (u?.faction === 'beast' ? 'spit' : 'crossbow');
          this.sfx.playAt(wCue, ex, ez, 0.22, 54);
        }
      } else if (t === 2 || t === 3 || t === 51) {
        // EV_DEFLECTED (2) / EV_PARRY (3) / EV_WEAPON_DEFLECTED (51)
        if (ex != null && ez != null) {
          if (typeof this.spawnParticles === 'function') {
            this.spawnParticles(ex, ey + 0.8, ez, [1.0, 0.92, 0.45], 6, 4.0, 0.22);
          }
          if (typeof this.sfx?.playAt === 'function') {
            this.sfx.playAt('block', ex, ez, 0.20, 38);
          }
        }
      } else if (t === 30) {
        // EV_WEAPON_HIT
        if (ex != null && ez != null && typeof this.spawnParticles === 'function') {
          this.spawnParticles(ex, ey + 0.5, ez, [1.0, 0.55, 0.2], 5, 3.5, 0.22);
        }
        if (ex != null && ez != null && typeof this.sfx?.playAt === 'function') {
          this.sfx.playAt(bld ? 'impact_structure' : 'hitmarker', ex, ez, 0.20, 48);
        }
      }
    }
  }

  ensureUnitClearOfBuildings(u) {
    if (!u || u.dead || u.inCommanderSeat) return false;
    const rad = u.radius || 0.85;
    const penThreshold = rad - 0.05;
    let blocked = false;
    for (let i = 0; i < this.buildings.length; i++) {
      const b = this.buildings[i];
      if (b.hp <= 0) continue;
      if (pointToBuildingOBBDist2D(u.x, u.z, b) < penThreshold) {
        blocked = true;
        break;
      }
    }
    if (!blocked) return false;

    // 1. First perform smooth minimum-penetration OBB pushout (never teleports/zaps a player walking along a wall)
    const half = this.worldHalf || 160;
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < this.buildings.length; i++) {
        const b = this.buildings[i];
        if (b.hp <= 0) continue;
        const by = b.y || 0;
        const bParts = getBuildingOBBs(b);
        for (let pi = 0; pi < bParts.length; pi++) {
          if (bParts[pi].minY - by > 2.3) continue;
          const pushed = resolveCircleOBB2D(u.x, u.z, rad, bParts[pi]);
          if (pushed) {
            u.x = clamp(pushed.x, -half + 6, half - 6);
            u.z = clamp(pushed.z, -half + 6, half - 6);
          }
        }
      }
    }
    u.y = this.heightAt(u.x, u.z);

    let stillTrapped = false;
    for (let i = 0; i < this.buildings.length; i++) {
      const b = this.buildings[i];
      if (b.hp > 0 && pointToBuildingOBBDist2D(u.x, u.z, b) < rad - 0.15) {
        stillTrapped = true;
        break;
      }
    }
    if (!stillTrapped) return true;

    // 2. Fallback radial unstick ONLY if still deeply trapped inside overlapping buildings
    const hq = this.teams?.[u.team]?.hq || this.buildings[0] || null;
    const baseAngle = hq ? Math.atan2(u.x - hq.x, u.z - hq.z) : 0;
    const searchRadii = [2, 4, 8, 12, 16, 20, 24];
    for (const r of searchRadii) {
      for (let k = 0; k < 12; k++) {
        const ang = baseAngle + (k * Math.PI * 2) / 12;
        const cx = clamp(u.x + Math.sin(ang) * r, -half + 6, half - 6);
        const cz = clamp(u.z + Math.cos(ang) * r, -half + 6, half - 6);
        if (!isWalkableTerrain(this, cx, cz)) continue;
        if (this.nav.isPointBlockedByStatic(cx, cz, rad)) continue;
        let clear = true;
        for (let i = 0; i < this.buildings.length; i++) {
          const b = this.buildings[i];
          if (b.hp > 0 && pointToBuildingOBBDist2D(cx, cz, b) < rad) {
            clear = false;
            break;
          }
        }
        if (clear) {
          u.x = cx;
          u.z = cz;
          u.y = this.heightAt(cx, cz);
          return true;
        }
      }
    }
    return false;
  }

  applyDrxBuildings(serverBuildings = []) {
    if (!this.drxRemoteActive || !Array.isArray(serverBuildings)) return 0;
    const worldHalf = this.mapDef?.worldHalf || 160;
    const seenIds = new Set();
    const seenFlagIds = new Set();
    const formatBuildingName = (tStr, fallback) => {
      const cleaned = String(tStr || '')
        .replace(/^(human_|beast_)/, '')
        .replace(/(\d+)$/, ' $1')
        .replace(/_/g, ' ')
        .trim();
      if (!cleaned) return fallback;
      return cleaned.replace(/\b\w/g, (ch) => ch.toUpperCase());
    };
    for (const sb of serverBuildings) {
      if (!sb || sb.id == null || !Number.isFinite(sb.x) || !Number.isFinite(sb.z)) continue;
      if (Math.abs(sb.x) > worldHalf || Math.abs(sb.z) > worldHalf) continue;
      const typeStr = String(sb.typeName || '').toLowerCase();
      const faction = typeStr.startsWith('beast_')
        ? 'beast'
        : typeStr.startsWith('human_')
          ? 'human'
          : sb.team === 2
            ? 'beast'
            : 'human';
      const teamKey =
        sb.team === 1
          ? this.allyFaction === 'human'
            ? 'ally'
            : 'enemy'
          : sb.team === 2
            ? this.allyFaction === 'beast'
              ? 'ally'
              : 'enemy'
            : faction === this.allyFaction
              ? 'ally'
              : 'enemy';

      if (typeStr.includes('spawnflag')) {
        seenFlagIds.add(sb.id);
        const flagGroundY = this.heightAt(sb.x, sb.z);
        const sbFlagY = sb.y != null && Number.isFinite(Number(sb.y)) ? Number(sb.y) : NaN;
        const flagZeroPh = Number.isFinite(sbFlagY) && Math.abs(sbFlagY) < 0.02 && Math.abs(flagGroundY) > 1.2;
        const resolvedFlagY = Number.isFinite(sbFlagY) && !flagZeroPh ? sbFlagY : flagGroundY;
        let flagProp = (this.props || []).find((pr) => pr.kind === 'spawnflag' && pr.drxEntId === sb.id);
        if (!flagProp) {
          flagProp = (this.props || []).find(
            (pr) => pr.kind === 'spawnflag' && !pr.drxEntId && Math.hypot(pr.x - sb.x, pr.z - sb.z) < 6.0
          );
        }
        if (!flagProp) {
          flagProp = {
            kind: 'spawnflag',
            drxEntId: sb.id,
            x: sb.x,
            y: resolvedFlagY,
            z: sb.z,
            yaw: Number.isFinite(Number(sb.yaw)) ? Number(sb.yaw) : 0,
            scale: 1.0,
            team: sb.team === 0 ? 'neutral' : teamKey,
          };
          if (!Array.isArray(this.props)) this.props = [];
          this.props.push(flagProp);
        } else {
          flagProp.drxEntId = sb.id;
          flagProp.x = sb.x;
          flagProp.z = sb.z;
          flagProp.y = resolvedFlagY;
          flagProp.team = sb.team === 0 ? 'neutral' : teamKey;
        }
        continue;
      }

      const hp = sb.hp !== undefined ? Number(sb.hp) : sb.health !== undefined ? Number(sb.health) : 2000;
      const maxHp = sb.maxHp !== undefined ? Number(sb.maxHp) : sb.full_health !== undefined ? Number(sb.full_health) : Math.max(2000, hp);

      // Update HQ Stronghold / Lair health & Tier 2/3 visual upgrade if this is the team HQ (not sub_lair)
      if ((typeStr.includes('stronghold') || typeStr.includes('lair')) && !typeStr.includes('sub_lair') && !typeStr.includes('sublair')) {
        const hq = this.buildings.find((b) => b.isHQ && b.team === teamKey);
        if (this.teams?.[teamKey]) {
          if (typeStr.endsWith('3')) this.teams[teamKey].tier = Math.max(this.teams[teamKey].tier || 1, 3);
          else if (typeStr.endsWith('2')) this.teams[teamKey].tier = Math.max(this.teams[teamKey].tier || 1, 2);
        }
        if (hq) {
          hq.drxEntId = sb.id;
          hq.hp = clamp(hp, 0, Math.max(1, maxHp));
          hq.maxHp = Math.max(1, maxHp);
          hq.x = sb.x;
          hq.z = sb.z;
          const hr = (hq.radius || 7.5) * 0.6;
          const hqGroundY = this.heightAt(sb.x, sb.z);
          const sbHqY = sb.y != null && Number.isFinite(Number(sb.y)) ? Number(sb.y) : NaN;
          const hqZeroPh = Number.isFinite(sbHqY) && Math.abs(sbHqY) < 0.02 && Math.abs(hqGroundY) > 1.2;
          const hasAuthHqY = Number.isFinite(sbHqY) && !hqZeroPh;
          hq.y =
            hasAuthHqY
              ? sbHqY
              : Math.min(
                  hqGroundY,
                  this.heightAt(sb.x + hr, sb.z),
                  this.heightAt(sb.x - hr, sb.z),
                  this.heightAt(sb.x, sb.z + hr),
                  this.heightAt(sb.x, sb.z - hr)
                ) - 0.25;
          hq.hasServerY = hasAuthHqY;
          if (Number.isFinite(Number(sb.yaw))) hq.yaw = Number(sb.yaw);
        }
        continue;
      }

      seenIds.add(sb.id);
      const mapped = PREBUILT_MAP[typeStr] || null;
      const bList = FACTIONS[faction]?.buildings || [];
      let bDef = mapped
        ? bList.find((d) => d.id === mapped.defId)
        : bList.find((d) => typeStr.includes(d.id));
      if (!bDef) {
        if (typeStr.includes('tower')) bDef = bList.find((d) => d.id === 'tower');
        else if (typeStr.includes('spire')) bDef = bList.find((d) => d.id === 'spire');
        else if (typeStr.includes('shrine') || typeStr.includes('monastery')) bDef = bList.find((d) => d.id === 'sanctuary' || d.id === 'lab');
        else if (typeStr.includes('factory')) bDef = bList.find((d) => d.id === 'siege' || d.id === 'armory');
        else if (typeStr.includes('sub_lair') || typeStr.includes('sublair')) bDef = bList.find((d) => d.id === 'sublair' || d.id === 'nexus' || d.id === 'outpost');
        bDef = bDef || bList[0];
      }
      if (!bDef) continue;
      const displayName = mapped?.name || formatBuildingName(typeStr, bDef.name);
      const meshKey = mapped?.meshKey || bDef.meshKey || bDef.id;
      const defId = mapped?.defId || bDef.id;
      const radius = mapped?.radius || bDef.radius || 3.4;

      const bAnim = Number(sb.anim || 0);
      const bFlags = Number(sb.flags || 0);
      const isConstructAnim = (bAnim >= 112 && bAnim <= 115) || bAnim === 66 || bAnim === 126;
      const isConstructFlag = (bFlags & 0x04) !== 0;
      const safeMaxHp = Math.max(1, maxHp);
      const clampedHp = clamp(hp, 0, safeMaxHp);
      const hpRatio = clamp(clampedHp / safeMaxHp, 0.0, 1.0);
      const bTime = bDef.buildTime || 12;

      let existing = this.buildings.find((b) => b.isRemoteBuilding && b.drxEntId === sb.id);
      if (!existing) {
        const pendingMatch = this.buildings.find(
          (b) =>
            b.isDrxPending &&
            !b.drxEntId &&
            b.team === teamKey &&
            b.defId === defId &&
            Math.hypot(b.x - sb.x, b.z - sb.z) <= 8.0
        );
        if (pendingMatch) {
          pendingMatch.isRemoteBuilding = true;
          pendingMatch.drxEntId = sb.id;
          pendingMatch.isDrxPending = false;
          existing = pendingMatch;
        }
      }
      const bGroundY = this.heightAt(sb.x, sb.z);
      const sbBldgY = sb.y != null && Number.isFinite(Number(sb.y)) ? Number(sb.y) : NaN;
      const bZeroPh = Number.isFinite(sbBldgY) && Math.abs(sbBldgY) < 0.02 && Math.abs(bGroundY) > 1.2;
      const hasAuthBldgY = Number.isFinite(sbBldgY) && !bZeroPh;
      const resolvedBldgY = (rad) =>
        hasAuthBldgY
          ? sbBldgY
          : Math.min(
              bGroundY,
              this.heightAt(sb.x + rad * 0.6, sb.z),
              this.heightAt(sb.x - rad * 0.6, sb.z),
              this.heightAt(sb.x, sb.z + rad * 0.6),
              this.heightAt(sb.x, sb.z - rad * 0.6)
            ) - 0.25;
      if (!existing) {
        const isBuilt = !isConstructAnim && !isConstructFlag && hpRatio >= 0.99;
        existing = {
          id: this.nextEntityId++,
          drxEntId: sb.id,
          isRemoteBuilding: true,
          team: teamKey,
          faction,
          defId,
          name: displayName,
          meshKey,
          x: sb.x,
          y: resolvedBldgY(radius),
          hasServerY: hasAuthBldgY,
          z: sb.z,
          yaw: Number.isFinite(Number(sb.yaw)) ? Number(sb.yaw) : 0,
          scale: 1.0,
          radius,
          hp: clampedHp,
          maxHp: safeMaxHp,
          built: isBuilt,
          buildProgress: isBuilt ? bTime : hpRatio * bTime,
          buildTime: bTime,
          isHQ: false,
          isSpawn: Boolean(mapped?.isSpawn ?? bDef.isSpawn),
          isDropoff: Boolean(mapped?.isDropoff ?? bDef.isDropoff),
          isTower: Boolean(mapped?.isTower ?? bDef.isTower),
          attackRange: mapped?.attackRange || bDef.attackRange || 0,
          attackDamage: mapped?.attackDamage || bDef.attackDamage || 0,
          attackCooldown: mapped?.attackCooldown || bDef.attackCooldown || 0.8,
          fireTimer: 0,
          hitFlash: 0,
        };
        this.buildings.push(existing);
      } else {
        existing.team = teamKey;
        existing.faction = faction;
        existing.name = displayName;
        existing.meshKey = meshKey;
        existing.x = sb.x;
        existing.z = sb.z;
        existing.y = resolvedBldgY(existing.radius || 3.4);
        existing.hasServerY = hasAuthBldgY;
        if (clampedHp < existing.hp) existing.hitFlash = 0.2;
        else if (clampedHp > existing.hp && !existing.built && typeof this.spawnParticles === 'function') {
          this.spawnParticles(sb.x, existing.y + 1.6, sb.z, [0.95, 0.85, 0.4], 3, 2.5, 0.22);
        }
        existing.hp = clampedHp;
        existing.maxHp = safeMaxHp;
        if (isConstructAnim || isConstructFlag) {
          existing.built = false;
        } else if (hpRatio >= 0.99) {
          existing.built = true;
        }
        existing.buildProgress = existing.built ? existing.buildTime : hpRatio * existing.buildTime;
      }
    }
    this.buildings = this.buildings.filter((b) => {
      if (b.isHQ) return true;
      if (b.isRemoteBuilding && seenIds.has(b.drxEntId)) return true;
      if (b.isDrxPending && (this.time || 0) <= (b.drxPendingUntil || 0)) return true;
      if (b.isRemoteBuilding && b.hp < b.maxHp * 0.45) {
        if (typeof this.sfx?.playAt === 'function') {
          this.sfx.playAt('building_collapse', b.x, b.z, 0.28, 72);
        }
        if (typeof this.spawnParticles === 'function') {
          this.spawnParticles(b.x, b.y + 2.5, b.z, [0.95, 0.65, 0.25], 14, 6.0, 0.6);
        }
      }
      return false;
    });
    if (this.player && !this.player.dead) {
      this.ensureUnitClearOfBuildings(this.player);
    }
    return seenIds.size;
  }

  applyNetSnapshot(peerIdOrSnap, maybeSnap = null) {
    const snap =
      typeof peerIdOrSnap === 'object' && peerIdOrSnap !== null ? peerIdOrSnap : maybeSnap;
    const peerId =
      typeof peerIdOrSnap === 'string'
        ? peerIdOrSnap
        : snap && typeof snap.peerId === 'string'
          ? snap.peerId
          : null;
    if (!peerId || !snap || typeof snap !== 'object') return null;
    let peerUnit = this.remotePeers.get(peerId);
    const peerTeam =
      this.gameMode === 'duel'
        ? 'enemy'
        : snap.faction && snap.faction !== this.allyFaction
          ? 'enemy'
          : snap.team === 'ally'
            ? 'ally'
            : 'enemy';
    const peerFaction =
      snap.faction === 'beast' || snap.faction === 'human'
        ? snap.faction
        : this.teams[peerTeam].faction;
    const isWorkerSnap = snap.classId === 'worker';
    const validClass = isWorkerSnap
      ? 'worker'
      : FACTIONS[peerFaction].units.find((c) => c.id === snap.classId)?.id ||
        FACTIONS[peerFaction].units[0].id;

    const isNewPeerUnit = !peerUnit;
    if (!peerUnit) {
      // Spawn a dedicated remote worker/warrior (or reuse matching offline slot)
      peerUnit = !this.drxRemoteActive
        ? this.units.find((u) => u.team === peerTeam && !u.isWorker && !u.isPlayer && !u.isRemotePeer)
        : null;
      if (!peerUnit) {
        peerUnit = isWorkerSnap
          ? this.spawnWorker(peerTeam, false)
          : this.spawnWarrior(peerTeam, validClass, false);
      }
      peerUnit.isRemotePeer = true;
      peerUnit.peerId = peerId;
      peerUnit.remotePeerId = peerId;
      peerUnit.duelSpectating = false;
      this.remotePeers.set(peerId, peerUnit);
    }

    if (isWorkerSnap) {
      peerUnit.isWorker = true;
      peerUnit.faction = peerFaction;
      peerUnit.classId = 'worker';
      peerUnit.rigKey = 'worker';
      peerUnit.meshKey = peerFaction === 'human' ? 'human_worker' : 'beast_worker';
      peerUnit.name = FACTIONS[peerFaction].workerName || 'Worker';
      peerUnit.scale = 0.88;
      peerUnit.drxScale = 1.0;
      peerUnit.radius = 0.85;
    } else if (peerUnit.classId !== validClass) {
      const def = FACTIONS[peerFaction].units.find((c) => c.id === validClass) || FACTIONS[peerFaction].units[0];
      peerUnit.isWorker = false;
      peerUnit.faction = peerFaction;
      peerUnit.def = def;
      peerUnit.classId = def.id;
      peerUnit.rigKey = def.isSiege ? null : def.rigKey;
      peerUnit.meshKey = def.id;
      peerUnit.name = def.name;
      peerUnit.scale = def.scale;
      peerUnit.drxScale = def.drxScale || 1.0;
      peerUnit.radius = def.radius;
    }
    if (snap.weaponId && WEAPON_DEFS[snap.weaponId]) {
      peerUnit.equippedWeapon = WEAPON_DEFS[snap.weaponId];
      peerUnit.maxAmmo = peerUnit.equippedWeapon.maxAmmo || peerUnit.equippedWeapon.ammoMax || 100;
    }

    const lim = this.worldHalf || 160;
    const tx = clamp(Number(snap.x) || 0, -lim, lim);
    const tz = clamp(Number(snap.z) || 0, -lim, lim);
    const ty = Number.isFinite(Number(snap.y)) ? clamp(Number(snap.y), -60, 200) : this.heightAt(tx, tz);
    peerUnit.netTargetX = tx;
    peerUnit.netTargetY = ty;
    peerUnit.netTargetZ = tz;
    peerUnit.netTargetYaw = Number(snap.yaw) || 0;
    if (Math.hypot(peerUnit.x - tx, peerUnit.z - tz) > 12.0) {
      peerUnit.x = tx;
      peerUnit.y = ty;
      peerUnit.z = tz;
      peerUnit.yaw = peerUnit.netTargetYaw;
    }
    peerUnit.pitch = clamp(Number(snap.pitch) || 0, -1.5, 1.5);
    peerUnit.maxHp = clamp(Number(snap.maxHp) || peerUnit.maxHp || 1000, 1, 50000);
    peerUnit.hp = clamp(Number(snap.hp) ?? peerUnit.hp, 0, peerUnit.maxHp);
    const wasDeadSnap = Boolean(peerUnit.dead);
    peerUnit.dead = Boolean(snap.dead || peerUnit.hp <= 0);
    // Official game64.so SV_GenerateCorpse (0x1b22a0): server frees the dead client entity (<128) and
    // spawns a brand-new corpse entity (>=128) with health=0, animState=71..75/118, freeTime=+20s.
    // Initialize deathAnimTimer & reset animTime=0 so CL_PoseGenericModel plays & holds death_generic!
    if (peerUnit.dead) {
      const isLiveDrxCorpse = Boolean(this.drxRemoteActive && !this.isNativeDemo);
      if (isNewPeerUnit || !wasDeadSnap || this._drxSnapImmediate) {
        peerUnit.drxIsServerCorpse = isLiveDrxCorpse || Boolean(this.isNativeDemo);
        peerUnit.deathAnimTimer = (isLiveDrxCorpse || this.isNativeDemo) ? 20.0 : 1.45;
        peerUnit.animState = 'death';
        peerUnit.animClip = 'death';
        peerUnit.prevAnimClip = 'death';
        peerUnit.animTime = (this._drxSnapImmediate || (this.isNativeDemo && isNewPeerUnit))
          ? (typeof snap.animAge === 'number' ? snap.animAge : 5.0)
          : 0;
        peerUnit.animBlend = 1.0;
        peerUnit.activeSwing = null;
        if (isLiveDrxCorpse) {
          if (typeof this._spawnBloodSplatter === 'function') {
            this._spawnBloodSplatter(tx, ty + 1.0, tz, 7);
          }
          if (typeof this.sfx?.playAt === 'function') {
            const dCue =
              peerUnit.classId === 'behemoth'
                ? 'death_behemoth'
                : peerUnit.faction === 'beast'
                  ? 'death_beast'
                  : 'death_human';
            this.sfx.playAt(dCue, tx, tz, 0.28, 56);
          }
        }
      } else if (peerUnit.drxIsServerCorpse) {
        peerUnit.deathAnimTimer = Math.max(peerUnit.deathAnimTimer || 0, 1.0);
      }
    } else if (wasDeadSnap) {
      peerUnit.drxIsServerCorpse = false;
      peerUnit.deathAnimTimer = 0;
    }
    peerUnit.blocking = Boolean(snap.blocking);
    peerUnit.sprinting = Boolean(snap.sprinting);
    peerUnit.isMoving = Boolean(snap.isMoving);
    peerUnit.activeSlot = clamp(Number(snap.activeSlot) || 1, 1, 5);
    return peerUnit;
  }

  removeRemotePeer(peerId) {
    const peerUnit = this.remotePeers.get(peerId);
    if (peerUnit) {
      peerUnit.isRemotePeer = false;
      peerUnit.peerId = null;
      this.remotePeers.delete(peerId);
    }
  }

  applyNetEvent(peerIdOrEv, maybeEv = null) {
    const ev =
      typeof peerIdOrEv === 'object' && peerIdOrEv !== null ? peerIdOrEv : maybeEv;
    const peerId =
      typeof peerIdOrEv === 'string'
        ? peerIdOrEv
        : ev && typeof ev.peerId === 'string'
          ? ev.peerId
          : null;
    if (!peerId || !ev || typeof ev !== 'object') return false;
    const peerUnit = this.remotePeers.get(peerId);
    if (!peerUnit || peerUnit.dead) return false;
    const kind = ev.kind || ev.action;
    if (kind === 'melee') {
      return this.swingMelee(peerUnit, { timed: true });
    }
    if (kind === 'ranged') {
      if (ev.weaponId && WEAPON_DEFS[ev.weaponId]) {
        peerUnit.equippedWeapon = WEAPON_DEFS[ev.weaponId];
      }
      const dx = clamp(Number(ev.dx) || 0, -1, 1);
      const dy = clamp(Number(ev.dy) || 0, -1, 1);
      const dz = clamp(Number(ev.dz) || 0, -1, 1);
      return this.fireRanged(peerUnit, dx, dy, dz);
    }
    if (kind === 'leap') {
      return this.triggerLeap(peerUnit, clamp(Number(ev.dx) || 0, -1, 1), clamp(Number(ev.dz) || 0, -1, 1));
    }
    if (kind === 'jump') {
      return this.triggerUnitJump(peerUnit, clamp(Number(ev.dx) || 0, -1, 1), clamp(Number(ev.dz) || 0, -1, 1));
    }
    if (kind === 'interrupt') {
      return this.triggerInterrupt(peerUnit);
    }
    if (kind === 'block') {
      peerUnit.blocking = true;
      return true;
    }
    return false;
  }

  // --- MAIN SIMULATION TICK ---
  update(dt) {
    if (this.matchOver && !this.endgameDuel?.active) return;
    if (this.demoPaused && this.drxRemoteActive) return;
    this.time += dt;
    if (this.hitmarkerTimer > 0) this.hitmarkerTimer -= dt;
    if (this.player && (this.player._drxVisErrX || this.player._drxVisErrY || this.player._drxVisErrZ)) {
      const visDecay = Math.exp(-8.0 * dt);
      this.player._drxVisErrX = (this.player._drxVisErrX || 0) * visDecay;
      this.player._drxVisErrY = (this.player._drxVisErrY || 0) * visDecay;
      this.player._drxVisErrZ = (this.player._drxVisErrZ || 0) * visDecay;
      if (Math.abs(this.player._drxVisErrX) < 1e-4) this.player._drxVisErrX = 0;
      if (Math.abs(this.player._drxVisErrY) < 1e-4) this.player._drxVisErrY = 0;
      if (Math.abs(this.player._drxVisErrZ) < 1e-4) this.player._drxVisErrZ = 0;
    }
    const inDuel = Boolean(this.duelState?.active || this.endgameDuel?.active);
    if (inDuel) {
      this._stepDuelArena(dt);
    }

    // 1. Commander mana regeneration, HQ Tier research timer & 10s worker training queue
    for (const key of ['ally', 'enemy']) {
      const t = this.teams[key];
      t.mana = Math.min(t.maxMana, t.mana + 3.0 * dt);
      if (t.hqUpgrade && t.hq && t.hq.hp > 0) {
        t.hqUpgrade.remaining -= dt;
        if (t.hqUpgrade.remaining <= 0) {
          this._completeHqTierUpgrade(key, t.hqUpgrade.targetTier);
        }
      }
      if (Array.isArray(t.workerQueue) && t.workerQueue.length > 0 && t.hq && t.hq.hp > 0) {
        t.workerQueue[0].remaining -= dt;
        if (t.workerQueue[0].remaining <= 0) {
          t.workerQueue.shift();
          const wkCfg = ECONOMY_PARAMS.worker;
          const existingWorkers = this.units.filter((u) => u.team === key && u.isWorker).length;
          if (existingWorkers < (wkCfg.maxPopulation || 10)) {
            this.spawnWorker(key);
            if (key === 'ally') {
              this.pushEvent(`${FACTIONS[t.faction].workerName} ready!`, 'ally');
            }
          } else {
            t.redstone += wkCfg.costStone || 0;
            t.gold += wkCfg.costGold || 0;
          }
        }
      }
    }

    // 2. Demo Packs countdown & 6,000-dmg structural detonation!
    for (let i = this.demoCharges.length - 1; i >= 0; i--) {
      const dc = this.demoCharges[i];
      dc.fuse -= dt;
      dc.beepTimer -= dt;
      if (dc.beepTimer <= 0 && dc.fuse > 0.15) {
        dc.beepTimer = Math.max(0.14, dc.fuse * 0.25);
        if (typeof this.sfx.playAt === 'function') {
          this.sfx.playAt('beep', dc.x, dc.z, 0.2, 46);
        } else if (dist2D(dc.x, dc.z, this.player?.x || 0, this.player?.z || 0) < 42) {
          this.sfx.play('beep', 0.16);
        }
      }
      if (dc.fuse <= 0) {
        const planter = this.units.find((u) => u.id === dc.ownerId);
        if (typeof this.sfx.playAt === 'function') {
          this.sfx.playAt('demopack_explosion', dc.x, dc.z, 0.38, 96);
        } else {
          this.sfx.play('explosion', 0.34);
        }
        this._spawnExplosionFx(dc.x, dc.y + 0.9, dc.z, dc.radius, [1.0, 0.45, 0.12], false);
        this.aoeZones.push({
          x: dc.x,
          y: dc.y,
          z: dc.z,
          radius: dc.radius,
          color: [1.0, 0.38, 0.12],
          life: 0.9,
          maxLife: 0.9,
        });
        for (const b of this.buildings) {
          if (b.hp > 0 && b.team !== dc.team) {
            const bObb = getBuildingOBB(b);
            if (
              dist2D(dc.x, dc.z, b.x, b.z) <= dc.radius + b.radius ||
              pointToOBBSignedDist2D(dc.x, dc.z, bObb) <= dc.radius
            ) {
              this._damageBuilding(b, dc.bldgDamage, planter);
            }
          }
        }
        for (const u of this.units) {
          if (
            !u.dead &&
            !u.inCommanderSeat &&
            u.team !== dc.team &&
            dist2D(dc.x, dc.z, u.x, u.z) <= dc.radius + u.radius
          ) {
            this._damageUnit(u, dc.unitDamage, planter, false);
          }
        }
        this.demoCharges.splice(i, 1);
      }
    }

    // 2b. Tactical Deployables & Thrown Ballistic Items (Immobilizer, Disruptor, Entropy Snare, Landmine, Motion Sensor, Fire Ward)
    for (let i = this.deployables.length - 1; i >= 0; i--) {
      const dep = this.deployables[i];
      dep.life -= dt;
      if (dep.armTimer > 0) dep.armTimer = Math.max(0, dep.armTimer - dt);
      if (dep.life <= 0) {
        const tIdx = Array.isArray(this.thrownItems) ? this.thrownItems.indexOf(dep) : -1;
        if (tIdx >= 0) this.thrownItems.splice(tIdx, 1);
        this.deployables.splice(i, 1);
        continue;
      }

      // Authentic 3D Thrown Item Ballistics & Fuse Countdown (decoupled from inFlight so resting disruptor still detonates!)
      if (dep.isThrown) {
        dep.fuseTimer = (dep.fuseTimer ?? 3.0) - dt;
        const detonateThrownNonDisruptor = () => {
          const owner = this.units.find((u) => u.id === dep.ownerId);
          if (dep.kind === 'mana_stone') {
            if (!Array.isArray(this.goodieBags)) this.goodieBags = [];
            this.goodieBags.push({
              id: `manashard_${Date.now()}_${Math.floor(Math.random() * 1e6)}`,
              x: dep.x,
              y: this.heightAt(dep.x, dep.z),
              z: dep.z,
              team: dep.team,
              dropperId: null,
              isManaShard: true,
              manaGain: dep.manaRestore || 75,
              gold: 0,
              ammo: 0,
              life: 30.0,
              ttl: 30.0,
            });
            this.aoeZones.push({
              x: dep.x,
              y: dep.y,
              z: dep.z,
              radius: dep.radius || 5.75,
              color: [0.68, 0.36, 1.0],
              life: 0.75,
              maxLife: 0.75,
            });
            this.addFloatingText(dep.x, dep.y + 1.8, dep.z, 'MANA SHARDS!', '#a855f7');
            if (typeof this.sfx.playAt === 'function') this.sfx.playAt('mana_kit', dep.x, dep.z, 0.22, 42);
          } else {
            const fxCol = dep.kind === 'beast_snare' ? [0.68, 0.36, 1.0] : [0.35, 0.85, 1.0];
            this.aoeZones.push({
              x: dep.x,
              y: dep.y,
              z: dep.z,
              radius: dep.radius,
              color: fxCol,
              life: 0.85,
              maxLife: 0.85,
            });
            for (const foe of this.units) {
              if (foe.dead || foe.inCommanderSeat || foe.team === dep.team) continue;
              const hbox = getUnitHitbox3D(foe);
              const d3 = hbox
                ? Math.hypot(
                    Math.max(0, pointToOBBSignedDist2D(dep.x, dep.z, hbox)),
                    Math.max(0, dep.y < hbox.minY ? hbox.minY - dep.y : dep.y > hbox.maxY ? dep.y - hbox.maxY : 0)
                  )
                : dist2D(dep.x, dep.z, foe.x, foe.z);
              if (d3 <= dep.radius + (hbox ? 0.1 : foe.radius)) {
                foe.immobilizedTimer = Math.max(foe.immobilizedTimer || 0, dep.slowDuration || 4.5);
                foe.immobilizedKind = dep.kind;
                if (dep.unitDamage > 0) this._damageUnit(foe, dep.unitDamage, owner, false);
              }
            }
            if (typeof this.sfx.playAt === 'function') this.sfx.playAt('explosion', dep.x, dep.z, 0.24, 52);
          }
          const tIdx = Array.isArray(this.thrownItems) ? this.thrownItems.indexOf(dep) : -1;
          if (tIdx >= 0) this.thrownItems.splice(tIdx, 1);
          this.deployables.splice(i, 1);
        };

        if (dep.inFlight) {
          dep.prevX = dep.x;
          dep.prevY = dep.y;
          dep.prevZ = dep.z;
          dep.vy -= (dep.gravity || 16.2) * dt;
          dep.x = clamp(dep.x + dep.vx * dt, -this.worldHalf + 4, this.worldHalf - 4);
          dep.y += dep.vy * dt;
          dep.z = clamp(dep.z + dep.vz * dt, -this.worldHalf + 4, this.worldHalf - 4);

          // Building collision: honor hitBuilding === 'die' (mana_stone) vs 'bounce'
          let detonatedOnBld = false;
          for (const b of this.buildings) {
            if (b.hp <= 0) continue;
            const hitB = intersectSegmentBuildingOBBs3D(dep.prevX, dep.prevY, dep.prevZ, dep.x, dep.y, dep.z, b, 0.25);
            if (hitB) {
              if (dep.hitBuilding === 'die' && dep.kind !== 'disruptor') {
                detonateThrownNonDisruptor();
                detonatedOnBld = true;
              } else {
                const bCoeff = dep.bounce || 0.65;
                dep.x = dep.prevX;
                dep.z = dep.prevZ;
                dep.vx = -dep.vx * bCoeff;
                dep.vz = -dep.vz * bCoeff;
                dep.bounceCount = (dep.bounceCount || 0) + 1;
              }
              break;
            }
          }
          if (detonatedOnBld) continue;

          // Bounce off solid props (trees, rocks, fences, walls)
          if (this.nav && typeof this.nav.forEachNearbyPropOBB === 'function') {
            let bouncedProp = false;
            this.nav.forEachNearbyPropOBB(dep.x, dep.z, 1.5, (prObb) => {
              if (bouncedProp) return;
              const hitPr = intersectSegmentOBB3D(dep.prevX, dep.prevY, dep.prevZ, dep.x, dep.y, dep.z, prObb, 0.18);
              if (hitPr) {
                const bCoeff = dep.bounce || 0.65;
                dep.x = dep.prevX;
                dep.z = dep.prevZ;
                dep.vx = -dep.vx * bCoeff;
                dep.vz = -dep.vz * bCoeff;
                dep.bounceCount = (dep.bounceCount || 0) + 1;
                bouncedProp = true;
              }
            });
          }

          // Unit collision: honor hitUnit = "die" (beast_snare, mana_stone) vs "bounce" (disruptor, imobilizer)
          let detonatedOnUnit = false;
          for (const foe of this.units) {
            if (foe.dead || foe.inCommanderSeat || foe.team === dep.team) continue;
            const hbox = getUnitHitbox3D(foe);
            const hit3d = hbox ? intersectSegmentOBB3D(dep.prevX, dep.prevY, dep.prevZ, dep.x, dep.y, dep.z, hbox, 0.28) : null;
            if (hit3d) {
              if (dep.hitUnit === 'die' && dep.kind !== 'disruptor') {
                detonateThrownNonDisruptor();
                detonatedOnUnit = true;
              } else {
                const bCoeff = dep.bounce || 0.65;
                dep.vx = -dep.vx * bCoeff;
                dep.vz = -dep.vz * bCoeff;
                dep.bounceCount = (dep.bounceCount || 0) + 1;
              }
              break;
            }
          }
          if (detonatedOnUnit) continue;

          // Terrain collision
          const gy = this.heightAt(dep.x, dep.z);
          if (dep.y <= gy) {
            dep.y = gy;
            if (dep.hitWorld === 'die') {
              dep.inFlight = false;
              dep.vx = 0;
              dep.vy = 0;
              dep.vz = 0;
              dep.armTimer = 0;
              detonateThrownNonDisruptor();
              continue;
            } else {
              const bCoeff = dep.bounce || 0.65;
              dep.bounceCount = (dep.bounceCount || 0) + 1;
              dep.vy = Math.abs(dep.vy) * bCoeff;
              dep.vx *= bCoeff;
              dep.vz *= bCoeff;
              if (Math.hypot(dep.vx, dep.vy, dep.vz) < 1.35) {
                dep.inFlight = false;
                dep.vx = 0;
                dep.vy = 0;
                dep.vz = 0;
              }
            }
          }
        }

        // Fuse expiration detonation ALWAYS ticks for thrown items (even after coming to rest on terrain!)
        if (dep.fuseTimer <= 0) {
          const owner = this.units.find((u) => u.id === dep.ownerId);
          if (dep.kind === 'disruptor') {
            const rad = dep.radius || 5.75;
            this._spawnExplosionFx(dep.x, dep.y + 0.7, dep.z, rad * 0.7, [0.38, 0.88, 1.0], true);
            this.aoeZones.push({
              x: dep.x,
              y: dep.y,
              z: dep.z,
              radius: rad,
              color: [0.38, 0.88, 1.0],
              life: 0.9,
              maxLife: 0.9,
            });
            for (const foe of this.units) {
              if (foe.dead || foe.inCommanderSeat || foe.team === dep.team) continue;
              if (dist2D(dep.x, dep.z, foe.x, foe.z) <= rad + foe.radius) {
                foe.disruptedTimer = Math.max(foe.disruptedTimer || 0, dep.disruptDuration || 6.0);
                foe.mana = Math.max(0, (foe.mana || 0) - (dep.manaDrain || 85));
                foe.stamina = Math.max(0, (foe.stamina || 0) - (dep.staminaDrain || 55));
                if (dep.slowDuration > 0) {
                  foe.slowTimer = Math.max(foe.slowTimer || 0, dep.slowDuration);
                }
                if (dep.unitDamage > 0 && (!dep._hitUnitIds || !dep._hitUnitIds.has(foe.id))) {
                  this._damageUnit(foe, dep.unitDamage, owner, false, { isSplash: true });
                  if (dep._hitUnitIds) dep._hitUnitIds.add(foe.id);
                }
              }
            }
            for (const b of this.buildings) {
              if (b.hp <= 0 || b.team === dep.team) continue;
              if (dist2D(dep.x, dep.z, b.x, b.z) <= rad + b.radius) {
                b.disruptedTimer = Math.max(b.disruptedTimer || 0, 6.0);
                if (dep.bldgDamage > 0) this._damageBuilding(b, dep.bldgDamage, owner);
              }
            }
            for (let j = this.deployables.length - 1; j >= 0; j--) {
              if (j === i) continue;
              const other = this.deployables[j];
              if (other && other.team !== dep.team && dist2D(dep.x, dep.z, other.x, other.z) <= rad) {
                other.life = 0;
              }
            }
            if (Array.isArray(this.demoCharges)) {
              for (let j = this.demoCharges.length - 1; j >= 0; j--) {
                const dc = this.demoCharges[j];
                if (dc && dc.team !== dep.team && dist2D(dep.x, dep.z, dc.x, dc.z) <= rad) {
                  this.demoCharges.splice(j, 1);
                }
              }
            }
            const tIdx = Array.isArray(this.thrownItems) ? this.thrownItems.indexOf(dep) : -1;
            if (tIdx >= 0) this.thrownItems.splice(tIdx, 1);
            this.deployables.splice(i, 1);
            continue;
          } else {
            detonateThrownNonDisruptor();
            continue;
          }
        }
        // Thrown items must NEVER fall through to stationary proximity-mine trigger logic
        continue;
      }

      if (dep.armTimer > 0) continue;

      if (dep.isRemoteDeployable || dep.kind === 'goodiebag' || dep.kind === 'relocater_beacon') {
        continue;
      }

      if (dep.kind === 'motion_sensor') {
        dep.pulseTimer = (dep.pulseTimer || 0) - dt;
        if (dep.pulseTimer <= 0) {
          dep.pulseTimer = 2.0;
          const sensorRad = dep.radius || 45.0;
          for (const foe of this.units) {
            if (foe.dead || foe.inCommanderSeat || foe.team === dep.team) continue;
            if (dist2D(dep.x, dep.z, foe.x, foe.z) <= sensorRad) {
              foe.revealedBySensor = Math.max(foe.revealedBySensor || 0, 2.5);
              if ((foe.camoTimer || 0) > 0) foe.camoTimer = 0;
            }
          }
        }
        continue;
      }

      const trigRad = Math.min(3.4, dep.radius * 0.72);
      const victim = this.units.find(
        (u) =>
          !u.dead &&
          !u.inCommanderSeat &&
          u.team !== dep.team &&
          dist2D(dep.x, dep.z, u.x, u.z) <= trigRad + u.radius
      );
      if (victim) {
        const owner = this.units.find((u) => u.id === dep.ownerId);
        const isFire = dep.kind === 'beast_fire_trap';
        const isSnare = dep.kind === 'beast_snare' || dep.kind === 'imobilizer';
        const fxCol =
          dep.kind === 'imobilizer'
            ? [0.35, 0.85, 1.0]
            : isSnare
              ? [0.68, 0.36, 1.0]
              : isFire
                ? [1.0, 0.56, 0.14]
                : [1.0, 0.72, 0.24];
        this._spawnExplosionFx(dep.x, dep.y + 0.6, dep.z, Math.max(2.2, dep.radius * 0.75), fxCol, isSnare);
        this.aoeZones.push({
          x: dep.x,
          y: dep.y,
          z: dep.z,
          radius: dep.radius,
          color: fxCol,
          life: 0.75,
          maxLife: 0.75,
        });
        if (typeof this.sfx.playAt === 'function') {
          this.sfx.playAt('explosion', dep.x, dep.z, 0.28, 64);
        }
        for (const u of this.units) {
          if (u.dead || u.inCommanderSeat || u.team === dep.team) continue;
          if (dist2D(dep.x, dep.z, u.x, u.z) <= dep.radius + u.radius) {
            if (dep.slowDuration > 0) {
              u.slowTimer = Math.max(u.slowTimer || 0, dep.slowDuration);
              if (isSnare) {
                u.immobilizedTimer = Math.max(u.immobilizedTimer || 0, dep.slowDuration);
              }
            }
            if (dep.unitDamage > 0) this._damageUnit(u, dep.unitDamage, owner, false, { isSplash: true });
          }
        }
        if (dep.bldgDamage > 0) {
          for (const b of this.buildings) {
            if (b.hp <= 0 || b.team === dep.team) continue;
            if (dist2D(dep.x, dep.z, b.x, b.z) <= dep.radius + b.radius) {
              this._damageBuilding(b, dep.bldgDamage, owner);
            }
          }
        }
        const tIdx = Array.isArray(this.thrownItems) ? this.thrownItems.indexOf(dep) : -1;
        if (tIdx >= 0) this.thrownItems.splice(tIdx, 1);
        this.deployables.splice(i, 1);
      }
    }

    // 3. Buildings & Automated Defense Towers
    for (const b of this.buildings) {
      if (b.hp <= 0) continue;
      if (b.hitFlash > 0) b.hitFlash -= dt;
      if ((b.corrodedTimer || 0) > 0) b.corrodedTimer = Math.max(0, b.corrodedTimer - dt);
      if ((b.disruptedTimer || 0) > 0) b.disruptedTimer = Math.max(0, b.disruptedTimer - dt);
      if (!b.built) {
        continue;
      }
      // Disrupted buildings (human_disruptor) cannot heal or fire automated defense turrets
      if ((b.disruptedTimer || 0) > 0) {
        continue;
      }
      // Healing Spire (beast_entropy_spire) structure healing aura (forcedScanRange 38.5m)
      if (!inDuel && !this.drxRemoteActive && b.meshKey === 'entropy_spire') {
        b._healAuraTimer = (b._healAuraTimer || 0) - dt;
        if (b._healAuraTimer <= 0) {
          b._healAuraTimer = 0.5;
          const healRange = b.healStructureRange || 38.5;
          for (const allyB of this.buildings) {
            if (
              allyB.hp > 0 &&
              allyB.hp < allyB.maxHp &&
              allyB.built &&
              allyB.team === b.team &&
              dist2D(b.x, b.z, allyB.x, allyB.z) <= healRange
            ) {
              allyB.hp = Math.min(allyB.maxHp, allyB.hp + 18);
            }
          }
        }
      }
      if (!inDuel && !this.drxRemoteActive && !this.isNativeDemo && !b.isRemoteBuilding && b.isTower && b.attackRange > 0) {
        b.fireTimer -= dt;
        if (b.fireTimer <= 0) {
          const target = this._findNearestEnemyUnit(b.team, b.x, b.z, b.attackRange);
          if (target) {
            b.fireTimer = b.attackCooldown;
            const muzzleY = b.y + (b.isHQ ? 7.6 : 6.8);
            const dx = target.x - b.x;
            const dy = target.y + 1.2 - muzzleY;
            const dz = target.z - b.z;
            const len = Math.hypot(dx, dy, dz) || 1;
            const spd =
              b.meshKey === 'chem_tower'
                ? 25
                : b.meshKey === 'fire_spire'
                  ? 40
                  : b.meshKey === 'elec_tower'
                    ? 80
                    : 100;
            const towerSplash =
              b.meshKey === 'chem_tower' || b.meshKey === 'fire_spire'
                ? 7.5
                : b.meshKey === 'elec_tower'
                  ? 2.5
                  : 0;
            const towerGrav = b.meshKey === 'chem_tower' ? 9.8 : 0;
            const isHumanTower = b.faction === 'human';
            let pvx;
            let pvy;
            let pvz;
            let projLife = 2.0;
            if (towerGrav > 0) {
              // Authentic parabolic ballistic arc for Mortar Tower (human_chemical_tower)
              const horizDist = Math.hypot(dx, dz) || 1;
              const tFlight = Math.max(0.18, horizDist / spd);
              pvx = (dx / horizDist) * spd;
              pvz = (dz / horizDist) * spd;
              pvy = (dy + 0.5 * towerGrav * tFlight * tFlight) / tFlight;
              projLife = Math.max(2.0, tFlight + 0.75);
            } else {
              pvx = (dx / len) * spd;
              pvy = (dy / len) * spd;
              pvz = (dz / len) * spd;
            }
            const velLen = Math.hypot(pvx, pvy, pvz) || 1;
            const ndx = pvx / velLen;
            const ndy = pvy / velLen;
            const ndz = pvz / velLen;
            const horiz = Math.hypot(ndx, ndz);
            if (typeof this.sfx.playAt === 'function') {
              this.sfx.playAt(isHumanTower ? 'crossbow' : 'spit', b.x, b.z, 0.12, 48);
            }
            const towerFx = isHumanTower
              ? {
                  projModel: 'proj_arrow',
                  modelScale: 2.35,
                  ribbonSprite: 'beam_arrow',
                  ribbonWidth: 0.16,
                  ribbonMaxPoints: 10,
                  ribbonColor: [0.98, 0.92, 0.78, 0.78],
                  impactFx: 'arrow_impact',
                }
              : {
                  projModel: b.meshKey === 'fire_spire' ? 'proj_fireball3' : null,
                  billboardSprite: 'entropy_swirl',
                  billboardSize: 0.78,
                  spinSpeed: 10.0,
                  ribbonSprite: b.meshKey === 'fire_spire' ? 'beam_arrow' : 'beam_entropy',
                  ribbonWidth: 0.24,
                  ribbonMaxPoints: 10,
                  ribbonColor:
                    b.meshKey === 'fire_spire'
                      ? [1.0, 0.52, 0.14, 0.90]
                      : [0.36, 0.98, 0.68, 0.88],
                  impactFx: b.meshKey === 'fire_spire' ? 'ember_explosion' : 'entropy_impact',
                };
            this.projectiles.push({
              ownerId: b.id,
              team: b.team,
              weaponId: isHumanTower ? 'tower_bolt' : 'spire_bolt',
              originX: b.x,
              originZ: b.z,
              x: b.x,
              y: muzzleY,
              z: b.z,
              prevX: b.x,
              prevY: muzzleY,
              prevZ: b.z,
              vx: pvx,
              vy: pvy,
              vz: pvz,
              speed: spd,
              gravity: towerGrav,
              baseDamage: b.attackDamage,
              damage: b.attackDamage,
              unitPierce: 1.0,
              bldPierce: 1.0,
              siegePierce: 1.0,
              healAlly: 0,
              splash: towerSplash,
              pierce: false,
              distScale: false,
              homing: false,
              unblockable: false,
              slowDuration: 0,
              hitIds: new Set(),
              bldgMult: 1,
              color: isHumanTower ? [1.0, 0.80, 0.30] : [0.32, 0.98, 0.72],
              scale: towerFx.modelScale || 1.05,
              projModel: towerFx.projModel,
              fx: towerFx,
              spinRoll: 0,
              spinSpeed: towerFx.spinSpeed || 0,
              plumeTimer: 0,
              trailTimer: 0,
              trailPoints: [{ x: b.x, y: muzzleY, z: b.z }],
              yaw: Math.atan2(ndx, ndz),
              pitch: -Math.atan2(ndy, horiz),
              life: projLife,
              maxLife: projLife,
            });
          } else {
            b.fireTimer = 0.25;
          }
        }
      }
    }

    // 4. Wilderness NPCs Update
    if (!inDuel && this.gameMode !== 'duel') {
      this._updateNPCs(dt);
    }

    // 5. Officer Squad Regen Aura (officerarea.state = 12.5m) + Units Physics & Stamina Update
    const msPerPt = PHYSICS_PARAMS.staminaMsPerPoint || 50;
    const drxDepleteSpd =
      this.drxRemoteActive && !this.isNativeDemo && Number(this.drxPhysics?.p_staminaDepleteSpeed) > 0
        ? Number(this.drxPhysics.p_staminaDepleteSpeed)
        : PHYSICS_PARAMS.p_staminaDepleteSpeed;
    const sprintDrainPerSec = (1000 * drxDepleteSpd) / msPerPt;
    const regenFastPerSec = (1000 * PHYSICS_PARAMS.p_sprintRegenFast) / msPerPt; // 12.0 pts/s
    const regenSlowPerSec = (1000 * PHYSICS_PARAMS.p_sprintRegenSlow) / msPerPt; // 4.0 pts/s
    const deadZonePts = PHYSICS_PARAMS.p_sprintDeadZone / msPerPt; // 20.0 pts

    const officers = this._officersScratch || (this._officersScratch = []);
    officers.length = 0;
    for (let oi = 0; oi < this.units.length; oi++) {
      const ou = this.units[oi];
      if (!ou.dead && !ou.inCommanderSeat && ou.isOfficer) officers.push(ou);
    }
    for (const u of this.units) {
      if (u.inCommanderSeat || u.duelSpectating) {
        if (u.inCommanderSeat) {
          u.dead = false;
          u.hp = u.maxHp;
        }
        u.blocking = false;
        u._wasBlocking = false;
        u.isMoving = false;
        u.sprinting = false;
        u.activeSwing = null;
        u.prevX = u.x;
        u.prevZ = u.z;
        continue;
      }

      if (u.isRemotePeer) {
        if (typeof u.netTargetX === 'number') {
          const dx = u.netTargetX - u.x;
          const dz = u.netTargetZ - u.z;
          const distToTarget = Math.hypot(dx, dz);
          if (distToTarget > 28.0) {
            u.x = u.netTargetX;
            u.z = u.netTargetZ;
            u.y = u.netTargetY ?? this.heightAt(u.x, u.z);
          } else {
            const blendXZ = 1.0 - Math.exp(-12.0 * dt);
            const blendY = 1.0 - Math.exp(-14.0 * dt);
            if (distToTarget > 1e-4) {
              let stepX = dx * blendXZ;
              let stepZ = dz * blendXZ;
              const stepLen = Math.hypot(stepX, stepZ);
              const maxStep = Math.min(42.0, Math.max(24.0, distToTarget * 12.0)) * dt;
              if (stepLen > maxStep) {
                const s = maxStep / stepLen;
                stepX *= s;
                stepZ *= s;
              }
              u.x += stepX;
              u.z += stepZ;
            }
            const targetYVal = u.netTargetY ?? this.heightAt(u.x, u.z);
            u.y += (targetYVal - u.y) * blendY;
          }
          if (typeof u.netTargetYaw === 'number') {
            u.yaw = wrapAngle(u.yaw + wrapAngle(u.netTargetYaw - u.yaw) * (1.0 - Math.exp(-18.0 * dt)));
          }
          if (!u.dead) {
            const moved = Math.hypot(u.x - (u.prevX ?? u.x), u.z - (u.prevZ ?? u.z));
            if (!u.drxServerAnim) {
              u.isMoving = moved > 0.005 || distToTarget > 0.15;
            }
            if (u.isMoving) {
              u.moveDirX = dx;
              u.moveDirZ = dz;
            } else {
              u.moveDirX = 0;
              u.moveDirZ = 0;
            }
          } else {
            u.isMoving = false;
            u.moveDirX = 0;
            u.moveDirZ = 0;
          }
        }
        if (this.effectsEngine && !u.dead) this._stepRemoteStateEffects(u, dt);
        if (!u.dead && u.activeSwing) this._stepActiveMeleeSwing(u, dt);
        this._stepEntityAnim(u, dt);
        u.prevX = u.x;
        u.prevZ = u.z;
        continue;
      }

      if (u.dead) {
        this._stepEntityAnim(u, dt);
        if (inDuel || u.isRemotePeer) continue;
        u.respawnTimer -= dt;
        if (u.respawnTimer <= 0 && !u.isPlayer) {
          if (u.isWorker) {
            const t = this.teams[u.team];
            const pt = t.hq
              ? this.findPerimeterSpawnPoint(t.hq, u.radius || 0.78)
              : { x: t.baseX, z: t.baseZ };
            u.x = pt.x;
            u.z = pt.z;
            u.y = this.heightAt(u.x, u.z);
            u.hp = u.maxHp;
            u.dead = false;
            u.order = { type: 'idle' };
            this._initAnimState(u);
          } else {
            this._respawnBotWithBestUpgrade(u);
          }
        }
        continue;
      }

      const hasteMult = (u.ammoHasteTimer || 0) > 0 ? 1.35 : 1.0;
      if (u.rangedCooldown > 0) {
        const nextCd = u.rangedCooldown - dt * hasteMult;
        if (nextCd < 0 && u.equippedWeapon?.isContinuous) {
          u._rangedCdOverrun = Math.min(0.04, -nextCd);
        }
        u.rangedCooldown = Math.max(0, nextCd);
      }
      if (u.meleeCooldown > 0) u.meleeCooldown -= dt;
      if ((u.comboExhaustTimer || 0) > 0) {
        u.comboExhaustTimer = Math.max(0, u.comboExhaustTimer - dt);
        if (u.comboExhaustTimer <= 0) u.comboExhausted = false;
      } else if (u.meleeCooldown <= 0) {
        u.comboExhausted = false;
      }
      if (u.comboResetTimer > 0) {
        u.comboResetTimer -= dt;
        if (u.comboResetTimer <= 0 && !u.activeSwing) {
          u.flurryChainStep = 0;
          u.comboStep = 0;
        }
      }
      if (u.interruptCooldown > 0) u.interruptCooldown -= dt;
      if (u.kitCooldown > 0) u.kitCooldown -= dt;
      if (u.itemCooldown > 0) u.itemCooldown -= dt;
      if ((u.packCooldown || 0) > 0) u.packCooldown = Math.max(0, u.packCooldown - dt);
      if ((u.protectTimer || 0) > 0) u.protectTimer = Math.max(0, u.protectTimer - dt);
      if ((u.magShieldTimer || 0) > 0) u.magShieldTimer = Math.max(0, u.magShieldTimer - dt);
      if ((u.beastShieldTimer || 0) > 0) u.beastShieldTimer = Math.max(0, u.beastShieldTimer - dt);
      if ((u.halfArmorTimer || 0) > 0) u.halfArmorTimer = Math.max(0, u.halfArmorTimer - dt);
      if ((u.buffManaRegen || 0) > 0) u.buffManaRegen = Math.max(0, u.buffManaRegen - dt);
      const carriesSixthSense =
        u.packItemId === 'beast_6thsense' ||
        u.utilityItemId === 'beast_6thsense' ||
        u.tacticalItemId === 'beast_6thsense' ||
        (Array.isArray(u.itemSlots) && u.itemSlots.includes('beast_6thsense'));
      if (carriesSixthSense) {
        u.sixthSenseTimer = 9999;
      }
      if ((u.sixthSenseTimer || 0) > 0) {
        if (!carriesSixthSense) u.sixthSenseTimer = Math.max(0, u.sixthSenseTimer - dt);
        if (u.hp < u.maxHp) {
          u.hp = Math.min(u.maxHp, u.hp + 3.0 * dt);
        }
      }
      if ((u.revealedBySensor || 0) > 0) {
        u.revealedBySensor = Math.max(0, u.revealedBySensor - dt);
      }
      if ((u.immolateTimer || 0) > 0) {
        u.immolateTimer = Math.max(0, u.immolateTimer - dt);
        u._immolateTick = (u._immolateTick || 0) - dt;
        if (u._immolateTick <= 0) {
          u._immolateTick = 0.5;
          // beast_immolate.state non-lethal self-burn + AoE unit & structure burn
          if (u.hp > 1) {
            u.hp = Math.max(1, u.hp - 6);
          }
          this._spawnParticles(u.x, u.y + 1.0, u.z, [1.0, 0.52, 0.14], 4, 'flames', 'add');
          for (const foe of this.units) {
            if (foe.dead || foe.inCommanderSeat || foe.duelSpectating || foe.team === u.team) continue;
            if (dist2D(u.x, u.z, foe.x, foe.z) <= 5.5 + foe.radius && Math.abs((u.y || 0) - (foe.y || 0)) <= 4.0) {
              this._damageUnit(foe, 34, u, false);
            }
          }
          for (const b of this.buildings) {
            if (b.hp <= 0 || b.team === u.team) continue;
            if (
              pointToBuildingOBBDist2D(u.x, u.z, b) <= 5.5 ||
              dist2D(u.x, u.z, b.x, b.z) <= 5.5 + b.radius
            ) {
              this._damageBuilding(b, 45, u);
            }
          }
        }
        // Final Sacrificial Eruption when beast_immolate fuse expires!
        if (u.immolateTimer <= 0 && u.immolateEruptPending) {
          u.immolateEruptPending = false;
          const immDef = TACTICAL_ITEMS.beast_immolate || {};
          const erRad = immDef.radius || 5.8;
          const erBldg = immDef.bldgDamage || 3200;
          const erUnit = immDef.unitDamage || 280;
          this._spawnExplosionFx(u.x, u.y + 1.0, u.z, erRad, [1.0, 0.42, 0.08], false);
          if (typeof this.sfx?.playAt === 'function') this.sfx.playAt('explosion', u.x, u.z, 0.34, 80);
          else if (this.sfx) this.sfx.play('explosion', 0.3);
          for (const foe of this.units) {
            if (foe.dead || foe.inCommanderSeat || foe.duelSpectating || foe.team === u.team) continue;
            if (dist2D(u.x, u.z, foe.x, foe.z) <= erRad + foe.radius && Math.abs((u.y || 0) - (foe.y || 0)) <= erRad) {
              this._damageUnit(foe, erUnit, u, false, { isSplash: true });
            }
          }
          for (const b of this.buildings) {
            if (b.hp <= 0 || b.team === u.team) continue;
            if (pointToBuildingOBBDist2D(u.x, u.z, b) <= erRad || dist2D(u.x, u.z, b.x, b.z) <= erRad + b.radius) {
              this._damageBuilding(b, erBldg, u);
            }
          }
        }
      }
      if ((u._leapCoastTimer || 0) > 0) u._leapCoastTimer = Math.max(0, u._leapCoastTimer - dt);
      if ((u.frenzyTimer || 0) > 0) u.frenzyTimer = Math.max(0, u.frenzyTimer - dt);
      if ((u.rabidTimer || 0) > 0) u.rabidTimer = Math.max(0, u.rabidTimer - dt);
      if ((u.blessedTimer || 0) > 0) u.blessedTimer = Math.max(0, u.blessedTimer - dt);
      if ((u.vampiricTimer || 0) > 0) u.vampiricTimer = Math.max(0, u.vampiricTimer - dt);
      if ((u.rabidTimer || 0) > 0 || (u.blessedTimer || 0) > 0) {
        // swingMelee already divides meleeCooldown by rabidMult — do NOT double-dip cooldown subtraction here!
        if (u.hp < u.maxHp) u.hp = Math.min(u.maxHp, u.hp + 8.0 * dt);
      }
      // Authentic game64.so SV_RegenerateMana(int) (0x1b3360..0x1b3b20):
      // Discrete server-tick timer (20Hz / 50ms tick quantization) using exact unit manaRegenRate & manaRegenAmount
      // (Scavenger/Stalker/Predator = 0/s base; Shaman/beast_medic = 1 per 85ms [~10/s @ 20Hz];
      //  Summoner = 10 per 400ms [25/s]; Chaplain = 1 per 84ms [~10/s @ 20Hz]),
      // plus official passive state bonuses: Mana Stone (+1/s), Friendly Lair/Sublair/Shrine aura (+2/s), Blessing (+4/s).
      if ((u.maxMana || 0) > 0 && (u.mana ?? u.maxMana) < u.maxMana) {
        const hasManaStone =
          u.utilityItemId === 'mana_stone' ||
          u.utilityItem?.id === 'mana_stone' ||
          (Array.isArray(u.itemSlots) && u.itemSlots.includes('mana_stone'));
        const healerRateMult = hasManaStone && u.def?.isHealer ? 2.5 : 1.0;
        const baseRateMs = Math.max(20, Math.round((Number(u.def?.manaRegenRate) || 1000) / healerRateMult));
        const baseAmt =
          typeof u.def?.manaRegenAmount === 'number'
            ? u.def.manaRegenAmount
            : u.classId === 'summoner'
              ? 10
              : u.classId === 'chaplain'
                ? 1
                : 0;
        if (baseAmt > 0) {
          u._manaServerTickMs = (u._manaServerTickMs || 0) + dt * 1000;
          while (u._manaServerTickMs >= 50) {
            u._manaServerTickMs -= 50;
            u._manaRegenElapsedMs = (u._manaRegenElapsedMs || 0) + 50;
            if (u._manaRegenElapsedMs >= baseRateMs) {
              u._manaRegenElapsedMs = 0;
              u.mana = Math.min(u.maxMana, (u.mana ?? 0) + baseAmt);
            }
          }
        }
        // Passive state bonuses (ticked per 1000ms matching state manaRegenAdd)
        let bonusPerSec = 0;
        if (hasManaStone) {
          bonusPerSec += u.def?.isHealer ? 2 : 1;
        }
        if ((u.blessedTimer || 0) > 0) {
          bonusPerSec += 4;
        }
        if (u.faction === 'beast' && this.buildings && this.buildings.length > 0) {
          for (let bi = 0; bi < this.buildings.length; bi++) {
            const b = this.buildings[bi];
            if (
              b.team === u.team &&
              b.hp > 0 &&
              b.built &&
              (b.isHQ || b.typeId === 'sublair' || b.typeId === 'sanctuary' || b.typeId === 'fire_shrine' || b.typeId === 'strata_shrine' || b.typeId === 'entropy_shrine')
            ) {
              if (dist2D(u.x, u.z, b.x, b.z) <= (b.radius || 4) + 12.0) {
                bonusPerSec += 2; // guardian_mana_area.state (+2 mana / 1000ms)
                break;
              }
            }
          }
        }
        if (bonusPerSec > 0) {
          u._manaBonusAccumMs = (u._manaBonusAccumMs || 0) + dt * 1000;
          while (u._manaBonusAccumMs >= 1000) {
            u._manaBonusAccumMs -= 1000;
            u.mana = Math.min(u.maxMana, (u.mana ?? 0) + bonusPerSec);
          }
        }
      } else if ((u.maxMana || 0) > 0) {
        u._manaServerTickMs = 0;
        u._manaRegenElapsedMs = 0;
        u._manaBonusAccumMs = 0;
      }
      if ((u.poisonTimer || 0) > 0) {
        u.poisonTimer = Math.max(0, u.poisonTimer - dt);
        u.poisonTickAccum = (u.poisonTickAccum || 0) + dt;
        const pAttacker = u.poisonAttackerId != null ? this.units.find((x) => x.id === u.poisonAttackerId) || null : null;
        while (u.poisonTickAccum >= 0.333) {
          u.poisonTickAccum -= 0.333;
          const pDmg = Math.max(1, Math.round((u.poisonDps || 15) * 0.333));
          this._damageUnit(u, pDmg, pAttacker, false, { isDot: true });
          if (u.dead) break;
        }
      } else {
        u.poisonTickAccum = 0;
        u.poisonAttackerId = null;
      }
      if (!u.dead && (u.acidTimer || 0) > 0) {
        u.acidTimer = Math.max(0, u.acidTimer - dt);
        u.acidTickAccum = (u.acidTickAccum || 0) + dt;
        const aAttacker = u.acidAttackerId != null ? this.units.find((x) => x.id === u.acidAttackerId) || null : null;
        while (u.acidTickAccum >= 0.333) {
          u.acidTickAccum -= 0.333;
          const aDmg = Math.max(1, Math.round((u.acidDps || 30) * 0.333));
          this._damageUnit(u, aDmg, aAttacker, false, { isDot: true });
          if (u.dead) break;
        }
      } else {
        u.acidTickAccum = 0;
        u.acidAttackerId = null;
      }
      if (!u.dead && (u.burnTimer || 0) > 0) {
        u.burnTimer = Math.max(0, u.burnTimer - dt);
        u.burnTickAccum = (u.burnTickAccum || 0) + dt;
        const bAttacker = u.burnAttackerId != null ? this.units.find((x) => x.id === u.burnAttackerId) || null : null;
        while (u.burnTickAccum >= 0.333) {
          u.burnTickAccum -= 0.333;
          const bDmg = Math.max(1, Math.round((u.burnDps || 15) * 0.333));
          this._damageUnit(u, bDmg, bAttacker, false, { isDot: true });
          if (u.dead) break;
        }
      } else {
        u.burnTickAccum = 0;
        u.burnAttackerId = null;
      }
      if (u.dead) continue;
      if (u.leapCooldown > 0) u.leapCooldown -= dt;
      if ((u.leapUphillTimer || 0) > 0) u.leapUphillTimer = Math.max(0, u.leapUphillTimer - dt);
      if ((u.ammoHasteTimer || 0) > 0) u.ammoHasteTimer = Math.max(0, u.ammoHasteTimer - dt);
      if ((u.camoTimer || 0) > 0) {
        u.camoTimer = Math.max(0, u.camoTimer - dt);
        u.camoFade = Math.min(1.0, u.camoTimer / 0.6);
      } else {
        u.camoFade = 0;
      }
      if (u.hitFlash > 0) u.hitFlash -= dt;
      if (u.attackAnim > 0) u.attackAnim = Math.max(0, u.attackAnim - dt * 3.6);
      if (u.stunTimer > 0) u.stunTimer -= dt;
      if ((u.blockStunTimer || 0) > 0) u.blockStunTimer = Math.max(0, u.blockStunTimer - dt);
      if ((u.hitFlinchTimer || 0) > 0) u.hitFlinchTimer = Math.max(0, u.hitFlinchTimer - dt);
      if ((u.blockRecastCooldown || 0) > 0) {
        u.blockRecastCooldown = Math.max(0, u.blockRecastCooldown - dt);
      }
      if ((u.camHitPitch || 0) > 0) u.camHitPitch = Math.max(0, u.camHitPitch - dt * 0.65);
      if ((u.camLandDip || 0) > 0) u.camLandDip = Math.max(0, u.camLandDip - dt * 0.95);
      if ((u.landTimer || 0) > 0) u.landTimer = Math.max(0, u.landTimer - dt);
      if ((u.lastHitIndicatorTimer || 0) > 0) {
        u.lastHitIndicatorTimer = Math.max(0, u.lastHitIndicatorTimer - dt);
      }
      if (u.slowTimer > 0) u.slowTimer -= dt;
      if ((u.entangledTimer || 0) > 0) {
        u.entangledTimer = Math.max(0, u.entangledTimer - dt);
        u.sprinting = false;
      }
      if ((u.immobilizedTimer || 0) > 0) {
        u.immobilizedTimer = Math.max(0, u.immobilizedTimer - dt);
        if (u.immobilizedTimer <= 0) u.immobilizedKind = null;
        u.sprinting = false;
      }
      if ((u.disruptedTimer || 0) > 0) {
        u.disruptedTimer = Math.max(0, u.disruptedTimer - dt);
      }
      if ((u.playerAiGraceTimer || 0) > 0) {
        u.playerAiGraceTimer = Math.max(0, u.playerAiGraceTimer - dt);
      }
      if ((u.weaponOverheatTimer || 0) > 0) {
        u.weaponOverheatTimer = Math.max(0, u.weaponOverheatTimer - dt);
      }
      if ((u.weaponHeat || 0) > 0 && u.rangedCooldown <= 0) {
        const coolRate = u.equippedWeapon?.heatCoolRate || 0.45;
        u.weaponHeat = Math.max(0, u.weaponHeat - coolRate * dt);
      }
      if (!u.weaponCharging && (u.spinupRatio || 0) > 0 && u.rangedCooldown <= 0) {
        const spinDownMs = u.equippedWeapon?.spindownTimeMs || 250;
        u.spinupRatio = Math.max(0, u.spinupRatio - (dt * 1000) / Math.max(50, spinDownMs));
      }
      if (u.buffFury > 0) u.buffFury -= dt;
      if (u.buffSwift > 0) u.buffSwift -= dt;
      if ((u.buffShield || 0) > 0) u.buffShield = Math.max(0, u.buffShield - dt);
      if ((u.multiKillTimer || 0) > 0) {
        u.multiKillTimer = Math.max(0, u.multiKillTimer - dt);
        if (u.multiKillTimer <= 0) u.multiKillCount = 0;
      }

      // Enforce Timed Human RMB Block Eligibility (Item 10 + Conflict Resolution A2)
      if (
        u.blocking &&
        (u.faction !== 'human' ||
          u.isWorker ||
          u.def?.isSiege ||
          u.stunTimer > 0 ||
          (u.blockRecastCooldown || 0) > 0 ||
          u.blockBrokenUntilRelease)
      ) {
        u.blocking = false;
      }

      // Authentic Savage XR/DRX Guard Lock & Block-Cancel: raising RMB block cancels active swing/recovery, resets combo to swing 1, & roots unit at 0 speed!
      if (u.blocking) {
        this.cancelComboRecovery(u);
        u.interruptWindup = 0;
      }

      // Authentic game64.so Phys_DoCombat (0x17bf20): Active Block expires at p_maxBlockTime (600ms) even if RMB stays held,
      // immediately releasing movement on the next tick (0ms extra lockout) and requiring RMB release before re-blocking.
      // Budget recharges at p_cooldownRate (0.75) when not blocking, preventing 1-frame tap-spam reset.
      const maxParrySec = (PHYSICS_PARAMS.p_maxBlockTime || 600) / 1000;
      const cdRate = PHYSICS_PARAMS.p_cooldownRate || 0.75;
      if (u.blockParryBudget === undefined) u.blockParryBudget = maxParrySec;
      if (u.blocking && !u._wasBlocking) {
        u.blockParryTimer = (u.blockRecastCooldown || 0) <= 0 ? clamp(u.blockParryBudget, 0, maxParrySec) : 0;
        u.blockHeldDuration = 0;
      }
      if (u.blocking) {
        u.blockHeldDuration = (u.blockHeldDuration || 0) + dt;
        u.blockParryTimer = Math.max(0, (u.blockParryTimer || 0) - dt);
        u.blockParryBudget = Math.max(0, u.blockParryTimer);
        u.knockVx = 0;
        u.knockVz = 0;
        u.leapTimer = 0;
        u.airVx = 0;
        u.airVz = 0;
        u.bhopSpeedBonus = 0;
        u.bhopChain = 0;
        u.autoRunTimer = 0;
        u.autoRunning = false;
        u.sprinting = false;
        u.isMoving = false;
        u.moveDirX = 0;
        u.moveDirZ = 0;

        if (u.blockParryTimer <= 0 || u.blockHeldDuration >= maxParrySec) {
          u.blocking = false;
          u._wasBlocking = false;
          u.blockBrokenUntilRelease = true;
          u.blockParryTimer = 0;
          u.blockParryBudget = 0;
          u.blockHeldDuration = 0;
          const maxHoldMs = Number(PHYSICS_PARAMS.p_maxBlockHoldMs || 0);
          if (maxHoldMs > 0) {
            u.blockRecastCooldown = (PHYSICS_PARAMS.p_blockBreakCooldownMs || 850) / 1000;
          }
        }
      } else {
        u.blockParryTimer = 0;
        // Official game64.so Phys_DoCombat restores full 600ms block after ~200ms release while blocking 1-frame tap-spam
        const blockRechargeRate = Math.max(cdRate, 3.0);
        u.blockParryBudget = Math.min(maxParrySec, (u.blockParryBudget ?? maxParrySec) + dt * blockRechargeRate);
        if ((u.blockHeldDuration || 0) > 0) {
          u.blockHeldDuration = Math.max(0, u.blockHeldDuration - dt * blockRechargeRate);
        }
      }
      u._wasBlocking = Boolean(u.blocking);

      // Step multi-frame active melee impact window ([impactStartMs, impactEndMs]) & flurry chain
      if (u.activeSwing) {
        this._stepActiveMeleeSwing(u, dt);
      }

      if (u.interruptWindup > 0) {
        u.interruptWindup -= dt;
        if (u.interruptWindup <= 0) this._resolveInterruptStrike(u);
      }

      // Behemoth passive regeneration (10 HP per 5s = 2 HP/s from beast_behemoth.object)
      if (u.classId === 'behemoth' && u.hp < u.maxHp) {
        u.hp = Math.min(u.maxHp, u.hp + 2.0 * dt);
      }

      // Officer leadership aura regen (officer.state: radius 250 SB = 12.5m, officerarea.state: regenAdd 3.0 HP/s, 0% armor mitigation, 0 stamina regen; superseded REQ-051 per user A1)
      if ((u.officerAuraTimer || 0) > 0) {
        u.officerAuraTimer = Math.max(0, u.officerAuraTimer - dt);
      }
      u.inOfficerAura = false;
      for (const off of officers) {
        if (off.team === u.team && dist2D(u.x, u.z, off.x, off.z) <= 12.5) {
          u.inOfficerAura = true;
          u.officerAuraTimer = 0.25;
          // officer.state regenAdd = 4.0 HP/s on self; officerarea.state regenAdd = 3.0 HP/s on nearby allies
          const officerRegenRate = (off === u) ? 4.0 : 3.0;
          u.hp = Math.min(u.maxHp, u.hp + officerRegenRate * dt);
          break;
        }
      }

      // Authentic game64.so Stamina Depletion & Regeneration (XR_normal.cfg / server p_staminaDepleteSpeed, p_sprintDeadZone = 1000ms)
      // Note: official game64.so continues draining sprint stamina while airborne during sprint-jumps/bunny-hops,
      // does NOT regenerate stamina while airborne (!u.onGround) or while still holding Shift after exhaustion!
      if (u.maxStamina > 0) {
        if (u.sprinting && (u.isMoving || !u.onGround)) {
          u.stamina = Math.max(0, u.stamina - sprintDrainPerSec * dt);
          u.sprintRegenDelay = PHYSICS_PARAMS.p_sprintRegainDelay / 1000;
          if (u.stamina <= 0.5) {
            u.sprinting = false;
            u.sprintExhausted = true;
          }
        } else if (u.sprintInputHeld && u.sprintExhausted) {
          u.sprintRegenDelay = PHYSICS_PARAMS.p_sprintRegainDelay / 1000;
        } else if (!u.onGround) {
          u.sprintRegenDelay = Math.max(
            u.sprintRegenDelay || 0,
            (PHYSICS_PARAMS.p_sprintRegainLandDelay || 200) / 1000
          );
        } else {
          // Official game64.so Phys_Walk (0x1760b4): wading while moving in water clears PS_ON_GROUND,
          // pausing stamina regen until the unit stops wading or exits the water.
          const wfStam =
            this.drxRemoteActive && !this.isNativeDemo && u === this.player && Number.isFinite(this.mapDef?.physicsWaterFloorY)
              ? this.mapDef.physicsWaterFloorY
              : null;
          const rawHStam =
            wfStam !== null && typeof this.mapDef?.rawTerrainHeightFn === 'function'
              ? this.mapDef.rawTerrainHeightFn(u.x, u.z)
              : null;
          const isWadingMoving = wfStam !== null && rawHStam !== null && rawHStam <= wfStam + 0.05 && u.isMoving;
          if (isWadingMoving) {
            u.sprintRegenDelay = Math.max(
              u.sprintRegenDelay || 0,
              (PHYSICS_PARAMS.p_sprintRegainLandDelay || 200) / 1000
            );
          } else if ((u.sprintRegenDelay || 0) > 0) {
            u.sprintRegenDelay = Math.max(0, u.sprintRegenDelay - dt);
          } else {
            const baseRegen = u.stamina < deadZonePts ? regenSlowPerSec : regenFastPerSec;
            const mult = (u.frenzyTimer > 0 ? 10.0 : 1.0) * (u.buffSwift > 0 ? 2.5 : 1.0);
            const regen = baseRegen * (u.staminaRegenRate || 1.0) * mult;
            u.stamina = Math.min(u.maxStamina, u.stamina + regen * dt);
            if (u.sprintExhausted && u.stamina >= deadZonePts) {
              u.sprintExhausted = false;
            }
          }
        }
      }

      // Auto-deposit carried minerals when a Warrior walks near a friendly Drop-off!
      if (!u.isWorker && (u.carryAmount || 0) > 0) {
        const drop = this._findNearestDropoff(u.team, u.x, u.z);
        if (drop && dist2D(u.x, u.z, drop.x, drop.z) <= drop.radius + 3.2) {
          const tm = this.teams[u.team];
          const amt = Math.round(u.carryAmount * tm.incomeMult);
          if (u.carryType === 'redstone') tm.redstone += amt;
          else tm.gold += amt;
          u.goldGathered = (u.goldGathered || 0) + amt;
          if (u.isPlayer) {
            this.sfx.play('gold_deposit', 0.2);
            this.addFloatingText(drop.x, drop.y + 3.0, drop.z, `DEPOSITED +${amt} ${u.carryType === 'redstone' ? 'R' : 'G'}`, '#4ade80');
          }
          u.carryAmount = 0;
          u.carryType = null;
        }
      }

      if ((u.reloadSfxTimer || 0) > 0) {
        u.reloadSfxTimer -= dt;
        if (u.reloadSfxTimer <= 0 && u.reloadSfxCue) {
          const rCue = u.reloadSfxCue;
          u.reloadSfxCue = null;
          if (u.isPlayer && this.sfx) {
            this.sfx.play(rCue, 0.22);
          } else if (typeof this.sfx?.playAt === 'function') {
            this.sfx.playAt(rCue, u.x, u.z, 0.14, 48);
          }
        }
      }
      if (u.isMoving) {
        u.walkPhase = (u.walkPhase || 0) + dt * (u.speed * 0.95);
        if (u.onGround) {
          u.stepSoundTimer = (u.stepSoundTimer || 0) - dt;
          if (u.stepSoundTimer <= 0) {
            const ft = String(u.def?.footstepType || '').toLowerCase();
            const stepCue =
              u.classId === 'ballista' || ft === 'ballista'
                ? 'step_ballista'
                : u.classId === 'catapult' || ft === 'catapult'
                  ? 'step_catapult'
                  : u.classId === 'behemoth' || ft === 'heavy_b'
                    ? 'step_behemoth'
                    : u.classId === 'legionnaire' || ft === 'heavy_h'
                      ? 'step_human_heavy'
                      : u.faction === 'beast' || ft === 'light_b'
                        ? 'step_beast_light'
                        : 'step_human_light';
            u.stepSoundTimer =
              u.classId === 'ballista' || u.classId === 'catapult'
                ? 0.56
                : u.classId === 'behemoth'
                  ? 0.48
                  : u.sprinting
                    ? 0.25
                    : 0.34;
            if (u.isPlayer) {
              const surf = this.getSurfaceMaterialAt(u.x, u.z);
              if (this.sfx && typeof this.sfx.setWaterProximity === 'function') {
                this.sfx.setWaterProximity(surf === 'water');
              }
              const playerStepCue =
                surf === 'water' && !u.def?.isSiege && u.classId !== 'behemoth'
                  ? 'step_beast_light'
                  : stepCue;
              if (this.sfx && typeof this.sfx.playFootstep === 'function') {
                this.sfx.playFootstep(surf, 0.11, 0, playerStepCue);
              } else {
                this.sfx.play(playerStepCue, 0.11);
              }
            } else if (
              typeof this.sfx.playAt === 'function' &&
              (u.classId === 'behemoth' ||
                u.def?.isSiege ||
                dist2D(u.x, u.z, this.player?.x || 0, this.player?.z || 0) < 22)
            ) {
              this.sfx.playAt(stepCue, u.x, u.z, u.classId === 'behemoth' ? 0.16 : 0.07, 32);
            }
          }
        }
      } else {
        u.stepSoundTimer = 0.08;
      }

      const hasActiveAirLeap =
        !u.onGround &&
        u.hasLeapedInAir &&
        (Math.abs(u.leapVx || 0) > 0.05 || Math.abs(u.leapVz || 0) > 0.05);
      if (u.leapTimer > 0 || hasActiveAirLeap) {
        if (u.leapTimer > 0) {
          u.leapTimer = Math.max(0, u.leapTimer - dt);
        }
        // Official game64.so Phys_Walk preserves constant horizontal leap momentum through the airborne arc
        // while applying mild p_aircontrol steering when move input is held.
        const wishX = u.moveDirX || 0;
        const wishZ = u.moveDirZ || 0;
        const wishLen = Math.hypot(wishX, wishZ);
        if (wishLen > 0.05) {
          const leapSpd = Math.hypot(u.leapVx, u.leapVz) || 1;
          const steer = (PHYSICS_PARAMS.p_aircontrol || 1.5) * 0.6 * dt;
          const nx = u.leapVx / leapSpd + (wishX / wishLen) * steer;
          const nz = u.leapVz / leapSpd + (wishZ / wishLen) * steer;
          const nLen = Math.hypot(nx, nz) || 1;
          u.leapVx = (nx / nLen) * leapSpd;
          u.leapVz = (nz / nLen) * leapSpd;
        }
        const leapMoved = this.moveEntityWithCollisionAndSlope(u, u.leapVx * dt, u.leapVz * dt, { fromInternalAir: true });
        if (!leapMoved && !u.onGround && this.drxRemoteActive && !this.isNativeDemo && u === this.player) {
          // Official game64.so Phys_Slide: leaping into an unwalkable steep hillside projects 3D velocity
          // V' = V - (V.N)*N along the slope plane instead of stopping dead at 0 m/s.
          const aheadS = getTerrainSlopeInfo(this, u.x + u.leapVx * dt * 2.0, u.z + u.leapVz * dt * 2.0, 0.35);
          if (aheadS.grad > 0.45 && aheadS.grad < 2.4) {
            const invN = 1.0 / Math.hypot(aheadS.gx, 1.0, aheadS.gz);
            const nx = -aheadS.gx * invN;
            const ny = invN;
            const nz = -aheadS.gz * invN;
            const vn = u.leapVx * nx + u.vy * ny + u.leapVz * nz;
            if (vn < 0) {
              const outVx = u.leapVx - vn * nx;
              const outVy = u.vy - vn * ny;
              const outVz = u.leapVz - vn * nz;
              u.vy = outVy;
              u.airVx = outVx;
              u.airVz = outVz;
              u._drxVx = outVx;
              u._drxVz = outVz;
              u.leapTimer = 0;
              u.leapVx = 0;
              u.leapVz = 0;
              u.hasLeapedInAir = false;
              this.moveEntityWithCollisionAndSlope(u, outVx * dt, outVz * dt, {
                fromInternalAir: true,
                allowPhysSlide: true,
              });
            }
          }
        }
        u.isMoving = true;
        const lLen = Math.hypot(u.leapVx, u.leapVz) || 1;
        u.moveDirX = u.leapVx / lLen;
        u.moveDirZ = u.leapVz / lLen;
      } else if (!u.onGround && !u.blocking) {
        // Single airborne horizontal integration (normal jump air inertia + downhill bunny-hop bonus; zero double integration!)
        const wishX = u.moveDirX || 0;
        const wishZ = u.moveDirZ || 0;
        const wishLen = Math.hypot(wishX, wishZ);
        let airVxTick = u._movedExternallyAirTick ? 0 : (u.airVx || 0);
        let airVzTick = u._movedExternallyAirTick ? 0 : (u.airVz || 0);
        if ((u.bhopSpeedBonus || 0) > 0.01) {
          if (wishLen > 0.05) {
            const steer = (PHYSICS_PARAMS.p_aircontrol || 1.5) * 1.45 * dt;
            const nx = (u.bhopDirX || 0) + (wishX / wishLen) * steer;
            const nz = (u.bhopDirZ || 0) + (wishZ / wishLen) * steer;
            const nLen = Math.hypot(nx, nz) || 1;
            u.bhopDirX = nx / nLen;
            u.bhopDirZ = nz / nLen;
          }
          airVxTick += (u.bhopDirX || 0) * u.bhopSpeedBonus;
          airVzTick += (u.bhopDirZ || 0) * u.bhopSpeedBonus;
          // Enforce authentic downhill bunny-hop max speed cap (walk * p_bhopMaxSpeedMult)
          const bhopCap = (u.speed || 7.35) * (PHYSICS_PARAMS.p_bhopMaxSpeedMult || 1.85);
          const totAir = Math.hypot(airVxTick, airVzTick);
          if (!u._movedExternallyAirTick && totAir > bhopCap) {
            const s = bhopCap / totAir;
            airVxTick *= s;
            airVzTick *= s;
          }
        }
        if ((u._physSlideTimer || 0) > 0) {
          u._physSlideTimer = Math.max(0, u._physSlideTimer - dt);
        }
        const airDx = airVxTick * dt;
        const airDz = airVzTick * dt;
        if (Math.hypot(airDx, airDz) > 1e-5) {
          this.moveEntityWithCollisionAndSlope(u, airDx, airDz, {
            fromInternalAir: true,
            allowPhysSlide: (u._physSlideTimer || 0) > 0,
          });
          u.isMoving = true;
        }
      }
      u._movedExternallyAirTick = false;

      // Apply sv_damagePushScale knockback impulse with p_groundfriction (10.0) decay
      if (
        !u.blocking &&
        (Math.abs(u.knockVx || 0) > 0.01 || Math.abs(u.knockVz || 0) > 0.01)
      ) {
        this.moveEntityWithCollisionAndSlope(u, u.knockVx * dt, u.knockVz * dt, { fromInternalAir: true });
        const damp = Math.exp(-(PHYSICS_PARAMS.p_groundfriction || 10.0) * dt);
        u.knockVx *= damp;
        u.knockVz *= damp;
      }

      // Steep mountain downhill gravity slide (p_minslope = 0.7): only on truly unwalkable sheer cliffs
      // (avoid false 9.5 m/s standing slide on coarse 5m .s2z heightGrid cell rims when idle!).
      if (u.onGround && !(this.drxRemoteActive && !u.isMoving && Math.hypot(u._drxVx || 0, u._drxVz || 0) < 0.25)) {
        const sInfo = getTerrainSlopeInfo(this, u.x, u.z, 1.0, u.y);
        if (!sInfo.walkable && sInfo.normalY < 0.55 && sInfo.grad > 0.25) {
          const slideSpd = Math.min(6.5, 2.2 + sInfo.grad * 1.5);
          this.moveEntityWithCollisionAndSlope(
            u,
            (-sInfo.gx / sInfo.grad) * slideSpd * dt,
            (-sInfo.gz / sInfo.grad) * slideSpd * dt,
            { allowBlockingSlide: true }
          );
        }
      }

      if (u.isWorker) this._updateWorker(u, dt);

      const edgePad = Math.max(0.85, u.radius || 0.85);
      u.x = clamp(u.x, -this.worldHalf + edgePad, this.worldHalf - edgePad);
      u.z = clamp(u.z, -this.worldHalf + edgePad, this.worldHalf - edgePad);
      let groundY = this.heightAt(u.x, u.z, u.y);
      if (
        this.mapDef?.isDrxDownloaded &&
        Number.isFinite(this.mapDef.physicsWaterFloorY) &&
        groundY < this.mapDef.physicsWaterFloorY
      ) {
        groundY = this.mapDef.physicsWaterFloorY;
      }
      const wasOnGround = u.onGround;
      const curSurfTick = typeof this.mapDef?.sampleWalkSurfaceFn === 'function'
        ? this.mapDef.sampleWalkSurfaceFn(u.x, u.z, null, u.y)
        : null;
      const onLadderTick = Boolean(curSurfTick?.isLadder);
      // Walking off a cliff or bridge ledge (> p_stepheight, excluding large teleports) cleanly transitions to airborne;
      // stepping down walkable ladder rungs or gentle terrain steps stays smoothly glued grounded (no free-fall bounce jitter!)
      const stepDistTick = Math.hypot(u.x - (u.prevX ?? u.x), u.z - (u.prevZ ?? u.z));
      const stepDownGlueMax = onLadderTick ? 1.15 : (curSurfTick?.onSurface ? 0.45 : 0.28);
      const dropOffMax = Math.max(stepDownGlueMax, 1.05, PHYSICS_PARAMS.p_stepheight || 1.0);
      if (
        !u.isWorker &&
        u.onGround &&
        stepDistTick < 5.0 &&
        u.y > groundY + dropOffMax
      ) {
        u.onGround = false;
      } else if (u.onGround && (u.isWorker || stepDistTick >= 5.0 || (u.y >= groundY && u.y <= groundY + stepDownGlueMax))) {
        u.y = groundY;
      }
      const isLiveDrxLocalUnspawned =
        this.drxRemoteActive &&
        !this.isNativeDemo &&
        u === this.player &&
        u.drxServerStatus !== null &&
        u.drxServerStatus !== undefined &&
        u.drxServerStatus !== 4;
      if (isLiveDrxLocalUnspawned) {
        u.vy = 0;
        u.onGround = true;
      } else if (!u.onGround || u.y > groundY + 0.05) {
        // Official game64.so Phys_Walk (0x1761a0): vel[2] -= 400.0 * objData.gravity * p_gravity * dt
        // (= 20.0 * p_gravity * dt in meters at worldScale=0.05 on live DRX servers).
        const drxPhysG = this.drxRemoteActive && !this.isNativeDemo && u === this.player ? this.getDrxPhysicsParams() : null;
        const gravStep = drxPhysG
          ? 400.0 * (drxPhysG.worldScale || 0.05) * (drxPhysG.p_gravity || 1.0)
          : 22.5 * PHYSICS_PARAMS.p_gravity;
        // Official game64.so Phys_Walk forward-Euler vertical integration: pos_z += vel_z * dt; vel_z -= g * dt
        u.y += u.vy * dt;
        u.vy -= gravStep * dt;
        const wasSlidingSteep = (u._physSlideTimer || 0) > 0;
        if (u.y <= groundY + (wasSlidingSteep ? 0.25 : 0.0)) {
          const prevAirVx = u.airVx || 0;
          const prevAirVz = u.airVz || 0;
          const landedFromLeap = Boolean(
            (u.leapTimer || 0) > 0 ||
            (u.hasLeapedInAir && !u.isJumpAirborne && (Math.abs(u.leapVx || 0) > 0.05 || Math.abs(u.leapVz || 0) > 0.05))
          );
          const prevLeapVx = u.leapVx || 0;
          const prevLeapVz = u.leapVz || 0;
          // Official game64.so Phys_Slide steep-slope inclined-plane projection (p_minslope = 0.7):
          // when contacting or surfing an unwalkable steep hillside, project (V + g*dt) onto the slope plane
          // V' = V - (V.N)*N and stay on the surface (u.y = groundY) so gravity naturally steers downhill.
          let deflectedOnSteepSlope = false;
          if (this.drxRemoteActive && !this.isNativeDemo && u === this.player) {
            const landSlope = getTerrainSlopeInfo(this, u.x, u.z, 0.35);
            if (!landSlope.walkable && landSlope.normalY < (PHYSICS_PARAMS.p_minslope || 0.7)) {
              const invN = 1.0 / Math.hypot(landSlope.gx, 1.0, landSlope.gz);
              const nx = -landSlope.gx * invN;
              const ny = invN;
              const nz = -landSlope.gz * invN;
              const inVx = landedFromLeap && Math.hypot(prevLeapVx, prevLeapVz) > 0.1 ? prevLeapVx : prevAirVx;
              const inVz = landedFromLeap && Math.hypot(prevLeapVx, prevLeapVz) > 0.1 ? prevLeapVz : prevAirVz;
              const vn = inVx * nx + u.vy * ny + inVz * nz;
              if (vn < 0 || wasSlidingSteep) {
                const projVn = vn < 0 ? vn : 0;
                const outVx = inVx - projVn * nx;
                const outVz = inVz - projVn * nz;
                const outVy = landSlope.gx * outVx + landSlope.gz * outVz;
                if (Math.hypot(outVx, outVz) > 0.15 || Math.abs(outVy) > 0.15) {
                  u.y = groundY;
                  u.vy = outVy;
                  u.airVx = outVx;
                  u.airVz = outVz;
                  u._drxVx = outVx;
                  u._drxVz = outVz;
                  u.onGround = false;
                  u.leapTimer = 0;
                  u.leapVx = 0;
                  u.leapVz = 0;
                  u.hasLeapedInAir = false;
                  u._physSlideTimer = 0.20;
                  deflectedOnSteepSlope = true;
                }
              }
            }
          }
          if (!deflectedOnSteepSlope && u.y <= groundY) {
            const impactVy = u.vy || 0;
            u._physSlideTimer = 0;
            u.y = groundY;
            u.vy = 0;
            u.onGround = true;
            if (!wasOnGround && (PHYSICS_PARAMS.p_fallingDamage || 0) > 0 && !this.drxRemoteActive && !u.dead) {
              const inWater = Boolean(this.mapDef?.hasWater && groundY < (this.mapDef.waterLevel ?? -1.5) + 0.15);
              const fallSpeed = Math.abs(impactVy);
              if (!inWater && fallSpeed > 15.0) {
                const minDmg = PHYSICS_PARAMS.p_minfallDamage || 25;
                const fallDmg = Math.max(minDmg, Math.round((fallSpeed - 15.0) * 14));
                this._damageUnit(u, fallDmg, null, false);
              }
            }
            u.airVx = 0;
            u.airVz = 0;
            u.hasLeapedInAir = false;
            u.isJumpAirborne = false;
            u.leapTimer = 0;
            u.leapVx = 0;
            u.leapVz = 0;
            if (landedFromLeap && (Math.abs(prevLeapVx) > 0.05 || Math.abs(prevLeapVz) > 0.05)) {
              // Preserve leap momentum on touchdown so p_groundfriction (10.0) coasts smoothly (294 -> 242 -> 180 SB/s)
              u._drxVx = prevLeapVx;
              u._drxVz = prevLeapVz;
              u._leapCoastTimer = 0.35;
            } else if (this.drxRemoteActive && !this.isNativeDemo && u === this.player && !wasOnGround && impactVy < -0.5) {
              // Official game64.so Phys_ClipVelocity on walkable-slope touchdown:
              // project incoming 3D velocity (vx, impactVy, vz) onto terrain normal N = (-gx, 1, -gz)/|N|.
              const landS = getTerrainSlopeInfo(this, u.x, u.z, 0.35);
              const invN = 1.0 / Math.hypot(landS.gx, 1.0, landS.gz);
              const nx = -landS.gx * invN;
              const ny = invN;
              const nz = -landS.gz * invN;
              const vn = prevAirVx * nx + impactVy * ny + prevAirVz * nz;
              if (vn < 0) {
                u._drxVx = prevAirVx - vn * nx;
                u._drxVz = prevAirVz - vn * nz;
              } else {
                u._drxVx = prevAirVx;
                u._drxVz = prevAirVz;
              }
            } else if (this.drxRemoteActive && !this.isNativeDemo && (Math.abs(prevAirVx) > 0.05 || Math.abs(prevAirVz) > 0.05)) {
              // Preserve horizontal jump velocity on landing so p_groundfriction coasts smoothly during b-hop chains
              u._drxVx = prevAirVx;
              u._drxVz = prevAirVz;
            }
            if (!wasOnGround) {
              u.lastLandedAt = this.time;
              const landDurSec = (PHYSICS_PARAMS.p_landDuration || 100) / 1000;
              u.landTimer = landDurSec;
              if (landedFromLeap && u.faction !== 'beast') {
                u.leapCooldown = Math.max(u.leapCooldown || 0, 0.35);
              }
              u.sprintRegenDelay = Math.max(
                u.sprintRegenDelay || 0,
                (PHYSICS_PARAMS.p_sprintRegainLandDelay || 200) / 1000
              );
              u.camLandDip = 0.12;
              const landStepCue =
                u.classId === 'ballista'
                  ? 'step_ballista'
                  : u.classId === 'catapult'
                    ? 'step_catapult'
                    : u.classId === 'behemoth'
                      ? 'step_behemoth'
                      : u.classId === 'legionnaire'
                        ? 'step_human_heavy'
                        : u.faction === 'beast'
                          ? 'step_beast_light'
                          : 'step_human_light';
              if (u.isPlayer && this.sfx) {
                this.sfx.play(landStepCue, 0.16);
              } else if (typeof this.sfx?.playAt === 'function') {
                this.sfx.playAt(landStepCue, u.x, u.z, 0.10, 28);
              }
            }
          }
        }
      } else {
        u.y = groundY;
        u.hasLeapedInAir = false;
        u.isJumpAirborne = false;
      }

      // Ground friction bleeds bunny-hop momentum once the landing re-jump window expires
      if (u.onGround && (u.bhopSpeedBonus || 0) > 0) {
        const bhopWindowSec = (PHYSICS_PARAMS.p_bhopWindowMs || 165) / 1000;
        if (this.time - (u.lastLandedAt ?? -99) > bhopWindowSec) {
          u.bhopSpeedBonus *= Math.exp(-12.0 * dt);
          if (u.bhopSpeedBonus < 0.05) {
            u.bhopSpeedBonus = 0;
            u.bhopChain = 0;
          }
        }
      }

      this._stepEntityAnim(u, dt);
    }

    this._resolveCollisions();
    for (const u of this.units) {
      if (!u.dead) {
        u.prevX = u.x;
        u.prevZ = u.z;
      }
    }
    this._updateProjectiles(dt);

    // 6. Particles, Beams, AoE Zones & Floating Texts
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const fx = this.particles[i];
      fx.life -= dt;
      if (fx.life <= 0) {
        const lastIdx = this.particles.length - 1;
        if (i < lastIdx) this.particles[i] = this.particles[lastIdx];
        this.particles.pop();
        continue;
      }
      const g = fx.gravity !== undefined ? fx.gravity : 14;
      fx.vy -= g * dt;
      if (fx.drag > 0) {
        const damp = Math.exp(-fx.drag * dt);
        fx.vx *= damp;
        fx.vy *= damp;
        fx.vz *= damp;
      }
      fx.x += fx.vx * dt;
      fx.y += fx.vy * dt;
      fx.z += fx.vz * dt;
      if (fx.spin) {
        fx.angle = (fx.angle || 0) + fx.spin * dt;
      }
      if (fx.sizeStart !== undefined && fx.sizeEnd !== undefined && fx.maxLife > 0) {
        const age = clamp(1.0 - fx.life / fx.maxLife, 0, 1);
        fx.size = fx.sizeStart + (fx.sizeEnd - fx.sizeStart) * age;
      }
    }
    for (let i = this.beams.length - 1; i >= 0; i--) {
      this.beams[i].life -= dt;
      if (this.beams[i].life <= 0) this.beams.splice(i, 1);
    }
    for (let i = this.aoeZones.length - 1; i >= 0; i--) {
      this.aoeZones[i].life -= dt;
      if (this.aoeZones[i].life <= 0) this.aoeZones.splice(i, 1);
    }
    for (let i = this.floatingTexts.length - 1; i >= 0; i--) {
      const ft = this.floatingTexts[i];
      ft.life -= dt;
      ft.y += 1.65 * dt;
      if (ft.life <= 0) this.floatingTexts.splice(i, 1);
    }
    for (let i = this.events.length - 1; i >= 0; i--) {
      if (this.events[i].until <= this.time) {
        this.events.splice(i, 1);
        this.eventVersion = (this.eventVersion || 0) + 1;
      }
    }
    if (Array.isArray(this.voicePings)) {
      for (let i = this.voicePings.length - 1; i >= 0; i--) {
        this.voicePings[i].life -= dt;
        if (this.voicePings[i].life <= 0) {
          this.voicePings.splice(i, 1);
        }
      }
    }
    if (this.activeVote && this.activeVote.active) {
      this.activeVote.timeLeft = Math.max(0, (this.activeVote.timeLeft || 0) - dt);
      if (this.activeVote.timeLeft <= 0) {
        if (this.activeVote.yesVotes > this.activeVote.noVotes) {
          this._executePassedVote(this.activeVote);
        } else {
          this.activeVote.active = false;
          this.activeVote.passed = false;
        }
      }
    }
    if (this.tutorialState && this.tutorialState.active && !this.tutorialState.completed && this.player) {
      const p = this.player;
      const idx = this.tutorialState.stepIndex;
      const step = this.tutorialState.steps?.[idx];
      if (step) {
        if (
          idx === 0 &&
          typeof step.triggerX === 'number' &&
          dist2D(p.x, p.z, step.triggerX, step.triggerZ) <= (step.radius || 5.5)
        ) {
          this.advanceTutorialStep();
        } else if (idx === 1 && (!p.onGround || (p.bhopSpeedBonus || 0) > 0)) {
          this.advanceTutorialStep();
        } else if (idx === 2 && (p.blocking || (p.leapTimer || 0) > 0)) {
          this.advanceTutorialStep();
        } else if (idx === 3 && ((p.activeSlot === 2 && (p.rangedCooldown || 0) > 0) || (p.itemCooldown || 0) > 0 || (p.packCooldown || 0) > 0)) {
          this.advanceTutorialStep();
        }
      }
    }
    if (this.footyBall) {
      const fb = this.footyBall;
      fb.x += (fb.vx || 0) * dt;
      fb.z += (fb.vz || 0) * dt;
      const damp = Math.exp(-1.1 * dt);
      fb.vx = (fb.vx || 0) * damp;
      fb.vz = (fb.vz || 0) * damp;
      const maxB = this.worldHalf - 6;
      if (fb.x < -maxB) {
        fb.x = -maxB;
        fb.vx = Math.abs(fb.vx) * 0.75;
      } else if (fb.x > maxB) {
        fb.x = maxB;
        fb.vx = -Math.abs(fb.vx) * 0.75;
      }
      if (fb.z < -maxB) {
        fb.z = -maxB;
        fb.vz = Math.abs(fb.vz) * 0.75;
      } else if (fb.z > maxB) {
        fb.z = maxB;
        fb.vz = -Math.abs(fb.vz) * 0.75;
      }
      fb.y = this.heightAt(fb.x, fb.z) + 0.9;

      // Dribble nudge if a unit walks directly into the Footy Ball
      for (const u of this.units) {
        if (u.dead || u.inCommanderSeat || u.isWorker) continue;
        const d = dist2D(u.x, u.z, fb.x, fb.z);
        if (d > 0.01 && d <= (u.radius || 0.9) + (fb.radius || 1.6)) {
          this.kickFootyBall(u, fb.x - u.x, fb.z - u.z, 14);
          break;
        }
      }

      const enemyHq = this.teams.enemy?.hq;
      const allyHq = this.teams.ally?.hq;
      let scoredOnTeam = null;
      let scoredHq = null;
      if (enemyHq && enemyHq.hp > 0 && dist2D(fb.x, fb.z, enemyHq.x, enemyHq.z) <= 15.0) {
        scoredOnTeam = 'enemy';
        scoredHq = enemyHq;
      } else if (allyHq && allyHq.hp > 0 && dist2D(fb.x, fb.z, allyHq.x, allyHq.z) <= 15.0) {
        scoredOnTeam = 'ally';
        scoredHq = allyHq;
      }
      if (scoredOnTeam && scoredHq) {
        const scoringTeam = scoredOnTeam === 'enemy' ? 'ally' : 'enemy';
        this.footyScore[scoringTeam] = (this.footyScore[scoringTeam] || 0) + 1;
        const kicker = fb.lastKicker || this.player;
        if (kicker) {
          kicker.personalGold = (kicker.personalGold || 0) + 500;
          this._grantXP(kicker, 250);
        }
        const goalDmg = Math.max(1000, Math.round(scoredHq.maxHp * 0.25));
        this._damageBuilding(scoredHq, goalDmg, kicker);
        if (this.sfx) {
          this.sfx.play('horn', 0.30);
        }
        this.pushEvent(
          `[FOOTY GOAL!] ${kicker ? kicker.name : 'Warrior'} scored a Goal! (${this.footyScore.ally} - ${this.footyScore.enemy})`,
          scoringTeam
        );
        fb.x = 0;
        fb.z = 0;
        fb.y = this.heightAt(0, 0) + 0.9;
        fb.vx = 0;
        fb.vy = 0;
        fb.vz = 0;
      }
    }
    if (this.scriptMode === 'tag' && this.tagState?.active) {
      this.tagState.transferCooldown = Math.max(0, (this.tagState.transferCooldown || 0) - dt);
      let holder = this.units.find((u) => u.id === this.tagState.holderId && !u.dead);
      if (!holder) {
        holder = this.player && !this.player.dead ? this.player : this.units.find((u) => !u.isWorker && !u.dead);
        if (holder) this.tagState.holderId = holder.id;
      }
      if (holder) {
        holder.hp = Math.min(holder.maxHp, holder.hp + 12.0 * dt);
        this.tagState.tagTimer = (this.tagState.tagTimer ?? 10.0) - dt;
        if (this.tagState.tagTimer <= 0) {
          this.tagState.tagTimer = 10.0;
          const tk = holder.team || 'ally';
          this.tagState.scores[tk] = (this.tagState.scores[tk] || 0) + 1;
          holder.personalGold = (holder.personalGold || 0) + 200;
          this.pushEvent(
            `[TAG!] ${holder.name} held the Tag Crown for 10s (+1 Point & +200 Gold)!`,
            tk
          );
        }
      }
    }
    if (Array.isArray(this.goodieBags)) {
      for (let i = this.goodieBags.length - 1; i >= 0; i--) {
        const bag = this.goodieBags[i];
        if (!bag || bag.collected) {
          this.goodieBags.splice(i, 1);
          continue;
        }
        bag.life -= dt;
        if ((bag.armTimer || 0) > 0) {
          bag.armTimer = Math.max(0, bag.armTimer - dt);
        } else if (!bag.isRemoteBag) {
          for (const u of this.units) {
            if (u.dead || u.inCommanderSeat || u.isWorker || u.isNPC) continue;
            if (dist2D(u.x, u.z, bag.x, bag.z) <= 2.4) {
              this.pickupGoodieBag(u, bag);
              break;
            }
          }
        }
        if (bag.collected || bag.life <= 0) {
          this.goodieBags.splice(i, 1);
        }
      }
    }
    if (this.demoRecording) {
      this.recordDemoFrame();
    } else if (this.demoPlaying && this.demoFrames.length > 0) {
      const f = this.demoFrames[this.demoPlayIndex % this.demoFrames.length];
      this.applyDemoFrame(f);
      this.demoPlayIndex = (this.demoPlayIndex + 1) % this.demoFrames.length;
    }
  }

  _updateNPCs(dt) {
    if (this.drxRemoteActive) {
      // In live DRX or native .demo replay, wilderness NPCs are server/demo-authoritative;
      // smoothly interpolate toward netTargetX/Y/Z and never run local offline aggro/attack/respawn AI.
      const npcBlend = 1.0 - Math.exp(-12.0 * dt);
      const npcYawBlend = 1.0 - Math.exp(-14.0 * dt);
      for (const npc of this.npcs) {
        if (npc.hitFlash > 0) npc.hitFlash = Math.max(0, npc.hitFlash - dt);
        if (npc.attackAnim > 0) npc.attackAnim = Math.max(0, npc.attackAnim - dt * 3.5);
        if (typeof npc.netTargetX === 'number' && typeof npc.netTargetZ === 'number') {
          const dx = npc.netTargetX - npc.x;
          const dz = npc.netTargetZ - npc.z;
          const d = Math.hypot(dx, dz);
          if (d > 18.0) {
            npc.x = npc.netTargetX;
            npc.z = npc.netTargetZ;
          } else if (d > 1e-4) {
            npc.x += dx * npcBlend;
            npc.z += dz * npcBlend;
          }
        }
        if (typeof npc.netTargetYaw === 'number') {
          const dyaw = wrapAngle(npc.netTargetYaw - (npc.yaw || 0));
          npc.yaw = wrapAngle((npc.yaw || 0) + dyaw * npcYawBlend);
        }
        npc.y = typeof npc.netTargetY === 'number'
          ? npc.y + (npc.netTargetY - npc.y) * npcYawBlend
          : this.heightAt(npc.x, npc.z);
        this._stepEntityAnim(npc, dt);
        npc.prevX = npc.x;
        npc.prevZ = npc.z;
      }
      return;
    }
    for (const npc of this.npcs) {
      if (npc.dead) {
        this._stepEntityAnim(npc, dt);
        npc.respawnTimer -= dt;
        if (npc.respawnTimer <= 0) {
          const rawNx = npc.homeX + (Math.random() - 0.5) * 4;
          const rawNz = npc.homeZ + (Math.random() - 0.5) * 4;
          const clear = this.nav.findNearestWalkablePoint(rawNx, rawNz, npc.radius, 12);
          npc.x = clear.x;
          npc.z = clear.z;
          npc.y = this.heightAt(npc.x, npc.z);
          npc.hp = npc.maxHp;
          npc.dead = false;
          this._initAnimState(npc);
        }
        continue;
      }
      if (npc.hitFlash > 0) npc.hitFlash -= dt;
      if (npc.attackCooldown > 0) npc.attackCooldown -= dt;
      if (npc.attackAnim > 0) npc.attackAnim = Math.max(0, npc.attackAnim - dt * 3.5);
      if (npc.slowTimer > 0) npc.slowTimer -= dt;
      if ((npc.stunTimer || 0) > 0) {
        npc.stunTimer = Math.max(0, npc.stunTimer - dt);
        npc.pendingAttackTimer = 0;
        npc.pendingAttackTargetId = null;
        npc.isMoving = false;
        npc.moveDirX = 0;
        npc.moveDirZ = 0;
        npc.y = this.heightAt(npc.x, npc.z);
        this._stepEntityAnim(npc, dt);
        npc.prevX = npc.x;
        npc.prevZ = npc.z;
        continue;
      }
      npc.isMoving = false;
      npc.moveDirX = 0;
      npc.moveDirZ = 0;

      const distHome = dist2D(npc.x, npc.z, npc.homeX, npc.homeZ);
      const leashRange = npc.def.leashRange || 28;
      if (distHome >= leashRange) {
        npc.returningHome = true;
        npc.aggroTargetId = null;
        npc.aggroMemoryTimer = 0;
        npc.pendingAttackTimer = 0;
        npc.pendingAttackTargetId = null;
      }
      if (npc.returningHome) {
        if (npc.hp < npc.maxHp) {
          npc.hp = Math.min(npc.maxHp, npc.hp + npc.maxHp * 0.12 * dt);
        }
        if (distHome <= 3.0) {
          npc.returningHome = false;
        }
      }

      if ((npc.aggroMemoryTimer || 0) > 0) {
        npc.aggroMemoryTimer = Math.max(0, npc.aggroMemoryTimer - dt);
        if (npc.aggroMemoryTimer <= 0) npc.aggroTargetId = null;
      }

      let target = null;
      if (!npc.returningHome) {
        // Ranged-pull retaliation aggro: pursue attacker who damaged this NPC even outside aggroRange (up to leashRange)
        if (npc.aggroTargetId != null) {
          const pulled = this.units.find(
            (u) => u.id === npc.aggroTargetId && !u.dead && !u.inCommanderSeat && !u.duelSpectating && !u.isWorker
          );
          if (pulled && dist2D(pulled.x, pulled.z, npc.homeX, npc.homeZ) <= leashRange + 14) {
            target = pulled;
          } else {
            npc.aggroTargetId = null;
          }
        }
        if (!target) {
          let bestD = npc.def.aggroRange;
          for (const u of this.units) {
            if (u.dead || u.inCommanderSeat || u.duelSpectating || u.isWorker) continue;
            const d = dist2D(npc.x, npc.z, u.x, u.z);
            const detectCap = (u.camoTimer || 0) > 0 ? bestD * 0.45 : bestD;
            if (d < detectCap) {
              bestD = d;
              target = u;
            }
          }
        }
      }

      const atkRange = npc.def.attackRange || 2.0;

      // Resolve pending melee windup impact (authentic .object impactMs windup + facing cone + 3D vertical Y check)
      if ((npc.pendingAttackTimer || 0) > 0) {
        npc.pendingAttackTimer -= dt;
        if (npc.pendingAttackTimer <= 0) {
          const hitTarget = this.units.find(
            (u) => u.id === npc.pendingAttackTargetId && !u.dead && !u.inCommanderSeat && !u.duelSpectating
          );
          npc.pendingAttackTargetId = null;
          if (hitTarget) {
            const dx = hitTarget.x - npc.x;
            const dz = hitTarget.z - npc.z;
            const d = Math.hypot(dx, dz);
            const hb = getUnitHitbox3D(hitTarget);
            const hbDist = hb ? pointToOBBSignedDist2D(npc.x, npc.z, hb) : d - (hitTarget.radius || 0.3);
            const nfx = Math.sin(npc.yaw);
            const nfz = Math.cos(npc.yaw);
            const aimDot = d > 0.05 ? (dx * nfx + dz * nfz) / d : 1.0;
            const npcMinY = (npc.y || 0) - 0.85;
            const npcMaxY = (npc.y || 0) + 3.2 * (npc.scale || 1);
            const inVert = !hb || (npcMaxY >= hb.minY && npcMinY <= hb.maxY);
            if (inVert && hbDist <= atkRange + 0.55 && aimDot >= 0.25) {
              // Authentic Nomad / Human Shield Block vs Monkit Spear & NPC Melee Attacks (REQ-048)!
              const tfx = Math.sin(hitTarget.yaw);
              const tfz = Math.cos(hitTarget.yaw);
              const faceDot = (-dx * tfx + -dz * tfz) / (d || 1);
              if (
                hitTarget.blocking &&
                hitTarget.stunTimer <= 0 &&
                !npc.def.unblockable &&
                faceDot >= -0.65
              ) {
                const blockPower = clamp(
                  (hitTarget.def?.blockPower ?? 0.75) + (hitTarget.bonusBlockPower || 0),
                  0,
                  0.92
                );
                const chip = Math.max(1, Math.round(npc.def.damage * (1 - blockPower)));
                hitTarget.stamina = Math.max(0, hitTarget.stamina - 8);
                const activeParry = (hitTarget.blockParryTimer ?? 0) > 0;
                this._damageUnit(hitTarget, chip, npc, true);
                this._spawnShieldBlockEffect(hitTarget, npc.x, npc.z, activeParry);
                const npcBlockStun = activeParry ? 1.25 : 1.0;
                npc.stunTimer = Math.max(npc.stunTimer || 0, npcBlockStun);
                npc.attackCooldown = Math.max(npc.attackCooldown || 0, npcBlockStun + 0.35);
                this._triggerActionAnim(npc, 'wound', Math.min(0.62, npcBlockStun), 0.08);
                if (hitTarget.isPlayer) {
                  this.sfx.play('block', activeParry ? 0.34 : 0.30);
                  this.addFloatingText(
                    hitTarget.x,
                    hitTarget.y + 2.32,
                    hitTarget.z,
                    activeParry ? 'PARRIED!' : 'BLOCKED!',
                    '#38bdf8'
                  );
                } else if (typeof this.sfx.playAt === 'function') {
                  this.sfx.playAt('block', hitTarget.x, hitTarget.z, 0.18, 36);
                }
              } else {
                this._damageUnit(hitTarget, npc.def.damage, npc, false);
              }
            }
          }
        }
      }

      const stopReach = Math.max(
        0.85,
        atkRange * 0.72 + (target ? target.radius : 0.85) * 0.55
      );
      if (target) {
        const shouldFlee =
          ((npc.def.fleeChance || 0) > 0 && npc.hp / Math.max(1, npc.maxHp) <= (npc.def.fleeThreshhold ?? 0.5)) ||
          (npc.def.attackMeleeChance === 0 && (npc.def.attackMissileChance || 0) === 0);
        if (shouldFlee) {
          const awayX = npc.x + (npc.x - target.x);
          const awayZ = npc.z + (npc.z - target.z);
          this._steerTowards(npc, awayX, awayZ, 0.5, dt);
          npc.y = this.heightAt(npc.x, npc.z);
          this._stepEntityAnim(npc, dt);
          continue;
        }
        const dx = target.x - npc.x;
        const dz = target.z - npc.z;
        const d = Math.hypot(dx, dz);
        // Official NPC ranged missile attack (e.g. Kongor npc_boulder, Monkit human_bow)
        const invCandidates = [npc.def.forceInventory0, npc.def.forceInventory1].filter(
          (k) => k && !String(k).includes('melee')
        );
        const missileKey = invCandidates[0] || null;
        if (
          missileKey &&
          (npc.def.attackMissileChance || 0) > 0 &&
          d > atkRange &&
          d <= 24.0 &&
          npc.attackCooldown <= 0 &&
          (npc.pendingAttackTimer || 0) <= 0
        ) {
          npc.yaw = Math.atan2(dx, dz);
          npc.attackCooldown = npc.def.attackCooldown || 1.4;
          npc.attackAnim = 1.0;
          const mWep = Object.values(WEAPON_DEFS).find((w) => w?.objectKey === missileKey) || WEAPON_DEFS.bow;
          const mSpd = Math.min(48, Math.max(18, mWep?.speed || 26));
          const mGrav = mWep?.gravity || 12.0;
          const flightT = d / Math.max(1, mSpd);
          const dy = (target.y + 1.0) - (npc.y + 1.5);
          const vy = dy / Math.max(0.1, flightT) + 0.5 * mGrav * flightT;
          const spawnOff = Math.max(1.25, (npc.radius || 0.9) + 0.95);
          const spX = npc.x + (dx / (d || 1)) * spawnOff;
          const spY = npc.y + 1.5;
          const spZ = npc.z + (dz / (d || 1)) * spawnOff;
          const mDmg = mWep?.damage || npc.def.damage || 45;
          this.projectiles.push({
            id: this.nextEntityId++,
            ownerId: npc.id,
            team: 'npc',
            weaponId: mWep?.id || 'bow',
            x: spX,
            y: spY,
            z: spZ,
            prevX: spX,
            prevY: spY,
            prevZ: spZ,
            vx: (dx / (d || 1)) * mSpd,
            vy,
            vz: (dz / (d || 1)) * mSpd,
            gravity: mGrav,
            bounce: Number(mWep?.bounce || 0),
            bouncesLeft: Number(mWep?.bounce || 0) > 0 ? 2 : 0,
            hitWorld: mWep?.hitWorld || 'die',
            life: Math.max(2.0, flightT + 1.5),
            baseDamage: mDmg,
            damage: mDmg,
            unitPierce: mWep?.unitPierce ?? 1.0,
            bldPierce: mWep?.bldPierce ?? 0.5,
            siegePierce: mWep?.siegePierce ?? 1.0,
            splash: mWep?.splash || 0,
            unblockable: Boolean(mWep?.fx?.unblockable),
            damageFlags: Array.isArray(mWep?.damageFlags) ? mWep.damageFlags : [],
            hitIds: new Set(),
            fx: mWep?.fx || {},
            color: mWep?.color || [0.9, 0.7, 0.3],
          });
          continue;
        }
        const arrived = this._steerTowards(npc, target.x, target.z, stopReach, dt);
        const hb = getUnitHitbox3D(target);
        const hbDist = hb ? pointToOBBSignedDist2D(npc.x, npc.z, hb) : d - (target.radius || 0.85);
        const npcMinY = (npc.y || 0) - 0.85;
        const npcMaxY = (npc.y || 0) + 3.2 * (npc.scale || 1);
        const inVert = !hb || (npcMaxY >= hb.minY && npcMinY <= hb.maxY);
        if (inVert && (arrived || hbDist <= atkRange) && hbDist <= atkRange) {
          npc.yaw = Math.atan2(dx, dz);
          if (npc.attackCooldown <= 0 && (npc.pendingAttackTimer || 0) <= 0) {
            npc.attackCooldown = npc.def.attackCooldown || 1.05;
            npc.attackAnim = 1.0;
            npc.pendingAttackTimer = Math.max(0.05, (npc.def.impactMs || 380) / 1000);
            npc.pendingAttackTargetId = target.id;
            this._triggerActionAnim(npc, 'melee_1', 0.68, 0.10);
            if (typeof this.sfx.playAt === 'function') {
              const npcAtkCue =
                npc.npcType === 'kongor'
                  ? 'npc_kongor_atk'
                  : npc.npcType === 'bearloth'
                    ? 'npc_bearloth_atk'
                    : npc.npcType === 'oschore'
                      ? 'npc_oschore_atk'
                      : npc.npcType === 'chiprel'
                        ? 'npc_chiprel_atk'
                        : 'npc_monkit_atk';
              this.sfx.playAt(npcAtkCue, npc.x, npc.z, 0.2, 54);
            }
          }
        }
      } else if (npc.returningHome || distHome > 6.5) {
        this._steerTowards(npc, npc.homeX, npc.homeZ, 1.8, dt);
      } else {
        npc.wanderTimer -= dt;
        if (npc.wanderTimer <= 0) {
          npc.wanderTimer = 2 + Math.random() * 3;
          npc.wanderAngle = Math.random() * Math.PI * 2;
        }
        const tx = npc.homeX + Math.cos(npc.wanderAngle) * 4.5;
        const tz = npc.homeZ + Math.sin(npc.wanderAngle) * 4.5;
        this._steerTowards(npc, tx, tz, 0.8, dt);
      }

      if (npc.isMoving) npc.walkPhase += dt * 7.5;
      npc.y = this.heightAt(npc.x, npc.z);
      this._stepEntityAnim(npc, dt);
      npc.prevX = npc.x;
      npc.prevZ = npc.z;
    }
  }

  _updateProjectiles(dt) {
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const p = this.projectiles[i];
      p.life -= dt;
      if (p.life <= 0) {
        if (!p.isRemoteProjectile && p.splash > 0) {
          const expShooter = this.units.find((u) => u.id === p.ownerId) || null;
          this._explodeProjectile(p, expShooter);
        }
        this.projectiles.splice(i, 1);
        continue;
      }
      if (p.isRemoteProjectile) {
        p.prevX = p.x;
        p.prevY = p.y;
        p.prevZ = p.z;
        const blend = Math.min(1.0, dt * 24.0);
        if (typeof p.netTargetX === 'number') {
          p.x += (p.netTargetX - p.x) * blend;
          p.y += (p.netTargetY - p.y) * blend;
          p.z += (p.netTargetZ - p.z) * blend;
        }
        continue;
      }

      // Tempest gentle homing vortex!
      if (p.homing) {
        const foe = this._findNearestEnemyUnit(p.team, p.x, p.z, 22);
        if (foe) {
          const dx = foe.x - p.x;
          const dy = foe.y + 1.2 - p.y;
          const dz = foe.z - p.z;
          const len = Math.hypot(dx, dy, dz) || 1;
          p.vx += ((dx / len) * p.speed - p.vx) * 2.8 * dt;
          p.vy += ((dy / len) * p.speed - p.vy) * 2.8 * dt;
          p.vz += ((dz / len) * p.speed - p.vz) * 2.8 * dt;
        }
      }

      p.prevX = p.x;
      p.prevY = p.y;
      p.prevZ = p.z;
      p.vy -= p.gravity * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      const horizSpd = Math.hypot(p.vx, p.vz);
      p.yaw = Math.atan2(p.vx, p.vz);
      p.pitch = -Math.atan2(p.vy, horizSpd);
      if (p.spinSpeed) {
        p.spinRoll = (p.spinRoll || 0) + p.spinSpeed * dt;
      }

      const fxCfg = p.fx || {};
      if (p.trailPoints) {
        p.trailPoints.push({ x: p.x, y: p.y, z: p.z });
        const maxPts = fxCfg.ribbonMaxPoints || 10;
        while (p.trailPoints.length > maxPts) {
          p.trailPoints.shift();
        }
      }

      // Billowing flipbook fire/smoke plumes (Beast Blaze blaze_trail.efx, Incinerator, Ember, Fireball, Catapult)
      if (fxCfg.plumeFlipbook && fxCfg.plumeInterval > 0) {
        p.plumeTimer = (p.plumeTimer || 0) + dt;
        while (p.plumeTimer >= fxCfg.plumeInterval) {
          p.plumeTimer -= fxCfg.plumeInterval;
          const isBlaze = p.weaponId === 'beast_blaze' || p.weaponId === 'blaze';
          const isSmokeRock = p.weaponId === 'boulder_hurl';
          const ageFrac = p.maxLife > 0 ? clamp(1.0 - p.life / p.maxLife, 0, 1) : 0;
          const startSize = (fxCfg.plumeSizeStart || 0.42) * (isBlaze ? 0.85 + ageFrac * 0.75 : 1.0);
          const endSize = (fxCfg.plumeSizeEnd || 1.85) * (isBlaze ? 0.75 + ageFrac * 0.65 : 1.0);
          const pLife = fxCfg.plumeLife || 0.42;
          this._pushFxParticle({
            x: p.x + (Math.random() - 0.5) * 0.16,
            y: p.y + (Math.random() - 0.5) * 0.16,
            z: p.z + (Math.random() - 0.5) * 0.16,
            vx: p.vx * (isBlaze ? 0.22 : 0.08) + (Math.random() - 0.5) * 1.6,
            vy: p.vy * (isBlaze ? 0.18 : 0.05) + (isBlaze ? 1.1 : 0.7) + Math.random() * 1.1,
            vz: p.vz * (isBlaze ? 0.22 : 0.08) + (Math.random() - 0.5) * 1.6,
            color: isSmokeRock ? [0.70, 0.64, 0.54] : p.color,
            colorStart: isBlaze
              ? p.weaponId === 'beast_blaze'
                ? [1.0, 0.92, 0.48]
                : [1.0, 0.80, 0.30]
              : undefined,
            colorEnd: isBlaze ? [0.92, 0.24, 0.04] : undefined,
            flipbook: fxCfg.plumeFlipbook,
            sprite: fxCfg.plumeFlipbook[0],
            blend: isSmokeRock ? 'alpha' : 'add',
            alphaPeak: isSmokeRock ? 0.55 : isBlaze ? 0.88 : 0.78,
            size: startSize,
            sizeStart: startSize,
            sizeEnd: endSize,
            gravity: isSmokeRock ? -0.4 : -2.6,
            drag: isBlaze ? 3.1 : 2.2,
            angle: Math.random() * Math.PI * 2,
            spin: (Math.random() - 0.5) * 4.5,
            yaw: p.yaw,
            life: pLife,
            maxLife: pLife,
            tag: p.weaponId === 'beast_blaze' ? 'beast_blaze_plume' : 'proj_plume',
          });
        }
      } else if (fxCfg.trailSprite && fxCfg.trailInterval > 0) {
        p.trailTimer = (p.trailTimer || 0) + dt;
        while (p.trailTimer >= fxCfg.trailInterval) {
          p.trailTimer -= fxCfg.trailInterval;
          const isDust = fxCfg.trailSprite.startsWith('dust_');
          this._pushFxParticle({
            x: p.x,
            y: p.y,
            z: p.z,
            vx: (Math.random() - 0.5) * 1.2,
            vy: (Math.random() - 0.5) * 1.2,
            vz: (Math.random() - 0.5) * 1.2,
            color: isDust ? [0.76, 0.72, 0.64] : p.color,
            sprite: fxCfg.trailSprite,
            blend: isDust ? 'alpha' : 'add',
            alphaPeak: isDust ? 0.48 : 0.85,
            size: 0.28,
            sizeStart: 0.30,
            sizeEnd: isDust ? 0.85 : 0.06,
            gravity: 0,
            drag: 2.0,
            angle: Math.random() * 6.28,
            spin: 3.0,
            yaw: p.yaw,
            life: 0.26,
            maxLife: 0.26,
          });
        }
      }

      let removeProj = false;
      const shooter = this.units.find((u) => u.id === p.ownerId);

      // Chaplain / Summoner ally healing bolts (3D hitbox swept segment check)
      if (p.healAlly > 0) {
        for (const ally of this.units) {
          if (ally.dead || ally.inCommanderSeat || ally.team !== p.team || ally.id === p.ownerId) continue;
          if (ally.hp >= ally.maxHp) continue;
          const hbox = getUnitHitbox3D(ally);
          const hit3d = intersectSegmentOBB3D(p.prevX, p.prevY, p.prevZ, p.x, p.y, p.z, hbox, 0.55);
          if (hit3d) {
            ally.hp = Math.min(ally.maxHp, ally.hp + p.healAlly);
            this._spawnImpactEffect(
              fxCfg.impactFx || 'heal_burst',
              ally.x,
              ally.y + 1.2 * ally.scale,
              ally.z,
              p.color
            );
            if (shooter) {
              shooter.hpHealed = (shooter.hpHealed || 0) + p.healAlly;
              this._awardPersonalGold(shooter, 12);
              this._grantXP(shooter, 8);
              if (shooter.isPlayer) {
                this.addFloatingText(ally.x, ally.y + 2.3, ally.z, `+${p.healAlly}`, '#4ade80');
              }
            }
            removeProj = true;
            break;
          }
        }
      }

      // Enemy units 3D Hitbox check (swept ray vs getUnitHitbox3D + Shield Block Deflection + unitPierce/siegePierce + Coilrifle distScale!)
      if (!p.hitIds) p.hitIds = new Set();
      if (!removeProj) {
        for (const target of this.units) {
          if (
            target.dead ||
            target.inCommanderSeat ||
            target.team === p.team ||
            p.hitIds.has(target.id)
          ) {
            continue;
          }
          const hbox = getUnitHitbox3D(target);
          const projPad = p.splash > 0 ? Math.min(1.05, 0.34 + p.splash * 0.24) : 0.24;
          const projPadY = p.splash > 0 ? projPad : 0.08;
          const hit3d = intersectSegmentOBB3D(
            p.prevX,
            p.prevY,
            p.prevZ,
            p.x,
            p.y,
            p.z,
            hbox,
            projPad,
            projPadY
          );
          if (hit3d) {
            p.hitIds.add(target.id);
            const hitX = hit3d.x;
            const pyAtHit = hit3d.y;
            const hitZ = hit3d.z;
            const pierce = target.def?.isSiege ? (p.siegePierce ?? 1.0) : (p.unitPierce ?? 1.0);
            const rawBase = p.baseDamage ?? p.damage ?? 0;
            let finalDmg = rawBase > 0 ? Math.max(1, Math.round(rawBase * pierce)) : 0;
            if (p.distScale && finalDmg > 0) {
              const travel = dist2D(p.originX, p.originZ, hitX, hitZ);
              finalDmg = Math.round(finalDmg * (1 + clamp(travel / 80, 0, 0.85)));
            }
            const isHeadshot = Boolean(hit3d.headshot && p.splash <= 0 && !target.def?.isSiege && finalDmg > 0);
            if (isHeadshot) {
              finalDmg = Math.round(finalDmg * 1.5);
              if (shooter?.isPlayer) {
                this.addFloatingText(target.x, target.y + 2.55, target.z, `HEADSHOT -${finalDmg}!`, '#f43f5e');
              }
            }

            // Human frontal RMB Shield Block deflects standard non-energy bolts (energy/+no_block bypasses; mortar bounces off shield)
            const tfx = Math.sin(target.yaw);
            const tfz = Math.cos(target.yaw);
            const vHoriz = Math.hypot(p.vx, p.vz) || 1;
            const faceDot = (-p.vx * tfx + -p.vz * tfz) / vHoriz;
            const pFlags = Array.isArray(p.damageFlags) ? p.damageFlags : [];
            const pBypassesBlock =
              pFlags.includes('+energy') ||
              pFlags.includes('energy') ||
              pFlags.includes('+no_block') ||
              (pFlags.length === 0 && Boolean(p.unblockable));
            const pNoReaction = pFlags.includes('+no_reaction') || pFlags.includes('no_reaction');
            if (target.blocking && target.stunTimer <= 0 && !pBypassesBlock && faceDot >= 0.0) {
              if (p.hitBlock === 'bounce' && (p.bouncesLeft || 0) > 0) {
                p.vx = -p.vx * (p.bounce || 0.6);
                p.vz = -p.vz * (p.bounce || 0.6);
                p.vy = Math.max(2.2, Math.abs(p.vy) * (p.bounce || 0.6));
                p.bouncesLeft -= 1;
                p.hitIds.clear();
                this._spawnShieldBlockEffect(target, p.prevX, p.prevZ, false);
                if (shooter?.isPlayer || target.isPlayer) this.sfx.play('block', 0.26);
                break;
              }
              const blockPower = clamp(
                (target.def?.blockPower ?? 0.75) + (target.bonusBlockPower || 0),
                0,
                0.92
              );
              const chip = Math.max(1, Math.round(finalDmg * (1 - blockPower)));
              target.stamina = Math.max(0, target.stamina - 6);
              this._damageUnit(target, chip, shooter, true, { noReaction: pNoReaction });
              this._spawnShieldBlockEffect(target, p.prevX, p.prevZ, false);
              if (shooter?.isPlayer || target.isPlayer) {
                this.sfx.play('block', 0.26);
              } else if (typeof this.sfx.playAt === 'function') {
                this.sfx.playAt('block', target.x, target.z, 0.15, 36);
              }
              removeProj = true;
              break;
            }

            if (p.slowDuration > 0) {
              target.slowTimer = Math.max(target.slowTimer, p.slowDuration);
            }
            if (p.splash > 0) {
              p.x = hitX;
              p.y = pyAtHit;
              p.z = hitZ;
              this._explodeProjectile(p, shooter);
              removeProj = true;
              break;
            }
            this._damageUnit(target, finalDmg, shooter, false, { noReaction: pNoReaction });
            this._applyWeaponOnHitEffects(shooter, target, p, finalDmg);
            if (!p.pierce) {
              removeProj = true;
              break;
            }
          }
        }
      }

      // Wilderness NPC 3D Hitbox check!
      if (!removeProj && p.team !== 'npc') {
        for (const npc of this.npcs) {
          if (npc.dead || npc.id === p.ownerId || p.hitIds.has(npc.id)) continue;
          const hbox = getUnitHitbox3D(npc);
          const hit3d = intersectSegmentOBB3D(
            p.prevX,
            p.prevY,
            p.prevZ,
            p.x,
            p.y,
            p.z,
            hbox,
            0.34
          );
          if (hit3d) {
            p.hitIds.add(npc.id);
            if (p.splash > 0) {
              // Fix NPC double-splash: let _explodeProjectile apply splash damage once!
              p.x = hit3d.x;
              p.y = hit3d.y;
              p.z = hit3d.z;
              this._explodeProjectile(p, shooter);
              removeProj = true;
              break;
            }
            const rawBase = p.baseDamage ?? p.damage ?? 0;
            if (rawBase > 0) {
              const npcDmg = Math.max(1, Math.round(rawBase * (p.unitPierce ?? 1.0)));
              this._damageNPC(npc, npcDmg, shooter);
            }
            if (!p.pierce) {
              removeProj = true;
              break;
            }
          }
        }
      }

      // Enemy planted Demo Packs & Deployables (Landmine, Fire Ward, Motion Sensor, Relocater) vulnerability!
      if (!removeProj && (p.baseDamage ?? p.damage ?? 0) > 0) {
        const hitDmg = Math.max(1, Math.round((p.baseDamage ?? p.damage) * (p.unitPierce ?? 1.0)));
        for (let di = this.demoCharges.length - 1; di >= 0; di--) {
          const dc = this.demoCharges[di];
          if (dc.team === p.team || dc.meleeOnlyVulnerable) continue;
          const dcSeg = distPointToSeg2D(dc.x, dc.z, p.prevX, p.prevZ, p.x, p.z);
          if (dcSeg.dist <= 0.85 && Math.abs(p.y - (dc.y + 0.35)) <= 0.95) {
            dc.hp = (dc.hp ?? 150) - hitDmg;
            if (dc.hp <= 0) {
              this._spawnParticles(dc.x, dc.y + 0.4, dc.z, [1.0, 0.65, 0.2], 8);
              if (shooter?.isPlayer) this.addFloatingText(dc.x, dc.y + 1.5, dc.z, 'DEMO DISARMED!', '#38bdf8');
              this.demoCharges.splice(di, 1);
            }
            removeProj = true;
            break;
          }
        }
      }
      if (!removeProj && (p.baseDamage ?? p.damage ?? 0) > 0) {
        const hitDmg = Math.max(1, Math.round((p.baseDamage ?? p.damage) * (p.unitPierce ?? 1.0)));
        for (let di = this.deployables.length - 1; di >= 0; di--) {
          const dep = this.deployables[di];
          if (dep.team === p.team || dep.inFlight) continue;
          const dSeg = distPointToSeg2D(dep.x, dep.z, p.prevX, p.prevZ, p.x, p.z);
          if (dSeg.dist <= 0.75 && Math.abs(p.y - (dep.y + 0.3)) <= 0.85) {
            dep.hp = (dep.hp ?? 40) - hitDmg;
            if (dep.hp <= 0) {
              if (dep.isVolatile && (dep.unitDamage > 0 || dep.bldgDamage > 0)) {
                const rad = dep.radius || 5.0;
                this._spawnExplosionFx(dep.x, dep.y + 0.5, dep.z, rad * 0.75, [1.0, 0.56, 0.14], false);
                for (const u of this.units) {
                  if (u.dead || u.inCommanderSeat) continue;
                  if (dist2D(dep.x, dep.z, u.x, u.z) <= rad + u.radius && dep.unitDamage > 0) {
                    this._damageUnit(u, dep.unitDamage, shooter, false, { isSplash: true });
                  }
                }
              } else {
                this._spawnParticles(dep.x, dep.y + 0.3, dep.z, [1.0, 0.55, 0.2], 6);
              }
              this.deployables.splice(di, 1);
            }
            removeProj = true;
            break;
          }
        }
      }

      // Enemy building compound SMDL 3D OBB hit check (applying bldPierce)
      if (!removeProj) {
        for (const b of this.buildings) {
          if (b.hp <= 0 || b.team === p.team) continue;
          const hitB = intersectSegmentBuildingOBBs3D(
            p.prevX,
            p.prevY,
            p.prevZ,
            p.x,
            p.y,
            p.z,
            b,
            0.25
          );
          if (hitB) {
            p.x = hitB.x;
            p.y = hitB.y;
            p.z = hitB.z;
            if (p.splash > 0) {
              this._explodeProjectile(p, shooter);
            } else {
              if (
                (p.acidDuration || 0) > 0 ||
                p.weaponId === 'acid' ||
                p.weaponId === 'spit' ||
                p.weaponId === 'poison'
              ) {
                b.corrodedTimer = 4.0;
              }
              const bDmg = Math.max(1, Math.round((p.baseDamage ?? p.damage) * (p.bldPierce ?? p.bldgMult ?? 0.5)));
              this._damageBuilding(b, bDmg, shooter);
              this._spawnImpactEffect(fxCfg.impactFx || 'arrow_impact', p.x, p.y, p.z, p.color);
            }
            removeProj = true;
            break;
          }
        }
      }

      // Solid world props 3D OBB check (trees, rocks, fences, ruins, bunkers, masonry walls via spatial prop hash)
      if (!removeProj) {
        const segMidX = (p.prevX + p.x) * 0.5;
        const segMidZ = (p.prevZ + p.z) * 0.5;
        const segHalf = Math.hypot(p.x - p.prevX, p.z - p.prevZ) * 0.5 + 0.35;
        let bestPropHit = null;
        if (this.nav && typeof this.nav.forEachNearbyPropOBB === 'function') {
          this.nav.forEachNearbyPropOBB(segMidX, segMidZ, segHalf, (prObb) => {
            if (bestPropHit) return;
            const hitPr = intersectSegmentOBB3D(
              p.prevX,
              p.prevY,
              p.prevZ,
              p.x,
              p.y,
              p.z,
              prObb,
              0.04
            );
            if (hitPr) bestPropHit = hitPr;
          });
        }
        if (bestPropHit) {
          p.x = bestPropHit.x;
          p.y = bestPropHit.y;
          p.z = bestPropHit.z;
          if (p.splash > 0) {
            this._explodeProjectile(p, shooter);
          } else {
            this._spawnImpactEffect(fxCfg.impactFx || 'arrow_impact', p.x, p.y, p.z, p.color);
          }
          removeProj = true;
        }
      }

      if (!removeProj && p.y <= this.heightAt(p.x, p.z)) {
        const gY = this.heightAt(p.x, p.z);
        p.y = gY;
        if (p.hitWorld === 'bounce' && (p.bounce || 0) > 0 && (p.bouncesLeft || 0) > 0 && Math.abs(p.vy) > 1.8) {
          // Official game64.so projectile terrain bounce (only when hitWorld === 'bounce': mortar 0.6, summoner 0.5, boulder 0.6)
          p.vy = Math.abs(p.vy) * p.bounce;
          p.vx *= 0.82;
          p.vz *= 0.82;
          p.bouncesLeft -= 1;
          p.y = gY + 0.06;
          this._spawnParticles(p.x, gY + 0.1, p.z, [0.76, 0.72, 0.64], 4);
          if (typeof this.sfx?.playAt === 'function') {
            this.sfx.playAt('mortar_bounce', p.x, p.z, 0.18, 48);
          }
        } else {
          if (p.splash > 0) {
            this._explodeProjectile(p, shooter);
          } else {
            this._spawnImpactEffect(fxCfg.impactFx || 'arrow_impact', p.x, p.y, p.z, p.color);
          }
          removeProj = true;
        }
      }

      if (removeProj) this.projectiles.splice(i, 1);
    }
  }

  _explodeProjectile(p, shooter) {
    const isFlamethrower = p.weaponId === 'beast_blaze' || p.weaponId === 'blaze';
    const isStream = isFlamethrower || p.weaponId === 'fluxgun' || p.weaponId === 'surge' || p.weaponId === 'scepter_heal';
    if (!isStream) {
      if (typeof this.sfx.playAt === 'function') {
        this.sfx.playAt('explosion', p.x, p.z, 0.26, 72);
      } else if (dist2D(p.x, p.z, this.player?.x || 0, this.player?.z || 0) < 55) {
        this.sfx.play('explosion', 0.2);
      }
    }
    const impFx = p.fx?.impactFx;
    if (isFlamethrower) {
      this._spawnImpactEffect(impFx || 'blaze_scorch', p.x, p.y, p.z, p.color);
    } else if (isStream || p.splash <= 2.1) {
      this._spawnImpactEffect(impFx || 'electric_burst', p.x, p.y, p.z, p.color);
    } else {
      const isBlue = p.weaponId === 'pulsegun' || p.weaponId === 'tempest';
      this._spawnExplosionFx(p.x, p.y, p.z, p.splash, p.color, isBlue);
    }
    const blastRadius = Math.max(0.01, p.splash);
    const rawBaseDmg = p.baseDamage ?? p.damage ?? 0;
    // Splash healing for Chaplain Sun Scepter / Summoner Spore Staff / Summon weapon!
    if ((p.healAlly || 0) > 0) {
      for (const ally of this.units) {
        if (ally.dead || ally.inCommanderSeat || ally.team !== p.team || ally.id === p.ownerId) continue;
        const hbox = getUnitHitbox3D(ally);
        const dH = hbox ? Math.max(0, pointToOBBSignedDist2D(p.x, p.z, hbox)) : dist2D(p.x, p.z, ally.x, ally.z);
        const dV = hbox ? (p.y < hbox.minY ? hbox.minY - p.y : p.y > hbox.maxY ? p.y - hbox.maxY : 0) : Math.abs(p.y - (ally.y || 0));
        if (Math.hypot(dH, dV) <= p.splash + (hbox ? 0.15 : ally.radius)) {
          if (ally.hp < ally.maxHp) {
            const actualHeal = Math.min(ally.maxHp - ally.hp, p.healAlly);
            ally.hp += actualHeal;
            if (shooter) shooter.hpHealed = (shooter.hpHealed || 0) + actualHeal;
            this.addFloatingText(ally.x, ally.y + 2.3, ally.z, `+${p.healAlly}`, '#4ade80');
          }
        }
      }
    }
    if (rawBaseDmg <= 0) return;

    const dFlags = Array.isArray(p.damageFlags) ? p.damageFlags : [];
    const hasDmgFlag = (tok) => dFlags.includes(tok) || dFlags.includes('+' + tok);
    const noFalloff = Boolean(p.noFalloff || hasDmgFlag('no_falloff'));
    const noReaction = hasDmgFlag('no_reaction');
    const noSelfSplash = hasDmgFlag('self_none');
    const selfHalf = hasDmgFlag('self_half');

    for (const target of this.units) {
      if (target.dead || target.inCommanderSeat) continue;
      const isSelf = Boolean(shooter && target.id === shooter.id);
      if (target.team === p.team && (!isSelf || noSelfSplash)) continue;
      const hbox = getUnitHitbox3D(target);
      const dH = hbox ? Math.max(0, pointToOBBSignedDist2D(p.x, p.z, hbox)) : dist2D(p.x, p.z, target.x, target.z);
      const dV = hbox ? (p.y < hbox.minY ? hbox.minY - p.y : p.y > hbox.maxY ? p.y - hbox.maxY : 0) : Math.abs(p.y - (target.y || 0));
      const d3 = Math.hypot(dH, dV);
      if (d3 <= p.splash + (hbox ? 0.1 : target.radius)) {
        if (!isSelf && p.slowDuration > 0) target.slowTimer = Math.max(target.slowTimer, p.slowDuration);
        const falloff = noFalloff ? 1.0 : clamp(1.0 - d3 / blastRadius, 0.15, 1.0);
        const pierce = target.def?.isSiege ? (p.siegePierce ?? 1.0) : (p.unitPierce ?? 1.0);
        const selfMult = isSelf ? (selfHalf ? 0.5 : 1.0) : 1.0;
        const unitDmg = Math.max(4, Math.round(rawBaseDmg * pierce * falloff * selfMult));
        this._damageUnit(target, unitDmg, shooter, false, { isSplash: true, noReaction });
        if (!isSelf) this._applyWeaponOnHitEffects(shooter, target, p, unitDmg);
      }
    }
    for (const npc of this.npcs) {
      if (npc.dead || npc.id === p.ownerId || p.team === 'npc') continue;
      const hbox = getUnitHitbox3D(npc);
      const dH = hbox ? Math.max(0, pointToOBBSignedDist2D(p.x, p.z, hbox)) : dist2D(p.x, p.z, npc.x, npc.z);
      const dV = hbox ? (p.y < hbox.minY ? hbox.minY - p.y : p.y > hbox.maxY ? p.y - hbox.maxY : 0) : Math.abs(p.y - (npc.y || 0));
      const d3 = Math.hypot(dH, dV);
      if (d3 <= p.splash + (hbox ? 0.1 : npc.radius)) {
        const falloff = noFalloff ? 1.0 : clamp(1.0 - d3 / blastRadius, 0.15, 1.0);
        const npcDmg = Math.max(4, Math.round(rawBaseDmg * (p.unitPierce ?? 1.0) * falloff));
        this._damageNPC(npc, npcDmg, shooter);
      }
    }
    for (let di = this.demoCharges.length - 1; di >= 0; di--) {
      const dc = this.demoCharges[di];
      if (dc.team === p.team || dc.meleeOnlyVulnerable) continue;
      if (Math.hypot(dc.x - p.x, dc.y - p.y, dc.z - p.z) <= p.splash + 0.6) {
        dc.hp = (dc.hp ?? 150) - Math.max(10, Math.round(rawBaseDmg * (p.unitPierce ?? 1.0)));
        if (dc.hp <= 0) this.demoCharges.splice(di, 1);
      }
    }
    for (let di = this.deployables.length - 1; di >= 0; di--) {
      const dep = this.deployables[di];
      if (dep.team === p.team || dep.inFlight || dep.isVulnerable === false || dep.maxHp === 0) continue;
      if (Math.hypot(dep.x - p.x, dep.y - p.y, dep.z - p.z) <= p.splash + 0.6) {
        dep.hp = (dep.hp ?? 40) - Math.max(10, Math.round(rawBaseDmg * (p.unitPierce ?? 1.0)));
        if (dep.hp <= 0) {
          if (dep.isVolatile && (dep.unitDamage > 0 || dep.bldgDamage > 0)) {
            const rad = dep.radius || 5.0;
            this._spawnExplosionFx(dep.x, dep.y + 0.5, dep.z, rad * 0.75, [1.0, 0.56, 0.14], false);
            for (const u of this.units) {
              if (u.dead || u.inCommanderSeat) continue;
              if (dist2D(dep.x, dep.z, u.x, u.z) <= rad + u.radius && dep.unitDamage > 0) {
                this._damageUnit(u, dep.unitDamage, shooter, false, { isSplash: true });
              }
            }
          }
          this.deployables.splice(di, 1);
        }
      }
    }
    for (const b of this.buildings) {
      if (b.hp <= 0 || b.team === p.team) continue;
      const bParts = getBuildingOBBs(b);
      let d3Min = Infinity;
      for (let pi = 0; pi < bParts.length; pi++) {
        const ob = bParts[pi];
        const dH = Math.max(0, pointToOBBSignedDist2D(p.x, p.z, ob));
        const dV = p.y < ob.minY ? ob.minY - p.y : p.y > ob.maxY ? p.y - ob.maxY : 0;
        d3Min = Math.min(d3Min, Math.hypot(dH, dV));
      }
      if (d3Min <= p.splash || dist2D(p.x, p.z, b.x, b.z) <= p.splash + b.radius) {
        if (
          (p.acidDuration || 0) > 0 ||
          p.weaponId === 'acid' ||
          p.weaponId === 'spit' ||
          p.weaponId === 'poison'
        ) {
          b.corrodedTimer = 4.0;
        }
        const falloff = noFalloff ? 1.0 : clamp(1.0 - d3Min / blastRadius, 0.25, 1.0);
        const bDmg = Math.max(
          4,
          Math.round((p.baseDamage ?? p.damage) * (p.bldPierce ?? p.bldgMult ?? 0.5) * falloff)
        );
        this._damageBuilding(b, bDmg, shooter);
      }
    }
  }

  // Authentic Discrete Per-Swing Worker Mining (5 Redstone / 30 Gold per 0.66s swing) & Construction (600ms / 40 HP per swing)!
  _updateWorker(w, dt) {
    w.isMoving = false;
    w.isWorking = null;
    w.moveDirX = 0;
    w.moveDirZ = 0;
    if (w.stunTimer > 0) return;
    const t = this.teams[w.team];
    const swingInterval = w.mineSwingTime || ECONOMY_PARAMS.worker.mineSwingTime || 0.66;

    if (w.order.type === 'move') {
      w.swingTimer = 0;
      if (this._steerTowards(w, w.order.x, w.order.z, 1.5, dt)) w.order = { type: 'idle' };
      return;
    }

    if (w.order.type === 'build') {
      const b = this.buildings.find((x) => x.id === w.order.targetId && x.hp > 0);
      if (!b || (b.built && b.hp >= b.maxHp)) {
        w.swingTimer = 0;
        w.order = { type: 'idle' };
        return;
      }
      const bObb = getBuildingOBB(b);
      const reachedBuild =
        pointToBuildingOBBDist2D(w.x, w.z, b) <= w.radius + 1.95 ||
        this._steerTowards(w, b.x, b.z, Math.max(b.radius, bObb.boundRadius * 0.85) + 2.1, dt);
      if (reachedBuild) {
        w.attackAnim = 0.25 + ((w.attackAnim + dt * 3) % 0.75);
        w.isWorking = 'construct';
        w.swingTimer = (w.swingTimer || 0) + dt;
        while (w.swingTimer >= swingInterval) {
          w.swingTimer -= swingInterval;
          if (typeof this.sfx.playAt === 'function') {
            this.sfx.playAt('worker_repair', w.x, w.z, 0.1, 30);
          }
          if (!b.built || b.hp < b.maxHp) {
            this._progressBuilding(b, (w.buildRateMs || ECONOMY_PARAMS.worker.buildRateMs) / 1000, w);
          }
          if (b.built && b.hp >= b.maxHp) {
            w.order = { type: 'idle' };
            break;
          }
        }
      } else {
        w.swingTimer = 0;
      }
      return;
    }

    if (w.order.type === 'harvest') {
      const mine = this.mines.find((m) => m.id === w.order.mineId);
      if (!mine || (mine.amount <= 0 && w.carryAmount <= 0)) {
        w.swingTimer = 0;
        w.order = { type: 'idle' };
        return;
      }
      const activeType = w.carryType || mine.type;
      const carryCap =
        activeType === 'gold'
          ? w.carryCapGold || ECONOMY_PARAMS.worker.carryCapGold
          : w.carryCapStone || ECONOMY_PARAMS.worker.carryCapStone;

      const needsResourceDrop =
        w.carryAmount >= carryCap ||
        (mine.amount <= 0 && w.carryAmount > 0) ||
        (w.carryType && w.carryAmount > 0 && w.carryType !== mine.type);
      if (needsResourceDrop) {
        w.swingTimer = 0;
        const drop = this._findNearestDropoff(w.team, w.x, w.z);
        if (!drop) return;
        const dObb = getBuildingOBB(drop);
        const reachedDrop =
          pointToBuildingOBBDist2D(w.x, w.z, drop) <= w.radius + 1.95 ||
          this._steerTowards(w, drop.x, drop.z, Math.max(drop.radius, dObb.boundRadius * 0.85) + 2.1, dt);
        if (reachedDrop) {
          const bonus = Math.round(w.carryAmount * t.incomeMult);
          if (w.carryType === 'redstone') t.redstone += bonus;
          else t.gold += bonus;
          w.goldGathered = (w.goldGathered || 0) + bonus;
          if (w.team === 'ally' && typeof this.sfx.playAt === 'function') {
            this.sfx.playAt('gold_deposit', drop.x, drop.z, 0.14, 38);
          }
          w.carryAmount = 0;
          w.carryType = null;
        }
      } else {
        const reachedMine =
          pointToMineOBBDist2D(w.x, w.z, mine) <= w.radius + 1.65 ||
          this._steerTowards(w, mine.x, mine.z, mine.radius + 1.75, dt);
        if (reachedMine) {
          w.attackAnim = 0.25 + ((w.attackAnim + dt * 3) % 0.75);
          w.isWorking = 'mine';
          w.swingTimer = (w.swingTimer || 0) + dt;
          while (w.swingTimer >= swingInterval && mine.amount > 0 && w.carryAmount < carryCap) {
            w.swingTimer -= swingInterval;
            if (w.carryType && w.carryType !== mine.type) {
              w.carryAmount = 0;
            }
            const perSwing =
              mine.type === 'gold'
                ? w.mineRateGold || ECONOMY_PARAMS.worker.mineRateGold
                : w.mineRateStone || ECONOMY_PARAMS.worker.mineRateStone;
            const room = Math.max(0, carryCap - w.carryAmount);
            const take = Math.min(mine.amount, perSwing, room);
            mine.amount -= take;
            w.carryType = mine.type;
            w.carryAmount += take;
            if (typeof this.sfx.playAt === 'function') {
              this.sfx.playAt('worker_mine', w.x, w.z, 0.11, 30);
            }
          }
        } else {
          w.swingTimer = 0;
        }
      }
    }
  }

  _steerTowards(u, tx, tz, stopDist, dt) {
    if ((u.immobilizedTimer || 0) > 0) {
      u.sprinting = false;
    }
    const prevYaw = u.yaw || 0;
    const res = this.nav.steerEntity(u, tx, tz, stopDist, dt);
    if (u.def?.turnRate > 0 && dt > 0) {
      const maxTurn = u.def.turnRate * dt;
      const dYaw = wrapAngle((u.yaw || 0) - prevYaw);
      if (Math.abs(dYaw) > maxTurn) {
        u.yaw = wrapAngle(prevYaw + Math.sign(dYaw) * maxTurn);
      }
    }
    return res;
  }

  _findNearestDropoff(teamKey, x, z) {
    let best = null;
    let bestD = Infinity;
    for (const b of this.buildings) {
      if (b.team === teamKey && b.hp > 0 && b.built && b.isDropoff) {
        const d = dist2D(x, z, b.x, b.z);
        if (d < bestD) {
          bestD = d;
          best = b;
        }
      }
    }
    return best;
  }

  _findNearestEnemyUnit(teamKey, x, z, maxRange) {
    let best = null;
    let bestD = maxRange;
    for (const u of this.units) {
      if (u.dead || u.inCommanderSeat || u.duelSpectating || u.team === teamKey) continue;
      const d = dist2D(x, z, u.x, u.z);
      const detectCap = (u.camoTimer || 0) > 0 ? bestD * 0.45 : bestD;
      if (d < detectCap) {
        bestD = d;
        best = u;
      }
    }
    return best;
  }

  _respawnBotWithBestUpgrade(u) {
    const t = this.teams[u.team];
    const f = FACTIONS[u.faction];
    let pickDef = f.units[0];
    for (let i = f.units.length - 1; i >= 1; i--) {
      const cand = f.units[i];
      if (
        u.personalGold >= cand.cost &&
        t.tier >= (cand.minTier || 1) &&
        (!cand.reqBuilding || this.hasCompletedBuilding(u.team, cand.reqBuilding))
      ) {
        if (cand.isHealer && Math.random() > 0.32) continue;
        if (cand.isSiege && Math.random() > 0.42) continue;
        pickDef = cand;
        break;
      }
    }

    const utilList = getFactionItems(u.faction, 'utility');
    const tactList = getFactionItems(u.faction, 'tactical');
    const utilityItemId = utilList[0]?.id || null;
    const tacticalItemId = tactList[0]?.id || null;
    const utilCost = utilList[0]?.cost || 0;
    const tactCost = tactList[0]?.cost || 0;
    let remainingGold = Math.max(0, (u.personalGold || 0) - (pickDef.cost || 0));

    // Only equip a paid ranged weapon when combined class + weapon + item cost fits personalGold
    let bestWep = null;
    for (let i = f.weaponPool.length - 1; i >= 0; i--) {
      const wid = f.weaponPool[i];
      const wDef = WEAPON_DEFS[wid];
      if (
        wDef &&
        this.isWeaponUnlocked(u.team, wid) &&
        remainingGold >= (wDef.cost || 0) + utilCost + tactCost
      ) {
        bestWep = wid;
        remainingGold -= wDef.cost || 0;
        break;
      }
    }

    const spawners = this.getSpawnBuildings(u.team);
    const forward = spawners[spawners.length - 1] || null;
    const opts = {
      utilityItemId: remainingGold >= utilCost ? utilityItemId : null,
      tacticalItemId: remainingGold >= utilCost + tactCost ? tacticalItemId : null,
    };
    const res = this.redeployUnit(u, pickDef.id, forward ? forward.id : null, bestWep, opts);
    if (!res || !res.ok || u.dead) {
      // Guaranteed free starter fallback so bots can never soft-lock permanently dead
      this.redeployUnit(u, f.units[0].id, forward ? forward.id : null, f.units[0].defaultWeapon, {
        utilityItemId: null,
        tacticalItemId: null,
        packItemId: null,
      });
    }
  }

  _getStructuralPropOBBs() {
    const props = this.props || [];
    const len = props.length;
    const last = len > 0 ? props[len - 1] : null;
    if (
      this._structuralPropOBBs &&
      this._structuralPropsRef === props &&
      this._structuralPropsLen === len &&
      this._structuralPropsLast === last
    ) {
      return this._structuralPropOBBs;
    }
    const out = [];
    for (let i = 0; i < len; i++) {
      const pr = props[i];
      if (
        pr.kind !== 'ruins_tower' &&
        pr.kind !== 'ruins_bunker' &&
        pr.kind !== 'ruins_building' &&
        pr.kind !== 'ruins_village' &&
        pr.kind !== 'ruins_wall' &&
        pr.kind !== 'stone_wall' &&
        pr.kind !== 'wall' &&
        pr.kind !== 'arch'
      ) {
        continue;
      }
      const prObbs = getPropOBBs(pr, false);
      for (let pi = 0; pi < prObbs.length; pi++) {
        if (prObbs[pi]) out.push(prObbs[pi]);
      }
    }
    this._structuralPropOBBs = out;
    this._structuralPropsRef = props;
    this._structuralPropsLen = len;
    this._structuralPropsLast = last;
    return out;
  }

  _resolveCollisions() {
    const aliveUnits = this._aliveUnitsScratch || (this._aliveUnitsScratch = []);
    const aliveNpcs = this._aliveNpcsScratch || (this._aliveNpcsScratch = []);
    aliveUnits.length = 0;
    aliveNpcs.length = 0;
    for (let i = 0; i < this.units.length; i++) {
      const u = this.units[i];
      if (!u.dead && !u.inCommanderSeat && !u.duelSpectating && !u.isRemotePeer) aliveUnits.push(u);
    }
    for (let i = 0; i < this.npcs.length; i++) {
      const n = this.npcs[i];
      if (!n.dead && !n.isRemoteNpc) aliveNpcs.push(n);
    }
    const half = this.worldHalf || 160;

    const pushEntityFromStatic = (ent) => {
      const entMinY = Number.isFinite(ent.y) ? ent.y : 0;
      const entMaxY = entMinY + 2.1;
      for (let i = 0; i < this.buildings.length; i++) {
        const b = this.buildings[i];
        if (b.hp <= 0) continue;
        const by = b.y || 0;
        const bParts = getBuildingOBBs(b);
        for (let pi = 0; pi < bParts.length; pi++) {
          if (bParts[pi].minY - by > 2.3) continue;
          if (entMaxY < bParts[pi].minY + 0.1 || entMinY > bParts[pi].maxY - 0.1) continue;
          const pushed = resolveCircleOBB2D(ent.x, ent.z, ent.radius, bParts[pi]);
          if (pushed) {
            ent.x = pushed.x;
            ent.z = pushed.z;
          }
        }
      }
      for (let i = 0; i < this.mines.length; i++) {
        const m = this.mines[i];
        if (m.amount <= 0) continue;
        const mParts = getMineOBBs(m);
        for (let pi = 0; pi < mParts.length; pi++) {
          const pushed = resolveCircleOBB2D(ent.x, ent.z, ent.radius, mParts[pi]);
          if (pushed) {
            ent.x = pushed.x;
            ent.z = pushed.z;
          }
        }
      }
      this.nav.forEachNearbyPropOBB(ent.x, ent.z, ent.radius + 0.5, (prObb) => {
        if (entMaxY < prObb.minY + 0.1 || entMinY > prObb.maxY - 0.1) return;
        const pushed = resolveCircleOBB2D(ent.x, ent.z, ent.radius, prObb);
        if (pushed) {
          ent.x = pushed.x;
          ent.z = pushed.z;
        }
      });
      ent.x = clamp(ent.x, -half + 4, half - 4);
      ent.z = clamp(ent.z, -half + 4, half - 4);
    };

    const separatePair = (a, b) => {
      const dx = a.x - b.x;
      const dz = a.z - b.z;
      const dSq = dx * dx + dz * dz;
      if (dSq > 22.0) return;
      const hbA = getUnitHitbox3D(a);
      const hbB = getUnitHitbox3D(b);
      const radA = Math.max(a.radius * 0.9, hbA ? Math.max(hbA.halfX, hbA.halfZ) : a.radius);
      const radB = Math.max(b.radius * 0.9, hbB ? Math.max(hbB.halfX, hbB.halfZ) : b.radius);
      const minD = radA + radB;
      if (dSq >= minD * minD) return;
      const d = Math.sqrt(dSq);
      const ux = d > 1e-4 ? dx / d : 1;
      const uz = d > 1e-4 ? dz / d : 0;
      const overlap = minD - d;
      if (a.blocking && !b.blocking) {
        b.x -= ux * overlap;
        b.z -= uz * overlap;
      } else if (b.blocking && !a.blocking) {
        a.x += ux * overlap;
        a.z += uz * overlap;
      } else if (!a.blocking && !b.blocking) {
        const ma = Math.max(0.25, radA * radA);
        const mb = Math.max(0.25, radB * radB);
        const invSum = 1 / (ma + mb);
        const pushA = overlap * (mb * invSum);
        const pushB = overlap * (ma * invSum);
        a.x += ux * pushA;
        a.z += uz * pushA;
        b.x -= ux * pushB;
        b.z -= uz * pushB;
      }
    };

    for (let pass = 0; pass < 2; pass++) {
      // 1. Units vs Units
      for (let i = 0; i < aliveUnits.length; i++) {
        for (let j = i + 1; j < aliveUnits.length; j++) {
          separatePair(aliveUnits[i], aliveUnits[j]);
        }
      }
      // 2. Units vs Wilderness NPCs (cannot walk through NPCs!)
      for (let i = 0; i < aliveUnits.length; i++) {
        for (let j = 0; j < aliveNpcs.length; j++) {
          separatePair(aliveUnits[i], aliveNpcs[j]);
        }
      }
      // 3. NPCs vs NPCs
      for (let i = 0; i < aliveNpcs.length; i++) {
        for (let j = i + 1; j < aliveNpcs.length; j++) {
          separatePair(aliveNpcs[i], aliveNpcs[j]);
        }
      }
      // 4. Static Buildings, Resource Mines & Solid Props (3D OBBs)
      for (let i = 0; i < aliveUnits.length; i++) {
        pushEntityFromStatic(aliveUnits[i]);
      }
      for (let i = 0; i < aliveNpcs.length; i++) {
        pushEntityFromStatic(aliveNpcs[i]);
      }
    }

    for (let i = 0; i < aliveUnits.length; i++) {
      const u = aliveUnits[i];
      if (u.onGround) {
        const gY = this.heightAt(u.x, u.z, u.y);
        if (u.y - gY > Math.max(0.35, (PHYSICS_PARAMS.p_stepheight || 1.0) * 0.45)) {
          u.onGround = false;
        } else {
          u.y = gY;
        }
      }
    }
    for (let i = 0; i < aliveNpcs.length; i++) {
      const npc = aliveNpcs[i];
      npc.y = this.heightAt(npc.x, npc.z, npc.y);
    }
  }

  _stepRemoteStateEffects(u, dt) {
    if (!this.effectsEngine || !u || u.dead) return;
    const states = u.drxStates;
    if (!states || !states.length || !STATE_TABLE.list.length) return;
    if (this.player) {
      const distSq = (u.x - this.player.x) ** 2 + (u.z - this.player.z) ** 2;
      if (distSq > 95 * 95) return;
    }
    if (!u._stateFxTimers) u._stateFxTimers = {};
    const yMid = u.y + (u.height || 1.8) * 0.48;
    for (let i = 0; i < states.length; i++) {
      const sid = states[i] | 0;
      if (sid <= 0 || sid > STATE_TABLE.list.length) continue;
      const stName = STATE_TABLE.list[sid - 1];
      const def = stName ? STATE_TABLE.defs[stName] : null;
      if (!def || !def.effect) continue;
      const periodMs = Math.max(80, Number(def.effectPeriod?.[0] || def.effectPeriod?.[1] || 150) || 150);
      const nextT = (u._stateFxTimers[sid] || 0) - dt;
      if (nextT <= 0) {
        u._stateFxTimers[sid] = periodMs / 1000;
        this.effectsEngine.spawnEffect(this, def.effect, u.x, yMid, u.z, 0, 1, 0, u.scale || 1.0);
      } else {
        u._stateFxTimers[sid] = nextT;
      }
    }
  }

  // --- OFFICIAL SILVERBACK .CLIP / .ANIM SKELETAL STATE MACHINE & SMOOTH CROSSFADE ---
  _initAnimState(ent) {
    ent.animState = 'idle';
    ent.animClip = 'idle';
    ent.animTime = Math.random() * 2.4;
    ent.prevAnimClip = 'idle';
    ent.prevAnimTime = ent.animTime;
    ent.animBlend = 1.0;
    ent.animBlendDur = 0.14;
    ent.actionAnimClip = null;
    ent.actionAnimTimer = 0;
    ent.deathAnimTimer = 0;
    ent._locoMode = 'fwd';
    ent.prevX = ent.x;
    ent.prevZ = ent.z;
    ent.renderPrevX = ent.x;
    ent.renderPrevY = ent.y;
    ent.renderPrevZ = ent.z;
    ent.renderPrevYaw = ent.yaw;
    ent.renderPrevAnimTime = ent.animTime;
    ent.renderPrevAnimClip = ent.animClip;
    ent.moveDirX = 0;
    ent.moveDirZ = 0;
  }

  _triggerActionAnim(ent, clipName, duration, blendDur = 0.09, animRate = 1.0) {
    ent.prevAnimClip = ent.animClip || 'idle';
    ent.prevAnimTime = ent.animTime || 0;
    ent.animClip = clipName;
    ent.animTime = 0;
    ent.animBlend = 0.0;
    ent.animBlendDur = Math.max(0.02, blendDur);
    ent.actionAnimClip = clipName;
    ent.actionAnimTimer = duration;
    ent.actionAnimRate = animRate;
  }

  _stepEntityAnim(ent, dt) {
    if (ent.dead) {
      ent.animState = 'death';
      if ((ent.deathAnimTimer || 0) > 0) {
        ent.deathAnimTimer = Math.max(0, ent.deathAnimTimer - dt);
        if (ent.animClip !== 'death') {
          ent.prevAnimClip = ent.animClip || 'idle';
          ent.prevAnimTime = ent.animTime || 0;
          ent.animClip = 'death';
          ent.animTime = 0;
          ent.animBlend = 0.0;
          ent.animBlendDur = 0.10;
        }
        ent.animTime = (ent.animTime || 0) + dt;
        ent.prevAnimTime = (ent.prevAnimTime || 0) + dt;
        const bDur = Math.max(0.01, ent.animBlendDur || 0.10);
        ent.animBlend = Math.min(1.0, (ent.animBlend ?? 1.0) + dt / bDur);
      }
      return;
    }

    if ((ent.actionAnimTimer || 0) > 0) {
      ent.actionAnimTimer = Math.max(0, ent.actionAnimTimer - dt);
    }

    const evalRes = evaluateEntityAnimState(ent);
    ent.animState = evalRes.state;
    const desiredClip = evalRes.clip;
    const rate = evalRes.rate;

    if (desiredClip !== ent.animClip) {
      const prevClip = ent.animClip || 'idle';
      const isLoco = (c) =>
        c === 'run_fwd' ||
        c === 'sprint' ||
        c === 'strafe_left' ||
        c === 'strafe_right' ||
        c === 'run_back' ||
        c === 'walk_bag';
      ent.prevAnimClip = prevClip;
      ent.prevAnimTime = ent.animTime || 0;
      ent.animClip = desiredClip;
      // Preserve stride cycle phase when blending between directional locomotion clips (REQ-042)
      ent.animTime = isLoco(prevClip) && isLoco(desiredClip) ? (ent.animTime || 0) % 0.85 : 0;
      ent.animBlend = 0.0;
      ent.animBlendDur = isLoco(prevClip) && isLoco(desiredClip) ? 0.16 : 0.14;
    }

    ent.animTime = (ent.animTime || 0) + dt * rate;
    if (ent.isRemoteNpc && ent.drxServerAnim?.state === 'melee_combo' && ent.animTime >= 1.53) {
      // Official Monkit melee_1 clip is 46 frames @ 30fps (1.533s); loop cleanly if server holds anim2=1 across consecutive thrusts
      ent.animTime %= 1.53;
    }
    ent.prevAnimTime = (ent.prevAnimTime || 0) + dt;
    const bDur = Math.max(0.01, ent.animBlendDur || 0.14);
    ent.animBlend = Math.min(1.0, (ent.animBlend ?? 1.0) + dt / bDur);
  }

  // Deterministic fixed-timestep fast-forward for rapid unit/QA simulation without wall-clock waiting
  fastForward(seconds, aiController = null, options = undefined) {
    const dt = options?.stepSec && options.stepSec > 0 ? options.stepSec : 1 / 83;
    const stopOnMatchOver = Boolean(options?.stopOnMatchOver);
    const totalTicks = Math.max(0, Math.round(Math.max(0, Number(seconds) || 0) / dt));
    let ticks = 0;
    for (; ticks < totalTicks; ticks++) {
      if (stopOnMatchOver && this.matchOver) break;
      if (aiController && typeof aiController.update === 'function') {
        aiController.update(dt);
      }
      this.update(dt);
    }
    return {
      ticks,
      simulatedSeconds: ticks * dt,
      matchOver: Boolean(this.matchOver),
    };
  }
}
