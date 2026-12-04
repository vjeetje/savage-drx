// Authentic Savage: Battle for Newerth (2.0e) + Savage XR / DRX Object Definitions (objdef)
// 1:1 Official Parameters from game64.so, XR_normal.cfg, exptable_*.cfg & script/standard/objects/*.object

import { clamp, smoothstep, valueNoise2D } from './math.js';

export const WORLD_HALF = 160; // Default 320x320m battlefield (Crossroads uses worldHalf = 320 -> 640x640m)
export const GAME_MODES = ['rts', 'duel', 'multiplayer'];

// 1:1 Engine Physics CVars from game64.so + script/standard/XR_normal.cfg
// Note: 1 stamina point = 50ms (1 Silverback base tick), so 5000ms = 100 pts, 7500ms = 150 pts.
export const CVARS = {};

export const PHYSICS_PARAMS = {
  sbToMeters: 0.05,
  sbTickHz: 30.0,
  sbTickToMeters: 1.5, // 30 ticks/s * 0.05 m/unit
  p_speed: 2.8,
  p_sprintSpeed: 1.4,
  p_autoRunSpeed: 1.8, // Official game64.so / params.json p_autoRunSpeed (superseded REQ-026 per user A3)
  p_autoRunTime: 4000,
  p_backwardsSpeed: 0.5,
  p_strafeSpeed: 1.0,
  p_attackingSpeed: 0.8,
  p_blockSpeed: 0.0, // Human RMB Shield Block roots the unit in place (0 movement speed)
  p_waterspeed: 0.95,
  p_gravity: 1.0,
  p_jumpheight: 1.0,
  p_minslope: 0.7, // Official game64.so minimum walkable surface normal.y (~45.6 deg max incline; blocks climbing mountains!)
  p_stepheight: 1.0, // Official game64.so maximum step-up height in meters
  p_steepSlopeDecel: 0.1,
  p_aircontrol: 1.5,
  p_groundfriction: 10.0,
  p_landDuration: 100,
  p_fallingDamage: 0, // Official standard XR/DRX cvar: 0=disabled, 1=enabled (water cushions fall)
  p_minfallDamage: 25, // Official game64.so minimum fall damage threshold
  p_sprintRegainLandDelay: 200,
  p_jumpStaminaCost: 500, // 500ms -> 10 stamina pts
  p_dodgeStaminaCost: 1600, // 1600ms -> 32 stamina pts
  p_leapUphillTime: 150, // 150ms uphill leap tolerance from game64.so
  p_noDoubleLeap: 1, // Single airborne leap per jump/pounce from game64.so
  p_bhopMaxSpeedMult: 1.85, // Classic Silverback downhill bunny-hop speed cap (1.85x base walk speed)
  p_bhopSlopeGain: 2.35, // Horizontal momentum gain per well-timed downhill jump
  p_bhopWindowMs: 165, // Landing timing window (ms) to preserve & compound bunny-hop momentum
  p_staminaDepleteSpeed: 1.2, // XR_normal.cfg override (1200ms/s -> 24 pts/s)
  p_sprintRegainDelay: 200,
  p_sprintRegenFast: 0.6, // 600ms/s -> 12 pts/s * staminaRegenRate
  p_sprintRegenSlow: 0.2, // 200ms/s -> 4 pts/s * staminaRegenRate
  p_sprintDeadZone: 1000, // 1000ms -> 20 stamina pts
  p_maxBlockTime: 600, // 600ms active parry/deflect window from game64.so
  p_maxBlockHoldMs: 0, // 0 = disabled (raw game64.so has no synthetic 2.5s guard-break; superseded REQ-027 per user A3)
  p_blockBreakCooldownMs: 0, // 0 = disabled (parry recast governed by p_cooldownRate = 0.75)
  p_comboMaxSwingPenaltyMs: 450, // Post-combo exhaustion delay penalty (ms) after completing the max swing in a combo cycle (flurry=0)
  p_blockCancelCooldownMs: 120, // Reduced recovery delay (ms) when block-canceling or leap-canceling before the final combo swing
  p_cooldownRate: 0.75, // Post-block recovery rate from game64.so
  p_damageCameraThrowAngleMult: 0.3,
  sv_hitStunTime: 150, // 150ms unblocked melee hit-flinch from game64.so
  sv_blockedDrainPct: 0.25,
  sv_hitCancelBlock: 1,
  sv_damagePushScale: 0.35,
  cl_cameraDistance: 40, // 40 + 15 distOffset = 55 SB units close over-back 3P framing
  cl_fov_melee: 90, // 90 deg horizontal (~74 deg vertical on 16:9)
  cl_cameraPosLerp: 6.0,
  cl_cameraDistLerp: 8.0,
  staminaMsPerPoint: 50.0,
};

// 1:1 Server Economy & Worker Mining/Building CVars from game64.so + human_worker.object / beast_worker.object
export const ECONOMY_PARAMS = {
  startingTeamGold: 1500,
  startingTeamStone: 1500,
  clientConnectMoney: 5000,
  maxMoney: 15000,
  buildingInitialHealthPercent: 0.05,
  repairMult: 0.5,
  mineDepletion: 1,
  respawnNPCIntervalMs: 40000,
  officerCommandRadiusSb: 600, // 30m command radius (12.5m aura radius)
  goldMineAmount: 100000,
  redstoneMineAmount: 12000,
  redstoneMineSmallAmount: 2000,
  hqTierHp: [25000, 38000, 50000],
  hqTierStoneCost: [2000, 750, 1500],
  hqTierResearchTimeMs: [0, 80000, 120000],
  worker: {
    hp: 325,
    sbSpeed: 4.0,
    speed: 6.0, // 4.0 * 1.5 m/s
    costStone: 50,
    costGold: 0,
    researchTimeMs: 10000,
    maxPopulation: 10,
    spawnAtStartNum: 3,
    killGoldReward: 2000,
    mineSwingTime: 0.66, // [melee_1] time = 660ms
    mineRateStone: 5, // objSet mineRate 5 (5 Redstone per swing!)
    mineRateGold: 30, // objSet mineRateAdv gold 30 (30 Gold per swing!)
    carryCapStone: 40, // objSet maxCarry stone 40 (8 swings)
    carryCapGold: 150, // objSet maxCarry gold 150 (5 swings)
    buildRateMs: 600, // objSet buildRate 600 (600ms built per swing)
    repairRate: 40, // objSet repairRate 40 (40 HP repaired per swing)
  },
};

// 1:1 Experience Tables from script/standard/configs/exptable_human.cfg & exptable_beast.cfg
export const XP_TABLES = {
  human: [
    { level: 1, points: 0, cumulativeXp: 0 },
    { level: 2, points: 40, cumulativeXp: 40, buildRate: 150, repairRate: 25, maxCarry: 25 },
    { level: 3, points: 40, cumulativeXp: 80, health: 10 },
    { level: 4, points: 60, cumulativeXp: 140, damage: 10 },
    { level: 5, points: 80, cumulativeXp: 220, stamina: 1500 },
    { level: 6, points: 80, cumulativeXp: 300, health: 10 },
    { level: 7, points: 80, cumulativeXp: 380, blockPower: 0.10 },
    { level: 8, points: 80, cumulativeXp: 460, bldPierce: 0.50, maxCarry: 50 },
    { level: 9, points: 80, cumulativeXp: 540, health: 50 },
    { level: 10, points: 80, cumulativeXp: 620 },
    { level: 11, points: 80, cumulativeXp: 700 },
    { level: 12, points: 80, cumulativeXp: 780, maxCarry: 50 },
    { level: 13, points: 80, cumulativeXp: 860, armorRed: 0.2, armorGreen: 0.55, armorBlue: 0.2, armorAlpha: 1.0 },
    { level: 14, points: 80, cumulativeXp: 940 },
    { level: 15, points: 80, cumulativeXp: 1020 },
    { level: 16, points: 80, cumulativeXp: 1100 },
    { level: 17, points: 80, cumulativeXp: 1180, armorRed: 0.35, armorGreen: 0.5, armorBlue: 1.0, armorAlpha: 1.0 },
    { level: 18, points: 80, cumulativeXp: 1260 },
    { level: 19, points: 80, cumulativeXp: 1340 },
    { level: 20, points: 80, cumulativeXp: 1420 },
    { level: 21, points: 80, cumulativeXp: 1500, armorRed: 1.0, armorGreen: 1.0, armorBlue: 0.0, armorAlpha: 1.0 },
    { level: 22, points: 80, cumulativeXp: 1580 },
    { level: 23, points: 80, cumulativeXp: 1660 },
    { level: 24, points: 80, cumulativeXp: 1740 },
    { level: 25, points: 80, cumulativeXp: 1820, armorRed: 1.0, armorGreen: 0.0, armorBlue: 0.0, armorAlpha: 1.0, armorColAnim: 5000 },
  ],
  beast: [
    { level: 1, points: 0, cumulativeXp: 0 },
    { level: 2, points: 40, cumulativeXp: 40, buildRate: 150, repairRate: 25, maxCarry: 25 },
    { level: 3, points: 40, cumulativeXp: 80, health: 10 },
    { level: 4, points: 60, cumulativeXp: 140, damage: 10 },
    { level: 5, points: 80, cumulativeXp: 220, stamina: 1500 },
    { level: 6, points: 80, cumulativeXp: 300, health: 10 },
    { level: 7, points: 80, cumulativeXp: 380, stamina: 4000 },
    { level: 8, points: 80, cumulativeXp: 460, bldPierce: 0.50, maxCarry: 50 },
    { level: 9, points: 80, cumulativeXp: 540, health: 50 },
    { level: 10, points: 80, cumulativeXp: 620 },
    { level: 11, points: 80, cumulativeXp: 700 },
    { level: 12, points: 80, cumulativeXp: 780, maxCarry: 50 },
    { level: 13, points: 80, cumulativeXp: 860, armorRed: 0.2, armorGreen: 0.55, armorBlue: 0.2, armorAlpha: 1.0 },
    { level: 14, points: 80, cumulativeXp: 940 },
    { level: 15, points: 80, cumulativeXp: 1020 },
    { level: 16, points: 80, cumulativeXp: 1100 },
    { level: 17, points: 80, cumulativeXp: 1180, armorRed: 0.35, armorGreen: 0.5, armorBlue: 1.0, armorAlpha: 1.0 },
    { level: 18, points: 80, cumulativeXp: 1260 },
    { level: 19, points: 80, cumulativeXp: 1340 },
    { level: 20, points: 80, cumulativeXp: 1420 },
    { level: 21, points: 80, cumulativeXp: 1500, armorRed: 1.0, armorGreen: 1.0, armorBlue: 0.0, armorAlpha: 1.0 },
    { level: 22, points: 80, cumulativeXp: 1580 },
    { level: 23, points: 80, cumulativeXp: 1660 },
    { level: 24, points: 80, cumulativeXp: 1740 },
    { level: 25, points: 80, cumulativeXp: 1820, armorRed: 1.0, armorGreen: 0.0, armorBlue: 0.0, armorAlpha: 1.0, armorColAnim: 5000 },
  ],
};

export function unitGroundSpeedMps(sbSpeed) {
  return Number((sbSpeed * PHYSICS_PARAMS.p_speed * PHYSICS_PARAMS.sbTickToMeters).toFixed(4));
}

export function navGroundSpeedMps(sbSpeed) {
  return Number((sbSpeed * PHYSICS_PARAMS.sbTickToMeters).toFixed(4));
}

// Authentic Ranged Weapon Tech Lines (1:1 damage, pierce, velocity, refreshTime & speedPenalty)
export const WEAPON_DEFS = {
  // --- LEGION OF MAN WEAPONRY ---
  bow: {
    id: 'bow',
    objectKey: 'human_bow',
    faction: 'human',
    name: 'Hunting Bow',
    vmKey: 'vm_bow',
    iconKey: 'wep_bow',
    cost: 0,
    stoneCost: 0,
    reqBuilding: null,
    minTier: 1,
    damage: 80,
    unitPierce: 0.90,
    bldPierce: 0.10,
    siegePierce: 1.0,
    speedPenalty: 0.90,
    cooldown: 0.80,
    ammoStart: 15,
    maxAmmo: 20,
    chargeTimeMs: 800,
    chargeFlags: ['velocity'],
    spinupTimeMs: 200,
    minSpeed: 20, // human_bow.object minVelocity = 0.0 -> short lobbed arc on quick tap, full 100 m/s at 800ms draw
    speed: 100, // human_bow.object velocity 2000 * 0.05
    gravity: 20.0, // Official game64.so gravity = 1.0 * 400 * 0.05 = 20.0 m/s^2 parabolic arrow arc
    splash: 0,
    pierce: false,
    slowDuration: 0,
    color: [0.98, 0.84, 0.36],
    sfx: 'crossbow',
    fx: {
      projModel: 'proj_arrow',
      modelScale: 2.15,
      ribbonSprite: 'beam_arrow',
      ribbonWidth: 0.14,
      ribbonMaxPoints: 10,
      ribbonColor: [0.96, 0.93, 0.82, 0.72],
      impactFx: 'arrow_impact',
      muzzleFx: 'bow_twang',
    },
    desc: 'Standard Legion hunting bow (chargeable arrow, 0.75 unit pierce, 0.90 move penalty).',
  },
  crossbow: {
    id: 'crossbow',
    objectKey: 'human_crossbow',
    faction: 'human',
    name: 'Crossbow',
    vmKey: 'vm_crossbow',
    iconKey: 'wep_crossbow',
    cost: 100,
    stoneCost: 300,
    reqBuilding: 'armory',
    minTier: 1,
    damage: 90,
    unitPierce: 0.75,
    bldPierce: 0.10,
    siegePierce: 1.0,
    speedPenalty: 0.90,
    cooldown: 0.70,
    maxAmmo: 20,
    chargeTimeMs: 0, // human_crossbow.object chargeTime = 0 (instant bolt; only human_bow charges)
    chargeFlags: [],
    spinupTimeMs: 0,
    minSpeed: 75, // velocity 1500 * 0.05
    speed: 150, // velocity 3000 * 0.05
    gravity: 20.0, // human_crossbow.object gravity 1.0 * 20 (at 150 m/s flies 2.25x flatter than full-draw bow)
    splash: 0,
    pierce: false,
    slowDuration: 0,
    color: [0.98, 0.84, 0.36],
    sfx: 'crossbow',
    fx: {
      projModel: 'proj_arrow',
      modelScale: 2.15,
      ribbonSprite: 'beam_arrow',
      ribbonWidth: 0.14,
      ribbonMaxPoints: 10,
      ribbonColor: [0.96, 0.93, 0.82, 0.72],
      impactFx: 'arrow_impact',
      muzzleFx: 'bow_twang',
    },
    desc: 'Standard Legion ranged crossbow (90 base dmg, 0.75 unit pierce, 0.90 move penalty).',
  },
  sniperbow: {
    id: 'sniperbow',
    objectKey: 'human_sniperbow',
    faction: 'human',
    name: 'Sniper Bow',
    vmKey: 'vm_crossbow',
    iconKey: 'wep_sniperbow',
    cost: 1250,
    stoneCost: 400,
    reqBuilding: 'armory',
    minTier: 2,
    damage: 269,
    dmg: 269,
    minDamageRatio: 0.45,
    chargeTimeMs: 2933,
    spinupTimeMs: 1300,
    chargeFlags: ['+velocity', '-damage'],
    unitPierce: 0.90,
    bldPierce: 0.10,
    siegePierce: 0.65,
    ammoMax: 5,
    maxAmmo: 5,
    speedPenalty: 0.70,
    cooldown: 1.133,
    minSpeed: 550,
    speed: 1100, // human_sniperbow.object velocity 22000 * 0.05
    gravity: 4.0, // human_sniperbow.object gravity 0.2 * 20
    range: 72,
    splash: 0,
    pierce: true,
    slowDuration: 0,
    color: [0.98, 0.88, 0.42],
    sfx: 'crossbow',
    fx: {
      projModel: 'proj_arrow',
      modelScale: 2.35,
      ribbonSprite: 'beam_arrow',
      ribbonWidth: 0.16,
      ribbonMaxPoints: 12,
      ribbonColor: [0.98, 0.95, 0.84, 0.82],
      impactFx: 'arrow_impact',
      muzzleFx: 'bow_twang',
    },
    desc: 'Precision longbow charging velocity & damage up to 145 (1.15x unit pierce).',
  },
  discharger: {
    id: 'discharger',
    objectKey: 'human_discharger',
    faction: 'human',
    name: 'Discharger (Electric T1)',
    vmKey: 'vm_discharger',
    iconKey: 'wep_discharger',
    cost: 0,
    stoneCost: 200,
    reqBuilding: 'electric_factory',
    minTier: 1,
    damage: 200, // human_discharger.object max charged base damage = 200 (150 vs units at 0.75 unitPierce)
    minDamageRatio: 0.25, // uncharged tap = 25% (50 base dmg); full 1000ms charge = 100% (200 base dmg)
    chargeTimeMs: 1000, // human_discharger.object chargeTime = 1000ms
    chargeFlags: ['damage'], // human_discharger.object chargeFlags +damage
    unitPierce: 0.75,
    bldPierce: 0.50,
    siegePierce: 1.0,
    speedPenalty: 0.90,
    cooldown: 0.50, // refreshTime = 500ms
    maxAmmo: 20,
    speed: 33.35, // velocity 667 * 0.05
    gravity: 0.0, // human_discharger.object gravity = 0.0
    splash: 0.0,
    damageFlags: ['+energy'],
    pierce: false,
    slowDuration: 0,
    color: [0.35, 0.88, 1.0],
    sfx: 'discharger',
    fx: {
      projModel: null,
      billboardSprite: 'pulse_orb',
      billboardSize: 0.68,
      ribbonSprite: 'beam_elec3',
      ribbonWidth: 0.38,
      ribbonMaxPoints: 10,
      ribbonColor: [0.42, 0.94, 1.0, 0.95],
      beamFx: 'electric_arc',
      impactFx: 'electric_burst',
    },
    desc: 'Hold LMB up to 1.0s to charge electric capacitor (50 to 200 base damage)!',
  },
  blaze: {
    id: 'blaze',
    objectKey: 'human_incinerator',
    faction: 'human',
    name: 'Blaze Incinerator (Chem T1)',
    vmKey: 'vm_blaze',
    iconKey: 'wep_blaze',
    cost: 0,
    stoneCost: 200,
    reqBuilding: 'chemical_factory',
    minTier: 1,
    damage: 6,
    pellets: 2, // human_incinerator.object count [2, 2]
    damageFlags: ['+no_reaction'],
    unitPierce: 1.0,
    bldPierce: 5.0,
    siegePierce: 2.0,
    speedPenalty: 0.90,
    cooldown: 0.064,
    maxAmmo: 180,
    burnDps: 18,
    burnDuration: 2.5,
    acidDps: 22,
    acidDuration: 3.5,
    speed: 30, // velocity 600 * 0.05
    gravity: 0.0, // human_incinerator.object gravity = 0.0
    fuseSeconds: 0.88,
    spread: 0.08,
    splash: 1.0, // human_incinerator.object radius 20 * 0.05
    bldgMult: 5.0,
    pierce: false,
    slowDuration: 0,
    color: [1.0, 0.48, 0.12],
    sfx: 'blaze',
    fx: {
      projModel: 'proj_fireball4',
      modelScale: 0.48,
      spinSpeed: 9.5,
      plumeFlipbook: ['incin_flame_0', 'incin_flame_1', 'chem_exp'],
      plumeInterval: 0.022,
      plumeSizeStart: 0.38,
      plumeSizeEnd: 1.65,
      plumeLife: 0.38,
      impactFx: 'incinerator_scorch',
      unblockable: true,
    },
    desc: 'Projects chemical fire streams (5.0x structure pierce) ideal for torching Lairs.',
  },
  mortar: {
    id: 'mortar',
    objectKey: 'human_mortar',
    faction: 'human',
    name: 'Mortar (Chem T2)',
    vmKey: 'vm_blaze',
    iconKey: 'wep_mortar',
    cost: 250,
    stoneCost: 300,
    reqBuilding: 'chemical_factory',
    minTier: 2,
    damage: 200,
    dmg: 200,
    unitPierce: 0.75,
    bldPierce: 1.85,
    siegePierce: 1.0,
    bldgMult: 1.85,
    speedPenalty: 0.90,
    cooldown: 0.96,
    maxAmmo: 10,
    speed: 30.5, // human_mortar.object velocity 610 * 0.05
    gravity: 20.0, // human_mortar.object gravity 1.0 * 20
    bounce: 0.6,
    hitBlock: 'bounce',
    fuseSeconds: 2.5,
    splash: 5.0, // human_mortar.object radius 100 * 0.05
    pierce: false,
    slowDuration: 0,
    color: [1.0, 0.52, 0.16],
    sfx: 'mortar',
    fx: {
      projModel: 'proj_rock',
      modelScale: 1.15,
      spinSpeed: 6.0,
      plumeFlipbook: ['incin_flame_0', 'incin_flame_1', 'chem_exp'],
      plumeInterval: 0.028,
      plumeSizeStart: 0.42,
      plumeSizeEnd: 1.55,
      plumeLife: 0.42,
      impactFx: 'catapult_explosion',
    },
    desc: 'Heavy chemical siege mortar lobbing 200-dmg shells (1.85x bld pierce, 3.4m splash).',
  },
  launcher: {
    id: 'launcher',
    objectKey: 'human_launcher',
    faction: 'human',
    name: 'Launcher (Chem T3)',
    vmKey: 'vm_blaze',
    iconKey: 'wep_launcher',
    cost: 250,
    stoneCost: 300,
    reqBuilding: 'chemical_factory',
    minTier: 3,
    damage: 275, // human_launcher.object damage 275
    unitPierce: 0.80,
    bldPierce: 1.81,
    siegePierce: 1.05,
    speedPenalty: 0.90,
    cooldown: 1.42, // human_launcher.object refreshTime 1420ms
    maxAmmo: 11,
    speed: 45, // human_launcher.object velocity 900 * 0.05
    gravity: 2.0, // human_launcher.object gravity 0.1 * 20
    fuseSeconds: 3.0,
    splash: 2.5, // human_launcher.object radius 50 * 0.05
    pierce: false,
    slowDuration: 0,
    color: [1.0, 0.56, 0.22],
    sfx: 'mortar',
    fx: {
      projModel: 'proj_rock',
      modelScale: 0.92,
      spinSpeed: 8.0,
      plumeFlipbook: ['incin_flame_0', 'incin_flame_1', 'chem_exp'],
      plumeInterval: 0.025,
      plumeSizeStart: 0.35,
      plumeSizeEnd: 1.25,
      plumeLife: 0.36,
      impactFx: 'catapult_explosion',
    },
    desc: 'High-velocity 45 m/s chemical grenade launcher (275 dmg, 2.5m splash).',
  },
  repeater: {
    id: 'repeater',
    objectKey: 'human_repeater',
    faction: 'human',
    name: 'Magnetic Repeater (Mag T2)',
    vmKey: 'vm_repeater',
    iconKey: 'wep_repeater',
    cost: 250,
    stoneCost: 300,
    reqBuilding: 'magnetic_factory',
    minTier: 2,
    damage: 26,
    unitPierce: 0.75,
    bldPierce: 0.20,
    siegePierce: 1.0,
    speedPenalty: 0.90,
    cooldown: 0.12,
    maxAmmo: 110,
    spinupTimeMs: 0,
    spindownTimeMs: 0,
    overheatTimeMs: 0,
    cooldownTimeMs: 0,
    damageFlags: ['+no_reaction'],
    heatFlags: ['accuracy', 'inverse'], // human_repeater.object heatFlags +accuracy +inverse
    heatPerShot: 0.14,
    heatCoolRate: 0.45,
    maxHeatSpread: 0.14,
    speed: 100, // velocity 2000 * 0.05
    gravity: 0.0, // human_repeater.object gravity = 0.0
    splash: 0,
    pierce: false,
    slowDuration: 0,
    color: [1.0, 0.88, 0.48],
    sfx: 'repeater',
    fx: {
      projModel: 'proj_arrow',
      modelScale: 1.15,
      ribbonSprite: 'beam_mag',
      ribbonWidth: 0.13,
      ribbonMaxPoints: 8,
      ribbonColor: [1.0, 0.88, 0.48, 0.88],
      muzzleFx: 'muzzle_mag',
      impactFx: 'mag_spark',
    },
    desc: 'Rapid-fire magnetic flechette repeater (26 dmg @ 120ms, 100 m/s velocity).',
  },
  scattergun: {
    id: 'scattergun',
    objectKey: 'human_scattergun',
    faction: 'human',
    name: 'Scattergun (Mag T1)',
    vmKey: 'vm_repeater',
    iconKey: 'wep_scattergun',
    cost: 150,
    stoneCost: 150,
    reqBuilding: 'magnetic_factory',
    minTier: 1,
    damage: 20, // human_scattergun.object 20 dmg per pellet x 12 pellets
    pellets: 12, // human_scattergun.object count [12, 12]
    spread: 0.085,
    unitPierce: 0.75,
    bldPierce: 0.80,
    siegePierce: 1.0,
    speedPenalty: 0.90,
    cooldown: 0.90, // human_scattergun.object refreshTime 900ms
    maxAmmo: 12,
    speed: 250, // human_scattergun.object velocity 5000 * 0.05
    gravity: 0.0, // human_scattergun.object gravity 0.0
    splash: 0,
    pierce: false,
    slowDuration: 0,
    color: [1.0, 0.92, 0.56],
    sfx: 'scattergun',
    fx: {
      projModel: 'proj_arrow',
      modelScale: 0.85,
      ribbonSprite: 'beam_mag',
      ribbonWidth: 0.11,
      ribbonMaxPoints: 6,
      ribbonColor: [1.0, 0.92, 0.56, 0.86],
      muzzleFx: 'muzzle_mag',
      impactFx: 'mag_spark',
    },
    desc: '12-pellet close-quarters magnetic flechette burst (20x12 dmg @ 250 m/s, 900ms cooldown).',
  },
  fluxgun: {
    id: 'fluxgun',
    objectKey: 'human_fluxgun',
    faction: 'human',
    name: 'Fluxgun (Electric T2)',
    vmKey: 'vm_fluxgun',
    iconKey: 'wep_fluxgun',
    cost: 250,
    stoneCost: 300,
    reqBuilding: 'electric_factory',
    minTier: 2,
    damage: 12,
    unitPierce: 1.0,
    bldPierce: 0.40,
    siegePierce: 0.80,
    speedPenalty: 0.90,
    cooldown: 0.05,
    maxAmmo: 250,
    isContinuous: true,
    spinupTimeMs: 0,
    overheatTimeMs: 0,
    cooldownTimeMs: 0,
    heatPerShot: 0,
    heatCoolRate: 0.55,
    damageFlags: ['+energy'],
    speed: 25,
    gravity: 0.0,
    fuseSeconds: 0.45,
    splash: 0.0,
    pierce: false,
    slowDuration: 2.4,
    color: [0.25, 0.96, 1.0],
    sfx: 'flux',
    fx: {
      projModel: null,
      billboardSprite: 'impact_glow',
      billboardSize: 0.44,
      ribbonSprite: 'beam_elec3',
      ribbonWidth: 0.34,
      ribbonMaxPoints: 8,
      ribbonColor: [0.28, 0.96, 1.0, 0.95],
      beamFx: 'flux_stream',
      impactFx: 'electric_burst',
    },
    desc: 'Continuous 50ms electromagnetic flux beam that snares and slows Beast movement!',
  },
  coilrifle: {
    id: 'coilrifle',
    objectKey: 'human_coilrifle',
    faction: 'human',
    name: 'Coilrifle (Magnetic T3)',
    vmKey: 'vm_coilrifle',
    iconKey: 'wep_coilrifle',
    cost: 500,
    stoneCost: 400,
    reqBuilding: 'magnetic_factory',
    minTier: 3,
    damage: 140,
    unitPierce: 0.80,
    bldPierce: 0.50,
    siegePierce: 1.0,
    speedPenalty: 0.90,
    cooldown: 0.90,
    maxAmmo: 13,
    speed: 100, // velocity 2000 * 0.05
    gravity: 0.0, // human_coilrifle.object gravity = 0.0
    splash: 0,
    pierce: true,
    distScale: true,
    slowDuration: 0,
    color: [0.55, 0.92, 1.0],
    sfx: 'coil',
    fx: {
      projModel: 'proj_arrow',
      modelScale: 1.45,
      ribbonSprite: 'beam_mag',
      ribbonWidth: 0.25,
      ribbonMaxPoints: 16,
      ribbonColor: [0.58, 0.94, 1.0, 0.98],
      beamFx: 'coil_rail',
      impactFx: 'coil_impact',
      unblockable: true,
    },
    desc: 'Scoped magnetic railgun whose piercing slug scales with target distance!',
  },
  pulsegun: {
    id: 'pulsegun',
    objectKey: 'human_pulsegun',
    faction: 'human',
    name: 'Pulsegun (Electric T3)',
    vmKey: 'vm_pulsegun',
    iconKey: 'wep_pulsegun',
    cost: 500,
    stoneCost: 400,
    reqBuilding: 'electric_factory',
    minTier: 3,
    damage: 140,
    unitPierce: 0.75,
    bldPierce: 0.35,
    siegePierce: 1.0,
    speedPenalty: 0.90,
    cooldown: 0.40,
    maxAmmo: 25,
    speed: 60, // velocity 1200 * 0.05
    gravity: 0.0, // human_pulsegun.object gravity = 0.0
    splash: 1.0, // human_pulsegun.object radius 20 * 0.05
    bldgMult: 0.35,
    pierce: false,
    slowDuration: 0,
    color: [0.45, 0.72, 1.0],
    sfx: 'pulsecannon',
    fx: {
      projModel: null,
      billboardSprite: 'pulse_orb',
      billboardSize: 0.95,
      ribbonSprite: 'beam_elec2',
      ribbonWidth: 0.32,
      ribbonMaxPoints: 10,
      ribbonColor: [0.45, 0.78, 1.0, 0.92],
      trailSprite: 'star',
      trailInterval: 0.025,
      impactFx: 'pulse_explosion',
      unblockable: true,
    },
    desc: 'Heavy plasma cannon launching explosive 140-dmg spheres every 0.40s.',
  },
  pulse: {
    id: 'pulse',
    objectKey: 'human_pulsegun',
    faction: 'human',
    name: 'Pulsegun (Electric T3)',
    vmKey: 'vm_pulsegun',
    iconKey: 'wep_pulsegun',
    cost: 500,
    stoneCost: 400,
    reqBuilding: 'electric_factory',
    minTier: 3,
    damage: 140,
    unitPierce: 0.75,
    bldPierce: 0.35,
    siegePierce: 1.0,
    speedPenalty: 0.90,
    cooldown: 0.40,
    maxAmmo: 25,
    speed: 60,
    gravity: 0.0,
    splash: 1.0,
    bldgMult: 0.35,
    pierce: false,
    slowDuration: 0,
    color: [0.45, 0.72, 1.0],
    sfx: 'pulsecannon',
    fx: {
      projModel: null,
      billboardSprite: 'pulse_orb',
      billboardSize: 0.95,
      ribbonSprite: 'beam_elec2',
      ribbonWidth: 0.32,
      ribbonMaxPoints: 10,
      ribbonColor: [0.45, 0.78, 1.0, 0.92],
      trailSprite: 'star',
      trailInterval: 0.025,
      impactFx: 'pulse_explosion',
      unblockable: true,
    },
    desc: 'Heavy plasma cannon launching explosive 140-dmg spheres every 0.40s.',
  },
  scepter_heal: {
    id: 'scepter_heal',
    objectKey: 'human_heal',
    faction: 'human',
    name: 'Chaplain Heal Rod',
    vmKey: 'vm_scepter_heal',
    iconKey: 'wep_scepter_heal',
    cost: 0,
    reqBuilding: 'monastery',
    minTier: 1,
    damage: 0,
    manaCost: 3,
    unitPierce: 0.0,
    bldPierce: 0.0,
    siegePierce: 0.0,
    speedPenalty: 0.90,
    healAlly: 32,
    cooldown: 0.105, // 105ms from human_heal.object
    speed: 60, // velocity 1200 * 0.05
    gravity: 0.0, // human_heal.object gravity = 0.0
    fuseSeconds: 0.65,
    splash: 2.2,
    pierce: false,
    slowDuration: 0,
    color: [0.42, 1.0, 0.84],
    sfx: 'heal_staff',
    fx: {
      projModel: null,
      billboardSprite: 'star',
      billboardSize: 0.52,
      ribbonSprite: 'beam_heal',
      ribbonWidth: 0.28,
      ribbonMaxPoints: 9,
      ribbonColor: [0.46, 1.0, 0.82, 0.92],
      beamFx: 'heal_beam',
      impactFx: 'heal_burst',
    },
    desc: 'Chaplain rod mending wounded Legion allies rapidly at 105ms cadence.',
  },
  ballista_bolt: {
    id: 'ballista_bolt',
    objectKey: 'ballista_weapon',
    faction: 'human',
    name: 'Torsion Siege Bolt',
    vmKey: null,
    iconKey: 'unit_ballista',
    cost: 0,
    reqBuilding: 'siege',
    minTier: 2,
    damage: 1500,
    unitPierce: 0.44, // 660 dmg vs units
    bldPierce: 1.0, // ballista_weapon.object bldpierce 1.0 (1500 dmg vs buildings)
    siegePierce: 0.40,
    speedPenalty: 1.0,
    cooldown: 1.50, // 1500ms
    maxAmmo: 15,
    speed: 100, // velocity 2000 * 0.05
    gravity: 20.0, // ballista_weapon.object gravity 1.0 * 20
    splash: 2.8,
    bldgMult: 1.0,
    pierce: true,
    slowDuration: 0,
    color: [1.0, 0.78, 0.32],
    sfx: 'ballista_fire',
    fx: {
      projModel: 'proj_arrow',
      modelScale: 3.85,
      ribbonSprite: 'beam_arrow',
      ribbonWidth: 0.28,
      ribbonMaxPoints: 14,
      ribbonColor: [1.0, 0.86, 0.48, 0.86],
      trailSprite: 'dust_1',
      trailInterval: 0.025,
      impactFx: 'ballista_explosion',
      unblockable: true,
    },
    desc: 'Direct-fire iron-tipped bolt dealing 1,500 structure damage (660 vs infantry).',
  },
  catapult_boulder: {
    id: 'catapult_boulder',
    objectKey: 'catapult_weapon',
    faction: 'human',
    name: 'Incendiary Siege Boulder',
    vmKey: null,
    iconKey: 'unit_catapult',
    cost: 0,
    reqBuilding: 'siege',
    minTier: 3,
    damage: 5000,
    unitPierce: 0.10, // 500 dmg vs units
    bldPierce: 1.0, // catapult_weapon.object bldpierce 1.0 (5000 dmg vs buildings)
    siegePierce: 0.30,
    speedPenalty: 1.0,
    cooldown: 4.00, // 4000ms
    maxAmmo: 20,
    speed: 40, // velocity 800 * 0.05
    gravity: 20.0, // catapult_weapon.object gravity 1.0 * 20
    splash: 5.0, // radius 100 * 0.05
    bldgMult: 1.0,
    pierce: false,
    slowDuration: 0,
    color: [1.0, 0.42, 0.12],
    sfx: 'catapult_fire',
    fx: {
      projModel: 'proj_rock',
      modelScale: 2.15,
      spinSpeed: 6.5,
      fireShell: true,
      plumeFlipbook: ['fire_core', 'blaze_exp_1', 'black_smoke'],
      plumeInterval: 0.03,
      plumeSizeStart: 0.65,
      plumeSizeEnd: 2.15,
      plumeLife: 0.58,
      impactFx: 'catapult_explosion',
      unblockable: true,
    },
    desc: 'Arcing flaming boulder dealing 5,000 siege damage in a 5m blast radius!',
  },

  // --- BEAST HORDE ELEMENTAL & STRATA MAGIC ---
  spit: {
    id: 'spit',
    objectKey: 'beast_entropy1',
    faction: 'beast',
    name: 'Entropy Bolt (T1)',
    damageFlags: ['+energy'],
    fuseSeconds: 1.5,
    vmKey: 'vm_entropy',
    iconKey: 'wep_spit',
    cost: 0,
    stoneCost: 200,
    reqBuilding: null,
    minTier: 1,
    damage: 103,
    poisonDps: 15,
    poisonDuration: 4.0,
    staminaDrain: 8,
    unitPierce: 1.0,
    bldPierce: 0.90,
    siegePierce: 1.0,
    speedPenalty: 1.0,
    manaCost: 9,
    cooldown: 1.00, // 1000ms
    speed: 62.5, // velocity 1250 * 0.05
    gravity: 0.0, // beast_entropy1.object gravity = 0.0
    splash: 0,
    pierce: false,
    slowDuration: 0,
    color: [0.32, 0.98, 0.42],
    sfx: 'spit',
    fx: {
      projModel: null,
      billboardSprite: 'entropy_swirl',
      billboardSize: 0.74,
      spinSpeed: 12.0,
      ribbonSprite: 'beam_entropy',
      ribbonWidth: 0.24,
      ribbonMaxPoints: 10,
      ribbonColor: [0.36, 0.98, 0.46, 0.90],
      trailSprite: 'star',
      trailInterval: 0.03,
      impactFx: 'entropy_impact',
    },
    desc: 'Corrosive 103-dmg bio-entropy bolt cast without movement speed penalty.',
  },
  poison: {
    id: 'poison',
    objectKey: 'beast_poison',
    faction: 'beast',
    name: 'Venom Spit (Entropy T1)',
    vmKey: 'vm_entropy',
    iconKey: 'wep_spit',
    cost: 0,
    stoneCost: 200,
    reqBuilding: null,
    minTier: 1,
    damage: 103,
    poisonDps: 15,
    poisonDuration: 4.0,
    staminaDrain: 8,
    unitPierce: 1.0,
    bldPierce: 0.90,
    siegePierce: 1.0,
    speedPenalty: 1.0,
    manaCost: 12,
    cooldown: 1.00,
    speed: 62.5,
    gravity: 0.0,
    splash: 0,
    pierce: false,
    slowDuration: 0,
    color: [0.32, 0.98, 0.42],
    sfx: 'spit',
    fx: {
      projModel: null,
      billboardSprite: 'entropy_swirl',
      billboardSize: 0.74,
      spinSpeed: 12.0,
      ribbonSprite: 'beam_entropy',
      ribbonWidth: 0.24,
      ribbonMaxPoints: 10,
      ribbonColor: [0.36, 0.98, 0.46, 0.90],
      trailSprite: 'star',
      trailInterval: 0.03,
      impactFx: 'entropy_impact',
    },
    desc: 'Venomous entropy spit inflicting 15 DPS poison over 4.0s and draining stamina.',
  },
  acid: {
    id: 'acid',
    objectKey: 'beast_poison',
    faction: 'beast',
    name: 'Corrosive Acid (Entropy T1)',
    vmKey: 'vm_entropy',
    iconKey: 'wep_spit',
    cost: 200,
    stoneCost: 200,
    reqBuilding: 'sanctuary',
    minTier: 1,
    damage: 75,
    acidDps: 30,
    acidDuration: 3.5,
    armorMult: 0.5,
    bldCorrosionMult: 1.25,
    unitPierce: 1.0,
    bldPierce: 1.25,
    siegePierce: 1.0,
    speedPenalty: 1.0,
    manaCost: 12,
    cooldown: 0.85,
    speed: 55,
    gravity: 4.0, // beast_fire1.object gravity 0.2 * 20
    splash: 1.8,
    pierce: false,
    slowDuration: 0,
    color: [0.62, 0.98, 0.18],
    sfx: 'spit',
    fx: {
      projModel: null,
      billboardSprite: 'entropy_swirl',
      billboardSize: 0.82,
      spinSpeed: 14.0,
      ribbonSprite: 'beam_entropy',
      ribbonWidth: 0.28,
      ribbonMaxPoints: 10,
      ribbonColor: [0.62, 0.98, 0.22, 0.92],
      trailSprite: 'star',
      trailInterval: 0.03,
      impactFx: 'entropy_impact',
    },
    desc: 'Corrosive glider acid dealing 30 DPS over 3.5s and halving target armor mitigation.',
  },
  ember: {
    id: 'ember',
    objectKey: 'beast_fire1',
    faction: 'beast',
    name: 'Ember (Fire T1)',
    vmKey: 'vm_fire',
    iconKey: 'wep_ember',
    cost: 0,
    stoneCost: 200,
    reqBuilding: 'fire_shrine',
    minTier: 1,
    damage: 140,
    unitPierce: 0.75,
    bldPierce: 1.10,
    siegePierce: 1.0,
    speedPenalty: 1.0,
    manaCost: 7,
    cooldown: 0.70, // 700ms
    speed: 50, // velocity 1000 * 0.05
    gravity: 2.2,
    fuseSeconds: 2.0,
    damageFlags: ['+energy'],
    splash: 2.0, // radius 40 * 0.05
    bldgMult: 1.1,
    pierce: false,
    slowDuration: 0,
    color: [1.0, 0.46, 0.14],
    sfx: 'fire',
    fx: {
      projModel: 'proj_fireball3',
      modelScale: 0.62,
      spinSpeed: 8.5,
      ribbonSprite: 'beam_arrow',
      ribbonWidth: 0.26,
      ribbonMaxPoints: 11,
      ribbonColor: [1.0, 0.52, 0.14, 0.92],
      plumeFlipbook: ['blaze_exp_0', 'blaze_exp_1'],
      plumeInterval: 0.026,
      plumeSizeStart: 0.42,
      plumeSizeEnd: 1.25,
      plumeLife: 0.32,
      impactFx: 'ember_explosion',
    },
    desc: 'Primal 140-dmg Ember fireball scorching defenders and towers (1.1x bld pierce).',
  },
  beast_blaze: {
    id: 'beast_blaze',
    objectKey: 'beast_fire2',
    faction: 'beast',
    name: 'Blaze (Fire T1)',
    vmKey: 'vm_fire',
    iconKey: 'wep_beast_blaze',
    cost: 250,
    stoneCost: 300,
    reqBuilding: 'fire_shrine',
    minTier: 1,
    damage: 30,
    unitPierce: 0.75,
    bldPierce: 0.90,
    siegePierce: 1.0,
    speedPenalty: 1.0,
    manaCost: 1,
    cooldown: 0.05, // 50ms continuous flamethrower stream from beast_fire2.object!
    speed: 30, // velocity 600 * 0.05
    gravity: 0.0,
    fuseSeconds: 0.80, // fuseTime 800ms -> 24m continuous flame reach!
    spread: 0.11,
    splash: 0.5, // beast_fire2.object radius 10 * 0.05
    bldgMult: 0.90,
    pierce: false,
    slowDuration: 0,
    color: [1.0, 0.54, 0.10],
    sfx: 'fire',
    fx: {
      projModel: 'proj_fireball4',
      modelScale: 0.72,
      spinSpeed: 11.5,
      plumeFlipbook: ['blaze_exp_0', 'blaze_exp_1', 'blaze_exp_2'],
      plumeInterval: 0.018,
      plumeSizeStart: 0.44,
      plumeSizeEnd: 2.15,
      plumeLife: 0.44,
      impactFx: 'blaze_scorch',
      unblockable: true,
    },
    desc: 'Authentic Beast Blaze flamethrower (50ms stream, 24m billowing flame plumes, 1.25x bld pierce)!',
  },
  frostbolt: {
    id: 'frostbolt',
    objectKey: 'beast_strata1',
    faction: 'beast',
    name: 'Strata Snare Bolt (Strata T2)',
    vmKey: 'vm_strata',
    iconKey: 'wep_frostbolt',
    cost: 250,
    stoneCost: 300,
    reqBuilding: 'strata_shrine',
    minTier: 2,
    damage: 40, // beast_strata1.object 40 dmg x 6 shards (exp_e5_beast_t1_spells live proof)
    pellets: 6, // beast_strata1.object count [6, 6]
    spread: 0.08,
    unitPierce: 1.0,
    bldPierce: 0.75,
    siegePierce: 1.0,
    speedPenalty: 1.0,
    manaCost: 10,
    cooldown: 1.00, // beast_strata1.object refreshTime = 1000ms
    speed: 45, // velocity 900 * 0.05
    gravity: 0.0, // beast_strata1.object gravity = 0.0
    splash: 0.0,
    damageFlags: ['+energy'],
    pierce: false,
    slowDuration: 2.5,
    speedMult: 0.55,
    color: [0.42, 0.86, 1.0],
    sfx: 'frostbolt',
    fx: {
      projModel: 'proj_arrow',
      modelScale: 1.55,
      spinSpeed: 10.0,
      tintOverride: [0.52, 0.92, 1.0],
      emissiveOverride: 0.72,
      ribbonSprite: 'beam_elec2',
      ribbonWidth: 0.22,
      ribbonMaxPoints: 10,
      ribbonColor: [0.46, 0.88, 1.0, 0.90],
      trailSprite: 'star',
      trailInterval: 0.028,
      impactFx: 'frost_impact',
    },
    desc: 'Strata shard that snares Human targets, cutting movement speed for 2.5s!',
  },
  strata: {
    id: 'strata',
    objectKey: 'beast_strata1',
    faction: 'beast',
    name: 'Strata Snare Bolt (Strata T2)',
    vmKey: 'vm_strata',
    iconKey: 'wep_frostbolt',
    cost: 250,
    stoneCost: 300,
    reqBuilding: 'strata_shrine',
    minTier: 2,
    damage: 40, // beast_strata1.object 40 dmg x 6 shards (exp_e5_beast_t1_spells live proof)
    pellets: 6, // beast_strata1.object count [6, 6]
    spread: 0.08,
    unitPierce: 1.0,
    bldPierce: 0.75,
    siegePierce: 1.0,
    speedPenalty: 1.0,
    manaCost: 10,
    cooldown: 1.00, // beast_strata1.object refreshTime = 1000ms
    speed: 45,
    gravity: 0.0,
    splash: 1.6,
    pierce: false,
    slowDuration: 2.5,
    speedMult: 0.55,
    color: [0.42, 0.86, 1.0],
    sfx: 'frostbolt',
    fx: {
      projModel: 'proj_arrow',
      modelScale: 1.55,
      spinSpeed: 10.0,
      tintOverride: [0.52, 0.92, 1.0],
      emissiveOverride: 0.72,
      ribbonSprite: 'beam_elec2',
      ribbonWidth: 0.22,
      ribbonMaxPoints: 10,
      ribbonColor: [0.46, 0.88, 1.0, 0.90],
      trailSprite: 'star',
      trailInterval: 0.028,
      impactFx: 'frost_impact',
    },
    desc: 'Strata shard that snares Human targets, cutting movement speed for 2.5s!',
  },
  entangle: {
    id: 'entangle',
    objectKey: 'beast_snare',
    faction: 'beast',
    name: 'Entangle Vine (Strata T1)',
    vmKey: 'vm_strata',
    iconKey: 'wep_frostbolt',
    cost: 200,
    stoneCost: 200,
    reqBuilding: 'strata_shrine',
    minTier: 1,
    damage: 45,
    entangleDuration: 3.0,
    slowDuration: 3.0,
    speedMult: 0.40,
    jumpMult: 0.0,
    velocityDamp: 0.25,
    unitPierce: 1.0,
    bldPierce: 0.50,
    siegePierce: 0.80,
    speedPenalty: 1.0,
    manaCost: 14,
    cooldown: 0.90,
    speed: 46,
    gravity: 1.2,
    splash: 2.0,
    pierce: false,
    color: [0.28, 0.92, 0.48],
    sfx: 'frostbolt',
    fx: {
      projModel: null,
      billboardSprite: 'entropy_swirl',
      billboardSize: 0.78,
      ribbonSprite: 'beam_heal',
      ribbonWidth: 0.26,
      ribbonMaxPoints: 10,
      ribbonColor: [0.28, 0.92, 0.48, 0.90],
      impactFx: 'frost_impact',
    },
    desc: 'Living vine bolt rooting & dampening target velocity for 3.0s (jumpMult 0.0).',
  },
  stamdrain: {
    id: 'stamdrain',
    objectKey: 'beast_vampire',
    faction: 'beast',
    name: 'Vampiric Drain (Entropy T2)',
    vmKey: 'vm_entropy',
    iconKey: 'wep_surge',
    cost: 250,
    stoneCost: 250,
    reqBuilding: 'entropy_shrine',
    minTier: 2,
    damage: 55,
    staminaDrain: 20.0,
    transferHealth: 0.45,
    unitPierce: 1.0,
    bldPierce: 0.35,
    siegePierce: 0.50,
    speedPenalty: 1.0,
    manaCost: 10,
    cooldown: 0.55,
    speed: 58,
    gravity: 0.4,
    splash: 1.4,
    pierce: false,
    slowDuration: 0,
    color: [0.86, 0.24, 0.48],
    sfx: 'spit',
    fx: {
      projModel: null,
      billboardSprite: 'entropy_swirl',
      billboardSize: 0.68,
      ribbonSprite: 'beam_entropy',
      ribbonWidth: 0.28,
      ribbonMaxPoints: 9,
      ribbonColor: [0.88, 0.28, 0.52, 0.92],
      impactFx: 'entropy_impact',
    },
    desc: 'Vampiric entropy bolt draining 20 Stamina and transferring 45% of damage dealt as Health.',
  },
  surge: {
    id: 'surge',
    objectKey: 'beast_entropy2',
    faction: 'beast',
    name: 'Entropy Storm (Entropy T2)',
    vmKey: 'vm_entropy',
    iconKey: 'wep_surge',
    cost: 250,
    stoneCost: 300,
    reqBuilding: 'entropy_shrine',
    minTier: 2,
    damage: 14,
    unitPierce: 1.0,
    bldPierce: 0.60,
    siegePierce: 1.0,
    speedPenalty: 1.0,
    manaCost: 1,
    isContinuous: true,
    damageFlags: ['+energy'],
    cooldown: 0.05, // 50ms stream
    speed: 50, // velocity 1000 * 0.05
    gravity: 0.0, // beast_entropy2.object gravity = 0.0
    fuseSeconds: 0.60,
    splash: 1.5, // radius 30 * 0.05
    pierce: false,
    slowDuration: 0,
    color: [0.68, 0.45, 1.0],
    sfx: 'lightning',
    fx: {
      projModel: null,
      billboardSprite: 'entropy_swirl',
      billboardSize: 0.50,
      ribbonSprite: 'beam_entropy',
      ribbonWidth: 0.34,
      ribbonMaxPoints: 8,
      ribbonColor: [0.74, 0.44, 1.0, 0.94],
      beamFx: 'entropy_stream',
      impactFx: 'entropy_impact',
    },
    desc: 'Rapid 50ms bio-electric stream crackling from the Horde Arcana.',
  },
  fireball: {
    id: 'fireball',
    objectKey: 'beast_fire3',
    faction: 'beast',
    name: 'Chaos Meteor (Fire/Strata T3)',
    vmKey: 'vm_fire',
    iconKey: 'wep_fireball',
    cost: 250,
    stoneCost: 300,
    reqBuilding: 'fire_shrine',
    minTier: 3,
    damage: 230, // beast_fire3.object max charged damage = 230
    minDamageRatio: 0.35,
    chargeTimeMs: 2250, // beast_fire3.object chargeTime = 2250ms
    chargeFlags: ['velocity', 'damage', 'blastradius', 'blastdamage'],
    unitPierce: 1.1,
    bldPierce: 1.7,
    siegePierce: 1.3,
    speedPenalty: 1.0,
    manaCost: 10,
    cooldown: 0.25,
    minSpeed: 25, // minVelocity 500 * 0.05
    speed: 60, // velocity 1200 * 0.05
    gravity: 10.0, // beast_fire3.object gravity 0.5 * 20
    minSplash: 2.1, // radius 42 * 0.05
    splash: 4.5,
    bldgMult: 1.7,
    pierce: false,
    slowDuration: 0,
    color: [1.0, 0.32, 0.12],
    sfx: 'fireball',
    fx: {
      projModel: 'proj_fireball3',
      modelScale: 1.05,
      spinSpeed: 9.0,
      plumeFlipbook: ['fire_core', 'blaze_exp_1', 'black_smoke'],
      plumeInterval: 0.022,
      plumeSizeStart: 0.65,
      plumeSizeEnd: 2.15,
      plumeLife: 0.48,
      ribbonSprite: 'beam_arrow',
      ribbonWidth: 0.36,
      ribbonMaxPoints: 12,
      ribbonColor: [1.0, 0.38, 0.08, 0.95],
      impactFx: 'fireball_explosion',
      unblockable: true,
    },
    desc: 'Hold LMB up to 2.25s to charge velocity, blast radius & damage up to 230!',
  },
  tempest: {
    id: 'tempest',
    objectKey: 'beast_entropy3',
    faction: 'beast',
    name: 'Rupture (Entropy T3)',
    vmKey: 'vm_strata',
    iconKey: 'wep_rupture',
    cost: 250,
    stoneCost: 300,
    reqBuilding: 'entropy_shrine',
    minTier: 3,
    damage: 90,
    unitPierce: 1.1,
    bldPierce: 1.4,
    siegePierce: 1.75,
    speedPenalty: 1.0,
    manaCost: 7,
    cooldown: 1.10,
    speed: 70,
    gravity: 0.0,
    splash: 5.0,
    homing: true,
    pierce: false,
    slowDuration: 1.6,
    color: [0.42, 1.0, 0.78],
    sfx: 'tempest',
    fx: {
      projModel: null,
      billboardSprite: 'entropy_swirl',
      billboardSize: 1.25,
      spinSpeed: 16.0,
      ribbonSprite: 'beam_elec2',
      ribbonWidth: 0.36,
      ribbonMaxPoints: 12,
      ribbonColor: [0.44, 1.0, 0.82, 0.90],
      trailSprite: 'dust_2',
      trailInterval: 0.025,
      impactFx: 'tempest_explosion',
      unblockable: true,
    },
    desc: 'Living storm vortex that curves toward nearby Legionnaires and explodes!',
  },
  strata_tempest: {
    id: 'strata_tempest',
    objectKey: 'beast_strata2',
    faction: 'beast',
    name: 'Tempest (Strata T2)',
    vmKey: 'vm_strata',
    iconKey: 'wep_tempest',
    cost: 250,
    stoneCost: 300,
    reqBuilding: 'strata_shrine',
    minTier: 2,
    damage: 170, // beast_strata2.object damage 170
    unitPierce: 1.0,
    bldPierce: 0.50,
    siegePierce: 1.0,
    speedPenalty: 1.0,
    manaCost: 9,
    cooldown: 1.40, // beast_strata2.object refreshTime 1400ms
    speed: 150, // beast_strata2.object velocity 3000 * 0.05
    gravity: 0.0,
    splash: 0.0,
    pierce: false,
    slowDuration: 1.2,
    color: [0.55, 0.94, 1.0],
    sfx: 'tempest',
    fx: {
      projModel: null,
      billboardSprite: 'entropy_swirl',
      billboardSize: 0.95,
      spinSpeed: 14.0,
      ribbonSprite: 'beam_elec2',
      ribbonWidth: 0.30,
      ribbonMaxPoints: 10,
      ribbonColor: [0.55, 0.94, 1.0, 0.92],
      impactFx: 'frost_impact',
      unblockable: true,
    },
    desc: 'High-speed 150 m/s Strata T2 wind bolt (170 dmg, 1400ms cooldown).',
  },
  lightning: {
    id: 'lightning',
    objectKey: 'beast_strata3',
    faction: 'beast',
    name: 'Lightning (Strata T3)',
    vmKey: 'vm_strata',
    iconKey: 'wep_lightning',
    cost: 500,
    stoneCost: 400,
    reqBuilding: 'strata_shrine',
    minTier: 3,
    damage: 269, // beast_strata3.object damage 269
    unitPierce: 1.0,
    bldPierce: 0.70,
    siegePierce: 1.0,
    speedPenalty: 1.0,
    manaCost: 20,
    chargeTimeMs: 2666,
    spinupTimeMs: 1333,
    chargeFlags: [],
    damageFlags: ['+energy'],
    cooldown: 1.10, // beast_strata3.object refreshTime 1100ms
    speed: 150, // beast_strata3.object velocity 3000 * 0.05
    gravity: 0.0,
    splash: 0.0,
    pierce: false,
    slowDuration: 0.8,
    color: [0.72, 0.96, 1.0],
    sfx: 'lightning',
    fx: {
      projModel: null,
      billboardSprite: 'impact_glow',
      billboardSize: 0.90,
      ribbonSprite: 'beam_elec3',
      ribbonWidth: 0.34,
      ribbonMaxPoints: 12,
      ribbonColor: [0.72, 0.96, 1.0, 0.95],
      beamFx: 'electric_arc',
      impactFx: 'electric_burst',
      unblockable: true,
    },
    desc: 'Strata T3 sky-bolt dealing 269 dmg at 150 m/s (1100ms cooldown).',
  },
  summon: {
    id: 'summon',
    objectKey: 'beast_summoner_weapon',
    faction: 'beast',
    name: 'Summoner Swarm',
    vmKey: 'vm_spore_heal',
    iconKey: 'wep_spore_heal',
    cost: 0,
    reqBuilding: 'sanctuary',
    minTier: 1,
    damage: 1200, // beast_summoner_weapon.object damage 1200 (unitpierce 0.55 = 660, bldpierce 1.05 = 1260, manaCost 120)
    manaCost: 120,
    transferHealth: 0.35,
    manaTransfer: 10,
    unitPierce: 0.55,
    bldPierce: 1.05,
    siegePierce: 0.48,
    speedPenalty: 0.90,
    healAlly: 93,
    cooldown: 0.30,
    speed: 55.5,
    gravity: 6.0, // beast_summoner_weapon.object gravity 0.3 * 20
    splash: 2.5,
    pierce: false,
    slowDuration: 0,
    color: [0.35, 1.0, 0.62],
    sfx: 'spit',
    fx: {
      projModel: null,
      billboardSprite: 'shamanskull',
      billboardSize: 0.82,
      ribbonSprite: 'beam_heal',
      ribbonWidth: 0.26,
      ribbonMaxPoints: 10,
      ribbonColor: [0.38, 1.0, 0.64, 0.88],
      trailSprite: 'star',
      trailInterval: 0.03,
      impactFx: 'spore_burst',
    },
    desc: 'Summoner spore swarm siphoning 35% life & 10 Mana from enemies while healing allies.',
  },
  spore_heal: {
    id: 'spore_heal',
    objectKey: 'beast_heal',
    faction: 'beast',
    name: 'Mending Spore Burst',
    vmKey: 'vm_spore_heal',
    iconKey: 'wep_spore_heal',
    cost: 0,
    reqBuilding: 'sanctuary',
    minTier: 1,
    damage: 0,
    manaCost: 20,
    transferHealth: 0.30,
    manaTransfer: 10,
    unitPierce: 0.0,
    bldPierce: 0.0,
    siegePierce: 0.0,
    speedPenalty: 0.90,
    healAlly: 93, // beast_heal.gs burst heal
    cooldown: 0.85, // 850ms from beast_heal.object
    speed: 60, // velocity 1200 * 0.05
    gravity: 0.0, // beast_heal.object gravity = 0.0
    splash: 2.5,
    pierce: false,
    slowDuration: 0,
    color: [0.35, 1.0, 0.62],
    sfx: 'spit',
    fx: {
      projModel: null,
      billboardSprite: 'shamanskull',
      billboardSize: 0.82,
      ribbonSprite: 'beam_heal',
      ribbonWidth: 0.26,
      ribbonMaxPoints: 10,
      ribbonColor: [0.38, 1.0, 0.64, 0.88],
      trailSprite: 'star',
      trailInterval: 0.03,
      impactFx: 'spore_burst',
    },
    desc: 'Mystic bio-spores restoring 93 HP per burst to friendly Beasts.',
  },
  boulder_hurl: {
    id: 'boulder_hurl',
    objectKey: 'npc_boulder',
    faction: 'beast',
    name: 'Primal Crag Hurl',
    vmKey: null,
    iconKey: 'unit_behemoth',
    cost: 0,
    reqBuilding: 'den',
    minTier: 3,
    damage: 200,
    unitPierce: 1.0,
    bldPierce: 1.5,
    siegePierce: 1.0,
    speedPenalty: 1.0,
    cooldown: 0.90,
    speed: 25,
    gravity: 20.0, // npc_boulder.object gravity 1.0 * 20
    splash: 7.5,
    bldgMult: 1.5,
    pierce: false,
    slowDuration: 0,
    color: [0.76, 0.60, 0.44],
    sfx: 'mortar',
    fx: {
      projModel: 'proj_rock',
      modelScale: 2.45,
      spinSpeed: 5.5,
      plumeFlipbook: ['dust_1', 'dust_2'],
      plumeInterval: 0.035,
      plumeSizeStart: 0.60,
      plumeSizeEnd: 1.95,
      plumeLife: 0.50,
      impactFx: 'boulder_impact',
      unblockable: true,
    },
    desc: 'Massive granite slab ripped from the earth and hurled by the Behemoth.',
  },
};

