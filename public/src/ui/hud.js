// Authentic Savage DRX / XR Safe DOM HUD, Faction-Skinned Gauges, 2D Tactical Overlay, Minimap & Armory Diptych
// Strictly uses createElement / textContent / replaceChildren / classList for DOM construction

import { bridgeApiUrl, bridgeFetchCredentials } from '../net/bridgeConfig.js';
import {
  FACTIONS,
  WEAPON_DEFS,
  TACTICAL_ITEMS,
  getFactionItems,
  sanitizeItemForFaction,
  NPC_DEFS,
  ECONOMY_PARAMS,
  PHYSICS_PARAMS,
  TECH_UPGRADES,
  COMMANDER_POWERS,
  WORLD_HALF,
  DEFAULT_KEYBINDS,
  ARCHIVE_CODEX,
} from '../config.js';
import { projectToScreen } from '../math.js';

const TIER_ROMAN = ['I', 'I', 'II', 'III'];

const KEYBIND_ACTION_LABELS = {
  moveForward: 'Move Forward',
  moveBack: 'Move Back',
  moveLeft: 'Strafe Left',
  moveRight: 'Strafe Right',
  jump: 'Jump',
  sprint: 'Sprint',
  interrupt: 'Interrupt',
  armory: 'Armory',
  commander: 'Commander',
  voice: 'Voice Chat',
  console: 'Console',
};

const POWER_ICON_MAP = {
  heal: 'item_medkit',
  fury: 'cmd_adrenaline',
  swift: 'cmd_electrify',
  rally: 'cmd_rally',
};

const TECH_ICON_MAP = {
  hq_tier: 'cmd_build',
  blade_tech: 'cmd_attack',
  armor_tech: 'cmd_guard',
};

// Authentic Silverback .object name -> official manifest icon & short HUD label
const DRX_OBJECT_INV_MAP = {
  human_nomad_melee: { name: 'Hatchet', iconKey: 'melee_hatchet' },
  human_savage_melee: { name: 'Broadsword', iconKey: 'melee_saber' },
  human_legionnaire_melee: { name: 'War Axe', iconKey: 'melee_axe' },
  human_chaplain_melee: { name: 'Mending Staff', iconKey: 'melee_staff' },
  human_worker_melee: { name: 'Hammer', iconKey: 'melee_hatchet' },
  human_bow: { name: 'Hunting Bow', iconKey: 'wep_bow' },
  human_crossbow: { name: 'Crossbow', iconKey: 'wep_crossbow' },
  human_repeater: { name: 'Repeater', iconKey: 'wep_repeater' },
  human_fluxgun: { name: 'Fluxgun', iconKey: 'wep_fluxgun' },
  human_coilrifle: { name: 'Coilrifle', iconKey: 'wep_coilrifle' },
  human_sniperbow: { name: 'Sniperbow', iconKey: 'wep_sniperbow' },
  human_discharger: { name: 'Discharger', iconKey: 'wep_discharger' },
  human_pulsegun: { name: 'Pulsegun', iconKey: 'wep_pulsegun' },
  human_scattergun: { name: 'Scattergun', iconKey: 'wep_scattergun' },
  human_launcher: { name: 'Launcher', iconKey: 'wep_launcher' },
  human_mortar: { name: 'Mortar', iconKey: 'wep_mortar' },
  human_medkit: { name: 'Medkit', iconKey: 'item_medkit' },
  human_ammo_pack: { name: 'Ammo Pack', iconKey: 'item_ammo_pack' },
  human_demopack: { name: 'Demo Pack', iconKey: 'item_democharge' },
  human_democharge: { name: 'Demo Charge', iconKey: 'item_democharge' },
  human_disruptor: { name: 'Disruptor', iconKey: 'item_disruptor' },
  human_imobilizer: { name: 'Immobilizer', iconKey: 'item_imobilizer' },
  human_immobilizer: { name: 'Immobilizer', iconKey: 'item_imobilizer' },
  human_relocater: { name: 'Relocater', iconKey: 'item_relocater' },
  human_relocater_trigger: { name: 'Relocater', iconKey: 'item_relocater' },
  human_landmine: { name: 'Landmine', iconKey: 'item_landmine' },
  human_sensor: { name: 'Sensor', iconKey: 'item_motion_sensor' },
  human_motion_sensor: { name: 'Sensor', iconKey: 'item_motion_sensor' },
  human_revive: { name: 'Revive', iconKey: 'wep_revive' },
  human_heal: { name: 'Heal', iconKey: 'wep_scepter_heal' },
  beast_scavenger_melee: { name: 'Razor Claws', iconKey: 'melee_bonesword' },
  beast_stalker_melee: { name: 'Scythe Talons', iconKey: 'melee_bonesword' },
  beast_predator_melee: { name: 'Predator Claws', iconKey: 'melee_predatorclaw' },
  beast_behemoth_melee: { name: 'Behemoth Smash', iconKey: 'melee_behemoth' },
  beast_summoner_melee: { name: 'Summoner Staff', iconKey: 'melee_summoner' },
  beast_medic_melee: { name: 'Summoner Staff', iconKey: 'melee_summoner' },
  beast_worker_melee: { name: 'Claws', iconKey: 'melee_claw' },
  beast_rabid: { name: 'Rabid', iconKey: 'melee_rabid' },
  beast_vamp: { name: 'Vampiric', iconKey: 'melee_vamp' },
  beast_venomous: { name: 'Venomous', iconKey: 'melee_venomous' },
  beast_poison: { name: 'Venomous', iconKey: 'melee_venomous' },
  beast_entropy1: { name: 'Entropy Bolt', iconKey: 'wep_spit' },
  beast_entropy2: { name: 'Entropy Storm', iconKey: 'wep_surge' },
  beast_entropy3: { name: 'Tempest', iconKey: 'wep_tempest' },
  beast_fire1: { name: 'Ember', iconKey: 'wep_ember' },
  beast_fire2: { name: 'Blaze', iconKey: 'wep_beast_blaze' },
  beast_fire3: { name: 'Fireball', iconKey: 'wep_fireball' },
  beast_strata1: { name: 'Frostbolt', iconKey: 'wep_frostbolt' },
  beast_strata2: { name: 'Strata Bolt', iconKey: 'wep_tempest' },
  beast_strata3: { name: 'Strata Surge', iconKey: 'wep_surge' },
  beast_stamina_boost: { name: 'Stamina Boost', iconKey: 'item_stamina_boost' },
  beast_mana_stone: { name: 'Mana Stone', iconKey: 'item_mana_stone' },
  beast_camouflage: { name: 'Camouflage', iconKey: 'item_beast_camo' },
  beast_camo: { name: 'Camouflage', iconKey: 'item_beast_camo' },
  beast_fire_ward: { name: 'Fire Ward', iconKey: 'item_beast_fire_trap' },
  beast_fire_trap: { name: 'Fire Ward', iconKey: 'item_beast_fire_trap' },
  beast_snare: { name: 'Snare', iconKey: 'item_beast_snare' },
  beast_regen: { name: 'Regen', iconKey: 'item_beast_regen' },
  beast_immolate: { name: 'Immolate', iconKey: 'item_beast_immolate' },
  beast_protect: { name: 'Protect', iconKey: 'item_beast_protect' },
  beast_6thsense: { name: '6th Sense', iconKey: 'item_beast_6thsense' },
  beast_portal: { name: 'Portal', iconKey: 'item_beast_portal' },
  beast_heal: { name: 'Spore Heal', iconKey: 'wep_spore_heal' },
  beast_revive: { name: 'Revive', iconKey: 'wep_beast_revive' },
};

function resolveDrxInventoryEntry(rawName, faction = 'human') {
  const key = String(rawName || '').trim().toLowerCase();
  if (!key) return null;
  if (DRX_OBJECT_INV_MAP[key]) return DRX_OBJECT_INV_MAP[key];
  if (key.includes('flux')) return DRX_OBJECT_INV_MAP.human_fluxgun;
  if (key.includes('coil')) return DRX_OBJECT_INV_MAP.human_coilrifle;
  if (key.includes('discharg')) return DRX_OBJECT_INV_MAP.human_discharger;
  if (key.includes('repeat')) return DRX_OBJECT_INV_MAP.human_repeater;
  if (key.includes('crossbow') || key.includes('bow')) return DRX_OBJECT_INV_MAP.human_bow;
  if (key.includes('medkit')) return DRX_OBJECT_INV_MAP.human_medkit;
  if (key.includes('ammo')) return DRX_OBJECT_INV_MAP.human_ammo_pack;
  if (key.includes('demo')) return DRX_OBJECT_INV_MAP.human_demopack;
  if (key.includes('disrupt')) return DRX_OBJECT_INV_MAP.human_disruptor;
  if (key.includes('imob') || key.includes('immob')) return DRX_OBJECT_INV_MAP.human_imobilizer;
  if (key.includes('reloc')) return DRX_OBJECT_INV_MAP.human_relocater;
  if (key.includes('mine')) return DRX_OBJECT_INV_MAP.human_landmine;
  if (key.includes('sensor')) return DRX_OBJECT_INV_MAP.human_sensor;
  if (key.includes('strata')) return DRX_OBJECT_INV_MAP.beast_strata2;
  if (key.includes('entropy')) return DRX_OBJECT_INV_MAP.beast_entropy1;
  if (key.includes('fire2') || key.includes('blaze')) return DRX_OBJECT_INV_MAP.beast_fire2;
  if (key.includes('fire3')) return DRX_OBJECT_INV_MAP.beast_fire3;
  if (key.includes('fire1') || key.includes('ember')) return DRX_OBJECT_INV_MAP.beast_fire1;
  if (key.includes('stamina')) return DRX_OBJECT_INV_MAP.beast_stamina_boost;
  if (key.includes('mana')) return DRX_OBJECT_INV_MAP.beast_mana_stone;
  if (key.includes('camo')) return DRX_OBJECT_INV_MAP.beast_camouflage;
  if (key.includes('immolate')) return DRX_OBJECT_INV_MAP.beast_immolate;
  if (key.includes('protect')) return DRX_OBJECT_INV_MAP.beast_protect;
  if (key.includes('regen')) return DRX_OBJECT_INV_MAP.beast_regen;
  if (key.includes('6th') || key.includes('sense')) return DRX_OBJECT_INV_MAP.beast_6thsense;
  if (key.includes('melee')) {
    return faction === 'beast' ? DRX_OBJECT_INV_MAP.beast_scavenger_melee : DRX_OBJECT_INV_MAP.human_nomad_melee;
  }
  const clean = key.replace(/^(human_|beast_)/, '').replace(/_/g, ' ');
  return { name: clean.replace(/\b\w/g, (c) => c.toUpperCase()), iconKey: null };
}

const BINARY_COMBAT_TIPS = [
  'Hold RMB in Slot [1] Melee for a timed 600ms Shield Parry (Legion) or high-velocity Pounce Leap (Beast); press [F] Interrupt to shatter enemy shields!',
  'Downhill Bunny-Hopping: Hold [Shift] to sprint and time [Space] jumps down slopes to build up to 1.45x momentum!',
  'Slay wilderness Monkits (orange radar dots) for +1,000 Personal Gold to afford Tier 2/3 Siege Warforms and Coilrifles!',
  'Walk to your Stronghold or Lair perimeter and press [B] to re-arm, swap Warforms, or restock Medkits, Demo Charges, and Wards.',
  'Officers project a +15% Armor & Attack Aura to nearby squadmates. Open [Tab] Scoreboard to join Alpha/Bravo/Siege Squad or call a Team Vote!',
  'Press [~] (Backquote) at any time to open the Silverback Developer Console and run cvarlist, set p_speed, or exec instagib.cfg!',
];

export class HUDController {
  constructor(callbacks) {
    this.cb = callbacks || {};
    this.callbacks = this.cb;
    this.overlayCanvas = document.getElementById('overlay-canvas');
    this.overlayCtx = this.overlayCanvas.getContext('2d');
    this.minimapCanvas = document.getElementById('minimap-canvas');
    this.minimapCtx = this.minimapCanvas.getContext('2d');

    this.els = {
      gameHud: document.getElementById('game-hud'),
      allyHqLabel: document.getElementById('ally-hq-label'),
      allyHqHp: document.getElementById('ally-hq-hp'),
      allyHqBar: document.getElementById('ally-hq-bar'),
      allyHqIcon: document.getElementById('ally-hq-icon'),
      enemyHqLabel: document.getElementById('enemy-hq-label'),
      enemyHqHp: document.getElementById('enemy-hq-hp'),
      enemyHqBar: document.getElementById('enemy-hq-bar'),
      teamGold: document.getElementById('team-gold'),
      teamRedstone: document.getElementById('team-redstone'),
      teamPools: [0, 1, 2].map((i) => document.getElementById(`team-pool-${i}`)),
      teamPoolIcons: [0, 1, 2].map((i) => document.getElementById(`team-pool-icon-${i}`)),
      teamTier: document.getElementById('team-tier'),
      noCommander: document.getElementById('hud-no-commander'),
      teamWorkers: document.getElementById('team-workers'),
      teamWorkerIcon: document.getElementById('team-worker-icon'),
      carryStone: document.getElementById('carry-stone'),
      carryGold: document.getElementById('carry-gold'),
      topPersonalGold: document.getElementById('top-personal-gold'),
      hudChatLog: document.getElementById('hud-chat-log'),
      hudChatLines: [0, 1, 2, 3, 4].map((i) => document.getElementById(`hud-chat-line-${i}`)),
      hudKillfeedLines: [0, 1, 2, 3, 4, 5].map((i) => {
        const row = document.getElementById(`hud-killfeed-line-${i}`);
        return row
          ? {
              row,
              skull: row.querySelector?.('.hud-kf-skull') || null,
              text: row.querySelector?.('.hud-kf-text') || row,
            }
          : null;
      }),
      hudSpectateBanner: document.getElementById('hud-spectate-banner'),
      hudSpectateTitle: document.getElementById('hud-spectate-title'),
      hudSpectateSub: document.getElementById('hud-spectate-sub'),
      hudSquadPanel: document.getElementById('hud-squad-panel'),
      hudClockPill: document.getElementById('hud-clock-pill'),
      hudStairHpNum: document.getElementById('hud-stair-hp-num'),
      hudStairHpBar: document.getElementById('hud-stair-hp-bar'),
      hudStairStamNum: document.getElementById('hud-stair-stam-num'),
      hudStairStamBar: document.getElementById('hud-stair-stam-bar'),
      hudStairManaNum: document.getElementById('hud-stair-mana-num'),
      hudStairManaBar: document.getElementById('hud-stair-mana-bar'),
      hudStairXpNum: document.getElementById('hud-stair-xp-num'),
      hudStairXpBar: document.getElementById('hud-stair-xp-bar'),
      modeBadge: document.getElementById('mode-badge'),
      toggleAutoCmdBtn: document.getElementById('toggle-autocmd-btn'),
      toggleMusicBtn: document.getElementById('toggle-music-btn'),
      nextTrackBtn: document.getElementById('next-track-btn'),
      toggleGfxBtn: document.getElementById('toggle-gfx-btn'),
      matchTimer: document.getElementById('match-timer'),
      fpsCounter: document.getElementById('fps-counter'),
      perfPill: document.getElementById('perf-pill'),
      crosshair: document.getElementById('crosshair'),
      statusBanner: document.getElementById('status-banner'),
      eventFeed: document.getElementById('event-feed'),
      mapTitleLabel: document.getElementById('map-title-label'),
      warriorHud: document.getElementById('warrior-hud'),
      commanderHud: document.getElementById('commander-hud'),
      playerFactionTag: document.getElementById('player-faction-tag'),
      playerLevel: document.getElementById('player-level'),
      playerUnitPortrait: document.getElementById('player-unit-portrait'),
      playerUnitIcon: document.getElementById('player-unit-icon'),
      playerUnitName: document.getElementById('player-unit-name'),
      personalGold: document.getElementById('personal-gold'),
      playerXp: document.getElementById('player-xp'),
      playerXpBar: document.getElementById('player-xp-bar'),
      playerHpText: document.getElementById('player-hp-text'),
      playerHpBar: document.getElementById('player-hp-bar'),
      playerStamText: document.getElementById('player-stam-text'),
      playerStamBar: document.getElementById('player-stam-bar'),
      activeBuffsRow: document.getElementById('active-buffs-row'),
      hudAmmoReadout: document.getElementById('hud-ammo-readout'),
      slot1Btn: document.getElementById('slot-1-btn'),
      slot1Icon: document.getElementById('slot-1-icon'),
      slot1Count: document.getElementById('slot-1-count'),
      slot1Name: document.getElementById('slot-1-name'),
      slot1Sub: document.getElementById('slot-1-sub'),
      slot2Btn: document.getElementById('slot-2-btn'),
      slot2Icon: document.getElementById('slot-2-icon'),
      slot2Count: document.getElementById('slot-2-count'),
      slot2Name: document.getElementById('slot-2-name'),
      slot2Sub: document.getElementById('slot-2-sub'),
      slot3Btn: document.getElementById('slot-3-btn'),
      slot3Icon: document.getElementById('slot-3-icon'),
      slot3Count: document.getElementById('slot-3-count'),
      slot3Name: document.getElementById('slot-3-name'),
      slot3Sub: document.getElementById('slot-3-sub'),
      slot4Btn: document.getElementById('slot-4-btn'),
      slot4Icon: document.getElementById('slot-4-icon'),
      slot4Count: document.getElementById('slot-4-count'),
      slot4Name: document.getElementById('slot-4-name'),
      slot4Sub: document.getElementById('slot-4-sub'),
      slot5Btn: document.getElementById('slot-5-btn'),
      slot5Icon: document.getElementById('slot-5-icon'),
      slot5Count: document.getElementById('slot-5-count'),
      slot5Name: document.getElementById('slot-5-name'),
      slot5Sub: document.getElementById('slot-5-sub'),
      slotArmoryBtn: document.getElementById('slot-armory-btn'),
      loadoutInvStrip: document.getElementById('loadout-inv-strip'),
      loadoutInvSlots: [1, 2, 3, 4, 5].map((n) => ({
        slot: n,
        btn: document.getElementById(`loadout-inv-slot-${n}`),
        icon: document.getElementById(`loadout-inv-icon-${n}`),
        count: document.getElementById(`loadout-inv-count-${n}`),
        lbl: document.getElementById(`loadout-inv-lbl-${n}`),
      })),
      loadoutHoverTooltip: document.getElementById('loadout-hover-tooltip'),
      loadoutTooltipIcon: document.getElementById('loadout-tooltip-icon'),
      loadoutTooltipTitle: document.getElementById('loadout-tooltip-title'),
      loadoutTooltipCost: document.getElementById('loadout-tooltip-cost'),
      loadoutTooltipStats: document.getElementById('loadout-tooltip-stats'),
      loadoutTooltipDesc: document.getElementById('loadout-tooltip-desc'),
      duelArenaBar: document.getElementById('duel-arena-bar'),
      duelBannerTitle: document.getElementById('duel-banner-title'),
      duelScorePill: document.getElementById('duel-score-pill'),
      duelNextBtn: document.getElementById('duel-next-btn'),
      duelMeleeBtn: document.getElementById('duel-melee-btn'),
      duelSummaryBtn: document.getElementById('duel-summary-btn'),
      duelRematchBtn: document.getElementById('duel-rematch-btn'),
      duelMenuBtn: document.getElementById('duel-menu-btn'),
      cmdSelTitle: document.getElementById('cmd-selection-title'),
      cmdSelDesc: document.getElementById('cmd-selection-desc'),
      cmdSelHp: document.getElementById('cmd-selection-hp'),
      cmdBuildGrid: document.getElementById('cmd-build-grid'),
      cmdRotateBtn: document.getElementById('cmd-rotate-btn'),
      cmdTechGrid: document.getElementById('cmd-tech-grid'),
      cmdManaText: document.getElementById('cmd-mana-text'),
      cmdManaBar: document.getElementById('cmd-mana-bar'),
      cmdPowersGrid: document.getElementById('cmd-powers-grid'),
      spectatorHud: document.getElementById('spectator-hud'),
      specTargetInfo: document.getElementById('spec-target-info'),
      specPrevBtn: document.getElementById('spec-prev-btn'),
      specFreecamBtn: document.getElementById('spec-freecam-btn'),
      specNextBtn: document.getElementById('spec-next-btn'),
      specTeamHumanBtn: document.getElementById('spec-team-human-btn'),
      specTeamBeastBtn: document.getElementById('spec-team-beast-btn'),
      loadoutModal: document.getElementById('loadout-modal'),
      loadoutChatLog: document.getElementById('loadout-chat-log'),
      loadoutShowcaseImg: document.getElementById('loadout-showcase-img'),
      loadoutShowcaseName: document.getElementById('loadout-showcase-name'),
      loadoutShowcaseHp: document.getElementById('loadout-showcase-hp'),
      respawnStatus: document.getElementById('respawn-status'),
      modalPersonalGold: document.getElementById('modal-personal-gold'),
      spawnPointsList: document.getElementById('spawn-points-list'),
      weaponCardsList: document.getElementById('weapon-cards-list'),
      utilityCardsList: document.getElementById('utility-cards-list'),
      itemCardsList: document.getElementById('item-cards-list'),
      packCardsList: document.getElementById('pack-cards-list'),
      unitCardsList: document.getElementById('unit-cards-list'),
      primaryDeployBtn: document.getElementById('primary-deploy-btn'),
      spawnCommanderBtn: document.getElementById('spawn-commander-btn'),
      closeLoadoutBtn: document.getElementById('close-loadout-btn'),
      respawnMapCanvas: document.getElementById('respawn-map-canvas'),
      loadoutPresetsBar: document.getElementById('loadout-presets-bar'),
      presetSlot1Btn: document.getElementById('preset-slot-1-btn'),
      presetSlot2Btn: document.getElementById('preset-slot-2-btn'),
      presetSlot3Btn: document.getElementById('preset-slot-3-btn'),
      savePresetBtn: document.getElementById('save-preset-btn'),
      cmdWorkersGoldBtn: document.getElementById('cmd-workers-gold-btn'),
      cmdWorkersStoneBtn: document.getElementById('cmd-workers-stone-btn'),
      cmdWorkersRepairBtn: document.getElementById('cmd-workers-repair-btn'),
      cmdDemolishBldgBtn: document.getElementById('cmd-demolish-bldg-btn'),
      helpModal: document.getElementById('help-modal'),
      helpTabs: document.getElementById('help-tabs'),
      helpControlsPanel: document.getElementById('help-controls-panel'),
      helpCodexPanel: document.getElementById('help-codex-panel'),
      helpCreditsPanel: document.getElementById('help-credits-panel'),
      codexFilterArchives: document.getElementById('codex-filter-archives'),
      codexFilterObjects: document.getElementById('codex-filter-objects'),
      codexFilterStates: document.getElementById('codex-filter-states'),
      codexEntriesList: document.getElementById('codex-entries-list'),
      scriptmodeSelect: document.getElementById('scriptmode-select'),
      todSelect: document.getElementById('tod-select'),
      binaryTipTicker: document.getElementById('binary-tip-ticker'),
      binaryTipText: document.getElementById('binary-tip-text'),
      nextTipBtn: document.getElementById('next-tip-btn'),
      consoleBtn: document.getElementById('console-btn'),
      optionsModal: document.getElementById('options-modal'),
      closeOptionsBtn: document.getElementById('close-options-btn'),
      resetOptionsBtn: document.getElementById('reset-options-btn'),
      optQualitySelect: document.getElementById('opt-quality-select'),
      optTodSelect: document.getElementById('opt-tod-select'),
      optFovSlider: document.getElementById('opt-fov-slider'),
      optFovVal: document.getElementById('opt-fov-val'),
      optFoliageToggle: document.getElementById('opt-foliage-toggle'),
      optWeatherToggle: document.getElementById('opt-weather-toggle'),
      optFpsToggle: document.getElementById('opt-fps-toggle'),
      optHdNomadToggle: document.getElementById('opt-hd-nomad-toggle'),
      runFpsBenchmarkBtn: document.getElementById('run-fps-benchmark-btn'),
      runRtsBenchmarkBtn: document.getElementById('run-rts-benchmark-btn'),
      benchmarkResultText: document.getElementById('benchmark-result-text'),
      demoControlsBar: document.getElementById('demo-controls-bar'),
      demoRecordBtn: document.getElementById('demo-record-btn'),
      demoPlayBtn: document.getElementById('demo-play-btn'),
      demoStopBtn: document.getElementById('demo-stop-btn'),
      demoStatusText: document.getElementById('demo-status-text'),
      optMasterVol: document.getElementById('opt-master-vol'),
      optMasterVolVal: document.getElementById('opt-master-vol-val'),
      optSfxVol: document.getElementById('opt-sfx-vol'),
      optSfxVolVal: document.getElementById('opt-sfx-vol-val'),
      optMusicVol: document.getElementById('opt-music-vol'),
      optMusicVolVal: document.getElementById('opt-music-vol-val'),
      optAnnouncerToggle: document.getElementById('opt-announcer-toggle'),
      optSensSlider: document.getElementById('opt-sens-slider'),
      optSensVal: document.getElementById('opt-sens-val'),
      optInvertYToggle: document.getElementById('opt-invert-y-toggle'),
      optCameraModeSelect: document.getElementById('opt-camera-mode-select'),
      optCrosshairStyle: document.getElementById('opt-crosshair-style'),
      optCrosshairColor: document.getElementById('opt-crosshair-color'),
      keybindRemapGrid: document.getElementById('keybind-remap-grid'),
      scoreboardModal: document.getElementById('scoreboard-modal'),
      closeScoreboardBtn: document.getElementById('close-scoreboard-btn'),
      sbMatchTitle: document.getElementById('sb-match-title'),
      sbMatchSubtitle: document.getElementById('sb-match-subtitle'),
      sbMatchTime: document.getElementById('sb-match-time'),
      sbTeamAlly: document.getElementById('sb-team-ally'),
      sbAllyFaction: document.getElementById('sb-ally-faction'),
      sbAllyMeta: document.getElementById('sb-ally-meta'),
      sbAllyTotals: document.getElementById('sb-ally-totals'),
      sbAllyRows: document.getElementById('sb-ally-rows'),
      sbTeamEnemy: document.getElementById('sb-team-enemy'),
      sbEnemyFaction: document.getElementById('sb-enemy-faction'),
      sbEnemyMeta: document.getElementById('sb-enemy-meta'),
      sbEnemyTotals: document.getElementById('sb-enemy-totals'),
      sbEnemyRows: document.getElementById('sb-enemy-rows'),
      sbSpectatorsBox: document.getElementById('sb-spectators-box'),
      sbSpecMeta: document.getElementById('sb-spec-meta'),
      sbSpecTotals: document.getElementById('sb-spec-totals'),
      sbSpectatorRows: document.getElementById('sb-spectator-rows'),
      sbPromoteOfficerBtn: document.getElementById('sb-promote-officer-btn'),
      sbToggleCommanderBtn: document.getElementById('sb-toggle-commander-btn'),
      sbSquadAlphaBtn: document.getElementById('sb-squad-alpha-btn'),
      sbSquadBravoBtn: document.getElementById('sb-squad-bravo-btn'),
      sbSquadSiegeBtn: document.getElementById('sb-squad-siege-btn'),
      sbOrderFollowBtn: document.getElementById('sb-order-follow-btn'),
      sbOrderAttackBtn: document.getElementById('sb-order-attack-btn'),
      sbOrderDefendBtn: document.getElementById('sb-order-defend-btn'),
      sbVoteSelect: document.getElementById('sb-vote-select'),
      sbCallVoteBtn: document.getElementById('sb-call-vote-btn'),
      tutorialHudCard: document.getElementById('tutorial-hud-card'),
      tutorialTrackSelect: document.getElementById('tutorial-track-select'),
      tutorialScriptLabel: document.getElementById('tutorial-script-label'),
      tutorialStepLabel: document.getElementById('tutorial-step-label'),
      tutorialObjectiveText: document.getElementById('tutorial-objective-text'),
      tutorialNextStepBtn: document.getElementById('tutorial-next-step-btn'),
      activeVoteBanner: document.getElementById('active-vote-banner'),
      voteTitleText: document.getElementById('vote-title-text'),
      voteTallyText: document.getElementById('vote-tally-text'),
      voteYesBtn: document.getElementById('vote-yes-btn'),
      voteNoBtn: document.getElementById('vote-no-btn'),
      consoleModal: document.getElementById('console-modal'),
      closeConsoleBtn: document.getElementById('close-console-btn'),
      consoleLog: document.getElementById('console-log'),
      consoleInput: document.getElementById('console-input'),
      consoleSubmitBtn: document.getElementById('console-submit-btn'),
      voiceCalloutMenu: document.getElementById('voice-callout-menu'),
      gameoverModal: document.getElementById('gameover-modal'),
      gameoverBannerImg: document.getElementById('gameover-banner-img'),
      gameoverTitle: document.getElementById('gameover-title'),
      gameoverSubtitle: document.getElementById('gameover-subtitle'),
      gameoverStats: document.getElementById('gameover-stats'),
      endgameTabs: document.getElementById('endgame-tabs'),
      gameoverOverviewPane: document.getElementById('gameover-overview-pane'),
      gameoverHofAwards: document.getElementById('gameover-hof-awards'),
      gameoverScoreboardWrap: document.getElementById('gameover-scoreboard-wrap'),
      resumeDuelBtn: document.getElementById('resume-duel-btn'),
      menuNavTabs: document.getElementById('menu-nav-tabs'),
      drxServerBrowser: document.getElementById('drx-server-browser'),
      drxServerTable: document.getElementById('drx-server-table'),
      drxServerRows: document.getElementById('drx-server-rows'),
      drxRefreshBtn: document.getElementById('drx-refresh-btn'),
      drxConnectBtn: document.getElementById('drx-connect-btn'),
      drxManualAddr: document.getElementById('drx-manual-addr'),
      drxManualConnectBtn: document.getElementById('drx-manual-connect-btn'),
      drxSbStatusText: document.getElementById('drx-sb-status-text'),
      drxLiveRoster: document.getElementById('drx-live-roster'),
      drxMapStatus: document.getElementById('drx-map-status'),
      drxAuthStatusText: document.getElementById('drx-auth-status-text'),
      drxOpenLoginBtn: document.getElementById('drx-open-login-btn'),
      drxLogoutBtn: document.getElementById('drx-logout-btn'),
      drxLoginModal: document.getElementById('drx-login-modal'),
      drxLoginForm: document.getElementById('drx-login-form'),
      drxLoginUser: document.getElementById('drx-login-user'),
      drxLoginPass: document.getElementById('drx-login-pass'),
      drxLoginRemember: document.getElementById('drx-login-remember'),
      drxLoginError: document.getElementById('drx-login-error'),
      drxLoginSubmit: document.getElementById('drx-login-submit'),
      drxLoginCancel: document.getElementById('drx-login-cancel'),
      drxConnectionPill: document.getElementById('drx-connection-pill'),
      chatInputBar: document.getElementById('chat-input-bar'),
      chatInput: document.getElementById('chat-input'),
      enterLobbyBtn: document.getElementById('enter-lobby-btn'),
      menuTutorialPanel: document.getElementById('menu-tutorial-panel'),
      openInGameMenuBtn: document.getElementById('open-ingamemenu-btn'),
      sbTeamLobbyBtn: document.getElementById('sb-team-lobby-btn'),
      endgameTimerPill: document.getElementById('endgame-timer-pill'),
      endgamePauseTimerBtn: document.getElementById('endgame-pause-timer-btn'),
      deathRespawnBanner: document.getElementById('death-respawn-banner'),
      deathRespawnTitle: document.getElementById('death-respawn-title'),
      deathRespawnTimer: document.getElementById('death-respawn-timer'),
      deathRespawnHint: document.getElementById('death-respawn-hint'),
      deathRespawnNowBtn: document.getElementById('death-respawn-now-btn'),
      deathSpectateBtn: document.getElementById('death-spectate-btn'),
      deathLoadoutBtn: document.getElementById('death-loadout-btn'),
      teamLobbyModal: document.getElementById('team-lobby-modal'),
      lobbyMapLabel: document.getElementById('lobby-map-label'),
      lobbyModeLabel: document.getElementById('lobby-mode-label'),
      lobbyReadyStatus: document.getElementById('lobby-ready-status'),
      lobbyJoinTeam1Btn: document.getElementById('lobby-join-team1-btn'),
      lobbyJoinTeam2Btn: document.getElementById('lobby-join-team2-btn'),
      lobbyTeam1Count: document.getElementById('lobby-team1-count'),
      lobbyTeam2Count: document.getElementById('lobby-team2-count'),
      lobbyTeam1List: document.getElementById('lobby-team1-list'),
      lobbyTeam2List: document.getElementById('lobby-team2-list'),
      lobbyTeam0List: document.getElementById('lobby-team0-list'),
      lobbyMapImg: document.getElementById('lobby-map-img'),
      lobbyReqCmdrBtn: document.getElementById('lobby-req-cmdr-btn'),
      lobbyResignCmdrBtn: document.getElementById('lobby-resign-cmdr-btn'),
      lobbyPromoteBtn: document.getElementById('lobby-promote-btn'),
      lobbySpecBtn: document.getElementById('lobby-spec-btn'),
      lobbyChatLog: document.getElementById('lobby-chat-log'),
      lobbyChatForm: document.getElementById('lobby-chat-form'),
      lobbyChatInput: document.getElementById('lobby-chat-input'),
      lobbyMenuBtn: document.getElementById('lobby-menu-btn'),
      lobbyVoteBtn: document.getElementById('lobby-vote-btn'),
      lobbyLoadoutBtn: document.getElementById('lobby-loadout-btn'),
      lobbyPlayBtn: document.getElementById('lobby-play-btn'),
      inGameMenuModal: document.getElementById('ingamemenu-modal'),
      inGameMenuPanel: document.getElementById('ingamemenu-panel'),
      igmResumeBtn: document.getElementById('igm-resume-btn'),
      igmLobbyBtn: document.getElementById('igm-lobby-btn'),
      igmLoadoutBtn: document.getElementById('igm-loadout-btn'),
      igmScoreboardBtn: document.getElementById('igm-scoreboard-btn'),
      igmOptionsBtn: document.getElementById('igm-options-btn'),
      igmConsoleBtn: document.getElementById('igm-console-btn'),
      igmHelpBtn: document.getElementById('igm-help-btn'),
      igmDisconnectBtn: document.getElementById('igm-disconnect-btn'),
      igmMatchSummary: document.getElementById('igm-match-summary'),
      igmDisconnectConfirm: document.getElementById('igm-disconnect-confirm'),
      igmConfirmYesBtn: document.getElementById('igm-confirm-yes-btn'),
      igmConfirmNoBtn: document.getElementById('igm-confirm-no-btn'),
      loadingScreen: document.getElementById('loading-screen'),
      loadingModeBadge: document.getElementById('loading-mode-badge'),
      loadingTitle: document.getElementById('loading-title'),
      loadingSubtitle: document.getElementById('loading-subtitle'),
      loadingMapImg: document.getElementById('loading-map-img'),
      loadingMapBadge: document.getElementById('loading-map-badge'),
      loadingMapMeta: document.getElementById('loading-map-meta'),
      loadingStepsList: document.getElementById('loading-steps-list'),
      loadingServerTelemetry: document.getElementById('loading-server-telemetry'),
      loadingServerAddr: document.getElementById('loading-server-addr'),
      loadingServerRtt: document.getElementById('loading-server-rtt'),
      loadingServerPlayers: document.getElementById('loading-server-players'),
      loadingStageLabel: document.getElementById('loading-stage-label'),
      loadingProgressPct: document.getElementById('loading-progress-pct'),
      loadingProgressBar: document.getElementById('loading-progress-bar'),
      loadingDetailLine: document.getElementById('loading-detail-line'),
      loadingErrorBox: document.getElementById('loading-error-box'),
      loadingErrorText: document.getElementById('loading-error-text'),
      loadingTipText: document.getElementById('loading-tip-text'),
      loadingRetryBtn: document.getElementById('loading-retry-btn'),
      loadingCancelBtn: document.getElementById('loading-cancel-btn'),
    };

    // Ensure new modal/overlay elements start hidden in both browser and headless mock DOM
    this.els.optionsModal?.classList?.add('hidden');
    this.els.scoreboardModal?.classList?.add('hidden');
    this.els.consoleModal?.classList?.add('hidden');
    this.els.helpCodexPanel?.classList?.add('hidden');
    this.els.helpCreditsPanel?.classList?.add('hidden');
    this.els.tutorialHudCard?.classList?.add('hidden');
    this.els.loadingScreen?.classList?.add('hidden');
    this._loadingHideGen = 0;
    this._loadingSteps = [];
    this._loadingStepEls = new Map();
    this._loadingProgress = 0;
    this._loadingTipIdx = 0;
    this.els.activeVoteBanner?.classList?.add('hidden');
    this.els.voiceCalloutMenu?.classList?.add('hidden');
    this.els.gameoverScoreboardWrap?.classList?.add('hidden');
    this.els.chatInputBar?.classList?.add('hidden');
    this.els.drxConnectionPill?.classList?.add('hidden');
    this.els.teamLobbyModal?.classList?.add('hidden');
    this.els.inGameMenuModal?.classList?.add('hidden');
    this.els.igmDisconnectConfirm?.classList?.add('hidden');
    this.els.deathRespawnBanner?.classList?.add('hidden');
    this._endgameCountdownSec = 30;
    this._endgameCountdownPaused = false;
    this._lastEndgameTickMs = 0;

    this._tipIndex = 0;
    this._listeningKeybindAction = null;
    this._activeCodexCategory = 'archives';
    this.activePresetSlot = 1;
    if (!globalThis.__savageLoadoutPresets) {
      globalThis.__savageLoadoutPresets = {};
    }

    this.currentSettings = {
      quality: 'ultra',
      todPreset: 'noon',
      fov: 74,
      foliage: true,
      weather: true,
      showFps: true,
      hdNomadModel: false,
      masterVolume: 100,
      sfxVolume: 100,
      musicVolume: 34,
      announcer: true,
      sensitivity: 1.0,
      invertY: false,
      cameraMode: 'auto',
      crosshairStyle: 'savage',
      crosshairColor: 'gold',
      keybinds: { ...(DEFAULT_KEYBINDS || {}) },
    };

    this.selectedClassId = null;
    this.selectedSpawnId = null;
    this.selectedWeaponId = null;
    this.selectedUtilityId = null;
    this.selectedItemId = null;
    this.selectedPackId = null;
    // Official Silverback free-form 3-slot item inventory (Slots 3, 4, 5 accept any item in any order)
    this.selectedItemSlots = [null, null, null];
    this._loadoutStructKey = '';
    this._loadoutRefs = { spawns: [], weapons: [], utilities: [], items: [], packs: [], units: [] };
    this._activeLoadoutWorld = null;
    this.lastEventKey = '';
    this._lastScoreboardSig = '';
    this.manifestIcons = {};
    this.manifestGui = {};
    this.manifestPortraits = {};
    this.guiSprites = {};
    this.overheadImages = {};
    this.currentWorldHalf = WORLD_HALF;
    this.cmdButtons = { build: [], tech: [], workerBtn: null, powers: [] };

    this._bindStaticButtons();
    this.syncOptionsControls(this.currentSettings);
    this.renderCodexEntries('archives');
  }

  setOfficialAssets(manifest, overheadImages) {
    this.manifestIcons = (manifest && manifest.icons) || {};
    this.manifestGui = (manifest && manifest.gui) || {};
    this.manifestPortraits = (manifest && manifest.portraits) || {};
    this.overheadImages = overheadImages || {};

    if (typeof Image === 'function') {
      if (!this._nullOverheadImg) {
        const nullOv = new Image();
        nullOv.onload = () => {
          this._lastMiniMap = '';
        };
        nullOv.src = './assets/gui/null_overhead.png';
        this._nullOverheadImg = nullOv;
      }
      const spriteKeys = [
        'xhair_ranged',
        'xhair_melee',
        'mm_friend_arrow',
        'mm_friend_bldg',
        'mm_enemy_bldg',
        'mm_friend_officer',
        'mm_rally_flag',
        'gold_icon',
      ];
      for (const sk of spriteKeys) {
        const url = this._getGuiUrl(sk);
        if (url && !this.guiSprites[sk]) {
          const img = new Image();
          img.src = url;
          this.guiSprites[sk] = img;
        }
      }
    }
    // Rebuild Commander grids & Loadout structure if an active world was rendered before manifest ready
    if (this._activeLoadoutWorld) {
      this._loadoutStructKey = '';
      if (this.els.cmdBuildGrid && this.els.cmdBuildGrid.querySelectorAll && !this.els.cmdBuildGrid.querySelector('img')) {
        this._buildCommanderGrids(this._activeLoadoutWorld);
      }
      if (this.els.loadoutModal && !this.els.loadoutModal.classList.contains('hidden')) {
        this.refreshLoadout(this._activeLoadoutWorld);
      }
    }
  }

  _getIconUrl(iconKey) {
    if (!iconKey) return null;
    if (this.manifestIcons) {
      const url = this.manifestIcons[iconKey];
      if (typeof url === 'string' && url.startsWith('./assets/icons/')) {
        return url;
      }
    }
    if (/^[a-z0-9_]+$/i.test(String(iconKey))) {
      return `./assets/icons/${iconKey}.png`;
    }
    return null;
  }

  _getGuiUrl(guiKey) {
    if (!guiKey || !this.manifestGui) return null;
    const url = this.manifestGui[guiKey];
    if (typeof url === 'string' && url.startsWith('./assets/gui/')) {
      return url;
    }
    return null;
  }

  _getPortraitUrl(unitId) {
    if (!unitId) return null;
    const fromManifest = this.manifestPortraits && this.manifestPortraits[unitId];
    if (typeof fromManifest === 'string' && fromManifest.startsWith('./assets/gui/portrait_')) {
      return fromManifest;
    }
    if (/^[a-z0-9_]+$/.test(unitId)) {
      return `./assets/gui/portrait_${unitId}.png`;
    }
    return null;
  }

  _isSpriteReady(guiKey) {
    const img = this.guiSprites && this.guiSprites[guiKey];
    return Boolean(img && img.complete && img.naturalWidth > 0);
  }

  _makeIconEl(iconKey, cls = 'drx-icon-sm') {
    const url = this._getIconUrl(iconKey);
    if (!url) return null;
    const img = document.createElement('img');
    img.className = cls;
    img.alt = '';
    img.src = url;
    return img;
  }

  _updateImgIcon(imgEl, iconKey) {
    if (!imgEl) return;
    const url = this._getIconUrl(iconKey);
    if (url) {
      if (imgEl.getAttribute('src') !== url) imgEl.setAttribute('src', url);
      imgEl.classList.remove('hidden');
    } else {
      imgEl.classList.add('hidden');
    }
  }

  _updateSafeAssetImg(imgEl, url) {
    if (!imgEl || typeof url !== 'string' || !url.startsWith('./assets/')) return;
    if (imgEl.getAttribute('src') !== url) {
      imgEl.setAttribute('src', url);
    }
  }

  _bindStaticButtons() {
    const bindBtn = (el, fn) => {
      if (!el) return;
      el.addEventListener('click', (ev) => {
        if (ev && ev.currentTarget && typeof ev.currentTarget.blur === 'function') {
          ev.currentTarget.blur();
        }
        fn(ev);
      });
    };
    bindBtn(this.els.slot1Btn, () => this.cb.onSelectSlot?.(1));
    bindBtn(this.els.slot2Btn, () => this.cb.onSelectSlot?.(2));
    const bindItemSlot = (btn, slotNum, nextSwapSlot) => {
      if (!btn) return;
      bindBtn(btn, (ev) => {
        if (ev?.shiftKey) {
          this.cb.onSwapSlots?.(slotNum, nextSwapSlot);
        } else {
          this.cb.onSelectSlot?.(slotNum);
        }
      });
      if (typeof btn.addEventListener === 'function') {
        btn.addEventListener('contextmenu', (ev) => {
          ev.preventDefault?.();
          this.cb.onDropSlot?.(slotNum);
        });
      }
    };
    bindItemSlot(this.els.slot3Btn, 3, 4);
    bindItemSlot(this.els.slot4Btn, 4, 5);
    bindItemSlot(this.els.slot5Btn, 5, 3);
    bindBtn(this.els.slotArmoryBtn, () => this.cb.onOpenLoadout?.());
    bindBtn(this.els.duelNextBtn, () => {
      if (typeof this.cb.onDuelNextChallenger === 'function') this.cb.onDuelNextChallenger();
    });
    bindBtn(this.els.duelMeleeBtn, () => {
      if (typeof this.cb.onDuelToggleMeleeOnly === 'function') this.cb.onDuelToggleMeleeOnly();
    });
    bindBtn(this.els.duelSummaryBtn, () => {
      if (this._activeLoadoutWorld) this.showGameOver(this._activeLoadoutWorld);
    });
    bindBtn(this.els.duelRematchBtn, () => {
      if (typeof this.cb.onDuelRematch === 'function') this.cb.onDuelRematch();
    });
    bindBtn(this.els.duelMenuBtn, () => {
      if (typeof this.cb.onDuelReturnMenu === 'function') this.cb.onDuelReturnMenu();
    });
    bindBtn(this.els.resumeDuelBtn, () => {
      this.els.gameoverModal.classList.add('hidden');
      if (typeof this.cb.onResumeDuelArena === 'function') this.cb.onResumeDuelArena();
    });
    bindBtn(this.els.closeLoadoutBtn, () => this.hideLoadout());
    bindBtn(this.els.primaryDeployBtn, () => {
      if (this._activeLoadoutWorld) this.deploySelectedLoadout(this._activeLoadoutWorld);
    });
    bindBtn(this.els.spawnCommanderBtn, () => {
      if (typeof this.cb.onSpawnCommander === 'function') this.cb.onSpawnCommander();
    });
    bindBtn(this.els.cmdRotateBtn, () => {
      if (typeof this.cb.onRotateBuild === 'function') this.cb.onRotateBuild();
    });
    bindBtn(document.getElementById('open-loadout-btn'), () => this.cb.onOpenLoadout?.());
    bindBtn(document.getElementById('open-help-btn'), () => this.toggleHelp(true));
    bindBtn(document.getElementById('close-help-btn'), () => this.toggleHelp(false));
    bindBtn(this.els.openInGameMenuBtn, () => this.cb.onOpenInGameMenu?.() || this.openInGameMenu());
    bindBtn(this.els.enterLobbyBtn, () => this.cb.onEnterTeamLobbyFromMenu?.());
    bindBtn(this.els.specPrevBtn, () => this.cb.onSpecPrev?.());
    bindBtn(this.els.specNextBtn, () => this.cb.onSpecNext?.());
    bindBtn(this.els.specFreecamBtn, () => this.cb.onSpecToggleFreecam?.());
    bindBtn(this.els.specTeamHumanBtn, () => this.cb.onJoinTeam?.(1));
    bindBtn(this.els.specTeamBeastBtn, () => this.cb.onJoinTeam?.(2));
    bindBtn(this.els.deathRespawnNowBtn, () => this.cb.onRespawnNow?.());
    bindBtn(this.els.deathSpectateBtn, () => this.cb.onDeathSpectate?.());
    bindBtn(this.els.deathLoadoutBtn, () => this.cb.onOpenLoadout?.());

    // Team Selection Lobby Controls (ui_lobby.cfg)
    bindBtn(this.els.lobbyJoinTeam1Btn, () => {
      this.cb.onJoinTeam?.(1);
      if (this._activeLoadoutWorld) this.renderTeamLobby(this._activeLoadoutWorld);
    });
    bindBtn(this.els.lobbyJoinTeam2Btn, () => {
      this.cb.onJoinTeam?.(2);
      if (this._activeLoadoutWorld) this.renderTeamLobby(this._activeLoadoutWorld);
    });
    bindBtn(this.els.lobbySpecBtn, () => {
      this.hideTeamLobby();
      this.cb.onJoinTeam?.(0);
    });
    bindBtn(this.els.lobbyReqCmdrBtn, () => this.cb.onLobbyRequestCommander?.());
    bindBtn(this.els.lobbyResignCmdrBtn, () => this.cb.onLobbyResignCommander?.());
    bindBtn(this.els.lobbyPromoteBtn, () => {
      this.cb.onRequestOfficer?.();
      if (this._activeLoadoutWorld) this.renderTeamLobby(this._activeLoadoutWorld);
    });
    bindBtn(this.els.lobbyMenuBtn, () => {
      this.hideTeamLobby();
      this.openInGameMenu();
    });
    bindBtn(this.els.lobbyVoteBtn, () => {
      this.hideTeamLobby();
      this.toggleScoreboard(true);
    });
    bindBtn(this.els.lobbyLoadoutBtn, () => {
      this.hideTeamLobby();
      this.cb.onOpenLoadout?.();
    });
    bindBtn(this.els.lobbyPlayBtn, () => this.cb.onLobbyPlay?.());
    if (this.els.lobbyChatForm) {
      this.els.lobbyChatForm.addEventListener('submit', (ev) => {
        ev.preventDefault();
        const txt = this.els.lobbyChatInput ? this.els.lobbyChatInput.value.trim() : '';
        if (!txt) return;
        this.els.lobbyChatInput.value = '';
        this.cb.onSendLobbyChat?.(txt);
        if (this._activeLoadoutWorld) this.renderTeamLobby(this._activeLoadoutWorld);
      });
    }
    if (typeof document.querySelectorAll === 'function') {
      const lobbySqBtns = document.querySelectorAll('.lobby-sq-btn');
      if (lobbySqBtns && lobbySqBtns.length) {
        for (const sqBtn of lobbySqBtns) {
          bindBtn(sqBtn, () => {
            const sq = sqBtn.dataset?.squad || sqBtn.getAttribute?.('data-squad') || 'alpha';
            if (typeof this.cb.onAssignSquad === 'function') this.cb.onAssignSquad(sq);
            else if (this._activeLoadoutWorld?.assignSquad && this._activeLoadoutWorld.player) {
              this._activeLoadoutWorld.assignSquad(this._activeLoadoutWorld.player, sq);
            }
            if (this._activeLoadoutWorld) this.renderTeamLobby(this._activeLoadoutWorld);
          });
        }
      }
      const tutLaunchBtns = document.querySelectorAll('.tutorial-launch-btn');
      if (tutLaunchBtns && tutLaunchBtns.length) {
        for (const tlBtn of tutLaunchBtns) {
          bindBtn(tlBtn, () => {
            const trackId = tlBtn.dataset?.tuttrack || tlBtn.getAttribute?.('data-tuttrack') || 'human_basic';
            const mapId = tlBtn.dataset?.tutmap || tlBtn.getAttribute?.('data-tutmap') || 'xr_tutorial_h1';
            const faction = tlBtn.dataset?.tutfaction || tlBtn.getAttribute?.('data-tutfaction') || 'human';
            this.cb.onLaunchTutorial?.(trackId, mapId, faction);
          });
        }
      }
    }

    // In-Game Menu Controls (ui_ingamemenu.cfg)
    bindBtn(this.els.igmResumeBtn, () => this.cb.onResumeFromInGameMenu?.() || this.hideInGameMenu());
    bindBtn(this.els.igmLobbyBtn, () => {
      this.hideInGameMenu();
      this.openTeamLobby(this._activeLoadoutWorld);
    });
    bindBtn(this.els.igmLoadoutBtn, () => {
      this.hideInGameMenu();
      this.cb.onOpenLoadout?.();
    });
    bindBtn(this.els.igmScoreboardBtn, () => {
      this.hideInGameMenu();
      this.toggleScoreboard(true);
    });
    bindBtn(this.els.igmOptionsBtn, () => {
      this.hideInGameMenu();
      this.toggleOptionsModal(true);
    });
    bindBtn(this.els.igmConsoleBtn, () => {
      this.hideInGameMenu();
      this.toggleConsoleModal(true);
    });
    bindBtn(this.els.igmHelpBtn, () => {
      this.hideInGameMenu();
      this.toggleHelp(true);
    });
    bindBtn(this.els.igmDisconnectBtn, () => {
      this.els.igmDisconnectConfirm?.classList?.remove('hidden');
    });
    bindBtn(this.els.igmConfirmNoBtn, () => {
      this.els.igmDisconnectConfirm?.classList?.add('hidden');
    });
    bindBtn(this.els.igmConfirmYesBtn, () => {
      this.hideInGameMenu();
      this.cb.onDuelReturnMenu?.();
    });
    bindBtn(this.els.sbTeamLobbyBtn, () => {
      this.toggleScoreboard(false);
      this.openTeamLobby(this._activeLoadoutWorld);
    });
    bindBtn(this.els.endgamePauseTimerBtn, () => {
      this._endgameCountdownPaused = !this._endgameCountdownPaused;
      if (this.els.endgamePauseTimerBtn) {
        this._setText(this.els.endgamePauseTimerBtn, this._endgameCountdownPaused ? 'Resume Timer' : 'Pause Timer');
      }
    });
    bindBtn(this.els.loadingCancelBtn, () => {
      this.cb.onCancelLoading?.();
    });
    bindBtn(this.els.loadingRetryBtn, () => {
      this.cb.onRetryLoading?.();
    });

    // REQ-061: Classic DRX Main Menu Navigation Tabs (ui_menu.cfg)
    if (typeof document.querySelectorAll === 'function') {
      const menuTabBtns = document.querySelectorAll('#menu-nav-tabs [data-menutab]');
      if (menuTabBtns && menuTabBtns.length) {
        for (const mtBtn of menuTabBtns) {
          bindBtn(mtBtn, () => {
            const tabId = mtBtn.dataset?.menutab || mtBtn.getAttribute?.('data-menutab') || 'skirmish';
            this.switchMenuTab(tabId);
          });
        }
      }
    }
    if (this.els.menuNavTabs) {
      this.els.menuNavTabs.addEventListener('click', (ev) => {
        const target = ev?.target;
        const btn =
          target && typeof target.closest === 'function'
            ? target.closest('[data-menutab]')
            : target;
        const tabId = btn?.dataset?.menutab || (btn && btn.getAttribute?.('data-menutab'));
        if (tabId) this.switchMenuTab(tabId);
      });
    }

    // REQ-061: DRX Live Server Browser — Refresh, Connect, Filter, Manual Address
    bindBtn(this.els.drxRefreshBtn, () => this.renderDrxServerList());
    this._bindDrxAuthEvents();
    this.refreshDrxAuthStatus();
    bindBtn(this.els.drxConnectBtn, () => {
      const rows = this.els.drxServerRows;
      const sel = rows && typeof rows.querySelector === 'function'
        ? rows.querySelector('.drx-row-selected')
        : null;
      const addr = sel ? (sel.dataset?.addr || sel.getAttribute?.('data-addr') || '') : '';
      if (addr) this.connectToDrxServer(addr);
    });
    bindBtn(this.els.drxManualConnectBtn, () => {
      const addr = (this.els.drxManualAddr && this.els.drxManualAddr.value) || '';
      if (addr.trim()) this.connectToDrxServer(addr.trim());
    });
    if (this.els.drxManualAddr) {
      this.els.drxManualAddr.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') {
          const addr = this.els.drxManualAddr.value || '';
          if (addr.trim()) this.connectToDrxServer(addr.trim());
        }
      });
    }
    if (typeof document.querySelectorAll === 'function') {
      const drxFilterBtns = document.querySelectorAll('.drx-filter-btn');
      if (drxFilterBtns && drxFilterBtns.length) {
        for (const fb of drxFilterBtns) {
          bindBtn(fb, () => {
            const filter = fb.dataset?.drxfilter || fb.getAttribute?.('data-drxfilter') || 'all';
            for (const f of drxFilterBtns) this._setClass(f, 'active', false);
            this._setClass(fb, 'active', true);
            this.renderDrxServerList(filter);
          });
        }
      }
    }

    // Options Modal Controls (ui_options.cfg)
    bindBtn(this.els.closeOptionsBtn, () => this.toggleOptionsModal(false));
    bindBtn(this.els.resetOptionsBtn, () => {
      const defaults = {
        quality: 'ultra',
        todPreset: 'noon',
        fov: 74,
        foliage: true,
        weather: true,
        showFps: true,
        hdNomadModel: false,
        masterVolume: 100,
        sfxVolume: 100,
        musicVolume: 34,
        announcer: true,
        sensitivity: 1.0,
        invertY: false,
        cameraMode: 'auto',
        crosshairStyle: 'savage',
        crosshairColor: 'gold',
        keybinds: { ...(DEFAULT_KEYBINDS || {}) },
      };
      this.syncOptionsControls(defaults);
      this.callbacks.onResetSettings?.();
      this.callbacks.onUpdateSettings?.(this.currentSettings);
    });

    // Built-in .benchmark Controls (fps.benchmark & rts.benchmark)
    bindBtn(this.els.runFpsBenchmarkBtn, () => this.runBenchmarkFromUi('fps'));
    bindBtn(this.els.runRtsBenchmarkBtn, () => this.runBenchmarkFromUi('rts'));

    // Keybind Remapper Controls (default_playerkeys.cfg)
    const bindKeybindBtn = (btn) => {
      if (!btn) return;
      bindBtn(btn, () => {
        const action = btn.dataset?.action || btn.getAttribute?.('data-action');
        if (!action) return;
        this._listeningKeybindAction = action;
        this._setClass(btn, 'listening', true);
        const label = KEYBIND_ACTION_LABELS[action] || action;
        this._setText(btn, `${label}: Press any key...`);
      });
    };
    if (typeof document.querySelectorAll === 'function') {
      const kbBtns = document.querySelectorAll('.keybind-remap-btn');
      if (kbBtns && kbBtns.length) {
        for (const kbBtn of kbBtns) {
          bindKeybindBtn(kbBtn);
        }
      }
    }
    if (this.els.keybindRemapGrid) {
      this.els.keybindRemapGrid.addEventListener('click', (ev) => {
        const target = ev?.target;
        const btn =
          target && typeof target.closest === 'function'
            ? target.closest('.keybind-remap-btn')
            : target;
        const action = btn?.dataset?.action || (btn && btn.getAttribute?.('data-action'));
        if (action) {
          this._listeningKeybindAction = action;
          this._setClass(btn, 'listening', true);
          const label = KEYBIND_ACTION_LABELS[action] || action;
          this._setText(btn, `${label}: Press any key...`);
        }
      });
    }
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener(
        'keydown',
        (ev) => {
          if (!this._listeningKeybindAction) return;
          ev.preventDefault?.();
          ev.stopPropagation?.();
          const action = this._listeningKeybindAction;
          this._listeningKeybindAction = null;
          const code = ev.code || ev.key || 'KeyW';
          this.rebindKeyFromUi(action, code);
        },
        true
      );
    }

    // Help Modal Tabs & Archive / .object / .state Codex Filters
    if (typeof document.querySelectorAll === 'function') {
      const helpTabBtns = document.querySelectorAll('#help-tabs [data-helptab]');
      if (helpTabBtns && helpTabBtns.length) {
        for (const hBtn of helpTabBtns) {
          bindBtn(hBtn, () => {
            const tabId = hBtn.dataset?.helptab || hBtn.getAttribute?.('data-helptab') || 'controls';
            this.switchHelpTab(tabId);
          });
        }
      }
    }
    if (this.els.helpTabs) {
      this.els.helpTabs.addEventListener('click', (ev) => {
        const target = ev?.target;
        const btn =
          target && typeof target.closest === 'function'
            ? target.closest('[data-helptab]')
            : target;
        const tabId = btn?.dataset?.helptab || (btn && btn.getAttribute?.('data-helptab'));
        if (tabId) this.switchHelpTab(tabId);
      });
    }
    bindBtn(this.els.codexFilterArchives, () => this.renderCodexEntries('archives'));
    bindBtn(this.els.codexFilterObjects, () => this.renderCodexEntries('objects'));
    bindBtn(this.els.codexFilterStates, () => this.renderCodexEntries('states'));

    // Iteration 7 (REQ-057): Commander Worker Task Assignment & Structure Salvage
    const handleWorkerTask = (taskType) => {
      if (typeof this.callbacks.onAssignWorkersTask === 'function') {
        this.callbacks.onAssignWorkersTask(taskType);
      } else if (
        this._activeLoadoutWorld &&
        typeof this._activeLoadoutWorld.assignWorkersToTask === 'function'
      ) {
        this._activeLoadoutWorld.assignWorkersToTask('ally', taskType);
      }
    };
    bindBtn(this.els.cmdWorkersGoldBtn, () => handleWorkerTask('gold'));
    bindBtn(this.els.cmdWorkersStoneBtn, () => handleWorkerTask('redstone'));
    bindBtn(this.els.cmdWorkersRepairBtn, () => handleWorkerTask('repair'));
    bindBtn(this.els.cmdDemolishBldgBtn, () => {
      if (typeof this.callbacks.onDemolishSelectedBuilding === 'function') {
        this.callbacks.onDemolishSelectedBuilding();
      } else if (
        this._activeLoadoutWorld &&
        typeof this._activeLoadoutWorld.demolishBuilding === 'function'
      ) {
        this._activeLoadoutWorld.demolishBuilding(
          'ally',
          this._activeLoadoutWorld.selectedBuilding?.id || null
        );
      }
    });

    // Iteration 8 (REQ-058): Interactive 2D Spawn-Map Canvas & Saved Loadout Presets (1..3)
    bindBtn(this.els.presetSlot1Btn, () => this.applyLoadoutPreset(1));
    bindBtn(this.els.presetSlot2Btn, () => this.applyLoadoutPreset(2));
    bindBtn(this.els.presetSlot3Btn, () => this.applyLoadoutPreset(3));
    bindBtn(this.els.savePresetBtn, () => this.saveLoadoutPreset(this.activePresetSlot || 1));

    // Official Silverback ui_create_inventory_shop_slot.cfg ("giveback $_index$"):
    const pendingReqCancel = document.getElementById('unit-pending-request-cancel-btn');
    if (pendingReqCancel) {
      bindBtn(pendingReqCancel, () => {
        this._pendingLoadoutRequest = null;
        const pPanel = document.getElementById('unit-pending-request-panel');
        if (pPanel) pPanel.classList.add('hidden');
        if (typeof this.callbacks.onCancelRequestObject === 'function') {
          this.callbacks.onCancelRequestObject();
        }
      });
    }
    // Clicking any equipped slot in the bottom-right inventory strip unequips/refunds it immediately!
    if (Array.isArray(this.els.loadoutInvSlots)) {
      const givebackSlot = (slotNum) => {
        const w = this._activeLoadoutWorld;
        if (!w) return;
        const f = FACTIONS[w.allyFaction];
        if (!f) return;
        if (slotNum === 2) {
          const selU = f.units.find((u) => u.id === this.selectedClassId) || f.units[0];
          this.selectedWeaponId = selU?.defaultWeapon || f.weaponPool[0];
        } else if (slotNum === 3) {
          this.selectedItemSlots[0] = null;
          this.selectedUtilityId = null;
        } else if (slotNum === 4) {
          this.selectedItemSlots[1] = null;
          this.selectedItemId = null;
        } else if (slotNum === 5) {
          this.selectedItemSlots[2] = null;
          this.selectedPackId = null;
        }
        if (w.drxRemoteActive && !w.isNativeDemo && typeof this.callbacks.onGivebackSlot === 'function') {
          this.callbacks.onGivebackSlot(slotNum);
        }
        this._syncLoadoutState(w);
      };
      for (const entry of this.els.loadoutInvSlots) {
        if (!entry?.btn) continue;
        bindBtn(entry.btn, () => givebackSlot(entry.slot));
        if (typeof entry.btn.addEventListener === 'function') {
          entry.btn.addEventListener('contextmenu', (ev) => {
            ev.preventDefault?.();
            givebackSlot(entry.slot);
          });
        }
      }
    }

    if (this.els.respawnMapCanvas) {
      this.els.respawnMapCanvas.addEventListener('click', (ev) => {
        const w = this._activeLoadoutWorld;
        if (!w || typeof w.getSpawnBuildings !== 'function') return;
        const spawners = w.getSpawnBuildings('ally') || [];
        if (!spawners.length) return;
        const rect =
          typeof this.els.respawnMapCanvas.getBoundingClientRect === 'function'
            ? this.els.respawnMapCanvas.getBoundingClientRect()
            : { left: 0, top: 0, width: 180, height: 180 };
        const nx = (ev.clientX - rect.left) / Math.max(1, rect.width || 180);
        const nz = (ev.clientY - rect.top) / Math.max(1, rect.height || 180);
        const half = w.worldHalf || this.currentWorldHalf || WORLD_HALF;
        const wx = (nx * 2 - 1) * half;
        const wz = (nz * 2 - 1) * half;
        let bestSp = spawners[0];
        let bestDist = Infinity;
        for (const sp of spawners) {
          const d = Math.hypot((sp.x || 0) - wx, (sp.z || 0) - wz);
          if (d < bestDist) {
            bestDist = d;
            bestSp = sp;
          }
        }
        if (bestSp) {
          this.selectedSpawnId = bestSp.id;
          this._syncLoadoutState(w);
          this.renderRespawnMapCanvas(w);
        }
      });
    }

    // Iteration 9 (REQ-059): s2demo Match Replay Controls (#demo-controls-bar)
    bindBtn(this.els.demoRecordBtn, () => this.triggerDemoAction('record'));
    bindBtn(this.els.demoPlayBtn, () => this.triggerDemoAction('play'));
    bindBtn(this.els.demoStopBtn, () => this.triggerDemoAction('stop'));

    const handleOptChange = () => {
      const next = this._readOptionsFromDom();
      this.syncOptionsControls(next);
      this.callbacks.onUpdateSettings?.(this.currentSettings);
    };
    const optInputs = [
      this.els.optQualitySelect,
      this.els.optTodSelect,
      this.els.optFovSlider,
      this.els.optFoliageToggle,
      this.els.optWeatherToggle,
      this.els.optFpsToggle,
      this.els.optHdNomadToggle,
      this.els.optMasterVol,
      this.els.optSfxVol,
      this.els.optMusicVol,
      this.els.optAnnouncerToggle,
      this.els.optSensSlider,
      this.els.optInvertYToggle,
      this.els.optCameraModeSelect,
      this.els.optCrosshairStyle,
      this.els.optCrosshairColor,
    ];
    for (const ctrl of optInputs) {
      if (!ctrl) continue;
      ctrl.addEventListener('input', handleOptChange);
      ctrl.addEventListener('change', handleOptChange);
    }
    if (this.els.todSelect) {
      this.els.todSelect.addEventListener('change', () => {
        const tod = this.els.todSelect.value || 'noon';
        this.syncOptionsControls({ ...this.currentSettings, todPreset: tod });
        this.callbacks.onUpdateSettings?.(this.currentSettings);
      });
    }

    // Binary Tip Ticker (ui_tips.cfg / tips.str)
    bindBtn(this.els.nextTipBtn, () => this.nextBinaryTip());

    // Guided Tutorial HUD Card (.gs & .trigger)
    if (this.els.tutorialTrackSelect) {
      this.els.tutorialTrackSelect.addEventListener('change', () => {
        const trackId = this.els.tutorialTrackSelect.value || 'human_basic';
        if (typeof this.callbacks.onSelectTutorialTrack === 'function') {
          this.callbacks.onSelectTutorialTrack(trackId);
        } else if (
          this._activeLoadoutWorld &&
          typeof this._activeLoadoutWorld.selectTutorialTrack === 'function'
        ) {
          this._activeLoadoutWorld.selectTutorialTrack(trackId);
        }
      });
    }
    bindBtn(this.els.tutorialNextStepBtn, () => {
      if (typeof this.callbacks.onAdvanceTutorialStep === 'function') {
        this.callbacks.onAdvanceTutorialStep();
      } else if (
        this._activeLoadoutWorld &&
        typeof this._activeLoadoutWorld.advanceTutorialStep === 'function'
      ) {
        this._activeLoadoutWorld.advanceTutorialStep();
      }
    });

    // Silverback Developer Console ([~] / [Backquote])
    bindBtn(this.els.consoleBtn, () => this.toggleConsoleModal());
    bindBtn(this.els.closeConsoleBtn, () => this.toggleConsoleModal(false));
    bindBtn(this.els.consoleSubmitBtn, () => this.submitConsoleCommand());
    if (this.els.consoleInput) {
      this.els.consoleInput.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          this.submitConsoleCommand();
        }
      });
    }
    if (typeof document.querySelectorAll === 'function') {
      const presetBtns = document.querySelectorAll('.console-preset-btn');
      if (presetBtns && presetBtns.length) {
        for (const pBtn of presetBtns) {
          bindBtn(pBtn, () => {
            const cmd = pBtn.dataset?.cmd || pBtn.getAttribute?.('data-cmd');
            if (cmd) this.submitConsoleCommand(cmd);
          });
        }
      }
    }

    // Scoreboard Modal Controls + Squad / Officer Orders & Vote Controls
    bindBtn(this.els.closeScoreboardBtn, () => this.toggleScoreboard(false));
    bindBtn(this.els.sbPromoteOfficerBtn, () => {
      if (typeof this.callbacks.onRequestOfficer === 'function') {
        this.callbacks.onRequestOfficer();
      } else if (
        this._activeLoadoutWorld &&
        typeof this._activeLoadoutWorld.promoteUnitToOfficer === 'function' &&
        this._activeLoadoutWorld.player
      ) {
        this._activeLoadoutWorld.promoteUnitToOfficer(this._activeLoadoutWorld.player);
      }
      if (this._activeLoadoutWorld) this.renderScoreboard(this._activeLoadoutWorld);
    });
    bindBtn(this.els.sbToggleCommanderBtn, () => {
      this.toggleScoreboard(false);
      this.callbacks.onSpawnCommander?.();
    });

    const handleAssignSquad = (squadId) => {
      if (typeof this.callbacks.onAssignSquad === 'function') {
        this.callbacks.onAssignSquad(squadId);
      } else if (
        this._activeLoadoutWorld &&
        typeof this._activeLoadoutWorld.assignSquad === 'function'
      ) {
        this._activeLoadoutWorld.assignSquad(this._activeLoadoutWorld.player, squadId);
      }
      this._setClass(this.els.sbSquadAlphaBtn, 'active', squadId === 'alpha');
      this._setClass(this.els.sbSquadBravoBtn, 'active', squadId === 'bravo');
      this._setClass(this.els.sbSquadSiegeBtn, 'active', squadId === 'siege');
      if (this._activeLoadoutWorld) this.renderScoreboard(this._activeLoadoutWorld);
    };
    bindBtn(this.els.sbSquadAlphaBtn, () => handleAssignSquad('alpha'));
    bindBtn(this.els.sbSquadBravoBtn, () => handleAssignSquad('bravo'));
    bindBtn(this.els.sbSquadSiegeBtn, () => handleAssignSquad('siege'));

    const handleOfficerOrder = (orderType) => {
      if (typeof this.callbacks.onOfficerOrder === 'function') {
        this.callbacks.onOfficerOrder(orderType);
      } else if (
        this._activeLoadoutWorld &&
        typeof this._activeLoadoutWorld.issueOfficerOrder === 'function'
      ) {
        this._activeLoadoutWorld.issueOfficerOrder(orderType);
      }
    };
    bindBtn(this.els.sbOrderFollowBtn, () => handleOfficerOrder('follow_me'));
    bindBtn(this.els.sbOrderAttackBtn, () => handleOfficerOrder('attack_hq'));
    bindBtn(this.els.sbOrderDefendBtn, () => handleOfficerOrder('defend_hq'));

    bindBtn(this.els.sbCallVoteBtn, () => {
      const voteType = this.els.sbVoteSelect?.value || 'elect_commander';
      if (typeof this.callbacks.onCallVote === 'function') {
        this.callbacks.onCallVote(voteType);
      } else if (
        this._activeLoadoutWorld &&
        typeof this._activeLoadoutWorld.callVote === 'function'
      ) {
        this._activeLoadoutWorld.callVote(voteType);
      }
    });
    bindBtn(this.els.voteYesBtn, () => {
      if (typeof this.callbacks.onCastVote === 'function') {
        this.callbacks.onCastVote(true);
      } else if (
        this._activeLoadoutWorld &&
        typeof this._activeLoadoutWorld.castVote === 'function'
      ) {
        this._activeLoadoutWorld.castVote(true);
      }
    });
    bindBtn(this.els.voteNoBtn, () => {
      if (typeof this.callbacks.onCastVote === 'function') {
        this.callbacks.onCastVote(false);
      } else if (
        this._activeLoadoutWorld &&
        typeof this._activeLoadoutWorld.castVote === 'function'
      ) {
        this._activeLoadoutWorld.castVote(false);
      }
    });

    // Quick Voice Callouts Menu (script/standard/voice/*.voice)
    if (this.els.voiceCalloutMenu) {
      this.els.voiceCalloutMenu.addEventListener('click', (ev) => {
        const target = ev?.target;
        const btn =
          target && typeof target.closest === 'function'
            ? target.closest('.voice-callout-item')
            : target;
        const calloutId = btn?.dataset?.callout || (btn && btn.getAttribute?.('data-callout'));
        if (calloutId) {
          this.triggerVoiceCallout(calloutId);
        }
      });
    }
    if (typeof document.querySelectorAll === 'function') {
      const voiceBtns = document.querySelectorAll('.voice-callout-item');
      if (voiceBtns && voiceBtns.length) {
        for (const vBtn of voiceBtns) {
          bindBtn(vBtn, () => {
            const calloutId = vBtn.dataset?.callout || vBtn.getAttribute?.('data-callout');
            if (calloutId) this.triggerVoiceCallout(calloutId);
          });
        }
      }
      const tabBtns = document.querySelectorAll('#endgame-tabs [data-tab]');
      if (tabBtns && tabBtns.length) {
        for (const tBtn of tabBtns) {
          bindBtn(tBtn, () => {
            const tabId = tBtn.dataset?.tab || tBtn.getAttribute?.('data-tab') || 'overview';
            this.switchEndgameTab(tabId);
          });
        }
      }
    }
    if (this.els.endgameTabs) {
      this.els.endgameTabs.addEventListener('click', (ev) => {
        const target = ev?.target;
        const btn =
          target && typeof target.closest === 'function'
            ? target.closest('[data-tab]')
            : target;
        const tabId = btn?.dataset?.tab || (btn && btn.getAttribute?.('data-tab'));
        if (tabId) this.switchEndgameTab(tabId);
      });
    }

    this.minimapCanvas.addEventListener('mousedown', (ev) => {
      const rect = this.minimapCanvas.getBoundingClientRect();
      const nx = (ev.clientX - rect.left) / rect.width;
      const nz = (ev.clientY - rect.top) / rect.height;
      const half = this.currentWorldHalf || WORLD_HALF;
      const wx = (nx * 2 - 1) * half;
      const wz = (nz * 2 - 1) * half;
      this.cb.onMinimapClick?.(wx, wz, ev.button);
    });
    this.minimapCanvas.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  _readOptionsFromDom() {
    const cur = this.currentSettings;
    const fovNum = Number(this.els.optFovSlider?.value ?? cur.fov);
    const masterNum = Number(this.els.optMasterVol?.value ?? cur.masterVolume);
    const sfxNum = Number(this.els.optSfxVol?.value ?? cur.sfxVolume);
    const musicNum = Number(this.els.optMusicVol?.value ?? cur.musicVolume);
    const sensRaw = Number(this.els.optSensSlider?.value ?? Math.round(cur.sensitivity * 100));
    return {
      quality: this.els.optQualitySelect?.value || cur.quality || 'ultra',
      todPreset: this.els.optTodSelect?.value || cur.todPreset || 'noon',
      fov: Number.isFinite(fovNum) && fovNum >= 60 ? fovNum : 74,
      foliage:
        this.els.optFoliageToggle && typeof this.els.optFoliageToggle.checked === 'boolean'
          ? this.els.optFoliageToggle.checked
          : cur.foliage,
      weather:
        this.els.optWeatherToggle && typeof this.els.optWeatherToggle.checked === 'boolean'
          ? this.els.optWeatherToggle.checked
          : cur.weather,
      showFps:
        this.els.optFpsToggle && typeof this.els.optFpsToggle.checked === 'boolean'
          ? this.els.optFpsToggle.checked
          : cur.showFps,
      hdNomadModel:
        this.els.optHdNomadToggle && typeof this.els.optHdNomadToggle.checked === 'boolean'
          ? this.els.optHdNomadToggle.checked
          : Boolean(cur.hdNomadModel),
      masterVolume: Number.isFinite(masterNum) ? masterNum : 100,
      sfxVolume: Number.isFinite(sfxNum) ? sfxNum : 100,
      musicVolume: Number.isFinite(musicNum) ? musicNum : 34,
      announcer:
        this.els.optAnnouncerToggle && typeof this.els.optAnnouncerToggle.checked === 'boolean'
          ? this.els.optAnnouncerToggle.checked
          : cur.announcer,
      sensitivity: Number.isFinite(sensRaw) && sensRaw > 0 ? Number((sensRaw / 100).toFixed(2)) : 1.0,
      invertY:
        this.els.optInvertYToggle && typeof this.els.optInvertYToggle.checked === 'boolean'
          ? this.els.optInvertYToggle.checked
          : cur.invertY,
      cameraMode: this.els.optCameraModeSelect?.value || cur.cameraMode || 'auto',
      crosshairStyle: this.els.optCrosshairStyle?.value || cur.crosshairStyle || 'savage',
      crosshairColor: this.els.optCrosshairColor?.value || cur.crosshairColor || 'gold',
      keybinds: { ...(DEFAULT_KEYBINDS || {}), ...(cur.keybinds || {}) },
    };
  }

  syncOptionsControls(settings = {}) {
    this.currentSettings = {
      ...this.currentSettings,
      ...(settings || {}),
      keybinds: {
        ...(DEFAULT_KEYBINDS || {}),
        ...(this.currentSettings?.keybinds || {}),
        ...(settings?.keybinds || {}),
      },
    };
    const s = this.currentSettings;
    if (this.els.optQualitySelect) this.els.optQualitySelect.value = s.quality || 'ultra';
    if (this.els.optTodSelect) this.els.optTodSelect.value = s.todPreset || 'noon';
    if (this.els.todSelect && s.todPreset) this.els.todSelect.value = s.todPreset;
    if (this.els.optFovSlider) this.els.optFovSlider.value = String(Math.round(s.fov || 74));
    this._setText(this.els.optFovVal, `${Math.round(s.fov || 74)}°`);
    if (this.els.optFoliageToggle) this.els.optFoliageToggle.checked = Boolean(s.foliage);
    if (this.els.optWeatherToggle) this.els.optWeatherToggle.checked = Boolean(s.weather);
    if (this.els.optFpsToggle) this.els.optFpsToggle.checked = Boolean(s.showFps);
    if (this.els.optHdNomadToggle) this.els.optHdNomadToggle.checked = Boolean(s.hdNomadModel);

    if (this.els.optMasterVol) this.els.optMasterVol.value = String(Math.round(s.masterVolume ?? 100));
    this._setText(this.els.optMasterVolVal, `${Math.round(s.masterVolume ?? 100)}%`);
    if (this.els.optSfxVol) this.els.optSfxVol.value = String(Math.round(s.sfxVolume ?? 100));
    this._setText(this.els.optSfxVolVal, `${Math.round(s.sfxVolume ?? 100)}%`);
    if (this.els.optMusicVol) this.els.optMusicVol.value = String(Math.round(s.musicVolume ?? 34));
    this._setText(this.els.optMusicVolVal, `${Math.round(s.musicVolume ?? 34)}%`);
    if (this.els.optAnnouncerToggle) this.els.optAnnouncerToggle.checked = Boolean(s.announcer);

    const sensNum = Number(s.sensitivity ?? 1.0);
    if (this.els.optSensSlider) this.els.optSensSlider.value = String(Math.round(sensNum * 100));
    this._setText(this.els.optSensVal, `${sensNum.toFixed(2)}x`);
    if (this.els.optInvertYToggle) this.els.optInvertYToggle.checked = Boolean(s.invertY);
    if (this.els.optCameraModeSelect) this.els.optCameraModeSelect.value = s.cameraMode || 'auto';
    if (this.els.optCrosshairStyle) this.els.optCrosshairStyle.value = s.crosshairStyle || 'savage';
    if (this.els.optCrosshairColor) this.els.optCrosshairColor.value = s.crosshairColor || 'gold';

    if (this.els.crosshair) {
      const chStyle = s.crosshairStyle || 'savage';
      const chColor = s.crosshairColor || 'gold';
      if (this.els.crosshair.dataset) {
        this.els.crosshair.dataset.style = chStyle;
        this.els.crosshair.dataset.color = chColor;
      }
      if (typeof this.els.crosshair.setAttribute === 'function') {
        this.els.crosshair.setAttribute('data-style', chStyle);
        this.els.crosshair.setAttribute('data-color', chColor);
      }
    }

    const kbMap = s.keybinds || DEFAULT_KEYBINDS || {};
    for (const [act, label] of Object.entries(KEYBIND_ACTION_LABELS)) {
      const btnEl = document.getElementById(`keybind-btn-${act}`);
      if (btnEl) {
        this._setClass(btnEl, 'listening', false);
        this._setText(btnEl, `${label}: ${kbMap[act] || ''}`);
      }
    }

    const hideFps = !Boolean(s.showFps);
    this._setClass(this.els.perfPill, 'hidden', hideFps);
    this._setClass(this.els.fpsCounter, 'hidden', hideFps);
  }

  rebindKeyFromUi(action, keyCode) {
    if (!action || !keyCode) return null;
    const nextBinds = {
      ...(DEFAULT_KEYBINDS || {}),
      ...(this.currentSettings?.keybinds || {}),
      [action]: keyCode,
    };
    this.syncOptionsControls({ ...this.currentSettings, keybinds: nextBinds });
    if (typeof this.callbacks.onRebindKey === 'function') {
      this.callbacks.onRebindKey(action, keyCode);
    } else {
      this.callbacks.onUpdateSettings?.(this.currentSettings);
    }
    return nextBinds;
  }

  runBenchmarkFromUi(mode = 'fps') {
    let res = null;
    if (typeof this.callbacks.onRunBenchmark === 'function') {
      res = this.callbacks.onRunBenchmark(mode);
    } else if (typeof this.callbacks.onExecConsole === 'function') {
      const out = this.callbacks.onExecConsole(`benchmark ${mode}`);
      res = { summary: out };
    }
    const summaryText =
      res && typeof res === 'object'
        ? res.summary ||
          `${res.mode || `${mode}.benchmark`}: ${res.avgFps ?? 60} Avg FPS (Min ${res.minFps ?? 58} FPS) • Sim ${res.simMs ?? 0.4}ms • Render ${res.renderMs ?? 0.8}ms (${res.framesSampled ?? 60} frames)`
        : String(res || `${mode}.benchmark completed`);
    this._setText(this.els.benchmarkResultText, summaryText);
    return res;
  }

  switchHelpTab(tabId = 'controls') {
    const isCodex = tabId === 'codex';
    const isCredits = tabId === 'credits';
    this._setClass(this.els.helpControlsPanel, 'hidden', isCodex || isCredits);
    this._setClass(this.els.helpCodexPanel, 'hidden', !isCodex);
    this._setClass(this.els.helpCreditsPanel, 'hidden', !isCredits);
    if (this.els.helpTabs && this.els.helpTabs.children) {
      for (const child of this.els.helpTabs.children) {
        const cTab = child.dataset?.helptab || child.getAttribute?.('data-helptab');
        this._setClass(child, 'active', cTab === tabId);
      }
    }
    if (isCodex) {
      this.renderCodexEntries(this._activeCodexCategory || 'archives');
    }
  }

  // REQ-061: Classic DRX Main Menu Navigation Tab Switcher (ui_menu.cfg)
  switchMenuTab(tabId = 'skirmish') {
    const menuScreen = document.getElementById('menu-screen');
    const skirmishPanel = menuScreen && typeof menuScreen.querySelector === 'function'
      ? menuScreen.querySelector('.battlefield-config-panel:not(.mp-lobby-panel):not(.drx-sb-panel):not(.tutorial-stage-panel)')
      : null;
    const mpPanel = document.getElementById('multiplayer-lobby-box');
    const drxPanel = this.els.drxServerBrowser;
    const tutStagePanel = this.els.menuTutorialPanel;
    const teamSelectRow = menuScreen && typeof menuScreen.querySelector === 'function'
      ? menuScreen.querySelector('.team-select-row')
      : null;

    // Hide all switchable panels first
    if (skirmishPanel) this._setClass(skirmishPanel, 'hidden', true);
    if (mpPanel) this._setClass(mpPanel, 'hidden', true);
    if (drxPanel) this._setClass(drxPanel, 'hidden', true);
    if (tutStagePanel) this._setClass(tutStagePanel, 'hidden', true);
    if (teamSelectRow) this._setClass(teamSelectRow, 'hidden', tabId === 'online' || tabId === 'tutorial');

    // Update active tab indicator
    if (this.els.menuNavTabs && this.els.menuNavTabs.children) {
      for (const child of this.els.menuNavTabs.children) {
        const cTab = child.dataset?.menutab || child.getAttribute?.('data-menutab');
        this._setClass(child, 'active', cTab === tabId);
      }
    }

    if (tabId === 'online') {
      if (drxPanel) this._setClass(drxPanel, 'hidden', false);
      this.renderDrxServerList();
    } else if (tabId === 'skirmish') {
      if (skirmishPanel) this._setClass(skirmishPanel, 'hidden', false);
    } else if (tabId === 'tutorial') {
      if (tutStagePanel) this._setClass(tutStagePanel, 'hidden', false);
      else if (skirmishPanel) this._setClass(skirmishPanel, 'hidden', false);
    } else if (tabId === 'options') {
      if (skirmishPanel) this._setClass(skirmishPanel, 'hidden', false);
      this.toggleOptionsModal(true);
    } else if (tabId === 'credits') {
      if (skirmishPanel) this._setClass(skirmishPanel, 'hidden', false);
      this.toggleHelp(true);
      this.switchHelpTab('credits');
    }
  }

  // REQ-061: Render DRX Live Server List from /api/drx_servers (or demo packet data)
  renderDrxServerList(filter = 'all') {
    const rows = this.els.drxServerRows;
    const statusEl = this.els.drxSbStatusText;
    if (!rows) return;

    // Fetch live DRX server list from /api/drx_servers (server.py bridge)
    if (typeof fetch === 'function') {
      if (statusEl) this._setText(statusEl, 'Querying Savage DRX masterserver (masterserver.newerth.com)...');
      fetch(bridgeApiUrl('/api/drx_servers'), { credentials: bridgeFetchCredentials() })
        .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
        .then((data) => {
          const servers = (Array.isArray(data && data.servers) ? data.servers : []).filter(
            (s) => s && s.reachable !== false && Number(s.ping ?? 0) >= 0
          );
          if (typeof this.callbacks.onDrxServersLoaded === 'function') {
            this.callbacks.onDrxServersLoaded(servers);
          }
          const hiddenOffline = Number(data && data.filteredOffline) || 0;
          if (statusEl) {
            const hiddenNote = hiddenOffline > 0 ? ` (${hiddenOffline} offline hidden)` : '';
            this._setText(statusEl, servers.length
              ? `${servers.length} live server(s) online${hiddenNote} — click a row then CONNECT TO SERVER`
              : 'No reachable live servers found. Click Refresh or enter a Direct IP:Port address.');
          }
          this._populateDrxRows(rows, servers, filter);
        })
        .catch(() => {
          // Static hosting (e.g. GitHub Pages) has no local server.py bridge — fall back to the bundled server snapshot
          return fetch('./assets/drx_servers_snapshot.json')
            .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
            .then((data) => {
              const servers = Array.isArray(data && data.servers) ? data.servers : [];
              if (typeof this.callbacks.onDrxServersLoaded === 'function') {
                this.callbacks.onDrxServersLoaded(servers);
              }
              if (statusEl) {
                this._setText(
                  statusEl,
                  servers.length
                    ? `${servers.length} Savage DRX server(s) (static host snapshot — live UDP connect requires local ./run.sh bridge; Skirmish/Duel/Sandbox work directly in browser)`
                    : 'Unable to reach Savage DRX masterserver — click Refresh or enter a Direct IP:Port address.'
                );
              }
              this._populateDrxRows(rows, servers, filter);
            })
            .catch(() => {
              if (typeof this.callbacks.onDrxServersLoaded === 'function') {
                this.callbacks.onDrxServersLoaded([]);
              }
              if (statusEl) {
                this._setText(statusEl, 'Unable to reach Savage DRX masterserver — click Refresh or enter a Direct IP:Port address.');
              }
              this._populateDrxRows(rows, [], filter);
            });
        });
    } else {
      if (statusEl) this._setText(statusEl, 'Server browser requires network access');
    }
  }

  _populateDrxRows(tbody, servers, filter = 'all') {
    if (!tbody || typeof tbody.replaceChildren !== 'function') return;
    const filtered = servers.filter((s) => {
      if (filter === 'rts') return (s.mode || '').toLowerCase().includes('rts');
      if (filter === 'duel') return (s.mode || '').toLowerCase().includes('duel');
      if (filter === 'empty') {
        const parts = (s.players || '0/0').split('/');
        return parseInt(parts[0] || '0', 10) < parseInt(parts[1] || '1', 10);
      }
      return true;
    });
    const newRows = filtered.map((s) => {
      const tr = document.createElement('tr');
      tr.setAttribute('data-addr', s.addr || '');
      tr.addEventListener('click', () => {
        const allTr = tbody.querySelectorAll && tbody.querySelectorAll('tr');
        if (allTr) for (const r of allTr) r.classList.remove('drx-row-selected');
        tr.classList.add('drx-row-selected');
        if (this.els.drxManualAddr) this.els.drxManualAddr.value = s.addr || '';
        this.renderDrxLiveRoster(s.playerList || [], s);
      });
      const rawPing = typeof s.ping === 'number' ? s.ping : parseInt(s.ping, 10);
      const isUnreachable = s.reachable === false || (Number.isFinite(rawPing) && rawPing < 0);
      const ping = Number.isFinite(rawPing) ? rawPing : 0;
      const pingClass = isUnreachable
        ? 'drx-ping-high'
        : ping < 60
          ? 'drx-ping-low'
          : ping < 120
            ? 'drx-ping-mid'
            : 'drx-ping-high';
      const pingText = isUnreachable ? 'UNREACHABLE' : `${ping} ms`;
      const cells = [
        { text: isUnreachable ? `${s.name || '(Unknown)'} [UDP OFFLINE]` : (s.name || '(Unknown)') },
        { text: (s.map || '—').toUpperCase() },
        { text: s.mode || '—' },
        { text: s.players || '?/?' },
        { text: pingText, cls: pingClass },
        { text: s.addr || '—' },
      ];
      for (const c of cells) {
        const td = document.createElement('td');
        td.textContent = c.text;
        if (c.cls) td.className = c.cls;
        tr.appendChild(td);
      }
      return tr;
    });
    tbody.replaceChildren(...newRows);
    if (!newRows.length) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.setAttribute('colspan', '6');
      td.textContent = 'No servers match filter.';
      td.className = 'drx-ping-high';
      tr.appendChild(td);
      tbody.replaceChildren(tr);
    }
  }

  // REQ-061: Connect to a live Savage DRX server via /api/drx_servers WebSocket bridge
  connectToDrxServer(addr = '') {
    if (!addr) return;
    const statusEl = this.els.drxSbStatusText;
    if (statusEl) this._setText(statusEl, `Probing ${addr} & launching WebSocket Multiplayer Room...`);
    if (this.els.drxMapStatus) {
      this._setText(this.els.drxMapStatus, `Map Sync: Requesting ST_SERVER_INFO & .s2z map from ${addr}...`);
    }
    if (typeof this.callbacks.onConnectDrxServer === 'function') {
      this.callbacks.onConnectDrxServer(addr, { launchRoom: true });
    } else if (typeof this.callbacks.onExecConsole === 'function') {
      this.callbacks.onExecConsole(`connect ${addr}`);
    }
  }

  // REQ-062: Update Live DRX Server Connection Pill & Map Download Progress Banner
  setDrxConnectionStatus(info = {}) {
    const connected = Boolean(info && (info.connected || info.status === 'connected'));
    const serverName = info.serverName || info.name || info.addr || 'DRX Server';
    const mapName = info.world || info.map || '—';
    const ping = typeof info.ping === 'number' ? `${info.ping}ms` : '';
    const playersStr = info.players !== undefined ? `${info.players}` : '';
    if (this.els.drxConnectionPill) {
      const errTxt = !connected && info.message ? String(info.message) : '';
      this._setClass(this.els.drxConnectionPill, 'hidden', !connected && !info.mapStatus && !errTxt);
      this._setClass(this.els.drxConnectionPill, 'unsynced', !connected);
      const parts = connected
        ? [`DRX: ${serverName}`, mapName]
        : [`DRX OFFLINE: ${serverName}`, errTxt || info.mapStatus || 'Unreachable'];
      if (connected && playersStr) parts.push(`${playersStr}p`);
      if (connected && ping) parts.push(ping);
      this._setText(this.els.drxConnectionPill, parts.join(' • '));
    }
    if (this.els.drxMapStatus && info.mapStatus) {
      this._setText(this.els.drxMapStatus, info.mapStatus);
    }
    if (Array.isArray(info.roster)) {
      this.renderDrxLiveRoster(info.roster, info);
    }
  }

  setDrxSyncState(sync = {}) {
    const synced = Boolean(sync.synced);
    const entities = Number(sync.entityCount || 0);
    const players = Number(sync.playerCount || 0);
    const reason = String(sync.reason || '').trim();
    if (this.els.drxConnectionPill) {
      this._setClass(this.els.drxConnectionPill, 'hidden', false);
      this._setClass(this.els.drxConnectionPill, 'unsynced', !synced);
      const label = synced
        ? `DRX SYNC LIVE: ${entities} ent • ${players}p`
        : `DRX UNSYNCED (${players}p A2S): ${reason || 'No entity stream'}`;
      this._setText(this.els.drxConnectionPill, label);
    }
    if (this.els.drxMapStatus && reason) {
      this._setText(this.els.drxMapStatus, `Sync: ${reason} (entities=${entities}, A2S=${players})`);
    }
  }

  isChatOpen() {
    return Boolean(this.els.chatInputBar && !this.els.chatInputBar.classList.contains('hidden'));
  }

  openChatBar(initialText = '') {
    if (!this.els.chatInputBar) return;
    this._setClass(this.els.chatInputBar, 'hidden', false);
    if (this.els.chatInput) {
      this.els.chatInput.value = String(initialText || '');
      if (typeof this.els.chatInput.focus === 'function') this.els.chatInput.focus();
    }
  }

  closeChatBar() {
    if (!this.els.chatInputBar) return;
    this._setClass(this.els.chatInputBar, 'hidden', true);
    if (this.els.chatInput && typeof this.els.chatInput.blur === 'function') {
      this.els.chatInput.blur();
    }
  }

  readAndClearChatInput() {
    if (!this.els.chatInput) return '';
    const txt = String(this.els.chatInput.value || '').trim();
    this.els.chatInput.value = '';
    return txt;
  }

  // REQ-062: Render Live A2S_PLAYER / ST_SERVER_INFO Roster Chips (Safe DOM)
  renderDrxLiveRoster(players = [], serverInfo = {}) {
    const el = this.els.drxLiveRoster;
    if (!el || typeof el.replaceChildren !== 'function') return;
    if (!Array.isArray(players) || !players.length) {
      const label = serverInfo.name
        ? `${serverInfo.name} (${serverInfo.map || '—'}): ${serverInfo.players || '0/0'} players`
        : 'No active players reported by A2S_PLAYER.';
      const span = document.createElement('span');
      span.textContent = label;
      el.replaceChildren(span);
      return;
    }
    const chips = players.slice(0, 32).map((p) => {
      const chip = document.createElement('span');
      chip.className = 'drx-roster-chip';
      const pName = typeof p === 'string' ? p : p.name || 'Warrior';
      const score = typeof p === 'object' && typeof p.score === 'number' ? ` (${p.score})` : '';
      chip.textContent = `${pName}${score}`;
      return chip;
    });
    el.replaceChildren(...chips);
  }

  triggerDemoAction(action = 'record') {
    let res = null;
    if (typeof this.callbacks.onDemoAction === 'function') {
      res = this.callbacks.onDemoAction(action);
    } else if (typeof this.callbacks.onExecConsole === 'function') {
      const cmd = action === 'record' ? 'record' : action === 'play' ? 'playdemo' : 'stoprecord';
      const out = this.callbacks.onExecConsole(cmd);
      res = { summary: out };
    }
    const w = this._activeLoadoutWorld;
    const frameCount =
      res && typeof res === 'object' && typeof res.frameCount === 'number'
        ? res.frameCount
        : Array.isArray(w?.demoFrames)
          ? w.demoFrames.length
          : 0;
    const statusStr =
      res && typeof res === 'object' && res.summary
        ? res.summary
        : typeof res === 'string' && res
          ? res
          : action === 'record'
            ? `● Recording s2demo (${frameCount} frames)`
            : action === 'play'
              ? `▶ Playing s2demo (${frameCount} frames)`
              : `■ s2demo Stopped (${frameCount} frames)`;
    this._setText(this.els.demoStatusText, statusStr);
    return res;
  }

  saveLoadoutPreset(slot = this.activePresetSlot || 1) {
    const slotNum = Math.max(1, Math.min(3, Number(slot) || 1));
    this.activePresetSlot = slotNum;
    if (!globalThis.__savageLoadoutPresets) {
      globalThis.__savageLoadoutPresets = {};
    }
    const preset = {
      slot: slotNum,
      classId: this.selectedClassId,
      weaponId: this.selectedWeaponId,
      utilityId: this.selectedUtilityId,
      itemId: this.selectedItemId,
      packId: this.selectedPackId,
    };
    globalThis.__savageLoadoutPresets[String(slotNum)] = preset;
    this._setClass(this.els.presetSlot1Btn, 'active', slotNum === 1);
    this._setClass(this.els.presetSlot2Btn, 'active', slotNum === 2);
    this._setClass(this.els.presetSlot3Btn, 'active', slotNum === 3);
    return preset;
  }

  applyLoadoutPreset(slot = 1, world = this._activeLoadoutWorld) {
    const slotNum = Math.max(1, Math.min(3, Number(slot) || 1));
    this.activePresetSlot = slotNum;
    this._setClass(this.els.presetSlot1Btn, 'active', slotNum === 1);
    this._setClass(this.els.presetSlot2Btn, 'active', slotNum === 2);
    this._setClass(this.els.presetSlot3Btn, 'active', slotNum === 3);
    const store = globalThis.__savageLoadoutPresets || {};
    const preset = store[String(slotNum)] || null;
    if (preset) {
      if (preset.classId) this.selectedClassId = preset.classId;
      if (preset.weaponId) this.selectedWeaponId = preset.weaponId;
      if (preset.utilityId) this.selectedUtilityId = preset.utilityId;
      if (preset.itemId) this.selectedItemId = preset.itemId;
      if (preset.packId) this.selectedPackId = preset.packId;
      if (world) {
        this._syncLoadoutState(world);
      }
    }
    return preset;
  }

  renderRespawnMapCanvas(world = this._activeLoadoutWorld) {
    const w = world || this._activeLoadoutWorld;
    const canvas = this.els.respawnMapCanvas;
    if (!w || !canvas || typeof canvas.getContext !== 'function') return false;
    const ctx = canvas.getContext('2d');
    if (!ctx) return false;
    const size = canvas.width || 180;
    const half = w.worldHalf || this.currentWorldHalf || WORLD_HALF;
    const toMap = (wx) => ((wx + half) / (half * 2)) * size;

    ctx.fillStyle = '#2b3f2f';
    ctx.fillRect(0, 0, size, size);
    const ovImg = w.mapDef?.id && this.overheadImages ? this.overheadImages[w.mapDef.id] : null;
    const nullOv =
      this._nullOverheadImg && this._nullOverheadImg.complete && this._nullOverheadImg.naturalWidth > 0
        ? this._nullOverheadImg
        : null;
    if (ovImg && ovImg.complete && ovImg.naturalWidth > 0) {
      ctx.save();
      ctx.globalAlpha = 0.88;
      ctx.drawImage(ovImg, 0, 0, size, size);
      ctx.restore();
    } else if (nullOv) {
      ctx.save();
      ctx.globalAlpha = 0.85;
      ctx.drawImage(nullOv, 0, 0, size, size);
      ctx.restore();
    }
    // Subtle tactical radar grid so spawn nodes are readable even before terrain cache renders
    ctx.save();
    ctx.strokeStyle = 'rgba(134, 239, 172, 0.14)';
    ctx.lineWidth = 1;
    for (let gi = 1; gi < 4; gi++) {
      const p = (size * gi) / 4;
      ctx.beginPath();
      ctx.moveTo(p, 0);
      ctx.lineTo(p, size);
      ctx.moveTo(0, p);
      ctx.lineTo(size, p);
      ctx.stroke();
    }
    ctx.restore();
    if (Array.isArray(w.buildings)) {
      for (const b of w.buildings) {
        if (!b || b.dead || b.hp <= 0) continue;
        ctx.fillStyle = b.team === 'ally' ? 'rgba(56, 189, 248, 0.65)' : 'rgba(248, 113, 113, 0.55)';
        ctx.fillRect(toMap(b.x || 0) - 2, toMap(b.z || 0) - 2, 4, 4);
      }
    }

    if (Array.isArray(w.mines)) {
      for (const m of w.mines) {
        if ((m.amount ?? 1) <= 0) continue;
        ctx.fillStyle = m.type === 'gold' ? '#facc15' : '#ef4444';
        ctx.beginPath();
        ctx.arc(toMap(m.x || 0), toMap(m.z || 0), 3.0, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    const spawners = typeof w.getSpawnBuildings === 'function' ? w.getSpawnBuildings('ally') : [];
    for (const sp of spawners) {
      const sx = toMap(sp.x || 0);
      const sz = toMap(sp.z || 0);
      const isSel = sp.id === this.selectedSpawnId;
      ctx.save();
      ctx.fillStyle = isSel ? '#4ade80' : '#38bdf8';
      ctx.beginPath();
      ctx.arc(sx, sz, sp.isHQ ? 6.5 : 5.0, 0, Math.PI * 2);
      ctx.fill();
      if (isSel) {
        ctx.strokeStyle = '#fde047';
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.arc(sx, sz, 9.5, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }
    return true;
  }

  renderCodexEntries(category = 'archives') {
    this._activeCodexCategory = category;
    this._setClass(this.els.codexFilterArchives, 'active', category === 'archives');
    this._setClass(this.els.codexFilterObjects, 'active', category === 'objects');
    this._setClass(this.els.codexFilterStates, 'active', category === 'states');
    if (!this.els.codexEntriesList) return [];
    const codexData = ARCHIVE_CODEX || {};
    const list = Array.isArray(codexData[category]) ? codexData[category] : [];
    this.els.codexEntriesList.replaceChildren();
    for (const item of list) {
      const card = document.createElement('div');
      card.className = 'codex-entry-card';
      const head = document.createElement('div');
      head.className = 'codex-entry-head';
      const titleEl = document.createElement('span');
      titleEl.className = 'codex-entry-title';
      titleEl.textContent = item.title || item.id || 'Archive Entry';
      const badgeEl = document.createElement('span');
      badgeEl.className = 'codex-entry-badge';
      badgeEl.textContent = item.id || category.toUpperCase();
      head.appendChild(titleEl);
      head.appendChild(badgeEl);
      const descEl = document.createElement('div');
      descEl.className = 'codex-entry-desc';
      descEl.textContent = item.summary || item.desc || '';
      card.appendChild(head);
      card.appendChild(descEl);
      this.els.codexEntriesList.appendChild(card);
    }
    return list;
  }

  nextBinaryTip() {
    this._tipIndex = ((this._tipIndex || 0) + 1) % BINARY_COMBAT_TIPS.length;
    const tip = BINARY_COMBAT_TIPS[this._tipIndex];
    this._setText(this.els.binaryTipText, tip);
    return tip;
  }

  toggleConsoleModal(force) {
    if (!this.els.consoleModal) return false;
    const show =
      typeof force === 'boolean' ? force : this.els.consoleModal.classList.contains('hidden');
    this.els.consoleModal.classList.toggle('hidden', !show);
    if (show && this.els.consoleInput && typeof this.els.consoleInput.focus === 'function') {
      this.els.consoleInput.focus();
    }
    return show;
  }

  appendConsoleLog(lines) {
    if (!this.els.consoleLog) return;
    const rawList = Array.isArray(lines) ? lines : String(lines ?? '').split('\n');
    for (const line of rawList) {
      if (!line && line !== '0') continue;
      const div = document.createElement('div');
      div.className = 'console-line';
      div.textContent = String(line);
      this.els.consoleLog.appendChild(div);
    }
    while (this.els.consoleLog.children && this.els.consoleLog.children.length > 60) {
      this.els.consoleLog.removeChild(this.els.consoleLog.children[0]);
    }
  }

  submitConsoleCommand(rawCmd) {
    const cmd = (
      rawCmd !== undefined ? String(rawCmd) : this.els.consoleInput?.value || ''
    ).trim();
    if (!cmd) return '';
    this.appendConsoleLog(`> ${cmd}`);
    let out = '';
    if (typeof this.callbacks.onExecConsole === 'function') {
      out = this.callbacks.onExecConsole(cmd);
    } else if (
      this._activeLoadoutWorld &&
      typeof this._activeLoadoutWorld.execCfgCommand === 'function'
    ) {
      out = this._activeLoadoutWorld.execCfgCommand(cmd);
    }
    if (out) {
      this.appendConsoleLog(out);
    }
    if (rawCmd === undefined && this.els.consoleInput) {
      this.els.consoleInput.value = '';
    }
    return out;
  }

  toggleOptionsModal(force) {
    if (!this.els.optionsModal) return false;
    const show =
      typeof force === 'boolean' ? force : this.els.optionsModal.classList.contains('hidden');
    this.els.optionsModal.classList.toggle('hidden', !show);
    if (show) {
      this.syncOptionsControls(this.currentSettings);
    }
    return show;
  }

  toggleScoreboard(force, world = null) {
    if (!this.els.scoreboardModal) return false;
    const show =
      typeof force === 'boolean' ? force : this.els.scoreboardModal.classList.contains('hidden');
    this.els.scoreboardModal.classList.toggle('hidden', !show);
    const w = world || this._activeLoadoutWorld;
    if (show && w) {
      this._lastScoreboardSig = '';
      this.renderScoreboard(w);
    }
    return show;
  }

  _collectTeamAndSpectatorRosters(w) {
    const squadIndexMap = { 1: 'alpha', 2: 'bravo', 3: 'siege' };
    const normalizeFromUnit = (u) => {
      const isSpec = Boolean(u.isSpectator);
      const isCmdr = !isSpec && Boolean(u.inCommanderSeat);
      return {
        clientNum: u.drxClientNum ?? null,
        teamNum: isSpec ? 0 : (u.team === (w.allyFaction === 'beast' ? 'ally' : 'enemy') ? 2 : 1),
        team: isSpec ? 'spectator' : u.team,
        isSpectator: isSpec,
        isPlayer: Boolean(u.isPlayer),
        isCommander: isCmdr,
        inCommanderSeat: isCmdr,
        isOfficer: !isSpec && Boolean(u.isOfficer),
        isWorker: Boolean(u.isWorker),
        squadId: u.squadId || '',
        name: u.name || u.classId || 'Unit',
        classLabel: isSpec ? 'Spectator' : (u.def?.name || u.classId || (u.isWorker ? 'Worker' : 'Warrior')),
        level: u.level || 1,
        kills: u.kills || 0,
        deaths: u.deaths || 0,
        bldgDamageDealt: Math.round(u.bldgDamageDealt || 0),
        econTotal: Math.round((u.goldGathered || 0) + (u.hpHealed || 0)),
        pingMs: u.pingMs ?? (u.isPlayer ? 12 : 18 + ((u.id || 1) * 7) % 34),
      };
    };

    const hasLiveRoster = Boolean(w.drxRemoteActive && Array.isArray(w.drxLivePlayers) && w.drxLivePlayers.length > 0);
    if (!hasLiveRoster) {
      const units = (w.units || []).filter((u) => !w.drxRemoteActive || !u.isWorker);
      const allyRows = units.filter((u) => !u.isSpectator && u.team === 'ally').map(normalizeFromUnit);
      const enemyRows = units.filter((u) => !u.isSpectator && u.team !== 'ally').map(normalizeFromUnit);
      const specRows = units.filter((u) => u.isSpectator).map(normalizeFromUnit);
      if (w.player?.isSpectator && !specRows.some((s) => s.isPlayer)) {
        specRows.unshift(normalizeFromUnit(w.player));
      }
      const humanSide = w.allyFaction === 'beast' ? enemyRows : allyRows;
      const beastSide = w.allyFaction === 'beast' ? allyRows : enemyRows;
      const team1CmdrRow = humanSide.find((r) => r.isCommander);
      const team2CmdrRow = beastSide.find((r) => r.isCommander);
      const allyFactionName = w.allyFaction === 'beast' ? 'beast' : 'human';
      return {
        usingLiveRoster: false,
        allyRows,
        enemyRows,
        team1Rows: humanSide.filter((r) => !r.isWorker),
        team2Rows: beastSide.filter((r) => !r.isWorker),
        specRows,
        team1CommanderName: team1CmdrRow ? `${team1CmdrRow.name}${team1CmdrRow.isPlayer ? ' (YOU)' : ''}` : (allyFactionName === 'human' ? 'Allied Commander' : 'Enemy Commander'),
        team2CommanderName: team2CmdrRow ? `${team2CmdrRow.name}${team2CmdrRow.isPlayer ? ' (YOU)' : ''}` : (allyFactionName === 'beast' ? 'Allied Commander' : 'Enemy Commander'),
      };
    }

    const units = w.units || [];
    const team1Rows = [];
    const team2Rows = [];
    const specRows = [];
    const seenClientNums = new Set();

    const localCid = w.drxLocalClientNum != null ? Number(w.drxLocalClientNum) : null;
    for (const lp of w.drxLivePlayers) {
      if (!lp) continue;
      if (lp.clientNum != null) seenClientNums.add(Number(lp.clientNum));
      const rawTeam = Number(lp.team);
      const teamNum = Number.isFinite(rawTeam) ? rawTeam : (lp.isSpectator ? 0 : 1);
      const isSpec = Boolean(lp.isSpectator || teamNum === 0);
      const isLocal = Boolean(
        lp.isLocal ||
        (localCid != null && lp.clientNum != null && Number(lp.clientNum) === localCid) ||
        (w.player?.drxEntId != null && lp.clientNum != null && Number(lp.clientNum) === Number(w.player.drxEntId)) ||
        (w.drxLivePlayers.length === 1 && w.player?.isSpectator && isSpec)
      );
      const matchedUnit = isLocal
        ? w.player
        : units.find(
            (u) =>
              !u.isPlayer &&
              ((lp.clientNum != null && u.drxClientNum === lp.clientNum) ||
                (lp.entityIndex != null && lp.entityIndex > 0 && u.drxEntityId === lp.entityIndex))
          );
      const isCmdr = !isSpec && Boolean(lp.isCommander || (isLocal && w.player?.inCommanderSeat && !w.player?.isSpectator));
      const sqNum = Number(lp.squad || 0);
      const squadId = sqNum > 0 ? (squadIndexMap[sqNum] || `s${sqNum}`) : (matchedUnit?.squadId || '');
      const unitLabel = matchedUnit?.def?.name || lp.typeName || matchedUnit?.classId || '';
      const row = {
        clientNum: lp.clientNum ?? null,
        teamNum,
        team: isSpec ? 'spectator' : ((teamNum === 2) === (w.allyFaction === 'beast') ? 'ally' : 'enemy'),
        isSpectator: isSpec,
        isPlayer: Boolean(isLocal || matchedUnit?.isPlayer),
        isCommander: isCmdr,
        inCommanderSeat: isCmdr,
        isOfficer: !isSpec && Boolean(lp.isOfficer || matchedUnit?.isOfficer),
        isWorker: false,
        squadId,
        name: lp.name || matchedUnit?.name || 'Warrior',
        classLabel: isSpec ? 'Spectator' : (unitLabel || 'Unspawned'),
        level: matchedUnit?.level || 1,
        kills: Number.isFinite(Number(lp.kills)) ? Number(lp.kills) : (Number.isFinite(Number(lp.score)) ? Number(lp.score) : (matchedUnit?.kills || 0)),
        deaths: Number.isFinite(Number(lp.deaths)) ? Number(lp.deaths) : (matchedUnit?.deaths || 0),
        bldgDamageDealt: Math.round(Number.isFinite(Number(lp.damage)) ? Number(lp.damage) : (matchedUnit?.bldgDamageDealt || 0)),
        econTotal: Math.round(Math.max(Number(lp.gold) || 0, (matchedUnit?.goldGathered || 0) + (matchedUnit?.hpHealed || 0))),
        pingMs: Number.isFinite(Number(lp.ping)) ? Number(lp.ping) : (matchedUnit?.pingMs ?? (isLocal ? 12 : 25)),
      };
      if (isSpec) specRows.push(row);
      else if (teamNum === 2) team2Rows.push(row);
      else team1Rows.push(row);
    }

    if (w.player?.isSpectator && !specRows.some((r) => r.isPlayer)) {
      specRows.unshift(normalizeFromUnit(w.player));
    }

    const allyIsBeast = w.allyFaction === 'beast';
    const allyRows = allyIsBeast ? team2Rows : team1Rows;
    const enemyRows = allyIsBeast ? team1Rows : team2Rows;

    const getCmdrName = (teamNum, rows) => {
      const fromRow = rows.find((r) => r.isCommander);
      if (fromRow) return `${fromRow.name}${fromRow.isPlayer ? ' (YOU)' : ''}`;
      const stat = w.drxTeamStats?.[String(teamNum)] || w.drxTeamStats?.[teamNum];
      if (stat?.commanderName) return stat.commanderName;
      return 'No Commander';
    };

    return {
      usingLiveRoster: true,
      allyRows,
      enemyRows,
      team1Rows,
      team2Rows,
      specRows,
      team1CommanderName: getCmdrName(1, team1Rows),
      team2CommanderName: getCmdrName(2, team2Rows),
    };
  }

  refreshOpenTeamModals(world = null) {
    const w = world || this._activeLoadoutWorld;
    if (!w) return;
    if (this.els.scoreboardModal && !this.els.scoreboardModal.classList.contains('hidden')) {
      this.renderScoreboard(w);
    }
    if (this.els.teamLobbyModal && !this.els.teamLobbyModal.classList.contains('hidden')) {
      this.renderTeamLobby(w);
    }
  }

  renderScoreboard(world) {
    const w = world || this._activeLoadoutWorld;
    if (!w) return;
    const totalSecs = Math.floor(w.time || 0);
    const mins = String(Math.floor(totalSecs / 60)).padStart(2, '0');
    const secs = String(totalSecs % 60).padStart(2, '0');
    this._setText(this.els.sbMatchTime, `${mins}:${secs}`);

    const mapName = w.mapDef?.name ? w.mapDef.name.split('—')[0].trim().toUpperCase() : 'EDEN2';
    const modeLabel = w.tutorialState?.active
      ? 'GUIDED TUTORIAL (.GS)'
      : w.sandboxMode
        ? 'PRACTICE / SANDBOX'
        : w.duelState?.active
          ? '1V1 DUEL ARENA'
          : w.drxRemoteActive
            ? 'DRX MULTIPLAYER'
            : w.scriptMode && w.scriptMode !== 'standard'
              ? `${String(w.scriptMode).toUpperCase()} MODE`
              : 'RTS BATTLE';
    this._setText(this.els.sbMatchTitle, `${mapName} — ${modeLabel} SCOREBOARD [TAB]`);

    const curSquad = w.player?.squadId || 'alpha';
    this._setClass(this.els.sbSquadAlphaBtn, 'active', curSquad === 'alpha');
    this._setClass(this.els.sbSquadBravoBtn, 'active', curSquad === 'bravo');
    this._setClass(this.els.sbSquadSiegeBtn, 'active', curSquad === 'siege');

    const allyF = FACTIONS[w.allyFaction] || FACTIONS.human;
    const enemyF = FACTIONS[w.enemyFaction] || FACTIONS.beast;
    const allyTeam = w.teams?.ally || { tier: 1, gold: 0, hq: null };
    const enemyTeam = w.teams?.enemy || { tier: 1, gold: 0, hq: null };

    const rosters = this._collectTeamAndSpectatorRosters(w);
    const sortUnits = (arr) =>
      [...arr].sort((a, b) => {
        if (a.isPlayer !== b.isPlayer) return a.isPlayer ? -1 : 1;
        if (Boolean(a.isCommander) !== Boolean(b.isCommander)) return a.isCommander ? -1 : 1;
        if (Boolean(a.isOfficer) !== Boolean(b.isOfficer)) return a.isOfficer ? -1 : 1;
        if (Boolean(a.isWorker) !== Boolean(b.isWorker)) return a.isWorker ? 1 : -1;
        return (b.kills || 0) - (a.kills || 0) || (b.level || 1) - (a.level || 1);
      });

    const sortedAlly = sortUnits(rosters.allyRows);
    const sortedEnemy = sortUnits(rosters.enemyRows);

    const allyKills = sortedAlly.reduce((acc, u) => acc + (u.kills || 0), 0);
    const enemyKills = sortedEnemy.reduce((acc, u) => acc + (u.kills || 0), 0);
    const allyHqPct = allyTeam.hq
      ? Math.max(0, Math.round((allyTeam.hq.hp / Math.max(1, allyTeam.hq.maxHp)) * 100))
      : 100;
    const enemyHqPct = enemyTeam.hq
      ? Math.max(0, Math.round((enemyTeam.hq.hp / Math.max(1, enemyTeam.hq.maxHp)) * 100))
      : 100;

    const allyTeamNum = w.allyFaction === 'beast' ? 2 : 1;
    const enemyTeamNum = allyTeamNum === 1 ? 2 : 1;
    const allyStat = w.drxTeamStats?.[String(allyTeamNum)] || w.drxTeamStats?.[allyTeamNum];
    const enemyStat = w.drxTeamStats?.[String(enemyTeamNum)] || w.drxTeamStats?.[enemyTeamNum];
    const allyCmdrName = allyTeamNum === 1 ? rosters.team1CommanderName : rosters.team2CommanderName;
    const enemyCmdrName = enemyTeamNum === 1 ? rosters.team1CommanderName : rosters.team2CommanderName;
    const allyGold = Math.floor(allyStat?.gold ?? allyTeam.gold ?? 0);
    const enemyGold = Math.floor(enemyStat?.gold ?? enemyTeam.gold ?? 0);

    const allyTag = w.player?.isSpectator ? `TEAM ${allyTeamNum}` : 'ALLIED';
    const enemyTag = w.player?.isSpectator ? `TEAM ${enemyTeamNum}` : 'ENEMY';
    this._setText(this.els.sbAllyFaction, `${allyTag} ${allyF.name.toUpperCase()} (${sortedAlly.length})`);
    this._setText(
      this.els.sbAllyMeta,
      `Cmdr: ${allyCmdrName} • Tier ${TIER_ROMAN[allyTeam.tier] || 'I'} • ${allyF.hqName} ${allyHqPct}%`
    );
    this._setText(
      this.els.sbAllyTotals,
      `${allyKills} Kills • ${allyGold} Gold`
    );

    this._setText(this.els.sbEnemyFaction, `${enemyTag} ${enemyF.name.toUpperCase()} (${sortedEnemy.length})`);
    this._setText(
      this.els.sbEnemyMeta,
      `Cmdr: ${enemyCmdrName} • Tier ${TIER_ROMAN[enemyTeam.tier] || 'I'} • ${enemyF.hqName} ${enemyHqPct}%`
    );
    this._setText(
      this.els.sbEnemyTotals,
      `${enemyKills} Kills • ${enemyGold} Gold`
    );

    const populateRows = (tbody, unitsList) => {
      if (!tbody) return;
      tbody.replaceChildren();
      for (const u of unitsList) {
        const tr = document.createElement('tr');
        tr.className = u.isPlayer
          ? 'sb-row sb-row-player'
          : u.isOfficer
            ? 'sb-row sb-row-officer'
            : 'sb-row';
        const squadTag = u.squadId ? ` [${String(u.squadId).toUpperCase()}]` : '';
        const rankStr = u.isSpectator
          ? 'Spectator'
          : (u.isCommander || u.inCommanderSeat)
            ? '👑 Cmdr'
            : u.isOfficer
              ? `★ Officer${squadTag}`
              : u.isWorker
                ? 'Worker'
                : `Warrior${squadTag}`;
        const classLabel = u.classLabel || u.def?.name || u.classId || (u.isWorker ? 'Worker' : 'Warrior');
        const econTotal = u.econTotal ?? Math.round((u.goldGathered || 0) + (u.hpHealed || 0));
        const pingVal = u.pingMs ?? (u.isPlayer ? 12 : 18 + ((u.id || 1) * 7) % 34);
        const cols = [
          u.isPlayer ? `${u.name} (YOU)` : u.name || 'Unit',
          classLabel,
          String(u.level || 1),
          rankStr,
          String(u.kills || 0),
          String(u.deaths || 0),
          String(Math.round(u.bldgDamageDealt || 0)),
          String(econTotal),
          `${pingVal}ms`,
        ];
        for (const cellText of cols) {
          const td = document.createElement('td');
          td.textContent = cellText;
          tr.appendChild(td);
        }
        tbody.appendChild(tr);
      }
    };

    populateRows(this.els.sbAllyRows, sortedAlly);
    populateRows(this.els.sbEnemyRows, sortedEnemy);

    if (this.els.sbSpecTotals) {
      this._setText(this.els.sbSpecTotals, `${rosters.specRows.length} Spectator${rosters.specRows.length === 1 ? '' : 's'}`);
    }
    if (this.els.sbSpecMeta) {
      this._setText(
        this.els.sbSpecMeta,
        w.drxRemoteActive
          ? 'Synced live from external server (Team 0)'
          : 'Unassigned / Observer slots (Team 0)'
      );
    }
    if (this.els.sbSpectatorRows) {
      this.els.sbSpectatorRows.replaceChildren();
      if (rosters.specRows.length === 0) {
        const empty = document.createElement('span');
        empty.className = 'sb-spec-empty';
        empty.textContent = 'No spectators connected';
        this.els.sbSpectatorRows.appendChild(empty);
      } else {
        for (const s of rosters.specRows) {
          const chip = document.createElement('span');
          chip.className = s.isPlayer ? 'sb-spec-chip self' : 'sb-spec-chip';
          const pingStr = s.pingMs != null ? ` (${s.pingMs}ms)` : '';
          chip.textContent = `${s.isPlayer ? `${s.name} (YOU)` : s.name}${pingStr}`;
          this.els.sbSpectatorRows.appendChild(chip);
        }
      }
    }
  }

  toggleVoiceMenu(force) {
    if (!this.els.voiceCalloutMenu) return false;
    const show =
      typeof force === 'boolean' ? force : this.els.voiceCalloutMenu.classList.contains('hidden');
    this.els.voiceCalloutMenu.classList.toggle('hidden', !show);
    return show;
  }

  triggerVoiceCallout(calloutId) {
    if (!calloutId) return;
    if (typeof this.callbacks.onVoiceCallout === 'function') {
      this.callbacks.onVoiceCallout(calloutId);
    } else if (
      this._activeLoadoutWorld &&
      typeof this._activeLoadoutWorld.issueVoiceCallout === 'function' &&
      this._activeLoadoutWorld.player
    ) {
      this._activeLoadoutWorld.issueVoiceCallout(this._activeLoadoutWorld.player, calloutId);
    }
    this.toggleVoiceMenu(false);
  }

  switchEndgameTab(tabId = 'overview') {
    const isScoreboard = tabId === 'scoreboard';
    this._setClass(this.els.gameoverOverviewPane, 'hidden', isScoreboard);
    this._setClass(this.els.gameoverScoreboardWrap, 'hidden', !isScoreboard);
    if (this.els.endgameTabs && this.els.endgameTabs.children) {
      for (const child of this.els.endgameTabs.children) {
        const cTab = child.dataset?.tab || child.getAttribute?.('data-tab');
        this._setClass(child, 'active', cTab === tabId);
      }
    }
  }

  showMatchHud(world) {
    const isBeast = world.allyFaction === 'beast';
    this.els.gameHud.classList.remove('hidden');
    this.els.gameHud.classList.toggle('faction-beast', isBeast);
    this.els.gameHud.classList.toggle('faction-human', !isBeast);
    if (document.body && document.body.dataset) {
      document.body.dataset.faction = isBeast ? 'beast' : 'human';
    }
    this._updateSafeAssetImg(
      this.els.teamWorkerIcon,
      isBeast ? './assets/gui/worker_beast_status.png' : './assets/gui/worker_human_status.png'
    );

    this.els.gameoverModal.classList.add('hidden');
    this.els.optionsModal?.classList?.add('hidden');
    this.els.scoreboardModal?.classList?.add('hidden');
    this.els.consoleModal?.classList?.add('hidden');
    this.els.voiceCalloutMenu?.classList?.add('hidden');
    const shortMapName = world.mapDef.name.split('—')[0].trim().toUpperCase();
    this.els.mapTitleLabel.textContent = shortMapName;
    this.els.mapTitleLabel.title = shortMapName;
    const allyF = FACTIONS[world.allyFaction];
    const enemyF = FACTIONS[world.enemyFaction];
    this.els.allyHqLabel.textContent = `ALLIED ${allyF.hqName.toUpperCase()}`;
    this.els.enemyHqLabel.textContent = `ENEMY ${enemyF.hqName.toUpperCase()}`;
    this.els.playerFactionTag.textContent = allyF.name.toUpperCase();
    this._activeLoadoutWorld = world;
    this._loadoutStructKey = '';
    this.selectedClassId = world.player ? world.player.classId : allyF.units[0].id;
    this.selectedWeaponId = null;
    this.selectedUtilityId = sanitizeItemForFaction(
      world.player ? world.player.utilityItemId : null,
      world.allyFaction,
      'utility'
    );
    this.selectedItemId = sanitizeItemForFaction(
      world.player ? world.player.tacticalItemId : null,
      world.allyFaction,
      'tactical'
    );
    this.selectedPackId = sanitizeItemForFaction(
      world.player ? world.player.packItemId : null,
      world.allyFaction,
      'pack'
    );
    this._buildCommanderGrids(world);
  }

  hideMatchHud() {
    this.els.gameHud.classList.add('hidden');
    this.els.loadoutModal.classList.add('hidden');
    this.els.gameoverModal.classList.add('hidden');
    this.els.optionsModal?.classList?.add('hidden');
    this.els.scoreboardModal?.classList?.add('hidden');
    this.els.consoleModal?.classList?.add('hidden');
    this.els.tutorialHudCard?.classList?.add('hidden');
    this.els.activeVoteBanner?.classList?.add('hidden');
    this.els.voiceCalloutMenu?.classList?.add('hidden');
    this.els.teamLobbyModal?.classList?.add('hidden');
    this.els.inGameMenuModal?.classList?.add('hidden');
    this.els.igmDisconnectConfirm?.classList?.add('hidden');
    this.els.deathRespawnBanner?.classList?.add('hidden');
  }

  toggleHelp(force) {
    const show = typeof force === 'boolean' ? force : this.els.helpModal.classList.contains('hidden');
    this.els.helpModal.classList.toggle('hidden', !show);
  }

  isModalOpen() {
    return (
      !this.els.loadoutModal.classList.contains('hidden') ||
      !this.els.helpModal.classList.contains('hidden') ||
      !this.els.gameoverModal.classList.contains('hidden') ||
      Boolean(this.drxLoginOpen) ||
      Boolean(this.els.optionsModal && !this.els.optionsModal.classList.contains('hidden')) ||
      Boolean(this.els.scoreboardModal && !this.els.scoreboardModal.classList.contains('hidden')) ||
      Boolean(this.els.consoleModal && !this.els.consoleModal.classList.contains('hidden')) ||
      Boolean(this.els.teamLobbyModal && !this.els.teamLobbyModal.classList.contains('hidden')) ||
      Boolean(this.els.inGameMenuModal && !this.els.inGameMenuModal.classList.contains('hidden'))
    );
  }

  openTeamLobby(world) {
    if (!this.els.teamLobbyModal) return;
    this.hideInGameMenu();
    this.els.teamLobbyModal.classList.remove('hidden');
    const w = world || this._activeLoadoutWorld;
    if (w) this.renderTeamLobby(w);
  }

  hideTeamLobby() {
    this.els.teamLobbyModal?.classList?.add('hidden');
  }

  openInGameMenu(showConfirm = false) {
    if (!this.els.inGameMenuModal) return;
    this.els.inGameMenuModal.classList.remove('hidden');
    if (this.els.igmDisconnectConfirm) {
      this._setClass(this.els.igmDisconnectConfirm, 'hidden', !showConfirm);
    }
    const w = this._activeLoadoutWorld;
    if (this.els.igmMatchSummary && w) {
      const mName = w.mapDef?.name ? w.mapDef.name.split('—')[0].trim() : (w.mapId || 'Eden2');
      const role = w.player?.isSpectator ? 'Spectator' : w.player?.inCommanderSeat ? 'Commander' : (w.player?.def?.name || 'Warrior');
      this._setText(this.els.igmMatchSummary, `${mName} • ${role}`);
    }
  }

  hideInGameMenu() {
    this.els.inGameMenuModal?.classList?.add('hidden');
    this.els.igmDisconnectConfirm?.classList?.add('hidden');
  }

  renderTeamLobby(world) {
    const w = world || this._activeLoadoutWorld;
    if (!w || !this.els.teamLobbyModal) return;
    const mapName = w.mapDef?.name ? w.mapDef.name.split('—')[0].trim().toUpperCase() : 'EDEN2';
    const modeLabel = w.drxRemoteActive
      ? 'LIVE DRX SERVER • TEAM & COMMANDER LOBBY (UI_LOBBY.CFG)'
      : 'SKIRMISH / LOCAL • TEAM & COMMANDER LOBBY (UI_LOBBY.CFG)';
    this._setText(this.els.lobbyMapLabel, `${mapName} — TEAM SELECTION LOBBY`);
    this._setText(this.els.lobbyModeLabel, modeLabel);
    const lobbyStatusText =
      w.drxRemoteActive && w.drxTeamBlockedReason
        ? w.drxTeamBlockedReason
        : w.player?.isSpectator
          ? 'SPECTATING'
          : w.player?.inCommanderSeat
            ? 'COMMANDER SEAT'
            : (w.allyFaction === 'beast' ? 'TEAM 2: BEASTS' : 'TEAM 1: LEGION');
    this._setText(this.els.lobbyReadyStatus, lobbyStatusText);
    const mapId = w.mapId || w.mapDef?.id || 'eden2';
    const ov =
      w.drxDownloadedMap?.overheadUrl ||
      w.drxDownloadedMap?.terrainTex ||
      (this.overheadImages && this.overheadImages[mapId]?.src) ||
      `./assets/maps/${mapId}_overhead.jpg`;
    if (this.els.lobbyMapImg && ov) {
      if (ov.startsWith('data:') || ov.startsWith('./assets/') || ov.includes('./assets/')) {
        if (this.els.lobbyMapImg.getAttribute('src') !== ov) this.els.lobbyMapImg.setAttribute('src', ov);
      }
    }

    const rosters = this._collectTeamAndSpectatorRosters(w);
    const humanUnits = rosters.team1Rows;
    const beastUnits = rosters.team2Rows;
    const specs = rosters.specRows;

    this._setText(this.els.lobbyTeam1Count, `${humanUnits.length} Warriors`);
    this._setText(this.els.lobbyTeam2Count, `${beastUnits.length} Warriors`);

    const fillRoster = (ulEl, arr) => {
      if (!ulEl) return;
      ulEl.replaceChildren();
      for (const u of arr) {
        const li = document.createElement('li');
        li.className = u.isPlayer ? 'lobby-member-row self' : 'lobby-member-row';
        const tag = (u.isCommander || u.inCommanderSeat) ? '[C]' : u.isOfficer ? '[O]' : `[S${u.squadId === 'bravo' ? 2 : u.squadId === 'siege' ? 3 : 1}]`;
        const nameSpan = document.createElement('span');
        nameSpan.textContent = `${tag} ${u.isPlayer ? `${u.name} (YOU)` : (u.name || u.classLabel || u.classId)}`;
        const metaSpan = document.createElement('span');
        metaSpan.className = 'lobby-member-meta';
        metaSpan.textContent = `${u.classLabel || u.def?.name || u.classId || ''} • Lv.${u.level || 1}`;
        li.appendChild(nameSpan);
        li.appendChild(metaSpan);
        ulEl.appendChild(li);
      }
    };
    fillRoster(this.els.lobbyTeam1List, humanUnits);
    fillRoster(this.els.lobbyTeam2List, beastUnits);

    if (this.els.lobbyTeam0List) {
      this.els.lobbyTeam0List.replaceChildren();
      for (const s of specs) {
        const li = document.createElement('li');
        li.className = s.isPlayer ? 'lobby-member-row self' : 'lobby-member-row';
        li.textContent = s.isPlayer ? `${s.name || 'Observer'} (YOU)` : (s.name || 'Spectator');
        this.els.lobbyTeam0List.appendChild(li);
      }
      if (specs.length === 0) {
        const li = document.createElement('li');
        li.className = 'lobby-member-row empty';
        li.textContent = 'No spectators';
        this.els.lobbyTeam0List.appendChild(li);
      }
    }

    const isCmdr = Boolean(w.player?.inCommanderSeat && !w.player?.isSpectator);
    if (this.els.lobbyReqCmdrBtn) this._setClass(this.els.lobbyReqCmdrBtn, 'hidden', isCmdr);
    if (this.els.lobbyResignCmdrBtn) this._setClass(this.els.lobbyResignCmdrBtn, 'hidden', !isCmdr);
    this._setClass(this.els.lobbyJoinTeam1Btn, 'active', w.allyFaction === 'human' && !w.player?.isSpectator);
    this._setClass(this.els.lobbyJoinTeam2Btn, 'active', w.allyFaction === 'beast' && !w.player?.isSpectator);

    const curSq = w.player?.squadId || 'alpha';
    if (typeof document.querySelectorAll === 'function') {
      for (const btn of document.querySelectorAll('.lobby-sq-btn')) {
        const sq = btn.dataset?.squad || btn.getAttribute?.('data-squad');
        this._setClass(btn, 'active', sq === curSq);
      }
    }

    if (this.els.lobbyChatLog) {
      this.els.lobbyChatLog.replaceChildren();
      const recent = (w.events || []).slice(0, 6).reverse();
      for (const ev of recent) {
        const row = document.createElement('div');
        row.className = `lobby-chat-line ${ev.kind || ''}`;
        row.textContent = String(ev.message || '');
        this.els.lobbyChatLog.appendChild(row);
      }
    }
  }

  _bindDrxAuthEvents() {
    if (this.els.drxOpenLoginBtn) {
      this.els.drxOpenLoginBtn.addEventListener('click', () => this.openDrxLoginModal());
    }
    if (this.els.drxLoginCancel) {
      this.els.drxLoginCancel.addEventListener('click', () => this.closeDrxLoginModal());
    }
    if (this.els.drxLogoutBtn) {
      this.els.drxLogoutBtn.addEventListener('click', async () => {
        try {
          await fetch(bridgeApiUrl('/api/drx_logout'), { method: 'POST', credentials: bridgeFetchCredentials() });
        } catch {
          // ignore
        }
        await this.refreshDrxAuthStatus();
      });
    }
    if (this.els.drxLoginForm) {
      this.els.drxLoginForm.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const username = this.els.drxLoginUser ? this.els.drxLoginUser.value.trim() : '';
        const password = this.els.drxLoginPass ? this.els.drxLoginPass.value : '';
        const remember = this.els.drxLoginRemember ? Boolean(this.els.drxLoginRemember.checked) : true;
        if (this.els.drxLoginError) {
          this.els.drxLoginError.classList.add('hidden');
          this.els.drxLoginError.textContent = '';
        }
        if (this.els.drxLoginSubmit) this.els.drxLoginSubmit.disabled = true;
        try {
          const resp = await fetch(bridgeApiUrl('/api/drx_login'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: bridgeFetchCredentials(),
            body: JSON.stringify({ username, password, remember }),
          });
          const ctype = (resp.headers.get('content-type') || '').toLowerCase();
          if (!ctype.includes('application/json')) {
            throw new Error('STATIC_HOST');
          }
          const data = await resp.json();
          if (data && data.ok) {
            if (this.els.drxLoginPass) this.els.drxLoginPass.value = '';
            this.closeDrxLoginModal();
            await this.refreshDrxAuthStatus();
          } else if (this.els.drxLoginError) {
            this.els.drxLoginError.textContent = (data && data.error) || 'Sign in failed.';
            this.els.drxLoginError.classList.remove('hidden');
          }
        } catch (err) {
          if (this.els.drxLoginError) {
            const isStaticHost =
              (err && err.message === 'STATIC_HOST') ||
              (typeof window !== 'undefined' && window.location && window.location.hostname.endsWith('github.io'));
            this.els.drxLoginError.textContent = isStaticHost
              ? 'DRX account login & live UDP multiplayer require the local Python bridge (run ./run.sh locally). On GitHub Pages, Skirmish, 1v1 Duel, Sandbox & Tutorial are playable directly without signing in.'
              : 'Network error contacting local DRX auth bridge.';
            this.els.drxLoginError.classList.remove('hidden');
          }
        } finally {
          if (this.els.drxLoginSubmit) this.els.drxLoginSubmit.disabled = false;
        }
      });
    }
  }

  openDrxLoginModal() {
    if (!this.els.drxLoginModal) return;
    this.drxLoginOpen = true;
    if (this.els.drxLoginError) {
      this.els.drxLoginError.classList.add('hidden');
      this.els.drxLoginError.textContent = '';
    }
    this.els.drxLoginModal.classList.remove('hidden');
    if (this.els.drxLoginUser) this.els.drxLoginUser.focus();
  }

  closeDrxLoginModal() {
    this.drxLoginOpen = false;
    if (this.els.drxLoginModal) this.els.drxLoginModal.classList.add('hidden');
  }

  async refreshDrxAuthStatus() {
    try {
      const resp = await fetch(bridgeApiUrl('/api/drx_auth'), { credentials: bridgeFetchCredentials() });
      const data = await resp.json();
      const loggedIn = Boolean(data && data.loggedIn);
      if (this.els.drxAuthStatusText) {
        const autoTag = data && data.remember ? ' • Keychain Auto-Refresh' : '';
        this.els.drxAuthStatusText.textContent = loggedIn
          ? `DRX Account: ${data.displayName || data.username} (UID ${data.uid})${autoTag}`
          : 'DRX Account: Guest (Not signed in)';
        this._setClass(this.els.drxAuthStatusText, 'signed-in', loggedIn);
      }
      if (this.els.drxOpenLoginBtn) {
        this.els.drxOpenLoginBtn.classList.remove('hidden');
        this.els.drxOpenLoginBtn.textContent = loggedIn ? 'Re-Sign In' : 'Sign In';
      }
      if (this.els.drxLogoutBtn) {
        this.els.drxLogoutBtn.classList.toggle('hidden', !loggedIn);
      }
    } catch {
      // ignore
    }
  }

  _buildCommanderGrids(world) {
    const f = FACTIONS[world.allyFaction];
    this.els.cmdBuildGrid.replaceChildren();
    this.cmdButtons.build = [];

    for (const bDef of f.buildings) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cmd-card-btn';
      btn.title = bDef.desc;
      const head = document.createElement('span');
      head.className = 'cmd-btn-head';
      const iconEl = this._makeIconEl(bDef.iconKey);
      if (iconEl) head.appendChild(iconEl);
      const textWrap = document.createElement('span');
      const top = document.createElement('span');
      top.className = 'cmd-btn-top';
      top.textContent = `[${bDef.hotkey}] ${bDef.name}`;
      const cost = document.createElement('span');
      cost.className = 'cmd-btn-cost';
      cost.textContent = `${bDef.gold}G / ${bDef.redstone}R`;
      textWrap.appendChild(top);
      textWrap.appendChild(cost);
      head.appendChild(textWrap);
      btn.appendChild(head);
      btn.addEventListener('click', () => this.cb.onSelectBuild(bDef.id));
      this.els.cmdBuildGrid.appendChild(btn);
      this.cmdButtons.build.push({ btn, bDef });
    }

    // Tech + Worker buttons
    this.els.cmdTechGrid.replaceChildren();
    this.cmdButtons.tech = [];

    const wkCfg = ECONOMY_PARAMS.worker;
    const workerBtn = document.createElement('button');
    workerBtn.type = 'button';
    workerBtn.className = 'cmd-card-btn';
    const wHead = document.createElement('span');
    wHead.className = 'cmd-btn-head';
    const wIcon = this._makeIconEl(f.workerIconKey);
    if (wIcon) wHead.appendChild(wIcon);
    const wWrap = document.createElement('span');
    const wTop = document.createElement('span');
    wTop.className = 'cmd-btn-top';
    wTop.textContent = `Train ${f.workerName}`;
    const wCost = document.createElement('span');
    wCost.className = 'cmd-btn-cost';
    wCost.textContent =
      wkCfg.costGold > 0
        ? `${wkCfg.costGold}G / ${wkCfg.costStone}R (Max ${wkCfg.maxPopulation})`
        : `${wkCfg.costStone}R (Max ${wkCfg.maxPopulation})`;
    wWrap.appendChild(wTop);
    wWrap.appendChild(wCost);
    wHead.appendChild(wWrap);
    workerBtn.appendChild(wHead);
    workerBtn.addEventListener('click', () => this.cb.onTrainWorker());
    this.els.cmdTechGrid.appendChild(workerBtn);
    this.cmdButtons.workerBtn = workerBtn;
    this.cmdButtons.workerCostEl = wCost;

    for (const up of TECH_UPGRADES) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cmd-card-btn';
      btn.title = up.desc;
      const head = document.createElement('span');
      head.className = 'cmd-btn-head';
      const tIcon = this._makeIconEl(TECH_ICON_MAP[up.id] || 'cmd_promote_human');
      if (tIcon) head.appendChild(tIcon);
      const wrap = document.createElement('span');
      const top = document.createElement('span');
      top.className = 'cmd-btn-top';
      top.textContent = up.name;
      const cost = document.createElement('span');
      cost.className = 'cmd-btn-cost';
      cost.textContent = `${up.gold}G / ${up.redstone}R`;
      wrap.appendChild(top);
      wrap.appendChild(cost);
      head.appendChild(wrap);
      btn.appendChild(head);
      btn.addEventListener('click', () => this.cb.onPurchaseTech(up.id));
      this.els.cmdTechGrid.appendChild(btn);
      this.cmdButtons.tech.push({ btn, top, cost, up });
    }

    // Commander Powers
    this.els.cmdPowersGrid.replaceChildren();
    this.cmdButtons.powers = [];
    for (const pow of COMMANDER_POWERS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cmd-card-btn';
      btn.title = pow.desc;
      const head = document.createElement('span');
      head.className = 'cmd-btn-head';
      const pIcon = this._makeIconEl(POWER_ICON_MAP[pow.id] || 'cmd_electrify');
      if (pIcon) head.appendChild(pIcon);
      const wrap = document.createElement('span');
      const top = document.createElement('span');
      top.className = 'cmd-btn-top';
      top.textContent = `[${pow.key}] ${pow.name}`;
      const cost = document.createElement('span');
      cost.className = 'cmd-btn-cost';
      cost.textContent = `${pow.mana} Mana`;
      wrap.appendChild(top);
      wrap.appendChild(cost);
      head.appendChild(wrap);
      btn.appendChild(head);
      btn.addEventListener('click', () => this.cb.onSelectPower(pow.id));
      this.els.cmdPowersGrid.appendChild(btn);
      this.cmdButtons.powers.push({ btn, pow });
    }
  }

  openLoadout(world) {
    this._activeLoadoutWorld = world;
    if (world && world.player) {
      const f = FACTIONS[world.allyFaction];
      this.selectedClassId = world.player.classId || f.units[0].id;
      const keepSelectedWeapon =
        this.selectedWeaponId &&
        WEAPON_DEFS[this.selectedWeaponId] &&
        WEAPON_DEFS[this.selectedWeaponId].faction === world.allyFaction
          ? this.selectedWeaponId
          : null;
      this.selectedWeaponId = world.player.equippedWeapon
        ? world.player.equippedWeapon.id
        : keepSelectedWeapon || world.player.def.defaultWeapon;
      const rawSlots = Array.isArray(world.player.itemSlots)
        ? world.player.itemSlots
        : [world.player.utilityItemId, world.player.tacticalItemId, world.player.packItemId];
      const normSlot = (id) => (id && TACTICAL_ITEMS[id]?.faction === world.allyFaction ? id : null);
      this.selectedItemSlots = [normSlot(rawSlots[0]), normSlot(rawSlots[1]), normSlot(rawSlots[2])];
      this.selectedUtilityId = this.selectedItemSlots[0];
      this.selectedItemId = this.selectedItemSlots[1];
      this.selectedPackId = this.selectedItemSlots[2];
    }
    this.els.loadoutModal.classList.remove('hidden');
    this.refreshLoadout(world);
  }

  hideLoadout() {
    this.els.loadoutModal.classList.add('hidden');
    const p = this._activeLoadoutWorld?.player;
    if (p && p._inLoadoutScreen) {
      p._inLoadoutScreen = false;
      p.inCommanderSeat = false;
    }
    const cvs = typeof document !== 'undefined' ? document.getElementById('game-canvas') : null;
    if (cvs && typeof cvs.focus === 'function') cvs.focus();
  }

  _triggerDeployForUnit(world, uDef) {
    if (!world || !uDef) return;
    this.cb.onDeployUnit(
      uDef.id,
      this.selectedSpawnId,
      uDef.allowCustomWeapon ? this.selectedWeaponId : uDef.defaultWeapon,
      {
        utilityItemId: this.selectedUtilityId,
        tacticalItemId: this.selectedItemId,
        packItemId: this.selectedPackId,
      }
    );
  }

  deploySelectedLoadout(world) {
    const w = world || this._activeLoadoutWorld;
    if (!w || !w.player) return false;
    const f = FACTIONS[w.allyFaction];
    const uDef = f.units.find((u) => u.id === this.selectedClassId) || f.units[0];
    if (!uDef) return false;
    this._triggerDeployForUnit(w, uDef);
    return true;
  }

  // Build Loadout DOM nodes ONLY when faction or available spawners change,
  // so 60-120 FPS respawn countdown frames NEVER detach buttons mid-click! (Fixes Items 1 & 2)
  _ensureLoadoutStructure(world) {
    const f = FACTIONS[world.allyFaction];
    const spawners = world.getSpawnBuildings('ally');
    const utilItems = getFactionItems(world.allyFaction, 'utility');
    const tactItems = getFactionItems(world.allyFaction, 'tactical');
    const packItems = getFactionItems(world.allyFaction, 'pack');
    const structKey = [
      world.allyFaction,
      spawners.map((s) => s.id).join(','),
      utilItems.map((i) => i.id).join(','),
      tactItems.map((i) => i.id).join(','),
      packItems.map((i) => i.id).join(','),
    ].join('|');

    if (
      this._loadoutStructKey === structKey &&
      this.els.unitCardsList.children.length === f.units.length
    ) {
      return;
    }
    this._loadoutStructKey = structKey;
    this._loadoutRefs = { spawns: [], weapons: [], utilities: [], items: [], packs: [], units: [] };

    // 1. Spawn Points (Stronghold / Lair + built Garrisons / Sublairs / Siege / Den)
    this.els.spawnPointsList.replaceChildren();
    for (const sp of spawners) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'spawn-chip';
      chip.dataset.spawnId = String(sp.id);
      chip.addEventListener('click', () => {
        this.selectedSpawnId = sp.id;
        this._syncLoadoutState(this._activeLoadoutWorld || world);
      });
      this.els.spawnPointsList.appendChild(chip);
      this._loadoutRefs.spawns.push({ spId: sp.id, chip });
    }

    // 2. Slot [2] Armory Ranged Weapons / Arcana Spells
    this.els.weaponCardsList.replaceChildren();
    for (const wId of f.weaponPool) {
      const wDef = WEAPON_DEFS[wId];
      if (!wDef) continue;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'gear-chip';
      btn.dataset.weaponId = wId;
      btn.title = wDef.desc;
      const head = document.createElement('span');
      head.className = 'gear-chip-head';
      const wIcon = this._makeIconEl(wDef.iconKey);
      if (wIcon) head.appendChild(wIcon);
      const wrap = document.createElement('span');
      const title = document.createElement('span');
      title.textContent = wDef.name;
      const sub = document.createElement('span');
      sub.className = 'gear-chip-sub';
      wrap.appendChild(title);
      wrap.appendChild(sub);
      head.appendChild(wrap);
      btn.appendChild(head);
      const reqEl = document.createElement('span');
      reqEl.className = 'gear-request-overlay hidden';
      reqEl.setAttribute('role', 'button');
      reqEl.dataset.requestObj = wDef.objectKey || wId;
      reqEl.textContent = 'Request';
      btn.appendChild(reqEl);
      let ammoBadge = null;
      const displayAmmo = Number(wDef.ammoStart || wDef.maxAmmo || 0);
      if (displayAmmo > 0 && !(wDef.manaCost > 0)) {
        ammoBadge = document.createElement('span');
        ammoBadge.className = 'gear-chip-ammo';
        ammoBadge.textContent = String(displayAmmo);
        btn.appendChild(ammoBadge);
      }
      btn.addEventListener('click', () => {
        if (btn.disabled) return;
        if (btn.dataset.unaffordable === '1') {
          this._requestLoadoutObject(wDef.objectKey || wId, wDef.name, wDef.cost || 0, this._activeLoadoutWorld || world);
          return;
        }
        this.selectedWeaponId = wId;
        this._syncLoadoutState(this._activeLoadoutWorld || world);
      });
      this._bindLoadoutTooltip(btn, () => ({
        iconUrl: this._getIconUrl(wDef.iconKey),
        title: wDef.name,
        cost: (wDef.cost || 0) > 0 ? `${wDef.cost} Gold` : 'FREE',
        stats: [
          wDef.damage ? `Dmg ${wDef.damage}` : null,
          wDef.maxAmmo
            ? (wDef.ammoStart && wDef.ammoStart !== wDef.maxAmmo
                ? `Ammo ${wDef.ammoStart}/${wDef.maxAmmo}`
                : `Ammo ${wDef.maxAmmo}`)
            : (wDef.manaCost ? `Mana ${wDef.manaCost}` : null),
          wDef.chargeTimeMs ? `Charge ${(wDef.chargeTimeMs / 1000).toFixed(1)}s` : null,
          wDef.gravity ? `Arc ${wDef.gravity}m/s²` : 'Flat',
        ].filter(Boolean).join(' • '),
        desc: wDef.desc || '',
      }));
      this.els.weaponCardsList.appendChild(btn);
      this._loadoutRefs.weapons.push({ wId, wDef, btn, subEl: sub, reqEl });
    }

    // 3. Slot [3] Faction-Accurate Field Utility Supplies (Medkit/Ammo vs Stamina Crystal/Mana Stone)
    if (this.els.utilityCardsList) {
      this.els.utilityCardsList.replaceChildren();
      for (const itemDef of utilItems) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'gear-chip';
        btn.dataset.utilityId = itemDef.id;
        btn.title = itemDef.desc;
        const head = document.createElement('span');
        head.className = 'gear-chip-head';
        const uIcon = this._makeIconEl(itemDef.iconKey);
        if (uIcon) head.appendChild(uIcon);
        const wrap = document.createElement('span');
        const title = document.createElement('span');
        title.textContent = itemDef.name;
        const sub = document.createElement('span');
        sub.className = 'gear-chip-sub';
        wrap.appendChild(title);
        wrap.appendChild(sub);
        head.appendChild(wrap);
        btn.appendChild(head);
        const reqEl = document.createElement('span');
        reqEl.className = 'gear-request-overlay hidden';
        reqEl.setAttribute('role', 'button');
        reqEl.dataset.requestObj = itemDef.objectKey || itemDef.id;
        reqEl.textContent = 'Request';
        btn.appendChild(reqEl);
        btn.addEventListener('click', () => {
          if (btn.disabled) return;
          if (btn.dataset.unaffordable === '1') {
            this._requestLoadoutObject(itemDef.objectKey || itemDef.id, itemDef.name, itemDef.cost || 0, this._activeLoadoutWorld || world);
            return;
          }
          this._assignFreeItemSlot(itemDef.id);
          this._syncLoadoutState(this._activeLoadoutWorld || world);
        });
        this._bindLoadoutTooltip(btn, () => this._buildItemTooltipInfo(itemDef));
        this.els.utilityCardsList.appendChild(btn);
        this._loadoutRefs.utilities.push({ itemDef, btn, subEl: sub, reqEl });
      }
    }

    // 4. Slot [4] Faction-Accurate Tactical Gear (Human Demo/Relocater/Mine/Sensor vs Beast Ward/Snare/Shroud/Recall)
    this.els.itemCardsList.replaceChildren();
    for (const itemDef of tactItems) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'gear-chip';
      btn.dataset.itemId = itemDef.id;
      btn.title = itemDef.desc;
      const head = document.createElement('span');
      head.className = 'gear-chip-head';
      const iIcon = this._makeIconEl(itemDef.iconKey);
      if (iIcon) head.appendChild(iIcon);
      const wrap = document.createElement('span');
      const title = document.createElement('span');
      title.textContent = itemDef.name;
      const sub = document.createElement('span');
      sub.className = 'gear-chip-sub';
      wrap.appendChild(title);
      wrap.appendChild(sub);
      head.appendChild(wrap);
      btn.appendChild(head);
      const reqEl = document.createElement('span');
      reqEl.className = 'gear-request-overlay hidden';
      reqEl.setAttribute('role', 'button');
      reqEl.dataset.requestObj = itemDef.objectKey || itemDef.id;
      reqEl.textContent = 'Request';
      btn.appendChild(reqEl);
      btn.addEventListener('click', () => {
        if (btn.disabled) return;
        if (btn.dataset.unaffordable === '1') {
          this._requestLoadoutObject(itemDef.objectKey || itemDef.id, itemDef.name, itemDef.cost || 0, this._activeLoadoutWorld || world);
          return;
        }
        this._assignFreeItemSlot(itemDef.id);
        this._syncLoadoutState(this._activeLoadoutWorld || world);
      });
      this._bindLoadoutTooltip(btn, () => this._buildItemTooltipInfo(itemDef));
      this.els.itemCardsList.appendChild(btn);
      this._loadoutRefs.items.push({ itemDef, btn, subEl: sub, reqEl });
    }

    // 4b. Slot [5] Faction-Accurate Pack & Wards (Landmine/Sensor/Disruptor vs Ward/Camo/6thSense/Protect)
    if (this.els.packCardsList) {
      this.els.packCardsList.replaceChildren();
      for (const itemDef of packItems) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'gear-chip';
        btn.dataset.packId = itemDef.id;
        btn.title = itemDef.desc;
        const head = document.createElement('span');
        head.className = 'gear-chip-head';
        const pIcon = this._makeIconEl(itemDef.iconKey);
        if (pIcon) head.appendChild(pIcon);
        const wrap = document.createElement('span');
        const title = document.createElement('span');
        title.textContent = itemDef.name;
        const sub = document.createElement('span');
        sub.className = 'gear-chip-sub';
        wrap.appendChild(title);
        wrap.appendChild(sub);
        head.appendChild(wrap);
        btn.appendChild(head);
        const reqEl = document.createElement('span');
        reqEl.className = 'gear-request-overlay hidden';
        reqEl.setAttribute('role', 'button');
        reqEl.dataset.requestObj = itemDef.objectKey || itemDef.id;
        reqEl.textContent = 'Request';
        btn.appendChild(reqEl);
        let stockEl = null;
        if ((itemDef.maxDeployment || 0) > 0) {
          stockEl = document.createElement('span');
          stockEl.className = 'gear-chip-stock';
          btn.appendChild(stockEl);
        }
        btn.addEventListener('click', () => {
          if (btn.disabled) return;
          if (btn.dataset.unaffordable === '1') {
            this._requestLoadoutObject(itemDef.objectKey || itemDef.id, itemDef.name, itemDef.cost || 0, this._activeLoadoutWorld || world);
            return;
          }
          this._assignFreeItemSlot(itemDef.id);
          this._syncLoadoutState(this._activeLoadoutWorld || world);
        });
        this._bindLoadoutTooltip(btn, () => this._buildItemTooltipInfo(itemDef));
        this.els.packCardsList.appendChild(btn);
        this._loadoutRefs.packs.push({ itemDef, btn, subEl: sub, reqEl, stockEl });
      }
    }

    // 5. Unit Class Cards (Strictly 5 cards in #unit-cards-list with pBox as children[0]!)
    this.els.unitCardsList.replaceChildren();
    for (const uDef of f.units) {
      const card = document.createElement('div');
      card.className = 'unit-card';
      card.dataset.classId = uDef.id;

      const pUrl = this._getPortraitUrl(uDef.id);
      if (pUrl) {
        const pBox = document.createElement('div');
        pBox.className = 'unit-card-portrait-box';
        const pImg = document.createElement('img');
        pImg.className = 'unit-card-portrait-img';
        pImg.alt = '';
        pImg.src = pUrl;
        pBox.appendChild(pImg);
        card.appendChild(pBox);
      }

      const head = document.createElement('div');
      head.className = 'unit-card-head';
      const headLeft = document.createElement('div');
      const h4 = document.createElement('h4');
      h4.textContent = uDef.name;
      const costEl = document.createElement('div');
      costEl.className = 'unit-cost';
      headLeft.appendChild(h4);
      headLeft.appendChild(costEl);
      head.appendChild(headLeft);
      const uIcon = this._makeIconEl(uDef.iconKey, 'drx-icon-sm');
      if (uIcon) head.appendChild(uIcon);

      const metaEl = document.createElement('div');
      metaEl.className = 'unit-meta';

      const reqEl = document.createElement('div');
      reqEl.className = 'unit-req hidden';

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'deploy-btn';
      btn.dataset.deployClass = uDef.id;

      card.addEventListener('click', (ev) => {
        if (ev.target === btn || card.classList.contains('locked')) return;
        this.selectedClassId = uDef.id;
        this._syncLoadoutState(this._activeLoadoutWorld || world);
      });
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        this.selectedClassId = uDef.id;
        this._triggerDeployForUnit(this._activeLoadoutWorld || world, uDef);
      });

      card.appendChild(head);
      card.appendChild(metaEl);
      card.appendChild(reqEl);
      card.appendChild(btn);
      this._bindLoadoutTooltip(card, () => ({
        iconUrl: this._getIconUrl(uDef.iconKey) || this._getPortraitUrl(uDef.id),
        title: uDef.name,
        cost: (uDef.cost || 0) > 0 ? `${uDef.cost} Gold` : 'FREE',
        stats: [
          `HP ${uDef.hp}`,
          uDef.maxMana ? `Mana ${uDef.maxMana}` : null,
          uDef.maxStaminaMs ? `Stamina ${(uDef.maxStaminaMs / 1000).toFixed(0)}s` : null,
        ].filter(Boolean).join(' • '),
        desc: uDef.desc || uDef.role || '',
      }));
      this.els.unitCardsList.appendChild(card);
      this._loadoutRefs.units.push({ uDef, card, costEl, metaEl, reqEl, btn });
    }
  }

  _buildItemTooltipInfo(itemDef) {
    if (!itemDef) return null;
    const stats = [];
    if (itemDef.isPassive) {
      stats.push('Passive (Always Active)');
    } else if (itemDef.maxCharges) {
      stats.push(`Charges ${itemDef.maxCharges}`);
    }
    if (itemDef.maxDeployment) stats.push(`Max Deployed ${itemDef.maxDeployment}`);
    if (itemDef.hp) stats.push(`HP ${itemDef.hp}`);
    if (itemDef.isThrown) stats.push(`Thrown (${itemDef.gravity || 18}m/s²)`);
    return {
      iconUrl: this._getIconUrl(itemDef.iconKey),
      title: itemDef.name,
      cost: (itemDef.cost || 0) > 0 ? `${itemDef.cost} Gold` : 'FREE',
      stats: stats.join(' • '),
      desc: itemDef.desc || '',
    };
  }

  _bindLoadoutTooltip(el, getInfo) {
    if (!el || typeof el.addEventListener !== 'function') return;
    el.addEventListener('mouseenter', () => this._showLoadoutTooltip(getInfo()));
    el.addEventListener('mouseleave', () => this._hideLoadoutTooltip());
    el.addEventListener('focus', () => this._showLoadoutTooltip(getInfo()));
    el.addEventListener('blur', () => this._hideLoadoutTooltip());
  }

  _showLoadoutTooltip(info) {
    const tip = this.els.loadoutHoverTooltip;
    if (!tip || !info) return;
    if (this.els.loadoutTooltipIcon) {
      if (info.iconUrl) {
        this.els.loadoutTooltipIcon.src = info.iconUrl;
        this.els.loadoutTooltipIcon.classList.remove('hidden');
      } else {
        this.els.loadoutTooltipIcon.classList.add('hidden');
      }
    }
    if (this.els.loadoutTooltipTitle) this.els.loadoutTooltipTitle.textContent = info.title || '';
    if (this.els.loadoutTooltipCost) this.els.loadoutTooltipCost.textContent = info.cost || '';
    if (this.els.loadoutTooltipStats) this.els.loadoutTooltipStats.textContent = info.stats || '';
    if (this.els.loadoutTooltipDesc) this.els.loadoutTooltipDesc.textContent = info.desc || '';
    tip.classList.remove('hidden');
  }

  _hideLoadoutTooltip() {
    this.els.loadoutHoverTooltip?.classList?.add('hidden');
  }

  // Official Silverback free-form 3-slot item inventory (Slots 3, 4, 5 accept any item in any order)
  _requestLoadoutObject(objectKey, label, cost, world) {
    this._pendingLoadoutRequest = { objectKey, label, cost: Number(cost || 0) };
    if (typeof this.callbacks.onRequestObject === 'function') {
      this.callbacks.onRequestObject(objectKey, label, Number(cost || 0));
    } else if (world && typeof world.pushEvent === 'function') {
      world.pushEvent(`Requested ${label} (${cost}g) from Commander`, 'ally');
    }
    if (world) this._syncLoadoutState(world);
  }

  _assignFreeItemSlot(itemId) {
    if (!itemId) return;
    if (!Array.isArray(this.selectedItemSlots) || this.selectedItemSlots.length !== 3) {
      this.selectedItemSlots = [this.selectedUtilityId || null, this.selectedItemId || null, this.selectedPackId || null];
    }
    const existingIdx = this.selectedItemSlots.indexOf(itemId);
    if (existingIdx >= 0) {
      this.selectedItemSlots[existingIdx] = null;
    } else {
      const freeIdx = this.selectedItemSlots.indexOf(null);
      if (freeIdx >= 0) {
        this.selectedItemSlots[freeIdx] = itemId;
      } else {
        this.selectedItemSlots[2] = itemId;
      }
    }
    this.selectedUtilityId = this.selectedItemSlots[0];
    this.selectedItemId = this.selectedItemSlots[1];
    this.selectedPackId = this.selectedItemSlots[2];
  }

  _formatLoadoutSlotCount(idx, def, rawAmmo, hasAmmoPack = false) {
    if (idx === 0) return '';
    if (idx === 1) {
      if (typeof rawAmmo === 'number') return rawAmmo > 0 ? String(rawAmmo) : '';
      const baseAmmo = Number(def?.maxAmmo || 0);
      if (baseAmmo <= 0 || (def?.manaCost || 0) > 0) return '';
      return String(hasAmmoPack ? baseAmmo * 2 : baseAmmo);
    }
    if (def?.isPassive) return '';
    if (typeof rawAmmo === 'number') return rawAmmo > 0 ? String(rawAmmo) : '';
    const chg = Number(def?.maxCharges || 0);
    return chg > 0 ? String(chg) : '';
  }

  _syncLoadoutState(world) {
    const p = world?.player;
    if (!p) return;
    const f = FACTIONS[world.allyFaction];
    const allyTeam = world.teams.ally;
    const isLiveDrxServer = Boolean(world.drxRemoteActive && !world.isNativeDemo);
    const respawnWaiting = Boolean(p.dead && ((p.respawnTimer || 0) > 0 || p.drxRespawnFlag === 1));

    const povGold =
      world.drxPov && typeof world.drxPov.gold === 'number' && (isLiveDrxServer || world.drxPov.gold > 0)
        ? world.drxPov.gold
        : p.personalGold;
    this.els.modalPersonalGold.textContent = String(Math.floor(povGold));
    this.els.closeLoadoutBtn.disabled = false;
    this._setText(
      this.els.closeLoadoutBtn,
      p.dead ? 'Respawn / Spectate Bar [Esc]' : 'Resume Current Unit [Esc]'
    );
    if (p.dead) {
      const wait = Math.max(0.1, Number(p.respawnTimer || 0)).toFixed(1);
      this.els.respawnStatus.textContent =
        respawnWaiting
          ? `Fallen in battle — Respawn in ${Math.max(1, Math.ceil(Number(p.respawnTimer || 0)))}s (${wait}s)...`
          : 'Ready to redeploy! Choose spawn point, inventory & warform, then click DEPLOY or press [Enter].';
    } else {
      this.els.respawnStatus.textContent = `At ${f.hqName} Perimeter — Equip Slot [2] Weapon, Slot [3] Supplies, Slot [4] Gear & Warform!`;
    }

    // 1. Sync Spawn Points
    const spawners = world.getSpawnBuildings('ally');
    if (!spawners.some((s) => s.id === this.selectedSpawnId)) {
      this.selectedSpawnId = spawners[0] ? spawners[0].id : null;
    }
    for (const ref of this._loadoutRefs.spawns) {
      const sp = spawners.find((s) => s.id === ref.spId);
      if (sp) {
        const spLabel = sp.isHQ ? (world.allyFaction === 'beast' ? 'Lair' : 'Stronghold') : sp.name;
        ref.chip.textContent = `${spLabel} (${Math.ceil(sp.hp)}/${sp.maxHp} HP)`;
        ref.chip.classList.toggle('active', sp.id === this.selectedSpawnId);
      }
    }

    // 2. Sync Weapons (4-column official tech-tree grid: only show weapons when tech tree is available)
    const isWeaponAvailable = (wid) => {
      const wd = WEAPON_DEFS[wid];
      if (!wd) return false;
      if (isLiveDrxServer) return world.isDrxLoadoutObjectUnlocked(wd.objectKey, 'weapon', wd);
      return typeof world.isWeaponUnlocked === 'function'
        ? world.isWeaponUnlocked('ally', wid)
        : (!wd.reqBuilding || world.hasCompletedBuilding('ally', wd.reqBuilding)) && allyTeam.tier >= (wd.minTier || 1);
    };
    const firstUnlockedWeapon = f.weaponPool.find((wid) => isWeaponAvailable(wid)) || null;
    if (!this.selectedWeaponId || !f.weaponPool.includes(this.selectedWeaponId) || !isWeaponAvailable(this.selectedWeaponId)) {
      this.selectedWeaponId = firstUnlockedWeapon;
    }
    const curUnitForWep = f.units.find((u) => u.id === this.selectedClassId) || f.units[0];
    const healerBlocksWeapons = Boolean(curUnitForWep?.isHealer);
    const curEquippedWepId = p.equippedWeapon?.id || p.weaponId || null;
    for (const ref of this._loadoutRefs.weapons) {
      const { wId, wDef } = ref;
      const unlocked = isWeaponAvailable(wId);
      const unaffordable = unlocked && !healerBlocksWeapons && (wDef.cost || 0) > povGold && curEquippedWepId !== wId;
      ref.btn.disabled = !unlocked || healerBlocksWeapons;
      ref.btn.dataset.unaffordable = unaffordable ? '1' : '0';
      ref.btn.classList.toggle('locked', !unlocked || healerBlocksWeapons);
      ref.btn.classList.toggle('unaffordable', unaffordable);
      ref.btn.classList.toggle('drx-locked-hidden', !unlocked);
      if (ref.reqEl) ref.reqEl.classList.toggle('hidden', !unaffordable);
      if (!unlocked) {
        const reqB = f.buildings.find((b) => b.id === wDef.reqBuilding);
        ref.subEl.textContent = isLiveDrxServer
          ? 'Locked'
          : `${reqB ? reqB.name : 'Tech'} T${wDef.minTier || 1}`;
      } else {
        ref.subEl.textContent = wDef.cost === 0 ? 'FREE' : `$${wDef.cost}`;
      }
    }
    for (const ref of this._loadoutRefs.weapons) {
      ref.btn.classList.toggle('active', !ref.btn.disabled && ref.btn.dataset.unaffordable !== '1' && this.selectedWeaponId === ref.wId);
    }

    // 3. Sync Slot [3]-[5] Free-Form Items (validate faction ownership only; do not clobber cross-category slots)
    const validFacItem = (id) => (id && TACTICAL_ITEMS[id]?.faction === world.allyFaction ? id : null);
    if (!Array.isArray(this.selectedItemSlots) || this.selectedItemSlots.length < 3) {
      this.selectedItemSlots = [
        validFacItem(this.selectedUtilityId),
        validFacItem(this.selectedItemId),
        validFacItem(this.selectedPackId),
      ];
    } else {
      this.selectedItemSlots = this.selectedItemSlots.map(validFacItem);
    }
    this.selectedUtilityId = this.selectedItemSlots[0];
    this.selectedItemId = this.selectedItemSlots[1];
    this.selectedPackId = this.selectedItemSlots[2];
    const curUtilId = validFacItem(p.utilityItemId);
    const curTactId = validFacItem(p.tacticalItemId);
    const curPackId = validFacItem(p.packItemId);
    const ownedItemSet = new Set(
      (Array.isArray(p.itemSlots) ? p.itemSlots : [curUtilId, curTactId, curPackId])
        .map(validFacItem)
        .filter(Boolean)
    );

    const isItemAvailable = (itemDef) => {
      if (!itemDef) return false;
      if (typeof world.isItemUnlocked === 'function') {
        return world.isItemUnlocked('ally', itemDef.id);
      }
      return !isLiveDrxServer || world.isDrxLoadoutObjectUnlocked(itemDef.objectKey, 'item', itemDef);
    };

    const clearLockedItemFromSlots = (id) => {
      for (let si = 0; si < this.selectedItemSlots.length; si++) {
        if (this.selectedItemSlots[si] === id) this.selectedItemSlots[si] = null;
      }
      this.selectedUtilityId = this.selectedItemSlots[0];
      this.selectedItemId = this.selectedItemSlots[1];
      this.selectedPackId = this.selectedItemSlots[2];
    };

    let anyUtilUnlocked = false;
    for (const ref of this._loadoutRefs.utilities) {
      const { itemDef } = ref;
      const unlocked = isItemAvailable(itemDef);
      if (unlocked) anyUtilUnlocked = true;
      const isCur = unlocked && ownedItemSet.has(itemDef.id);
      const unaffordable = unlocked && !isCur && (itemDef.cost || 0) > povGold;
      ref.btn.disabled = !unlocked;
      ref.btn.dataset.unaffordable = unaffordable ? '1' : '0';
      ref.btn.classList.toggle('locked', !unlocked);
      ref.btn.classList.toggle('unaffordable', unaffordable);
      ref.btn.classList.toggle('drx-locked-hidden', !unlocked);
      if (ref.reqEl) ref.reqEl.classList.toggle('hidden', !unaffordable);
      if (!unlocked) clearLockedItemFromSlots(itemDef.id);
      ref.btn.classList.toggle('active', unlocked && !unaffordable && this.selectedItemSlots.includes(itemDef.id));
      ref.subEl.textContent = !unlocked
        ? 'Locked'
        : isCur || itemDef.cost === 0
          ? `0g`
          : `${itemDef.cost}g`;
    }

    let anyItemUnlocked = false;
    for (const ref of this._loadoutRefs.items) {
      const { itemDef } = ref;
      const unlocked = isItemAvailable(itemDef);
      if (unlocked) anyItemUnlocked = true;
      const isCur = unlocked && ownedItemSet.has(itemDef.id);
      const unaffordable = unlocked && !isCur && (itemDef.cost || 0) > povGold;
      ref.btn.disabled = !unlocked;
      ref.btn.dataset.unaffordable = unaffordable ? '1' : '0';
      ref.btn.classList.toggle('locked', !unlocked);
      ref.btn.classList.toggle('unaffordable', unaffordable);
      ref.btn.classList.toggle('drx-locked-hidden', !unlocked);
      if (ref.reqEl) ref.reqEl.classList.toggle('hidden', !unaffordable);
      if (!unlocked) clearLockedItemFromSlots(itemDef.id);
      ref.btn.classList.toggle('active', unlocked && !unaffordable && this.selectedItemSlots.includes(itemDef.id));
      ref.subEl.textContent = !unlocked
        ? 'Locked'
        : isCur || itemDef.cost === 0
          ? `0g`
          : `${itemDef.cost}g`;
    }

    const updateItemStock = (ref, unlocked) => {
      if (!ref.stockEl || !(ref.itemDef?.maxDeployment > 0)) return false;
      const deployed = (world.deployables || []).filter(
        (d) => d && d.ownerId === p.id && d.kind === ref.itemDef.id
      ).length;
      const remStock = Math.max(0, ref.itemDef.maxDeployment - deployed);
      ref.stockEl.textContent = remStock > 0 ? `${remStock} in stock` : 'Out of stock';
      ref.stockEl.classList.toggle('out-of-stock', remStock <= 0);
      ref.stockEl.classList.toggle('hidden', !unlocked);
      return remStock <= 0;
    };

    let anyPackUnlocked = false;
    for (const ref of this._loadoutRefs.packs) {
      const { itemDef } = ref;
      const unlocked = isItemAvailable(itemDef);
      if (unlocked) anyPackUnlocked = true;
      const isCur = unlocked && ownedItemSet.has(itemDef.id);
      const outOfStock = updateItemStock(ref, unlocked);
      const unaffordable = unlocked && !isCur && !outOfStock && (itemDef.cost || 0) > povGold;
      ref.btn.disabled = !unlocked || outOfStock;
      ref.btn.dataset.unaffordable = unaffordable ? '1' : '0';
      ref.btn.classList.toggle('locked', !unlocked || outOfStock);
      ref.btn.classList.toggle('unaffordable', unaffordable);
      ref.btn.classList.toggle('drx-locked-hidden', !unlocked);
      if (ref.reqEl) ref.reqEl.classList.toggle('hidden', !unaffordable);
      if (!unlocked) clearLockedItemFromSlots(itemDef.id);
      ref.btn.classList.toggle('active', unlocked && !unaffordable && !outOfStock && this.selectedItemSlots.includes(itemDef.id));
      ref.subEl.textContent = !unlocked
        ? 'Locked'
        : isCur || itemDef.cost === 0
          ? `0g`
          : `${itemDef.cost}g`;
    }
    if (!anyUtilUnlocked && !anyItemUnlocked && !anyPackUnlocked) {
      this.selectedItemSlots = [null, null, null];
      this.selectedUtilityId = null;
      this.selectedItemId = null;
      this.selectedPackId = null;
    }

    const pReqPanel = document.getElementById('unit-pending-request-panel');
    const pReqTxt = document.getElementById('unit-pending-request-text');
    if (pReqPanel) {
      if (this._pendingLoadoutRequest) {
        pReqPanel.classList.remove('hidden');
        if (pReqTxt) {
          pReqTxt.textContent = `Requested ${this._pendingLoadoutRequest.label} (${this._pendingLoadoutRequest.cost}g) from Commander`;
        }
      } else {
        pReqPanel.classList.add('hidden');
      }
    }

    // 4. Sync Unit Class Cards & Primary Footer Deploy Button
    const firstUnlockedUnit =
      f.units.find((u) =>
        isLiveDrxServer
          ? world.isDrxLoadoutObjectUnlocked(u.objectKey, 'unit', u)
          : (!u.reqBuilding || world.hasCompletedBuilding('ally', u.reqBuilding)) && allyTeam.tier >= (u.minTier || 1)
      ) || f.units[0];
    if (!this.selectedClassId || !f.units.some((u) => u.id === this.selectedClassId)) {
      this.selectedClassId = firstUnlockedUnit.id;
    } else if (isLiveDrxServer) {
      const curSelU = f.units.find((u) => u.id === this.selectedClassId);
      if (curSelU && !world.isDrxLoadoutObjectUnlocked(curSelU.objectKey, 'unit', curSelU)) {
        this.selectedClassId = firstUnlockedUnit.id;
      }
    }
    const selWep = WEAPON_DEFS[this.selectedWeaponId];
    const itemSwitchCost = this.selectedItemSlots.reduce((sum, id) => {
      if (!id || ownedItemSet.has(id) || !TACTICAL_ITEMS[id]) return sum;
      return sum + (TACTICAL_ITEMS[id].cost || 0);
    }, 0);

    let selectedUnitReady = false;
    let selectedUnitName = f.units[0].name;
    let selectedTotalCost = 0;

    for (const ref of this._loadoutRefs.units) {
      const { uDef } = ref;
      const hasBldg = !uDef.reqBuilding || world.hasCompletedBuilding('ally', uDef.reqBuilding);
      const hasTier = allyTeam.tier >= (uDef.minTier || 1);
      const hasTech = isLiveDrxServer
        ? world.isDrxLoadoutObjectUnlocked(uDef.objectKey, 'unit', uDef)
        : hasBldg && hasTier;

      const wepForUnit =
        uDef.allowCustomWeapon && selWep ? selWep : WEAPON_DEFS[uDef.defaultWeapon];
      const extraWepCost =
        uDef.allowCustomWeapon && wepForUnit && wepForUnit.id !== uDef.defaultWeapon
          ? wepForUnit.cost
          : 0;
      const totalCost = uDef.cost + extraWepCost + itemSwitchCost;
      const canAfford = (isLiveDrxServer ? povGold : p.personalGold) >= totalCost || totalCost === 0;
      const ready = hasTech && canAfford && !respawnWaiting;
      const isSelected = uDef.id === this.selectedClassId;

      ref.card.classList.toggle('locked', !hasTech);
      ref.card.classList.toggle('unaffordable', Boolean(hasTech && !canAfford));
      ref.card.classList.toggle('drx-locked-hidden', Boolean(isLiveDrxServer && !hasTech));
      ref.card.classList.toggle('selected-unit', isSelected);
      ref.costEl.textContent = totalCost === 0 ? 'FREE DEPLOY' : `${totalCost} Gold`;
      ref.metaEl.textContent = `HP: ${uDef.hp} • ${uDef.speed.toFixed(1)} m/s • ${wepForUnit.name} • ${uDef.melee.name} (${uDef.melee.damage})`;

      if (!hasTech) {
        const reqB = f.buildings.find((b) => b.id === uDef.reqBuilding);
        const bLabel = reqB ? reqB.name : 'HQ';
        ref.reqEl.textContent = isLiveDrxServer
          ? `Locked (Requires ${bLabel} / Research)`
          : `Requires: ${bLabel} (Tier ${uDef.minTier || 1})`;
        ref.reqEl.classList.remove('hidden');
      } else {
        ref.reqEl.classList.add('hidden');
      }

      ref.btn.disabled = !ready;
      ref.btn.textContent =
        respawnWaiting
          ? `Wait ${Math.max(1, Math.ceil(Number(p.respawnTimer || 0)))}s`
          : !hasTech
            ? 'LOCKED'
            : `DEPLOY ${uDef.name.toUpperCase()}`;

      if (isSelected) {
        selectedUnitReady = ready;
        selectedUnitName = uDef.name;
        selectedTotalCost = totalCost;
      }
    }

    if (this.els.primaryDeployBtn) {
      const respawnSec = Math.max(1, Math.ceil(Number(p.respawnTimer || 0)));
      this.els.primaryDeployBtn.disabled = !selectedUnitReady;
      this.els.primaryDeployBtn.textContent =
        respawnWaiting
          ? String(respawnSec)
          : selectedTotalCost > 0
            ? `SPAWN ($${selectedTotalCost})`
            : 'SPAWN';
      this.els.primaryDeployBtn.title =
        selectedTotalCost > 0
          ? `Deploy ${selectedUnitName} ($${selectedTotalCost}) [Enter]`
          : `Deploy ${selectedUnitName} [Enter]`;
    }
    if (this.els.spawnCommanderBtn && !world.isNativeDemo) {
      const hasAllyCmd = Boolean(world.teams?.ally?.hasCommander && !p.inCommanderSeat);
      this.els.spawnCommanderBtn.textContent = 'COMMAND';
      this.els.spawnCommanderBtn.classList.toggle('hidden', hasAllyCmd);
    }

    // 5. Sync Arched Unit Showcase, Spectator Loadout State & Interactive 5-Slot Inventory Strip (#loadout-inv-strip)
    const isDemoSpectateLoadout = Boolean(
      world.isNativeDemo &&
        world.drxPov &&
        (world.drxPov.followClientNum !== null && world.drxPov.followClientNum !== undefined)
    );
    if (this.els.loadoutModal) {
      this._setClass(this.els.loadoutModal, 'demo-spectate-loadout', isDemoSpectateLoadout);
    }
    if (this.els.loadoutChatLog) {
      this._setClass(this.els.loadoutChatLog, 'hidden', !isDemoSpectateLoadout);
      if (isDemoSpectateLoadout) {
        const chats = Array.isArray(world.drxChatLog) ? world.drxChatLog.slice(-7) : [];
        const chatKey = chats.map((c) => `${c.kind || ''}:${c.text || ''}`).join('\n');
        if (this._loadoutChatKey !== chatKey) {
          this._loadoutChatKey = chatKey;
          this.els.loadoutChatLog.replaceChildren();
          for (const entry of chats) {
            const line = document.createElement('div');
            line.className = `loadout-chat-line${entry.kind === 'sys' ? ' sys' : ''}`;
            line.textContent = String(entry.text || '');
            this.els.loadoutChatLog.appendChild(line);
          }
        }
      }
    }

    const selUDef = f.units.find((u) => u.id === this.selectedClassId) || f.units[0];
    if (selUDef) {
      const pUrl = this._getPortraitUrl(selUDef.id);
      if (pUrl && this.els.loadoutShowcaseImg) {
        this._updateSafeAssetImg(this.els.loadoutShowcaseImg, pUrl);
      }
      this._setText(this.els.loadoutShowcaseName, selUDef.name);
      const povHp =
        world.isNativeDemo && world.drxPov && Number(world.drxPov.maxHp) > 0
          ? Number(world.drxPov.hp) || 0
          : selUDef.hp || 250;
      const povMaxHp =
        world.isNativeDemo && world.drxPov && Number(world.drxPov.maxHp) > 0
          ? Number(world.drxPov.maxHp)
          : Math.max(1, selUDef.hp || 250);
      this._setBar(this.els.loadoutShowcaseHp, povHp, Math.max(1, povMaxHp));
    }
    if (Array.isArray(this.els.loadoutInvSlots) && this.els.loadoutInvSlots.length === 5) {
      const povInv =
        world.isNativeDemo && world.drxPov && Array.isArray(world.drxPov.inventory) && world.drxPov.inventory.length
          ? world.drxPov.inventory
          : null;
      const wepForSel = selUDef?.allowCustomWeapon
        ? selWep
        : WEAPON_DEFS[selUDef?.defaultWeapon];
      const slotItemIds = Array.isArray(this.selectedItemSlots) && this.selectedItemSlots.length === 3
        ? this.selectedItemSlots
        : [this.selectedUtilityId, this.selectedItemId, this.selectedPackId];
      const uDef3 = TACTICAL_ITEMS[slotItemIds[0]];
      const tDef4 = TACTICAL_ITEMS[slotItemIds[1]];
      const pDef5 = TACTICAL_ITEMS[slotItemIds[2]];
      const hasAmmoPack = slotItemIds.includes('ammo_pack');
      const slotCaption = (idx) => (idx === 0 ? 'Melee' : idx === 1 ? 'Weapon' : `Item ${idx + 1}`);
      const stripData = povInv
        ? [0, 1, 2, 3, 4].map((idx) => {
            const it = povInv.find((x) => Number(x.slot) === idx);
            if (!it) return { iconKey: null, label: slotCaption(idx), itemName: slotCaption(idx), count: '', empty: true };
            const res = resolveDrxInventoryEntry(it.name, world.allyFaction);
            const cnt = this._formatLoadoutSlotCount(idx, res, typeof it.ammo === 'number' ? it.ammo : null, false);
            return {
              iconKey: res?.iconKey || null,
              label: slotCaption(idx),
              itemName: res?.name || slotCaption(idx),
              count: cnt,
              empty: false,
            };
          })
        : [
            { iconKey: selUDef?.meleeIconKey || null, label: 'Melee', itemName: selUDef?.melee?.name || 'Melee', count: '', empty: false },
            { iconKey: wepForSel?.iconKey || null, label: 'Weapon', itemName: wepForSel?.name || 'Weapon', count: this._formatLoadoutSlotCount(1, wepForSel, null, hasAmmoPack), empty: !wepForSel },
            { iconKey: uDef3?.iconKey || null, label: 'Item 3', itemName: uDef3?.name || 'Item 3', count: this._formatLoadoutSlotCount(2, uDef3, null, false), empty: !uDef3 },
            { iconKey: tDef4?.iconKey || null, label: 'Item 4', itemName: tDef4?.name || 'Item 4', count: this._formatLoadoutSlotCount(3, tDef4, null, false), empty: !tDef4 },
            { iconKey: pDef5?.iconKey || null, label: 'Item 5', itemName: pDef5?.name || 'Item 5', count: this._formatLoadoutSlotCount(4, pDef5, null, false), empty: !pDef5 },
          ];
      for (let i = 0; i < 5; i++) {
        const ref = this.els.loadoutInvSlots[i];
        const d = stripData[i];
        if (!ref?.btn) continue;
        this._setClass(ref.btn, 'slot-empty', Boolean(d.empty));
        this._updateImgIcon(ref.icon, d.empty ? null : d.iconKey);
        this._setText(ref.lbl, d.label);
        if (ref.count) {
          this._setClass(ref.count, 'hidden', !d.count);
          this._setText(ref.count, d.count);
        }
        const tipDef = i === 1 ? wepForSel : i === 2 ? uDef3 : i === 3 ? tDef4 : i === 4 ? pDef5 : null;
        const tipCost = tipDef?.cost ? `${tipDef.cost}g` : 'Starter';
        const tipCd = tipDef?.cooldown ? ` • ${tipDef.cooldown}s CD` : '';
        const tipStr =
          i === 0
            ? `[1] ${d.itemName || d.label} (Melee)`
            : `[${i + 1}] ${d.itemName || d.label} (${tipCost}${tipCd} • LMB Cycle • RMB Reset)`;
        if (ref.btn.title !== tipStr) ref.btn.title = tipStr;
      }
    }
  }

  refreshLoadout(world) {
    if (this.els.loadoutModal.classList.contains('hidden')) return;
    if (!world || !world.player) return;
    this._activeLoadoutWorld = world;
    this._ensureLoadoutStructure(world);
    this._syncLoadoutState(world);
    this.renderRespawnMapCanvas(world);
  }

  showGameOver(world) {
    this.els.gameoverModal.classList.remove('hidden');
    const won = world.winner === 'ally';
    this._updateSafeAssetImg(
      this.els.gameoverBannerImg,
      won ? './assets/gui/victory.png' : './assets/gui/defeat.png'
    );
    this.els.gameoverTitle.textContent = won ? 'GLORIOUS VICTORY!' : 'STRONGHOLD FALLEN';
    this.els.gameoverSubtitle.textContent = won
      ? `Your forces shattered the enemy ${FACTIONS[world.enemyFaction].hqName}!`
      : `The enemy Horde overwhelmed your ${FACTIONS[world.allyFaction].hqName}.`;
    if (this.els.resumeDuelBtn) {
      this._setClass(
        this.els.resumeDuelBtn,
        'hidden',
        !Boolean(world.endgameDuel?.active || world.duelState?.active)
      );
    }

    this.els.gameoverStats.replaceChildren();
    const mins = Math.floor(world.time / 60);
    const secs = String(Math.floor(world.time % 60)).padStart(2, '0');
    const items = [
      ['Match Time', `${mins}:${secs}`],
      ['Enemy Kills', String(world.stats.kills)],
      ['Monkits & NPCs', String(world.stats.npcKills || 0)],
      ['Siege Damage', String(world.stats.structureDamage)],
      ['Buildings Built', String(world.stats.buildingsBuilt)],
      ['Warrior Level', `Lv. ${world.player ? world.player.level : 1}`],
    ];
    for (const [lbl, val] of items) {
      const box = document.createElement('div');
      box.className = 'stat-box';
      const vEl = document.createElement('span');
      vEl.className = 'stat-val';
      vEl.textContent = val;
      const lEl = document.createElement('span');
      lEl.className = 'stat-lbl';
      lEl.textContent = lbl;
      box.appendChild(vEl);
      box.appendChild(lEl);
      this.els.gameoverStats.appendChild(box);
    }

    // Populate Hall of Fame Awards (ui_endgame_init.cfg)
    const allUnits = Array.isArray(world.units) && world.units.length > 0
      ? world.units
      : world.player
        ? [world.player]
        : [];
    const pickTop = (scoreFn) => {
      let best = allUnits[0] || { name: 'Nomad', kills: 0, xp: 0, bldgDamageDealt: 0, goldGathered: 0, hpHealed: 0 };
      let bestVal = -1;
      for (const u of allUnits) {
        const v = scoreFn(u);
        if (v > bestVal) {
          bestVal = v;
          best = u;
        }
      }
      return { unit: best, val: Math.max(0, bestVal) };
    };

    const mvp = pickTop((u) => (u.kills || 0) * 100 + (u.xp || 0));
    const siege = pickTop((u) => u.bldgDamageDealt || (u.isPlayer ? world.stats?.structureDamage || 0 : 0));
    const harvester = pickTop((u) => u.goldGathered || (u.isWorker ? 300 : 0));
    const medic = pickTop((u) => u.hpHealed || (u.def?.isHealer ? 250 : 0));

    if (this.els.gameoverHofAwards) {
      this.els.gameoverHofAwards.replaceChildren();
      const awards = [
        ['MVP Warrior', mvp.unit.name || 'Nomad', `${mvp.unit.kills || 0} Kills • Lv.${mvp.unit.level || 1}`],
        ['Siege Breaker', siege.unit.name || 'Siege', `${Math.round(siege.val)} Bldg Dmg`],
        ['Master Harvester', harvester.unit.name || 'Worker', `${Math.round(harvester.val)} Resources`],
        ['Battle Medic', medic.unit.name || 'Chaplain', `${Math.round(medic.val)} HP Healed`],
      ];
      for (const [titleTxt, winnerTxt, metricTxt] of awards) {
        const card = document.createElement('div');
        card.className = 'hof-award-card';
        const tEl = document.createElement('span');
        tEl.className = 'hof-award-title';
        tEl.textContent = titleTxt;
        const wEl = document.createElement('span');
        wEl.className = 'hof-award-winner';
        wEl.textContent = winnerTxt;
        const mEl = document.createElement('span');
        mEl.className = 'hof-award-metric';
        mEl.textContent = metricTxt;
        card.appendChild(tEl);
        card.appendChild(wEl);
        card.appendChild(mEl);
        this.els.gameoverHofAwards.appendChild(card);
      }
    }

    // Populate Full Match Scoreboard Tab inside #gameover-scoreboard-wrap
    if (this.els.gameoverScoreboardWrap) {
      this.els.gameoverScoreboardWrap.replaceChildren();
      const tbl = document.createElement('table');
      tbl.className = 'sb-table';
      const thead = document.createElement('thead');
      const headTr = document.createElement('tr');
      for (const hCol of ['Name', 'Team', 'Class', 'Lv', 'Kills', 'Deaths', 'Bldg Dmg', 'Econ']) {
        const th = document.createElement('th');
        th.textContent = hCol;
        headTr.appendChild(th);
      }
      thead.appendChild(headTr);
      tbl.appendChild(thead);

      const tbody = document.createElement('tbody');
      const sortedAll = [...allUnits].sort(
        (a, b) => (b.kills || 0) - (a.kills || 0) || (b.bldgDamageDealt || 0) - (a.bldgDamageDealt || 0)
      );
      for (const u of sortedAll) {
        const tr = document.createElement('tr');
        tr.className = u.isPlayer ? 'sb-row sb-row-player' : 'sb-row';
        const cells = [
          u.isPlayer ? `${u.name} (YOU)` : u.name || 'Unit',
          u.team === 'ally' ? 'Allied' : 'Enemy',
          u.def?.name || u.classId || (u.isWorker ? 'Worker' : 'Warrior'),
          String(u.level || 1),
          String(u.kills || 0),
          String(u.deaths || 0),
          String(Math.round(u.bldgDamageDealt || 0)),
          String(Math.round((u.goldGathered || 0) + (u.hpHealed || 0))),
        ];
        for (const cVal of cells) {
          const td = document.createElement('td');
          td.textContent = cVal;
          tr.appendChild(td);
        }
        tbody.appendChild(tr);
      }
      tbl.appendChild(tbody);
      this.els.gameoverScoreboardWrap.appendChild(tbl);
    }

    this.switchEndgameTab('overview');
    this._endgameCountdownSec = 30;
    this._endgameCountdownPaused = Boolean(world.qaMode);
    this._lastEndgameTickMs = typeof performance !== 'undefined' && performance.now ? performance.now() : 0;
    if (this.els.endgameTimerPill) {
      this._setText(this.els.endgameTimerPill, this._endgameCountdownPaused ? 'Timer Paused' : `Next Match in ${this._endgameCountdownSec}s`);
    }
    if (this.els.endgamePauseTimerBtn) {
      this._setText(this.els.endgamePauseTimerBtn, this._endgameCountdownPaused ? 'Resume Timer' : 'Pause Timer');
    }
  }

  _setText(el, text) {
    if (!el) return;
    const s = String(text);
    if (el.textContent !== s) {
      el.textContent = s;
    }
  }

  _setBar(el, val, max) {
    if (!el) return;
    if (el.max !== max) el.max = max;
    if (el.value !== val) el.value = val;
  }

  _setClass(el, cls, enabled) {
    if (!el || !el.classList) return;
    const want = Boolean(enabled);
    if (el.classList.contains(cls) !== want) {
      el.classList.toggle(cls, want);
    }
  }

  update(world, uiState, renderer, fps) {
    this._activeLoadoutWorld = world;
    const ally = world.teams.ally;
    const enemy = world.teams.enemy;

    // Top HQ Bars
    const hideBeastDemoHq = Boolean(world.isNativeDemo && world.allyFaction === 'beast');
    if (this.els.allyHqIcon) {
      this._setClass(this.els.allyHqIcon, 'hidden', hideBeastDemoHq);
      if (!hideBeastDemoHq) {
        const hqUrl =
          world.allyFaction === 'beast'
            ? './assets/icons/bldg_lair.png'
            : './assets/icons/bldg_stronghold.png';
        this._updateSafeAssetImg(this.els.allyHqIcon, hqUrl);
      }
    }
    if (ally.hq) {
      this._setBar(
        this.els.allyHqBar,
        hideBeastDemoHq ? 0 : Math.max(0, ally.hq.hp),
        ally.hq.maxHp
      );
      this._setText(this.els.allyHqHp, `${Math.ceil(ally.hq.hp)} / ${ally.hq.maxHp}`);
    }
    if (this.els.carryStone || this.els.carryGold) {
      const cp = world.player;
      const carryAmt = cp && Number.isFinite(Number(cp.carryAmount)) ? Math.max(0, Math.floor(Number(cp.carryAmount))) : 0;
      this._setText(this.els.carryStone, cp?.carryType === 'redstone' ? String(carryAmt) : '0');
      this._setText(this.els.carryGold, cp?.carryType === 'gold' ? String(carryAmt) : '0');
    }
    if (enemy.hq) {
      this._setBar(this.els.enemyHqBar, Math.max(0, enemy.hq.hp), enemy.hq.maxHp);
      this._setText(this.els.enemyHqHp, `${Math.ceil(enemy.hq.hp)} / ${enemy.hq.maxHp}`);
    }

    // Economy
    this._setText(this.els.teamGold, String(Math.floor(ally.gold)));
    this._setText(this.els.teamRedstone, String(Math.floor(ally.redstone)));
    if (Array.isArray(this.els.teamPools)) {
      const pools = Array.isArray(ally.resourcePools) ? ally.resourcePools : null;
      const poolUrls = world.allyFaction === 'beast'
        ? ['./assets/gui/pool_fire.png', './assets/gui/pool_strata.png', './assets/gui/pool_entropy.png']
        : ['./assets/gui/pool_chemical.png', './assets/gui/pool_electric.png', './assets/gui/pool_magnetic.png'];
      for (let pi = 0; pi < 3; pi++) {
        const pel = this.els.teamPools[pi];
        const iel = Array.isArray(this.els.teamPoolIcons) ? this.els.teamPoolIcons[pi] : null;
        if (pel) {
          if (pools) {
            pel.classList.remove('hidden');
            this._setText(pel, String(Math.floor(pools[pi] || 0)));
          } else {
            pel.classList.add('hidden');
          }
        }
        if (iel) {
          if (pools) {
            iel.classList.remove('hidden');
            this._updateSafeAssetImg(iel, poolUrls[pi]);
          } else {
            iel.classList.add('hidden');
          }
        }
      }
    }
    this._setText(this.els.teamTier, TIER_ROMAN[ally.tier] || 'I');
    if (this.els.noCommander) {
      // Official ui_update_player_commander.cfg: show "No commander!" when team_commander < 0 (live DRX / demo replay only)
      const cmdrStats = world.drxTeamStats?.[world.allyFaction === 'beast' ? '2' : '1'];
      const cmdrId = cmdrStats ? Number(cmdrStats.c) : NaN;
      const noCmdr = Boolean((world.drxRemoteActive || world.isNativeDemo) && Number.isFinite(cmdrId) && cmdrId < 0);
      this._setClass(this.els.noCommander, 'hidden', !noCmdr);
    }
    let workerCount = 0;
    let idleWorkerCount = 0;
    for (let i = 0; i < world.units.length; i++) {
      const u = world.units[i];
      if (u.team === 'ally' && u.isWorker && !u.dead) {
        workerCount++;
        if (world.isNativeDemo ? (u.drxRawAnim === 0) : (!u.isMoving && (!u.animClip || u.animClip === 'idle'))) {
          idleWorkerCount++;
        }
      }
    }
    const demoIdleWorkers =
      world.isNativeDemo && Number.isFinite(Number(world.drxPov?.idleWorkers))
        ? Math.max(0, Math.floor(Number(world.drxPov.idleWorkers)))
        : idleWorkerCount;
    this._setText(
      this.els.teamWorkers,
      world.isNativeDemo
        ? `0 / ${demoIdleWorkers}`
        : world.drxRemoteActive
          ? `${workerCount} / ${workerCount}`
          : String(workerCount)
    );

    // Timer, Graphics & FPS
    const timerSec =
      uiState?.nativeDemoActive && Number.isFinite(Number(world.drxPov?.matchTime))
        ? Number(world.drxPov.matchTime)
        : uiState?.nativeDemoActive && Number.isFinite(Number(uiState.demoCurrentTime))
          ? Number(uiState.demoCurrentTime)
          : world.time;
    const totalSecs = Math.max(0, Math.floor(timerSec));
    if (this._lastHudTimerSec !== totalSecs) {
      this._lastHudTimerSec = totalSecs;
      const mins = String(Math.floor(totalSecs / 60)).padStart(2, '0');
      const secs = String(totalSecs % 60).padStart(2, '0');
      this._setText(this.els.matchTimer, `${mins}:${secs}`);
    }
    this._setText(this.els.fpsCounter, `${fps} FPS`);
    this._setText(
      this.els.toggleGfxBtn,
      renderer.quality === 'ultra' ? 'Graphics: ULTRA' : 'Graphics: FAST'
    );
    if (this.els.toggleMusicBtn && world.sfx && typeof world.sfx.getAudioStatus === 'function') {
      const aStat = world.sfx.getAudioStatus();
      this._setText(
        this.els.toggleMusicBtn,
        !aStat.sfxEnabled
          ? 'Audio: MUTED [M]'
          : aStat.musicEnabled
            ? 'Music: ON [M]'
            : 'Music: OFF [M]'
      );
      const nextTitle = `Now Playing: ${aStat.trackTitle} • [M] Music • [Shift+M] Mute All`;
      if (this.els.toggleMusicBtn.title !== nextTitle) {
        this.els.toggleMusicBtn.title = nextTitle;
      }
      if (this.els.nextTrackBtn) {
        const nt = `Current Track: ${aStat.trackTitle} • Click or press [N] for Next Track`;
        if (this.els.nextTrackBtn.title !== nt) this.els.nextTrackBtn.title = nt;
      }
    }

    // Mode toggles
    const isSpec = Boolean(uiState.spectatorMode || uiState.mode === 'spectator');
    const isCmd = !isSpec && uiState.mode === 'commander';
    this._setText(this.els.modeBadge, isSpec ? 'SPECTATOR' : isCmd ? 'COMMANDER RTS' : 'WARRIOR MODE');
    this._setText(this.els.toggleAutoCmdBtn, `Auto-Cmd: ${world.autoCommander ? 'ON' : 'OFF'}`);
    const showDemoVitals = Boolean(
      uiState.nativeDemoActive &&
      isSpec &&
      uiState.specMode === 'follow' &&
      uiState.specTargetUnit &&
      !uiState.specTargetUnit.dead
    );
    this._setClass(this.els.warriorHud, 'hidden', isCmd || (isSpec && !showDemoVitals));
    this._setClass(this.els.commanderHud, 'hidden', !isCmd);
    if (this.els.spectatorHud) {
      this._setClass(this.els.spectatorHud, 'hidden', !isSpec || Boolean(uiState.nativeDemoActive));
      if (isSpec && this.els.specTargetInfo) {
        if (uiState.specMode === 'follow' && uiState.specTargetUnit && !uiState.specTargetUnit.dead) {
          const u = uiState.specTargetUnit;
          const uTeam = u.team === 'ally' ? 'Legion' : u.team === 'enemy' ? 'Horde' : 'Unit';
          const hpStr = `${Math.ceil(u.hp || 0)} / ${u.maxHp || 1000}`;
          const viewStr = uiState.specFollowMode === 'firstperson' ? '1st-Person' : '3rd-Person';
          this._setText(
            this.els.specTargetInfo,
            `Following: ${u.name || u.classId} (${uTeam}) • HP: ${hpStr} • [V] ${viewStr} • [Space] Freecam • [◀/▶] Cycle Player`
          );
        } else {
          this._setText(
            this.els.specTargetInfo,
            'Freecam Mode • WASD / Mouse to Fly • Space/C: Ascend/Descend • Shift: Speed Boost • [◀/▶] Follow Player'
          );
        }
      }
    }

    // Duel Mode / Post-Game Duel Arena Banner
    const activeDuel =
      world.endgameDuel && world.endgameDuel.active
        ? world.endgameDuel
        : world.duelState && world.duelState.active
          ? world.duelState
          : null;
    if (this.els.duelArenaBar) {
      this._setClass(this.els.duelArenaBar, 'hidden', !activeDuel);
      if (activeDuel) {
        const prefix = world.matchOver
          ? world.winner === 'ally'
            ? 'VICTORY • POST-GAME DUEL ARENA'
            : 'DEFEAT • POST-GAME DUEL ARENA'
          : '1v1 DUEL ARENA';
        this._setText(this.els.duelBannerTitle, `${prefix} • ROUND ${activeDuel.round || 1}`);
        this._setText(
          this.els.duelScorePill,
          `${activeDuel.allyScore || 0} – ${activeDuel.enemyScore || 0}`
        );
        if (this.els.duelMeleeBtn) {
          this._setText(
            this.els.duelMeleeBtn,
            `Melee Only: ${activeDuel.meleeOnly ? 'ON' : 'OFF'}`
          );
        }
        if (this.els.duelSummaryBtn) {
          this._setClass(this.els.duelSummaryBtn, 'hidden', !world.matchOver);
        }
      }
    }

    // Interactive Guided Tutorial HUD Card (.gs & .trigger)
    const activeTut = world.tutorialState && world.tutorialState.active ? world.tutorialState : null;
    if (this.els.tutorialHudCard) {
      this._setClass(this.els.tutorialHudCard, 'hidden', !activeTut);
      if (activeTut) {
        if (
          this.els.tutorialTrackSelect &&
          activeTut.trackId &&
          this.els.tutorialTrackSelect.value !== activeTut.trackId
        ) {
          this.els.tutorialTrackSelect.value = activeTut.trackId;
        }
        const steps = Array.isArray(activeTut.steps) ? activeTut.steps : [];
        const stepIdx = Math.max(0, Math.min(Math.max(0, steps.length - 1), activeTut.stepIndex || 0));
        const curStep = steps[stepIdx] || null;
        this._setText(
          this.els.tutorialScriptLabel,
          activeTut.completed ? 'COMPLETE (.gs)' : curStep?.id || '01_waypoint.trigger'
        );
        this._setText(
          this.els.tutorialStepLabel,
          activeTut.completed ? 'GRADUATED (+1000G)' : `STEP ${stepIdx + 1} / ${Math.max(1, steps.length)}`
        );
        this._setText(
          this.els.tutorialObjectiveText,
          activeTut.completed
            ? 'Training Complete! +1,000 Personal Gold Awarded — continue practicing or open [B] Armory.'
            : curStep?.objective || curStep?.title || 'Complete the active training step.'
        );
      }
    }

    // Active Team Vote Banner (gui/standard/ui_init_votes.cfg vote_panel)
    const activeVote = world.activeVote && world.activeVote.active ? world.activeVote : null;
    if (this.els.activeVoteBanner) {
      this._setClass(this.els.activeVoteBanner, 'hidden', !activeVote);
      if (activeVote) {
        this._setText(
          this.els.voteTitleText,
          `VOTE CALLED: ${activeVote.title || activeVote.type || 'Team Proposal'}`
        );
        this._setText(
          this.els.voteTallyText,
          `Yes: ${activeVote.yesVotes ?? 1} | No: ${activeVote.noVotes ?? 0} | Time: ${Math.ceil(Math.max(0, activeVote.timeLeft ?? 15))}s`
        );
      }
    }

    if (isCmd) {
      const rotDeg =
        Math.round(((((uiState.pendingBuildYaw || 0) * 180) / Math.PI) % 360) + 360) % 360;
      if (this.els.cmdRotateBtn) {
        this._setText(this.els.cmdRotateBtn, `Rotate [R] (${rotDeg}°)`);
        this._setClass(this.els.cmdRotateBtn, 'active', Boolean(uiState.pendingBuildId));
      }
      if (uiState.pendingBuildId) {
        this._setText(
          this.els.statusBanner,
          uiState.buildBlockReason
            ? `Blocked: ${uiState.buildBlockReason} • [R] Rotate (${rotDeg}°) • Right-Click or ESC to cancel`
            : `Left-Click green terrain ghost to place (${rotDeg}°) • [R] Rotate • Right-Click or ESC to cancel`
        );
      } else if (uiState.pendingPowerId) {
        this._setText(
          this.els.statusBanner,
          'Left-Click battlefield to unleash Commander Tactical Power • Right-Click to cancel'
        );
      } else {
        this._setText(
          this.els.statusBanner,
          'RTS Commander (Immortal Seat): Drag LMB to select • [1-0] Build • [R] Rotate/Rally • [C] Warrior'
        );
      }
      this._updateCommanderPanel(world, uiState, workerCount);
    } else {
      if (uiState.pointerLocked) {
        this._setText(
          this.els.statusBanner,
          'Aim Locked • [1] 3P Melee • [2] 1P Ranged • [RMB] Block/Leap/Scope • [B] HQ Loadout • [C] RTS'
        );
      } else if (uiState.hoverAimActive) {
        this._setText(
          this.els.statusBanner,
          'Mouse Aim Active • [WASD/ZQSD] Move • [LMB] Attack • [RMB] Block/Leap • [B] HQ Loadout'
        );
      } else {
        this._setText(
          this.els.statusBanner,
          'Click Battlefield to Engage • [WASD/ZQSD/Arrows] Move • [1] 3P Melee • [2] 1P Ranged • [B] HQ Loadout'
        );
      }
      this._updateWarriorPanel(world, uiState);
    }

    // Event Feed (version-checked to avoid per-frame array/string allocations)
    const firstEvId = world.events.length > 0 ? world.events[0].id : 0;
    const isDemoMode = Boolean(uiState?.nativeDemoActive || world.isNativeDemo);
    const eventSig = `${world.eventVersion || 0}:${world.events.length}:${firstEvId}:${isDemoMode ? 1 : 0}`;
    if (eventSig !== this.lastEventKey) {
      this.lastEventKey = eventSig;
      this.els.eventFeed.replaceChildren();
      for (const ev of world.events) {
        const msg = String(ev.message || '');
        if (
          isDemoMode &&
          (msg.startsWith('Loaded live DRX .s2z map:') ||
            msg.startsWith('[DEMO] Decoding') ||
            msg.startsWith('Entered Spectator Mode') ||
            msg.startsWith('Welcome to '))
        ) {
          continue;
        }
        const div = document.createElement('div');
        div.className = `feed-item ${ev.kind}`;
        div.textContent = msg;
        this.els.eventFeed.appendChild(div);
      }
    }

    if (!this.els.loadoutModal.classList.contains('hidden')) {
      this.refreshLoadout(world);
    }

    if (this.els.scoreboardModal && !this.els.scoreboardModal.classList.contains('hidden')) {
      const sbTick = Math.floor((world.time || 0) * 2);
      const sbSig = `${sbTick}:${world.units.length}:${world.stats?.kills || 0}:${world.player?.isOfficer ? 1 : 0}`;
      if (sbSig !== this._lastScoreboardSig) {
        this._lastScoreboardSig = sbSig;
        this.renderScoreboard(world);
      }
    }

    if (this.els.teamLobbyModal && !this.els.teamLobbyModal.classList.contains('hidden')) {
      const lbTick = Math.floor((world.time || 0) * 2);
      const lbSig = `${lbTick}:${world.units.length}:${world.allyFaction}:${world.player?.inCommanderSeat ? 1 : 0}:${world.player?.isSpectator ? 1 : 0}`;
      if (lbSig !== this._lastLobbySig) {
        this._lastLobbySig = lbSig;
        this.renderTeamLobby(world);
      }
    }

    // Authentic Savage Dead/Respawn overlay (CL_EnterPlayerMode dead state)
    if (this.els.deathRespawnBanner) {
      const loadoutOpen = !this.els.loadoutModal.classList.contains('hidden');
      const showDeathBanner = Boolean(
        !isDemoMode &&
        !isCmd &&
        !isSpec &&
        world.player &&
        world.player.dead &&
        !world.matchOver &&
        !loadoutOpen &&
        (!this.els.teamLobbyModal || this.els.teamLobbyModal.classList.contains('hidden'))
      );
      this._setClass(this.els.deathRespawnBanner, 'hidden', !showDeathBanner);
      if (showDeathBanner) {
        const rem = Math.max(0, Number(world.player.respawnTimer || 0));
        const respawnWaiting = Boolean(rem > 0 || world.player.drxRespawnFlag === 1);
        this._setText(
          this.els.deathRespawnTitle,
          world.player.killedBy ? `SLAIN BY ${String(world.player.killedBy).toUpperCase()}` : 'FALLEN IN BATTLE'
        );
        this._setText(
          this.els.deathRespawnTimer,
          respawnWaiting ? `Respawn in ${Math.max(1, Math.ceil(rem))}s` : 'READY — CLICK LMB TO RESPAWN'
        );
        if (this.els.deathRespawnNowBtn) {
          this.els.deathRespawnNowBtn.disabled = respawnWaiting;
        }
      }
    }

    // Endgame timer countdown tick (ui_status_endgame.cfg endgame_timer)
    if (
      this.els.gameoverModal &&
      !this.els.gameoverModal.classList.contains('hidden') &&
      !this._endgameCountdownPaused &&
      this._endgameCountdownSec > 0
    ) {
      const nowMs = typeof performance !== 'undefined' && performance.now ? performance.now() : 0;
      if (nowMs > 0 && nowMs - (this._lastEndgameTickMs || 0) >= 1000) {
        this._lastEndgameTickMs = nowMs;
        this._endgameCountdownSec = Math.max(0, this._endgameCountdownSec - 1);
        if (this.els.endgameTimerPill) {
          this._setText(this.els.endgameTimerPill, `Next Match in ${this._endgameCountdownSec}s`);
        }
        if (this._endgameCountdownSec === 0 && !world.qaMode) {
          this.cb.onDuelRematch?.();
        }
      }
    }

    this._renderOverlayCanvas(world, uiState, renderer);
    this._renderMinimap(world, uiState);
  }

  _updateWarriorPanel(world, uiState = null) {
    const isDemoSpec = Boolean(
      uiState?.nativeDemoActive &&
      uiState?.specMode === 'follow' &&
      uiState?.specTargetUnit &&
      !uiState.specTargetUnit.dead
    );
    const su = isDemoSpec ? uiState.specTargetUnit : world.player;
    if (!su) return;
    const pov = (isDemoSpec || (world.drxRemoteActive && !world.isNativeDemo)) ? world.drxPov : null;
    const isPovMatch = Boolean(
      pov && (
        (typeof pov.followClientNum === 'number' && pov.followClientNum === su.drxEntId) ||
        Math.hypot((su.x || 0) - Number(pov.x || 0), (su.z || 0) - Number(pov.z || 0)) < 5.0
      )
    );
    const pHp = typeof pov?.hp === 'number' && (isPovMatch || Math.abs((su.hp || 0) - pov.hp) < 40) ? pov.hp : (su.hp || 0);
    const pMaxHp = Math.max(1, (typeof pov?.maxHp === 'number' && pov.maxHp > 0 && (isPovMatch || Math.abs((su.maxHp || 0) - pov.maxHp) < 40) ? pov.maxHp : su.maxHp) || 250);
    const povMaxStam = typeof pov?.maxStamina === 'number' && pov.maxStamina > 0 ? pov.maxStamina : 5000;
    const pMaxStam = pov ? 100 : (su.maxStamina || 100);
    const pStam =
      typeof pov?.stamina === 'number' && pov.stamina >= 0
        ? (povMaxStam !== 5000
            ? Math.min(pMaxStam, (pov.stamina / povMaxStam) * 100.0)
            : Math.min(pMaxStam, pov.stamina / 50.0))
        : su.stamina || 0;
    const pGold = typeof pov?.gold === 'number' && pov.gold > 0 ? pov.gold : (su.personalGold || 0);
    const pLevel = typeof pov?.level === 'number' && pov.level > 0 ? pov.level : (su.level || 1);
    const pXp = typeof pov?.xp === 'number' && pov.xp >= 0 ? pov.xp : (su.xp || 0);
    const pMana = typeof pov?.mana === 'number' && pov.mana >= 0 ? pov.mana : (su.mana ?? 0);
    const pSlot = pov
      ? (typeof pov.slot === 'number' && pov.slot >= 1 && pov.slot <= 5 ? pov.slot : (pov.firstPerson ? 2 : 1))
      : (su.activeSlot || 1);
    const p = {
      ...su,
      hp: pHp,
      maxHp: pMaxHp,
      stamina: pStam,
      maxStamina: pMaxStam,
      personalGold: pGold,
      level: pLevel,
      activeSlot: pSlot,
      xp: pXp,
      mana: pMana,
    };
    this._setText(this.els.playerUnitName, p.name);
    if (this.els.gameHud) {
      const isBeastHud = p.faction === 'beast';
      this._setClass(this.els.gameHud, 'faction-beast', isBeastHud);
      this._setClass(this.els.gameHud, 'faction-human', !isBeastHud);
    }
    if (this.els.playerFactionTag) {
      const fTag = FACTIONS[p.faction]?.name || (p.faction === 'beast' ? 'Beast Horde' : 'Legion of Man');
      this._setText(this.els.playerFactionTag, fTag.toUpperCase());
    }
    const hudPersonalGold =
      world.drxRemoteActive && !world.isNativeDemo && world.drxPov && typeof world.drxPov.gold === 'number'
        ? world.drxPov.gold
        : p.personalGold;
    this._setText(this.els.personalGold, String(Math.floor(hudPersonalGold)));
    this._setText(this.els.topPersonalGold, String(Math.floor(hudPersonalGold)));
    const xpGoal =
      typeof world.getXpGoalForLevel === 'function'
        ? world.getXpGoalForLevel(p.level, p.faction)
        : p.level * 120;
    const prevXpGoal =
      p.level > 1 && typeof world.getXpGoalForLevel === 'function'
        ? world.getXpGoalForLevel(p.level - 1, p.faction)
        : 0;
    this._setText(this.els.playerXp, `${Math.floor(p.xp)} / ${xpGoal}`);
    const xpSpan = Math.max(1, xpGoal - prevXpGoal);
    const xpCur = Math.max(0, Math.min(xpSpan, p.xp - prevXpGoal));
    if (this.els.playerXpBar) {
      this._setBar(this.els.playerXpBar, xpCur, xpSpan);
    }
    this._setText(this.els.playerLevel, p.isOfficer ? `★${p.level}` : String(p.level));
    const lvlTitle = p.isOfficer ? `Level ${p.level} Officer` : `Level ${p.level}`;
    if (this.els.playerLevel.title !== lvlTitle) this.els.playerLevel.title = lvlTitle;
    this._setClass(this.els.playerLevel, 'officer', Boolean(p.isOfficer));

    const hpCeil = Math.max(0, Math.ceil(p.hp));
    const hpMax = Math.max(1, p.maxHp);
    this._setBar(this.els.playerHpBar, Math.max(0, p.hp), hpMax);
    this._setText(this.els.playerHpText, `${hpCeil}/${p.maxHp}`);

    const stamMax = Math.max(1, p.maxStamina || 0);
    const stamVal = p.maxStamina > 0 ? Math.max(0, p.stamina) : 0;
    this._setBar(this.els.playerStamBar, stamVal, stamMax);
    // Sync Authentic Silverback Bottom-Right Stepped Vitals Staircase
    this._setText(this.els.hudStairHpNum, String(hpCeil));
    this._setBar(this.els.hudStairHpBar, Math.max(0, p.hp), hpMax);
    this._setText(this.els.hudStairStamNum, String(Math.floor(stamVal)));
    this._setBar(this.els.hudStairStamBar, stamVal, stamMax);
    const manaMax = Math.max(1, p.maxMana || 100);
    const manaVal = Math.max(0, Math.min(manaMax, p.mana ?? 0));
    this._setText(this.els.hudStairManaNum, String(Math.floor(p.level || 1)));
    // 3rd vertical bar shows XP progress toward next level; horizontal bar shows Beast Mana (yellow) or Human XP/Charge (magenta)
    const sbXpGoal = Math.max(25, Math.round(25 * Math.pow(p.level || 1, 1.55)));
    const sbPrevGoal = p.level > 1 ? Math.round(25 * Math.pow(p.level - 1, 1.55)) : 0;
    const sbXpSpan = Math.max(1, sbXpGoal - sbPrevGoal);
    const sbXpCur = Math.max(0, Math.min(sbXpSpan, (p.xp || 0) - sbPrevGoal));
    const effXpCur = pov ? sbXpCur : xpCur;
    const effXpSpan = pov ? sbXpSpan : xpSpan;
    this._setBar(this.els.hudStairManaBar, effXpCur, effXpSpan);
    if (p.faction === 'beast') {
      this._setText(this.els.hudStairXpNum, String(Math.floor(manaVal)));
      this._setBar(this.els.hudStairXpBar, manaVal, manaMax);
    } else {
      this._setText(this.els.hudStairXpNum, pov ? '0' : String(Math.floor(p.xp || 0)));
      this._setBar(this.els.hudStairXpBar, effXpCur, effXpSpan);
    }
    if (this.els.hudClockPill) {
      const rawSec =
        uiState?.nativeDemoActive && Number.isFinite(Number(world.drxPov?.matchTime))
          ? Number(world.drxPov.matchTime)
          : uiState?.nativeDemoActive && Number.isFinite(Number(uiState.demoCurrentTime))
            ? Number(uiState.demoCurrentTime)
            : (world.time || 0);
      const tSec = Math.max(0, Math.floor(rawSec));
      const mm = String(Math.floor(tSec / 60)).padStart(3, '0');
      const ss = String(tSec % 60).padStart(2, '0');
      this._setText(this.els.hudClockPill, `⌛ ${mm}:${ss}`);
    }
    if (Array.isArray(this.els.hudChatLines)) {
      const useDemoChat = Boolean(world.drxRemoteActive && Array.isArray(world.drxChatLog));
      const chatLines = useDemoChat
        ? world.drxChatLog.slice(-5)
        : (Array.isArray(world.events) ? world.events.slice(-5) : []);
      for (let ci = 0; ci < this.els.hudChatLines.length; ci++) {
        const lineEl = this.els.hudChatLines[ci];
        if (!lineEl) continue;
        const ev = chatLines[ci];
        this._setText(lineEl, ev ? String(ev.text || '') : '');
        const wantCls =
          ev && ev.kind === 'team'
            ? 'hud-chat-line chat-team'
            : ev && ev.kind === 'squad'
              ? 'hud-chat-line chat-squad'
              : ev && ev.kind === 'sys'
                ? 'hud-chat-line chat-sys'
                : 'hud-chat-line';
        if (lineEl.className !== wantCls) lineEl.className = wantCls;
      }
    }
    if (Array.isArray(this.els.hudKillfeedLines)) {
      const kfLines =
        world.drxRemoteActive && Array.isArray(world.drxKillFeed) ? world.drxKillFeed.slice(-6) : [];
      const allyTeamNum = world.drxPov && Number(world.drxPov.team) > 0 ? Number(world.drxPov.team) : (world.allyFaction === 'beast' ? 2 : 1);
      for (let ki = 0; ki < this.els.hudKillfeedLines.length; ki++) {
        const entry = this.els.hudKillfeedLines[ki];
        if (!entry || !entry.row) continue;
        const kev = kfLines[ki];
        const kText = kev ? String(kev.text || '') : '';
        this._setClass(entry.row, 'hidden', !kText);
        this._setText(entry.text, kText);
        if (entry.skull) {
          const isKillLine = Boolean(kev && (kev.isKill || kText.includes(' killed ')));
          this._setClass(entry.skull, 'hidden', !isKillLine);
          if (isKillLine) {
            const kTeam = Number(kev.killerTeam) || 0;
            const isAllyKill = kTeam === 0 || kTeam === allyTeamNum;
            const skullUrl = isAllyKill ? './assets/gui/skull_green.png' : './assets/gui/skull_red.png';
            this._updateSafeAssetImg(entry.skull, skullUrl);
          }
        }
      }
    }
    if (this.els.hudSpectateBanner) {
      const followName =
        world.drxPov && typeof world.drxPov.followName === 'string'
          ? world.drxPov.followName.trim()
          : '';
      const showSpecBanner = Boolean(followName && world.isNativeDemo);
      this._setClass(this.els.hudSpectateBanner, 'hidden', !showSpecBanner);
      if (showSpecBanner) {
        this._setText(this.els.hudSpectateTitle, `Spectating    ${followName}`);
      }
    }
    if (this.els.hudSquadPanel) {
      const sepVer = Number(world.drxPov?.sepVersion || 0);
      const squadsOn = Boolean(world.drxPov?.enableSquads);
      const showSquadPanel = Boolean(world.isNativeDemo && sepVer >= 1001 && squadsOn && !this.isLoadoutOpen);
      this._setClass(this.els.hudSquadPanel, 'hidden', !showSquadPanel);
    }
    const maxHoldSec = (PHYSICS_PARAMS.p_maxBlockHoldMs || 2500) / 1000;
    const guardRem = Math.max(0, maxHoldSec - (p.blockHeldDuration || p.blockHoldTimer || 0));
    this._setText(
      this.els.playerStamText,
      p.maxStamina <= 0
        ? 'NO STAM'
        : p.blocking && p.faction === 'human'
          ? `GUARD (${guardRem.toFixed(1)}s)`
          : p.sprinting && p.isMoving
            ? `SPRINT (${Math.floor(p.stamina)})`
            : `${Math.floor(p.stamina)}/${p.maxStamina}`
    );

    this._setClass(this.els.slot1Btn, 'active', p.activeSlot === 1);
    this._setClass(this.els.slot2Btn, 'active', p.activeSlot === 2);
    this._setClass(this.els.slot3Btn, 'active', p.activeSlot === 3);
    this._setClass(this.els.slot4Btn, 'active', p.activeSlot === 4);
    this._setClass(this.els.slot5Btn, 'active', p.activeSlot === 5);

    // Painted portrait + 64x64 unit emblem
    const pUrl = this._getPortraitUrl(p.def.id);
    if (pUrl) {
      this._updateSafeAssetImg(this.els.playerUnitPortrait, pUrl);
    }
    this._updateImgIcon(this.els.playerUnitIcon, p.def.iconKey);

    // Sync 5-slot inventory bar: 1:1 from pov.inventory in demo replay, or live unit inventory
    const slotRefs = [
      { btn: this.els.slot1Btn, icon: this.els.slot1Icon, count: this.els.slot1Count, name: this.els.slot1Name, sub: this.els.slot1Sub },
      { btn: this.els.slot2Btn, icon: this.els.slot2Icon, count: this.els.slot2Count, name: this.els.slot2Name, sub: this.els.slot2Sub },
      { btn: this.els.slot3Btn, icon: this.els.slot3Icon, count: this.els.slot3Count, name: this.els.slot3Name, sub: this.els.slot3Sub },
      { btn: this.els.slot4Btn, icon: this.els.slot4Icon, count: this.els.slot4Count, name: this.els.slot4Name, sub: this.els.slot4Sub },
      { btn: this.els.slot5Btn, icon: this.els.slot5Icon, count: this.els.slot5Count, name: this.els.slot5Name, sub: this.els.slot5Sub },
    ];
    const setSlotCd = (btn, ratio) => {
      if (!btn) return;
      const clamped = Math.max(0, Math.min(1, Number(ratio) || 0));
      const bucket = clamped > 0.01 ? String(Math.min(100, Math.ceil(clamped * 10) * 10)) : '';
      if (btn._lastCdBucket !== bucket) {
        btn._lastCdBucket = bucket;
        if (bucket && typeof btn.setAttribute === 'function') {
          btn.setAttribute('data-cd', bucket);
        } else if (typeof btn.removeAttribute === 'function') {
          btn.removeAttribute('data-cd');
        }
      }
      this._setClass(btn, 'on-cooldown', clamped > 0.01);
    };
    const setSlotCount = (el, txt) => {
      if (!el) return;
      this._setClass(el, 'hidden', !txt);
      this._setText(el, txt || '');
    };

    const hasPovInv = Boolean(pov && Array.isArray(pov.inventory) && pov.inventory.length > 0);
    if (hasPovInv) {
      let activeAmmoTxt = '';
      for (let idx = 0; idx < 5; idx++) {
        const ref = slotRefs[idx];
        const entry = pov.inventory.find((x) => Number(x.slot) === idx);
        if (!entry) {
          this._setClass(ref.btn, 'slot-empty', true);
          this._updateImgIcon(ref.icon, null);
          this._setText(ref.name, '');
          this._setText(ref.sub, '');
          setSlotCount(ref.count, '');
          setSlotCd(ref.btn, 0);
          if (ref.btn && ref.btn.title !== `[${idx + 1}] Empty Slot`) ref.btn.title = `[${idx + 1}] Empty Slot`;
          continue;
        }
        const resolved = resolveDrxInventoryEntry(entry.name, p.faction);
        const label = resolved?.name || entry.name || `Slot ${idx + 1}`;
        const ammoNum = typeof entry.ammo === 'number' ? entry.ammo : -1;
        this._setClass(ref.btn, 'slot-empty', false);
        this._updateImgIcon(ref.icon, resolved?.iconKey || (idx === 0 ? p.def.meleeIconKey : null));
        this._setText(ref.name, idx >= 2 && ammoNum >= 0 ? `${label} x${ammoNum}` : label);
        this._setText(
          ref.sub,
          idx === 0
            ? (p.faction === 'human' ? '3P • Block' : '3P • Leap')
            : idx === 1
              ? (ammoNum >= 0 ? `Ammo ${ammoNum}` : '1P Ranged')
              : (ammoNum <= 0 ? 'Empty' : 'Ready')
        );
        setSlotCount(ref.count, idx >= 1 && ammoNum > 0 ? String(ammoNum) : '');
        setSlotCd(ref.btn, 0);
        const tip = `[${idx + 1}] ${label}${ammoNum >= 0 ? ` (${ammoNum})` : ''}`;
        if (ref.btn && ref.btn.title !== tip) ref.btn.title = tip;
        if (idx === 1 && ammoNum >= 0 && p.activeSlot === 2) {
          activeAmmoTxt = String(ammoNum);
        }
      }
      if (!activeAmmoTxt && typeof pov.ammo === 'number' && pov.ammo > 0 && p.activeSlot === 2) {
        activeAmmoTxt = String(pov.ammo);
      }
      if (this.els.hudAmmoReadout) {
        this._setClass(this.els.hudAmmoReadout, 'hidden', !activeAmmoTxt);
        this._setText(this.els.hudAmmoReadout, activeAmmoTxt);
      }
    } else {
      for (let i = 0; i < 5; i++) this._setClass(slotRefs[i].btn, 'slot-empty', false);

      // Authentic Savage XR / DRX Slot Order: [1] = 3P Melee, [2] = 1P Ranged
      this._updateImgIcon(this.els.slot1Icon, p.def.meleeIconKey);
      this._setText(this.els.slot1Name, p.def.melee.name);
      this._setText(
        this.els.slot1Sub,
        p.faction === 'human'
          ? (p.blockRecastCooldown || 0) > 0 && !p.blocking
            ? `Guard ${p.blockRecastCooldown.toFixed(1)}s`
            : '3P • Block'
          : '3P • Leap'
      );
      setSlotCount(this.els.slot1Count, '');
      setSlotCd(this.els.slot1Btn, 0);
      if (this.els.slot1Btn) {
        const t1 = `[1] ${p.def.melee.name} (${p.def.melee.damage || 60} dmg • ${p.faction === 'human' ? 'RMB Block' : 'RMB Leap'})`;
        if (this.els.slot1Btn.title !== t1) this.els.slot1Btn.title = t1;
      }

      const wep = p.equippedWeapon || WEAPON_DEFS[p.def.defaultWeapon];
      this._updateImgIcon(this.els.slot2Icon, wep ? wep.iconKey : null);
      this._setText(this.els.slot2Name, wep ? wep.name : 'Ranged');
      const chargePct = p.weaponCharging ? Math.round((p.weaponChargeRatio || 0) * 100) : 0;
      const heatPct = Math.round((p.weaponHeat || 0) * 100);
      this._setText(
        this.els.slot2Sub,
        p.weaponCharging && chargePct > 0
          ? `CHARGE ${chargePct}%`
          : p.rangedCooldown > 0
            ? `${p.rangedCooldown.toFixed(1)}s`
            : heatPct > 8
              ? `HEAT ${heatPct}%`
              : wep?.chargeTimeMs
                ? 'Hold Charge'
                : '1P Ranged'
      );
      const slot2AmmoBadge = wep && (wep.maxAmmo || 0) > 0 && !(wep.manaCost > 0) && (p.ammo || 0) > 0
        ? String(Math.floor(p.ammo))
        : '';
      setSlotCount(this.els.slot2Count, slot2AmmoBadge);
      setSlotCd(this.els.slot2Btn, wep?.cooldown ? (p.rangedCooldown || 0) / wep.cooldown : 0);
      if (this.els.slot2Btn && wep) {
        const t2 = `[2] ${wep.name} (${wep.damage || 0} dmg • ${wep.cost ? `${wep.cost}g` : 'Starter'})`;
        if (this.els.slot2Btn.title !== t2) this.els.slot2Btn.title = t2;
      }
      if (this.els.hudAmmoReadout) {
        const showAmmo = p.activeSlot === 2 && typeof p.ammo === 'number' && p.ammo >= 0 && p.faction === 'human';
        this._setClass(this.els.hudAmmoReadout, 'hidden', !showAmmo);
        this._setText(this.els.hudAmmoReadout, showAmmo ? String(Math.max(0, Math.floor(p.ammo))) : '');
      }

      // Slots 3-5: Free-form faction-accurate items (honoring cross-category itemSlots[0..2] & invSlotOrder)
      const resolveFreeSlot = (rawId, fallbackSlot) => {
        if (!rawId) return null;
        if (TACTICAL_ITEMS[rawId]?.faction === p.faction) return TACTICAL_ITEMS[rawId];
        const sId = sanitizeItemForFaction(rawId, p.faction, fallbackSlot);
        return sId ? TACTICAL_ITEMS[sId] || null : null;
      };
      const slot3Raw = Array.isArray(p.itemSlots) ? p.itemSlots[0] : p.utilityItemId;
      const slot4Raw = Array.isArray(p.itemSlots) ? p.itemSlots[1] : p.tacticalItemId;
      const slot5Raw = Array.isArray(p.itemSlots) ? p.itemSlots[2] : p.packItemId;
      const uItem = !p.def.isHealer && !p.isWorker ? resolveFreeSlot(slot3Raw, 'utility') : null;
      const uCharges = uItem ? Math.max(0, p.utilityCharges ?? (uItem.charges || 0)) : 0;
      const tItem = resolveFreeSlot(slot4Raw, 'tactical');
      const tCharges = Math.max(0, p.tacticalCharges ?? (tItem ? tItem.charges || 1 : 0));
      const pItem = resolveFreeSlot(slot5Raw, 'pack');
      const pCharges = Math.max(0, p.packCharges ?? (pItem ? pItem.charges || 1 : 0));

      const fmtSlotCount = (it, chg) => (it && !it.isPassive && chg > 0 ? String(chg) : '');
      const isLiveDrxHud = Boolean(world.drxRemoteActive && !world.isNativeDemo);
      const canonicalSlotModels = {
        3: uItem
          ? {
              iconKey: uItem.iconKey,
              name: uItem.isPassive ? uItem.name : `${uItem.name} x${uCharges}`,
              sub: uItem.isPassive ? 'Passive' : (uCharges <= 0 ? 'Empty' : p.kitCooldown > 0 ? `${Math.ceil(p.kitCooldown)}s CD` : 'Ready'),
              count: fmtSlotCount(uItem, uCharges),
              cdFrac: uItem.cooldown ? (p.kitCooldown || 0) / uItem.cooldown : 0,
              tip: `${uItem.name} (${uItem.isPassive ? 'Passive' : `x${uCharges}`} • ${uItem.cost || 0}g • RMB Drop • Shift+Click Swap)`,
              empty: !uItem.isPassive && uCharges <= 0,
            }
          : isLiveDrxHud
            ? {
                iconKey: null,
                name: 'Item 3',
                sub: '',
                count: '',
                cdFrac: 0,
                tip: 'Item Slot 3 (Empty)',
                empty: true,
              }
            : {
                iconKey: p.def.kit.iconKey,
                name: p.def.kit.name,
                sub: p.kitCooldown > 0 ? `${Math.ceil(p.kitCooldown)}s CD` : 'Ready',
                count: '',
                cdFrac: (p.kitCooldown || 0) > 0 ? Math.min(1, p.kitCooldown / 6) : 0,
                tip: `${p.def.kit.name} (Class Kit)`,
                empty: false,
              },
        4: {
          iconKey: tItem ? tItem.iconKey : null,
          name: tItem ? (tItem.isPassive ? tItem.name : `${tItem.name} x${tCharges}`) : 'Tactical',
          sub: tItem?.isPassive ? 'Passive' : (tCharges <= 0 ? 'Empty' : p.itemCooldown > 0 ? `${Math.ceil(p.itemCooldown)}s CD` : 'Ready'),
          count: fmtSlotCount(tItem, tCharges),
          cdFrac: tItem?.cooldown ? (p.itemCooldown || 0) / tItem.cooldown : 0,
          tip: tItem
            ? `${tItem.name} (${tItem.isPassive ? 'Passive' : `x${tCharges}`} • ${tItem.cost || 0}g • RMB Drop • Shift+Click Swap)`
            : 'Tactical Slot',
          empty: !tItem || (!tItem.isPassive && tCharges <= 0),
        },
        5: {
          iconKey: pItem ? pItem.iconKey : null,
          name: pItem ? (pItem.isPassive ? pItem.name : `${pItem.name} x${pCharges}`) : 'Pack',
          sub: pItem?.isPassive ? 'Passive' : (pCharges <= 0 ? 'Empty' : (p.packCooldown || 0) > 0 ? `${Math.ceil(p.packCooldown)}s CD` : 'Ready'),
          count: fmtSlotCount(pItem, pCharges),
          cdFrac: pItem?.cooldown ? (p.packCooldown || 0) / pItem.cooldown : 0,
          tip: pItem
            ? `${pItem.name} (${pItem.isPassive ? 'Passive' : `x${pCharges}`} • ${pItem.cost || 0}g • RMB Drop • Shift+Click Swap)`
            : 'Pack Slot',
          empty: !pItem || (!pItem.isPassive && pCharges <= 0),
        },
      };

      const itemSlotTargets = [
        { hs: 3, btn: this.els.slot3Btn, icon: this.els.slot3Icon, name: this.els.slot3Name, sub: this.els.slot3Sub, count: this.els.slot3Count },
        { hs: 4, btn: this.els.slot4Btn, icon: this.els.slot4Icon, name: this.els.slot4Name, sub: this.els.slot4Sub, count: this.els.slot4Count },
        { hs: 5, btn: this.els.slot5Btn, icon: this.els.slot5Icon, name: this.els.slot5Name, sub: this.els.slot5Sub, count: this.els.slot5Count },
      ];
      for (const st of itemSlotTargets) {
        if (!st.btn) continue;
        const mapped = p.invSlotOrder && p.invSlotOrder[st.hs] >= 3 && p.invSlotOrder[st.hs] <= 5 ? p.invSlotOrder[st.hs] : st.hs;
        const m = canonicalSlotModels[mapped] || canonicalSlotModels[st.hs];
        this._updateImgIcon(st.icon, m.iconKey);
        this._setText(st.name, m.name);
        this._setText(st.sub, m.sub);
        setSlotCount(st.count, m.count);
        setSlotCd(st.btn, m.cdFrac);
        this._setClass(st.btn, 'slot-empty', Boolean(m.empty));
        const tip = `[${st.hs}] ${m.tip}`;
        if (st.btn.title !== tip) st.btn.title = tip;
      }
    }

    const hqCheck =
      typeof world.canEnterLoadoutAtHQ === 'function'
        ? world.canEnterLoadoutAtHQ(p)
        : { allowed: true };
    if (this.els.slotArmoryBtn) {
      this._setClass(this.els.slotArmoryBtn, 'active', Boolean(hqCheck.allowed));
      const armTitle = hqCheck.allowed
        ? `Press [B] to enter ${p.faction === 'beast' ? 'Lair' : 'Stronghold'} inventory`
        : hqCheck.reason || 'Walk to Stronghold/Lair edge to press [B]';
      if (this.els.slotArmoryBtn.title !== armTitle) {
        this.els.slotArmoryBtn.title = armTitle;
      }
    }

    // Buff & Status chips (diffed by signature to avoid 60Hz DOM node churn!)
    const chips = this._buffChipsScratch || (this._buffChipsScratch = []);
    chips.length = 0;
    const pushChip = (label, cls = '') => {
      chips.push(cls ? `${label}::${cls}` : label);
    };

    if (hqCheck.allowed && !p.dead) {
      pushChip(p.faction === 'beast' ? '[B] Enter Lair' : '[B] Enter Stronghold');
    }
    if (p.isOfficer) {
      pushChip('Officer Aura', 'chip-officer');
    } else if (p.inOfficerAura || (p.officerAuraTimer || 0) > 0) {
      pushChip('OFFICER AURA (+15% ARMOR)', 'chip-officer');
    }
    if (p.squadId) {
      pushChip(`SQUAD ${String(p.squadId).toUpperCase()}`, 'chip-officer');
    }
    if (world.scriptMode && world.scriptMode !== 'standard') {
      pushChip(`MODE: ${String(world.scriptMode).toUpperCase()}`, 'chip-rabid');
    }
    if (world.footyBall && world.footyScore) {
      pushChip(
        `⚽ FOOTY GOALS: ${world.footyScore.ally || 0} - ${world.footyScore.enemy || 0}`,
        'chip-beacon'
      );
    }
    if (world.tagState && world.tagState.active) {
      const isIt = world.tagState.holderId === p.id;
      pushChip(
        isIt
          ? `👑 YOU ARE IT! (${Math.ceil(world.tagState.tagTimer || 0)}s)`
          : `👑 TAG SCORE: ${world.tagState.scores?.ally || 0}-${world.tagState.scores?.enemy || 0}`,
        'chip-officer'
      );
    }
    if (world.xmasPackActive || world.mapDef?.isHolidayXmas) {
      pushChip('XMAS0.S2Z HOLIDAY', 'chip-camo');
    }

    // Relocater Beacon Armed status & distance
    let relocBeacon = p.relocaterBeacon || p.activeRelocaterBeacon || null;
    if (!relocBeacon && Array.isArray(world.deployables)) {
      for (let i = 0; i < world.deployables.length; i++) {
        const d = world.deployables[i];
        if (d && d.kind === 'relocater_beacon' && (d.ownerId === p.id || d.team === 'ally')) {
          relocBeacon = d;
          break;
        }
      }
    }
    if (relocBeacon) {
      const bDist = Math.round(Math.hypot((relocBeacon.x || 0) - p.x, (relocBeacon.z || 0) - p.z));
      pushChip(`BEACON ARMED (${bDist}m)`, 'chip-beacon');
    }

    if (p.sprinting && p.isMoving) pushChip('Sprint 1.4x');
    if ((uiState && uiState.autoWalk) || p.autoRunning) pushChip('Auto-Walk 1.0x');
    if ((p.bhopSpeedBonus || 0) > 0.35) {
      const mult = 1 + (p.bhopSpeedBonus || 0) / Math.max(1, p.speed || 7.2);
      pushChip(`Bunny Hop ${mult.toFixed(2)}x`);
    }
    if (!p.blocking && (p.blockRecastCooldown || 0) > 0) {
      pushChip(`Guard CD ${p.blockRecastCooldown.toFixed(1)}s`);
    }
    if ((p.weaponOverheatTimer || p.overheatTimer || 0) > 0) {
      const ohSec = (p.weaponOverheatTimer || p.overheatTimer || 0).toFixed(1);
      pushChip(`OVERHEATED ${ohSec}s`, 'chip-overheat');
    }
    if ((p.camoTimer || 0) > 0) {
      pushChip(`CAMOUFLAGED ${Math.ceil(p.camoTimer)}s`, 'chip-camo');
    }
    if ((p.immolateTimer || 0) > 0) {
      pushChip(`IMMOLATE ${Math.ceil(p.immolateTimer)}s`, 'chip-immolate');
    }
    if ((p.protectTimer || 0) > 0) {
      pushChip(`PROTECT ${Math.ceil(p.protectTimer)}s`, 'chip-protect');
    }
    if ((p.sixthSenseTimer || 0) > 0) {
      pushChip(`6TH SENSE ${Math.ceil(p.sixthSenseTimer)}s`, 'chip-sixthsense');
    }
    if ((p.blessedTimer || 0) > 0 || (p.rabidTimer || 0) > 0) {
      const rSec = Math.ceil(Math.max(p.blessedTimer || 0, p.rabidTimer || 0));
      pushChip(
        p.faction === 'beast' ? `RABID ${rSec}s` : `BLESSED ${rSec}s`,
        'chip-rabid'
      );
    }
    if ((p.carryAmount || 0) > 0) {
      pushChip(`Carry ${p.carryAmount}${p.carryType === 'redstone' ? 'R' : 'G'}`);
    }
    if (p.buffFury > 0) pushChip(`Fury ${Math.ceil(p.buffFury)}s`, 'chip-rabid');
    if (p.buffSwift > 0) pushChip(`Haste ${Math.ceil(p.buffSwift)}s`);
    if ((p.poisonTimer || 0) > 0) {
      pushChip(`POISONED ${p.poisonTimer.toFixed(1)}s`, 'chip-poison');
    }
    if ((p.acidTimer || 0) > 0) {
      pushChip(`ACID ${p.acidTimer.toFixed(1)}s`, 'chip-acid');
    }
    if ((p.entangledTimer || p.entangleTimer || 0) > 0) {
      const eSec = (p.entangledTimer || p.entangleTimer || 0).toFixed(1);
      pushChip(`ENTANGLED ${eSec}s`, 'chip-entangled');
    }
    if ((p.immobilizedTimer || 0) > 0) {
      pushChip(`IMMOBILIZED ${p.immobilizedTimer.toFixed(1)}s`, 'chip-immobilized');
    }
    if (p.slowTimer > 0 && !(p.entangledTimer > 0 || p.entangleTimer > 0)) {
      pushChip(`SNARED ${p.slowTimer.toFixed(1)}s`);
    }
    if (p.stunTimer > 0 && !(p.immobilizedTimer > 0)) {
      pushChip(`STUNNED ${p.stunTimer.toFixed(1)}s`);
    }

    const buffSig = chips.join('|');
    const curChildLen = this.els.activeBuffsRow.children
      ? this.els.activeBuffsRow.children.length
      : -1;
    if (buffSig !== this._lastBuffSig || (curChildLen >= 0 && curChildLen !== chips.length)) {
      this._lastBuffSig = buffSig;
      this.els.activeBuffsRow.replaceChildren();
      for (let i = 0; i < chips.length; i++) {
        this._addChip(chips[i]);
      }
    }
  }

  _addChip(encodedLabel) {
    const span = document.createElement('span');
    const sepIdx = encodedLabel.indexOf('::');
    if (sepIdx > 0) {
      span.className = `buff-chip ${encodedLabel.slice(sepIdx + 2)}`;
      span.textContent = encodedLabel.slice(0, sepIdx);
    } else {
      span.className = 'buff-chip';
      span.textContent = encodedLabel;
    }
    this.els.activeBuffsRow.appendChild(span);
  }

  _updateCommanderPanel(world, uiState, workerCount) {
    const ally = world.teams.ally;
    this._setBar(this.els.cmdManaBar, ally.mana, ally.maxMana);
    this._setText(this.els.cmdManaText, `${Math.floor(ally.mana)} / ${ally.maxMana} Mana`);

    const wkCfg = ECONOMY_PARAMS.worker;
    const maxWorkers = wkCfg.maxPopulation || 10;
    let selCount = 0;
    let selWorkers = 0;
    let hpPctSum = 0;
    for (let i = 0; i < world.units.length; i++) {
      const u = world.units[i];
      if (!u.selected || u.dead) continue;
      selCount += 1;
      if (u.isWorker) selWorkers += 1;
      hpPctSum += (u.hp / Math.max(1, u.maxHp)) * 100;
    }
    if (selCount > 0) {
      const warriors = selCount - selWorkers;
      this._setText(this.els.cmdSelTitle, `${selCount} Unit(s) Selected`);
      this._setText(
        this.els.cmdSelDesc,
        selWorkers > 0
          ? `${selWorkers} Worker(s), ${warriors} Warrior(s) • RMB Mine (${wkCfg.mineRateGold}G / ${wkCfg.mineRateStone}R per swing) or Foundation`
          : `${warriors} Field Warrior(s) • RMB Battlefield to Attack-Move`
      );
      const avgHp = Math.round(hpPctSum / selCount);
      this._setText(this.els.cmdSelHp, `Squad Integrity: ${avgHp}%`);
    } else if (world.selectedBuilding && world.selectedBuilding.hp > 0) {
      const b = world.selectedBuilding;
      this._setText(this.els.cmdSelTitle, b.name);
      this._setText(
        this.els.cmdSelDesc,
        b.built
          ? 'Operational Allied Structure'
          : `Under Construction (${Math.floor((b.buildProgress / b.buildTime) * 100)}%)`
      );
      this._setText(this.els.cmdSelHp, `Integrity: ${Math.ceil(b.hp)} / ${b.maxHp} HP`);
    } else {
      this._setText(this.els.cmdSelTitle, 'Command Nexus Ready');
      this._setText(
        this.els.cmdSelDesc,
        'Drag LMB to select units or press [1-0] to place structures.'
      );
      this._setText(
        this.els.cmdSelHp,
        `HQ Tier ${TIER_ROMAN[ally.tier]} • ${workerCount}/${maxWorkers} Workers`
      );
    }

    for (const item of this.cmdButtons.build) {
      const hasReq = !item.bDef.reqBuilding || world.buildings.some(
        (b) => b.team === 'ally' && b.built && b.hp > 0 && b.defId === item.bDef.reqBuilding
      );
      const can =
        ally.tier >= (item.bDef.minTier || 1) &&
        hasReq &&
        ally.gold >= item.bDef.gold &&
        ally.redstone >= item.bDef.redstone;
      const dis = !can;
      if (item.btn.disabled !== dis) item.btn.disabled = dis;
      this._setClass(item.btn, 'active', uiState.pendingBuildId === item.bDef.id);
    }

    if (this.cmdButtons.workerBtn) {
      if (this.cmdButtons.workerCostEl) {
        this._setText(
          this.cmdButtons.workerCostEl,
          wkCfg.costGold > 0
            ? `${wkCfg.costGold}G / ${wkCfg.costStone}R (Max ${maxWorkers})`
            : `${wkCfg.costStone}R (Max ${maxWorkers})`
        );
      }
      const wDis =
        workerCount >= maxWorkers ||
        ally.redstone < wkCfg.costStone ||
        ally.gold < wkCfg.costGold;
      if (this.cmdButtons.workerBtn.disabled !== wDis) {
        this.cmdButtons.workerBtn.disabled = wDis;
      }
    }

    for (const item of this.cmdButtons.tech) {
      const cur = ally.tech[item.up.id] || 0;
      const maxed = cur >= item.up.maxLevel;
      let gCost = 0;
      let rCost = 0;
      if (item.up.id === 'hq_tier') {
        const idx = Math.max(0, cur - 1);
        rCost = item.up.tierCostsRedstone
          ? item.up.tierCostsRedstone[idx] ?? 750
          : ECONOMY_PARAMS.hqTierStoneCost[cur] || 750;
        gCost = item.up.tierCostsGold ? item.up.tierCostsGold[idx] ?? 0 : 0;
      } else {
        const mult = cur + 1;
        gCost = Math.round(item.up.gold * (1 + (mult - 1) * 0.45));
        rCost = Math.round(item.up.redstone * (1 + (mult - 1) * 0.45));
      }
      this._setText(
        item.top,
        maxed ? `${item.up.name} (MAX)` : `${item.up.name} (${cur}/${item.up.maxLevel})`
      );
      this._setText(
        item.cost,
        maxed ? 'Completed' : gCost > 0 ? `${gCost}G / ${rCost}R` : `${rCost}R`
      );
      const tDis = maxed || ally.gold < gCost || ally.redstone < rCost;
      if (item.btn.disabled !== tDis) item.btn.disabled = tDis;
    }

    for (const item of this.cmdButtons.powers) {
      const pDis = ally.mana < item.pow.mana;
      if (item.btn.disabled !== pDis) item.btn.disabled = pDis;
      this._setClass(item.btn, 'active', uiState.pendingPowerId === item.pow.id);
    }
  }

  _renderOverlayCanvas(world, uiState, renderer) {
    if (!renderer || !renderer.vpMat) return;
    const camPos = renderer.camPos || { x: world.player?.x || 0, y: world.player?.y || 10, z: world.player?.z || 0 };
    const canvas = this.overlayCanvas;
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    this._overlayDpr = dpr;
    const snapPx = (v) => Math.round(v * dpr) / dpr;
    const interpAlpha =
      typeof renderer._interpAlpha === 'number'
        ? Math.max(0, Math.min(1, renderer._interpAlpha))
        : 1.0;
    const lerpEntCoord = (prev, cur) =>
      typeof prev === 'number' && Math.abs(cur - prev) < 4.5
        ? prev + (cur - prev) * interpAlpha
        : cur;

    const w = renderer.width;
    const h = renderer.height;
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
    }
    const ctx = this.overlayCtx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const screenCx = snapPx(w * 0.5);
    const screenCy = snapPx(h * 0.5);

    // 1. Building Health Bars & Dedicated Construction Progress Indicator (Allied ONLY for construction!)
    const maxBldgDepth = uiState.mode === 'commander' ? 380 : 65;
    const viewerTeam =
      (uiState.spectatorMode || uiState.mode === 'spectator') && uiState.specTargetUnit
        ? uiState.specTargetUnit.team
        : 'ally';
    for (const b of world.buildings) {
      if (b.hp <= 0) continue;
      if (!b.built) {
        // Authentic Savage XR/DRX fog-of-info: NEVER show enemy building construction progress!
        if (b.team !== viewerTeam) continue;
        const bCamDist = Math.hypot(b.x - camPos.x, b.z - camPos.z);
        if (world.drxRemoteActive && uiState.mode !== 'commander' && bCamDist > 16.0) continue;
        const projCenter = projectToScreen(renderer.vpMat, b.x, b.y + 3.6, b.z, w, h);
        const projTop = projectToScreen(renderer.vpMat, b.x, b.y + 7.0, b.z, w, h);
        const anchor = projCenter || projTop;
        if (!anchor || anchor.depth > maxBldgDepth) continue;
        const buildRatio = Math.max(
          0,
          Math.min(1, (b.buildProgress || 0) / Math.max(0.01, b.buildTime || 1))
        );
        this._drawConstructionIndicator(
          ctx,
          { x: snapPx(anchor.x), y: snapPx(anchor.y) },
          projTop ? { x: snapPx(projTop.x), y: snapPx(projTop.y) } : { x: snapPx(anchor.x), y: snapPx(anchor.y) },
          b,
          buildRatio,
          Boolean(uiState?.nativeDemoActive && uiState?.mode !== 'commander')
        );
        continue;
      }
      if (b.hp >= b.maxHp && uiState.mode !== 'commander') continue;
      const proj = projectToScreen(renderer.vpMat, b.x, b.y + 7.0, b.z, w, h);
      if (!proj || proj.depth > maxBldgDepth) continue;
      if (
        world.drxRemoteActive &&
        uiState.mode !== 'commander' &&
        Math.hypot(proj.x - screenCx, proj.y - screenCy) > 48
      ) {
        continue;
      }
      this._drawWorldBar(
        ctx,
        snapPx(proj.x),
        snapPx(proj.y),
        58,
        6,
        b.hp / Math.max(1, b.maxHp || 1),
        b.team === 'ally' ? '#4ade80' : '#f87171',
        b.name
      );
    }

    // Helper: check if a camouflaged enemy unit is revealed (within 7.5m, or 6th Sense active within 45m, or friendly Motion Sensor / Eye Ward within 22m)
    const sixthSenseActive = Boolean((world.player?.sixthSenseTimer || 0) > 0);
    const isCamoEnemyRevealed = (u, distToCam) => {
      if (distToCam <= 7.5) return true;
      if (u.revealedBySensor) return true;
      if (sixthSenseActive && world.player) {
        const dPlayer = Math.hypot(u.x - world.player.x, u.z - world.player.z);
        if (dPlayer <= 45.0) return true;
      }
      if (Array.isArray(world.deployables)) {
        for (let i = 0; i < world.deployables.length; i++) {
          const dep = world.deployables[i];
          if (
            dep &&
            dep.team === 'ally' &&
            (dep.kind === 'motion_sensor' || dep.kind === 'eye_ward' || dep.kind === 'beast_ward') &&
            Math.hypot(u.x - dep.x, u.z - dep.z) <= (dep.radius || 22.0)
          ) {
            return true;
          }
        }
      }
      return false;
    };

    // Identify hovered target near crosshair in Warrior Mode or Demo Replay POV Follow Mode (Authentic Savage XR/DRX target healthbar!)
    const isDemoFollow = Boolean(
      uiState.nativeDemoActive &&
      uiState.specMode === 'follow' &&
      uiState.specTargetUnit &&
      !uiState.specTargetUnit.dead
    );
    const selfFocusUnit = isDemoFollow ? uiState.specTargetUnit : world.player;
    let hoveredTarget = null;
    let hoveredBestDistPx = isDemoFollow ? 14 : 48;
    if (uiState.mode === 'warrior' || isDemoFollow) {
      for (const u of world.units) {
        if (u.dead || u.inCommanderSeat || u === selfFocusUnit || u.isPlayer || u.duelSpectating) continue;
        const ux = lerpEntCoord(u.renderPrevX, u.x);
        const uy = lerpEntCoord(u.renderPrevY, u.y);
        const uz = lerpEntCoord(u.renderPrevZ, u.z);
        const cDist = Math.hypot(ux - camPos.x, uz - camPos.z);
        if ((u.camoTimer || 0) > 0 && u.team !== viewerTeam && !isCamoEnemyRevealed(u, cDist)) continue;
        const pMid = projectToScreen(renderer.vpMat, ux, uy + 1.15 * u.scale, uz, w, h);
        if (!pMid || pMid.depth > 52) continue;
        const dPx = Math.hypot(pMid.x - screenCx, pMid.y - screenCy);
        if (dPx < hoveredBestDistPx) {
          hoveredBestDistPx = dPx;
          hoveredTarget = u;
        }
      }
      for (const npc of world.npcs) {
        if (npc.dead) continue;
        const nx = lerpEntCoord(npc.renderPrevX, npc.x);
        const ny = lerpEntCoord(npc.renderPrevY, npc.y);
        const nz = lerpEntCoord(npc.renderPrevZ, npc.z);
        const pMid = projectToScreen(renderer.vpMat, nx, ny + 1.0 * npc.scale, nz, w, h);
        if (!pMid || pMid.depth > 48) continue;
        const dPx = Math.hypot(pMid.x - screenCx, pMid.y - screenCy);
        if (dPx < hoveredBestDistPx) {
          hoveredBestDistPx = dPx;
          hoveredTarget = npc;
        }
      }
      for (const m of world.mines || []) {
        if (!m || m.amount <= 0) continue;
        const pMid = projectToScreen(renderer.vpMat, m.x, (m.y || 0) + 1.2, m.z, w, h);
        if (!pMid || pMid.depth > 32) continue;
        const dPx = Math.hypot(pMid.x - screenCx, pMid.y - screenCy);
        if (dPx < hoveredBestDistPx) {
          hoveredBestDistPx = dPx;
          hoveredTarget = { ...m, _isMine: true };
        }
      }
    }
    this.lastHoveredTarget = hoveredTarget;

    if (hoveredTarget && hoveredTarget._isMine) {
      const m = hoveredTarget;
      const proj = projectToScreen(renderer.vpMat, m.x, (m.y || 0) + 2.4, m.z, w, h);
      if (proj) {
        const mMax = Math.max(1, Number(m.maxAmount) || Number(m.amount) || 20000);
        this._drawWorldBar(
          ctx,
          snapPx(proj.x),
          snapPx(proj.y),
          56,
          5,
          m.amount / mMax,
          m.type === 'gold' ? '#facc15' : '#38bdf8',
          m.type === 'gold' ? 'Gold Mine' : 'Redstone Mine'
        );
      }
    }

    // 2. Unit Health Bars & Beast 6th Sense 3D Tactical Radar Overlay (Interpolated & Pixel-Snapped)
    for (const u of world.units) {
      const isFollowedSpec = uiState.spectatorMode && uiState.specMode === 'follow' && u === uiState.specTargetUnit;
      if (u.dead || u.inCommanderSeat || u.duelSpectating || (u.isPlayer && uiState.isFirstPerson) || isFollowedSpec) continue;
      const ux = lerpEntCoord(u.renderPrevX, u.x);
      const uy = lerpEntCoord(u.renderPrevY, u.y);
      const uz = lerpEntCoord(u.renderPrevZ, u.z);
      const camDist = Math.hypot(ux - camPos.x, uz - camPos.z);
      if ((u.camoTimer || 0) > 0 && u.team !== viewerTeam && !isCamoEnemyRevealed(u, camDist)) continue;
      const isHovered = u === hoveredTarget;
      const isTrackedBySixthSense =
        sixthSenseActive &&
        u.team !== 'ally' &&
        world.player &&
        Math.hypot(ux - world.player.x, uz - world.player.z) <= 45.0;

      if (isTrackedBySixthSense) {
        const torsoProj = projectToScreen(renderer.vpMat, ux, uy + 1.35 * u.scale, uz, w, h);
        if (torsoProj) {
          const tx = snapPx(torsoProj.x);
          const ty = snapPx(torsoProj.y);
          const dSize = 11;
          ctx.save();
          ctx.strokeStyle = '#f59e0b';
          ctx.lineWidth = 2.0;
          ctx.beginPath();
          ctx.moveTo(tx, ty - dSize);
          ctx.lineTo(tx + dSize, ty);
          ctx.lineTo(tx, ty + dSize);
          ctx.lineTo(tx - dSize, ty);
          ctx.closePath();
          ctx.stroke();
          ctx.restore();
        }
      }

      if (camDist > 88 && !u.selected && !isHovered && !isTrackedBySixthSense) continue;
      if (world.drxRemoteActive && uiState.mode !== 'commander' && !isHovered && !isTrackedBySixthSense) {
        continue;
      }
      if (
        u.hp >= (u.maxHp || 1) &&
        !u.selected &&
        !isHovered &&
        !isTrackedBySixthSense &&
        uiState.mode !== 'commander'
      ) {
        continue;
      }

      const proj = projectToScreen(renderer.vpMat, ux, uy + 2.6 * u.scale, uz, w, h);
      if (!proj) continue;
      const color = u.team === 'ally' ? '#4ade80' : '#fb7185';
      const uMaxHp = Math.max(1, Number(u.maxHp) || 1);
      const tag =
        u.stunTimer > 0
          ? 'STUNNED!'
          : (u.blockStunTimer || 0) > 0
            ? 'STAGGERED!'
            : uiState.mode === 'commander'
              ? ''
              : u.isOfficer
                ? `★ ${u.name}`
                : isHovered
                  ? `${u.name} (${Math.ceil(u.hp)}/${uMaxHp})`
                  : u.name;
      this._drawWorldBar(
        ctx,
        snapPx(proj.x),
        snapPx(proj.y),
        isHovered ? 46 : 38,
        isHovered ? 5.5 : 4.5,
        u.hp / uMaxHp,
        color,
        tag
      );
    }

    // 3. Wilderness NPC Bars (Interpolated & Pixel-Snapped)
    for (const npc of world.npcs) {
      if (npc.dead) continue;
      const nx = lerpEntCoord(npc.renderPrevX, npc.x);
      const ny = lerpEntCoord(npc.renderPrevY, npc.y);
      const nz = lerpEntCoord(npc.renderPrevZ, npc.z);
      const camDist = Math.hypot(nx - camPos.x, nz - camPos.z);
      const isHovered = npc === hoveredTarget;
      const maxSee = 14;
      if (camDist > maxSee && !isHovered && uiState.mode !== 'commander') continue;
      if (world.drxRemoteActive && npc.hp >= (npc.maxHp || 1) && !isHovered && uiState.mode !== 'commander') continue;
      const proj = projectToScreen(renderer.vpMat, nx, ny + 2.3 * npc.scale, nz, w, h);
      if (!proj) continue;
      const npcMaxHp = Math.max(1, Number(npc.maxHp) || 1);
      const label = isHovered
        ? `${npc.name} (${Math.ceil(npc.hp)}/${npcMaxHp} • +${npc.def.goldReward}g)`
        : npc.name;
      const barCol = npc.npcType === 'kongor' ? '#f43f5e' : '#fb923c';
      this._drawWorldBar(
        ctx,
        snapPx(proj.x),
        snapPx(proj.y),
        npc.npcType === 'kongor' ? 56 : isHovered ? 46 : 38,
        isHovered ? 5.5 : 4.5,
        npc.hp / npcMaxHp,
        barCol,
        label
      );
    }

    // 4. Armed Demo Charge Countdown Timers & In-Flight / Armed Thrown Items (Immobilizer, Disruptor, Entropy Snare)
    ctx.font = '900 12px SavageStandard, sans-serif';
    ctx.textAlign = 'center';
    for (const dc of world.demoCharges) {
      const proj = projectToScreen(renderer.vpMat, dc.x, dc.y + 1.6, dc.z, w, h);
      if (!proj) continue;
      ctx.fillStyle = '#fef08a';
      ctx.fillText(`DEMO ${dc.fuse.toFixed(1)}s!`, snapPx(proj.x), snapPx(proj.y));
    }
    if (world.deployables && !uiState.nativeDemoActive) {
      for (const dep of world.deployables) {
        if (!dep.isThrown && dep.kind !== 'relocater_beacon') continue;
        const proj = projectToScreen(renderer.vpMat, dep.x, dep.y + 0.9, dep.z, w, h);
        if (!proj || proj.depth > 56) continue;
        ctx.save();
        ctx.font = '800 10px SavageStandard, sans-serif';
        ctx.fillStyle =
          dep.kind === 'disruptor'
            ? '#38bdf8'
            : dep.kind === 'imobilizer'
              ? '#60a5fa'
              : dep.kind === 'relocater_beacon'
                ? '#22d3ee'
                : '#c084fc';
        const fuseRem = Math.max(0, dep.fuseTimer ?? dep.life ?? 0);
        const label =
          dep.kind === 'relocater_beacon'
            ? 'RELOCATER BEACON'
            : dep.inFlight
              ? `${(dep.name || dep.kind).toUpperCase()} (${fuseRem.toFixed(1)}s)`
              : `${(dep.name || dep.kind).toUpperCase()} ARMED`;
        ctx.fillText(label, snapPx(proj.x), snapPx(proj.y));
        ctx.restore();
      }
    }

    // 5. Mine labels in Commander view
    for (const m of world.mines) {
      if (m.amount <= 0) continue;
      if (uiState.mode !== 'commander') continue;
      const proj = projectToScreen(renderer.vpMat, m.x, m.y + 4.8, m.z, w, h);
      if (!proj) continue;
      ctx.font = 'bold 11px SavageStandard, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillStyle = m.type === 'gold' ? '#facc15' : '#f87171';
      ctx.fillText(
        `${m.type === 'gold' ? 'Gold' : 'Redstone'}: ${Math.ceil(m.amount)}`,
        snapPx(proj.x),
        snapPx(proj.y)
      );
    }

    // 6. Floating Combat Numbers (Pixel-snapped to prevent text shimmer; omitted in native demo replay per Silverback)
    if (!world.drxRemoteActive) {
      ctx.font = '800 13px SavageStandard, sans-serif';
      ctx.textAlign = 'center';
      for (const ft of world.floatingTexts) {
        const proj = projectToScreen(renderer.vpMat, ft.x, ft.y, ft.z, w, h);
        if (!proj) continue;
        const fx = snapPx(proj.x);
        const fy = snapPx(proj.y);
        ctx.globalAlpha = Math.min(1, ft.life / ft.maxLife);
        ctx.fillStyle = '#000';
        ctx.fillText(ft.text, snapPx(fx + 1), snapPx(fy + 1));
        ctx.fillStyle = ft.color;
        ctx.fillText(ft.text, fx, fy);
      }
      ctx.globalAlpha = 1;
    }

    // 7. Official Savage Crosshairs + Coilrifle Scope + DRX Sixth Sense + Hitmarker OR RTS Selection Box
    const activeCrosshairUnit =
      uiState.mode === 'warrior'
        ? world.player
        : uiState.nativeDemoActive && uiState.specMode === 'follow'
          ? uiState.specTargetUnit
          : null;
    if (activeCrosshairUnit && !activeCrosshairUnit.dead) {
      const cx = screenCx;
      const cy = screenCy;
      const p = activeCrosshairUnit;

      // Coilrifle / Scoped Ranged Overlay
      if (uiState.isFirstPerson && uiState.zoomed) {
        const isCoil = p.equippedWeapon && p.equippedWeapon.id === 'coilrifle';
        ctx.strokeStyle = isCoil ? 'rgba(56, 189, 248, 0.65)' : 'rgba(248, 250, 252, 0.4)';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(cx, cy, isCoil ? 110 : 72, 0, Math.PI * 2);
        ctx.stroke();
      }

      // DRX Sixth Sense: Directional Rear/Flank Assassin Warning Arc (live play only; not in official Silverback HUD)
      const sixth = !world.isNativeDemo ? world.getSixthSenseWarning() : null;
      if (sixth) {
        const screenAngle = Math.PI * 0.5 - sixth.relAngle;
        const urgency = 1 - Math.min(1, sixth.dist / 16.5);
        ctx.save();
        ctx.strokeStyle = urgency > 0.5 ? '#ef4444' : '#f59e0b';
        ctx.lineWidth = 4.0;
        ctx.beginPath();
        ctx.arc(cx, cy, 46, screenAngle - 0.42, screenAngle + 0.42);
        ctx.stroke();
        ctx.font = '800 10px SavageStandard, sans-serif';
        ctx.fillStyle = '#fde68a';
        ctx.fillText(`SIXTH SENSE: ${sixth.name.toUpperCase()} BEHIND!`, cx, snapPx(cy + 64));
        ctx.restore();
      }

      // DRX Directional Damage / Shield Block Indicator Arc (cgame64.so CG_DrawDamageIndicator)
      if ((p.lastHitIndicatorTimer || 0) > 0) {
        const hitAlpha = Math.min(1, (p.lastHitIndicatorTimer || 0) / 0.65);
        const hitScreenAngle = Math.PI * 0.5 - (p.lastHitRelAngle || 0);
        ctx.save();
        ctx.globalAlpha = hitAlpha * 0.92;
        ctx.strokeStyle = p.lastHitWasBlocked ? '#38bdf8' : '#ef4444';
        ctx.lineWidth = 4.5;
        ctx.beginPath();
        ctx.arc(cx, cy, 38, hitScreenAngle - 0.48, hitScreenAngle + 0.48);
        ctx.stroke();
        ctx.restore();
      }

      const chColorMap = {
        gold: '#fde047',
        cyan: '#22d3ee',
        green: '#4ade80',
        crimson: '#fb7185',
      };
      const chStyle = this.currentSettings?.crosshairStyle || 'savage';
      const chHex = chColorMap[this.currentSettings?.crosshairColor] || '#fde047';

      if (p.activeSlot === 2) {
        const moveBloom = p.isSprinting ? 14 : p.isMoving ? 7 : 0;
        const airBloom = !p.onGround ? 12 : 0;
        const heatBloom = Math.round((p.weaponHeat || 0) * 28);
        const zoomFactor = world.isRangedZoomed ? 0.68 : 1.0;
        const spread = Math.round(
          (36 + Math.min(24, (p.rangedCooldown || 0) * 24) + moveBloom + airBloom + heatBloom) * zoomFactor
        );
        if (chStyle === 'savage' && this._isSpriteReady('xhair_ranged')) {
          ctx.save();
          ctx.globalAlpha = 0.9;
          ctx.drawImage(this.guiSprites.xhair_ranged, cx - spread * 0.5, cy - spread * 0.5, spread, spread);
          ctx.restore();
        } else if (chStyle === 'dot') {
          ctx.fillStyle = chHex;
          ctx.beginPath();
          ctx.arc(cx, cy, 3.2, 0, Math.PI * 2);
          ctx.fill();
        } else if (chStyle === 'circle') {
          ctx.strokeStyle = chHex;
          ctx.lineWidth = 1.8;
          ctx.beginPath();
          ctx.arc(cx, cy, Math.max(8, spread * 0.35), 0, Math.PI * 2);
          ctx.stroke();
        } else {
          const gap = Math.round((5 + (p.rangedCooldown || 0) * 10 + (moveBloom + airBloom + heatBloom) * 0.35) * zoomFactor);
          ctx.strokeStyle = chStyle === 'savage' ? '#f8fafc' : chHex;
          ctx.lineWidth = 1.8;
          ctx.beginPath();
          ctx.moveTo(cx - gap - 8, cy); ctx.lineTo(cx - gap, cy);
          ctx.moveTo(cx + gap, cy); ctx.lineTo(cx + gap + 8, cy);
          ctx.moveTo(cx, cy - gap - 8); ctx.lineTo(cx, cy - gap);
          ctx.moveTo(cx, cy + gap); ctx.lineTo(cx, cy + gap + 8);
          ctx.stroke();
        }

        // Authentic cgame64.so player_weaponpercent Charge Bar (Electric Discharger, Chaos Meteor, Crossbow)
        if (p.weaponCharging && (p.weaponChargeRatio || 0) > 0) {
          const cRatio = Math.max(0, Math.min(1, p.weaponChargeRatio || 0));
          const barW = 64;
          const barH = 6;
          ctx.save();
          ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
          ctx.fillRect(cx - barW * 0.5 - 1, cy + 28 - 1, barW + 2, barH + 2);
          ctx.fillStyle = cRatio >= 0.98 ? '#fde047' : '#38bdf8';
          ctx.fillRect(cx - barW * 0.5, cy + 28, barW * cRatio, barH);
          ctx.font = '800 10px SavageStandard, sans-serif';
          ctx.fillStyle = cRatio >= 0.98 ? '#fde047' : '#7dd3fc';
          ctx.fillText(
            cRatio >= 0.98 ? 'MAX CHARGE!' : `CHARGING ${Math.round(cRatio * 100)}%`,
            cx,
            snapPx(cy + 45)
          );
          ctx.restore();
        } else if ((p.weaponHeat || 0) > 0.05) {
          // Authentic cgame64.so player_overheatpercent Heat Bar (Magnetic Repeater)
          const hRatio = Math.max(0, Math.min(1, p.weaponHeat || 0));
          const barW = 56;
          const barH = 5;
          ctx.save();
          ctx.fillStyle = 'rgba(15, 23, 42, 0.82)';
          ctx.fillRect(cx - barW * 0.5 - 1, cy + 28 - 1, barW + 2, barH + 2);
          ctx.fillStyle = hRatio > 0.7 ? '#ef4444' : '#f59e0b';
          ctx.fillRect(cx - barW * 0.5, cy + 28, barW * hRatio, barH);
          ctx.font = '800 9px SavageStandard, sans-serif';
          ctx.fillStyle = '#fcd34d';
          ctx.fillText(`HEAT ${Math.round(hRatio * 100)}%`, cx, snapPx(cy + 44));
          ctx.restore();
        }
      } else {
        if (this._isSpriteReady('xhair_melee')) {
          const mSize = p.blocking ? 52 : 36;
          ctx.save();
          ctx.globalAlpha = p.blocking ? 0.95 : 0.78;
          ctx.drawImage(this.guiSprites.xhair_melee, cx - mSize * 0.5, cy - mSize * 0.5, mSize, mSize);
          ctx.restore();
        } else {
          ctx.strokeStyle = p.blocking ? '#38bdf8' : '#f8fafc';
          ctx.lineWidth = 1.8;
          ctx.beginPath();
          ctx.arc(cx, cy, p.blocking ? 22 : 14, -Math.PI * 0.82, -Math.PI * 0.18);
          ctx.stroke();
          ctx.fillStyle = p.blocking ? '#38bdf8' : 'rgba(248, 250, 252, 0.78)';
          ctx.beginPath();
          ctx.arc(cx, cy, 2.2, 0, Math.PI * 2);
          ctx.fill();
        }
        if (p.comboResetTimer > 0) {
          for (let c = 0; c < 3; c++) {
            ctx.fillStyle = c <= (p.comboStep || 0) ? '#fbbf24' : 'rgba(148, 163, 184, 0.35)';
            ctx.fillRect(cx - 13 + c * 9, cy + 21, 7, 3);
          }
        }

        // Authentic Savage XR / DRX Melee Duel Timing Arc (Wind-Up -> Impact -> Flurry Window!)
        if (p.activeSwing) {
          const sw = p.activeSwing;
          const totalMs = Math.max(1, sw.timeMs);
          const frac = Math.min(1, sw.elapsedMs / totalMs);
          const inImpact = sw.elapsedMs >= sw.impactStartMs && sw.elapsedMs <= sw.impactEndMs;
          const inFlurry =
            sw.flurryMs > 0 &&
            sw.elapsedMs >= sw.flurryMs &&
            sw.elapsedMs <= sw.flurryMs + sw.flurryWindowMs;
          const arcStart = Math.PI * 0.2;
          const arcSpan = Math.PI * 0.6;
          ctx.save();
          ctx.strokeStyle = 'rgba(15, 23, 42, 0.65)';
          ctx.lineWidth = 3.2;
          ctx.beginPath();
          ctx.arc(cx, cy, 30, arcStart, arcStart + arcSpan);
          ctx.stroke();

          ctx.strokeStyle = inImpact ? '#f97316' : inFlurry ? '#34d399' : '#facc15';
          ctx.lineWidth = 3.0;
          ctx.beginPath();
          ctx.arc(cx, cy, 30, arcStart, arcStart + arcSpan * frac);
          ctx.stroke();

          if (inFlurry) {
            ctx.font = '800 9px SavageStandard, sans-serif';
            ctx.fillStyle = '#6ee7b7';
            ctx.fillText('FLURRY!', cx, snapPx(cy + 42));
          }
          ctx.restore();
        }

        // Human Slot [1] Timed Guard Hold (2.50s max), 600ms Parry Window & Recast Delay Bar
        if (p.faction === 'human' && p.activeSlot === 1) {
          const maxHoldSec = (PHYSICS_PARAMS.p_maxBlockHoldMs || 2500) / 1000;
          const maxBreakCd = (PHYSICS_PARAMS.p_blockBreakCooldownMs || 850) / 1000;
          if (!world.isNativeDemo && p.blocking) {
            const maxParrySec = 0.6;
            const parryFrac = Math.max(0, Math.min(1, (p.blockParryTimer || 0) / maxParrySec));
            const holdRemFrac = Math.max(
              0,
              Math.min(1, 1 - (p.blockHeldDuration || p.blockHoldTimer || 0) / maxHoldSec)
            );
            ctx.save();
            ctx.fillStyle = 'rgba(15, 23, 42, 0.78)';
            ctx.fillRect(cx - 26, cy + 28, 52, 5);
            ctx.fillStyle = holdRemFrac < 0.25 ? '#f97316' : parryFrac > 0 ? '#38bdf8' : '#94a3b8';
            ctx.fillRect(cx - 26, cy + 28, 52 * holdRemFrac, 5);
            if (parryFrac > 0) {
              ctx.fillStyle = '#e0f2fe';
              ctx.fillRect(cx - 26, cy + 34, 52 * parryFrac, 2.5);
              ctx.font = '800 9px SavageStandard, sans-serif';
              ctx.fillStyle = '#7dd3fc';
              ctx.fillText('PARRY', cx, snapPx(cy + 46));
            } else {
              ctx.font = '800 9px SavageStandard, sans-serif';
              ctx.fillStyle = holdRemFrac < 0.25 ? '#fdba74' : '#cbd5e1';
              ctx.fillText(`GUARD ${(holdRemFrac * maxHoldSec).toFixed(1)}s`, cx, snapPx(cy + 45));
            }
            ctx.restore();
          } else if (!world.isNativeDemo && (p.blockRecastCooldown || 0) > 0) {
            const cdFrac = Math.min(1, p.blockRecastCooldown / maxBreakCd);
            ctx.save();
            ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
            ctx.fillRect(cx - 22, cy + 29, 44, 4);
            ctx.fillStyle = 'rgba(245, 158, 11, 0.90)';
            ctx.fillRect(cx - 22, cy + 29, 44 * cdFrac, 4);
            ctx.font = '800 9px SavageStandard, sans-serif';
            ctx.fillStyle = '#fcd34d';
            ctx.fillText(`GUARD CD ${p.blockRecastCooldown.toFixed(1)}s`, cx, snapPx(cy + 43));
            ctx.restore();
          }
        }

        if ((uiState && uiState.autoWalk) || p.autoRunning) {
          ctx.save();
          ctx.font = '800 10px SavageStandard, sans-serif';
          ctx.fillStyle = '#fde047';
          ctx.fillText('AUTO-WALK 1.0x', cx, snapPx(cy - 34));
          ctx.restore();
        }
        if ((p.bhopSpeedBonus || 0) > 0.35) {
          const mult = 1 + (p.bhopSpeedBonus || 0) / Math.max(1, p.speed || 7.2);
          ctx.save();
          ctx.font = '800 10px SavageStandard, sans-serif';
          ctx.fillStyle = '#34d399';
          ctx.fillText(`BUNNY HOP ${mult.toFixed(2)}x`, cx, snapPx(cy - 46));
          ctx.restore();
        }
      }

      if (world.hitmarkerTimer > 0) {
        ctx.strokeStyle = '#f97316';
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.moveTo(cx - 10, cy - 10); ctx.lineTo(cx - 4, cy - 4);
        ctx.moveTo(cx + 10, cy - 10); ctx.lineTo(cx + 4, cy - 4);
        ctx.moveTo(cx - 10, cy + 10); ctx.lineTo(cx - 4, cy + 4);
        ctx.moveTo(cx + 10, cy + 10); ctx.lineTo(cx + 4, cy + 4);
        ctx.stroke();
      }

      // Tutorial .trigger Waypoint Ring in 3D Overlay
      if (world.tutorialState && world.tutorialState.active && !world.tutorialState.completed) {
        const tSteps = world.tutorialState.steps || [];
        const tCur = tSteps[world.tutorialState.stepIndex || 0];
        if (tCur && typeof tCur.triggerX === 'number' && typeof tCur.triggerZ === 'number') {
          const wy =
            typeof world.heightAt === 'function'
              ? world.heightAt(tCur.triggerX, tCur.triggerZ) + 1.4
              : 1.4;
          const wpProj = projectToScreen(renderer.vpMat, tCur.triggerX, wy, tCur.triggerZ, w, h);
          if (wpProj) {
            const wxPx = snapPx(wpProj.x);
            const wyPx = snapPx(wpProj.y);
            ctx.save();
            ctx.strokeStyle = '#38bdf8';
            ctx.lineWidth = 2.4;
            ctx.beginPath();
            ctx.arc(wxPx, wyPx, 16, 0, Math.PI * 2);
            ctx.stroke();
            ctx.font = '800 11px SavageStandard, sans-serif';
            ctx.fillStyle = '#fde047';
            ctx.fillText('WAYPOINT TRIGGER (.trigger)', wxPx, snapPx(wyPx - 22));
            ctx.restore();
          }
        }
      }

      // Footy Soccer Ball 3D HUD Marker (script/footy)
      if (world.footyBall) {
        const fb = world.footyBall;
        const fbProj = projectToScreen(renderer.vpMat, fb.x || 0, (fb.y || 1) + 1.8, fb.z || 0, w, h);
        if (fbProj) {
          const bxPx = snapPx(fbProj.x);
          const byPx = snapPx(fbProj.y);
          ctx.save();
          ctx.strokeStyle = '#fde047';
          ctx.lineWidth = 2.2;
          ctx.beginPath();
          ctx.arc(bxPx, byPx, 12, 0, Math.PI * 2);
          ctx.stroke();
          ctx.font = '800 11px SavageStandard, sans-serif';
          ctx.fillStyle = '#38bdf8';
          ctx.fillText('⚽ FOOTY BALL', bxPx, snapPx(byPx - 16));
          ctx.restore();
        }
      }

      // Tag Crown 3D HUD Marker (script/tag)
      if (world.tagState && world.tagState.active && world.tagState.holderId !== null) {
        const holder = (world.units || []).find((u) => u.id === world.tagState.holderId && !u.dead);
        if (holder) {
          const tProj = projectToScreen(renderer.vpMat, holder.x, holder.y + 3.2, holder.z, w, h);
          if (tProj) {
            const txPx = snapPx(tProj.x);
            const tyPx = snapPx(tProj.y);
            ctx.save();
            ctx.font = '800 11px SavageStandard, sans-serif';
            ctx.fillStyle = '#fde047';
            ctx.fillText(`👑 IT (${holder.name})`, txPx, snapPx(tyPx));
            ctx.restore();
          }
        }
      }

      // 3D Goodiebag Loot Drops Marker (goodiebag.object sets drawName 0 in Silverback64)
      if (!world.isNativeDemo && Array.isArray(world.goodieBags)) {
        for (const bag of world.goodieBags) {
          if (!bag || bag.collected || (bag.life ?? 1) <= 0) continue;
          const by = bag.y ?? (typeof world.heightAt === 'function' ? world.heightAt(bag.x, bag.z) + 0.35 : 0.4);
          const bProj = projectToScreen(
            renderer.vpMat,
            bag.x || 0,
            by + 0.95,
            bag.z || 0,
            w,
            h
          );
          if (bProj && bProj.depth <= 32) {
            const gxPx = snapPx(bProj.x);
            const gyPx = snapPx(bProj.y);
            ctx.save();
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.font = '800 11px SavageStandard, sans-serif';
            ctx.fillStyle = '#fef08a';
            ctx.shadowColor = '#000000';
            ctx.shadowBlur = 4;
            const goldIcon = this.guiSprites.gold_icon;
            if (goldIcon && goldIcon.complete && goldIcon.naturalWidth > 0) {
              ctx.drawImage(goldIcon, gxPx - 32, gyPx - 8, 16, 16);
              ctx.textAlign = 'left';
              ctx.fillText(`+${bag.gold || 150}g`, gxPx - 14, gyPx);
            } else {
              ctx.fillText(`💰 +${bag.gold || 150}g`, gxPx, gyPx);
            }
            ctx.restore();
          }
        }
      }
    } else if (uiState.mode === 'commander') {
      // Draw A* navigation polylines for selected allied units in Commander view
      ctx.save();
      ctx.strokeStyle = 'rgba(74, 222, 128, 0.72)';
      ctx.fillStyle = 'rgba(74, 222, 128, 0.88)';
      ctx.lineWidth = 1.8;
      if (typeof ctx.setLineDash === 'function') ctx.setLineDash([5, 4]);
      for (const u of world.units) {
        if (u.dead || u.team !== 'ally' || !u.selected) continue;
        const nav = u._nav;
        if (!nav || !nav.waypoints || nav.wpIdx >= nav.waypoints.length) continue;
        const startProj = projectToScreen(renderer.vpMat, u.x, u.y + 0.35, u.z, w, h);
        if (!startProj) continue;
        ctx.beginPath();
        ctx.moveTo(startProj.x, startProj.y);
        let lastProj = null;
        for (let i = nav.wpIdx; i < nav.waypoints.length; i++) {
          const wp = nav.waypoints[i];
          const wy = world.heightAt(wp.x, wp.z) + 0.35;
          const pScreen = projectToScreen(renderer.vpMat, wp.x, wy, wp.z, w, h);
          if (pScreen) {
            ctx.lineTo(pScreen.x, pScreen.y);
            lastProj = pScreen;
          }
        }
        ctx.stroke();
        if (lastProj) {
          ctx.beginPath();
          ctx.arc(lastProj.x, lastProj.y, 3.2, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.restore();

      if (uiState.dragBox) {
        const b = uiState.dragBox;
        const rx = Math.min(b.x0, b.x1);
        const ry = Math.min(b.y0, b.y1);
        const rw = Math.abs(b.x1 - b.x0);
        const rh = Math.abs(b.y1 - b.y0);
        ctx.fillStyle = 'rgba(250, 204, 21, 0.14)';
        ctx.strokeStyle = '#fbbf24';
        ctx.lineWidth = 1.5;
        ctx.fillRect(rx, ry, rw, rh);
        ctx.strokeRect(rx, ry, rw, rh);
      }
    }
  }

  _drawWorldBar(ctx, cx, cy, width, height, ratio, color, label) {
    const dpr = this._overlayDpr || 1;
    const snap = (v) => Math.round(v * dpr) / dpr;
    const x = snap(cx - width * 0.5);
    const y = snap(cy - height * 0.5);
    ctx.fillStyle = 'rgba(12, 9, 6, 0.88)';
    ctx.fillRect(x - 1, y - 1, width + 2, height + 2);
    ctx.fillStyle = color;
    ctx.fillRect(x, y, width * Math.max(0, Math.min(1, ratio)), height);
    if (label) {
      ctx.font = 'bold 10px SavageStandard, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillStyle = '#000000';
      ctx.fillText(label, snap(cx + 1), snap(y - 3));
      ctx.fillStyle = '#fef3c7';
      ctx.fillText(label, snap(cx), snap(y - 4));
    }
  }

  _drawConstructionIndicator(ctx, centerProj, topProj, b, buildRatio, compactReplay = false) {
    const dpr = this._overlayDpr || 1;
    const snap = (v) => Math.round(v * dpr) / dpr;
    const pct = Math.min(99, Math.max(0, Math.floor(buildRatio * 100)));
    const accentCol = b.team === 'ally' ? '#facc15' : '#fb923c';
    const hpCol = b.team === 'ally' ? '#4ade80' : '#f87171';
    const cx = snap(centerProj.x);
    const cy = snap(centerProj.y);
    const ringR = 16;

    ctx.save();
    if (!compactReplay) {
      // 1. Radial progress gauge centered on the transparent structure
      ctx.fillStyle = 'rgba(10, 12, 16, 0.80)';
      ctx.beginPath();
      ctx.arc(cx, cy, ringR + 3, 0, Math.PI * 2);
      ctx.fill();

      ctx.lineWidth = 3.5;
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.30)';
      ctx.beginPath();
      ctx.arc(cx, cy, ringR, 0, Math.PI * 2);
      ctx.stroke();

      if (buildRatio > 0.005) {
        const startAng = -Math.PI * 0.5;
        const endAng = startAng + Math.PI * 2 * buildRatio;
        ctx.strokeStyle = accentCol;
        ctx.beginPath();
        ctx.arc(cx, cy, ringR, startAng, endAng);
        ctx.stroke();
      }

      ctx.font = '900 10px SavageStandard, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillStyle = '#fef08a';
      ctx.fillText(`${pct}%`, cx, snap(cy + 4));
    }

    // 2. Overhead Construction Progress Bar + Structure Name + HP Sub-Strip
    const barW = compactReplay ? 62 : 76;
    const barH = compactReplay ? 5 : 6;
    const barCx = snap(topProj.x);
    const barCy = compactReplay ? snap(cy - 10) : snap(Math.min(topProj.y, cy - ringR - 14));
    const bx = snap(barCx - barW * 0.5);
    const by = snap(barCy - barH * 0.5);

    ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(10, 10, 8, 0.90)';
    ctx.fillRect(bx - 1, by - 1, barW + 2, barH + (compactReplay ? 4 : 6));
    ctx.fillStyle = accentCol;
    ctx.fillRect(bx, by, barW * buildRatio, barH);

    // Quarter-progress tick notches (25%, 50%, 75%)
    ctx.fillStyle = 'rgba(10, 10, 8, 0.65)';
    for (let k = 1; k <= 3; k++) {
      ctx.fillRect(bx + (barW * k) * 0.25 - 0.5, by, 1, barH);
    }

    // Structure HP sub-strip directly beneath construction bar
    const hpRatio = Math.max(0, Math.min(1, b.hp / Math.max(1, b.maxHp)));
    ctx.fillStyle = hpCol;
    ctx.fillRect(bx, by + barH + 1, barW * hpRatio, compactReplay ? 2 : 3);

    ctx.font = 'bold 10px SavageStandard, sans-serif';
    ctx.fillStyle = '#000000';
    ctx.fillText(compactReplay ? b.name : `${b.name} (${pct}%)`, snap(barCx + 1), snap(by - 4));
    ctx.fillStyle = '#fef3c7';
    ctx.fillText(compactReplay ? b.name : `${b.name} (${pct}%)`, barCx, snap(by - 5));
    ctx.restore();
  }

  _drawMinimap(world, uiState) {
    return this._renderMinimap(world, uiState);
  }

  _renderMinimap(world, uiState) {
    const nowT = world.time || 0;
    const mapId = world.mapDef ? world.mapDef.id : '';
    const vPingCount = Array.isArray(world.voicePings) ? world.voicePings.length : 0;
    const tutStep =
      world.tutorialState && world.tutorialState.active && !world.tutorialState.completed
        ? world.tutorialState.stepIndex || 0
        : -1;
    if (
      this._lastMiniAt !== undefined &&
      Math.abs(nowT - this._lastMiniAt) < 0.032 &&
      this._lastMiniMode === uiState.mode &&
      this._lastMiniMap === mapId &&
      this._lastMiniBldgs === world.buildings.length &&
      this._lastMiniVoicePings === vPingCount &&
      this._lastMiniTutStep === tutStep
    ) {
      return;
    }
    this._lastMiniAt = nowT;
    this._lastMiniMode = uiState.mode;
    this._lastMiniMap = mapId;
    this._lastMiniBldgs = world.buildings.length;
    this._lastMiniVoicePings = vPingCount;
    this._lastMiniTutStep = tutStep;

    const ctx = this.minimapCtx;
    const size = this.minimapCanvas.width || 204;
    const half = world.worldHalf || WORLD_HALF;
    this.currentWorldHalf = half;
    const toMini = (wx) => ((wx + half) / (half * 2)) * size;

    const ovImg = this.overheadImages && this.overheadImages[world.mapDef.id];
    const nullOv =
      this._nullOverheadImg && this._nullOverheadImg.complete && this._nullOverheadImg.naturalWidth > 0
        ? this._nullOverheadImg
        : null;
    if (ovImg && ovImg.complete && ovImg.naturalWidth > 0) {
      const ovSrc = String(ovImg.src || '');
      const isAutoOverhead = ovSrc.includes('_auto_overhead');
      const isOfficialOverhead = ovSrc.includes('_overhead.') && !isAutoOverhead;
      ctx.save();
      if (isAutoOverhead && nullOv && world.isNativeDemo) {
        ctx.drawImage(nullOv, 0, 0, size, size);
      } else {
        if ('filter' in ctx) {
          ctx.filter = isOfficialOverhead
            ? 'brightness(0.70) saturate(0.95) sepia(0.28) contrast(0.98)'
            : isAutoOverhead
              ? 'brightness(1.00) contrast(0.98)'
              : 'brightness(1.05) sepia(0.32) saturate(0.82) contrast(0.96)';
        }
        ctx.drawImage(ovImg, 0, 0, size, size);
      }
      ctx.restore();
    } else if (nullOv) {
      ctx.drawImage(nullOv, 0, 0, size, size);
    } else {
      ctx.fillStyle = '#3b4832';
      ctx.fillRect(0, 0, size, size);
    }

    const isDemoMini = Boolean(world.drxRemoteActive && uiState?.mode !== 'commander');

    // Mines
    for (const m of world.mines) {
      if (m.amount <= 0) continue;
      ctx.fillStyle = m.type === 'gold' ? '#eab308' : '#dc2626';
      ctx.beginPath();
      ctx.arc(toMini(m.x), toMini(m.z), isDemoMini ? 1.6 : 2.4, 0, Math.PI * 2);
      ctx.fill();
    }

    // Spawn Flags
    if (Array.isArray(world.props)) {
      for (const pr of world.props) {
        if (pr.kind !== 'spawnflag') continue;
        const fx = toMini(pr.x);
        const fz = toMini(pr.z);
        ctx.fillStyle =
          pr.team === 'ally' ? '#22c55e' : pr.team === 'enemy' ? '#ef4444' : '#f8fafc';
        ctx.beginPath();
        ctx.moveTo(fx, fz - 4.2);
        ctx.lineTo(fx + 4.0, fz);
        ctx.lineTo(fx, fz + 4.2);
        ctx.lineTo(fx - 4.0, fz);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = '#0f172a';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }

    // Alive Wilderness NPCs (Kongor, Bearloths, Monkits, Oschores, Chiprels)
    // Official Silverback radar omits neutral wildlife clutter during live/demo warrior play
    if (!isDemoMini) {
      for (const npc of world.npcs) {
        if (npc.dead) continue;
        const isBoss = npc.npcType === 'kongor' || npc.npcType === 'bearloth';
        ctx.fillStyle =
          npc.npcType === 'kongor'
            ? '#f43f5e'
            : isBoss
              ? '#f59e0b'
              : npc.npcType === 'monkit'
                ? '#fb923c'
                : '#fdba74';
        const r = npc.npcType === 'kongor' ? 4.2 : isBoss ? 3.2 : npc.npcType === 'chiprel' ? 1.6 : 2.5;
        ctx.beginPath();
        ctx.arc(toMini(npc.x), toMini(npc.z), r, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Buildings (Official minimap structure icons when loaded)
    const hasFriendBldg = this._isSpriteReady('mm_friend_bldg');
    const hasEnemyBldg = this._isSpriteReady('mm_enemy_bldg');
    for (const b of world.buildings) {
      if (b.hp <= 0) continue;
      const bx = toMini(b.x);
      const bz = toMini(b.z);
      if (!b.built && b.team === 'ally') ctx.globalAlpha = 0.52;
      if (b.team === 'ally' && hasFriendBldg) {
        const s = isDemoMini ? (b.isHQ ? 8 : 5.5) : (b.isHQ ? 13 : 9);
        ctx.drawImage(this.guiSprites.mm_friend_bldg, bx - s * 0.5, bz - s * 0.5, s, s);
      } else if (b.team !== 'ally' && hasEnemyBldg) {
        const s = isDemoMini ? (b.isHQ ? 8 : 5.5) : (b.isHQ ? 13 : 9);
        ctx.drawImage(this.guiSprites.mm_enemy_bldg, bx - s * 0.5, bz - s * 0.5, s, s);
      } else {
        const r = isDemoMini ? (b.isHQ ? 3.5 : 2.2) : (b.isHQ ? 5.5 : 3.5);
        ctx.fillStyle = b.team === 'ally' ? '#38bdf8' : '#f87171';
        ctx.fillRect(bx - r, bz - r, r * 2, r * 2);
      }
      if (!b.built && b.team === 'ally') ctx.globalAlpha = 1.0;
    }

    // Units + Beast 6th Sense (beast_tracking.state) Minimap Tracking Radar
    const hasOfficerSpr = this._isSpriteReady('mm_friend_officer');
    const sixthSenseMini = Boolean((world.player?.sixthSenseTimer || 0) > 0 && world.player);
    for (const u of world.units) {
      if (u.dead || u.isPlayer || u.inCommanderSeat) continue;
      const trackedBy6th =
        sixthSenseMini &&
        u.team !== 'ally' &&
        Math.hypot(u.x - world.player.x, u.z - world.player.z) <= 45.0;
      if ((u.camoTimer || 0) > 0 && u.team !== 'ally' && !trackedBy6th && !u.revealedBySensor) {
        continue;
      }
      const ux = toMini(u.x);
      const uz = toMini(u.z);
      if (u.team === 'ally' && u.isOfficer && hasOfficerSpr) {
        const os = isDemoMini ? 6 : 9;
        ctx.drawImage(this.guiSprites.mm_friend_officer, ux - os * 0.5, uz - os * 0.5, os, os);
      } else {
        ctx.fillStyle = u.team === 'ally' ? '#4ade80' : trackedBy6th ? '#f59e0b' : '#fb7185';
        ctx.beginPath();
        ctx.arc(ux, uz, trackedBy6th ? 2.8 : isDemoMini ? 1.5 : 2.2, 0, Math.PI * 2);
        ctx.fill();
        if (trackedBy6th) {
          ctx.strokeStyle = 'rgba(239, 68, 68, 0.85)';
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.arc(ux, uz, 4.4 + Math.sin(world.time * 8) * 1.2, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
    }

    // Enemy traps / deployables within 45m when 6th Sense is active
    if (sixthSenseMini && Array.isArray(world.deployables)) {
      for (const dep of world.deployables) {
        if (!dep || dep.team === 'ally') continue;
        if (Math.hypot(dep.x - world.player.x, dep.z - world.player.z) > 45.0) continue;
        ctx.fillStyle = '#fbbf24';
        ctx.beginPath();
        ctx.arc(toMini(dep.x), toMini(dep.z), 2.4, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Armed Demo Charges
    for (const dc of world.demoCharges) {
      ctx.fillStyle = Math.sin(world.time * 18) > 0 ? '#fef08a' : '#ef4444';
      ctx.beginPath();
      ctx.arc(toMini(dc.x), toMini(dc.z), 3.2, 0, Math.PI * 2);
      ctx.fill();
    }

    // Rally ping + official flag0000 icon
    const rally = world.teams.ally.rally;
    if (rally.until > world.time) {
      const rx = toMini(rally.x);
      const rz = toMini(rally.z);
      ctx.strokeStyle = '#facc15';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(rx, rz, 6 + Math.sin(world.time * 6) * 2, 0, Math.PI * 2);
      ctx.stroke();
      if (this._isSpriteReady('mm_rally_flag')) {
        ctx.drawImage(this.guiSprites.mm_rally_flag, rx - 7, rz - 11, 14, 14);
      }
    }

    // Quick Voice Callout Pings (pulsing concentric rings)
    if (Array.isArray(world.voicePings)) {
      for (const vp of world.voicePings) {
        if (!vp || (vp.life !== undefined && vp.life <= 0)) continue;
        const vx = toMini(vp.x || 0);
        const vz = toMini(vp.z || 0);
        const pulse = ((world.time || 0) * 3.2) % 1;
        ctx.save();
        ctx.strokeStyle = vp.color || '#38bdf8';
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.arc(vx, vz, 4 + pulse * 9, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = vp.color || '#38bdf8';
        ctx.beginPath();
        ctx.arc(vx, vz, 2.6, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }

    // Guided Tutorial .trigger Waypoint Ring on Minimap
    if (world.tutorialState && world.tutorialState.active && !world.tutorialState.completed) {
      const tSteps = world.tutorialState.steps || [];
      const tCur = tSteps[world.tutorialState.stepIndex || 0];
      if (tCur && typeof tCur.triggerX === 'number' && typeof tCur.triggerZ === 'number') {
        const tx = toMini(tCur.triggerX);
        const tz = toMini(tCur.triggerZ);
        ctx.save();
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.arc(tx, tz, 6 + Math.sin(nowT * 6) * 2, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = '#fde047';
        ctx.beginPath();
        ctx.arc(tx, tz, 2.8, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }

    // Footy Soccer Ball Marker on Minimap (script/footy)
    if (world.footyBall) {
      const fbx = toMini(world.footyBall.x || 0);
      const fbz = toMini(world.footyBall.z || 0);
      ctx.save();
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(fbx, fbz, 5.5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = '#fde047';
      ctx.beginPath();
      ctx.arc(fbx, fbz, 3.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Tag Crown Holder Ring on Minimap (script/tag)
    if (world.tagState && world.tagState.active && world.tagState.holderId !== null) {
      const holder = (world.units || []).find((u) => u.id === world.tagState.holderId && !u.dead);
      if (holder) {
        const hx = toMini(holder.x);
        const hz = toMini(holder.z);
        ctx.save();
        ctx.strokeStyle = '#fde047';
        ctx.lineWidth = 2.0;
        ctx.beginPath();
        ctx.arc(hx, hz, 6.0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
    }

    // 3D Goodiebag Loot Drops on Minimap (goodiebag.object)
    if (Array.isArray(world.goodieBags)) {
      for (const bag of world.goodieBags) {
        if (!bag || bag.collected || (bag.life ?? 1) <= 0) continue;
        const gx = toMini(bag.x || 0);
        const gz = toMini(bag.z || 0);
        ctx.fillStyle = '#fde047';
        ctx.beginPath();
        ctx.arc(gx, gz, 2.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Camera / Player directional arrow
    if (uiState.mode === 'commander') {
      const cx = toMini(uiState.rtsCamX);
      const cz = toMini(uiState.rtsCamZ);
      ctx.strokeStyle = 'rgba(255, 248, 220, 0.85)';
      ctx.lineWidth = 1.3;
      ctx.strokeRect(cx - 16, cz - 12, 32, 24);
    } else if (world.player && !world.player.dead && !world.player.inCommanderSeat) {
      const px = toMini(world.player.x);
      const pz = toMini(world.player.z);
      if (this._isSpriteReady('mm_friend_arrow')) {
        ctx.save();
        ctx.translate(px, pz);
        ctx.rotate(Math.PI - world.player.yaw);
        ctx.drawImage(this.guiSprites.mm_friend_arrow, -7, -7, 14, 14);
        ctx.restore();
      } else {
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(px, pz, 3.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(px, pz);
        ctx.lineTo(px + Math.sin(world.player.yaw) * 8, pz + Math.cos(world.player.yaw) * 8);
        ctx.stroke();
      }
    }
  }

  // ============================================================================
  // REQ-080: Authentic Savage DRX Map & Server Loading Screen (ui_loading.cfg)
  // ============================================================================

  isLoadingScreenOpen() {
    return Boolean(
      this.els.loadingScreen &&
      !this.els.loadingScreen.classList.contains('hidden') &&
      !this.els.loadingScreen.classList.contains('loading-fading')
    );
  }

  _defaultLoadingSteps(mode = 'map') {
    if (mode === 'server') {
      return [
        { id: 'relay', label: 'WebSocket Bridge & DRX Auth' },
        { id: 'handshake', label: 'UDP S2Connect & Server Info' },
        { id: 'map', label: 'Map Archive (.s2z) & Heightmap' },
        { id: 'terrain', label: 'WebGL2 Terrain & Textures' },
        { id: 'sync', label: 'World State & Entity Sync' },
      ];
    }
    if (mode === 'map_change') {
      return [
        { id: 'map', label: 'Download Next Map (.s2z)' },
        { id: 'terrain', label: 'Rebuild WebGL2 Terrain & Sky' },
        { id: 'sync', label: 'Resynchronize Server Entities' },
      ];
    }
    if (mode === 'demo') {
      return [
        { id: 'stream', label: 'Open Native Replay Stream' },
        { id: 'decode', label: 'Decode Silverback s2demo Packets' },
        { id: 'map', label: 'Load Replay Map Archive (.s2z)' },
        { id: 'world', label: 'Build Terrain & Sync POV Camera' },
      ];
    }
    return [
      { id: 'assets', label: 'Verify Savage DRX Core Assets' },
      { id: 'map', label: 'Load Map Heightmap & Placements' },
      { id: 'terrain', label: 'Compile WebGL2 Terrain & Textures' },
      { id: 'world', label: 'Initialize Bases, AI & Audio' },
    ];
  }

  _resolveLoadingMapPreview(mapId = 'eden2', customUrl = '') {
    const safeCustom = String(customUrl || '').trim();
    if (
      safeCustom &&
      (safeCustom.startsWith('./assets/') || safeCustom.startsWith('data:image/'))
    ) {
      return safeCustom;
    }
    const clean = String(mapId || 'eden2').trim().toLowerCase();
    const canonical = clean === 'crimson' ? 'xr_skirmish' : clean;
    const cachedImg = this.overheadImages && this.overheadImages[canonical];
    if (cachedImg && cachedImg.src) return cachedImg.src;
    if (canonical === 'eden2' || canonical === 'xr_skirmish' || canonical === 'crossroads' || canonical === 'xr_duel_show') {
      return `./assets/maps/${canonical}_overhead.jpg`;
    }
    return './assets/maps/eden2_overhead.jpg';
  }

  showLoadingScreen(config = {}) {
    const el = this.els.loadingScreen;
    if (!el) return;
    this._loadingHideGen = (this._loadingHideGen || 0) + 1;

    const mode = String(config.mode || 'map');
    const modeBadges = {
      map: 'LOADING MAP',
      server: 'SERVER CONNECT',
      map_change: 'MAP ROTATION',
      demo: 'LOADING REPLAY',
    };
    if (el.dataset) el.dataset.mode = mode;
    el.classList.remove('hidden', 'loading-fading', 'loading-error');

    const stripSb = (s) => String(s || '').replace(/\^(?:clan \d+\^|\d+|[a-zA-Z])/g, '').replace(/\s{2,}/g, ' ').trim();
    this._setText(this.els.loadingModeBadge, config.badge || modeBadges[mode] || 'LOADING');
    this._setText(this.els.loadingTitle, stripSb(config.title) || 'LOADING BATTLEFIELD');
    this._setText(this.els.loadingSubtitle, stripSb(config.subtitle) || 'Preparing Newerth battlefield...');

    const mapId = String(config.mapId || 'eden2');
    const mapBadge = String(config.mapBadge || mapId).toUpperCase();
    this._setText(this.els.loadingMapBadge, mapBadge);
    this._setText(this.els.loadingMapMeta, config.mapMeta || 'Official Newerth Map • 83 Hz RTSS');
    if (this.els.loadingMapImg) {
      this.els.loadingMapImg.src = this._resolveLoadingMapPreview(mapId, config.mapImg || '');
    }

    const steps = Array.isArray(config.steps) && config.steps.length > 0
      ? config.steps
      : this._defaultLoadingSteps(mode);
    this._loadingSteps = steps;
    this._loadingStepEls = new Map();
    if (this.els.loadingStepsList && typeof document.createElement === 'function') {
      if (typeof this.els.loadingStepsList.replaceChildren === 'function') {
        this.els.loadingStepsList.replaceChildren();
      } else {
        this.els.loadingStepsList.textContent = '';
      }
      for (const st of steps) {
        const li = document.createElement('li');
        li.className = 'loading-step-item';
        li.setAttribute('data-step-id', String(st.id));
        const dot = document.createElement('span');
        dot.className = 'loading-step-dot';
        const lbl = document.createElement('span');
        lbl.className = 'loading-step-label';
        lbl.textContent = String(st.label || st.id);
        const stateEl = document.createElement('span');
        stateEl.className = 'loading-step-state';
        stateEl.textContent = 'PENDING';
        li.appendChild(dot);
        li.appendChild(lbl);
        li.appendChild(stateEl);
        this.els.loadingStepsList.appendChild(li);
        this._loadingStepEls.set(String(st.id), { li, stateEl });
      }
    }

    // Server telemetry strip
    this._updateLoadingTelemetry(config.serverInfo || null);

    // Clear error state
    this._setClass(this.els.loadingErrorBox, 'hidden', true);
    this._setText(this.els.loadingErrorText, '');
    this._setClass(this.els.loadingRetryBtn, 'hidden', true);
    this._setClass(this.els.loadingCancelBtn, 'hidden', config.allowCancel === false);
    this._setText(this.els.loadingCancelBtn, 'CANCEL [ESC]');

    // Rotate authentic Savage DRX tactical tip
    const tips = [
      'Hold [RMB] in Melee [1] to block incoming swings as Legion or trigger Leap Pounce as Beast; press [F] to break enemy blocks.',
      'Press [C] to enter the RTS Commander seat: place Armories, Garrison towers, research Tier II–III weapons, and cast Tactical Powers.',
      'Use [B] or [L] to open the Armory Loadout Book and equip weapons, Medkits, Demo Charges, or Beast abilities across slots [1]–[5].',
      'Timed blocks parry melee strikes with golden sparks and zero chip damage; flank blocking Legionnaires or break their guard with [F].',
      'Press [Tab] during a match to check live Team 1, Team 2, and Spectator rosters, or call an Elect Commander vote.',
      'In live Savage DRX servers, .s2z map archives are automatically downloaded, verified by SHA-1, and cached for instant rejoins.',
    ];
    const tipText = config.tip || tips[this._loadingTipIdx % tips.length];
    this._loadingTipIdx = (this._loadingTipIdx + 1) % tips.length;
    this._setText(this.els.loadingTipText, tipText);

    this._loadingProgress = 0;
    this.updateLoadingScreen({
      progress: Number.isFinite(Number(config.progress)) ? Number(config.progress) : 5,
      stageLabel: config.stageLabel || 'Initializing...',
      detail: config.detail || 'Preparing Silverback 83 Hz engine...',
      activeStepId: config.activeStepId || (steps[0] ? steps[0].id : null),
      forceProgress: true,
    });
  }

  _updateLoadingTelemetry(info) {
    if (!this.els.loadingServerTelemetry) return;
    if (!info) {
      this._setClass(this.els.loadingServerTelemetry, 'hidden', true);
      return;
    }
    this._setClass(this.els.loadingServerTelemetry, 'hidden', false);
    if (info.addr !== undefined) {
      this._setText(this.els.loadingServerAddr, `Server: ${info.addr || '—'}`);
    }
    if (info.rttMs !== undefined) {
      const rttTxt = Number.isFinite(Number(info.rttMs)) ? `Ping: ${Math.round(Number(info.rttMs))} ms` : `Ping: ${info.rttMs || '—'}`;
      this._setText(this.els.loadingServerRtt, rttTxt);
    }
    if (info.players !== undefined) {
      this._setText(this.els.loadingServerPlayers, `Players: ${info.players}`);
    }
  }

  updateLoadingScreen(patch = {}) {
    if (!this.els.loadingScreen || !patch) return;
    const stripSb = (s) => String(s || '').replace(/\^(?:clan \d+\^|\d+|[a-zA-Z])/g, '').replace(/\s{2,}/g, ' ').trim();
    if (patch.title) this._setText(this.els.loadingTitle, stripSb(patch.title));
    if (patch.subtitle) this._setText(this.els.loadingSubtitle, stripSb(patch.subtitle));
    if (patch.badge) this._setText(this.els.loadingModeBadge, patch.badge);
    if (patch.mapId || patch.mapBadge) {
      this._setText(this.els.loadingMapBadge, String(patch.mapBadge || patch.mapId).toUpperCase());
    }
    if (patch.mapMeta) this._setText(this.els.loadingMapMeta, patch.mapMeta);
    if (patch.mapImg || patch.mapId) {
      if (this.els.loadingMapImg) {
        const nextSrc = this._resolveLoadingMapPreview(patch.mapId || '', patch.mapImg || '');
        if (nextSrc) this.els.loadingMapImg.src = nextSrc;
      }
    }
    if (patch.serverInfo) {
      this._updateLoadingTelemetry(patch.serverInfo);
    }
    if (patch.stageLabel !== undefined) {
      this._setText(this.els.loadingStageLabel, String(patch.stageLabel));
    }
    if (patch.detail !== undefined) {
      this._setText(this.els.loadingDetailLine, String(patch.detail));
    }
    if (patch.progress !== undefined && Number.isFinite(Number(patch.progress))) {
      const clamped = Math.max(0, Math.min(100, Math.round(Number(patch.progress))));
      const nextVal = patch.forceProgress ? clamped : Math.max(this._loadingProgress || 0, clamped);
      this._loadingProgress = nextVal;
      if (this.els.loadingProgressBar) {
        this.els.loadingProgressBar.value = nextVal;
      }
      this._setText(this.els.loadingProgressPct, `${nextVal}%`);
    }

    // Update pipeline step states
    if (this._loadingStepEls && this._loadingStepEls.size > 0) {
      const doneSet = new Set(Array.isArray(patch.doneStepIds) ? patch.doneStepIds : []);
      if (patch.activeStepId) {
        const idx = this._loadingSteps.findIndex((s) => s.id === patch.activeStepId);
        if (idx >= 0) {
          for (let i = 0; i < idx; i++) {
            doneSet.add(this._loadingSteps[i].id);
          }
        }
      }
      if (patch.allDone) {
        for (const s of this._loadingSteps) doneSet.add(s.id);
      }
      for (const s of this._loadingSteps) {
        const entry = this._loadingStepEls.get(String(s.id));
        if (!entry) continue;
        const isErr = patch.errorStepId === s.id;
        const isDone = !isErr && doneSet.has(s.id);
        const isActive = !isErr && !isDone && patch.activeStepId === s.id;
        entry.li.classList.toggle('done', isDone);
        entry.li.classList.toggle('active', isActive);
        entry.li.classList.toggle('error', isErr);
        entry.stateEl.textContent = isErr ? 'FAILED' : isDone ? 'DONE' : isActive ? 'LOADING' : 'PENDING';
      }
    }
  }

  showLoadingError(message, opts = {}) {
    const el = this.els.loadingScreen;
    if (!el) return;
    el.classList.remove('hidden', 'loading-fading');
    el.classList.add('loading-error');
    const safeMsg = String(message || 'Unable to load map or connect to server.').slice(0, 260);
    this._setClass(this.els.loadingErrorBox, 'hidden', false);
    this._setText(this.els.loadingErrorText, safeMsg);
    this._setText(this.els.loadingStageLabel, opts.stageLabel || 'Load Failed');
    if (opts.detail !== undefined) {
      this._setText(this.els.loadingDetailLine, String(opts.detail));
    }
    this._setClass(this.els.loadingRetryBtn, 'hidden', !opts.canRetry);
    this._setClass(this.els.loadingCancelBtn, 'hidden', false);
    this._setText(this.els.loadingCancelBtn, 'BACK TO MENU [ESC]');

    // Mark the first non-done step as error if errorStepId not explicitly specified
    let errStep = opts.errorStepId || null;
    if (!errStep && this._loadingSteps.length > 0) {
      for (const s of this._loadingSteps) {
        const entry = this._loadingStepEls.get(String(s.id));
        if (entry && !entry.li.classList.contains('done')) {
          errStep = s.id;
          break;
        }
      }
    }
    if (errStep) {
      const entry = this._loadingStepEls.get(String(errStep));
      if (entry) {
        entry.li.classList.remove('active', 'done');
        entry.li.classList.add('error');
        entry.stateEl.textContent = 'FAILED';
      }
    }
  }

  hideLoadingScreen(immediate = false) {
    const el = this.els.loadingScreen;
    if (!el) return;
    const myGen = ++this._loadingHideGen;
    if (immediate || typeof setTimeout !== 'function') {
      el.classList.remove('loading-fading', 'loading-error');
      el.classList.add('hidden');
      return;
    }
    el.classList.add('loading-fading');
    setTimeout(() => {
      if (this._loadingHideGen !== myGen) return;
      el.classList.remove('loading-fading', 'loading-error');
      el.classList.add('hidden');
    }, 180);
  }
}