export const TACTICAL_ITEMS = {
  // --- HUMAN LEGION INVENTORY ITEMS (Armory / Monastery) ---
  medkit: {
    id: 'medkit',
    faction: 'human',
    slot: 'utility',
    objectKey: 'human_medkit',
    name: 'Medkit',
    iconKey: 'item_medkit',
    cost: 100,
    stoneCost: 0,
    maxCharges: 3,
    cooldown: 8,
    healPct: 0.35,
    desc: 'Restores 35% of your maximum Health immediately (3 charges).',
  },
  ammo_pack: {
    id: 'ammo_pack',
    faction: 'human',
    slot: 'utility',
    objectKey: 'human_ammo_pack',
    name: 'Ammo Pack',
    iconKey: 'item_ammo_pack',
    cost: 150,
    stoneCost: 0,
    isPassive: true,
    ammoMultiplier: 2,
    maxCharges: 0,
    cooldown: 0,
    desc: 'Passive: outfitted with twice as much ammo each time you spawn (human_ammo_pack.object).',
  },
  democharge: {
    id: 'democharge',
    faction: 'human',
    slot: 'tactical',
    objectKey: 'human_demo_pack',
    name: 'Demo Pack',
    iconKey: 'item_democharge',
    cost: 1000, // human_demo_pack.object playerCost = 1000
    stoneCost: 200,
    maxCharges: 1,
    maxDeployment: 1,
    cooldown: 18,
    fuseSeconds: 5.0, // human_demo_pack.object fuseTime = 5000ms (superseded REQ-005 per A1)
    hp: 150,
    maxHp: 150,
    bldgDamage: 6000, // human_demo_pack.object damage = 6000
    unitDamage: 300,
    radius: 6.25, // 125 * 0.05m
    desc: 'Plants a 7.5s timed demolition pack dealing 6,000 siege damage to structures!',
  },
  relocater: {
    id: 'relocater',
    faction: 'human',
    slot: 'tactical',
    objectKey: 'human_relocater',
    name: 'Relocater',
    iconKey: 'item_relocater',
    cost: 500, // human_relocater.object playerCost = 500
    stoneCost: 300,
    maxCharges: 1,
    maxDeployment: 1,
    hp: 50, // Live Silverback64 + human_relocater.object fullHealth = 50
    maxHp: 50,
    beaconLifetime: 60.0,
    maxRange: 180.0,
    cooldown: 22,
    desc: '2-stage quantum beacon: [4] plants beacon (60s); [4] again recalls within 180m & restores 50% Health.',
  },
  landmine: {
    id: 'landmine',
    faction: 'human',
    slot: 'tactical',
    objectKey: 'human_landmine',
    name: 'Landmine',
    iconKey: 'item_landmine',
    cost: 250,
    stoneCost: 100,
    maxCharges: 5,
    maxDeployment: 25, // human_landmine.object maxDeployment = 25 (superseded REQ-051/066 per A1)
    hp: 250, // Live Silverback64 exp_t2_4_deployables_vs_building proven hp = 250
    maxHp: 250,
    cooldown: 10,
    unitDamage: 500,
    bldgDamage: 500,
    radius: 4.2,
    builder1: 'human_research_center',
    requirement1: 'human_chemical_factory',
    requirement2: 'human_demo_pack',
    desc: 'Deploys an armed proximity mine dealing 500 blast damage to approaching enemies (5 charges, max 25 deployed).',
  },
  motion_sensor: {
    id: 'motion_sensor',
    faction: 'human',
    slot: 'tactical',
    objectKey: 'human_motion_sensor',
    name: 'Motion Sensor',
    iconKey: 'item_motion_sensor',
    cost: 200,
    stoneCost: 100,
    maxCharges: 2,
    maxDeployment: 16, // human_motion_sensor.object maxDeployment = 16
    hp: 200, // Live Silverback64 exp_t2_4_deployables_vs_building + human_motion_sensor.object fullHealth = 200
    maxHp: 200,
    cooldown: 12,
    visionRadius: 28,
    duration: 45,
    builder1: 'human_research_center',
    requirement1: 'human_magnetic_factory',
    desc: 'Plants an electric surveillance sensor revealing nearby enemies for 45s (2 charges, max 16 deployed).',
  },
  blessed_potion: {
    id: 'blessed_potion',
    faction: 'human',
    slot: 'utility',
    objectKey: 'human_potion',
    name: 'Blessed Potion',
    iconKey: 'wep_blessed_potion',
    cost: 200,
    stoneCost: 0,
    maxCharges: 12,
    cooldown: 10,
    healPct: 0.25,
    staminaRestorePct: 0.50,
    rabidDuration: 8.0,
    desc: 'Consecrated elixir restoring 25% Health & 50% Stamina + granting 8s combat fervor (2 charges).',
  },
  imobilizer: {
    id: 'imobilizer',
    faction: 'human',
    slot: 'pack',
    objectKey: 'human_imobilizer',
    name: 'Immobilizer',
    iconKey: 'item_imobilizer',
    cost: 300,
    stoneCost: 150,
    maxCharges: 2,
    maxDeployment: 2,
    cooldown: 12,
    isThrown: true, // human_imobilizer.object useWeaponFire 1
    useWeaponFire: 1,
    chargeTimeMs: 800, // human_imobilizer.object chargeTime = 800ms
    chargeFlags: ['velocity'],
    spinupTimeMs: 475,
    velocity: 15.0, // velocity 300 * 0.05
    vertVelocity: 4.0, // vertVelocity 80 * 0.05
    minVelocity: 4.0,
    maxVelocity: 50.0, // maxVelocity 1000 * 0.05
    gravity: 18.0, // human_imobilizer.object gravity 0.9 * 20
    bounce: 0.65, // bounce 0.65
    fuseSeconds: 3.0, // fuseTime 3000ms
    hitWorld: 'die',
    hitBuilding: 'bounce',
    hitUnit: 'bounce',
    unitDamage: 0,
    slowDuration: 4.5,
    radius: 4.6,
    desc: 'Thrown magnetic snare grenade (gravity 0.90, bounce 0.65) that immobilizes enemies for 4.5s (2 charges).',
  },
  disruptor: {
    id: 'disruptor',
    faction: 'human',
    slot: 'pack',
    objectKey: 'human_disruptor',
    name: 'Disruptor Charge',
    iconKey: 'item_disruptor',
    cost: 400,
    stoneCost: 200,
    maxCharges: 3,
    maxDeployment: 0, // human_disruptor.object maxDeployment = 0 (superseded REQ-066 per A1)
    cooldown: 14,
    isThrown: true, // human_disruptor.object useWeaponFire 1
    useWeaponFire: 1,
    chargeTimeMs: 800, // chargeTime = 800ms
    chargeFlags: ['velocity'],
    spinupTimeMs: 475,
    velocity: 15.0, // velocity 300 * 0.05
    vertVelocity: 4.0, // vertVelocity 80 * 0.05
    minVelocity: 4.0,
    maxVelocity: 50.0, // maxVelocity 1000 * 0.05
    gravity: 18.0, // human_disruptor.object gravity 0.9 * 20
    bounce: 0.65, // bounce 0.65
    fuseSeconds: 4.0, // fuseTime 4000ms
    hitWorld: 'bounce',
    hitBuilding: 'bounce',
    hitUnit: 'bounce',
    unitDamage: 360,
    bldgDamage: 36, // 360 * 0.10 bldpierce
    manaDrain: 85,
    staminaDrain: 55,
    radius: 5.75, // radius 115 * 0.05
    builder1: 'human_research_center',
    requirement1: 'human_electric_factory',
    desc: 'Thrown bouncing electric grenade (4.0s fuse, bounce 0.65) draining Mana/Stamina & clearing mines/wards (3 charges).',
  },

  // --- BEAST HORDE INVENTORY ITEMS (Sanctuary / Arcana — NO Medkits or Demo Packs!) ---
  stamina_boost: {
    id: 'stamina_boost',
    faction: 'beast',
    slot: 'utility',
    objectKey: 'beast_stamina_boost',
    name: 'Stamina Crystal',
    iconKey: 'item_stamina_boost',
    cost: 100,
    stoneCost: 0,
    maxCharges: 1,
    cooldown: 8,
    staminaRestorePct: 1.0,
    desc: 'Shatters a primal crystal to restore 100% Stamina for consecutive Leaps & Sprints (3 charges).',
  },
  mana_stone: {
    id: 'mana_stone',
    faction: 'beast',
    slot: 'utility',
    objectKey: 'beast_mana_stone',
    name: 'Mana Stone',
    iconKey: 'item_mana_stone',
    cost: 150,
    stoneCost: 0,
    maxCharges: 1,
    maxDeployment: 0,
    cooldown: 9,
    isThrown: true, // beast_mana_stone.object useWeaponFire 1
    useWeaponFire: 1,
    chargeTimeMs: 800,
    chargeFlags: ['velocity'],
    spinupTimeMs: 200,
    velocity: 15.0,
    vertVelocity: 4.0,
    minVelocity: 0.0,
    maxVelocity: 50.0,
    gravity: 18.0, // beast_mana_stone.object gravity 0.9 * 20
    bounce: 0.65,
    fuseSeconds: 5.0,
    hitWorld: 'die',
    hitBuilding: 'die',
    hitUnit: 'die',
    unitDamage: 0,
    bldgDamage: 0,
    radius: 5.75, // radius 115 * 0.05
    manaRestore: 75,
    passiveManaRegenAdd: 1,
    passiveHealerManaRegenAdd: 2,
    passiveHealerManaRegenRateMult: 2.5,
    passiveManaRegenRateMs: 1000,
    desc: 'Wearing attracts Newerth energy (+1 Mana/sec passive, +2 & 2.5x rate for healers); throwing shatters mana shards.',
  },
  beast_regen: {
    id: 'beast_regen',
    faction: 'beast',
    slot: 'utility',
    objectKey: 'beast_stamina_boost',
    name: 'Regeneration Stone',
    iconKey: 'item_beast_regen',
    cost: 175,
    stoneCost: 0,
    maxCharges: 2,
    cooldown: 10,
    healPct: 0.30,
    desc: 'Primal life stone mending 30% of maximum Health immediately (2 charges).',
  },
  beast_fire_trap: {
    id: 'beast_fire_trap',
    faction: 'beast',
    slot: 'tactical',
    objectKey: 'beast_fire_trap',
    name: 'Fire Ward',
    iconKey: 'item_beast_fire_trap',
    cost: 350,
    stoneCost: 150,
    maxCharges: 5,
    maxDeployment: 25, // beast_fire_trap.object maxDeployment = 25 (superseded REQ-066 per A1)
    hp: 250, // Live Silverback64 proven hp = 250
    maxHp: 250,
    cooldown: 12,
    unitDamage: 500,
    bldgDamage: 500,
    radius: 5.0,
    builder1: 'beast_arcana',
    requirement1: 'beast_fire_shrine',
    desc: 'Plants a volatile Fire Ward dealing 500 fire damage when enemies step near (5 charges, max 25 deployed).',
  },
  beast_snare: {
    id: 'beast_snare',
    faction: 'beast',
    slot: 'tactical',
    objectKey: 'beast_snare',
    name: 'Entropy Snare',
    iconKey: 'item_beast_snare',
    cost: 250,
    stoneCost: 100,
    maxCharges: 3,
    maxDeployment: 0,
    hp: 250, // Live Silverback64 proven hp = 250
    maxHp: 250,
    cooldown: 10,
    isThrown: true, // beast_snare.object useWeaponFire 1
    useWeaponFire: 1,
    chargeTimeMs: 800,
    chargeFlags: ['velocity'],
    spinupTimeMs: 475,
    velocity: 15.0,
    vertVelocity: 4.0,
    minVelocity: 4.0,
    maxVelocity: 50.0,
    gravity: 18.0, // beast_snare.object gravity 0.9 * 20
    bounce: 0.65,
    fuseSeconds: 3.0,
    hitWorld: 'die',
    hitBuilding: 'bounce',
    hitUnit: 'die',
    unitDamage: 0,
    slowDuration: 4.0,
    radius: 4.5,
    desc: 'Thrown living-root snare (gravity 0.90, bounce 0.65) that roots & cripples enemy movement for 4.0s (3 charges).',
  },
  beast_camo: {
    id: 'beast_camo',
    faction: 'beast',
    slot: 'tactical',
    objectKey: 'beast_camouflage',
    name: 'Predator Shroud',
    iconKey: 'item_beast_camo',
    cost: 300,
    stoneCost: 150,
    maxCharges: 1,
    cooldown: 16,
    duration: 15.0, // Cloudtop verified beast_camouflage.state duration = 15.0s
    fadeTimeMs: 600,
    desc: 'Cloaks the Beast in natural camouflage (+18% stalk speed & reduced detection for 15s; breaks on hit).',
  },
  beast_portal: {
    id: 'beast_portal',
    faction: 'beast',
    slot: 'tactical',
    objectKey: 'beast_gateway',
    name: 'Lair Recall',
    iconKey: 'item_beast_portal',
    cost: 500,
    stoneCost: 250,
    maxCharges: 1,
    maxDeployment: 1,
    cooldown: 22,
    desc: 'Opens a primal burrow rift recalling you to your Lair perimeter and restoring 50% Stamina & Mana.',
  },
  beast_immolate: {
    id: 'beast_immolate',
    faction: 'beast',
    slot: 'pack',
    objectKey: 'beast_immolate',
    name: 'Sacrificial Ward',
    iconKey: 'item_beast_immolate',
    cost: 650,
    stoneCost: 200,
    maxCharges: 1,
    maxDeployment: 1,
    cooldown: 18,
    fuseSeconds: 5.0,
    hp: 150,
    maxHp: 150,
    bldgDamage: 7000, // beast_immolate.object damage = 7000, bldpierce = 1.0
    unitDamage: 1400, // beast_immolate.object damage = 7000 * unitpierce 0.20 = 1400
    selfDamagePerTick: 0, // Official game64.so (exp_beast_snare_immolate): placed ground bomb, 0 self-burn
    radius: 5.8,
    builder1: 'beast_arcana',
    requirement1: 'beast_fire_shrine',
    requirement2: 'beast_fire_trap',
    desc: 'Plants a 5.0s sacrificial explosive ward (7,000 structure / 1,400 unit damage) with zero self-damage.',
  },
  beast_protect: {
    id: 'beast_protect',
    faction: 'beast',
    slot: 'pack',
    objectKey: 'beast_protect',
    name: 'Storm Shield',
    iconKey: 'item_beast_protect',
    cost: 500, // beast_protect.object playerCost = 500
    stoneCost: 150,
    maxCharges: 1,
    cooldown: 15,
    duration: 10.0, // Cloudtop verified beast_protect.state duration = 10.0s
    shieldSeconds: 10.0,
    armorAdd: 0.45,
    splashProtect: 1,
    healPct: 0.20,
    desc: 'Encases the Beast in living stone (+20% Health, +45% armor & 50% splash protection for 10s, 1 charge).',
  },
  beast_6thsense: {
    id: 'beast_6thsense',
    faction: 'beast',
    slot: 'pack',
    objectKey: 'beast_tracking_sense',
    name: 'Sixth Sense',
    iconKey: 'item_beast_6thsense',
    cost: 300, // beast_tracking_sense.object playerCost = 300
    stoneCost: 100,
    isPassive: true, // beast_tracking_sense.object ammoMax = -1, useWeaponFire = 0 (always-on passive tracking sense)
    maxCharges: 0,
    cooldown: 0,
    visionRadius: 45,
    regenRateAdd: 3.0,
    duration: 45,
    desc: 'Passive primal tracking sense (ammoMax -1, always active while carried): reveals nearby enemies & traps within 45m.',
  },
};

export function getFactionItems(faction, slotFilter = null) {
  const fac = faction === 'beast' ? 'beast' : 'human';
  return Object.values(TACTICAL_ITEMS).filter(
    (it) => it.faction === fac && (!slotFilter || it.slot === slotFilter)
  );
}

export function sanitizeItemForFaction(itemId, faction, slot = 'tactical') {
  const fac = faction === 'beast' ? 'beast' : 'human';
  const def = itemId ? TACTICAL_ITEMS[itemId] : null;
  if (def && def.faction === fac && (!slot || def.slot === slot)) {
    return def.id;
  }
  if (fac === 'beast') {
    if (itemId === 'relocater' && slot === 'tactical') return 'beast_portal';
    if (slot === 'utility') return 'stamina_boost';
    if (slot === 'pack') return 'beast_protect';
    return 'beast_fire_trap';
  }
  if (slot === 'utility') return 'medkit';
  if (slot === 'pack') return 'imobilizer';
  return 'democharge';
}

// Exact Oriented Rectangular 3D SMDL Bounding Boxes (OBB) for Buildings, Mines, Props & Unit Hitboxes (REQ-024, REQ-035)
// Matches the solid structural wall dimensions of each Silverback .model (`surf` collision volumes) with zero interior gaps.
export const BUILDING_OBB_SPECS = {
  stronghold: {
    offsetX: 0.002, offsetZ: 0.492, halfX: 10.644, halfZ: 10.956, hx: 10.644, hz: 10.956, minY: -0.0, maxY: 14.26,
    parts: [
      { offsetX: 0.002, offsetZ: -0.047, halfX: 10.644, halfZ: 10.416, minY: -0.0, maxY: 14.204 },
      { offsetX: 4.873, offsetZ: 10.686, halfX: 1.788, halfZ: 0.762, minY: -0.0, maxY: 14.26, polyXZ: [[-1.788,-0.762],[1.788,-0.762],[0.695,0.762],[-0.695,0.762]] },
      { offsetX: -4.771, offsetZ: 10.686, halfX: 1.788, halfZ: 0.762, minY: -0.0, maxY: 14.26, polyXZ: [[-1.788,-0.762],[1.788,-0.762],[0.695,0.762],[-0.695,0.762]] },
    ],
  },
  stronghold2: {
    offsetX: 0.002, offsetZ: 0.492, halfX: 10.644, halfZ: 10.956, hx: 10.644, hz: 10.956, minY: -0.0, maxY: 14.26,
    parts: [
      { offsetX: 0.002, offsetZ: -0.047, halfX: 10.644, halfZ: 10.416, minY: -0.0, maxY: 14.204 },
      { offsetX: 4.873, offsetZ: 10.686, halfX: 1.788, halfZ: 0.762, minY: -0.0, maxY: 14.26, polyXZ: [[-1.788,-0.762],[1.788,-0.762],[0.695,0.762],[-0.695,0.762]] },
      { offsetX: -4.771, offsetZ: 10.686, halfX: 1.788, halfZ: 0.762, minY: -0.0, maxY: 14.26, polyXZ: [[-1.788,-0.762],[1.788,-0.762],[0.695,0.762],[-0.695,0.762]] },
    ],
  },
  stronghold3: {
    offsetX: 0.002, offsetZ: 0.492, halfX: 10.644, halfZ: 10.956, hx: 10.644, hz: 10.956, minY: -0.0, maxY: 14.26,
    parts: [
      { offsetX: 0.002, offsetZ: -0.047, halfX: 10.644, halfZ: 10.416, minY: -0.0, maxY: 14.204 },
      { offsetX: 4.873, offsetZ: 10.686, halfX: 1.788, halfZ: 0.762, minY: -0.0, maxY: 14.26, polyXZ: [[-1.788,-0.762],[1.788,-0.762],[0.695,0.762],[-0.695,0.762]] },
      { offsetX: -4.771, offsetZ: 10.686, halfX: 1.788, halfZ: 0.762, minY: -0.0, maxY: 14.26, polyXZ: [[-1.788,-0.762],[1.788,-0.762],[0.695,0.762],[-0.695,0.762]] },
    ],
  },
  armory: {
    offsetX: 0.419, offsetZ: 0.145, halfX: 7.867, halfZ: 4.764, hx: 7.867, hz: 4.764, minY: -4.815, maxY: 5.613,
    parts: [
      { offsetX: 0.044, offsetZ: 0.145, halfX: 4.764, halfZ: 4.764, minY: -4.741, maxY: 3.663, polyXZ: [[-4.764,1.451],[-4.394,-2.343],[-1.451,-4.764],[2.343,-4.394],[4.764,-1.451],[4.394,2.343],[1.451,4.764],[-2.343,4.394]] },
      { offsetX: -7.297, offsetZ: 0.316, halfX: 0.15, halfZ: 0.15, minY: -0.078, maxY: 2.596 },
      { offsetX: -5.849, offsetZ: 2.059, halfX: 0.775, halfZ: 0.501, minY: -0.078, maxY: 0.26 },
      { offsetX: -5.703, offsetZ: -0.688, halfX: 1.726, halfZ: 1.188, minY: -2.506, maxY: 2.337 },
      { offsetX: 5.841, offsetZ: 1.399, halfX: 2.445, halfZ: 1.91, minY: -4.815, maxY: 5.613 },
      { offsetX: -5.833, offsetZ: 1.942, halfX: 1.188, halfZ: 0.757, minY: -2.534, maxY: 0.134 },
    ],
  },
  garrison: {
    offsetX: 0.274, offsetZ: -1.004, halfX: 3.25, halfZ: 4.695, hx: 3.25, hz: 4.695, minY: -3.853, maxY: 9.331,
    parts: [
      { offsetX: -0.43, offsetZ: -2.841, halfX: 1.964, halfZ: 2.857, minY: -3.84, maxY: 4.025 },
      { offsetX: 0.252, offsetZ: 0.463, halfX: 3.228, halfZ: 3.228, minY: -3.853, maxY: 4.046, polyXZ: [[-3.228,0.106],[-2.358,-2.208],[-0.106,-3.228],[2.208,-2.358],[3.228,-0.106],[2.358,2.208],[0.106,3.228],[-2.208,2.358]] },
      { offsetX: 2.038, offsetZ: 1.36, halfX: 1.487, halfZ: 2.166, minY: -0.0, maxY: 4.031, polyXZ: [[-1.487,2.166],[0.879,-2.166],[1.487,0.405],[1.005,1.288]] },
      { offsetX: -1.348, offsetZ: 1.367, halfX: 1.567, halfZ: 2.038, minY: -0.0, maxY: 4.031, polyXZ: [[-1.567,0.58],[-1.216,-2.038],[1.567,2.038],[-0.999,1.411]] },
      { offsetX: -0.394, offsetZ: -3.322, halfX: 1.799, halfZ: 1.84, minY: -0.0, maxY: 9.331 },
    ],
  },
  lab: {
    offsetX: -1.377, offsetZ: 0.428, halfX: 5.723, halfZ: 5.21, hx: 5.723, hz: 5.21, minY: -1.431, maxY: 5.906,
    parts: [
      { offsetX: -1.251, offsetZ: -0.215, halfX: 4.685, halfZ: 4.568, minY: -1.366, maxY: 5.906, polyXZ: [[-4.685,-0.0],[-4.221,-2.033],[-2.921,-3.663],[-1.043,-4.568],[1.043,-4.568],[2.921,-3.663],[4.221,-2.033],[4.685,-0.0],[4.221,2.033],[2.921,3.663],[1.043,4.568],[-1.043,4.568],[-2.921,3.663],[-4.221,2.033]] },
      { offsetX: 3.027, offsetZ: -0.255, halfX: 1.319, halfZ: 1.906, minY: -1.431, maxY: 5.895 },
      { offsetX: -5.78, offsetZ: -0.255, halfX: 1.319, halfZ: 1.906, minY: -1.431, maxY: 5.84 },
      { offsetX: -1.203, offsetZ: 4.319, halfX: 1.906, halfZ: 1.319, minY: -1.431, maxY: 5.841 },
    ],
  },
  siege: {
    offsetX: 0.191, offsetZ: -1.04, halfX: 7.658, halfZ: 5.995, hx: 7.658, hz: 5.995, minY: -5.944, maxY: 9.071,
    parts: [
      { offsetX: 0.191, offsetZ: 0.063, halfX: 7.658, halfZ: 4.892, minY: -5.93, maxY: 1.357, polyXZ: [[-7.658,-3.764],[-0.098,-4.892],[7.658,-3.661],[6.988,1.221],[3.934,3.934],[0.018,4.892],[-3.907,3.95],[-7.0,1.218]] },
      { offsetX: 0.022, offsetZ: -4.407, halfX: 2.628, halfZ: 2.628, minY: -5.944, maxY: 7.545, polyXZ: [[-2.628,-0.006],[-0.006,-2.628],[2.628,0.006],[0.006,2.628]] },
      { offsetX: 0.027, offsetZ: -4.532, halfX: 1.909, halfZ: 1.909, minY: 7.545, maxY: 9.071, polyXZ: [[-1.909,0.0],[-0.0,-1.909],[1.909,0.0],[0.0,1.909]] },
    ],
  },
  tower: {
    offsetX: 0.017, offsetZ: -0.102, halfX: 3.578, halfZ: 3.587, hx: 3.578, hz: 3.587, minY: -2.376, maxY: 16.806,
    parts: [
      { offsetX: 0.017, offsetZ: -0.102, halfX: 3.578, halfZ: 3.587, minY: -2.376, maxY: 16.806 },
    ],
  },
  elec_tower: {
    offsetX: 0.017, offsetZ: -0.102, halfX: 3.578, halfZ: 3.587, hx: 3.578, hz: 3.587, minY: -2.376, maxY: 16.806,
    parts: [
      { offsetX: 0.017, offsetZ: -0.102, halfX: 3.578, halfZ: 3.587, minY: -2.376, maxY: 15.849 },
      { offsetX: -0.153, offsetZ: -0.212, halfX: 0.15, halfZ: 0.15, minY: 15.849, maxY: 16.806 },
    ],
  },
  mag_tower: {
    offsetX: 0.017, offsetZ: -0.093, halfX: 3.578, halfZ: 3.578, hx: 3.578, hz: 3.578, minY: -2.097, maxY: 17.302,
    parts: [
      { offsetX: 0.017, offsetZ: -0.093, halfX: 3.578, halfZ: 3.578, minY: -2.097, maxY: 17.302 },
    ],
  },
  chem_tower: {
    offsetX: 0.017, offsetZ: -0.102, halfX: 3.578, halfZ: 3.587, hx: 3.578, hz: 3.587, minY: -2.376, maxY: 16.806,
    parts: [
      { offsetX: 0.017, offsetZ: -0.102, halfX: 3.578, halfZ: 3.587, minY: -2.376, maxY: 16.281 },
      { offsetX: 0.017, offsetZ: -0.102, halfX: 0.923, halfZ: 0.925, minY: 16.249, maxY: 16.806 },
    ],
  },
  magnetic: {
    offsetX: -0.821, offsetZ: -0.667, halfX: 3.141, halfZ: 3.131, hx: 3.141, hz: 3.131, minY: -2.649, maxY: 2.736,
    parts: [
      { offsetX: -2.424, offsetZ: 1.002, halfX: 1.538, halfZ: 1.463, minY: -2.649, maxY: 1.38, polyXZ: [[-1.538,-0.0],[-1.245,-0.904],[-0.475,-1.463],[0.475,-1.463],[1.245,-0.904],[1.538,-0.0],[1.245,0.904],[0.475,1.463],[-0.475,1.463],[-1.245,0.904]] },
      { offsetX: 0.199, offsetZ: -1.688, halfX: 2.121, halfZ: 2.11, minY: -2.63, maxY: 1.319 },
      { offsetX: 0.106, offsetZ: 1.458, halfX: 0.453, halfZ: 0.386, minY: -0.102, maxY: 2.736 },
    ],
  },
  electric: {
    offsetX: 0.084, offsetZ: -0.671, halfX: 5.065, halfZ: 3.901, hx: 5.065, hz: 3.901, minY: -3.437, maxY: 4.931,
    parts: [
      { offsetX: -1.84, offsetZ: 0.225, halfX: 0.543, halfZ: 0.573, minY: 0.003, maxY: 4.931 },
      { offsetX: -1.116, offsetZ: -2.626, halfX: 2.751, halfZ: 0.15, minY: -3.098, maxY: 1.129 },
      { offsetX: -1.584, offsetZ: 2.781, halfX: 2.193, halfZ: 0.15, minY: 0.003, maxY: 1.14 },
      { offsetX: 2.828, offsetZ: -0.405, halfX: 0.71, halfZ: 0.728, minY: 0.027, maxY: 0.674, polyXZ: [[-0.71,-0.324],[-0.203,-0.728],[0.429,-0.584],[0.71,0.0],[0.429,0.584],[-0.203,0.728],[-0.71,0.324]] },
      { offsetX: 1.318, offsetZ: -1.55, halfX: 0.71, halfZ: 0.728, minY: 0.027, maxY: 0.674, polyXZ: [[-0.71,-0.324],[-0.203,-0.728],[0.429,-0.584],[0.71,0.0],[0.429,0.584],[-0.203,0.728],[-0.71,0.324]] },
      { offsetX: 2.971, offsetZ: -2.394, halfX: 2.178, halfZ: 2.178, minY: -3.437, maxY: 1.977, polyXZ: [[-2.178,0.0],[-1.54,-1.54],[0.0,-2.178],[1.54,-1.54],[2.178,-0.0],[1.54,1.54],[-0.0,2.178],[-1.54,1.54]] },
      { offsetX: -4.201, offsetZ: 2.45, halfX: 0.78, halfZ: 0.78, minY: -3.437, maxY: 1.086, polyXZ: [[-0.78,0.0],[-0.551,-0.551],[0.0,-0.78],[0.551,-0.551],[0.78,-0.0],[0.551,0.551],[0.0,0.78],[-0.551,0.551]] },
      { offsetX: -4.201, offsetZ: -2.585, halfX: 0.78, halfZ: 0.78, minY: -3.437, maxY: 1.086, polyXZ: [[-0.78,-0.0],[-0.551,-0.551],[-0.0,-0.78],[0.551,-0.551],[0.78,0.0],[0.551,0.551],[-0.0,0.78],[-0.551,0.551]] },
      { offsetX: -4.164, offsetZ: -0.054, halfX: 0.15, halfZ: 2.758, minY: -3.077, maxY: 1.147 },
      { offsetX: 3.897, offsetZ: 0.25, halfX: 0.15, halfZ: 1.339, minY: 0.004, maxY: 1.143 },
      { offsetX: -1.128, offsetZ: -2.222, halfX: 0.196, halfZ: 0.203, minY: -0.025, maxY: 4.135, polyXZ: [[-0.196,0.0],[-0.139,-0.144],[0.0,-0.203],[0.139,-0.144],[0.196,-0.0],[0.139,0.144],[0.0,0.203],[-0.139,0.144]] },
      { offsetX: 0.318, offsetZ: -2.222, halfX: 0.216, halfZ: 0.219, minY: 0.023, maxY: 4.553, polyXZ: [[-0.216,-0.0],[-0.153,-0.155],[0.0,-0.219],[0.153,-0.155],[0.216,0.0],[0.153,0.155],[0.0,0.219],[-0.153,0.155]] },
    ],
  },
  chemical: {
    offsetX: 0.144, offsetZ: -0.156, halfX: 1.817, halfZ: 3.535, hx: 1.817, hz: 3.535, minY: -2.279, maxY: 4.061,
    parts: [
      { offsetX: -0.009, offsetZ: 1.498, halfX: 1.664, halfZ: 1.622, minY: -2.25, maxY: 3.094, polyXZ: [[-1.664,0.0],[-1.499,-0.722],[-1.037,-1.301],[-0.37,-1.622],[0.37,-1.622],[1.037,-1.301],[1.499,-0.722],[1.664,0.0],[1.499,0.722],[1.037,1.301],[0.37,1.622],[-0.37,1.622],[-1.037,1.301],[-1.499,0.722]] },
      { offsetX: 0.158, offsetZ: -1.986, halfX: 1.663, halfZ: 1.621, minY: -2.264, maxY: 4.061, polyXZ: [[-1.663,-0.0],[-1.498,-0.722],[-1.037,-1.3],[-0.37,-1.621],[0.37,-1.621],[1.037,-1.3],[1.498,-0.722],[1.663,0.0],[1.498,0.722],[1.037,1.3],[0.37,1.621],[-0.37,1.621],[-1.037,1.3],[-1.498,0.722]] },
      { offsetX: 1.565, offsetZ: -0.96, halfX: 0.395, halfZ: 0.417, minY: -2.264, maxY: 1.38, polyXZ: [[-0.395,0.203],[0.153,-0.417],[0.395,-0.203],[-0.153,0.417]] },
      { offsetX: 1.299, offsetZ: -3.179, halfX: 0.483, halfZ: 0.513, minY: -2.279, maxY: 1.685, polyXZ: [[-0.483,-0.177],[0.026,-0.513],[0.483,0.177],[-0.026,0.513]] },
      { offsetX: -0.04, offsetZ: 3.145, halfX: 0.36, halfZ: 0.234, minY: -2.276, maxY: 0.538, polyXZ: [[-0.36,0.189],[-0.356,-0.234],[0.355,-0.228],[0.36,-0.189],[0.356,0.234],[-0.355,0.228]] },
    ],
  },
  research: {
    offsetX: 0.19, offsetZ: 0.196, halfX: 10.336, halfZ: 4.417, hx: 10.336, hz: 4.417, minY: -4.937, maxY: 3.909,
    parts: [
      { offsetX: 0.19, offsetZ: 0.002, halfX: 10.336, halfZ: 4.223, minY: -4.937, maxY: 3.909, polyXZ: [[-10.336,0.559],[-10.143,-1.446],[-8.909,-3.259],[-6.248,-4.223],[6.364,-4.185],[8.871,-3.375],[10.336,-0.868],[10.336,0.598],[8.986,3.182],[6.402,4.223],[-5.13,4.03],[-8.254,3.375],[-9.642,2.063]] },
      { offsetX: 0.343, offsetZ: 0.636, halfX: 6.162, halfZ: 2.993, minY: -0.005, maxY: 0.143 },
      { offsetX: -9.059, offsetZ: -2.031, halfX: 0.926, halfZ: 1.109, minY: -0.0, maxY: 0.839, polyXZ: [[-0.926,0.0],[-0.703,-0.724],[-0.137,-1.109],[0.506,-0.976],[0.926,-0.385],[0.926,0.385],[0.506,0.976],[-0.137,1.109],[-0.703,0.724]] },
      { offsetX: 5.505, offsetZ: 3.504, halfX: 0.926, halfZ: 1.109, minY: -0.0, maxY: 0.839, polyXZ: [[-0.926,-0.385],[-0.506,-0.976],[0.137,-1.109],[0.703,-0.724],[0.926,0.0],[0.703,0.724],[0.137,1.109],[-0.506,0.976],[-0.926,0.385]] },
      { offsetX: 9.396, offsetZ: -1.91, halfX: 0.926, halfZ: 1.109, minY: -0.0, maxY: 0.839, polyXZ: [[-0.926,-0.385],[-0.506,-0.976],[0.137,-1.109],[0.703,-0.724],[0.926,-0.0],[0.703,0.724],[0.137,1.109],[-0.506,0.976],[-0.926,0.385]] },
      { offsetX: -5.227, offsetZ: 3.438, halfX: 0.926, halfZ: 1.109, minY: -0.0, maxY: 0.839, polyXZ: [[-0.926,0.0],[-0.703,-0.724],[-0.137,-1.109],[0.506,-0.976],[0.926,-0.385],[0.926,0.385],[0.506,0.976],[-0.137,1.109],[-0.703,0.724]] },
    ],
  },
  outpost: {
    offsetX: 0.146, offsetZ: -0.298, halfX: 5.916, halfZ: 3.425, hx: 5.916, hz: 3.425, minY: -4.058, maxY: 5.321,
    parts: [
      { offsetX: 0.022, offsetZ: 0.078, halfX: 3.097, halfZ: 3.05, minY: -3.674, maxY: 3.084, polyXZ: [[-3.097,0.0],[-2.91,-1.059],[-2.372,-1.991],[-1.548,-2.682],[-0.538,-3.05],[0.538,-3.05],[1.548,-2.682],[2.372,-1.991],[2.91,-1.059],[3.097,-0.0],[2.91,1.059],[2.372,1.991],[1.548,2.682],[0.538,3.05],[-0.538,3.05],[-1.548,2.682],[-2.372,1.991],[-2.91,1.059]] },
      { offsetX: 0.022, offsetZ: 0.024, halfX: 2.416, halfZ: 2.234, minY: 2.707, maxY: 5.321, polyXZ: [[-2.416,0.0],[-2.27,-0.776],[-1.85,-1.458],[-1.208,-1.965],[-0.419,-2.234],[0.419,-2.234],[1.208,-1.965],[1.85,-1.458],[2.27,-0.776],[2.416,-0.0],[2.27,0.776],[1.85,1.458],[1.208,1.965],[0.419,2.234],[-0.419,2.234],[-1.208,1.965],[-1.85,1.458],[-2.27,0.776]] },
      { offsetX: 0.022, offsetZ: -1.659, halfX: 1.595, halfZ: 2.064, minY: -4.058, maxY: 3.101, polyXZ: [[-1.595,0.0],[-1.499,-0.717],[-1.222,-1.347],[-0.798,-1.815],[-0.277,-2.064],[0.277,-2.064],[0.798,-1.815],[1.222,-1.347],[1.499,-0.717],[1.595,0.0],[1.499,0.717],[1.222,1.347],[0.798,1.815],[0.277,2.064],[-0.277,2.064],[-0.798,1.815],[-1.222,1.347],[-1.499,0.717]] },
      { offsetX: -4.086, offsetZ: 0.897, halfX: 1.227, halfZ: 0.552, minY: -3.002, maxY: 1.37, polyXZ: [[-1.227,-0.309],[-1.138,-0.552],[1.227,0.309],[1.138,0.552]] },
      { offsetX: -5.439, offsetZ: 0.372, halfX: 0.331, halfZ: 0.287, minY: -2.998, maxY: 1.366, polyXZ: [[-0.331,-0.0],[-0.166,-0.287],[0.166,-0.287],[0.331,-0.0],[0.166,0.287],[-0.166,0.287]] },
      { offsetX: -2.295, offsetZ: 1.537, halfX: 0.796, halfZ: 0.796, minY: -2.998, maxY: 1.582, polyXZ: [[-0.796,-0.213],[-0.213,-0.796],[0.583,-0.583],[0.796,0.213],[0.213,0.796],[-0.583,0.583]] },
      { offsetX: 2.309, offsetZ: 1.538, halfX: 0.796, halfZ: 0.796, minY: -2.998, maxY: 1.582, polyXZ: [[-0.796,0.213],[-0.583,-0.583],[0.213,-0.796],[0.796,-0.213],[0.583,0.583],[-0.213,0.796]] },
      { offsetX: 5.731, offsetZ: 1.558, halfX: 0.331, halfZ: 0.287, minY: -3.104, maxY: 1.662, polyXZ: [[-0.331,-0.0],[-0.166,-0.287],[0.166,-0.287],[0.331,-0.0],[0.166,0.287],[-0.166,0.287]] },
      { offsetX: 4.064, offsetZ: 1.551, halfX: 1.636, halfZ: 0.165, minY: -3.033, maxY: 1.594 },
    ],
  },
  lair: {
    offsetX: 0.322, offsetZ: -1.69, halfX: 13.351, halfZ: 14.814, hx: 13.351, hz: 14.814, minY: -0.41, maxY: 16.322,
    parts: [
      { offsetX: 7.255, offsetZ: 0.637, halfX: 6.418, halfZ: 6.474, minY: -0.41, maxY: 16.322, polyXZ: [[-6.418,2.547],[-5.992,-3.215],[-1.22,-6.474],[4.303,-4.776],[6.418,0.601],[3.534,5.608],[-2.179,6.474]] },
      { offsetX: -6.537, offsetZ: 2.097, halfX: 6.492, halfZ: 6.33, minY: -0.41, maxY: 16.322, polyXZ: [[-6.492,-1.804],[-2.893,-6.325],[2.885,-6.33],[6.492,-1.816],[5.211,3.819],[0.007,6.33],[-5.201,3.828]] },
      { offsetX: -6.528, offsetZ: -4.772, halfX: 6.297, halfZ: 6.196, minY: -0.41, maxY: 16.322, polyXZ: [[-6.297,-2.289],[0.486,-6.196],[6.297,-0.952],[3.106,6.196],[-4.678,5.37]] },
      { offsetX: 6.096, offsetZ: -4.054, halfX: 5.902, halfZ: 6.653, minY: -0.41, maxY: 16.322, polyXZ: [[-5.902,3.084],[-5.622,-3.569],[0.28,-6.653],[5.902,-3.084],[5.622,3.569],[-0.28,6.653]] },
      { offsetX: -0.024, offsetZ: -10.535, halfX: 5.838, halfZ: 5.97, minY: -0.41, maxY: 16.322, polyXZ: [[-5.838,-1.352],[-3.928,-4.526],[-0.518,-5.97],[3.09,-5.135],[5.518,-2.338],[5.838,1.352],[3.928,4.526],[0.518,5.97],[-3.09,5.135],[-5.518,2.338]] },
      { offsetX: -3.183, offsetZ: 9.157, halfX: 3.733, halfZ: 3.725, minY: -0.41, maxY: 16.322, polyXZ: [[-3.733,0.568],[-2.657,-2.594],[0.486,-3.725],[3.33,-1.973],[3.733,1.343],[1.392,3.725],[-1.931,3.381]] },
      { offsetX: 3.025, offsetZ: 9.25, halfX: 3.755, halfZ: 3.874, minY: -0.41, maxY: 16.322, polyXZ: [[-3.755,-0.166],[-0.712,-3.874],[3.755,-2.125],[3.472,2.663],[-1.169,3.874]] },
      { offsetX: -0.094, offsetZ: 0.433, halfX: 4.758, halfZ: 7.994, minY: -0.0, maxY: 16.322 },
    ],
  },
  sublair: {
    offsetX: -0.104, offsetZ: -0.027, halfX: 5.337, halfZ: 6.258, hx: 5.337, hz: 6.258, minY: -3.525, maxY: 5.274,
    parts: [
      { offsetX: -0.393, offsetZ: -4.474, halfX: 4.278, halfZ: 1.811, minY: -3.525, maxY: 5.273, polyXZ: [[-4.278,1.811],[-1.009,-1.811],[1.009,-1.811],[4.278,1.811]] },
      { offsetX: 1.996, offsetZ: 4.41, halfX: 2.047, halfZ: 1.82, minY: -3.525, maxY: 5.244, polyXZ: [[-2.047,-0.047],[1.986,-1.82],[2.047,0.874],[-0.103,1.82]] },
      { offsetX: -0.104, offsetZ: -0.397, halfX: 5.337, halfZ: 5.087, minY: -3.38, maxY: 5.274, polyXZ: [[-5.337,-1.049],[-3.435,-3.899],[-0.222,-5.087],[3.076,-4.16],[5.199,-1.471],[5.337,1.952],[3.435,4.803],[0.222,5.087],[-3.076,4.714],[-4.904,3.763]] },
      { offsetX: 2.305, offsetZ: -4.087, halfX: 1.856, halfZ: 2.165, minY: -3.525, maxY: 5.244, polyXZ: [[-1.856,-2.165],[0.592,-1.827],[1.856,-0.549],[1.243,2.165]] },
    ],
  },
  sanctuary: {
    offsetX: -0.111, offsetZ: -0.082, halfX: 5.019, halfZ: 4.347, hx: 5.019, hz: 4.347, minY: -2.24, maxY: 9.626,
    parts: [
      { offsetX: -2.404, offsetZ: 0.326, halfX: 2.726, halfZ: 1.907, minY: -1.673, maxY: 6.624 },
      { offsetX: -0.115, offsetZ: 2.358, halfX: 2.22, halfZ: 1.907, minY: -1.613, maxY: 9.626 },
      { offsetX: 2.71, offsetZ: 0.326, halfX: 2.198, halfZ: 1.907, minY: -1.548, maxY: 7.245 },
      { offsetX: 2.508, offsetZ: -2.34, halfX: 2.1, halfZ: 2.089, minY: -2.08, maxY: 3.044, polyXZ: [[-2.1,0.584],[0.621,-2.089],[2.1,-0.584],[-0.621,2.089]] },
      { offsetX: -2.619, offsetZ: -2.34, halfX: 2.14, halfZ: 2.032, minY: -2.24, maxY: 3.016, polyXZ: [[-2.14,-0.413],[-0.788,-2.032],[2.14,0.413],[0.788,2.032]] },
    ],
  },
  arcana: {
    offsetX: -0.634, offsetZ: 0.264, halfX: 6.036, halfZ: 7.133, hx: 6.036, hz: 7.133, minY: -3.402, maxY: 6.796,
    parts: [
      { offsetX: -0.609, offsetZ: 6.506, halfX: 1.665, halfZ: 0.89, minY: -3.261, maxY: 4.582, polyXZ: [[-1.665,-0.89],[1.665,-0.89],[1.014,0.89],[-1.014,0.89]] },
      { offsetX: 1.812, offsetZ: -4.255, halfX: 3.399, halfZ: 2.614, minY: -3.261, maxY: 4.582, polyXZ: [[-3.399,-0.755],[-0.824,-2.614],[3.318,-0.561],[3.399,2.614]] },
      { offsetX: -0.634, offsetZ: 0.421, halfX: 6.036, halfZ: 6.129, minY: -3.402, maxY: 4.566, polyXZ: [[-6.036,-0.003],[-4.578,-4.003],[-0.89,-6.129],[3.302,-5.387],[6.036,-2.124],[6.034,2.133],[3.295,5.392],[-0.898,6.129],[-4.583,3.998]] },
      { offsetX: -0.099, offsetZ: 0.552, halfX: 2.817, halfZ: 2.86, minY: 4.38, maxY: 6.796, polyXZ: [[-2.817,-0.002],[-2.136,-1.868],[-0.415,-2.86],[1.541,-2.514],[2.817,-0.991],[2.815,0.995],[1.538,2.516],[-0.419,2.86],[-2.138,1.865]] },
    ],
  },
  entropy_shrine: {
    offsetX: 0.121, offsetZ: 0.962, halfX: 6.087, halfZ: 5.531, hx: 6.087, hz: 5.531, minY: -3.259, maxY: 5.262,
    parts: [
      { offsetX: -0.545, offsetZ: 1.188, halfX: 4.088, halfZ: 3.888, minY: -3.225, maxY: 5.256, polyXZ: [[-4.088,0.0],[-3.307,-2.403],[-1.263,-3.888],[1.263,-3.888],[3.307,-2.403],[4.088,-0.0],[3.307,2.403],[1.263,3.888],[-1.263,3.888],[-3.307,2.403]] },
      { offsetX: 2.12, offsetZ: 0.862, halfX: 4.088, halfZ: 3.888, minY: -3.225, maxY: 5.256, polyXZ: [[-4.088,0.0],[-3.307,-2.403],[-1.263,-3.888],[1.263,-3.888],[3.307,-2.403],[4.088,0.0],[3.307,2.403],[1.263,3.888],[-1.263,3.888],[-3.307,2.403]] },
      { offsetX: 0.205, offsetZ: -3.07, halfX: 1.065, halfZ: 0.251, minY: -3.259, maxY: 5.262 },
      { offsetX: 1.707, offsetZ: 5.35, halfX: 1.47, halfZ: 1.144, minY: -3.213, maxY: 5.226, polyXZ: [[-1.47,-0.954],[1.47,-1.144],[1.14,0.435],[0.142,1.144],[-0.939,0.569]] },
      { offsetX: -4.744, offsetZ: -0.033, halfX: 1.222, halfZ: 1.416, minY: -3.213, maxY: 5.226, polyXZ: [[-1.222,-0.581],[-0.339,-1.413],[1.222,-1.416],[0.414,1.416],[-0.91,0.59]] },
      { offsetX: -1.59, offsetZ: -2.751, halfX: 1.705, halfZ: 1.312, minY: -3.213, maxY: 5.226, polyXZ: [[-1.705,-0.277],[-0.735,-1.312],[0.677,-1.185],[1.705,0.028],[-1.664,1.312]] },
      { offsetX: 2.539, offsetZ: -3.31, halfX: 1.847, halfZ: 1.259, minY: -3.213, maxY: 5.226, polyXZ: [[-1.847,0.339],[-0.944,-0.982],[0.513,-1.259],[1.669,-0.331],[1.847,1.259]] },
    ],
  },
  fire_shrine: {
    offsetX: 0.175, offsetZ: -0.032, halfX: 5.614, halfZ: 6.319, hx: 5.614, hz: 6.319, minY: -3.411, maxY: 6.795,
    parts: [
      { offsetX: 0.618, offsetZ: -1.627, halfX: 4.725, halfZ: 4.725, minY: -3.411, maxY: 3.24, polyXZ: [[-4.725,0.64],[-3.793,-2.888],[-0.64,-4.725],[2.888,-3.793],[4.725,-0.64],[3.793,2.888],[0.64,4.725],[-2.888,3.793]] },
      { offsetX: -0.671, offsetZ: 1.519, halfX: 4.768, halfZ: 4.768, minY: -3.411, maxY: 6.795, polyXZ: [[-4.768,0.0],[-3.371,-3.371],[-0.0,-4.768],[3.371,-3.371],[4.768,-0.0],[3.371,3.371],[0.0,4.768],[-3.371,3.371]] },
      { offsetX: 1.227, offsetZ: 0.38, halfX: 4.561, halfZ: 4.561, minY: -3.411, maxY: 2.984, polyXZ: [[-4.561,1.387],[-4.206,-2.245],[-1.387,-4.561],[2.245,-4.206],[4.561,-1.387],[4.206,2.245],[1.387,4.561],[-2.245,4.206]] },
    ],
  },
  strata_shrine: {
    offsetX: -0.077, offsetZ: 0.115, halfX: 5.469, halfZ: 5.469, hx: 5.469, hz: 5.469, minY: -3.235, maxY: 3.569,
    parts: [
      { offsetX: -0.077, offsetZ: 0.115, halfX: 5.469, halfZ: 5.469, minY: -3.235, maxY: 3.569, polyXZ: [[-5.469,0.0],[-3.867,-3.867],[-0.0,-5.469],[3.867,-3.867],[5.469,-0.0],[3.867,3.867],[0.0,5.469],[-3.867,3.867]] },
    ],
  },
  nexus: {
    offsetX: 0.027, offsetZ: 0.389, halfX: 5.29, halfZ: 5.972, hx: 5.29, hz: 5.972, minY: -2.398, maxY: 7.481,
    parts: [
      { offsetX: -0.21, offsetZ: 2.261, halfX: 1.967, halfZ: 1.967, minY: 4.112, maxY: 7.481, polyXZ: [[-1.967,-0.716],[-0.885,-1.898],[0.716,-1.967],[1.898,-0.885],[1.967,0.716],[0.885,1.898],[-0.716,1.967],[-1.898,0.885]] },
      { offsetX: 0.027, offsetZ: 1.071, halfX: 5.29, halfZ: 5.29, minY: -2.398, maxY: 4.157, polyXZ: [[-5.29,-1.966],[-2.35,-5.131],[1.966,-5.29],[5.131,-2.35],[5.29,1.966],[2.35,5.131],[-1.966,5.29],[-5.131,2.35]] },
      { offsetX: 0.563, offsetZ: -1.645, halfX: 3.938, halfZ: 3.938, minY: -2.398, maxY: 4.116, polyXZ: [[-3.938,-1.464],[-1.75,-3.82],[1.464,-3.938],[3.82,-1.75],[3.938,1.464],[1.75,3.82],[-1.464,3.938],[-3.82,1.75]] },
    ],
  },
  den: {
    offsetX: -0.098, offsetZ: 0.78, halfX: 7.789, halfZ: 7.553, hx: 7.789, hz: 7.553, minY: -4.065, maxY: 6.913,
    parts: [
      { offsetX: -4.187, offsetZ: -4.694, halfX: 1.713, halfZ: 1.528, minY: -4.065, maxY: 6.913, polyXZ: [[-1.713,0.265],[-0.817,-1.528],[1.713,-0.265],[0.817,1.528]] },
      { offsetX: 3.851, offsetZ: -4.817, halfX: 2.169, halfZ: 1.334, minY: -4.065, maxY: 6.784, polyXZ: [[-2.169,-0.641],[1.826,-1.334],[2.169,0.641],[-1.826,1.334]] },
      { offsetX: 0.146, offsetZ: 1.1, halfX: 7.233, halfZ: 7.233, minY: -4.065, maxY: 6.794, polyXZ: [[-7.233,0.008],[-5.121,-5.121],[0.001,-7.233],[5.122,-5.12],[7.233,0.001],[5.123,5.117],[0.001,7.233],[-5.12,5.122]] },
      { offsetX: 0.091, offsetZ: -5.896, halfX: 1.77, halfZ: 0.878, minY: -3.944, maxY: 6.755, polyXZ: [[-1.77,0.878],[-1.046,-0.803],[0.919,-0.878],[1.77,0.742]] },
      { offsetX: -5.95, offsetZ: -1.963, halfX: 1.937, halfZ: 3.064, minY: -3.753, maxY: 6.753, polyXZ: [[-1.937,0.957],[-0.225,-2.444],[1.937,-3.064],[-1.148,3.064]] },
      { offsetX: 5.744, offsetZ: -1.764, halfX: 1.947, halfZ: 3.918, minY: -4.045, maxY: 6.756, polyXZ: [[-1.947,-3.918],[0.267,-2.77],[1.947,1.579],[1.079,3.918]] },
    ],
  },
  spire: {
    offsetX: 0.361, offsetZ: -1.647, halfX: 2.769, halfZ: 4.176, hx: 2.769, hz: 4.176, minY: 0.0, maxY: 13.648,
    parts: [
      { offsetX: 0.472, offsetZ: -2.268, halfX: 2.658, halfZ: 3.555, minY: 0.897, maxY: 8.831, polyXZ: [[-2.658,2.928],[-2.512,1.227],[0.749,-3.555],[2.658,-2.928],[2.512,-1.227],[-0.749,3.555]] },
      { offsetX: 2.032, offsetZ: -4.419, halfX: 1.481, halfZ: 2.17, minY: 7.078, maxY: 13.648, polyXZ: [[-1.481,0.601],[-1.378,-2.17],[1.281,-2.1],[1.481,-0.601],[1.378,2.17],[-1.281,2.1]] },
      { offsetX: -0.821, offsetZ: 0.822, halfX: 1.587, halfZ: 1.708, minY: 0.0, maxY: 7.075 },
    ],
  },
  fire_spire: {
    offsetX: 0.361, offsetZ: -1.647, halfX: 2.769, halfZ: 4.176, hx: 2.769, hz: 4.176, minY: 0.0, maxY: 20.311,
    parts: [
      { offsetX: 0.472, offsetZ: -2.268, halfX: 2.658, halfZ: 3.555, minY: 0.897, maxY: 8.831, polyXZ: [[-2.658,2.928],[-2.512,1.227],[0.749,-3.555],[2.658,-2.928],[2.512,-1.227],[-0.749,3.555]] },
      { offsetX: 2.032, offsetZ: -4.419, halfX: 1.481, halfZ: 2.17, minY: 7.078, maxY: 13.648, polyXZ: [[-1.481,0.601],[-1.378,-2.17],[1.281,-2.1],[1.481,-0.601],[1.378,2.17],[-1.281,2.1]] },
      { offsetX: -0.821, offsetZ: 0.822, halfX: 1.587, halfZ: 1.708, minY: 0.0, maxY: 7.075 },
      { offsetX: 2.036, offsetZ: -4.919, halfX: 1.121, halfZ: 1.358, minY: 12.874, maxY: 20.311 },
    ],
  },
  strata_spire: {
    offsetX: 0.361, offsetZ: -1.647, halfX: 2.769, halfZ: 4.176, hx: 2.769, hz: 4.176, minY: 0.0, maxY: 13.648,
    parts: [
      { offsetX: 0.472, offsetZ: -2.268, halfX: 2.658, halfZ: 3.555, minY: 0.897, maxY: 8.831, polyXZ: [[-2.658,2.928],[-2.512,1.227],[0.749,-3.555],[2.658,-2.928],[2.512,-1.227],[-0.749,3.555]] },
      { offsetX: 2.032, offsetZ: -4.419, halfX: 1.481, halfZ: 2.17, minY: 7.078, maxY: 13.648, polyXZ: [[-1.481,0.601],[-1.378,-2.17],[1.281,-2.1],[1.481,-0.601],[1.378,2.17],[-1.281,2.1]] },
      { offsetX: -0.821, offsetZ: 0.822, halfX: 1.587, halfZ: 1.708, minY: 0.0, maxY: 7.075 },
    ],
  },
  entropy_spire: {
    offsetX: 0.361, offsetZ: -1.647, halfX: 2.769, halfZ: 4.176, hx: 2.769, hz: 4.176, minY: 0.0, maxY: 16.552,
    parts: [
      { offsetX: 0.472, offsetZ: -2.268, halfX: 2.658, halfZ: 3.555, minY: 0.897, maxY: 8.831, polyXZ: [[-2.658,2.928],[-2.512,1.227],[0.749,-3.555],[2.658,-2.928],[2.512,-1.227],[-0.749,3.555]] },
      { offsetX: 2.032, offsetZ: -4.419, halfX: 1.481, halfZ: 2.17, minY: 7.078, maxY: 13.648, polyXZ: [[-1.481,0.601],[-1.378,-2.17],[1.281,-2.1],[1.481,-0.601],[1.378,2.17],[-1.281,2.1]] },
      { offsetX: -0.821, offsetZ: 0.822, halfX: 1.587, halfZ: 1.708, minY: 0.0, maxY: 7.075 },
      { offsetX: 1.866, offsetZ: -4.975, halfX: 2.764, halfZ: 2.764, minY: 10.383, maxY: 16.552, polyXZ: [[-2.764,-0.0],[-2.393,-1.382],[-1.382,-2.393],[0.0,-2.764],[1.382,-2.393],[2.393,-1.382],[2.764,0.0],[2.393,1.382],[1.382,2.393],[0.0,2.764],[-1.382,2.393],[-2.393,1.382]] },
    ],
  },
  burrow: {
    offsetX: 0.339, offsetZ: -0.722, halfX: 5.533, halfZ: 6.193, hx: 5.533, hz: 6.193, minY: -3.018, maxY: 9.0,
    parts: [
      { offsetX: -0.378, offsetZ: -3.978, halfX: 2.547, halfZ: 2.937, minY: -3.018, maxY: 2.4, polyXZ: [[-2.547,0.683],[-2.524,-1.011],[-2.009,-2.499],[-0.645,-2.894],[0.944,-2.937],[1.914,-2.73],[2.547,-1.172],[2.524,0.522],[2.271,2.009],[0.884,2.894],[-0.705,2.937],[-2.07,2.128]] },
      { offsetX: 3.729, offsetZ: -1.426, halfX: 2.142, halfZ: 2.142, minY: -3.008, maxY: 9.0, polyXZ: [[-2.142,-0.453],[-1.195,-1.835],[0.453,-2.142],[1.835,-1.195],[2.142,0.453],[1.195,1.835],[-0.453,2.142],[-1.835,1.195]] },
      { offsetX: -0.268, offsetZ: 0.544, halfX: 4.926, halfZ: 4.926, minY: -2.983, maxY: 4.737, polyXZ: [[-4.926,-0.0],[-4.266,-2.463],[-2.463,-4.266],[-0.0,-4.926],[2.463,-4.266],[4.266,-2.463],[4.926,0.0],[4.266,2.463],[2.463,4.266],[-0.0,4.926],[-2.463,4.266],[-4.266,2.463]] },
    ],
  },
};

export const MINE_OBB_SPECS = {
  goldMine: {
    offsetX: -0.156, offsetZ: -0.017, halfX: 3.671, halfZ: 3.113, minY: -0.208, maxY: 2.49,
    parts: [
      { offsetX: 0.703, offsetZ: -0.555, halfX: 2.812, halfZ: 2.575, minY: -0.208, maxY: 2.49, polyXZ: [[-2.812,-0.668],[-1.154,-2.575],[2.47,-1.506],[2.812,0.493],[0.908,2.575],[-1.497,2.049]] },
      { offsetX: -1.068, offsetZ: 1.337, halfX: 1.533, halfZ: 1.395, minY: -0.208, maxY: 2.49, polyXZ: [[-1.533,-0.136],[-0.648,-1.395],[0.884,-1.259],[1.533,0.136],[0.648,1.395],[-0.884,1.259]] },
      { offsetX: -1.745, offsetZ: -0.432, halfX: 2.082, halfZ: 1.903, minY: -0.208, maxY: 2.49, polyXZ: [[-2.082,0.107],[-2.019,-0.857],[-0.469,-1.903],[1.066,-1.804],[2.082,-0.648],[1.982,0.888],[0.826,1.903],[-0.709,1.804]] },
      { offsetX: -1.157, offsetZ: 2.323, halfX: 0.793, halfZ: 0.773, minY: -0.208, maxY: 0.825, polyXZ: [[-0.793,0.272],[-0.739,-0.363],[-0.252,-0.773],[0.383,-0.719],[0.793,-0.232],[0.739,0.402],[0.142,0.773],[-0.493,0.719]] },
    ],
  },
  redstoneMine: {
    offsetX: -0.156, offsetZ: -0.017, halfX: 3.671, halfZ: 3.113, minY: -0.208, maxY: 2.49,
    parts: [
      { offsetX: 0.703, offsetZ: -0.555, halfX: 2.812, halfZ: 2.575, minY: -0.208, maxY: 2.49, polyXZ: [[-2.812,-0.668],[-1.154,-2.575],[2.47,-1.506],[2.812,0.493],[0.908,2.575],[-1.497,2.049]] },
      { offsetX: -1.068, offsetZ: 1.337, halfX: 1.533, halfZ: 1.395, minY: -0.208, maxY: 2.49, polyXZ: [[-1.533,-0.136],[-0.648,-1.395],[0.884,-1.259],[1.533,0.136],[0.648,1.395],[-0.884,1.259]] },
      { offsetX: -1.745, offsetZ: -0.432, halfX: 2.082, halfZ: 1.903, minY: -0.208, maxY: 2.49, polyXZ: [[-2.082,0.107],[-2.019,-0.857],[-0.469,-1.903],[1.066,-1.804],[2.082,-0.648],[1.982,0.888],[0.826,1.903],[-0.709,1.804]] },
      { offsetX: -1.157, offsetZ: 2.323, halfX: 0.793, halfZ: 0.773, minY: -0.208, maxY: 0.825, polyXZ: [[-0.793,0.272],[-0.739,-0.363],[-0.252,-0.773],[0.383,-0.719],[0.793,-0.232],[0.739,0.402],[0.142,0.773],[-0.493,0.719]] },
    ],
  },
  redstoneMineSmall: {
    offsetX: 0.173, offsetZ: -0.271, halfX: 1.38, halfZ: 1.333, minY: -0.125, maxY: 1.851,
    parts: [
      { offsetX: 0.173, offsetZ: -0.271, halfX: 1.38, halfZ: 1.333, minY: -0.125, maxY: 0.971, polyXZ: [[-1.38,-0.105],[-0.712,-1.017],[0.373,-1.333],[1.24,-0.868],[1.38,0.105],[0.712,1.017],[-0.373,1.333],[-1.24,0.868]] },
      { offsetX: -0.036, offsetZ: -0.092, halfX: 0.967, halfZ: 0.538, minY: 0.797, maxY: 1.851, polyXZ: [[-0.967,-0.538],[0.967,-0.398],[0.041,0.538]] },
    ],
  },
};

export const PROP_OBB_SPECS = {
  pinetree: { solid: true, blocksPlacement: true, offsetX: 0.233, offsetZ: 0.003, halfX: 0.917, halfZ: 0.906, minY: -0.328, maxY: 35.072 },
  oak_tree: { solid: true, blocksPlacement: true, offsetX: 0.276, offsetZ: -0.086, halfX: 0.539, halfZ: 0.578, minY: -0.0, maxY: 4.353 },
  redwood_tree: {
    solid: true, blocksPlacement: true, offsetX: -0.827, offsetZ: 0.228, halfX: 3.077, halfZ: 2.442, minY: -0.72, maxY: 22.588,
    parts: [
      { offsetX: 0.16, offsetZ: 0.34, halfX: 1.153, halfZ: 1.042, minY: 0.117, maxY: 22.588 },
      { offsetX: 0.237, offsetZ: 1.885, halfX: 0.976, halfZ: 0.784, minY: -0.106, maxY: 2.2, polyXZ: [[-0.976,-0.515],[-0.745,-0.784],[0.976,-0.558],[0.351,0.784],[-0.902,0.665]] },
      { offsetX: 1.557, offsetZ: 0.726, halfX: 0.693, halfZ: 0.914, minY: -0.158, maxY: 2.223, polyXZ: [[-0.693,0.914],[-0.283,-0.914],[0.693,-0.24],[0.693,-0.047],[0.517,0.753]] },
      { offsetX: 1.216, offsetZ: -0.818, halfX: 1.006, halfZ: 1.078, minY: -0.158, maxY: 2.262, polyXZ: [[-1.006,-0.473],[0.144,-1.078],[1.006,-0.168],[0.033,1.078]] },
      { offsetX: -0.329, offsetZ: -1.478, halfX: 1.245, halfZ: 0.736, minY: -0.158, maxY: 2.83, polyXZ: [[-1.245,-0.197],[-0.268,-0.736],[1.245,0.736]] },
      { offsetX: -2.127, offsetZ: 0.555, halfX: 1.778, halfZ: 1.303, minY: -0.72, maxY: 2.0, polyXZ: [[-1.778,0.326],[1.203,-1.303],[1.724,0.733],[1.778,1.078],[-1.437,1.303]] },
    ],
  },
  birch_tree: { solid: true, blocksPlacement: true, offsetX: -0.168, offsetZ: -0.133, halfX: 0.375, halfZ: 0.326, minY: -0.226, maxY: 13.753 },
  hawaiintree: { solid: true, blocksPlacement: true, offsetX: 0.234, offsetZ: 0.212, halfX: 1.531, halfZ: 1.531, minY: -0.0, maxY: 6.209, polyXZ: [[-1.531,0.0],[-1.082,-1.082],[-0.0,-1.531],[1.082,-1.082],[1.531,0.0],[1.082,1.082],[-0.0,1.531],[-1.082,1.082]] },
  tallforesttree: { solid: true, blocksPlacement: true, offsetX: 0.292, offsetZ: -0.035, halfX: 0.278, halfZ: 0.284, minY: -0.843, maxY: 6.837, polyXZ: [[-0.278,-0.284],[0.186,-0.284],[0.278,0.284],[-0.186,0.284]] },
  mosstree: {
    solid: true, blocksPlacement: true, offsetX: 0.036, offsetZ: 0.284, halfX: 1.61, halfZ: 1.394, minY: -0.0, maxY: 4.294,
    parts: [
      { offsetX: 0.036, offsetZ: 0.284, halfX: 1.61, halfZ: 1.394, minY: -0.0, maxY: 2.108, polyXZ: [[-1.61,0.0],[-0.805,-1.394],[0.805,-1.394],[1.61,-0.0],[0.805,1.394],[-0.805,1.394]] },
      { offsetX: 0.036, offsetZ: -0.205, halfX: 1.134, halfZ: 0.489, minY: 2.042, maxY: 4.294, polyXZ: [[-1.134,0.489],[-0.567,-0.489],[0.567,-0.489],[1.134,0.489]] },
    ],
  },
  mosstree_dead: {
    solid: true, blocksPlacement: true, offsetX: 0.037, offsetZ: -1.094, halfX: 0.836, halfZ: 6.923, minY: -0.688, maxY: 2.288,
    parts: [
      { offsetX: -0.174, offsetZ: -5.614, halfX: 0.624, halfZ: 2.403, minY: -0.588, maxY: 2.288, polyXZ: [[-0.624,-2.339],[0.341,-2.403],[0.381,-2.059],[0.624,2.339],[-0.341,2.403]] },
      { offsetX: 0.12, offsetZ: -1.376, halfX: 0.719, halfZ: 2.515, minY: 0.796, maxY: 2.26, polyXZ: [[-0.719,-2.423],[0.244,-2.515],[0.719,2.423],[-0.244,2.515],[-0.255,2.406]] },
      { offsetX: 0.149, offsetZ: 3.343, halfX: 0.724, halfZ: 2.486, minY: -0.688, maxY: 1.596, polyXZ: [[-0.724,2.153],[-0.242,-2.486],[0.721,-2.396],[0.724,-2.153],[0.242,2.486],[-0.721,2.396]] },
    ],
  },
  full_tree: {
    solid: true, blocksPlacement: true, offsetX: -0.861, offsetZ: -0.693, halfX: 4.779, halfZ: 4.199, minY: -2.564, maxY: 7.192,
    parts: [
      { offsetX: 1.54, offsetZ: 1.287, halfX: 2.378, halfZ: 2.219, minY: -2.564, maxY: 1.115, polyXZ: [[-2.378,-0.34],[-0.942,-2.219],[2.378,1.345],[1.71,2.219]] },
      { offsetX: -0.08, offsetZ: -2.161, halfX: 1.388, halfZ: 2.73, minY: -2.51, maxY: 0.566, polyXZ: [[-1.388,2.73],[-0.739,-2.666],[0.182,-2.73],[1.388,2.536]] },
      { offsetX: -2.878, offsetZ: 1.186, halfX: 2.762, halfZ: 1.799, minY: -2.284, maxY: 0.133, polyXZ: [[-2.762,0.747],[1.438,-1.799],[2.762,0.794],[-2.322,1.799]] },
      { offsetX: -0.155, offsetZ: 0.46, halfX: 1.967, halfZ: 1.818, minY: -2.16, maxY: 7.192, polyXZ: [[-1.967,-0.228],[-0.787,-1.818],[1.181,-1.59],[1.967,0.228],[0.787,1.818],[-1.181,1.59]] },
    ],
  },
  mossrock: { solid: true, blocksPlacement: true, offsetX: 0.069, offsetZ: 0.127, halfX: 1.53, halfZ: 1.005, minY: -0.39, maxY: 2.427, polyXZ: [[-1.53,0.34],[-1.53,-0.255],[-1.164,-0.692],[-0.423,-1.005],[0.445,-1.005],[1.107,-0.708],[1.53,-0.255],[1.53,0.34],[0.946,0.821],[0.0,1.005],[-0.946,0.821]] },
  mossrock_dark: {
    solid: true, blocksPlacement: true, offsetX: 0.039, offsetZ: -0.147, halfX: 0.868, halfZ: 0.788, minY: -0.338, maxY: 1.785,
    parts: [
      { offsetX: 0.115, offsetZ: -0.29, halfX: 0.761, halfZ: 0.646, minY: -0.278, maxY: 1.785, polyXZ: [[-0.761,-0.176],[-0.579,-0.442],[-0.21,-0.643],[0.221,-0.646],[0.551,-0.449],[0.761,-0.176],[0.761,0.212],[0.47,0.526],[-0.0,0.646],[-0.47,0.526],[-0.761,0.212]] },
      { offsetX: -0.038, offsetZ: -0.064, halfX: 0.687, halfZ: 0.652, minY: -0.284, maxY: 1.206, polyXZ: [[-0.687,-0.238],[-0.343,-0.652],[0.687,-0.058],[0.343,0.356],[-0.208,0.652],[-0.635,0.406]] },
      { offsetX: -0.287, offsetZ: -0.096, halfX: 0.542, halfZ: 0.605, minY: -0.338, maxY: 1.215, polyXZ: [[-0.542,0.14],[-0.418,-0.19],[-0.074,-0.604],[0.542,-0.605],[0.242,0.191],[-0.102,0.605]] },
      { offsetX: 0.215, offsetZ: -0.03, halfX: 0.692, halfZ: 0.671, minY: -0.262, maxY: 1.196, polyXZ: [[-0.692,0.014],[0.533,-0.671],[0.692,-0.292],[0.609,0.387],[0.101,0.671],[-0.533,0.393]] },
    ],
  },
  ruins_tower: {
    solid: true, blocksPlacement: true, offsetX: -0.159, offsetZ: 0.483, halfX: 6.928, halfZ: 7.281, minY: -7.362, maxY: 20.662,
    parts: [
      { offsetX: -0.723, offsetZ: 4.821, halfX: 3.267, halfZ: 2.943, minY: -0.893, maxY: 1.855, polyXZ: [[-3.267,0.337],[-1.167,-2.943],[3.211,-0.395],[3.267,-0.337],[1.167,2.943],[-3.211,0.395]] },
      { offsetX: 0.311, offsetZ: 0.158, halfX: 3.484, halfZ: 3.538, minY: -3.087, maxY: 20.662, polyXZ: [[-3.484,-1.229],[-1.904,-3.111],[0.515,-3.538],[2.644,-2.309],[3.484,-0.0],[2.644,2.309],[0.515,3.538],[-1.904,3.111],[-3.484,1.229]] },
      { offsetX: -2.488, offsetZ: 3.92, halfX: 1.645, halfZ: 0.637, minY: 1.371, maxY: 3.388 },
      { offsetX: -4.333, offsetZ: 3.882, halfX: 2.754, halfZ: 2.814, minY: -7.362, maxY: 3.03, polyXZ: [[-2.754,-1.887],[-1.982,-2.814],[2.754,1.887],[1.982,2.814]] },
      { offsetX: -5.425, offsetZ: -1.52, halfX: 1.408, halfZ: 3.076, minY: -7.362, maxY: 6.431, polyXZ: [[-1.408,2.756],[0.446,-3.076],[1.408,-2.756],[-0.446,3.076]] },
      { offsetX: -2.929, offsetZ: -4.865, halfX: 2.354, halfZ: 1.933, minY: -7.362, maxY: 8.966, polyXZ: [[-2.354,0.294],[0.938,-1.933],[2.354,-0.683],[-1.533,1.933]] },
      { offsetX: 0.416, offsetZ: -5.928, halfX: 2.592, halfZ: 0.842, minY: -7.362, maxY: 6.265, polyXZ: [[-2.592,0.249],[-2.371,-0.842],[2.592,-0.249],[2.371,0.842]] },
      { offsetX: 4.187, offsetZ: -3.745, halfX: 2.238, halfZ: 2.428, minY: -7.362, maxY: 9.094, polyXZ: [[-2.238,-1.668],[-1.003,-2.428],[2.238,1.408],[1.473,2.428]] },
      { offsetX: 5.883, offsetZ: -0.066, halfX: 0.886, halfZ: 2.572, minY: -7.362, maxY: 6.592, polyXZ: [[-0.886,-2.572],[0.591,-2.533],[0.886,2.572],[-0.61,2.363]] },
      { offsetX: 4.213, offsetZ: 4.082, halfX: 2.27, halfZ: 2.237, minY: -7.362, maxY: 5.723, polyXZ: [[-2.27,1.41],[1.505,-2.237],[2.27,-1.41],[-1.505,2.237]] },
    ],
  },
  ruins_bunker: {
    solid: true, blocksPlacement: true, offsetX: 2.255, offsetZ: -0.11, halfX: 5.501, halfZ: 3.816, minY: -0.339, maxY: 5.548,
    parts: [
      { offsetX: 1.307, offsetZ: 3.177, halfX: 0.912, halfZ: 0.529, minY: -0.08, maxY: 5.548, polyXZ: [[-0.912,-0.203],[0.77,-0.529],[0.912,0.203],[-0.77,0.529]] },
      { offsetX: -0.137, offsetZ: 3.082, halfX: 0.979, halfZ: 0.603, minY: -0.08, maxY: 5.548, polyXZ: [[-0.979,0.115],[-0.779,-0.603],[0.979,-0.115],[0.779,0.603]] },
      { offsetX: -1.358, offsetZ: 2.481, halfX: 0.854, halfZ: 0.811, minY: -0.08, maxY: 5.548, polyXZ: [[-0.854,-0.248],[-0.365,-0.811],[0.854,0.248],[0.365,0.811]] },
      { offsetX: -1.113, offsetZ: -3.001, halfX: 0.844, halfZ: 0.774, minY: -0.08, maxY: 4.986, polyXZ: [[-0.844,0.187],[0.385,-0.774],[0.844,-0.187],[-0.385,0.774]] },
      { offsetX: 0.356, offsetZ: -3.449, halfX: 0.916, halfZ: 0.477, minY: -0.08, maxY: 5.098, polyXZ: [[-0.916,-0.263],[0.825,-0.477],[0.916,0.263],[-0.825,0.477]] },
      { offsetX: -2.267, offsetZ: -1.813, halfX: 0.819, halfZ: 0.947, minY: -0.08, maxY: 0.974, polyXZ: [[-0.819,0.519],[0.208,-0.947],[0.819,-0.519],[-0.208,0.947]] },
      { offsetX: -2.721, offsetZ: -0.381, halfX: 0.432, halfZ: 0.889, minY: -0.08, maxY: 0.976, polyXZ: [[-0.432,0.837],[-0.312,-0.889],[0.432,-0.837],[0.312,0.889]] },
      { offsetX: -2.502, offsetZ: 1.113, halfX: 0.744, halfZ: 1.015, minY: -0.08, maxY: 0.953, polyXZ: [[-0.744,-0.694],[-0.071,-1.015],[0.744,0.694],[0.071,1.015]] },
      { offsetX: 7.605, offsetZ: -0.329, halfX: 0.15, halfZ: 0.179, minY: -0.339, maxY: 3.699 },
    ],
  },
  ruins_building: {
    solid: true, blocksPlacement: true, offsetX: 3.559, offsetZ: -2.13, halfX: 8.52, halfZ: 6.284, minY: -0.875, maxY: 3.659,
    parts: [
      { offsetX: 11.913, offsetZ: -1.007, halfX: 0.166, halfZ: 4.018, minY: -0.875, maxY: 3.659 },
      { offsetX: 2.218, offsetZ: 3.829, halfX: 2.587, halfZ: 0.3, minY: -0.023, maxY: 3.504 },
      { offsetX: -3.926, offsetZ: 3.905, halfX: 1.035, halfZ: 0.249, minY: -0.023, maxY: 3.504 },
      { offsetX: -4.653, offsetZ: -2.267, halfX: 0.249, halfZ: 6.148, minY: -0.023, maxY: 3.504 },
      { offsetX: 3.976, offsetZ: -3.631, halfX: 0.739, halfZ: 0.654, minY: -0.023, maxY: 3.594 },
    ],
  },
  ruins_village: {
    solid: true, blocksPlacement: true, offsetX: 1.064, offsetZ: 2.59, halfX: 11.015, halfZ: 11.177, minY: -1.58, maxY: 6.547,
    parts: [
      { offsetX: 11.913, offsetZ: -1.007, halfX: 0.166, halfZ: 4.018, minY: -0.875, maxY: 3.659 },
      { offsetX: -3.925, offsetZ: 3.904, halfX: 1.064, halfZ: 0.442, minY: -0.078, maxY: 3.454, polyXZ: [[-1.064,0.047],[-0.968,-0.442],[1.064,-0.047],[0.968,0.442]] },
      { offsetX: 5.386, offsetZ: 2.309, halfX: 0.739, halfZ: 0.654, minY: -0.023, maxY: 2.907 },
      { offsetX: 5.386, offsetZ: -4.025, halfX: 0.739, halfZ: 0.654, minY: -0.023, maxY: 2.907 },
      { offsetX: -2.178, offsetZ: -2.289, halfX: 2.188, halfZ: 6.297, minY: -0.066, maxY: 3.196, polyXZ: [[-2.188,6.155],[1.738,-6.297],[2.188,-6.155],[-1.738,6.297]] },
      { offsetX: 3.992, offsetZ: -0.76, halfX: 0.688, halfZ: 1.306, minY: -1.58, maxY: 3.279, polyXZ: [[-0.688,1.254],[0.248,-1.306],[0.688,-1.254],[-0.248,1.306]] },
      { offsetX: -9.211, offsetZ: 2.606, halfX: 0.739, halfZ: 1.787, minY: -0.432, maxY: 2.942 },
      { offsetX: -9.211, offsetZ: 4.839, halfX: 0.739, halfZ: 1.911, minY: -0.918, maxY: 1.226, polyXZ: [[-0.739,-1.595],[-0.739,-1.911],[0.739,-1.911],[0.739,-1.595],[-0.739,1.911]] },
      { offsetX: 0.19, offsetZ: 3.752, halfX: 0.997, halfZ: 0.927, minY: -0.695, maxY: 4.699, polyXZ: [[-0.997,0.316],[0.718,-0.927],[0.997,-0.316],[-0.718,0.927]] },
      { offsetX: 1.325, offsetZ: 2.695, halfX: 1.462, halfZ: 0.921, minY: -1.06, maxY: 1.81, polyXZ: [[-1.462,0.212],[0.113,-0.482],[1.154,-0.921],[1.462,-0.212],[-0.113,0.482],[-1.154,0.921]] },
      { offsetX: -0.797, offsetZ: 7.907, halfX: 1.13, halfZ: 0.584, minY: -0.111, maxY: 2.336, polyXZ: [[-1.13,-0.154],[0.98,-0.584],[1.13,0.154],[-0.98,0.584]] },
      { offsetX: -4.401, offsetZ: 11.108, halfX: 0.845, halfZ: 1.126, minY: -0.147, maxY: 2.305, polyXZ: [[-0.845,-0.766],[-0.183,-1.126],[0.845,0.766],[0.183,1.126]] },
      { offsetX: -1.756, offsetZ: 10.911, halfX: 2.046, halfZ: 2.856, minY: -0.911, maxY: 2.078, polyXZ: [[-2.046,2.522],[-1.136,-2.856],[1.809,-2.621],[2.046,-2.522],[1.136,2.856],[-1.809,2.621]] },
      { offsetX: -7.291, offsetZ: 10.416, halfX: 0.571, halfZ: 0.515, minY: -0.08, maxY: 5.548, polyXZ: [[-0.571,-0.049],[-0.251,-0.515],[0.571,0.049],[0.251,0.515]] },
      { offsetX: -7.861, offsetZ: 9.777, halfX: 0.466, halfZ: 0.571, minY: -0.143, maxY: 6.314, polyXZ: [[-0.466,-0.332],[0.045,-0.571],[0.466,0.332],[-0.045,0.571]] },
      { offsetX: -8.045, offsetZ: 8.892, halfX: 0.308, halfZ: 0.512, minY: -0.077, maxY: 6.547, polyXZ: [[-0.308,0.483],[-0.256,-0.512],[0.308,-0.483],[0.256,0.512]] },
      { offsetX: -7.834, offsetZ: 7.954, halfX: 0.481, halfZ: 0.572, minY: -0.077, maxY: 4.825, polyXZ: [[-0.481,0.311],[-0.02,-0.572],[0.481,-0.311],[0.02,0.572]] },
      { offsetX: -6.44, offsetZ: 10.79, halfX: 0.531, halfZ: 0.345, minY: -0.08, maxY: 4.873, polyXZ: [[-0.531,0.215],[-0.457,-0.345],[0.531,-0.215],[0.457,0.345]] },
      { offsetX: -2.261, offsetZ: -6.991, halfX: 1.947, halfZ: 1.476, minY: -0.717, maxY: 3.014, polyXZ: [[-1.947,-0.844],[-1.803,-1.324],[-1.089,-1.476],[1.947,1.476]] },
      { offsetX: -4.508, offsetZ: -7.8, halfX: 0.396, halfZ: 0.445, minY: -0.141, maxY: 4.457, polyXZ: [[-0.396,0.044],[0.36,-0.445],[0.396,-0.044],[-0.36,0.445]] },
      { offsetX: -5.198, offsetZ: -7.241, halfX: 0.435, halfZ: 0.494, minY: 0.19, maxY: 4.381, polyXZ: [[-0.435,0.27],[0.202,-0.494],[0.435,-0.27],[-0.202,0.494]] },
      { offsetX: -5.58, offsetZ: -6.482, halfX: 0.362, halfZ: 0.443, minY: -0.072, maxY: 3.921, polyXZ: [[-0.362,0.443],[-0.022,-0.416],[0.362,-0.443],[0.022,0.416]] },
      { offsetX: -5.774, offsetZ: -5.703, halfX: 0.217, halfZ: 0.494, minY: -0.616, maxY: 3.142, polyXZ: [[-0.217,-0.249],[0.213,-0.494],[0.217,0.249],[-0.213,0.494]] },
    ],
  },
  ruins_wall: { solid: true, blocksPlacement: true, offsetX: 2.415, offsetZ: 0.824, halfX: 13.934, halfZ: 0.888, minY: -0.0, maxY: 14.152 },
  fence: {
    solid: true, blocksPlacement: true, offsetX: 0.131, offsetZ: 0.647, halfX: 4.189, halfZ: 2.52, minY: -1.721, maxY: 3.065,
    parts: [
      { offsetX: -3.907, offsetZ: 1.629, halfX: 0.15, halfZ: 0.15, minY: -1.507, maxY: 3.065 },
      { offsetX: -1.17, offsetZ: 1.79, halfX: 0.174, halfZ: 0.18, minY: -1.507, maxY: 1.764, polyXZ: [[-0.174,0.074],[-0.058,-0.18],[0.174,-0.074],[0.058,0.18]] },
      { offsetX: 1.403, offsetZ: 2.941, halfX: 0.174, halfZ: 0.18, minY: -1.507, maxY: 1.764, polyXZ: [[-0.174,0.074],[-0.058,-0.18],[0.174,-0.074],[0.058,0.18]] },
      { offsetX: 4.17, offsetZ: 2.888, halfX: 0.15, halfZ: 0.15, minY: -1.507, maxY: 3.065 },
      { offsetX: 0.101, offsetZ: 2.383, halfX: 1.238, halfZ: 0.606, minY: -0.462, maxY: 1.622, polyXZ: [[-1.238,-0.487],[-1.184,-0.606],[1.238,0.487],[1.184,0.606]] },
      { offsetX: 2.795, offsetZ: 2.909, halfX: 1.33, halfZ: 0.15, minY: -0.338, maxY: 1.252, polyXZ: [[-1.33,-0.028],[1.327,-0.102],[1.33,0.028],[-1.327,0.102]] },
      { offsetX: -3.66, offsetZ: 1.238, halfX: 0.358, halfZ: 0.494, minY: -1.577, maxY: 1.028, polyXZ: [[-0.358,0.427],[-0.232,0.211],[0.247,-0.494],[0.358,-0.427],[0.232,-0.211],[-0.247,0.494]] },
      { offsetX: -0.926, offsetZ: 1.398, halfX: 0.358, halfZ: 0.494, minY: -1.577, maxY: 1.028, polyXZ: [[-0.358,0.427],[-0.232,0.211],[0.247,-0.494],[0.358,-0.427],[0.232,-0.211],[-0.247,0.494]] },
      { offsetX: 1.539, offsetZ: 2.449, halfX: 0.22, halfZ: 0.544, minY: -1.577, maxY: 1.028, polyXZ: [[-0.22,0.512],[-0.161,0.269],[0.093,-0.544],[0.22,-0.512],[0.161,-0.269],[-0.093,0.544]] },
      { offsetX: 3.998, offsetZ: 2.437, halfX: 0.281, halfZ: 0.585, minY: -1.56, maxY: 1.021, polyXZ: [[-0.281,-0.527],[-0.165,-0.585],[-0.052,-0.365],[0.281,0.527],[0.165,0.585],[0.052,0.365]] },
      { offsetX: 0.165, offsetZ: 0.269, halfX: 1.356, halfZ: 2.143, minY: -1.721, maxY: 1.813, polyXZ: [[-1.356,1.677],[0.246,-2.143],[1.356,-1.677],[-0.246,2.143]] },
      { offsetX: -2.523, offsetZ: 1.721, halfX: 1.33, halfZ: 0.15, minY: -0.576, maxY: 0.566, polyXZ: [[-1.33,-0.012],[-1.322,-0.142],[1.33,0.012],[1.322,0.142]] },
      { offsetX: -2.562, offsetZ: 1.725, halfX: 1.33, halfZ: 0.15, minY: 1.086, maxY: 1.428, polyXZ: [[-1.33,0.007],[-1.324,-0.123],[1.33,-0.007],[1.324,0.123]] },
      { offsetX: 3.495, offsetZ: 2.974, halfX: 0.15, halfZ: 0.15, minY: -0.342, maxY: 3.065 },
      { offsetX: 2.93, offsetZ: 2.98, halfX: 0.15, halfZ: 0.15, minY: -0.342, maxY: 3.065 },
      { offsetX: 2.319, offsetZ: 2.998, halfX: 0.15, halfZ: 0.15, minY: -0.342, maxY: 3.065 },
      { offsetX: 1.645, offsetZ: 3.017, halfX: 0.15, halfZ: 0.15, minY: -0.342, maxY: 3.065 },
      { offsetX: 1.208, offsetZ: 2.966, halfX: 0.15, halfZ: 0.15, minY: -0.342, maxY: 3.065 },
      { offsetX: 0.774, offsetZ: 2.74, halfX: 0.15, halfZ: 0.15, minY: -0.342, maxY: 3.065 },
      { offsetX: 0.394, offsetZ: 2.602, halfX: 0.15, halfZ: 0.15, minY: -0.342, maxY: 3.065 },
      { offsetX: 0.107, offsetZ: 2.471, halfX: 0.15, halfZ: 0.15, minY: -0.342, maxY: 3.065 },
      { offsetX: -1.358, offsetZ: 1.863, halfX: 0.15, halfZ: 0.15, minY: -0.342, maxY: 3.065 },
      { offsetX: -1.679, offsetZ: 1.853, halfX: 0.15, halfZ: 0.15, minY: -0.342, maxY: 3.065 },
      { offsetX: -2.139, offsetZ: 1.824, halfX: 0.15, halfZ: 0.15, minY: -0.342, maxY: 3.065 },
      { offsetX: -2.57, offsetZ: 1.794, halfX: 0.15, halfZ: 0.15, minY: -0.342, maxY: 3.065 },
      { offsetX: -2.991, offsetZ: 1.779, halfX: 0.15, halfZ: 0.15, minY: -0.342, maxY: 3.065 },
      { offsetX: -3.416, offsetZ: 1.758, halfX: 0.15, halfZ: 0.15, minY: -0.342, maxY: 3.065 },
    ],
  },
  hut1: {
    solid: true, blocksPlacement: true, offsetX: -0.315, offsetZ: 0.136, halfX: 2.465, halfZ: 2.172, minY: -0.105, maxY: 4.537,
    parts: [
      { offsetX: 0.134, offsetZ: -0.159, halfX: 2.016, halfZ: 1.877, minY: -0.105, maxY: 4.537 },
      { offsetX: -1.031, offsetZ: 1.753, halfX: 0.274, halfZ: 0.555, minY: -0.071, maxY: 1.335 },
      { offsetX: 1.093, offsetZ: 1.753, halfX: 0.274, halfZ: 0.555, minY: -0.071, maxY: 1.335 },
      { offsetX: -2.253, offsetZ: 0.634, halfX: 0.527, halfZ: 0.293, minY: -0.036, maxY: 1.177 },
      { offsetX: -2.253, offsetZ: -1.133, halfX: 0.527, halfZ: 0.293, minY: -0.036, maxY: 1.177 },
    ],
  },
  hut2: {
    solid: true, blocksPlacement: true, offsetX: -0.243, offsetZ: 0.845, halfX: 2.19, halfZ: 2.332, minY: -0.01, maxY: 3.608,
    parts: [
      { offsetX: -0.062, offsetZ: 0.336, halfX: 2.009, halfZ: 1.823, minY: 0.007, maxY: 3.608 },
      { offsetX: -2.284, offsetZ: 3.027, halfX: 0.15, halfZ: 0.15, minY: -0.01, maxY: 2.894 },
      { offsetX: -2.284, offsetZ: 2.363, halfX: 0.15, halfZ: 0.15, minY: -0.01, maxY: 2.894 },
    ],
  },
  hut3: {
    solid: true, blocksPlacement: true, offsetX: 0.311, offsetZ: 0.362, halfX: 3.253, halfZ: 2.632, minY: -0.502, maxY: 4.906,
    parts: [
      { offsetX: 0.297, offsetZ: -0.208, halfX: 2.886, halfZ: 2.062, minY: -0.0, maxY: 4.906 },
      { offsetX: 1.326, offsetZ: 2.626, halfX: 0.181, halfZ: 0.368, minY: -0.502, maxY: 3.407, polyXZ: [[-0.181,0.368],[-0.179,-0.307],[0.181,-0.368],[0.179,0.307]] },
      { offsetX: -1.695, offsetZ: 2.533, halfX: 0.884, halfZ: 0.41, minY: -0.24, maxY: 1.665, polyXZ: [[-0.884,-0.27],[0.412,-0.386],[0.836,-0.41],[0.884,0.27],[-0.412,0.386],[-0.836,0.41]] },
      { offsetX: 0.311, offsetZ: -0.168, halfX: 3.253, halfZ: 2.099, minY: -0.0, maxY: 2.059 },
    ],
  },
  stairs: { solid: false, walkable: true, blocksPlacement: true, offsetX: -1.561, offsetZ: -0.331, halfX: 10.598, halfZ: 3.773, minY: -5.272, maxY: 7.462 },
  rope_bridge02: { solid: false, walkable: true, blocksPlacement: true, offsetX: -0.064, offsetZ: 0.189, halfX: 1.525, halfZ: 14.262, minY: -0.968, maxY: 2.613 },
  stone_bridge: { solid: false, walkable: true, blocksPlacement: true, offsetX: -0.286, offsetZ: -0.111, halfX: 3.364, halfZ: 10.835, minY: -0.0, maxY: 4.656 },
  moss_bridge: { solid: false, walkable: true, blocksPlacement: true, offsetX: -0.014, offsetZ: 0.898, halfX: 1.096, halfZ: 9.264, minY: -0.218, maxY: 3.188 },
  mossrock_flat: { solid: false, walkable: true, blocksPlacement: true, offsetX: 0.382, offsetZ: 0.103, halfX: 10.046, halfZ: 7.088, minY: -2.09, maxY: 4.107, polyXZ: [[-10.046,1.532],[-10.046,-1.532],[-7.866,-4.372],[-6.209,-5.552],[-0.0,-7.088],[2.697,-6.485],[6.209,-5.552],[10.046,-1.532],[10.046,1.532],[6.209,5.552],[0.0,7.088],[-6.209,5.552]] },
  ruins_ramp: { solid: false, walkable: true, blocksPlacement: true, offsetX: -0.05, offsetZ: 10.341, halfX: 1.59, halfZ: 0.15, minY: -0.623, maxY: 13.644 },
  bush: { solid: false, walkable: false, blocksPlacement: false, halfX: 1.2, halfZ: 1.2, minY: 0.0, maxY: 1.4 },
  stone_wall: { solid: true, walkable: false, blocksPlacement: true, halfX: 5.2, halfZ: 0.95, minY: -0.5, maxY: 3.4 },
  spawnflag: { solid: false, walkable: false, blocksPlacement: false, halfX: 0.4, halfZ: 0.4, minY: 0.0, maxY: 3.5 },
  hutfence: { solid: true, walkable: false, blocksPlacement: true, offsetX: 0.026, offsetZ: -0.002, halfX: 1.67, halfZ: 0.15, minY: -0.02, maxY: 1.683 },
  fence_segment: { solid: true, walkable: false, blocksPlacement: true, offsetX: 0.027, offsetZ: -0.039, halfX: 2.444, halfZ: 0.243, minY: -1.143, maxY: 2.936 },
  stone_fence_straight: { solid: true, walkable: false, blocksPlacement: true, offsetX: -0.03, offsetZ: 0.0, halfX: 4.07, halfZ: 0.349, minY: -0.02, maxY: 1.936 },
  stone_fence_post: { solid: true, walkable: false, blocksPlacement: true, offsetX: 0.0, offsetZ: 0.0, halfX: 0.5, halfZ: 0.52, minY: -0.078, maxY: 2.948 },
  blocker_square: { solid: true, walkable: false, blocksPlacement: true, halfX: 8.02, halfZ: 0.15, minY: -8.02, maxY: 8.02 },
  blocker_long: { solid: true, walkable: false, blocksPlacement: true, halfX: 16.057, halfZ: 0.15, minY: -8.02, maxY: 8.02 },
};

export const UNIT_HITBOX_SPECS = {
  nomad: { halfX: 0.3, halfZ: 0.3, minY: 0.0, maxY: 1.25, headMinY: 0.95 },
  savage: { halfX: 0.3, halfZ: 0.3, minY: 0.0, maxY: 1.35, headMinY: 1.026 },
  chaplain: { halfX: 0.3, halfZ: 0.3, minY: 0.0, maxY: 1.25, headMinY: 0.95 },
  legionnaire: { halfX: 0.3, halfZ: 0.3, minY: 0.0, maxY: 1.6, headMinY: 1.216 },
  ballista: { halfX: 1.25, halfZ: 1.25, minY: 0.0, maxY: 1.25, headMinY: 0.95 },
  catapult: { halfX: 1.25, halfZ: 1.25, minY: 0.0, maxY: 1.25, headMinY: 0.95 },
  human_worker: { halfX: 0.3, halfZ: 0.3, minY: 0.0, maxY: 1.25, headMinY: 0.95 },
  scavenger: { halfX: 0.3, halfZ: 0.3, minY: 0.0, maxY: 1.25, headMinY: 0.95 },
  stalker: { halfX: 0.3, halfZ: 0.3, minY: 0.0, maxY: 1.35, headMinY: 1.026 },
  summoner: { halfX: 0.3, halfZ: 0.3, minY: 0.0, maxY: 1.35, headMinY: 1.026 },
  predator: { halfX: 0.3, halfZ: 0.3, minY: 0.0, maxY: 1.6, headMinY: 1.216 },
  behemoth: { halfX: 1.25, halfZ: 1.25, minY: 0.0, maxY: 5.9, headMinY: 4.484 },
  beast_worker: { halfX: 0.3, halfZ: 0.3, minY: 0.0, maxY: 1.25, headMinY: 0.95 },
  monkit: { halfX: 0.35, halfZ: 0.35, minY: 0.0, maxY: 1.0, headMinY: 0.76 },
  chiprel: { halfX: 0.25, halfZ: 0.25, minY: 0.0, maxY: 0.6, headMinY: 0.456 },
  oschore: { halfX: 0.35, halfZ: 0.35, minY: 0.0, maxY: 1.0, headMinY: 0.76 },
  kongor: { halfX: 1.5, halfZ: 1.5, minY: 0.0, maxY: 5.0, headMinY: 3.8 },
  bearloth: { halfX: 0.3, halfZ: 0.3, minY: 0.0, maxY: 1.9, headMinY: 1.444 },
  gerkat: { halfX: 0.5, halfZ: 0.5, minY: 0.0, maxY: 1.0, headMinY: 0.76 },
  buffalo: { halfX: 0.65, halfZ: 0.65, minY: 0.0, maxY: 1.35, headMinY: 1.0 },
  mudent: { halfX: 0.75, halfZ: 0.75, minY: 0.0, maxY: 1.85, headMinY: 1.45 },
  zizard: { halfX: 0.35, halfZ: 0.35, minY: 0.0, maxY: 0.8, headMinY: 0.6 },
};

export const FACTIONS = {
  human: {
    id: 'human',
    name: 'Legion of Man',
    hqName: 'Stronghold',
    hqIconKey: 'bldg_stronghold',
    workerIconKey: 'unit_human_worker',
    meleeStyle: 'block',
    primaryColor: [0.22, 0.60, 0.96],
    accentColor: [0.94, 0.78, 0.36],
    workerName: 'Worker',
    // Official Savage XR/DRX 4-column x 3-row weapon shop layout (Armory | Electric | Chemical | Magnetic)
    weaponPool: [
      'bow', 'discharger', 'blaze', 'scattergun',
      'crossbow', 'fluxgun', 'mortar', 'repeater',
      'sniperbow', 'pulsegun', 'launcher', 'coilrifle',
    ],
    units: [
      {
        id: 'nomad',
        objectKey: 'human_nomad',
        rigKey: 'nomad',
        iconKey: 'unit_nomad',
        meleeIconKey: 'melee_hatchet',
        name: 'Nomad',
        cost: 0,
        stoneCost: 0,
        killGoldReward: 2400,
        reqBuilding: null,
        minTier: 1,
        jumpHeight: 6.0,
        turnRate: 3.0,
        footstepType: 'light_h',
        hp: 250,
        sbSpeed: 1.875,
        speed: unitGroundSpeedMps(1.875), // 7.875 m/s walk, 11.025 m/s sprint
        maxStaminaMs: 7500,
        maxStamina: 150, // 7500ms / 50ms
        staminaRegenRate: 2.0,
        canSprint: true,
        blockPower: 0.75,
        unitPierce: 1.50,
        bldPierce: 0.75,
        siegePierce: 0.70,
        mineRate: 5,
        maxCarry: 25,
        buildRateMs: 150,
        repairRate: 25,
        radius: 0.3,
        scale: 1.0,
        drxScale: 1.0,
        eyeHeight: 1.25,
        canBuild: true,
        defaultWeapon: 'bow',
        allowCustomWeapon: true,
        melee: {
          name: 'Nomad Blade',
          baseDamage: 80,
          damage: 80, // x1.50 unitPierce = 120 vs units, x0.75 bldPierce = 60 vs buildings
          range: 1.00, // human_nomad.object melee_1 range = 20 SB * 0.05 (superseded REQ-039 per A1) // Authentic human_nomad_melee.object edge-to-hitbox reach (45 SB units * 0.05m)
          cooldown: 0.767, // [melee_1] time = 767ms
          flurryCooldown: 0.467,
          blockStunMs: 650, // human_nomad_melee.object blockStunTime = 650ms
          staminaCost: 0,
          attacks: [
            { clip: 'melee_1', timeMs: 767, impactStartMs: 167, impactEndMs: 350, flurryMs: 300, flurryWindowMs: 467 },
            { clip: 'melee_2', timeMs: 867, impactStartMs: 200, impactEndMs: 400, flurryMs: 267, flurryWindowMs: 600 },
            { clip: 'melee_3', timeMs: 800, impactStartMs: 200, impactEndMs: 400, flurryMs: 267, flurryWindowMs: 533 },
            { clip: 'melee_1', timeMs: 867, impactStartMs: 200, impactEndMs: 400, flurryMs: 0, flurryWindowMs: 0 },
          ],
        },
        kit: { type: 'build_heal', name: 'Medkit (33% HP)', iconKey: 'item_medkit', healPct: 0.33, heal: 83, cooldown: 9 },
        desc: 'Free agile warrior (1.875 speed, 7,500 stamina, 2x regen, 75% Shield Block).',
      },
      {
        id: 'savage',
        objectKey: 'human_savage',
        rigKey: 'savage',
        iconKey: 'unit_savage',
        meleeIconKey: 'melee_saber',
        name: 'Savage',
        cost: 2500,
        stoneCost: 600,
        killGoldReward: 5000,
        reqBuilding: 'garrison',
        minTier: 1,
        jumpHeight: 6.0,
        turnRate: 3.0,
        footstepType: 'light_h',
        hp: 400,
        sbSpeed: 1.75,
        speed: unitGroundSpeedMps(1.75), // 7.35 m/s walk, 10.29 m/s sprint
        maxStaminaMs: 5000,
        maxStamina: 100,
        staminaRegenRate: 1.0,
        canSprint: true,
        blockPower: 0.75,
        unitPierce: 2.36,
        bldPierce: 1.57,
        siegePierce: 0.79,
        mineRate: 5,
        maxCarry: 25,
        buildRateMs: 150,
        repairRate: 25,
        radius: 0.3,
        scale: 1.08,
        drxScale: 1.0,
        eyeHeight: 1.25,
        canBuild: true,
        defaultWeapon: 'repeater',
        allowCustomWeapon: true,
        melee: {
          name: 'Broadsword',
          baseDamage: 80,
          damage: 80, // x2.36 unitPierce = 189 vs units, x1.57 bldPierce = 126 vs buildings
          range: 1.00, // Authentic human_savage_melee.object edge-to-hitbox reach (48 SB units * 0.05m)
          cooldown: 0.80, // [melee_1] time = 800ms
          flurryCooldown: 0.50,
          blockStunMs: 816, // human_savage_melee.object blockStunTime = 816ms
          staminaCost: 0,
          attacks: [
            { clip: 'melee_1', timeMs: 800, impactStartMs: 333, impactEndMs: 500, flurryMs: 500, flurryWindowMs: 300 },
            { clip: 'melee_2', timeMs: 1000, impactStartMs: 300, impactEndMs: 500, flurryMs: 500, flurryWindowMs: 500 },
            { clip: 'melee_3', timeMs: 1000, impactStartMs: 133, impactEndMs: 250, flurryMs: 500, flurryWindowMs: 500 },
            { clip: 'melee_2', timeMs: 1000, impactStartMs: 300, impactEndMs: 500, flurryMs: 0, flurryWindowMs: 0 },
          ],
        },
        kit: { type: 'heal_self', name: 'Medkit (33% HP)', iconKey: 'item_medkit', healPct: 0.33, heal: 132, cooldown: 10 },
        desc: 'Heavy shock infantry (400 HP, 2,500g, 2.36x unit melee pierce & heavy guns).',
      },
      {
        id: 'chaplain',
        objectKey: 'human_medic',
        rigKey: 'chaplain',
        iconKey: 'unit_chaplain',
        meleeIconKey: 'melee_staff',
        name: 'Chaplain',
        cost: 1500,
        stoneCost: 300,
        killGoldReward: 700,
        reqBuilding: 'monastery',
        minTier: 1,
        jumpHeight: 6.0,
        turnRate: 3.0,
        maxMana: 100,
        manaRegenRate: 84,
        manaRegenAmount: 1,
        footstepType: 'light_h',
        hp: 300,
        sbSpeed: 1.75,
        speed: unitGroundSpeedMps(1.75),
        maxStaminaMs: 5000,
        maxStamina: 100,
        staminaRegenRate: 1.0,
        canSprint: true,
        blockPower: 0.75,
        unitPierce: 0.94,
        bldPierce: 0.47,
        siegePierce: 0.70,
        mineRate: 5,
        maxCarry: 25,
        buildRateMs: 150,
        repairRate: 30,
        radius: 0.3,
        scale: 1.05,
        drxScale: 1.0,
        eyeHeight: 1.25,
        canBuild: true,
        isHealer: true,
        defaultWeapon: 'scepter_heal',
        allowCustomWeapon: false,
        melee: {
          name: 'Chaplain Staff',
          baseDamage: 100,
          damage: 100, // x0.94 unitPierce = 94 vs units
          range: 1.25, // Authentic human_medic_melee.object edge-to-hitbox reach
          cooldown: 0.767,
          flurryCooldown: 0.467,
          blockStunMs: 650,
          staminaCost: 0,
          attacks: [
            { clip: 'melee_1', timeMs: 767, impactStartMs: 167, impactEndMs: 350, flurryMs: 300, flurryWindowMs: 467 },
            { clip: 'melee_2', timeMs: 867, impactStartMs: 200, impactEndMs: 400, flurryMs: 267, flurryWindowMs: 600 },
            { clip: 'melee_3', timeMs: 800, impactStartMs: 200, impactEndMs: 400, flurryMs: 267, flurryWindowMs: 533 },
            { clip: 'melee_3', timeMs: 867, impactStartMs: 200, impactEndMs: 400, flurryMs: 0, flurryWindowMs: 0 },
          ],
        },
        kit: { type: 'aoe_heal', name: 'Benediction Aura', iconKey: 'item_medkit', healPct: 0.33, heal: 145, radius: 12, cooldown: 9 },
        desc: 'Battlefield medic (300 HP, 1,500g, Heal Rod & AoE squad restoration).',
      },
      {
        id: 'legionnaire',
        objectKey: 'human_legionnaire',
        rigKey: 'legionnaire',
        iconKey: 'unit_legionnaire',
        meleeIconKey: 'melee_axe',
        name: 'Legionnaire',
        cost: 4000,
        stoneCost: 1200,
        killGoldReward: 7000,
        reqBuilding: 'garrison',
        minTier: 3,
        jumpHeight: 6.0,
        turnRate: 3.0,
        footstepType: 'heavy_h',
        hp: 550,
        sbSpeed: 1.75,
        speed: unitGroundSpeedMps(1.75),
        maxStaminaMs: 5000,
        maxStamina: 100,
        staminaRegenRate: 1.0,
        canSprint: true,
        blockPower: 0.75,
        unitPierce: 2.60,
        bldPierce: 3.00,
        siegePierce: 1.90,
        mineRate: 5,
        maxCarry: 25,
        buildRateMs: 150,
        repairRate: 25,
        radius: 0.3,
        scale: 1.26,
        drxScale: 1.0,
        eyeHeight: 1.5,
        canBuild: true,
        defaultWeapon: 'coilrifle',
        allowCustomWeapon: true,
        melee: {
          name: 'Great Battleaxe',
          baseDamage: 80,
          damage: 80, // x2.60 unitPierce = 208 vs units, x3.00 bldPierce = 240 vs buildings!
          range: 2.50, // Authentic human_legionnaire_melee.object edge-to-hitbox reach (57 SB units * 0.05m)
          cooldown: 1.10,
          flurryCooldown: 0.767,
          blockStunMs: 1050, // human_legionnaire_melee.object blockStunTime = 1050ms
          staminaCost: 0,
          attacks: [
            { clip: 'melee_1', timeMs: 2160, impactStartMs: 567, impactEndMs: 700, flurryMs: 1333, flurryWindowMs: 827 },
            { clip: 'melee_2', timeMs: 1433, impactStartMs: 67, impactEndMs: 250, flurryMs: 667, flurryWindowMs: 766 },
            { clip: 'melee_3', timeMs: 1100, impactStartMs: 100, impactEndMs: 300, flurryMs: 0, flurryWindowMs: 0 },
          ],
        },
        kit: { type: 'heal_self', name: 'Medkit (33% HP)', iconKey: 'item_medkit', healPct: 0.33, heal: 182, cooldown: 11 },
        desc: 'Tier III Gothic-plated juggernaut (550 HP, 4,000g, 208 melee dmg & 3.0x bld tear).',
      },
      {
        id: 'ballista',
        objectKey: 'human_ballista',
        rigKey: 'ballista',
        iconKey: 'unit_ballista',
        meleeIconKey: 'unit_ballista',
        name: 'Ballista',
        cost: 4000,
        stoneCost: 500,
        killGoldReward: 2400,
        reqBuilding: 'siege',
        minTier: 2,
        hp: 1000,
        sbSpeed: 1.20,
        speed: unitGroundSpeedMps(1.20), // 5.04 m/s
        maxStaminaMs: 0, // Live Silverback64 exp_siege_ballista_behemoth proof: stamina=0
        maxStamina: 0,
        staminaRegenRate: 0.0,
        canSprint: false,
        canBlock: false,
        canDodge: false,
        jumpHeight: 0.0,
        turnRate: 1.60,
        blockPower: 0.0,
        unitPierce: 1.0,
        bldPierce: 2.85,
        siegePierce: 1.50,
        mineRate: 0,
        maxCarry: 0,
        buildRateMs: 0,
        repairRate: 0,
        radius: 1.25,
        scale: 1.4,
        drxScale: 1.0,
        eyeHeight: 1.95,
        isSiege: true,
        canBuild: false,
        defaultWeapon: 'ballista_bolt',
        allowCustomWeapon: false,
        melee: { name: 'Iron Ram', baseDamage: 120, damage: 120, range: 2.60, cooldown: 1.2, staminaCost: 0 },
        kit: { type: 'heal_self', name: 'Timber Patch', iconKey: 'item_medkit', healPct: 0.25, heal: 250, cooldown: 14 },
        desc: 'Direct-fire torsion siege engine (1,000 HP, 4,000g, 1,500-dmg siege bolts).',
      },
      {
        id: 'catapult',
        objectKey: 'human_catapult',
        rigKey: 'catapult',
        iconKey: 'unit_catapult',
        meleeIconKey: 'unit_catapult',
        name: 'Catapult',
        cost: 7500,
        stoneCost: 800,
        killGoldReward: 3000,
        reqBuilding: 'siege',
        minTier: 3,
        hp: 3000,
        sbSpeed: 1.10,
        speed: unitGroundSpeedMps(1.10), // 4.62 m/s
        maxStaminaMs: 0,
        maxStamina: 0,
        staminaRegenRate: 0.0,
        canSprint: false,
        canBlock: false,
        canDodge: false,
        jumpHeight: 0.0,
        turnRate: 1.75, // human_catapult.object turnRate = 1.75 (superseded REQ-051 per A1)
        blockPower: 0.0,
        unitPierce: 0.15,
        bldPierce: 3.25,
        siegePierce: 2.35,
        mineRate: 0,
        maxCarry: 0,
        buildRateMs: 0,
        repairRate: 0,
        radius: 1.25,
        scale: 1.5,
        drxScale: 1.0,
        eyeHeight: 2.0,
        isSiege: true,
        canBuild: false,
        defaultWeapon: 'catapult_boulder',
        allowCustomWeapon: false,
        melee: { name: 'Crushing Wheels', baseDamage: 180, damage: 180, range: 2.70, cooldown: 1.5, staminaCost: 0 },
        kit: { type: 'heal_self', name: 'Siege Crew Repair', iconKey: 'item_medkit', healPct: 0.20, heal: 600, cooldown: 16 },
        desc: 'Tier III heavy bombardment engine (3,000 HP, 7,500g, 5,000-dmg boulders)!',
      },
    ],
    buildings: [
      {
        id: 'armory',
        objectKey: 'human_arsenal',
        meshKey: 'armory',
        iconKey: 'bldg_armory',
        name: 'Armory',
        hotkey: '1',
        gold: 0,
        redstone: 500,
        hp: 15000,
        radius: 6.12,
        buildTime: 20, // researchTime 20000ms
        buildTimeMs: 20000,
        isSpawn: false,
        minTier: 1,
        desc: 'Arsenal (500R, 15,000 HP, 20s): unlocks ranged weapons & advanced Factoriums.',
      },
      {
        id: 'garrison',
        objectKey: 'human_garrison',
        meshKey: 'garrison',
        iconKey: 'bldg_garrison',
        name: 'Garrison',
        hotkey: '2',
        gold: 1000,
        redstone: 1000,
        hp: 15000,
        radius: 3.91,
        buildTime: 40, // researchTime 40000ms
        buildTimeMs: 40000,
        isSpawn: true,
        isDropoff: true,
        minTier: 1,
        desc: 'Forward spawn & mining drop-off (1000R / 1000G, 15,000 HP). Unlocks Savage & Legionnaire.',
      },
      {
        id: 'monastery',
        objectKey: 'human_monastery',
        meshKey: 'lab',
        iconKey: 'bldg_lab',
        name: 'Monastery',
        hotkey: '3',
        gold: 0,
        redstone: 300,
        hp: 15000,
        radius: 5.46,
        buildTime: 40, // researchTime 40000ms
        buildTimeMs: 40000,
        isSpawn: false,
        minTier: 1,
        desc: 'Monastery (300R, 15,000 HP, 40s): unlocks Chaplains, Relics & healing.',
      },
      {
        id: 'tower',
        objectKey: 'human_arrow_tower',
        meshKey: 'tower',
        iconKey: 'bldg_tower',
        name: 'Guard Tower',
        hotkey: '4',
        gold: 1500,
        redstone: 250,
        hp: 2500,
        radius: 3.58,
        buildTime: 30, // researchTime 30000ms
        buildTimeMs: 30000,
        isTower: true,
        attackRange: 25, // scanRange 500 * 0.05 = 25m
        attackDamage: 68,
        attackCooldown: 2.00, // human_arrow_tower.object refreshTime = 2000ms
        minTier: 1,
        desc: 'Automated Guard Tower (250R / 1500G, 2,500 HP, 25m range).',
      },
      {
        id: 'outpost',
        objectKey: 'human_outpost',
        meshKey: 'outpost',
        iconKey: 'bldg_outpost',
        name: 'Mining Outpost',
        hotkey: '5',
        gold: 500,
        redstone: 500,
        hp: 10000,
        radius: 4.5,
        buildTime: 20, // researchTime 20000ms
        buildTimeMs: 20000,
        isDropoff: true,
        minTier: 1,
        desc: 'Resource drop-off depot (500R / 500G, 10,000 HP) for distant Gold & Redstone veins.',
      },
      {
        id: 'lab',
        objectKey: 'human_research_center',
        meshKey: 'research',
        iconKey: 'bldg_lab',
        name: 'Research Center',
        hotkey: '6',
        gold: 0,
        redstone: 500,
        hp: 15000,
        radius: 6.76,
        buildTime: 20, // researchTime 20000ms
        buildTimeMs: 20000,
        isSpawn: false,
        minTier: 1,
        reqBuilding: 'armory',
        desc: 'Research Center (500R, 15,000 HP, req: Armory): unlocks Tier III upgrades & tech.',
      },
      {
        id: 'chemical_factory',
        objectKey: 'human_chemical_factory',
        meshKey: 'chemical',
        iconKey: 'bldg_armory',
        name: 'Chemical Fac.',
        hotkey: '7',
        gold: 0,
        redstone: 800,
        hp: 15000,
        radius: 2.53,
        buildTime: 100, // researchTime 100000ms
        buildTimeMs: 100000,
        isSpawn: false,
        minTier: 1,
        reqBuilding: 'armory',
        desc: 'Chemical Factorium (800R, 15,000 HP, req: Armory): unlocks chemical weaponry & Mortar Towers.',
      },
      {
        id: 'electric_factory',
        objectKey: 'human_electric_factory',
        meshKey: 'electric',
        iconKey: 'bldg_lab',
        name: 'Electric Fac.',
        hotkey: '8',
        gold: 0,
        redstone: 800,
        hp: 15000,
        radius: 4.45,
        buildTime: 100, // researchTime 100000ms
        buildTimeMs: 100000,
        isSpawn: false,
        minTier: 1,
        reqBuilding: 'armory',
        desc: 'Electrical Factorium (800R, 15,000 HP, req: Armory): unlocks Electric guns & Shock Towers.',
      },
      {
        id: 'magnetic_factory',
        objectKey: 'human_magnetic_factory',
        meshKey: 'magnetic',
        iconKey: 'bldg_armory',
        name: 'Magnetic Fac.',
        hotkey: '9',
        gold: 0,
        redstone: 800,
        hp: 15000,
        radius: 3.14,
        buildTime: 100, // researchTime 100000ms
        buildTimeMs: 100000,
        isSpawn: false,
        minTier: 1,
        reqBuilding: 'armory',
        desc: 'Magnetic Factorium (800R, 15,000 HP, req: Armory): unlocks Coil/Rail tech & Shield Towers.',
      },
      {
        id: 'siege',
        objectKey: 'human_siege',
        meshKey: 'siege',
        iconKey: 'bldg_siege',
        name: 'Siege Workshop',
        hotkey: '0',
        gold: 0,
        redstone: 800,
        hp: 15000,
        radius: 6.78,
        buildTime: 100, // researchTime 100000ms
        buildTimeMs: 100000,
        isSpawn: true,
        minTier: 2, // human_siege.object needBasePoints = 2 (per A2)
        reqBuilding: 'armory',
        desc: 'Siege Workshop (800R, 15,000 HP, req: Armory): deploys Ballistas & Catapults.',
      },
      {
        id: 'chemical_tower',
        objectKey: 'human_chemical_tower',
        meshKey: 'tower',
        iconKey: 'bldg_tower',
        name: 'Mortar Tower',
        hotkey: '',
        gold: 3000,
        redstone: 250,
        hp: 4000,
        radius: 3.6,
        buildTime: 35,
        buildTimeMs: 35000,
        isTower: true,
        attackRange: 30,
        attackDamage: 140,
        attackCooldown: 3.0,
        minTier: 2,
        reqBuilding: 'chemical_factory',
        desc: 'Mortar Tower (250R / 3,000G, 4,000 HP, req: Chemical Fac.): explosive artillery defense.',
      },
      {
        id: 'electric_tower',
        objectKey: 'human_electric_tower',
        meshKey: 'tower',
        iconKey: 'bldg_tower',
        name: 'Shock Tower',
        hotkey: '',
        gold: 3000,
        redstone: 250,
        hp: 2750,
        radius: 3.6,
        buildTime: 35,
        buildTimeMs: 35000,
        isTower: true,
        attackRange: 27,
        attackDamage: 95,
        attackCooldown: 1.5,
        minTier: 2,
        reqBuilding: 'electric_factory',
        desc: 'Shock Tower (250R / 3,000G, 2,750 HP, req: Electric Fac.): rapid arc-lightning defense.',
      },
      {
        id: 'magnetic_tower',
        objectKey: 'human_magnetic_tower',
        meshKey: 'tower',
        iconKey: 'bldg_tower',
        name: 'Shield Tower',
        hotkey: '',
        gold: 3000,
        redstone: 250,
        hp: 4000,
        radius: 3.6,
        buildTime: 35,
        buildTimeMs: 35000,
        isTower: true,
        attackRange: 22,
        attackDamage: 0,
        attackCooldown: 2.0,
        minTier: 2,
        reqBuilding: 'magnetic_factory',
        desc: 'Shield Tower (250R / 3,000G, 4,000 HP, req: Magnetic Fac.): projects protective field.',
      },
    ],
  },

  beast: {
    id: 'beast',
    name: 'The Beast Horde',
    hqName: 'Lair',
    hqIconKey: 'bldg_lair',
    workerIconKey: 'unit_beast_worker',
    meleeStyle: 'leap',
    primaryColor: [0.18, 0.86, 0.50],
    accentColor: [0.98, 0.44, 0.20],
    workerName: 'Worker',
    // Official Savage XR/DRX 3-shrine x 3-tier spell shop layout (Entropy | Fire | Strata)
    weaponPool: [
      'spit', 'ember', 'frostbolt',
      'surge', 'beast_blaze', 'strata_tempest',
      'tempest', 'fireball', 'lightning',
    ],
    units: [
      {
        id: 'scavenger',
        objectKey: 'beast_scavenger',
        rigKey: 'scavenger',
        iconKey: 'unit_scavenger',
        meleeIconKey: 'melee_bonesword',
        name: 'Scavenger',
        cost: 0,
        stoneCost: 0,
        killGoldReward: 2400,
        reqBuilding: null,
        minTier: 1,
        jumpHeight: 6.0,
        turnRate: 3.0,
        maxMana: 100,
        manaRegenRate: 1000,
        manaRegenAmount: 0,
        footstepType: 'light_b',
        hp: 250,
        sbSpeed: 1.75,
        speed: unitGroundSpeedMps(1.75), // 7.35 m/s walk, 10.29 m/s sprint
        maxStaminaMs: 5000,
        maxStamina: 100,
        staminaRegenRate: 1.0,
        canSprint: true,
        canDodge: true,
        blockPower: 0.0,
        unitPierce: 1.50,
        bldPierce: 0.75,
        siegePierce: 0.70,
        mineRate: 5,
        maxCarry: 25,
        buildRateMs: 150,
        repairRate: 25,
        radius: 0.3,
        scale: 0.98,
        drxScale: 1.0,
        eyeHeight: 1.25,
        canBuild: true,
        defaultWeapon: 'spit',
        allowCustomWeapon: true,
        melee: {
          name: 'Razor Claws',
          baseDamage: 80,
          damage: 80, // x1.50 unitPierce = 120 vs units
          range: 1.00, // Authentic beast_scavenger.object edge-to-hitbox reach (45 SB units * 0.05m)
          cooldown: 0.511, // alt_melee_1 = 511ms
          flurryCooldown: 0.35,
          blockStunMs: 650, // beast_scavenger.object blockStunTime = 650ms
          rabidSpeedMult: 1.5, // alt_melee_1..4 = 511ms, impact=[111,233]ms, flurry=200ms
          staminaCost: 0,
          attacks: [
            { clip: 'melee_1', timeMs: 767, impactStartMs: 167, impactEndMs: 350, flurryMs: 300, flurryWindowMs: 467 },
            { clip: 'melee_2', timeMs: 867, impactStartMs: 200, impactEndMs: 400, flurryMs: 267, flurryWindowMs: 600 },
            { clip: 'melee_3', timeMs: 800, impactStartMs: 200, impactEndMs: 400, flurryMs: 267, flurryWindowMs: 533 },
            { clip: 'melee_1', timeMs: 867, impactStartMs: 200, impactEndMs: 400, flurryMs: 0, flurryWindowMs: 0 },
          ],
        },
        kit: { type: 'stamina_surge', name: 'Feral Stamina Surge', iconKey: 'item_stamina_boost', staminaPct: 0.65, healPct: 0.0, heal: 0, cooldown: 9 },
        desc: 'Free agile Beast raider (250 HP, 1.75 speed, RMB Leap [1,600 stamina] & fast Claws).',
      },
      {
        id: 'stalker',
        objectKey: 'beast_stalker',
        rigKey: 'stalker',
        iconKey: 'unit_stalker',
        meleeIconKey: 'melee_bonesword',
        name: 'Stalker',
        cost: 2500,
        stoneCost: 600,
        killGoldReward: 5000,
        reqBuilding: 'sublair',
        minTier: 1,
        jumpHeight: 6.0,
        turnRate: 3.0,
        maxMana: 100,
        manaRegenRate: 1000,
        manaRegenAmount: 0,
        footstepType: 'light_b',
        hp: 400,
        sbSpeed: 1.75,
        speed: unitGroundSpeedMps(1.75),
        maxStaminaMs: 5000,
        maxStamina: 100,
        staminaRegenRate: 1.0,
        canSprint: true,
        canDodge: true,
        blockPower: 0.0,
        unitPierce: 2.36,
        bldPierce: 1.57,
        siegePierce: 0.79,
        mineRate: 5,
        maxCarry: 25,
        buildRateMs: 150,
        repairRate: 25,
        radius: 0.3,
        scale: 1.08,
        drxScale: 1.0,
        eyeHeight: 1.25,
        canBuild: true,
        defaultWeapon: 'frostbolt',
        allowCustomWeapon: true,
        melee: {
          name: 'Scythe Talons',
          baseDamage: 80,
          damage: 80, // x2.36 unitPierce = 189 vs units, x1.57 bldPierce = 126 vs buildings
          range: 1.00, // Authentic beast_stalker.object edge-to-hitbox reach
          cooldown: 0.70, // alt_melee_1 = 700ms (500ms chain)
          flurryCooldown: 0.50,
          blockStunMs: 650, // beast_stalker.object blockStunTime = 650ms
          rabidSpeedMult: 1.5, // Rabid [3] alt_melee: 700ms -> 500ms -> 700ms -> 500ms!
          staminaCost: 0,
          attacks: [
            { clip: 'melee_1', timeMs: 1050, impactStartMs: 200, impactEndMs: 400, flurryMs: 400, flurryWindowMs: 650 },
            { clip: 'melee_2', timeMs: 750, impactStartMs: 200, impactEndMs: 400, flurryMs: 325, flurryWindowMs: 425 },
            { clip: 'melee_3', timeMs: 1050, impactStartMs: 200, impactEndMs: 400, flurryMs: 400, flurryWindowMs: 650 },
            { clip: 'melee_2', timeMs: 750, impactStartMs: 225, impactEndMs: 500, flurryMs: 0, flurryWindowMs: 0 },
          ],
        },
        kit: { type: 'leap_burst', name: 'Rabid Adrenaline', iconKey: 'item_beast_rabid', staminaPct: 0.50, healPct: 0.0, heal: 0, cooldown: 9 },
        desc: 'Apex ambusher (400 HP, 2,500g, RMB Pounce, 189 unit melee dmg & 1.57x bld tear).',
      },
      {
        id: 'summoner',
        objectKey: 'beast_summoner',
        rigKey: 'summoner',
        iconKey: 'unit_summoner',
        meleeIconKey: 'melee_summoner',
        name: 'Summoner',
        cost: 5500,
        stoneCost: 500,
        killGoldReward: 6000,
        reqBuilding: 'sanctuary',
        minTier: 1,
        jumpHeight: 0.0, // Live Silverback64 exp_e2_beast_summoner_spells proof: y_span=0.26m (cannot jump)
        turnRate: 3.0,
        maxMana: 120,
        manaRegenRate: 400,
        manaRegenAmount: 10,
        footstepType: 'light_b',
        hp: 330,
        sbSpeed: 1.28,
        speed: unitGroundSpeedMps(1.28), // 5.376 m/s
        maxStaminaMs: 0, // Live Silverback64 exp_e2_beast_summoner_spells proof: stamina=0
        maxStamina: 0,
        staminaRegenRate: 0.0,
        canSprint: false,
        canDodge: false,
        blockPower: 0.0,
        unitPierce: 1.0,
        bldPierce: 1.0,
        siegePierce: 1.0,
        mineRate: 0,
        maxCarry: 0,
        buildRateMs: 0,
        repairRate: 0,
        radius: 0.3,
        scale: 1.06,
        drxScale: 1.18,
        eyeHeight: 1.25,
        canBuild: false,
        isHealer: true,
        defaultWeapon: 'spore_heal',
        allowCustomWeapon: false,
        melee: {
          objectKey: 'beast_summoner_melee',
          name: 'Skull Totem Staff',
          baseDamage: 190,
          damage: 190,
          manaCost: 60,
          noBlock: true,
          range: 2.50, // beast_summoner.object alt_melee_1 range = 50 SB * 0.05
          cooldown: 1.235, // beast_summoner.object alt_melee_1 time = 1235ms (single staff cast, no flurry chain)
          flurryCooldown: 1.235,
          blockStunMs: 650,
          rabidSpeedMult: 1.35,
          staminaCost: 0,
          attacks: [
            // Official beast_summoner.object defines ONLY alt_melee_1 (melee_1..4 are zeroed stubs)
            { clip: 'melee_1', timeMs: 1235, impactStartMs: 950, impactEndMs: 1100, flurryMs: 0, flurryWindowMs: 0 },
          ],
        },
        kit: { type: 'aoe_heal', name: 'Sanctuary Bloom', iconKey: 'item_beast_regen', healPct: 0.33, heal: 150, radius: 12.5, cooldown: 9 },
        desc: 'Mystic Horde healer & spellweaver (330 HP, 5,500g, 93-HP Mending Spores).',
      },
      {
        id: 'predator',
        objectKey: 'beast_predator',
        rigKey: 'predator',
        iconKey: 'unit_predator',
        meleeIconKey: 'melee_predatorclaw',
        name: 'Predator',
        cost: 4500,
        stoneCost: 1200,
        killGoldReward: 7000,
        reqBuilding: 'den',
        minTier: 3,
        jumpHeight: 6.0,
        turnRate: 3.0,
        maxMana: 100,
        manaRegenRate: 1000,
        manaRegenAmount: 0,
        footstepType: 'heavy_b',
        hp: 550,
        sbSpeed: 1.75,
        speed: unitGroundSpeedMps(1.75),
        maxStaminaMs: 5000,
        maxStamina: 100,
        staminaRegenRate: 1.0,
        canSprint: true,
        canDodge: true,
        blockPower: 0.0,
        unitPierce: 2.60,
        bldPierce: 3.00,
        siegePierce: 1.50,
        mineRate: 5,
        maxCarry: 25,
        buildRateMs: 150,
        repairRate: 25,
        radius: 0.3,
        scale: 1.26,
        drxScale: 1.0,
        eyeHeight: 1.25,
        canBuild: true,
        defaultWeapon: 'fireball',
        allowCustomWeapon: true,
        melee: {
          name: 'Carnivorous Rend',
          baseDamage: 80,
          damage: 80, // x2.60 unitPierce = 208 vs units, x3.00 bldPierce = 240 vs buildings
          range: 2.50, // Authentic beast_predator.object edge-to-hitbox reach
          cooldown: 0.933,
          flurryCooldown: 0.666,
          blockStunMs: 650, // beast_predator.object blockStunTime = 650ms
          rabidSpeedMult: 1.5,
          staminaCost: 0,
          attacks: [
            { clip: 'melee_1', timeMs: 2000, impactStartMs: 600, impactEndMs: 800, flurryMs: 666, flurryWindowMs: 1334 },
            { clip: 'melee_2', timeMs: 1400, impactStartMs: 300, impactEndMs: 500, flurryMs: 633, flurryWindowMs: 767 },
            { clip: 'melee_3', timeMs: 1400, impactStartMs: 300, impactEndMs: 500, flurryMs: 0, flurryWindowMs: 0 },
          ],
        },
        kit: { type: 'feral_roar', name: 'Carnivorous Frenzy', iconKey: 'item_beast_rabid', staminaPct: 0.75, healPct: 0.0, heal: 0, cooldown: 11 },
        desc: 'Tier III apex carnivore (550 HP, 4,500g, RMB Leap, 208 unit dmg & 3.0x bld tear)!',
      },
      {
        id: 'behemoth',
        objectKey: 'beast_behemoth',
        rigKey: 'behemoth',
        iconKey: 'unit_behemoth',
        meleeIconKey: 'melee_behemoth',
        name: 'Behemoth',
        cost: 7500,
        stoneCost: 800,
        killGoldReward: 6000,
        reqBuilding: 'den',
        minTier: 3,
        hp: 4250,
        sbSpeed: 1.60,
        speed: unitGroundSpeedMps(1.60), // 6.72 m/s
        maxStaminaMs: 0,
        maxStamina: 0,
        staminaRegenRate: 0.0,
        canSprint: false,
        canBlock: false,
        canDodge: false,
        jumpHeight: 0.0,
        turnRate: 3.00, // beast_behemoth.object turnRate = 3.0 (superseded REQ-051 per A1)
        maxMana: 0,
        manaRegenRate: 1000,
        manaRegenAmount: 0,
        footstepType: 'heavy_b',
        blockPower: 0.0,
        unitPierce: 0.12, // 420 smash vs units
        bldPierce: 1.05, // 3,675 smash vs structures!
        buildingDamageMultiplier: 3.2,
        siegePierce: 1.80,
        mineRate: 0,
        maxCarry: 0,
        buildRateMs: 0,
        repairRate: 0,
        radius: 1.25,
        scale: 1.66,
        drxScale: 1.0,
        eyeHeight: 6.0,
        isSiege: true,
        hasTreeClub: true,
        canBuild: false,
        defaultWeapon: 'boulder_hurl',
        allowCustomWeapon: false,
        melee: {
          name: 'Uprooted Oak Trunk',
          baseDamage: 3500,
          damage: 3500, // 3,675 structure smash every 3.33s!
          range: 6.50, // Authentic beast_behemoth.object trunk smash edge-to-hitbox reach
          cooldown: 3.333, // [melee_1] time = 3333ms
          blockStunMs: 0,
          staminaCost: 0,
          attacks: [
            { clip: 'melee_1', timeMs: 3333, impactStartMs: 2200, impactEndMs: 2300, flurryMs: 0, flurryWindowMs: 0 },
          ],
        },
        kit: { type: 'heal_self', name: 'Primal Regeneration', iconKey: 'item_beast_regen', healPct: 0.15, heal: 640, cooldown: 15 },
        desc: 'Colossal living siege titan (4,250 HP, 7,500g, 3,675-dmg tree-trunk smash)!',
      },
    ],
    buildings: [
      {
        id: 'nexus',
        objectKey: 'beast_nexus',
        meshKey: 'nexus',
        iconKey: 'bldg_arcana',
        name: 'Nexus',
        hotkey: '1',
        gold: 0,
        redstone: 500,
        hp: 15000,
        radius: 5.62,
        buildTime: 20, // researchTime 20000ms
        buildTimeMs: 20000,
        isSpawn: false,
        minTier: 1,
        desc: 'Nexus (500R, 15,000 HP, 20s): unlocks elemental Shrines, Arcana & Tier II Lair.',
      },
      {
        id: 'sublair',
        objectKey: 'beast_sublair',
        meshKey: 'sublair',
        iconKey: 'bldg_sublair',
        name: 'Sublair',
        hotkey: '2',
        gold: 1000,
        redstone: 1000,
        hp: 15000,
        radius: 5.78,
        buildTime: 40, // researchTime 40000ms
        buildTimeMs: 40000,
        isSpawn: true,
        isDropoff: true,
        minTier: 1,
        desc: 'Forward spawning cavern & drop-off (1000R / 1000G, 15,000 HP). Unlocks Stalker.',
      },
      {
        id: 'sanctuary',
        objectKey: 'beast_sanctuary',
        meshKey: 'sanctuary',
        iconKey: 'bldg_sanctuary',
        name: 'Sanctuary',
        hotkey: '3',
        gold: 0,
        redstone: 300,
        hp: 15000,
        radius: 4.67,
        buildTime: 40, // researchTime 40000ms
        buildTimeMs: 40000,
        isSpawn: false,
        minTier: 1,
        desc: 'Sanctuary (300R, 15,000 HP, 40s): unlocks Summoners, Mana & healing.',
      },
      {
        id: 'spire',
        objectKey: 'beast_spire',
        meshKey: 'spire',
        iconKey: 'bldg_spire',
        name: 'Defense Spire',
        hotkey: '4',
        gold: 1500,
        redstone: 250,
        hp: 2500,
        radius: 3.4,
        buildTime: 30, // researchTime 30000ms
        buildTimeMs: 30000,
        isTower: true,
        attackRange: 25, // scanRange 500 * 0.05 = 25m
        attackDamage: 68,
        attackCooldown: 2.00, // beast_spire.object refreshTime = 2000ms
        minTier: 1,
        desc: 'Living Spire (250R / 1500G, 2,500 HP, 25m range) guarding mines & Lairs.',
      },
      {
        id: 'burrow',
        objectKey: 'beast_burrow',
        meshKey: 'burrow',
        iconKey: 'bldg_burrow',
        name: 'Harvest Burrow',
        hotkey: '5',
        gold: 500,
        redstone: 500,
        hp: 10000,
        radius: 5.85,
        buildTime: 20, // researchTime 20000ms
        buildTimeMs: 20000,
        isDropoff: true,
        minTier: 1,
        desc: 'Symbiotic Burrow (500R / 500G, 10,000 HP) for distant Gold & Redstone veins.',
      },
      {
        id: 'arcana',
        objectKey: 'beast_arcana',
        meshKey: 'arcana',
        iconKey: 'bldg_arcana',
        name: 'Arcana',
        hotkey: '6',
        gold: 0,
        redstone: 500,
        hp: 15000,
        radius: 6.56,
        buildTime: 20, // researchTime 20000ms
        buildTimeMs: 20000,
        isSpawn: false,
        minTier: 1,
        reqBuilding: 'nexus',
        desc: 'Arcana (500R, 15,000 HP, req: Nexus): unlocks Tier III magic & Lair upgrades.',
      },
      {
        id: 'entropy_shrine',
        objectKey: 'beast_entropy_shrine',
        meshKey: 'entropy_shrine',
        iconKey: 'bldg_sanctuary',
        name: 'Entropy Shrine',
        hotkey: '7',
        gold: 0,
        redstone: 800,
        hp: 15000,
        radius: 5.8,
        buildTime: 100, // researchTime 100000ms
        buildTimeMs: 100000,
        isSpawn: false,
        minTier: 1,
        reqBuilding: 'nexus',
        desc: 'Entropy Shrine (800R, 15,000 HP, req: Nexus): unlocks Entropy magic & Healing Spires.',
      },
      {
        id: 'strata_shrine',
        objectKey: 'beast_strata_shrine',
        meshKey: 'strata_shrine',
        iconKey: 'bldg_sanctuary',
        name: 'Strata Shrine',
        hotkey: '8',
        gold: 0,
        redstone: 800,
        hp: 15000,
        radius: 5.47,
        buildTime: 100, // researchTime 100000ms
        buildTimeMs: 100000,
        isSpawn: false,
        minTier: 1,
        reqBuilding: 'nexus',
        desc: 'Strata Shrine (800R, 15,000 HP, req: Nexus): unlocks Strata magic & Wind Spires.',
      },
      {
        id: 'fire_shrine',
        objectKey: 'beast_fire_shrine',
        meshKey: 'fire_shrine',
        iconKey: 'bldg_arcana',
        name: 'Fire Shrine',
        hotkey: '9',
        gold: 0,
        redstone: 800,
        hp: 15000,
        radius: 5.96,
        buildTime: 100, // researchTime 100000ms
        buildTimeMs: 100000,
        isSpawn: false,
        minTier: 1,
        reqBuilding: 'nexus',
        desc: 'Fire Shrine (800R, 15,000 HP, req: Nexus): unlocks Fire magic & Flame Spires.',
      },
      {
        id: 'den',
        objectKey: 'beast_charmshrine',
        meshKey: 'den',
        iconKey: 'bldg_den',
        name: 'Charm Shrine',
        hotkey: '0',
        gold: 0,
        redstone: 800,
        hp: 15000,
        radius: 7.67,
        buildTime: 100, // researchTime 100000ms
        buildTimeMs: 100000,
        isSpawn: true,
        minTier: 2, // beast_charmshrine.object needBasePoints = 2 (per A2)
        reqBuilding: 'nexus',
        desc: 'Charm Shrine (800R, 15,000 HP, req: Nexus): births Predators & Behemoths.',
      },
      {
        id: 'lair3',
        objectKey: 'beast_lair3',
        meshKey: 'lair',
        iconKey: 'bldg_lair',
        name: 'Lair Level 3',
        hotkey: '',
        gold: 0,
        redstone: 1500,
        hp: 50000,
        radius: 10.5,
        buildTime: 60,
        buildTimeMs: 60000,
        isSpawn: true,
        minTier: 3,
        reqBuilding: 'den',
        desc: 'Tier III Beast Lair (1,500R, 50,000 HP, req: Charm Shrine): unlocks apex Horde tech.',
      },
    ],
  },
};

// 1:1 Wilderness NPC Stats from script/standard/objects/npc_*.object
export const NPC_DEFS = {
  monkit: {
    id: 'monkit',
    objectKey: 'npc_monkit',
    name: 'Monkit',
    hp: 230,
    sbSpeed: 4.0,
    speed: navGroundSpeedMps(4.0), // 6.0 m/s
    radius: 0.35,
    scale: 0.94,
    drxScale: 1.0,
    damage: 100,
    attackRange: 2.00, // npc_monkit.object melee_1 range = 40 SB * 0.05 (superseded REQ-041 per A1)
    impactMs: 733,
    attackCooldown: 1.533,
    aggroRange: 8.5, // Tightened .object perception radius
    leashRange: 19,
    unblockable: false,
    goldReward: 1000,
    xpReward: 90,
    respawnTime: 40,
  },
  chiprel: {
    id: 'chiprel',
    objectKey: 'npc_chiprel',
    name: 'Chiprel',
    hp: 100,
    sbSpeed: 2.0,
    speed: navGroundSpeedMps(2.0), // 3.0 m/s
    radius: 0.25,
    scale: 0.58,
    drxScale: 1.0,
    damage: 2,
    attackRange: 1.50, // npc_chiprel.object melee_1 range = 30 SB * 0.05 (superseded REQ-041 per A1)
    impactMs: 900,
    attackCooldown: 1.20,
    aggroRange: 5.0,
    leashRange: 14,
    unblockable: false,
    goldReward: 20,
    xpReward: 25,
    healSnack: 30,
    respawnTime: 40,
  },
  oschore: {
    id: 'oschore',
    objectKey: 'npc_oschore',
    name: 'Oschore',
    hp: 200,
    sbSpeed: 5.0,
    speed: navGroundSpeedMps(5.0), // 7.5 m/s
    radius: 0.35,
    scale: 0.96,
    drxScale: 1.0,
    damage: 65,
    attackRange: 1.50, // npc_oschore.object melee_1 range = 30 SB * 0.05
    impactMs: 350,
    attackCooldown: 0.666,
    aggroRange: 9.0,
    leashRange: 20,
    unblockable: false,
    goldReward: 500,
    xpReward: 55,
    respawnTime: 40,
  },
  bearloth: {
    id: 'bearloth',
    objectKey: 'npc_bearloth',
    name: 'Bearloth',
    hp: 600,
    sbSpeed: 4.0,
    speed: navGroundSpeedMps(4.0), // 6.0 m/s
    radius: 0.3,
    scale: 1.35,
    drxScale: 1.0,
    damage: 125,
    attackRange: 1.50, // npc_bearloth.object melee_1 range = 30 SB * 0.05
    impactMs: 333,
    attackCooldown: 0.666,
    aggroRange: 10.0,
    leashRange: 22,
    unblockable: false,
    goldReward: 4500,
    xpReward: 130,
    respawnTime: 40,
  },
  kongor: {
    id: 'kongor',
    objectKey: 'npc_kongor',
    name: 'Kongor',
    hp: 10000,
    sbSpeed: 6.0,
    speed: navGroundSpeedMps(6.0), // 9.0 m/s
    radius: 1.5,
    scale: 1.85,
    drxScale: 1.0,
    damage: 350,
    attackRange: 6.00, // npc_kongor.object melee_1 range = 120 SB * 0.05
    impactMs: 750,
    attackCooldown: 1.70,
    aggroRange: 13.0,
    leashRange: 28,
    unblockable: true,
    goldReward: 8000,
    xpReward: 360,
    respawnTime: 75,
  },
  gerkat: {
    id: 'gerkat',
    objectKey: 'npc_gerkat',
    name: 'Gerkat',
    hp: 380,
    sbSpeed: 8.0,
    speed: navGroundSpeedMps(8.0), // 12.0 m/s (npc_gerkat.object speed = 8.0)
    radius: 0.5,
    scale: 1.0,
    drxScale: 1.0,
    damage: 80, // npc_gerkat.object atkSet damage = 80
    attackRange: 1.50,
    impactMs: 350,
    attackCooldown: 0.90,
    aggroRange: 9.5,
    leashRange: 22,
    unblockable: false,
    goldReward: 1000, // npc_gerkat.object killGoldReward = 1000
    xpReward: 90,
    respawnTime: 40,
  },
  buffalo: {
    id: 'buffalo',
    objectKey: 'npc_buffalo_plains',
    name: 'Plains Buffalo',
    hp: 700, // npc_buffalo_plains.object fullHealth = 700
    sbSpeed: 4.0,
    speed: navGroundSpeedMps(4.0),
    radius: 0.65,
    scale: 1.25,
    drxScale: 1.0,
    damage: 110,
    attackRange: 2.0,
    impactMs: 500,
    attackCooldown: 1.2,
    aggroRange: 7.5,
    leashRange: 20,
    unblockable: false,
    goldReward: 4000, // npc_buffalo_plains.object killGoldReward = 4000
    xpReward: 160,
    respawnTime: 10,
  },
  mudent: {
    id: 'mudent',
    objectKey: 'npc_mudent',
    name: 'Mudent',
    hp: 1000, // npc_mudent.object fullHealth = 1000
    sbSpeed: 1.0,
    speed: navGroundSpeedMps(1.0),
    radius: 0.75,
    scale: 1.45,
    drxScale: 1.0,
    damage: 150,
    attackRange: 2.2,
    impactMs: 650,
    attackCooldown: 1.6,
    aggroRange: 8.0,
    leashRange: 18,
    unblockable: false,
    goldReward: 4000, // npc_mudent.object killGoldReward = 4000
    xpReward: 180,
    respawnTime: 10,
  },
  zizard: {
    id: 'zizard',
    objectKey: 'npc_zizard',
    name: 'Zizard',
    hp: 125, // npc_zizard.object fullHealth = 125
    sbSpeed: 2.5,
    speed: navGroundSpeedMps(2.5),
    radius: 0.35,
    scale: 0.75,
    drxScale: 1.0,
    damage: 35,
    attackRange: 1.5,
    impactMs: 400,
    attackCooldown: 1.0,
    aggroRange: 6.5,
    leashRange: 16,
    unblockable: false,
    goldReward: 400, // npc_zizard.object killGoldReward = 400
    xpReward: 45,
    respawnTime: 10,
  },
};

export const TECH_UPGRADES = [
  {
    id: 'hq_tier',
    name: 'Advance HQ Tier',
    gold: 0,
    redstone: 750, // Tier II = 750R (human_stronghold2 / beast_lair2), Tier III = 1500R (scaled 2x in purchaseTech!)
    tierCostsRedstone: [750, 1500],
    tierCostsGold: [0, 0],
    maxLevel: 3,
    desc: 'Upgrades Stronghold/Lair to Tier II (750R -> 38,000 HP) & Tier III (1,500R -> 50,000 HP)!',
  },
  {
    id: 'melee_tech',
    name: 'Advanced Melee Weapons',
    gold: 0,
    redstone: 400,
    maxLevel: 2,
    desc: '+20% Melee & Interrupt damage per level.',
  },
  {
    id: 'ranged_tech',
    name: 'Magnetic / Elemental Mastery',
    gold: 0,
    redstone: 400,
    maxLevel: 2,
    desc: '+20% Ranged & Elemental damage per level.',
  },
  {
    id: 'armor_tech',
    name: 'Plate Armor / Carapace',
    gold: 0,
    redstone: 350,
    maxLevel: 2,
    desc: '+18% Max Health across all warriors.',
  },
];

export const COMMANDER_POWERS = [
  {
    id: 'heal',
    key: 'Q',
    name: 'Sanctuary Mending',
    mana: 28,
    radius: 17,
    color: [0.25, 0.98, 0.58],
    desc: 'Restores 155 HP to all friendly warriors inside target circle.',
  },
  {
    id: 'fury',
    key: 'W',
    name: 'Electrify / Bloodlust',
    mana: 38,
    radius: 17,
    duration: 10,
    damageMult: 3.0, // Official electrify.state damageMult = 3.0 (duration 10000ms)
    color: [1.0, 0.32, 0.18],
    desc: '3.0x Melee & Ranged damage amplification for 10s (electrify.state).',
  },
  {
    id: 'swift',
    key: 'E',
    name: 'Adrenaline Rush',
    mana: 26,
    radius: 18,
    duration: 10,
    speedMult: 2.0, // Official adrenaline.state speedMult = 2.0 (duration 10000ms)
    color: [0.35, 0.88, 1.0],
    desc: '2.0x movement speed & instant Stamina restoration for 10s (adrenaline.state).',
  },
  {
    id: 'rally',
    key: 'R',
    name: 'Officer Beacon',
    mana: 12,
    radius: 15,
    duration: 24,
    color: [1.0, 0.82, 0.24],
    desc: 'Projects a 3D tactical beacon directing allied squads to assault or defend.',
  },
];

// Official Savage DRX Extra Playable Unit Specs (e.g. beast_medic Shaman, separate from 5-card Armory strip)
export const OFFICIAL_EXTRA_UNIT_DEFS = {
  beast_medic: {
    id: 'shaman',
    objectKey: 'beast_medic',
    name: 'Shaman',
    faction: 'beast',
    hp: 250,
    cost: 1500,
    stoneCost: 300,
    sbSpeed: 1.75,
    maxMana: 100,
    manaRegenRate: 85,
    manaRegenAmount: 1,
    defaultWeapon: 'spore_heal',
    meleeObjectKey: 'beast_medic_melee',
  },
};

// Official Savage DRX Melee Weapon Specs from savage0.s2z (script/standard/objects/*_melee.object)
export const MELEE_WEAPON_DEFS = {
  human_worker_melee: { damage: 45, manaCost: 0, noBlock: false, isSiege: false },
  human_medic_melee: { damage: 100, manaCost: 0, noBlock: false, isSiege: false },
  human_nomad_melee: { damage: 80, manaCost: 0, noBlock: false, isSiege: false },
  human_savage_melee: { damage: 80, manaCost: 0, noBlock: false, isSiege: false },
  human_legionnaire_melee: { damage: 80, manaCost: 0, noBlock: false, isSiege: false },
  human_mech_melee: { damage: 120, manaCost: 0, noBlock: false, isSiege: true }, // human_mech_melee.object damage = 120
  beast_worker_melee: { damage: 45, manaCost: 0, noBlock: false, isSiege: false },
  beast_medic_melee: { damage: 100, manaCost: 0, noBlock: false, isSiege: false },
  beast_scavenger_melee: { damage: 80, manaCost: 0, noBlock: false, isSiege: false },
  beast_stalker_melee: { damage: 80, manaCost: 0, noBlock: false, isSiege: false },
  beast_predator_melee: { damage: 80, manaCost: 0, noBlock: false, isSiege: false },
  beast_summoner_melee: { damage: 190, manaCost: 60, noBlock: true, isSiege: false },
  beast_behemoth_melee: { damage: 3500, manaCost: 0, noBlock: false, isSiege: true },
  beast_glider_melee: { damage: 80, manaCost: 0, noBlock: false, isSiege: false },
  beast_rabid: { damage: 80, manaCost: 0, noBlock: false, isSiege: false, speedMult: 1.5 },
  beast_poison: { damage: 80, manaCost: 0, noBlock: false, isSiege: false, poisonDps: 8 },
};

// Official Savage DRX Commander & Tech Upgrades from savage0.s2z (*.object objclass=upgrade)
// Official Savage DRX upgrade/commander-power objects (script/standard/objects/*.object, objclass=upgrade).
// `activateCost` = TEAM resources spent per activation, `durationMs` = official `duration`, `researchTimeMs`/`playerCost` as in the object files.
// NOTE: params.json drops repeated keys (activateCost/store/killResourceReward keep only the last pair); values here come from the raw .object files.
export const OFFICIAL_UPGRADES = {
  beast_fire_shield: { faction: 'beast', name: 'Flame Shield', durationMs: 10000, researchTimeMs: 25000, playerCost: 300, activateCost: {fire: 75} },
  beast_recharge: { faction: 'beast', name: 'Replenish', manaRestore: 60, durationMs: 10000, researchTimeMs: 25000, playerCost: 300, activateCost: {strata: 50} },
  beast_guardian_health: { faction: 'beast', name: 'Mana Regeneration Aura', radius: 14, healPerSec: 8, durationMs: 10000, researchTimeMs: 25000, playerCost: 300, activateCost: {} },
  beast_guardian_mana: { faction: 'beast', name: 'Mana Regeneration Aura', radius: 14, manaPerSec: 4, durationMs: 10000, researchTimeMs: 25000, playerCost: 300, activateCost: {} },
  beast_guardian_stamina: { faction: 'beast', name: 'Stamina Regeneration Aura', radius: 14, staminaPerSec: 12, durationMs: 10000, researchTimeMs: 25000, playerCost: 300, activateCost: {} },
  beast_altar_drop_entropy: { faction: 'beast', name: 'Summon Entropy Altar', pool: 'entropy', amount: 100, durationMs: 10000, researchTimeMs: 0, playerCost: 0, activateCost: {stone: 50, entropy: 50} },
  beast_altar_drop_fire: { faction: 'beast', name: 'Summon Fire Altar', pool: 'fire', amount: 100, durationMs: 10000, researchTimeMs: 0, playerCost: 0, activateCost: {stone: 50, fire: 50} },
  beast_altar_drop_strata: { faction: 'beast', name: 'Summon Strata Altar', pool: 'strata', amount: 100, durationMs: 10000, researchTimeMs: 0, playerCost: 0, activateCost: {stone: 50, strata: 50} },
  human_magnetic_shield: { faction: 'human', name: 'Shield', durationMs: 10000, researchTimeMs: 25000, playerCost: 300, activateCost: {magnetic: 75} },
  human_electrify: { faction: 'human', name: 'Electrify', damageMult: 3.0, durationMs: 10000, researchTimeMs: 25000, playerCost: 300, activateCost: {electric: 75} },
  human_adrenaline: { faction: 'human', name: 'Adrenaline', speedMult: 2.0, durationMs: 10000, researchTimeMs: 25000, playerCost: 300, activateCost: {chemical: 75} },
  human_drop_ammo: { faction: 'human', name: 'Ammo Drop', radius: 10, durationMs: 10000, researchTimeMs: 25000, playerCost: 300, activateCost: {gold: 500} },
  human_drop_health: { faction: 'human', name: 'Health Drop', radius: 10, heal: 150, durationMs: 10000, researchTimeMs: 25000, playerCost: 300, activateCost: {gold: 1000} },
  human_cache_drop_chemical: { faction: 'human', name: 'Deploy Chemical Cache', pool: 'chemical', amount: 100, durationMs: 10000, researchTimeMs: 0, playerCost: 0, activateCost: {stone: 50, chemical: 50} },
  human_cache_drop_electric: { faction: 'human', name: 'Deploy Electric Cache', pool: 'electric', amount: 100, durationMs: 10000, researchTimeMs: 0, playerCost: 0, activateCost: {stone: 50, electric: 50} },
  human_cache_drop_magnetic: { faction: 'human', name: 'Deploy Magnetic Cache', pool: 'magnetic', amount: 100, durationMs: 10000, researchTimeMs: 0, playerCost: 0, activateCost: {stone: 50, magnetic: 50} },
  human_ejectvehicle: { faction: 'human', name: 'Eject', ejectsPilot: true, durationMs: 10000, researchTimeMs: 25000, playerCost: 300, activateCost: {} },
};

function fallbackEdenHeight(x, z) {
  const dAlly = Math.hypot(x - 85.45, z - 110.3);
  const dEnemy = Math.hypot(x + 116.1, z + 81.25);
  const baseFlat = smoothstep(18, 38, dAlly) * smoothstep(18, 38, dEnemy);
  const n = (valueNoise2D(x * 0.045 + 50, z * 0.045 + 50) - 0.5) * 3.0;
  const hills = Math.sin(x * 0.028) * Math.cos(z * 0.028) * 4.2 + n;
  const riverCoord = (x + z) * 0.707 + Math.sin((x - z) * 0.025) * 14.0;
  const riverCarve = Math.exp(-(riverCoord * riverCoord) / 145.0) * 2.4;
  return hills * baseFlat - riverCarve;
}

// Official Savage DRX Competitive Maps (Eden2, XR Skirmish, Crossroads)
export const MAPS = {
  eden2: {
    id: 'eden2',
    name: 'Eden2 — Official Newerth River Valley',
    worldHalf: 160,
    hasWater: true,
    waterLevel: -2.15,
    waterColor: [0.09, 0.34, 0.46],
    skyZenith: [0.17, 0.37, 0.69],
    skyHorizon: [0.64, 0.75, 0.88],
    fogColor: [0.58, 0.69, 0.82],
    sunDir: [-0.1625, 0.9537, -0.2530],
    sunColor: [0.94, 0.98, 1.08],
    terLight: {
      ambient: [0.0, 0.0, 0.0],
      light0Color: [1.8333, 1.5333, 0.5333],
      light0Dir: [-0.3007, 0.9537, 0.0],
      light1Color: [0.8433, 0.8833, 1.8731],
      light1Dir: [0.0, 1.0, 0.0],
    },
    terrainTex: './assets/maps/eden2_terrain.png',
    overheadImg: './assets/maps/eden2_overhead.jpg',
    hasOfficialTerrain: false,
    allyBase: { x: 85.45, z: 110.3, yaw: 4.05, scale: 0.98 },
    enemyBase: { x: -116.1, z: -81.25, yaw: 7.05, scale: 0.96 },
    mines: [
      { type: 'gold', x: 79.1, z: 73.3, amount: 100000 },
      { type: 'redstone', x: 61.25, z: 128.25, amount: 12000 },
      { type: 'gold', x: -82.3, z: -86.25, amount: 100000 },
      { type: 'redstone', x: -116.75, z: -49.35, amount: 12000 },
      { type: 'redstone', x: -23.05, z: 36.75, amount: 12000 },
      { type: 'redstone', x: 3.0, z: 113.45, amount: 12000 },
      { type: 'redstone', x: -95.4, z: -6.75, amount: 12000 },
    ],
    npcCamps: [
      // Live Silverback64 eden2 (exp_t3_1..5): 8 monkit, 7 oschore, 16 chiprel = 31 neutral NPCs
      { x: 71.0, z: 62.0, monkitCount: 4, chiprelCount: 3, oschoreCount: 0 },
      { x: -109.0, z: -24.0, monkitCount: 4, chiprelCount: 2, oschoreCount: 0 },
      { x: 50.0, z: 49.0, monkitCount: 0, chiprelCount: 3, oschoreCount: 4 },
      { x: -44.0, z: -62.0, monkitCount: 0, chiprelCount: 2, oschoreCount: 3 },
      { x: -80.0, z: 5.0, monkitCount: 0, chiprelCount: 2, oschoreCount: 0 },
      { x: -34.0, z: 72.0, monkitCount: 0, chiprelCount: 4, oschoreCount: 0 },
    ],
    rawTerrainHeightFn: fallbackEdenHeight,
    heightFn: fallbackEdenHeight,
  },

  xr_skirmish: {
    id: 'xr_skirmish',
    name: 'XR Skirmish — Fortified Stronghold vs Lair + Kongor',
    worldHalf: 160,
    hasWater: true,
    waterLevel: -2.15,
    waterColor: [0.09, 0.34, 0.46],
    skyZenith: [0.17, 0.37, 0.69],
    skyHorizon: [0.64, 0.75, 0.88],
    fogColor: [0.58, 0.69, 0.82],
    sunDir: [-0.1625, 0.9537, -0.2530],
    sunColor: [0.94, 0.98, 1.08],
    terrainTex: './assets/maps/xr_skirmish_terrain.png',
    overheadImg: './assets/maps/xr_skirmish_overhead.jpg',
    hasOfficialTerrain: false,
    allyBase: { x: 85.45, z: 110.3, yaw: 4.05, scale: 0.98 },
    enemyBase: { x: -116.1, z: -81.25, yaw: 7.05, scale: 0.96 },
    mines: [
      { type: 'gold', x: 79.1, z: 73.3, amount: 100000 },
      { type: 'redstone', x: 61.25, z: 128.25, amount: 12000 },
      { type: 'gold', x: -82.3, z: -86.25, amount: 100000 },
      { type: 'redstone', x: -116.75, z: -49.35, amount: 12000 },
    ],
    npcCamps: [
      { x: 71.0, z: 62.0, monkitCount: 3, chiprelCount: 2 },
      { x: -109.0, z: -24.0, monkitCount: 3, chiprelCount: 2 },
    ],
    rawTerrainHeightFn: fallbackEdenHeight,
    heightFn: fallbackEdenHeight,
  },

  crossroads: {
    id: 'crossroads',
    name: 'Crossroads — Official 128x128 Wheatlands & Ruins',
    worldHalf: 320,
    hasWater: false,
    waterLevel: -20.0,
    waterColor: [0.10, 0.34, 0.45],
    skyZenith: [0.19, 0.40, 0.72],
    skyHorizon: [0.74, 0.78, 0.84],
    fogColor: [0.68, 0.72, 0.78],
    sunDir: [0.0094, 0.9998, 0.0147],
    sunColor: [1.02, 0.99, 1.12],
    terLight: {
      ambient: [0.0, 0.0, 0.0],
      light0Color: [1.2013, 0.912, 1.2204],
      light0Dir: [-0.3007, 0.9537, 0.0],
      light1Color: [0.5529, 0.544, 0.56],
      light1Dir: [0.0, 1.0, 0.0],
    },
    terrainTex: './assets/maps/crossroads_terrain.png',
    overheadImg: './assets/maps/crossroads_overhead.jpg',
    hasOfficialTerrain: false,
    allyBase: { x: -195, z: 195, yaw: 0.78, scale: 1.0 },
    enemyBase: { x: 195, z: -195, yaw: -2.35, scale: 1.0 },
    mines: [
      { type: 'gold', x: -160, z: 140, amount: 100000 },
      { type: 'redstone', x: -140, z: 190, amount: 12000 },
      { type: 'gold', x: 160, z: -140, amount: 100000 },
      { type: 'redstone', x: 140, z: -190, amount: 12000 },
      { type: 'gold', x: 0, z: 0, amount: 100000 },
    ],
    npcCamps: [
      { x: -75, z: 60, monkitCount: 3, chiprelCount: 2 },
      { x: 75, z: -60, monkitCount: 3, chiprelCount: 2 },
    ],
    rawTerrainHeightFn(x, z) {
      return (valueNoise2D(x * 0.02 + 20, z * 0.02 + 20) - 0.5) * 4.0;
    },
    heightFn(x, z) {
      return (valueNoise2D(x * 0.02 + 20, z * 0.02 + 20) - 0.5) * 4.0;
    },
  },

  xr_duel_show: {
    id: 'xr_duel_show',
    name: 'XR Duel Show — Official 1v1 Duel Arena',
    worldHalf: 160,
    hasWater: false,
    waterLevel: -20.0,
    waterColor: [0.09, 0.34, 0.46],
    skyZenith: [0.16, 0.34, 0.64],
    skyHorizon: [0.68, 0.76, 0.86],
    fogColor: [0.62, 0.70, 0.80],
    sunColor: [1.0, 0.96, 0.86],
    terrainTex: './assets/maps/xr_duel_show_terrain.png',
    overheadImg: './assets/maps/xr_duel_show_overhead.jpg',
    hasOfficialTerrain: false,
    isDuelArena: true,
    allyBase: { x: -24.0, z: 24.0, yaw: 0.785, scale: 0.98 },
    enemyBase: { x: 24.0, z: -24.0, yaw: -2.356, scale: 0.98 },
    mines: [],
    npcCamps: [],
    rawTerrainHeightFn() {
      return 0.0;
    },
    heightFn() {
      return 0.0;
    },
  },

  normandy: {
    id: 'normandy',
    name: 'Normandy Beachhead — Coastal Assault (battlefront_fixed.s2z)',
    subtitle: 'Coastal Assault & Bunker Ridge (battlefront_fixed.s2z)',
    worldHalf: 160,
    hasWater: true,
    waterLevel: -1.6,
    waterColor: [0.08, 0.32, 0.46],
    skyZenith: [0.20, 0.42, 0.74],
    skyHorizon: [0.68, 0.78, 0.88],
    fogColor: [0.62, 0.72, 0.82],
    sunColor: [1.0, 0.95, 0.86],
    terrainTex: './assets/maps/eden2_terrain.png',
    overheadImg: './assets/maps/eden2_overhead.jpg',
    hasOfficialTerrain: false,
    allyBase: { x: -78, z: 78, yaw: 0.785, scale: 1.0 },
    enemyBase: { x: 78, z: -78, yaw: -2.356, scale: 1.0 },
    mines: [
      { type: 'gold', x: -58, z: 52, amount: 100000 },
      { type: 'redstone', x: -52, z: 86, amount: 12000 },
      { type: 'gold', x: 58, z: -52, amount: 100000 },
      { type: 'redstone', x: 52, z: -86, amount: 12000 },
      { type: 'gold', x: 0, z: 0, amount: 100000 },
    ],
    npcCamps: [
      { x: -34, z: 26, monkitCount: 3, chiprelCount: 2 },
      { x: 34, z: -26, monkitCount: 3, chiprelCount: 2 },
    ],
    rawTerrainHeightFn(x, z) {
      return (valueNoise2D(x * 0.022 + 5, z * 0.022 + 5) - 0.48) * 3.8;
    },
    heightFn(x, z) {
      return (valueNoise2D(x * 0.022 + 5, z * 0.022 + 5) - 0.48) * 3.8;
    },
  },

  endofdays: {
    id: 'endofdays',
    name: 'End of Days Caldera — Volcanic Basalt Canyon (sacrificeledge.s2z)',
    subtitle: 'Volcanic Basalt Canyon (sacrificeledge.s2z)',
    worldHalf: 160,
    hasWater: false,
    waterLevel: -8.0,
    waterColor: [0.35, 0.12, 0.08],
    skyZenith: [0.22, 0.08, 0.12],
    skyHorizon: [0.78, 0.32, 0.20],
    fogColor: [0.58, 0.24, 0.18],
    sunColor: [1.0, 0.55, 0.36],
    terrainTex: './assets/maps/xr_skirmish_terrain.png',
    overheadImg: './assets/maps/xr_skirmish_overhead.jpg',
    hasOfficialTerrain: false,
    allyBase: { x: -82, z: 82, yaw: 0.785, scale: 1.0 },
    enemyBase: { x: 82, z: -82, yaw: -2.356, scale: 1.0 },
    mines: [
      { type: 'gold', x: -62, z: 54, amount: 100000 },
      { type: 'redstone', x: -54, z: 88, amount: 12000 },
      { type: 'gold', x: 62, z: -54, amount: 100000 },
      { type: 'redstone', x: 54, z: -88, amount: 12000 },
      { type: 'redstone', x: 0, z: 0, amount: 12000 },
    ],
    npcCamps: [
      { x: -38, z: 28, monkitCount: 3, chiprelCount: 2 },
      { x: 38, z: -28, monkitCount: 3, chiprelCount: 2 },
    ],
    rawTerrainHeightFn(x, z) {
      return (valueNoise2D(x * 0.025 + 42, z * 0.025 + 42) - 0.5) * 4.5;
    },
    heightFn(x, z) {
      return (valueNoise2D(x * 0.025 + 42, z * 0.025 + 42) - 0.5) * 4.5;
    },
  },

  winter: {
    id: 'winter',
    name: 'Winter Glacier — Alpine Snowfield & Holiday Pack (snowblind.s2z + xmas0.s2z)',
    subtitle: 'Alpine Snowfield & Holiday Pack (snowblind.s2z + xmas0.s2z)',
    isHolidayXmas: true,
    worldHalf: 160,
    hasWater: true,
    waterLevel: -2.2,
    waterColor: [0.22, 0.48, 0.68],
    skyZenith: [0.32, 0.52, 0.78],
    skyHorizon: [0.82, 0.88, 0.96],
    fogColor: [0.78, 0.85, 0.94],
    sunColor: [0.96, 0.98, 1.0],
    terrainTex: './assets/maps/crossroads_terrain.png',
    overheadImg: './assets/maps/crossroads_overhead.jpg',
    hasOfficialTerrain: false,
    allyBase: { x: -80, z: 80, yaw: 0.785, scale: 1.0 },
    enemyBase: { x: 80, z: -80, yaw: -2.356, scale: 1.0 },
    mines: [
      { type: 'gold', x: -60, z: 52, amount: 100000 },
      { type: 'redstone', x: -52, z: 84, amount: 12000 },
      { type: 'gold', x: 60, z: -52, amount: 100000 },
      { type: 'redstone', x: 52, z: -84, amount: 12000 },
      { type: 'gold', x: 0, z: 0, amount: 100000 },
    ],
    npcCamps: [
      { x: -36, z: 24, monkitCount: 3, chiprelCount: 2 },
      { x: 36, z: -24, monkitCount: 3, chiprelCount: 2 },
    ],
    rawTerrainHeightFn(x, z) {
      return (valueNoise2D(x * 0.02 + 88, z * 0.02 + 88) - 0.48) * 3.6;
    },
    heightFn(x, z) {
      return (valueNoise2D(x * 0.02 + 88, z * 0.02 + 88) - 0.48) * 3.6;
    },
  },
};

export const WORLD_ATLAS_30_MAPS = [
  'alpenglow',
  'alpinevalley',
  'battlefront_fixed',
  'benchmark',
  'borderwar',
  'bunker',
  'crossroads',
  'dryhills',
  'eden2',
  'glacierpeak',
  'glacierpoint',
  'losthills',
  'morning_sep',
  'moss',
  'sacrificeledge',
  'savagegrounds1_fixed',
  'snowblind',
  'tropical',
  'tuskanflats',
  'xr_duel_show',
  'xr_duel_tutor2',
  'xr_skirmish',
  'xr_tutorial_b1',
  'xr_tutorial_h1',
  'blank32',
  'blank64',
  'blank96',
  'blank128',
  'blank192',
  'blank256',
];

for (let i = 0; i < WORLD_ATLAS_30_MAPS.length; i++) {
  const mId = WORLD_ATLAS_30_MAPS[i];
  if (MAPS[mId]) continue;
  const isSnow =
    mId === 'snowblind' ||
    mId === 'glacierpeak' ||
    mId === 'glacierpoint' ||
    mId === 'alpenglow' ||
    mId === 'alpinevalley';
  const isVolcanic = mId === 'sacrificeledge' || mId === 'dryhills' || mId === 'tuskanflats';
  const isBlank = mId.startsWith('blank');
  const isDuelOrTutor = mId.startsWith('xr_duel') || mId.startsWith('xr_tutorial');
  const template = isSnow
    ? MAPS.winter
    : isVolcanic
      ? MAPS.endofdays
      : isDuelOrTutor
        ? MAPS.xr_duel_show
        : mId === 'battlefront_fixed'
          ? MAPS.normandy
          : MAPS.eden2;
  const seedOffset = (i + 1) * 17.3;
  const heightGen = isBlank || isDuelOrTutor
    ? () => 0.0
    : (x, z) => (valueNoise2D(x * 0.021 + seedOffset, z * 0.021 + seedOffset) - 0.49) * 3.8;

  MAPS[mId] = {
    ...template,
    sunDir: undefined,
    fogNear: undefined,
    fogFar: undefined,
    id: mId,
    name: `${mId.replace(/_/g, ' ').toUpperCase()} (${mId}.s2z)`,
    subtitle: `Official Archive World (${mId}.s2z)`,
    isHolidayXmas: Boolean(mId === 'snowblind'),
    isSnow,
    hasOfficialTerrain: false,
    mines: template.mines.map((m) => ({ ...m })),
    npcCamps: (template.npcCamps || []).map((c) => ({ ...c })),
    rawTerrainHeightFn: heightGen,
    heightFn: heightGen,
  };
}

// Backwards-compatible alias for tests or bookmarks referencing 'crimson'
MAPS.crimson = MAPS.xr_skirmish;

// Official network state table: STATE_TABLE.list[id - 1] -> state name; STATE_TABLE.defs[name].effect/effectPeriod
export const STATE_TABLE = { list: [], defs: {} };

// Hydrates CVARS, PHYSICS_PARAMS, ECONOMY_PARAMS, XP_TABLES, FACTIONS, WEAPON_DEFS, TACTICAL_ITEMS & NPC_DEFS from /assets/params.json
// Official `alwaysAvailable` loadout objects (units, weapons, melee, items) from params.json; filled by applyOfficialParamsJson.
export const OFFICIAL_ALWAYS_AVAILABLE = new Set();

export function applyOfficialParamsJson(data) {
  if (!data || typeof data !== 'object') return false;

  if (data.objects && typeof data.objects === 'object') {
    OFFICIAL_ALWAYS_AVAILABLE.clear();
    for (const [k, v] of Object.entries(data.objects)) {
      if (v && v.alwaysAvailable && ['unit', 'weapon', 'melee', 'item'].includes(v.objclass)) {
        OFFICIAL_ALWAYS_AVAILABLE.add(String(k).toLowerCase());
      }
    }
  }

  if (Array.isArray(data.stateList)) STATE_TABLE.list = data.stateList.slice();
  if (data.states && typeof data.states === 'object') STATE_TABLE.defs = data.states;

  // 1. Hydrate all p_* / sv_* CVars from params.json
  if (data.cvars && typeof data.cvars === 'object') {
    for (const [k, v] of Object.entries(data.cvars)) {
      CVARS[k] = v;
      const num = typeof v === 'number' ? v : Number(v);
      if (Number.isFinite(num)) {
        if (k === 'p_waterSpeed') {
          PHYSICS_PARAMS.p_waterspeed = num;
        } else if (Object.prototype.hasOwnProperty.call(PHYSICS_PARAMS, k)) {
          PHYSICS_PARAMS[k] = num;
        }
      }
    }
  }

  if (data.physics && typeof data.physics === 'object') {
    for (const [k, v] of Object.entries(data.physics)) {
      if (typeof v === 'number' && Number.isFinite(v)) {
        PHYSICS_PARAMS[k] = v;
      }
    }
  }

  if (data.economy && typeof data.economy === 'object') {
    const ec = data.economy;
    if (typeof ec.sv_startingTeamGold === 'number') ECONOMY_PARAMS.startingTeamGold = ec.sv_startingTeamGold;
    if (typeof ec.sv_startingTeamStone === 'number') ECONOMY_PARAMS.startingTeamStone = ec.sv_startingTeamStone;
    if (typeof ec.sv_clientConnectMoney === 'number') ECONOMY_PARAMS.clientConnectMoney = ec.sv_clientConnectMoney;
    if (typeof ec.sv_maxMoney === 'number') ECONOMY_PARAMS.maxMoney = ec.sv_maxMoney;
    if (typeof ec.sv_buildingInitialHealthPercent === 'number') {
      ECONOMY_PARAMS.buildingInitialHealthPercent = ec.sv_buildingInitialHealthPercent;
    }
    if (typeof ec.sv_repairMult === 'number') ECONOMY_PARAMS.repairMult = ec.sv_repairMult;
    if (typeof ec.sv_mineDepletion === 'number') ECONOMY_PARAMS.mineDepletion = ec.sv_mineDepletion;
    if (typeof ec.sv_respawnNPCInterval === 'number') ECONOMY_PARAMS.respawnNPCIntervalMs = ec.sv_respawnNPCInterval;
    if (typeof ec.sv_officerCommandRadius === 'number') ECONOMY_PARAMS.officerCommandRadiusSb = ec.sv_officerCommandRadius;
    if (typeof ec.goldMineAmount === 'number') ECONOMY_PARAMS.goldMineAmount = ec.goldMineAmount;
    if (typeof ec.redstoneMineAmount === 'number') ECONOMY_PARAMS.redstoneMineAmount = ec.redstoneMineAmount;
    if (typeof ec.redstoneMineSmallAmount === 'number') ECONOMY_PARAMS.redstoneMineSmallAmount = ec.redstoneMineSmallAmount;
  }

  if (data.xpTables && typeof data.xpTables === 'object') {
    if (Array.isArray(data.xpTables.human) && data.xpTables.human.length > 0) {
      XP_TABLES.human = data.xpTables.human;
    }
    if (Array.isArray(data.xpTables.beast) && data.xpTables.beast.length > 0) {
      XP_TABLES.beast = data.xpTables.beast;
    }
  }

  const objs = data.objects && typeof data.objects === 'object' ? data.objects : null;
  if (objs) {
    const hw = objs.human_worker;
    if (hw) {
      if (typeof hw.fullHealth === 'number') ECONOMY_PARAMS.worker.hp = hw.fullHealth;
      if (typeof hw.speed === 'number') {
        ECONOMY_PARAMS.worker.sbSpeed = hw.speed;
        ECONOMY_PARAMS.worker.speed = navGroundSpeedMps(hw.speed);
      }
      if (hw.cost && typeof hw.cost.stone === 'number') ECONOMY_PARAMS.worker.costStone = hw.cost.stone;
      if (hw.cost && typeof hw.cost.gold === 'number') ECONOMY_PARAMS.worker.costGold = hw.cost.gold;
      if (typeof hw.maxPopulation === 'number') ECONOMY_PARAMS.worker.maxPopulation = hw.maxPopulation;
      if (typeof hw.spawnAtStartNum === 'number') ECONOMY_PARAMS.worker.spawnAtStartNum = hw.spawnAtStartNum;
      if (typeof hw.killGoldReward === 'number') ECONOMY_PARAMS.worker.killGoldReward = hw.killGoldReward;
      if (typeof hw.mineRate === 'number') ECONOMY_PARAMS.worker.mineRateStone = hw.mineRate;
      if (hw.mineRateAdv && typeof hw.mineRateAdv.gold === 'number') {
        ECONOMY_PARAMS.worker.mineRateGold = hw.mineRateAdv.gold;
      }
      if (hw.maxCarry && typeof hw.maxCarry.stone === 'number') {
        ECONOMY_PARAMS.worker.carryCapStone = hw.maxCarry.stone;
      }
      if (hw.maxCarry && typeof hw.maxCarry.gold === 'number') {
        ECONOMY_PARAMS.worker.carryCapGold = hw.maxCarry.gold;
      }
      if (typeof hw.buildRate === 'number') ECONOMY_PARAMS.worker.buildRateMs = hw.buildRate;
      if (typeof hw.repairRate === 'number') ECONOMY_PARAMS.worker.repairRate = hw.repairRate;
      if (hw.moves && hw.moves.melee_1 && typeof hw.moves.melee_1.time === 'number') {
        ECONOMY_PARAMS.worker.mineSwingTime = Number((hw.moves.melee_1.time / 1000).toFixed(4));
      }
    }

    const msPerPt = PHYSICS_PARAMS.staminaMsPerPoint || 50;
    const sb2m = PHYSICS_PARAMS.sbToMeters || 0.05;
    const pickRangeVal = (v, idx = 1) => {
      if (Array.isArray(v)) return typeof v[idx] === 'number' ? v[idx] : v[0];
      return typeof v === 'number' ? v : null;
    };

    // Hydrate all WEAPON_DEFS from params.json["objects"] (keeping explicit REQ-073 summonObj marker)
    const summonObj = objs.beast_summoner_weapon;
    if (summonObj && WEAPON_DEFS.summon) {
      if (typeof summonObj.damage === 'number' && summonObj.damage > 0) WEAPON_DEFS.summon.damage = summonObj.damage;
      const sv = Array.isArray(summonObj.velocity) ? summonObj.velocity[0] : summonObj.velocity;
      if (typeof sv === 'number' && sv > 0) WEAPON_DEFS.summon.speed = Number((sv * sb2m).toFixed(2));
      if (typeof summonObj.refreshTime === 'number' && summonObj.refreshTime > 0) {
        WEAPON_DEFS.summon.cooldown = Number((summonObj.refreshTime / 1000).toFixed(3));
      }
      if (typeof summonObj.gravity === 'number') WEAPON_DEFS.summon.gravity = summonObj.gravity;
      if (typeof summonObj.unitpierce === 'number') WEAPON_DEFS.summon.unitPierce = summonObj.unitpierce;
      if (typeof summonObj.bldpierce === 'number') WEAPON_DEFS.summon.bldPierce = summonObj.bldpierce;
      if (typeof summonObj.siegepierce === 'number') WEAPON_DEFS.summon.siegePierce = summonObj.siegepierce;
      if (typeof summonObj.manaCost === 'number') WEAPON_DEFS.summon.manaCost = summonObj.manaCost;
      if (typeof summonObj.bounce === 'number') WEAPON_DEFS.summon.bounce = summonObj.bounce;
    }

    for (const [wId, wDef] of Object.entries(WEAPON_DEFS)) {
      if (!wDef || !wDef.objectKey) continue;
      const o = objs[wDef.objectKey];
      if (!o) continue;
      if (typeof o.refreshTime === 'number' && o.refreshTime > 0) {
        wDef.cooldown = Number((o.refreshTime / 1000).toFixed(3));
      }
      if (typeof o.ammoStart === 'number' && o.ammoStart > 0) wDef.ammoStart = o.ammoStart;
      if (typeof o.ammoMax === 'number' && o.ammoMax > 0) wDef.maxAmmo = o.ammoMax;
      if (typeof o.manaCost === 'number') wDef.manaCost = o.manaCost;
      if (typeof o.unitpierce === 'number') wDef.unitPierce = o.unitpierce;
      if (typeof o.bldpierce === 'number') wDef.bldPierce = o.bldpierce;
      if (typeof o.siegepierce === 'number') wDef.siegePierce = o.siegepierce;
      if (typeof o.speedPenalty === 'number' && o.speedPenalty > 0) wDef.speedPenalty = o.speedPenalty;
      if (typeof o.chargeTime === 'number') wDef.chargeTimeMs = o.chargeTime;
      if (typeof o.spinupTime === 'number') wDef.spinupTimeMs = o.spinupTime;
      if (typeof o.accuracy === 'number' && o.accuracy > 0) wDef.accuracy = o.accuracy;
      if (Array.isArray(o.chargeFlags)) wDef.chargeFlags = o.chargeFlags.slice();
      if (Array.isArray(o.heatFlags) && o.heatFlags.length > 0) wDef.heatFlags = o.heatFlags.slice();
      if (typeof o.bounce === 'number') wDef.bounce = o.bounce;
      // Official purchase prices (loadout gold `playerCost`, commander research `cost.stone`). Only for true weapon-class objects;
      // playerCost -1 means not player-purchasable, so keep our value there.
      if (o.objclass === 'weapon') {
        if (typeof o.playerCost === 'number' && o.playerCost >= 0) wDef.cost = o.playerCost;
        if (o.cost && typeof o.cost.stone === 'number') wDef.stoneCost = o.cost.stone;
      }
      const fuseMs = pickRangeVal(o.fuseTime, 1);
      if (typeof fuseMs === 'number' && fuseMs > 0) wDef.fuseSeconds = Number((fuseMs / 1000).toFixed(3));
      const pCount = pickRangeVal(o.count, 1);
      if (typeof pCount === 'number' && pCount > 1) wDef.pellets = Math.round(pCount);
      // Official game64.so projectile gravity: objData.gravity * 400.0 * worldScale(0.05) = o.gravity * 20.0 m/s^2
      if (typeof o.gravity === 'number' && o.gravity >= 0) {
        wDef.gravity = Number((o.gravity * 20.0).toFixed(2));
      }
      if (typeof o.twangAmount === 'number') wDef.twangAmount = o.twangAmount;
      if (typeof o.twangTime === 'number') wDef.twangTime = o.twangTime;
      if (typeof o.minfov === 'number' && o.minfov > 0 && o.minfov < 90) wDef.minFov = o.minfov;
      if (typeof o.continuous === 'number') wDef.isContinuous = o.continuous === 1;
      if (typeof o.overheatTime === 'number' && o.overheatTime >= 0) wDef.overheatTimeMs = o.overheatTime;
      if (typeof o.hitWorld === 'string' && o.hitWorld) wDef.hitWorld = o.hitWorld;
      if (typeof o.hitBlock === 'string' && o.hitBlock) wDef.hitBlock = o.hitBlock;
      const wRadMax = pickRangeVal(o.radius, 1);
      if (typeof wRadMax === 'number' && wRadMax >= 0) {
        const radM = Number((wRadMax * 0.05).toFixed(2));
        const hasBlastCharge =
          Array.isArray(wDef.chargeFlags) &&
          (wDef.chargeFlags.includes('blastradius') || wDef.chargeFlags.includes('+blastradius'));
        if (hasBlastCharge && radM > 0) {
          wDef.minSplash = radM;
          wDef.splash = Math.max(wDef.splash || 0, Number((radM * 2.15).toFixed(2)));
        } else {
          wDef.splash = radM;
        }
      }
      if (typeof o.accuracy === 'number' && o.accuracy > 0 && o.accuracy <= 1) {
        wDef.accuracy = o.accuracy;
      }
      if (o.overheatTime === 0 && (!Array.isArray(o.heatFlags) || !o.heatFlags.some((f) => f === '+accuracy' || f === 'accuracy'))) {
        wDef.heatPerShot = 0;
      }
      if (Array.isArray(o.damageFlags)) {
        wDef.damageFlags = o.damageFlags.slice();
      }
      if (wId === 'scepter_heal' || wId === 'spore_heal') {
        if (typeof o.damage === 'number') wDef.damage = o.damage;
      }
      if (o.wpFiringSound) wDef.wpFiringSound = o.wpFiringSound;
      if (o.wpChargeSound) wDef.wpChargeSound = o.wpChargeSound;
      if (o.projectileSound) wDef.projectileSound = o.projectileSound;
      if (o.builder1) wDef.builder1 = o.builder1;
      if (o.builder2) wDef.builder2 = o.builder2;
      if (o.requirement1) wDef.requirement1 = o.requirement1;
      if (o.requirement2) wDef.requirement2 = o.requirement2;
      if (typeof o.needBasePoints === 'number' && o.needBasePoints > 0) {
        wDef.needBasePoints = o.needBasePoints;
        wDef.minTier = o.needBasePoints;
      }
      if (typeof o.alwaysAvailable === 'number') wDef.alwaysAvailable = o.alwaysAvailable === 1;
    }

    // Hydrate all TACTICAL_ITEMS from params.json["objects"]
    for (const [itemId, itemDef] of Object.entries(TACTICAL_ITEMS)) {
      if (!itemDef || !itemDef.objectKey) continue;
      const o = objs[itemDef.objectKey];
      if (!o) continue;
      if (typeof o.ammoMax === 'number' && o.ammoMax < 0 && o.useWeaponFire === 0) {
        itemDef.isPassive = true;
        itemDef.maxCharges = 0;
        itemDef.cooldown = 0;
      } else if (typeof o.ammoMax === 'number' && o.ammoMax > 0) {
        itemDef.maxCharges = o.ammoMax;
      }
      if (typeof o.useWeaponFire === 'number') {
        itemDef.useWeaponFire = o.useWeaponFire;
        if (o.useWeaponFire === 1) itemDef.isThrown = true;
      }
      if (typeof o.chargeTime === 'number' && o.chargeTime > 0) itemDef.chargeTimeMs = o.chargeTime;
      if (typeof o.spinupTime === 'number' && o.spinupTime > 0) itemDef.spinupTimeMs = o.spinupTime;
      const velMax = pickRangeVal(o.velocity, 1);
      if (typeof velMax === 'number' && velMax > 0) itemDef.velocity = Number((velMax * 0.05).toFixed(2));
      const vVelMax = pickRangeVal(o.vertVelocity, 1);
      if (typeof vVelMax === 'number' && vVelMax > 0) itemDef.vertVelocity = Number((vVelMax * 0.05).toFixed(2));
      if (typeof o.minVelocity === 'number' && o.minVelocity >= 0) itemDef.minVelocity = Number((o.minVelocity * 0.05).toFixed(2));
      if (typeof o.maxVelocity === 'number' && o.maxVelocity > 0) itemDef.maxVelocity = Number((o.maxVelocity * 0.05).toFixed(2));
      if (typeof o.bounce === 'number' && o.bounce >= 0) itemDef.bounce = o.bounce;
      if (typeof o.hitWorld === 'string' && o.hitWorld) itemDef.hitWorld = o.hitWorld;
      if (typeof o.hitBuilding === 'string' && o.hitBuilding) itemDef.hitBuilding = o.hitBuilding;
      if (typeof o.hitUnit === 'string' && o.hitUnit) itemDef.hitUnit = o.hitUnit;
      const radMax = pickRangeVal(o.radius, 1);
      if (typeof radMax === 'number' && radMax > 0) itemDef.radius = Number((radMax * 0.05).toFixed(2));
      if (typeof o.gravity === 'number' && o.gravity >= 0 && itemDef.isThrown) {
        itemDef.gravity = Number((o.gravity * 20.0).toFixed(2));
      }
      if (typeof o.refreshTime === 'number' && o.refreshTime > 0 && !itemDef.isPassive) {
        itemDef.refreshSec = Number((o.refreshTime / 1000).toFixed(3));
      }
      // Official item prices: loadout gold `playerCost` (-1 = not purchasable, keep local) + commander research `cost.stone`
      if (typeof o.playerCost === 'number' && o.playerCost >= 0) itemDef.cost = o.playerCost;
      if (o.cost && typeof o.cost.stone === 'number') itemDef.stoneCost = o.cost.stone;
      if (typeof o.maxDeployment === 'number') itemDef.maxDeployment = o.maxDeployment;
      if (typeof o.fullHealth === 'number' && o.fullHealth > 0) {
        itemDef.hp = o.fullHealth;
        itemDef.maxHp = o.fullHealth;
      }
      const fuseMs = pickRangeVal(o.fuseTime, 1);
      if (typeof fuseMs === 'number' && fuseMs > 0) {
        itemDef.fuseSeconds = Number((fuseMs / 1000).toFixed(3));
      }
      const dmgMax = pickRangeVal(o.damage, 1);
      if (typeof dmgMax === 'number' && dmgMax === 0) {
        itemDef.unitDamage = 0;
        itemDef.bldgDamage = 0;
      } else if (typeof dmgMax === 'number' && dmgMax > 0) {
        if (typeof o.unitpierce === 'number' && o.unitpierce > 0 && itemId !== 'democharge') {
          itemDef.unitDamage = Math.round(dmgMax * o.unitpierce);
        }
        if (typeof o.bldpierce === 'number' && o.bldpierce > 0) {
          itemDef.bldgDamage = Math.round(dmgMax * o.bldpierce);
        }
      }
      if (typeof o.isVolatile === 'number') itemDef.isVolatile = o.isVolatile === 1;
      if (typeof o.meleeOnlyVulnerable === 'number') itemDef.meleeOnlyVulnerable = o.meleeOnlyVulnerable === 1;
      if (typeof o.delayPeriod === 'number' && o.delayPeriod >= 0) {
        itemDef.armDelaySec = Number((o.delayPeriod / 1000).toFixed(3));
      }
      if (typeof o.revealHidden === 'number' && o.revealHidden > 0) {
        itemDef.visionRadius = Number((o.revealHidden * 0.05).toFixed(2));
      }
      if (o.useImpactSound) itemDef.useImpactSound = o.useImpactSound;
      if (o.builder1) itemDef.builder1 = o.builder1;
      if (o.builder2) itemDef.builder2 = o.builder2;
      if (o.requirement1) itemDef.requirement1 = o.requirement1;
      if (o.requirement2) itemDef.requirement2 = o.requirement2;
      if (typeof o.needBasePoints === 'number' && o.needBasePoints > 0) {
        itemDef.needBasePoints = o.needBasePoints;
        itemDef.minTier = o.needBasePoints;
      }
      if (typeof o.alwaysAvailable === 'number') itemDef.alwaysAvailable = o.alwaysAvailable === 1;
    }

    // Hydrate all FACTIONS.*.units (jumpHeight, turnRate, moves, bmin/bmax, footstepType, voiceMenu, mana)
    for (const fac of [FACTIONS.human, FACTIONS.beast]) {
      for (const u of fac.units) {
        const o = u.objectKey ? objs[u.objectKey] : null;
        if (!o) continue;
        if (typeof o.fullHealth === 'number' && o.fullHealth > 0) u.hp = o.fullHealth;
        if (typeof o.speed === 'number' && o.speed > 0) {
          u.sbSpeed = o.speed;
          u.speed = unitGroundSpeedMps(o.speed);
        }
        if (typeof o.jumpHeight === 'number') u.jumpHeight = o.jumpHeight;
        if (typeof o.turnRate === 'number' && o.turnRate > 0) u.turnRate = o.turnRate;
        if (typeof o.maxMana === 'number') u.maxMana = o.maxMana;
        if (typeof o.manaRegenRate === 'number') u.manaRegenRate = o.manaRegenRate;
        if (typeof o.manaRegenAmount === 'number') u.manaRegenAmount = o.manaRegenAmount;
        if (o.footstepType) u.footstepType = o.footstepType;
        if (o.voiceMenu) u.voiceMenu = o.voiceMenu;
        if (o.walkFwdSound) u.walkFwdSound = o.walkFwdSound;
        if (typeof o.playerCost === 'number' && o.playerCost >= 0) u.cost = o.playerCost;
        if (o.cost && typeof o.cost.stone === 'number') u.stoneCost = o.cost.stone;
        if (typeof o.killGoldReward === 'number') u.killGoldReward = o.killGoldReward;
        if (typeof o.maxStamina === 'number') {
          u.maxStaminaMs = o.maxStamina;
          u.maxStamina = Math.round(o.maxStamina / msPerPt);
        }
        if (typeof o.staminaRegenRate === 'number') u.staminaRegenRate = o.staminaRegenRate;
        if (typeof o.unitpierce === 'number' && !u.isSiege) u.unitPierce = o.unitpierce;
        if (typeof o.bldpierce === 'number' && !u.isSiege) u.bldPierce = o.bldpierce;
        if (typeof o.siegepierce === 'number' && !u.isSiege) u.siegePierce = o.siegepierce;
        if (typeof o.mineRate === 'number') u.mineRate = o.mineRate;
        if (o.maxCarry && typeof o.maxCarry.stone === 'number') u.maxCarry = o.maxCarry.stone;
        if (typeof o.buildRate === 'number' && !u.isSiege) u.buildRateMs = o.buildRate;
        if (typeof o.repairRate === 'number' && !u.isSiege) u.repairRate = o.repairRate;
        if (o.builder1) u.builder1 = o.builder1;
        if (o.builder2) u.builder2 = o.builder2;
        if (o.requirement1) u.requirement1 = o.requirement1;
        if (o.requirement2) u.requirement2 = o.requirement2;
        if (typeof o.needBasePoints === 'number' && o.needBasePoints > 0) {
          u.needBasePoints = o.needBasePoints;
          u.minTier = o.needBasePoints;
        }
        if (typeof o.alwaysAvailable === 'number') u.alwaysAvailable = o.alwaysAvailable === 1;
        if (o.moves && u.melee) {
          const pickMove = (mv) => (mv && Number(mv.time) > 0 ? mv : null);
          const m1 = pickMove(o.moves.melee_1) || pickMove(o.moves.alt_melee_1);
          if (m1) {
            if (typeof m1.range === 'number' && m1.range > 0) {
              u.melee.range = Number((m1.range * sb2m).toFixed(2));
            }
            if (Array.isArray(m1.impact) && m1.impact.length >= 2 && m1.impact[1] > 0) {
              u.melee.impactStartMs = m1.impact[0];
              u.melee.impactEndMs = m1.impact[1];
            }
            if (typeof m1.blockStunTime === 'number' && m1.blockStunTime > 0) {
              u.melee.blockStunMs = m1.blockStunTime;
            }
          }
          u.officialMoves = o.moves;
        }
        if (
          typeof o.bmax_x === 'number' && o.bmax_x > 0 &&
          typeof o.bmax_y === 'number' && o.bmax_y > 0 &&
          typeof o.bmax_z === 'number' && o.bmax_z > 0
        ) {
          const hx = Number((o.bmax_x * sb2m).toFixed(3));
          const hz = Number((o.bmax_y * sb2m).toFixed(3));
          const minY = Number(((o.bmin_z || 0) * sb2m).toFixed(3));
          const maxY = Number((o.bmax_z * sb2m).toFixed(3));
          UNIT_HITBOX_SPECS[u.id] = {
            halfX: hx,
            halfZ: hz,
            minY,
            maxY,
            headMinY: Number((maxY * 0.76).toFixed(3)),
          };
        }
      }

      for (const b of fac.buildings) {
        const o = b.objectKey ? objs[b.objectKey] : null;
        if (!o) continue;
        if (typeof o.fullHealth === 'number' && o.fullHealth > 0) b.hp = o.fullHealth;
        if (o.cost && typeof o.cost.stone === 'number') b.redstone = o.cost.stone;
        if (o.cost && typeof o.cost.gold === 'number') b.gold = o.cost.gold;
        if (typeof o.researchTime === 'number' && o.researchTime > 0) {
          b.buildTimeMs = o.researchTime;
          b.buildTime = Math.round(o.researchTime / 1000);
        }
        if (typeof o.needBasePoints === 'number' && o.needBasePoints >= 1) {
          b.minTier = Math.max(b.minTier || 1, o.needBasePoints);
        }
        if (b.isTower && typeof o.scanRange === 'number' && o.scanRange > 0) {
          b.attackRange = Number((o.scanRange * sb2m).toFixed(2));
        }
        if (b.isTower && typeof o.refreshTime === 'number' && o.refreshTime > 0) {
          b.attackCooldown = Number((o.refreshTime / 1000).toFixed(3));
        }
        if (b.isTower && o.weapon && objs[o.weapon]) {
          const tw = objs[o.weapon];
          if (typeof tw.damage === 'number' && tw.damage > 0) {
            const up = typeof tw.unitpierce === 'number' ? tw.unitpierce : 1.0;
            b.attackDamage = Math.round(tw.damage * up);
          }
        }
        if (o.selectionSound) b.selectionSound = o.selectionSound;
        if (o.constructionSound) b.constructionSound = o.constructionSound;
        if (o.idleSound) b.idleSound = o.idleSound;
      }
    }

    for (const [npcId, npc] of Object.entries(NPC_DEFS)) {
      const o = npc.objectKey ? objs[npc.objectKey] : null;
      if (!o) continue;
      if (typeof o.fullHealth === 'number' && o.fullHealth > 0) npc.hp = o.fullHealth;
      if (typeof o.speed === 'number' && o.speed > 0) {
        npc.sbSpeed = o.speed;
        npc.speed = navGroundSpeedMps(o.speed);
      }
      if (typeof o.killGoldReward === 'number') npc.goldReward = o.killGoldReward;
      // Real-game NPC respawn = object `respawnTime` (measured in official demos: monkit 7.0s, oschore 7.1s, chiprel 10.3s; NOT the 40s sv_respawnNPCInterval)
      if (typeof o.respawnTime === 'number' && o.respawnTime > 0) npc.respawnTime = Number((o.respawnTime / 1000).toFixed(3));
      if (typeof o.jumpHeight === 'number') npc.jumpHeight = o.jumpHeight;
      if (o.footstepType) npc.footstepType = o.footstepType;
      const aggRangeMax = pickRangeVal(o.aggressionRange, 1);
      if (typeof aggRangeMax === 'number' && aggRangeMax >= 0) {
        npc.aggroRange = Number((aggRangeMax * sb2m).toFixed(2));
      }
      if (typeof o.attackMeleeChance === 'number') npc.attackMeleeChance = o.attackMeleeChance;
      if (typeof o.attackMissileChance === 'number') npc.attackMissileChance = o.attackMissileChance;
      if (typeof o.fleeChance === 'number') npc.fleeChance = o.fleeChance;
      if (typeof o.fleeThreshhold === 'number') npc.fleeThreshhold = o.fleeThreshhold;
      if (Array.isArray(o.packSize) && o.packSize.length > 0) {
        npc.packSize = Number(o.packSize[o.packSize.length - 1]) || 0;
      } else if (typeof o.packSize === 'number') {
        npc.packSize = o.packSize;
      }
      if (typeof o.packRange === 'number') npc.packRange = Number((o.packRange * sb2m).toFixed(2));
      if (typeof o.forceInventory0 === 'string' && o.forceInventory0) npc.forceInventory0 = o.forceInventory0;
      if (typeof o.forceInventory1 === 'string' && o.forceInventory1) npc.forceInventory1 = o.forceInventory1;
      if (o.moves && o.moves.melee_1) {
        if (typeof o.moves.melee_1.damage === 'number' && o.moves.melee_1.damage >= 0) {
          npc.damage = o.moves.melee_1.damage;
        }
        if (typeof o.moves.melee_1.time === 'number' && o.moves.melee_1.time > 0) {
          npc.attackCooldown = Number((o.moves.melee_1.time / 1000).toFixed(4));
        }
        if (typeof o.moves.melee_1.range === 'number' && o.moves.melee_1.range > 0) {
          npc.attackRange = Number((o.moves.melee_1.range * sb2m).toFixed(2));
        }
        if (Array.isArray(o.moves.melee_1.impact) && o.moves.melee_1.impact.length >= 1) {
          npc.impactMs = o.moves.melee_1.impact[0];
        }
      }
      if (
        typeof o.bmax_x === 'number' && o.bmax_x > 0 &&
        typeof o.bmax_y === 'number' && o.bmax_y > 0 &&
        typeof o.bmax_z === 'number' && o.bmax_z > 0
      ) {
        const hx = Number((o.bmax_x * sb2m).toFixed(3));
        const hz = Number((o.bmax_y * sb2m).toFixed(3));
        const minY = Number(((o.bmin_z || 0) * sb2m).toFixed(3));
        const maxY = Number((o.bmax_z * sb2m).toFixed(3));
        UNIT_HITBOX_SPECS[npcId] = {
          halfX: hx,
          halfZ: hz,
          minY,
          maxY,
          headMinY: Number((maxY * 0.76).toFixed(3)),
        };
      }
    }
  }

  return true;
}

// Precomputes trig & curve/grid tables for O(1) walkable prop height sampling
// (rope_bridge02, stone_bridge, moss_bridge, stairs, mossrock_flat).
const STONE_BRIDGE_PROFILE = [3.25, 3.58, 3.9, 4.24, 4.6, 4.87, 5.0, 4.93, 4.7, 4.34, 4.0, 3.67, 3.35];
const MOSS_BRIDGE_PROFILE = [3.09, 2.3, 1.61, 0.98, 0.49, 0.14, -0.12, -0.18, -0.21, 0.03, 0.27, 0.89, 1.51, 2.52, 3.62];

function _sampleProfile1D(vals, t) {
  const ct = Math.max(0, Math.min(1, t)) * (vals.length - 1);
  const i0 = Math.floor(ct);
  const i1 = Math.min(vals.length - 1, i0 + 1);
  const f = ct - i0;
  return vals[i0] * (1 - f) + vals[i1] * f;
}

export function createWalkSurfaceSampler(walkSurfaces = [], rawHeight = () => 0, walkSurfaceTemplates = {}) {
  const list = Array.isArray(walkSurfaces) ? walkSurfaces : [];
  const tpls = walkSurfaceTemplates && typeof walkSurfaceTemplates === 'object' ? walkSurfaceTemplates : {};
  const parametricKinds = new Set(['rope_bridge02', 'stone_bridge', 'moss_bridge', 'ladder2', 'ladder']);

  const preparedSurfaces = list
    .map((ws) => {
      const tpl = tpls[ws.kind];
      const hasTpl = tpl && Array.isArray(tpl.heights);
      if (!hasTpl && !parametricKinds.has(ws.kind)) return null;
      const sc = Math.max(0.1, Number(ws.scale) || 1.0);
      const yaw = Number(ws.yaw) || 0;
      return {
        kind: ws.kind,
        x: Number(ws.x) || 0,
        y: Number(ws.y) || 0,
        z: Number(ws.z) || 0,
        yaw,
        cosYaw: Math.cos(yaw),
        sinYaw: Math.sin(yaw),
        scale: sc,
        ox: hasTpl ? (Number(tpl.ox) || 0) : 0,
        oz: hasTpl ? (Number(tpl.oz) || 0) : 0,
        cell: hasTpl ? (Number(tpl.cell) || 0.55) : 0.55,
        cols: hasTpl ? (Number(tpl.cols) || 1) : 0,
        rows: hasTpl ? (Number(tpl.rows) || 1) : 0,
        heights: hasTpl ? tpl.heights : null,
      };
    })
    .filter(Boolean);

  const sampleTemplateLocalY = (ps, lx, lz) => {
    if (!ps.heights || ps.cols < 1 || ps.rows < 1) return null;
    const fc = (lx - ps.ox) / ps.cell;
    const fr = (lz - ps.oz) / ps.cell;
    if (fc < -0.5 || fr < -0.5 || fc > ps.cols - 0.5 || fr > ps.rows - 0.5) return null;
    const c0 = Math.max(0, Math.min(ps.cols - 1, Math.floor(fc)));
    const r0 = Math.max(0, Math.min(ps.rows - 1, Math.floor(fr)));
    const c1 = Math.min(ps.cols - 1, c0 + 1);
    const r1 = Math.min(ps.rows - 1, r0 + 1);
    const tc = Math.max(0, Math.min(1, fc - c0));
    const tr = Math.max(0, Math.min(1, fr - r0));
    const v00 = ps.heights[r0 * ps.cols + c0];
    const v10 = ps.heights[r0 * ps.cols + c1];
    const v01 = ps.heights[r1 * ps.cols + c0];
    const v11 = ps.heights[r1 * ps.cols + c1];
    let sum = 0;
    let wsum = 0;
    if (typeof v00 === 'number') { const w = (1 - tc) * (1 - tr); sum += v00 * w; wsum += w; }
    if (typeof v10 === 'number') { const w = tc * (1 - tr); sum += v10 * w; wsum += w; }
    if (typeof v01 === 'number') { const w = (1 - tc) * tr; sum += v01 * w; wsum += w; }
    if (typeof v11 === 'number') { const w = tc * tr; sum += v11 * w; wsum += w; }
    if (wsum < 0.15) return null;
    return sum / wsum;
  };

  return (wx, wz, ryVal = null, entY = null) => {
    const ry = ryVal === null ? rawHeight(wx, wz) : ryVal;
    let best = null;
    const canStandOn = (surfY) => {
      if (entY === null || entY === undefined || !Number.isFinite(entY)) return true;
      // Prevent under-bridge teleporting: only snap onto overhead bridge/stair decks if within step-up height
      return entY >= surfY - 1.45;
    };
    for (let i = 0; i < preparedSurfaces.length; i++) {
      const ps = preparedSurfaces[i];
      const dx = (wx - ps.x) / ps.scale;
      const dz = (wz - ps.z) / ps.scale;
      // Inverse of Mat4.fromTranslationRotationScale(tx, ty, tz, yaw, 0, 0, s, s, s)
      const lx = dx * ps.cosYaw - dz * ps.sinYaw;
      const lz = dx * ps.sinYaw + dz * ps.cosYaw;

      if (ps.kind === 'rope_bridge02') {
        if (Math.abs(lx) <= 2.15 && Math.abs(lz) <= 20.4) {
          const clampedLz = Math.max(-17.4, Math.min(17.8, lz));
          const clampedLx = Math.max(-1.65, Math.min(1.55, lx));
          const ly = sampleTemplateLocalY(ps, clampedLx, clampedLz);
          const fallbackLy = 0.72 * Math.pow(clampedLz / 17.6, 2) - 1.02 * (1 - Math.pow(clampedLz / 17.6, 2));
          const deckWorldY = ps.y + ps.scale * (ly !== null ? ly : fallbackLy);
          const rampT = Math.max(0, Math.min(1, (Math.abs(lz) - 16.8) / 3.6));
          const blendedY = deckWorldY * (1 - rampT) + ry * rampT;
          if (canStandOn(blendedY) && (!best || blendedY > best.y)) {
            best = {
              onSurface: true,
              kind: ps.kind,
              y: Math.max(ry, blendedY),
              lx,
              lz,
              halfWidLocal: 1.82,
              halfLenLocal: 20.2,
              surf: ps,
            };
          }
        }
        continue;
      }

      if (ps.kind === 'stone_bridge') {
        if (lx >= -3.65 && lx <= 3.15 && lz >= -13.8 && lz <= 13.4) {
          const clampedLz = Math.max(-11.433, Math.min(11.044, lz));
          const clampedLx = Math.max(-3.6, Math.min(3.05, lx));
          const ly = sampleTemplateLocalY(ps, clampedLx, clampedLz);
          const fallbackLy = _sampleProfile1D(STONE_BRIDGE_PROFILE, (clampedLz + 11.433) / 22.477);
          const deckWorldY = ps.y + ps.scale * (ly !== null ? ly : fallbackLy);
          let rampT = 0;
          if (lz < -11.0) rampT = Math.min(1, (-11.0 - lz) / 2.8);
          else if (lz > 10.6) rampT = Math.min(1, (lz - 10.6) / 2.8);
          const blendedY = deckWorldY * (1 - rampT) + ry * rampT;
          if (blendedY >= ry - 0.35 && blendedY <= ry + 18.0 && canStandOn(blendedY) && (!best || blendedY > best.y)) {
            best = {
              onSurface: true,
              kind: ps.kind,
              y: Math.max(ry, blendedY),
              lx,
              lz,
              halfWidLocal: 3.35,
              halfLenLocal: 13.5,
              surf: ps,
            };
          }
        }
        continue;
      }

      if (ps.kind === 'moss_bridge') {
        if (lx >= -2.25 && lx <= 2.15 && lz >= -22.0 && lz <= 18.4) {
          const clampedLz = Math.max(-19.294, Math.min(15.616, lz));
          const clampedLx = Math.max(-2.05, Math.min(1.9, lx));
          const ly = sampleTemplateLocalY(ps, clampedLx, clampedLz);
          const fallbackLy = _sampleProfile1D(MOSS_BRIDGE_PROFILE, (clampedLz + 19.294) / 34.91);
          const deckWorldY = ps.y + ps.scale * (ly !== null ? ly : fallbackLy);
          let rampT = 0;
          if (lz < -18.8) rampT = Math.min(1, (-18.8 - lz) / 3.2);
          else if (lz > 15.2) rampT = Math.min(1, (lz - 15.2) / 3.2);
          const blendedY = deckWorldY * (1 - rampT) + ry * rampT;
          if (blendedY >= ry - 0.35 && blendedY <= ry + 18.0 && canStandOn(blendedY) && (!best || blendedY > best.y)) {
            best = {
              onSurface: true,
              kind: ps.kind,
              y: Math.max(ry, blendedY),
              lx,
              lz,
              halfWidLocal: 2.1,
              halfLenLocal: 18.8,
              surf: ps,
            };
          }
        }
        continue;
      }

      if (ps.kind === 'ladder2') {
        // Authentic Silverback ladder2.model (duel_garden_beta11 spawn platforms + water-to-platform ladders):
        // 1. Elevated wooden platform deck: lx in [-8.8..+9.7], lz in [-13.6..-2.57], local top Y = +13.90m.
        // 2. Front wooden ladder ramp + water entry apron: |lx| <= 1.75, lz in (-2.57..+2.25],
        //    linear slope ly = clamp(4.73 - 3.57 * lz, 0, 13.90). Extending apron to lz=+2.25 prevents
        //    terrain slope lookahead (0.95m) from blocking ladder entry from the water.
        if (lx >= -8.8 && lx <= 9.7 && lz >= -13.6 && lz <= -2.57) {
          const deckWorldY = ps.y + ps.scale * 13.90;
          if (canStandOn(deckWorldY) && (!best || deckWorldY > best.y)) {
            best = {
              onSurface: true,
              isLadder: lz >= -3.6 && Math.abs(lx) <= 1.85,
              kind: ps.kind,
              y: Math.max(ry, deckWorldY),
              lx,
              lz,
              surf: ps,
            };
          }
        } else if (Math.abs(lx) <= 1.75 && lz > -2.57 && lz <= 2.25) {
          const rampLy = Math.max(0.0, Math.min(13.90, 4.73 - 3.57 * lz));
          const rampWorldY = ps.y + ps.scale * rampLy;
          const canClimb = entY === null || entY === undefined || !Number.isFinite(entY) || entY >= rampWorldY - 2.35;
          if (canClimb && (!best || rampWorldY > best.y)) {
            best = {
              onSurface: true,
              isLadder: true,
              kind: ps.kind,
              y: Math.max(ry, rampWorldY),
              lx,
              lz,
              surf: ps,
            };
          }
        }
        continue;
      }

      if (ps.kind === 'ladder') {
        if (Math.abs(lx) <= 0.85 && lz >= -1.15 && lz <= 1.15) {
          const rampLy = Math.max(-3.54, Math.min(3.72, 1.80 + 2.75 * lz));
          const rampWorldY = ps.y + ps.scale * rampLy;
          const canClimb = entY === null || entY === undefined || !Number.isFinite(entY) || entY >= rampWorldY - 2.35;
          if (canClimb && (!best || rampWorldY > best.y)) {
            best = {
              onSurface: true,
              isLadder: true,
              kind: ps.kind,
              y: Math.max(ry, rampWorldY),
              lx,
              lz,
              surf: ps,
            };
          }
        }
        continue;
      }

      if (ps.kind === 'stairs') {
        // Extended approach aprons at bottom (lx ~ -15.2..+13.5) so units walk smoothly onto & off stone steps
        if (lx >= -16.8 && lx <= 13.0 && lz >= -5.2 && lz <= 4.3) {
          const clampedLx = Math.max(-14.9, Math.min(11.1, lx));
          const clampedLz = Math.max(-4.6, Math.min(3.8, lz));
          const ly = sampleTemplateLocalY(ps, clampedLx, clampedLz);
          if (ly !== null) {
            const stairWorldY = ps.y + ps.scale * ly;
            let rampT = 0;
            if (lx < -14.6) rampT = Math.min(1, (-14.6 - lx) / 2.2);
            else if (lx > 10.8) rampT = Math.min(1, (lx - 10.8) / 2.2);
            const blendedY = stairWorldY * (1 - rampT) + ry * rampT;
            if (canStandOn(blendedY) && (!best || blendedY > best.y)) {
              best = {
                onSurface: true,
                kind: ps.kind,
                y: Math.max(ry, blendedY),
                lx,
                lz,
                surf: ps,
              };
            }
          }
        }
        continue;
      }

      const ly = sampleTemplateLocalY(ps, lx, lz);
      if (ly !== null) {
        const surfY = ps.y + ps.scale * ly;
        if (surfY >= ry - 0.35 && surfY <= ry + 18.0 && canStandOn(surfY)) {
          if (!best || surfY > best.y) {
            best = { onSurface: true, kind: ps.kind, y: Math.max(ry, surfY), lx, lz, surf: ps };
          }
        }
      }
    }
    return best;
  };
}

// Hydrates a MAPS entry in-place with official Silverback .s2z heightmap (.hm) & object placements (.objpos)
export function applyOfficialMapJson(mapId, data) {
  const target = MAPS[mapId];
  if (!target || !data || !Array.isArray(data.heights)) return target;

  const gridW = Number(data.gridW) || 64;
  const gridH = Number(data.gridH) || 64;
  const half = Number(data.worldHalf) || target.worldHalf || 160;
  const heights = new Float32Array(data.heights);
  const bridges = Array.isArray(data.bridges) ? data.bridges : [];

  target.name = data.name || target.name;
  target.gridW = gridW;
  target.gridH = gridH;
  target.worldHalf = half;
  target.hasWater = Boolean(data.hasWater);
  if (typeof data.waterLevel === 'number') target.waterLevel = data.waterLevel;
  if (Array.isArray(data.skyZenith)) target.skyZenith = data.skyZenith;
  if (Array.isArray(data.skyHorizon)) target.skyHorizon = data.skyHorizon;
  if (Array.isArray(data.fogColor)) target.fogColor = data.fogColor;
  if (Array.isArray(data.sunColor)) target.sunColor = data.sunColor;
  if (Array.isArray(data.waterColor)) target.waterColor = data.waterColor;
  if (data.terrainTex) target.terrainTex = data.terrainTex;
  if (data.overheadImg) target.overheadImg = data.overheadImg;
  if (data.allyBase) target.allyBase = data.allyBase;
  if (data.enemyBase) target.enemyBase = data.enemyBase;
  if (Array.isArray(data.mines) && data.mines.length > 0) {
    target.mines = data.mines.map((m) => ({
      ...m,
      amount:
        m.type === 'gold'
          ? ECONOMY_PARAMS.goldMineAmount
          : m.amount === 2000
            ? ECONOMY_PARAMS.redstoneMineSmallAmount
            : ECONOMY_PARAMS.redstoneMineAmount,
    }));
  }
  if (Array.isArray(data.npcs)) target.npcs = data.npcs;
  if (Array.isArray(data.prebuiltBuildings)) target.prebuiltBuildings = data.prebuiltBuildings;
  if (Array.isArray(data.props)) target.props = data.props;
  const walkSurfaces = Array.isArray(data.walkSurfaces) ? data.walkSurfaces : [];
  const walkSurfaceTemplates =
    data.walkSurfaceTemplates && typeof data.walkSurfaceTemplates === 'object' ? data.walkSurfaceTemplates : {};
  target.walkSurfaces = walkSurfaces;
  target.walkSurfaceTemplates = walkSurfaceTemplates;
  target.bridges = bridges;
  target.heights = heights;
  target.hasOfficialTerrain = true;

  // Row 0 in Silverback .hm is South (wz = +worldHalf); Row gridH - 1 is North (wz = -worldHalf)
  const rawHeight = (wx, wz) => {
    const fx = clamp(((wx + half) / (2 * half)) * gridW, 0, gridW - 1.0001);
    const fy = clamp(((half - wz) / (2 * half)) * gridH, 0, gridH - 1.0001);
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const x1 = Math.min(gridW - 1, x0 + 1);
    const y1 = Math.min(gridH - 1, y0 + 1);
    const tx = fx - x0;
    const ty = fy - y0;
    const h00 = heights[y0 * gridW + x0];
    const h10 = heights[y0 * gridW + x1];
    const h01 = heights[y1 * gridW + x0];
    const h11 = heights[y1 * gridW + x1];
    // Silverback64 World_CalcPos triangulates each terrain quad along the (0,1)-(1,0) diagonal (tx + ty <= 1).
    if (tx + ty <= 1.0) {
      return h00 + tx * (h10 - h00) + ty * (h01 - h00);
    }
    return h11 + (1.0 - tx) * (h01 - h11) + (1.0 - ty) * (h10 - h11);
  };

  const sampleWalkSurface = createWalkSurfaceSampler(walkSurfaces, rawHeight, walkSurfaceTemplates);

  target.rawTerrainHeightFn = rawHeight;
  target.sampleWalkSurfaceFn = sampleWalkSurface;
  target.heightFn = (wx, wz) => {
    const ry = rawHeight(wx, wz);
    const ws = walkSurfaces.length > 0 ? sampleWalkSurface(wx, wz, ry) : null;
    if (ws) return ws.y;
    for (let i = 0; i < bridges.length; i++) {
      const b = bridges[i];
      const dx = wx - b.x;
      const dz = wz - b.z;
      const c = Math.cos(b.yaw);
      const s = Math.sin(b.yaw);
      const lx = dx * c - dz * s;
      const lz = dx * s + dz * c;
      if (Math.abs(lx) <= b.halfWid && Math.abs(lz) <= b.halfLen) {
        const ramp = Math.max(0, Math.min(1, (Math.abs(lz) - (b.halfLen - 3.6)) / 3.6));
        const deck = b.deckY * (1 - ramp) + ry * ramp;
        return Math.max(ry, deck);
      }
    }
    return ry;
  };

  return target;
}

// Authentic Time-of-Day (.tod) Atmospheric Presets extracted from world/{eden2,xr_skirmish}/*.tod
export const TOD_PRESETS = {
  noon: {
    id: 'noon',
    todFile: '740.tod',
    label: 'Standard Noon (740.tod)',
    sunDir: [0.52, 0.86, 0.36],
    skyZenith: [0.22, 0.45, 0.78],
    skyHorizon: [0.64, 0.75, 0.88],
    fogColor: [0.58, 0.69, 0.82],
    sunColor: [1.0, 0.96, 0.88],
  },
  dawn: {
    id: 'dawn',
    todFile: '210.tod',
    label: 'Golden Dawn (210.tod)',
    sunDir: [0.76, 0.38, 0.52],
    skyZenith: [0.28, 0.42, 0.68],
    skyHorizon: [0.88, 0.68, 0.52],
    fogColor: [0.633, 0.767, 0.833],
    sunColor: [1.0, 0.86, 0.68],
  },
  dusk: {
    id: 'dusk',
    todFile: '1045.tod',
    label: 'Crimson Dusk (1045.tod)',
    sunDir: [-0.72, 0.34, 0.60],
    skyZenith: [0.24, 0.18, 0.38],
    skyHorizon: [0.946, 0.56, 0.38],
    fogColor: [0.946, 0.767, 0.489],
    sunColor: [1.0, 0.41, 0.41],
  },
  night: {
    id: 'night',
    todFile: '0.tod',
    label: 'Moonlit Night (0.tod)',
    sunDir: [-0.35, 0.78, -0.52],
    skyZenith: [0.02, 0.05, 0.16],
    skyHorizon: [0.05, 0.167, 0.42],
    fogColor: [0.04, 0.167, 0.45],
    sunColor: [0.42, 0.56, 0.88],
  },
  eclipse: {
    id: 'eclipse',
    todFile: '1270.tod',
    label: 'Blood Eclipse (1270.tod)',
    sunDir: [0.44, 0.62, -0.65],
    skyZenith: [0.14, 0.03, 0.06],
    skyHorizon: [0.58, 0.14, 0.12],
    fogColor: [0.46, 0.12, 0.12],
    sunColor: [0.95, 0.24, 0.18],
  },
};

export const BINARY_TIPS = [
  'Hold Right-Mouse in Slot [1] as a Human Warrior to raise a stationary Shield Block (600ms Active Parry window stuns attackers!).',
  'Tap Right-Mouse or Block right after a melee hit lands to Block-Cancel recovery and reset your combo back to Swing 1.',
  'Beasts cannot block with shields — instead, press Right-Mouse in Slot [1] to Pounce-Leap and use air-control to curve around Human shields!',
  'Jump downhill and time your Spacebar jump within 165ms of landing to chain Silverback Slope Bunny-Hops up to 1.85x speed.',
  'Hold Left-Mouse with the Electric Discharger, Chaos Meteor, Crossbow, or Sniper Bow to charge velocity, damage, and blast radius.',
  'Walk to the outer perimeter of your Stronghold or Lair and press [B] to open the Armory Loadout without dying.',
];

// Authentic game/settings/default_playerkeys.cfg Default Keybind Table
export const DEFAULT_KEYBINDS = {
  moveForward: 'KeyW',
  moveBack: 'KeyS',
  moveLeft: 'KeyA',
  moveRight: 'KeyD',
  jump: 'Space',
  sprint: 'ShiftLeft',
  interrupt: 'KeyF',
  armory: 'KeyB',
  commander: 'KeyC',
  voice: 'KeyT',
  console: 'Backquote',
};

// In-Game Archive & .object/.state Codex Inspector (14,193 files across 64 extensions & 34 .s2z archives)
export const ARCHIVE_CODEX = {
  archives: [
    {
      id: 'savage0.s2z',
      title: 'savage0.s2z (Core Silverback Archive)',
      summary: '902 .object definitions across 6 script modes (standard, instagib, samurai, deathmatch, footy, tag), 234 GUI .cfg scripts, 305 .effect emitters, and 16 .str stringtables.',
    },
    {
      id: 'drx0.s2z + xr0.s2z',
      title: 'drx0.s2z & xr0.s2z (DRX/XR HD Expansion)',
      summary: 'High-definition SMDL 3D models (.model/.s2g), 4-bone skeletal .clip/.anim animations, S3TC/TGA texture arrays, and 160 Ogg Vorbis spatial audio cues.',
    },
    {
      id: 'world/*.s2z',
      title: 'world/*.s2z (31 Official Arena & Tutorial Maps)',
      summary: 'Includes eden2.s2z, xr_skirmish.s2z, crossroads.s2z, xr_duel_show.s2z, battlefront_fixed.s2z (Normandy), sacrificeledge.s2z (End of Days), snowblind.s2z (Winter), and 3 .gs/.trigger tutorial archives.',
    },
    {
      id: 'xmas0.s2z',
      title: 'xmas0.s2z (Official Holiday Expansion Pack)',
      summary: 'Holiday gift goodiebags (gift.s2g), snowman mine flags (snowman.s2g), festive warrior armor attachments (hat.s2g, antlers.s2g), and adrenaline_xmas.effect.',
    },
    {
      id: 'demos/*.benchmark',
      title: 'fps.benchmark & rts.benchmark (s2demo Engine Benchmarks)',
      summary: 'Deterministic 1P/3P combat (fps.benchmark) and 16v16 Commander overhead (rts.benchmark) performance flythroughs.',
    },
    {
      id: 'newerth.s2z + graveyard/graveyard.s2z',
      title: 'newerth.s2z & graveyard/graveyard.s2z (Legacy Archive Vault)',
      summary: '157 legacy Silverback assets including splash.jpg, standard.ttf, Monkits.objgroup, Waterfall.objgroup, rotate_map.py, and 6 blank32..blank256 world templates.',
    },
  ],
  objects: [
    {
      id: 'human_nomad.object',
      title: 'Nomad /Savage / Chaplain / Legionnaire / Ballista / Catapult',
      summary: 'Legion of Man warriors featuring stationary 180° RMB Shield Block (600ms Active Parry), 2.50s max hold auto-break, and chemical/magnetic/electric ranged weaponry.',
    },
    {
      id: 'beast_scavenger.object',
      title: 'Scavenger / Stalker / Summoner / Predator / Behemoth',
      summary: 'Beast Horde warforms featuring RMB Pounce-Leap (p_dodgeStaminaCost=1600ms) with mid-air steering (p_aircontrol=1.5), rapid multi-strike claws, and Strata/Fire/Entropy spells.',
    },
    {
      id: 'human_discharger.object',
      title: 'Chargeable & Heat Weapons (.object)',
      summary: 'Discharger (1000ms chargeTime), Chaos Meteor (2250ms chargeTime), Bow/Crossbow (800ms chargeTime), Repeater/Fluxgun (heatPerShot + overheatTimeMs), and Sniper Coilrifle (distScale).',
    },
    {
      id: 'human_imobilizer.object',
      title: '5-Slot Inventory & Thrown Ballistic Gadgets',
      summary: 'Thrown Immobilizer, Disruptor, and Entropy Snare (gravity=16.2 m/s^2, bounce=0.65), plus 2-stage Relocater Beacon, Demo Pack (6,000 bldg dmg), Landmine, and Motion Sensor.',
    },
  ],
  states: [
    {
      id: 'officerarea.state',
      title: 'officerarea.state (20m Field Officer Command Aura)',
      summary: 'Grants +15% incoming damage mitigation (0.85x), +5 HP/s health regeneration, and +6 Stamina/s to all allied warriors within 20m (600 SB units).',
    },
    {
      id: 'poisoned.state + glider_acid.state',
      title: 'poisoned.state & glider_acid.state (DoT & Armor Corrosion)',
      summary: 'Poison deals 15 DPS over 6s; Glider Acid deals 30 DPS over 3.5s while increasing incoming physical/ranged damage by +25% and corroding enemy structures (+15% bldg dmg).',
    },
    {
      id: 'snare.state + imobilizer.state',
      title: 'snare.state & imobilizer.state (Movement & Velocity Root)',
      summary: 'Dampens knockback/velocity (0.25x), disables sprinting and jumping, and slows ground movement speed to 12%–38%.',
    },
    {
      id: 'beast_camo.state + beast_6thsense.state',
      title: 'beast_camo.state, beast_protect.state, beast_immolate.state & beast_6thsense.state',
      summary: 'Predator Shroud stealth fade, Protect Shield (+45% armor mitigation), Immolation burn aura (68 DPS to nearby foes/structures), and 45m 6th Sense enemy/trap radar.',
    },
  ],
};

