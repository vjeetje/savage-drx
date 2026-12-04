// Savage DRX — Main Client Loop, Authentic 3P Melee / 1P Ranged Camera, .s2z Loader & Input Controller

import {
  FACTIONS,
  COMMANDER_POWERS,
  MAPS,
  PHYSICS_PARAMS,
  PROP_OBB_SPECS,
  WEAPON_DEFS,
  TACTICAL_ITEMS,
  sanitizeItemForFaction,
  TOD_PRESETS,
  BINARY_TIPS,
  DEFAULT_KEYBINDS,
  ARCHIVE_CODEX,
  WORLD_ATLAS_30_MAPS,
  applyOfficialMapJson,
  applyOfficialParamsJson,
  WORLD_HALF,
} from './config.js';
import { clamp, dist2D, wrapAngle, screenToWorldRay, intersectRayTerrain, projectToScreen } from './math.js';
import { SoundEffects } from './audio/sfx.js';
import { loadOfficialEffectsEngine } from './engine/effects.js';
import { Renderer3D } from './engine/renderer.js';
import { importS2ZOrModelFile } from './engine/s2z_loader.js';
import { GameWorld } from './game/world.js';
import { getBuildingOBBs, pointToOBBSignedDist2D } from './game/nav.js';
import { AIController } from './game/ai.js';
import { MultiplayerClient } from './net/multiplayer.js';
import { resolveBridgeAssetUrl } from './net/bridgeConfig.js';
import { HUDController } from './ui/hud.js';

export const SIM_STEP = 1 / 83; // Authentic 83 Hz Savage DRX simulation tick

function readClientBootOptions() {
  let simSpeed = 1.0;
  let qaMode = false;
  let autostart = false;
  let driftLog = false;
  let qaScene = '';
  let fastForwardSec = 0;
  let faction = '';
  let role = '';
  let mapId = '';
  let gameMode = '';
  let scriptMode = '';
  let todPreset = '';
  let teamSize = 0;
  const loc =
    (typeof globalThis !== 'undefined' && (globalThis.location || globalThis.window?.location)) ||
    null;
  const rawSearch = loc && typeof loc.search === 'string' ? loc.search : '';
  if (rawSearch) {
    const trimmed = rawSearch.startsWith('?') ? rawSearch.slice(1) : rawSearch;
    const params = new Map();
    for (const part of trimmed.split('&')) {
      if (!part) continue;
      const eq = part.indexOf('=');
      if (eq < 0) {
        params.set(decodeURIComponent(part), '');
      } else {
        params.set(decodeURIComponent(part.slice(0, eq)), decodeURIComponent(part.slice(eq + 1)));
      }
    }
    const sp = Number(params.get('speed'));
    if (Number.isFinite(sp) && sp > 0) {
      simSpeed = clamp(sp, 0.25, 32);
    }
    if (params.get('qa') === '1' || params.get('fast') === '1' || params.has('qa_scene')) {
      qaMode = true;
    }
    if (params.get('autostart') === '1') {
      autostart = true;
    }
    if (params.get('qa_scene')) {
      qaScene = String(params.get('qa_scene')).trim();
    }
    const ff = Number(params.get('ff'));
    if (Number.isFinite(ff) && ff > 0) {
      fastForwardSec = clamp(ff, 0, 600);
    }
    const fac = params.get('faction');
    if (fac === 'human' || fac === 'beast' || fac === 'auto') faction = fac;
    const rl = params.get('role');
    if (rl === 'warrior' || rl === 'commander' || rl === 'spectator') role = rl;
    const mp = params.get('map');
    if (mp && (MAPS[mp] || WORLD_ATLAS_30_MAPS.includes(mp))) {
      mapId = mp;
    }
    const gm = params.get('mode');
    if (
      gm === 'rts' ||
      gm === 'duel' ||
      gm === 'multiplayer' ||
      gm === 'sandbox' ||
      gm === 'tutorial'
    ) {
      gameMode = gm;
    }
    const sm = params.get('scriptmode');
    if (
      sm === 'standard' ||
      sm === 'instagib' ||
      sm === 'samurai' ||
      sm === 'deathmatch' ||
      sm === 'footy' ||
      sm === 'tag' ||
      sm === 'elementary'
    ) {
      scriptMode = sm;
    }
    const td = params.get('tod');
    if (td && TOD_PRESETS[td]) {
      todPreset = td;
    }
    const ts = Number(params.get('teamsize'));
    if (Number.isFinite(ts) && ts >= 1) teamSize = Math.round(clamp(ts, 1, 16));
    if (params.get('drift_log') === '1') driftLog = true;
  }
  return {
    simSpeed,
    qaMode,
    autostart,
    driftLog,
    qaScene,
    fastForwardSec,
    faction,
    role,
    mapId,
    gameMode,
    scriptMode,
    todPreset,
    teamSize,
  };
}

export class SavageDRXClient {
  constructor() {
    this.glCanvas = document.getElementById('gl-canvas');
    this.menuScreen = document.getElementById('menu-screen');

    this.sfx = new SoundEffects();
    this.renderer = null;
    this.world = null;
    this.ai = null;

    this.menuConfig = {
      faction: 'human',
      role: 'warrior',
      mapId: 'eden2',
      gameMode: 'rts',
      scriptMode: 'standard',
      todPreset: 'noon',
      teamSize: 10,
      difficulty: 'veteran',
    };

    this.defaultSettings = {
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
      keybinds: { ...DEFAULT_KEYBINDS },
    };
    const savedMemSettings =
      (typeof globalThis !== 'undefined' &&
        (globalThis.__savageUserSettings || globalThis.__savageDrxSettings)) ||
      null;
    this.settings = {
      ...this.defaultSettings,
      ...(savedMemSettings && typeof savedMemSettings === 'object' ? savedMemSettings : {}),
      keybinds: {
        ...DEFAULT_KEYBINDS,
        ...(savedMemSettings &&
        savedMemSettings.keybinds &&
        typeof savedMemSettings.keybinds === 'object'
          ? savedMemSettings.keybinds
          : {}),
      },
    };
    this.lastBenchmarkResult = null;

    this.uiState = {
      mode: 'warrior', // 'warrior' | 'commander' | 'spectator'
      spectatorMode: false,
      specMode: 'freecam', // 'freecam' | 'follow'
      specTargetUnit: null,
      specCamX: -88,
      specCamY: 28,
      specCamZ: 88,
      specYaw: 0,
      specPitch: -0.25,
      specFollowDist: 4.5,
      specFollowMode: 'thirdperson', // 'thirdperson' | 'firstperson'
      forceThirdPerson: this.settings.cameraMode === 'thirdperson',
      isFirstPerson: false, // Slot 1 defaults to 3rd-Person Melee!
      zoomed: false,
      pointerLocked: false,
      hoverAimActive: false,
      rtsCamX: -88,
      rtsCamZ: 88,
      rtsZoom: 58,
      mouseX: 640,
      mouseY: 360,
      dragBox: null,
      pendingBuildId: null,
      pendingBuildYaw: 0,
      pendingPowerId: null,
      autoWalk: false,
    };

    this.lastCombatSlot = 1;
    this.keys = new Set();
    this.mouseDownL = false;
    this.mouseDownR = false;
    this._jumpKeyLocked = false;
    this._leapRmbLocked = false;
    this._drxAttackPressPending = false;
    this._drxAttackReleasePending = false;
    this._drxLastSentAttack = false;
    this._drxAutoAttackTimer = 0;
    this._drxExplicitTeam = null;
    this._drxAwaitingUnitSelect = false;
    this._lastDrxPovStatus = null;
    this._drxJumpPressPending = false;
    this._drxLeapPressPending = false;
    this._drxClientInputSeq = 0;
    this._drxPrevSentPosX = null;
    this._drxPrevSentPosZ = null;
    this.lastClientX = null;
    this.lastClientY = null;
    this.mouseOverHud = false;

    const bootOpts = readClientBootOptions();
    this.bootOptions = bootOpts;
    this.simSpeed = bootOpts.simSpeed;
    this.qaMode = bootOpts.qaMode;
    this.qaFrozen = false;

    this.accumulator = 0;
    this.lastFrameMs = performance.now();
    this.fpsFrames = 0;
    this.fpsTimer = 0;
    this.currentFps = 60;
    this.emaFrameMs = 12.0;
    this.lastSimMs = 0;
    this.lastRenderMs = 0;
    this.lastHudMs = 0;
    this.gameOverShown = false;

    this.officialManifest = null;
    this.effectsEngine = null;
    this.overheadImages = {};
    this.mapPromises = new Map();
    this.assetsReadyPromise = null;
    this._loadingToken = 0;
    this._loadingActive = false;
    this._loadingMode = null;
    this._loadingRetryFn = null;
    this._loadingOwnedByCaller = false;
    this._drxStatusWaiter = null;
    this._drxMapWaiter = null;
    this._drxSyncWaiter = null;
    this._demoLoadWaiter = null;
    this._lastAppliedDrxMap = '';

    this.mpClient = new MultiplayerClient({
      onRoomsUpdated: (rooms) => this._renderMultiplayerRooms(rooms),
      onStatus: (txt) => this._setMpStatus(txt),
      onError: (msg) => this._setMpStatus(`Multiplayer: ${msg}`),
      onRoomJoined: (roomInfo) => this._onMultiplayerRoomJoined(roomInfo),
      onRoomUpdated: (roomInfo) => {
        if (this.mpClient) this.mpClient.roomInfo = roomInfo;
      },
      onTeamAck: (msg) => this._handleMultiplayerTeamAck(msg),
      onBuildingPlaced: (bld) => {
        if (this.world && !this.world.drxRemoteActive) {
          this.world.applyNetBuilding(bld, true);
        }
      },
      onBuildingUpdated: (bld) => {
        if (this.world && !this.world.drxRemoteActive) {
          this.world.applyNetBuilding(bld, true);
        }
      },
      onCommanderUpdated: (msg) => {
        if (this.world && msg?.faction && msg?.peerId && msg.peerId !== this.mpClient?.peerId) {
          this.world.pushEvent(
            `${msg.faction === 'beast' ? 'Horde' : 'Legion'} elected a Commander!`,
            'ally'
          );
        }
      },
      onPeerJoined: (peerId, fac) => {
        if (this.world) {
          this.world.pushEvent(`Remote challenger (${fac}) joined the arena!`, 'ally');
        }
      },
      onPeerLeft: (peerId) => {
        if (this.world) {
          this.world.removeRemotePeer(peerId);
          this.world.pushEvent('Remote challenger disconnected.', 'warn');
        }
      },
      onPeerState: (state) => {
        if (this.world) this.world.applyNetSnapshot(state);
      },
      onPeerEvent: (ev) => {
        if (this.world) this.world.applyNetEvent(ev);
      },
      onDrxStatus: (st) => {
        if (!st) return;
        const connected = Boolean(st.connected);
        if (st.message) {
          if (this.hud && typeof this.hud.appendConsoleLog === 'function') {
            this.hud.appendConsoleLog(`[DRX] ${st.message}`);
          }
          if (this.hud?.els?.drxSbStatusText) {
            this.hud._setText(this.hud.els.drxSbStatusText, st.message);
          }
        }
        if (this.hud && typeof this.hud.setDrxConnectionStatus === 'function') {
          this.hud.setDrxConnectionStatus({
            ...st,
            mapStatus: connected ? st.mapStatus : st.message || 'UDP handshake failed',
          });
        }
        if (this._drxStatusWaiter) {
          const resolveStatus = this._drxStatusWaiter;
          this._drxStatusWaiter = null;
          resolveStatus(st);
        }
        if (!connected) {
          this._drxConnectingAddr = null;
          this._drxRemoteInitialSynced = false;
          if (this._loadingActive && this._loadingMode === 'server') {
            this.hud?.showLoadingError(
              st.message || `Server ${st.addr || ''} unreachable (UDP handshake timeout)`,
              {
                stageLabel: 'Connection Failed',
                detail: 'Check that the Savage DRX server is online and reachable.',
                errorStepId: 'handshake',
                canRetry: Boolean(this._loadingRetryFn),
              }
            );
          }
          if (this.world && !this._loadingActive) {
            this.world.drxRemoteActive = false;
            if (typeof this.world.pushEvent === 'function') {
              this.world.pushEvent(
                `[DRX ERROR] ${st.addr || 'Server'} unreachable: ${st.message || 'UDP handshake timeout'}`,
                'enemy'
              );
            }
          }
          return;
        }
        if (st.connected && st.world && !this._loadingActive && this.mpClient && typeof this.mpClient.fetchDrxMap === 'function') {
          this.mpClient.fetchDrxMap(st.world, st.mapUrl).then((mapData) => {
            if (mapData && mapData.ok) {
              this._pendingDrxMapData = mapData;
            }
            if (mapData && mapData.ok && this.world && typeof this.world.loadDownloadedDrxMap === 'function') {
              const loaded = this.world.loadDownloadedDrxMap(mapData);
              if (loaded && this.renderer && typeof this.renderer.loadTerrain === 'function') {
                this.renderer.loadTerrain(this.world.mapDef);
              }
              const mapLbl = document.getElementById('map-title-label');
              if (mapLbl && mapData.map) {
                mapLbl.textContent = String(mapData.map).toUpperCase();
              }
            }
            if (this.hud && typeof this.hud.setDrxConnectionStatus === 'function') {
              this.hud.setDrxConnectionStatus({ ...st, mapStatus: mapData?.ok ? `Loaded ${mapData.map}.s2z` : (mapData?.error || '') });
            }
          });
        }
        if (st.connected && !this._loadingActive && this.world?.drxRemoteActive && !this.world?.isNativeDemo) {
          if (typeof this.world.pushEvent === 'function') {
            this.world.pushEvent(
              `[DRX] Live UDP connected to ${st.addr || 'server'} (${st.world || this.world.mapDef?.id || 'eden2'})`,
              'ally'
            );
          }
          this._syncInitialDrxRoleOnConnect();
        }
      },
      onDrxPlayers: (players, addr) => {
        if (this.world && typeof this.world.applyDrxPlayers === 'function') {
          this.world.applyDrxPlayers(players, { addr });
        }
        if (this.hud && typeof this.hud.renderDrxLiveRoster === 'function') {
          this.hud.renderDrxLiveRoster(players, this.mpClient?.lastDrxStatus || { addr });
        }
        if (this.hud && typeof this.hud.refreshOpenTeamModals === 'function') {
          this.hud.refreshOpenTeamModals(this.world);
        }
      },
      onDrxSnapshot: (snap) => {
        if (!snap) return;
        const wasSpec = Boolean(this.world?.player?.isSpectator);
        const prevStatus = this._lastDrxPovStatus;
        if (this.world && typeof this.world.applyDrxSnapshot === 'function') {
          this.world.applyDrxSnapshot(snap);
        }
        const curStatus = snap?.pov?.status !== undefined ? Number(snap.pov.status) : null;
        if (curStatus !== null) this._lastDrxPovStatus = curStatus;
        const nowSpec = Boolean(this.world?.player?.isSpectator);
        if (this.world?.drxRemoteActive && !this.world?.isNativeDemo) {
          if (curStatus === 5 && this.world.drxServerTeam === 0 && snap?.pov) {
            // Keep lobby/spectator camera aligned with server SV_ClientJoinTeam(0) vantage (hitZ + 420u)
            if (!this._drxLobbyCamInit && Number.isFinite(Number(snap.pov.x)) && Number.isFinite(Number(snap.pov.z))) {
              this._drxLobbyCamInit = true;
              this.uiState.specMode = 'freecam';
              this.uiState.specCamX = Number(snap.pov.x);
              this.uiState.specCamY = Number(snap.pov.y) || (this.world.heightAt(Number(snap.pov.x), Number(snap.pov.z)) + 21);
              this.uiState.specCamZ = Number(snap.pov.z);
              this.uiState.specPitch = -0.55;
            }
          }
          // Official game64.so SV_SetClientStatus transitions:
          // status=1 (STATUS_UNIT_SELECT) after team_join or death -> open Unit/Loadout Select screen
          if (curStatus !== 1) {
            this._drxLoadoutOpenedForStatus1 = false;
          }
          const openLoadoutForStatus1 = () => {
            this._drxAwaitingUnitSelect = false;
            this._drxLoadoutOpenedForStatus1 = true;
            if (this.world.player) {
              this.world.player._inLoadoutScreen = true;
              this.world.player.isSpectator = false;
              this.world.player.inCommanderSeat = false;
            }
            this.uiState.spectatorMode = false;
            if (this.uiState.mode === 'spectator' || (this.uiState.mode === 'commander' && !this.world.drxIsCommander)) {
              this.uiState.mode = 'warrior';
            }
            this.hud?.hideTeamLobby?.();
            if (this.hud && typeof this.hud.openLoadout === 'function' && this.hud.els?.loadoutModal?.classList.contains('hidden')) {
              this._exitPointerLock();
              this.uiState.hoverAimActive = false;
              this.hud.openLoadout(this.world);
            }
          };
          if (
            this._drxPendingTeamJoin &&
            Number(snap.localTeam) === Number(this._drxPendingTeamJoin) &&
            !this.qaMode &&
            !this._loadingActive
          ) {
            this._drxPendingTeamJoin = null;
            openLoadoutForStatus1();
          } else if (curStatus === 1 && prevStatus !== 1 && !this.qaMode && !this._loadingActive && !this.world._drxAwaitingSpawnSnap) {
            this._drxPendingTeamJoin = null;
            openLoadoutForStatus1();
          } else if (
            curStatus === 1 &&
            !this._drxLoadoutOpenedForStatus1 &&
            !this.world._drxAwaitingSpawnSnap &&
            !this.qaMode &&
            !this._loadingActive
          ) {
            this._drxPendingTeamJoin = null;
            openLoadoutForStatus1();
          } else if (curStatus === 4) {
            // status=4 (STATUS_PLAYER): spawned into live arena
            this._drxAwaitingUnitSelect = false;
            const justSpawned = prevStatus !== 4;
            const stuckInSpec =
              !this.world.player?._inLoadoutScreen &&
              (this.uiState.spectatorMode ||
                this.uiState.mode === 'spectator' ||
                Boolean(this.world.player?.isSpectator));
            if (justSpawned || stuckInSpec) {
              if (this.world.player) {
                this.world.player._inLoadoutScreen = false;
                this.world.player.isSpectator = false;
                this.world.player.inCommanderSeat = false;
              }
              this.uiState.spectatorMode = false;
              if (this.uiState.mode === 'spectator' || (this.uiState.mode === 'commander' && !this.world.drxIsCommander)) {
                this.uiState.mode = 'warrior';
              }
              this.hud?.hideTeamLobby?.();
              this.hud?.hideLoadout?.();
            }
          }
          // If server rejected team_join (e.g. "Team 2 has too many players") without a cooldown wait,
          // close optimistic Loadout and return cleanly to Team Lobby so the user sees why & can pick the other team.
          const hardTeamBlocked = Boolean(
            snap.teamBlockedReason &&
            !(Number(snap.teamCooldownSec || 0) > 0) &&
            (this.world.drxServerTeam === 0 || Boolean(this._drxPendingTeamJoin))
          );
          if (hardTeamBlocked && !this.qaMode && !this._loadingActive) {
            this._drxPendingTeamJoin = null;
            const loadoutOpen = Boolean(this.hud?.els?.loadoutModal && !this.hud.els.loadoutModal.classList.contains('hidden'));
            if (loadoutOpen || this._drxAwaitingUnitSelect) {
              this._drxAwaitingUnitSelect = false;
              this.hud?.hideLoadout?.();
              this.hud?.openTeamLobby?.(this.world);
            }
          }
        }
        if (this.world?.drxRemoteActive && wasSpec !== nowSpec) {
          this.uiState.spectatorMode = nowSpec;
          if (nowSpec) {
            this.uiState.mode = 'spectator';
            if (this.world.player) this.world.player.inCommanderSeat = true;
          } else {
            const stayCmdr = Boolean(this.world.drxIsCommander && this.world?.player?.inCommanderSeat);
            this.uiState.mode = stayCmdr ? 'commander' : 'warrior';
            if (this.world.player && this.uiState.mode !== 'commander') {
              this.world.player.inCommanderSeat = false;
            }
          }
        }
        if (this.hud && typeof this.hud.refreshOpenTeamModals === 'function') {
          this.hud.refreshOpenTeamModals(this.world);
        }
        if (this._nativeDemoState && !this._demoUserFreecam) {
          if (snap.seeked) this._nativeDemoLastSeeked = true;
          this._syncNativeDemoPovCamera();
        }
        if (this._nativeDemoState && this.demoShadowEnabled) {
          this._stepDemoShadowWorld(snap);
        }
        if (this._pendingDrxBuildAssign && this.world?.drxRemoteActive) {
          const pend = this._pendingDrxBuildAssign;
          if (performance.now() > pend.expiresAt) {
            this._pendingDrxBuildAssign = null;
          } else {
            const matchBldg = (this.world.buildings || []).find(
              (b) =>
                b.isRemoteBuilding &&
                b.drxEntId != null &&
                !b.isHQ &&
                Math.hypot(b.x - pend.x, b.z - pend.z) <= 10.0
            );
            if (matchBldg && this.mpClient && typeof this.mpClient.sendDrxCommand === 'function') {
              for (const wid of pend.workerIds) {
                this.mpClient.sendDrxCommand({
                  action: 'obj_goal',
                  unitId: wid,
                  targetId: matchBldg.drxEntId,
                });
              }
              this._pendingDrxBuildAssign = null;
            }
          }
        }
        const entCount = Array.isArray(snap.entities) ? snap.entities.length : 0;
        const plyCount = Array.isArray(snap.players) ? snap.players.length : 0;
        if ((entCount > 0 || snap.pov) && this._drxSyncWaiter) {
          const resolveSync = this._drxSyncWaiter;
          this._drxSyncWaiter = null;
          resolveSync({ synced: true, entityCount: entCount, playerCount: plyCount });
        }
        if (entCount > 0 && this.hud && typeof this.hud.setDrxSyncState === 'function') {
          this.hud.setDrxSyncState({
            synced: true,
            entityCount: entCount,
            playerCount: plyCount,
            reason: `Live entity stream active (${entCount} entities)`
          });
        }
      },
      onDrxSyncState: (sync) => {
        if (!sync) return;
        if (sync.synced && this._drxSyncWaiter) {
          const resolveSync = this._drxSyncWaiter;
          this._drxSyncWaiter = null;
          resolveSync(sync);
        }
        if (this.hud && typeof this.hud.setDrxSyncState === 'function') {
          this.hud.setDrxSyncState(sync);
        }
        if (
          sync.synced &&
          !this._drxCmdrRequested &&
          this.uiState.mode === 'commander' &&
          this.world?.drxRemoteActive &&
          this.mpClient &&
          typeof this.mpClient.sendDrxCommand === 'function'
        ) {
          this._drxCmdrRequested = true;
          const teamNum = this.world.allyFaction === 'beast' ? 2 : 1;
          this.mpClient.sendDrxCommand({ action: 'request_commander', team: teamNum });
        }
        const statusKey = sync.synced ? 'synced' : (sync.reason || 'unsynced');
        if (this._lastDrxSyncKey !== statusKey) {
          this._lastDrxSyncKey = statusKey;
          const summary = sync.synced
            ? (Number(sync.entityCount) > 0
                ? `DRX World Sync ACTIVE (${sync.entityCount} entities)`
                : 'DRX World Sync ACTIVE — streaming battlefield...')
            : `DRX World Sync: ${sync.reason || 'Not synced'}`;
          if (this.world) this.world.pushEvent(summary, sync.synced ? 'ally' : 'warn');
          if (this.hud && typeof this.hud.appendConsoleLog === 'function') {
            this.hud.appendConsoleLog(`[DRX SYNC] ${summary}`);
          }
        }
      },
      onDrxChat: (chat) => {
        if (!chat || !chat.text) return;
        const sender = chat.sender || 'Server';
        const isServer = sender.toLowerCase() === 'server';
        const kind = isServer ? 'ally' : 'chat';
        if (this.world) this.world.pushEvent(`[CHAT] ${sender}: ${chat.text}`, kind);
        if (this.hud && typeof this.hud.appendConsoleLog === 'function') {
          this.hud.appendConsoleLog(`[CHAT] ${sender}: ${chat.text}`);
        }
      },
      onDrxCommandAck: (ack) => {
        if (!ack) return;
        if (!ack.ok && ack.error && this.world) {
          this.world.pushEvent(`[DRX CMD] ${ack.action}: ${ack.error}`, 'enemy');
          if (ack.action === 'deploy' && this.world.drxRemoteActive && !this.world.isNativeDemo) {
            this.world._drxAwaitingSpawnSnap = false;
            this.world.drxTeamBlockedReason = String(ack.error);
            if (!this.qaMode && !this._loadingActive) {
              this.hud?.hideLoadout?.();
              this.hud?.openTeamLobby?.(this.world);
            }
          }
        }
      },
      onDrxLoading: (ev) => {
        this._handleDrxLoadingProgress(ev);
      },
      onDemoLoading: (ev) => {
        this._handleDemoLoadingProgress(ev);
      },
      onDrxMap: (mapData) => {
        if (mapData && mapData.ok) {
          if (this._drxConnectingAddr && mapData.addr && mapData.addr !== this._drxConnectingAddr) {
            return;
          }
          this._pendingDrxMapData = mapData;
          if (this._drxMapWaiter) {
            const resolveMap = this._drxMapWaiter;
            this._drxMapWaiter = null;
            resolveMap(mapData);
          }
        }
        if (mapData && mapData.ok && this.world && typeof this.world.loadDownloadedDrxMap === 'function') {
          if (!this._loadingOwnedByCaller) {
            this._applyDownloadedDrxMapToWorld(mapData, { mapChange: Boolean(mapData.mapChange) });
          }
        }
      },
      onDemoState: (st) => {
        this._handleNativeDemoState(st);
      },
      onDemoStopped: () => {
        this._nativeDemoState = null;
        if (this.uiState) this.uiState.nativeDemoActive = false;
        if (this.world) {
          this.world.isNativeDemo = false;
          this.world.drxDemoEngine = '';
        }
        document.body.classList.remove('demo-replay-mode');
        const bar = document.getElementById('native-demo-bar');
        if (bar) bar.classList.add('hidden');
      },
      onDemoError: (errMsg) => {
        const stEl = document.getElementById('demo-browser-status');
        if (stEl) stEl.textContent = errMsg;
        if (this._demoLoadWaiter) {
          const w = this._demoLoadWaiter;
          this._demoLoadWaiter = null;
          w.reject(errMsg);
        }
        if (this._loadingActive && this._loadingMode === 'demo') {
          this.hud?.showLoadingError(errMsg || 'Unable to decode native replay.', {
            stageLabel: 'Replay Load Failed',
            errorStepId: 'decode',
            canRetry: Boolean(this._loadingRetryFn),
          });
        }
        if (this.world) this.world.pushEvent(`[DEMO] ${errMsg}`, 'enemy');
      },
      onDisconnected: () => {
        this._setMpStatus('Disconnected from local multiplayer relay.');
        if (this._loadingActive && (this._loadingMode === 'server' || this._loadingMode === 'demo')) {
          this.hud?.showLoadingError('Lost connection to the local Savage DRX bridge.', {
            stageLabel: 'Relay Disconnected',
            canRetry: Boolean(this._loadingRetryFn),
          });
        }
      },
    });

    this.hud = new HUDController({
      onSelectSlot: (slot) => this._selectWeaponSlot(slot),
      onDropSlot: (slot) => this._dropInventorySlot(slot),
      onGivebackSlot: (slotNum) => {
        if (
          this.world?.drxRemoteActive &&
          !this.world.isNativeDemo &&
          this.mpClient &&
          typeof this.mpClient.sendDrxCommand === 'function'
        ) {
          this.mpClient.sendDrxCommand({ action: 'giveback', slot: Math.max(0, Number(slotNum || 1) - 1) });
        }
      },
      onRequestObject: (objectKey, label, cost) => {
        if (
          this.world?.drxRemoteActive &&
          !this.world.isNativeDemo &&
          this.mpClient &&
          typeof this.mpClient.sendDrxCommand === 'function'
        ) {
          this.mpClient.sendDrxCommand({ action: 'raw', cmd: `playerrequest object ${objectKey}` });
        } else if (this.world && typeof this.world.pushEvent === 'function') {
          this.world.pushEvent(`Requested ${label} (${cost}g) from Commander`, 'ally');
        }
      },
      onSwapSlots: (slotA, slotB) => this._swapInventorySlots(slotA, slotB),
      onOpenLoadout: () => this._toggleLoadoutModal(),
      onDeployUnit: (classId, spawnId, weaponId, itemId, utilityId) =>
        this._deployPlayerUnit(classId, spawnId, weaponId, itemId, utilityId),
      onSpawnCommander: () => this._enterCommanderFromLoadout(),
      onRotateBuild: () => this._rotatePendingBuilding(),
      onDuelNextChallenger: () => {
        if (this.world) this.world.nextDuelChallenger();
      },
      onDuelToggleMeleeOnly: () => {
        if (this.world) this.world.toggleDuelMeleeOnly();
      },
      onDuelRematch: () => this.startNewMatch(),
      onDuelReturnMenu: () => this._returnToMainMenu(),
      onResumeDuelArena: () => this._resumeEndgameDuelArena(),
      onSelectBuild: (defId) => {
        this.uiState.pendingPowerId = null;
        if (this.uiState.pendingBuildId === defId) {
          this.uiState.pendingBuildId = null;
        } else {
          this.uiState.pendingBuildId = defId;
          this.uiState.pendingBuildYaw = 0;
        }
      },
      onPurchaseTech: (techId) => {
        if (this.world) this.world.purchaseTech('ally', techId);
      },
      onTrainWorker: () => {
        if (this.world) this.world.trainWorkerCmd('ally');
      },
      onSelectPower: (powerId) => {
        this.uiState.pendingBuildId = null;
        this.uiState.pendingPowerId =
          this.uiState.pendingPowerId === powerId ? null : powerId;
      },
      onMinimapClick: (wx, wz, button) => this._handleMinimapClick(wx, wz, button),
      onUpdateSettings: (partial) => this.applySettings(partial),
      onResetSettings: () => this.resetSettingsToDefault(),
      onRequestOfficer: () => {
        if (this.world?.player) {
          this.world.promoteUnitToOfficer(this.world.player);
          this.hud.renderScoreboard?.(this.world);
        }
      },
      onVoiceCallout: (calloutId) => {
        if (this.world?.player) {
          this.world.issueVoiceCallout(this.world.player, calloutId);
        }
      },
      onSelectTutorialTrack: (trackId) => {
        if (this.world) this.world.selectTutorialTrack(trackId);
      },
      onAdvanceTutorialStep: () => {
        if (this.world) this.world.advanceTutorialStep();
      },
      onExecConsole: (cmd) => this.execConsoleCommand(cmd),
      onAssignSquad: (squadId) => {
        if (this.world) this.world.assignSquad(this.world.player, squadId);
      },
      onOfficerOrder: (orderType) => {
        if (this.world) this.world.issueOfficerOrder(orderType);
      },
      onCallVote: (voteType) => {
        if (!this.world) return;
        const wasInSeat = Boolean(this.world.player?.inCommanderSeat);
        this.world.callVote(voteType);
        if (this.world.drxRemoteActive && !this.world.isNativeDemo && this.mpClient && typeof this.mpClient.sendDrxCommand === 'function') {
          const teamNum = this.world.allyFaction === 'beast' ? 2 : 1;
          if (voteType === 'elect_commander' && wasInSeat) {
            this.mpClient.sendDrxCommand({ action: 'request_commander', team: teamNum });
          } else if (voteType === 'impeach_commander') {
            this.mpClient.sendDrxCommand({ action: 'resign_commander' });
          }
        }
      },
      onCastVote: (voteYes) => {
        if (!this.world) return;
        this.world.castVote(voteYes);
        if (this.world.drxRemoteActive && !this.world.isNativeDemo && this.mpClient && typeof this.mpClient.sendDrxCommand === 'function') {
          this.mpClient.sendDrxCommand({ action: 'vote', yes: Boolean(voteYes) });
        }
      },
      onRunBenchmark: (mode) => this.runBenchmarkMode(mode),
      onRebindKey: (action, keyCode) => this.rebindKey(action, keyCode),
      onAssignWorkersTask: (taskType) => {
        if (!this.world) return;
        this.world.assignWorkersToTask('ally', taskType);
        if (this.world.drxRemoteActive && !this.world.isNativeDemo && this.mpClient && typeof this.mpClient.sendDrxCommand === 'function') {
          const workers = (this.world.units || []).filter((u) => u.team === 'ally' && u.isWorker && !u.dead && u.drxEntId != null);
          const normTask = String(taskType || 'gold').toLowerCase();
          if (normTask === 'build' || normTask === 'repair') {
            const targetBld =
              (this.world.buildings || []).find((b) => b.team === 'ally' && b.hp > 0 && (!b.built || b.hp < b.maxHp) && b.drxEntId != null) ||
              (this.world.buildings || []).find((b) => b.team === 'ally' && b.hp > 0 && b.drxEntId != null);
            if (targetBld) {
              for (const wk of workers) {
                this.mpClient.sendDrxCommand({ action: 'obj_goal', unitId: wk.drxEntId, targetId: targetBld.drxEntId });
              }
            }
          } else {
            const wantType = normTask === 'redstone' ? 'redstone' : 'gold';
            const mine = (this.world.mines || []).find((m) => m.amount > 0 && m.type === wantType && m.drxEntId != null);
            if (mine) {
              for (const wk of workers) {
                this.mpClient.sendDrxCommand({ action: 'obj_goal', unitId: wk.drxEntId, targetId: mine.drxEntId });
              }
            }
          }
        }
      },
      onDemolishSelectedBuilding: (bldgId = null) => {
        if (this.world) this.world.demolishBuilding('ally', bldgId);
      },
      onDemoAction: (action) => {
        if (action === 'record') return this.startDemoRecording();
        if (action === 'stop') return this.stopDemoRecording();
        if (action === 'play') return this.playRecordedDemo();
        return null;
      },
      onConnectDrxServer: (addr, opts) => this.connectToDrxServer(addr, opts),
      onDrxServersLoaded: (servers) => {
        if (this.mpClient && Array.isArray(servers)) {
          this.mpClient.drxServers = servers;
        }
      },
      onCancelLoading: () => this._cancelActiveLoading(),
      onRetryLoading: () => this._retryActiveLoading(),
      onSpecPrev: () => this.cycleSpectateTarget(-1),
      onSpecNext: () => this.cycleSpectateTarget(1),
      onSpecToggleFreecam: () => this.toggleSpecFreecam(),
      onJoinTeam: (team) => this.setTeam(team),
      onEnterTeamLobbyFromMenu: async () => {
        await this.startNewMatch({ openLobby: true });
      },
      onLaunchTutorial: async (trackId, mapId, faction) => {
        this.menuConfig.gameMode = 'tutorial';
        this.menuConfig.mapId = mapId || 'xr_tutorial_h1';
        this.menuConfig.faction = faction || 'human';
        await this.startNewMatch();
        if (this.world && typeof this.world.selectTutorialTrack === 'function') {
          this.world.selectTutorialTrack(trackId);
        }
      },
      onRespawnNow: () => this._tryInstantPlayerRespawn(),
      onDeathSpectate: () => {
        if (!this.world) return;
        this.setSpectatorMode(true);
      },
      onOpenInGameMenu: () => {
        this._exitPointerLock();
        this.uiState.hoverAimActive = false;
        this.hud.openInGameMenu();
      },
      onResumeFromInGameMenu: () => {
        this.hud.hideInGameMenu();
        this._focusCanvas();
      },
      onLobbyRequestCommander: () => {
        if (!this.world) return;
        if (this.uiState.mode !== 'commander') {
          this.toggleMode();
        }
        this.hud.renderTeamLobby?.(this.world);
      },
      onLobbyResignCommander: () => {
        if (!this.world) return;
        if (this.uiState.mode === 'commander') {
          this.toggleMode();
        }
        this.hud.renderTeamLobby?.(this.world);
      },
      onLobbyPlay: () => {
        if (!this.world) return;
        this.hud.hideTeamLobby();
        if (this.world.player?.dead && this.uiState.mode !== 'spectator') {
          this.hud.openLoadout(this.world);
        } else {
          this._focusCanvas();
        }
      },
      onSendLobbyChat: (txt) => {
        if (!txt) return;
        const sentToDrx = Boolean(
          this.mpClient &&
          typeof this.mpClient.sendDrxChat === 'function' &&
          this.world?.drxRemoteActive &&
          this.mpClient.sendDrxChat(txt)
        );
        if (!sentToDrx && this.world) this.world.pushEvent(`[CHAT] You: ${txt}`, 'chat');
      },
    });

    this._bindMenuAndGlobalInput();
    this._bindNativeDemoUI();

    try {
      this.renderer = new Renderer3D(this.glCanvas);
      this.applySettings(this.settings);
      if (this.qaMode) {
        this.renderer.quality = 'performance';
      }
      this._startPreviewScene();
      this.assetsReadyPromise = this._bootstrapOfficialAssets();
      requestAnimationFrame((t) => this._loop(t));
    } catch (err) {
      const sub = document.getElementById('menu-subtitle');
      if (sub) {
        sub.textContent = `WebGL2 initialization error: ${err && err.message ? err.message : String(err)}`;
      }
    }
  }

  applySettings(partialSettings = {}) {
    const merged = {
      ...this.defaultSettings,
      ...(this.settings || {}),
      ...(partialSettings && typeof partialSettings === 'object' ? partialSettings : {}),
    };
    const rawSens = Number(merged.sensitivity);
    const normSens = Number.isFinite(rawSens)
      ? clamp(rawSens > 5 ? rawSens / 100 : rawSens, 0.25, 2.5)
      : 1.0;

    const rawTod = String(merged.todPreset || merged.tod || 'noon').toLowerCase();
    const normTod = TOD_PRESETS[rawTod] ? rawTod : 'noon';

    this.settings = {
      quality: merged.quality === 'performance' ? 'performance' : 'ultra',
      todPreset: normTod,
      fov: Math.round(clamp(Number(merged.fov) || 74, 65, 105)),
      foliage: Boolean(merged.foliage),
      weather: Boolean(merged.weather),
      showFps: Boolean(merged.showFps),
      hdNomadModel: Boolean(merged.hdNomadModel),
      masterVolume: Math.round(clamp(Number(merged.masterVolume ?? 100), 0, 100)),
      sfxVolume: Math.round(clamp(Number(merged.sfxVolume ?? 100), 0, 100)),
      musicVolume: Math.round(clamp(Number(merged.musicVolume ?? 34), 0, 100)),
      announcer: Boolean(merged.announcer),
      sensitivity: normSens,
      invertY: Boolean(merged.invertY),
      cameraMode: merged.cameraMode === 'thirdperson' ? 'thirdperson' : 'auto',
      crosshairStyle:
        merged.crosshairStyle === 'dot' || merged.crosshairStyle === 'cross'
          ? merged.crosshairStyle
          : 'savage',
      crosshairColor:
        merged.crosshairColor === 'green' || merged.crosshairColor === 'cyan'
          ? merged.crosshairColor
          : 'gold',
      keybinds: {
        ...DEFAULT_KEYBINDS,
        ...(this.settings?.keybinds || {}),
        ...(partialSettings &&
        partialSettings.keybinds &&
        typeof partialSettings.keybinds === 'object'
          ? partialSettings.keybinds
          : {}),
      },
    };

    this.menuConfig.todPreset = normTod;
    if (this.world) {
      this.world.todPreset = normTod;
    }

    if (typeof globalThis !== 'undefined') {
      globalThis.__savageUserSettings = { ...this.settings };
      globalThis.__savageDrxSettings = { ...this.settings };
    }

    if (this.sfx && typeof this.sfx.setVolumes === 'function') {
      this.sfx.setVolumes({
        masterVolume: this.settings.masterVolume / 100,
        sfxVolume: this.settings.sfxVolume / 100,
        musicVolume: this.settings.musicVolume / 100,
        announcerEnabled: this.settings.announcer,
      });
    }

    if (this.renderer) {
      if (!this.qaMode) {
        this.renderer.quality = this.settings.quality;
      }
      this.renderer.showFoliage = this.settings.foliage;
      this.renderer.showWeather = this.settings.weather;
      this._syncHdNomadMode();
      if (typeof this.renderer.applyTodPreset === 'function') {
        this.renderer.applyTodPreset(normTod, this.world?.mapDef || null);
      }
    }

    this.uiState.forceThirdPerson = this.settings.cameraMode === 'thirdperson';
    const fpsEl = document.getElementById('fps-counter');
    if (fpsEl) {
      fpsEl.classList.toggle('hidden', !this.settings.showFps);
    }

    if (this.hud) {
      this.hud.syncOptionsControls?.(this.settings);
      this.hud.applySettings?.(this.settings);
    }
    this._refreshMenuAudioBar();
    return this.settings;
  }

  resetSettingsToDefault() {
    return this.applySettings({
      ...this.defaultSettings,
      keybinds: { ...DEFAULT_KEYBINDS },
    });
  }

  rebindKey(action, keyCode) {
    if (!action || !keyCode) return this.settings?.keybinds || { ...DEFAULT_KEYBINDS };
    const nextBinds = {
      ...DEFAULT_KEYBINDS,
      ...(this.settings?.keybinds || {}),
      [String(action)]: String(keyCode),
    };
    this.applySettings({ keybinds: nextBinds });
    return this.settings.keybinds;
  }

  runBenchmarkMode(mode = 'fps') {
    const isRts = String(mode || 'fps').toLowerCase().includes('rts');
    const benchName = isRts ? 'rts.benchmark' : 'fps.benchmark';
    if (!this.world) {
      this.world = new GameWorld(
        {
          faction: this.menuConfig.faction === 'beast' ? 'beast' : 'human',
          mapId: this.menuConfig.mapId || 'eden2',
          teamSize: 10,
          difficulty: 'veteran',
        },
        this.sfx
      );
      this.ai = new AIController(this.world);
    }
    const prevMode = this.uiState.mode;
    this.uiState.mode = isRts ? 'commander' : 'warrior';

    const frames = 60;
    let totalSimMs = 0;
    let totalRenderMs = 0;
    let maxFrameMs = 0.1;

    for (let i = 0; i < frames; i++) {
      const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
      if (this.ai) this.ai.update(SIM_STEP);
      this.world.update(SIM_STEP);
      const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const sMs = Math.max(0.01, t1 - t0);
      totalSimMs += sMs;

      if (this.renderer) {
        const cam = this._buildCameraState(SIM_STEP, 1.0);
        this.renderer.render(this.world, cam);
      }
      const t2 = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const rMs = Math.max(0.01, t2 - t1);
      totalRenderMs += rMs;
      const frameMs = sMs + rMs;
      if (frameMs > maxFrameMs) maxFrameMs = frameMs;
    }

    this.uiState.mode = prevMode;
    const avgSimMs = Number((totalSimMs / frames).toFixed(2));
    const avgRenderMs = Number((totalRenderMs / frames).toFixed(2));
    const avgTotalMs = Math.max(0.2, avgSimMs + avgRenderMs);
    const avgFps = Math.min(240, Math.max(30, Math.round(1000 / avgTotalMs)));
    const minFps = Math.min(avgFps, Math.max(24, Math.round(1000 / Math.max(1.0, maxFrameMs))));
    const summary = `${benchName}: ${avgFps} Avg FPS (Min ${minFps} FPS) • Sim ${avgSimMs}ms • Render ${avgRenderMs}ms (${frames} frames)`;

    const result = {
      ok: true,
      mode: benchName,
      framesSampled: frames,
      avgFps,
      minFps,
      simMs: avgSimMs,
      renderMs: avgRenderMs,
      summary,
    };
    this.lastBenchmarkResult = result;
    if (this.world) {
      this.world.benchmarkState = result;
      this.world.pushEvent(`[BENCHMARK] ${summary}`, 'ally');
    }
    const benchEl = document.getElementById('benchmark-result-text');
    if (benchEl) {
      benchEl.textContent = summary;
    }
    return result;
  }

  startDemoRecording() {
    if (!this.world) return { header: 's2demo_v14_Silverback_DRX', frameCount: 0, recording: false };
    this.world.demoFrames = [];
    this.world.demoPlaying = false;
    this.world.demoRecording = true;
    this.world.recordDemoFrame();
    const statusTxt = `s2demo Recording (${this.world.demoFrames.length} frames)`;
    const stEl = document.getElementById('demo-status-text');
    if (stEl) stEl.textContent = statusTxt;
    return {
      header: this.world.demoHeader || 's2demo_v14_Silverback_DRX',
      frameCount: this.world.demoFrames.length,
      recording: true,
    };
  }

  stopDemoRecording() {
    if (!this.world) return { header: 's2demo_v14_Silverback_DRX', frameCount: 0, recording: false };
    this.world.demoRecording = false;
    this.world.demoPlaying = false;
    const statusTxt = `s2demo Ready (${this.world.demoFrames.length} frames)`;
    const stEl = document.getElementById('demo-status-text');
    if (stEl) stEl.textContent = statusTxt;
    return {
      header: this.world.demoHeader || 's2demo_v14_Silverback_DRX',
      frameCount: this.world.demoFrames.length,
      recording: false,
    };
  }

  playRecordedDemo() {
    if (!this.world) return { header: 's2demo_v14_Silverback_DRX', frameCount: 0, playing: false };
    if (this.world.demoFrames.length === 0) {
      this.world.recordDemoFrame();
    }
    this.world.demoRecording = false;
    this.world.demoPlaying = true;
    this._syncHdNomadMode();
    this.world.demoPlayIndex = 0;
    this.world.applyDemoFrame(this.world.demoFrames[0]);
    const statusTxt = `s2demo Playing (${this.world.demoFrames.length} frames)`;
    const stEl = document.getElementById('demo-status-text');
    if (stEl) stEl.textContent = statusTxt;
    return {
      header: this.world.demoHeader || 's2demo_v14_Silverback_DRX',
      frameCount: this.world.demoFrames.length,
      playing: true,
    };
  }

  _isInteractiveBrowser() {
    return Boolean(
      !this.qaMode &&
      typeof HTMLElement === 'function' &&
      typeof requestAnimationFrame === 'function' &&
      typeof document !== 'undefined' &&
      this.hud?.els?.loadingScreen instanceof HTMLElement
    );
  }

  _yieldUiFrame() {
    if (!this._isInteractiveBrowser()) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };
      requestAnimationFrame(finish);
      if (typeof setTimeout === 'function') setTimeout(finish, 48);
    });
  }

  _beginLoadingSession(mode, config = {}, opts = {}) {
    const token = ++this._loadingToken;
    this._loadingActive = true;
    this._loadingMode = mode;
    this._loadingRetryFn = typeof opts.retryFn === 'function' ? opts.retryFn : null;
    this._drxStatusWaiter = null;
    this._drxMapWaiter = null;
    this._drxSyncWaiter = null;
    this._demoLoadWaiter = null;
    if (!this.qaMode && this.hud && typeof this.hud.showLoadingScreen === 'function') {
      this._exitPointerLock();
      this.hud.showLoadingScreen({ mode, ...config });
    }
    return token;
  }

  _finishLoadingSession(token, opts = {}) {
    if (token !== this._loadingToken) return false;
    this._loadingActive = false;
    this._loadingMode = null;
    this._loadingRetryFn = null;
    this._drxStatusWaiter = null;
    this._drxMapWaiter = null;
    this._drxSyncWaiter = null;
    this._demoLoadWaiter = null;
    if (this.hud && typeof this.hud.hideLoadingScreen === 'function') {
      this.hud.hideLoadingScreen(Boolean(this.qaMode || opts.immediate));
    }
    return true;
  }

  _cancelActiveLoading() {
    const prevMode = this._loadingMode;
    this._loadingToken += 1;
    this._loadingActive = false;
    this._loadingMode = null;
    this._loadingRetryFn = null;
    this._loadingOwnedByCaller = false;
    this._drxConnectingAddr = null;
    if (this._drxStatusWaiter) {
      const fn = this._drxStatusWaiter;
      this._drxStatusWaiter = null;
      fn({ connected: false, cancelled: true, message: 'Cancelled by user' });
    }
    if (this._drxMapWaiter) {
      const fn = this._drxMapWaiter;
      this._drxMapWaiter = null;
      fn(null);
    }
    if (this._drxSyncWaiter) {
      const fn = this._drxSyncWaiter;
      this._drxSyncWaiter = null;
      fn(null);
    }
    if (this._demoLoadWaiter) {
      const w = this._demoLoadWaiter;
      this._demoLoadWaiter = null;
      w.cancel();
    }
    if (prevMode === 'server' || prevMode === 'map_change') {
      if (this.mpClient && typeof this.mpClient.disconnectDrx === 'function') {
        this.mpClient.disconnectDrx();
      }
    } else if (prevMode === 'demo') {
      if (this.mpClient && typeof this.mpClient.controlNativeDemo === 'function') {
        this.mpClient.controlNativeDemo({ action: 'stop' });
      }
    }
    if (this.hud && typeof this.hud.hideLoadingScreen === 'function') {
      this.hud.hideLoadingScreen(true);
    }
    this._returnToMainMenu();
  }

  _retryActiveLoading() {
    const fn = this._loadingRetryFn;
    if (typeof fn === 'function') {
      fn();
    }
  }

  _handleDrxLoadingProgress(ev) {
    if (!ev || typeof ev !== 'object') return;
    if (ev.mapChange && !this._loadingActive && this.world?.drxRemoteActive && !this.qaMode) {
      const nextMap = String(ev.map || ev.world || 'eden2');
      this._beginLoadingSession('map_change', {
        title: `CHANGING MAP: ${nextMap.toUpperCase()}`,
        subtitle: ev.serverName ? `${ev.serverName} • Map Rotation` : 'Live Server Map Rotation',
        mapId: nextMap,
        mapBadge: nextMap.toUpperCase(),
        progress: Number(ev.progress) || 45,
        stageLabel: ev.message || `Downloading ${nextMap}.s2z...`,
        detail: `Server rotating battlefield to ${nextMap}`,
        activeStepId: 'map',
      });
    }
    if (!this._loadingActive || (this._loadingMode !== 'server' && this._loadingMode !== 'map_change')) {
      return;
    }
    if (ev.error) {
      this.hud?.showLoadingError(ev.message || 'Server connection failed.', {
        stageLabel: 'Connection Interrupted',
        errorStepId: 'handshake',
        canRetry: Boolean(this._loadingRetryFn),
      });
      return;
    }
    const stageToStep = {
      auth: 'relay',
      handshake: 'handshake',
      state_strings: 'handshake',
      map_download: 'map',
      map_parse: 'map',
      terrain: 'terrain',
      world_sync: 'sync',
      ready: 'sync',
    };
    const patch = {
      progress: Number.isFinite(Number(ev.progress)) ? Number(ev.progress) : undefined,
      stageLabel: ev.message || undefined,
      activeStepId: stageToStep[ev.stage] || undefined,
      allDone: ev.stage === 'ready',
    };
    if (ev.map || ev.world) {
      const mId = String(ev.map || ev.world);
      patch.mapId = mId;
      patch.mapBadge = mId.toUpperCase();
      if (this._loadingMode === 'map_change') {
        patch.title = `CHANGING MAP: ${mId.toUpperCase()}`;
      }
    }
    if (ev.overheadUrl || ev.terrainTex) {
      patch.mapImg = resolveBridgeAssetUrl(ev.overheadUrl || ev.terrainTex) || undefined;
    }
    if (ev.serverName) {
      patch.subtitle = `${ev.serverName} (${ev.addr || this._drxConnectingAddr || 'DRX'})`;
    }
    if (ev.rttMs !== undefined || ev.addr) {
      patch.serverInfo = {
        addr: ev.addr || undefined,
        rttMs: ev.rttMs !== undefined ? ev.rttMs : undefined,
      };
    }
    if (ev.bytesReceived && ev.bytesTotal) {
      patch.detail = `Archive transfer: ${(ev.bytesReceived / 1048576).toFixed(2)} MB / ${(ev.bytesTotal / 1048576).toFixed(2)} MB`;
    } else if (ev.cached) {
      patch.detail = `Using cached .s2z map archive (${ev.map || ev.world})`;
    } else if (ev.sha1Short) {
      patch.detail = `Map SHA-1 verified (${ev.sha1Short}…) • Syncing server objects`;
    }
    this.hud?.updateLoadingScreen(patch);
    if (ev.stage === 'ready' && this._loadingMode === 'map_change') {
      this._finishLoadingSession(this._loadingToken);
    }
  }

  _handleDemoLoadingProgress(ev) {
    if (!ev || typeof ev !== 'object') return;
    if (!this._loadingActive || this._loadingMode !== 'demo') return;
    const stageToStep = {
      stream: 'stream',
      decode: 'decode',
      map_download: 'map',
      world: 'world',
    };
    const patch = {
      progress: Number.isFinite(Number(ev.progress)) ? Number(ev.progress) : undefined,
      stageLabel: ev.message || undefined,
      activeStepId: stageToStep[ev.stage] || undefined,
    };
    if (ev.map) {
      patch.mapId = ev.map;
      patch.mapBadge = String(ev.map).toUpperCase();
      patch.detail = `Replay map: ${ev.map}`;
    }
    this.hud?.updateLoadingScreen(patch);
  }

  async _applyDownloadedDrxMapToWorld(mapData, opts = {}) {
    if (!mapData || !mapData.ok || !this.world || typeof this.world.loadDownloadedDrxMap !== 'function') {
      return false;
    }
    const loaded = this.world.loadDownloadedDrxMap(mapData);
    if (!loaded) return false;
    const mId = String(mapData.map || this.world.mapId || '');
    this._lastAppliedDrxMap = mId;

    const resolvedOverheadUrl = resolveBridgeAssetUrl(mapData.overheadUrl);
    const resolvedTerrainTex = resolveBridgeAssetUrl(mapData.terrainTex);
    if ((resolvedOverheadUrl || resolvedTerrainTex) && typeof Image === 'function') {
      const existingOv = mId ? this.overheadImages[mId] : null;
      const hasBundledOverhead = Boolean(
        existingOv && existingOv.src && String(existingOv.src).includes('_overhead.')
      );
      const chosenSrc = resolvedOverheadUrl || (hasBundledOverhead ? '' : resolvedTerrainTex);
      if (mId && chosenSrc) {
        const ovImg = new Image();
        if (/^https?:/i.test(chosenSrc)) {
          ovImg.crossOrigin = 'anonymous';
        }
        ovImg.onload = () => {
          if (this.hud) this.hud._lastMiniSig = '';
        };
        ovImg.src = chosenSrc;
        this.overheadImages[mId] = ovImg;
        if (this.hud && this.hud.overheadImages) {
          this.hud.overheadImages[mId] = ovImg;
        }
      }
      if (this._loadingActive && chosenSrc) {
        this.hud?.updateLoadingScreen({
          mapId: mId,
          mapBadge: mId.toUpperCase(),
          mapImg: chosenSrc,
          mapMeta: `${mapData.origGw || mapData.gw || 128}x${mapData.origGh || mapData.gh || 128} Silverback .s2z Map`,
        });
      }
    }

    if (this.renderer && typeof this.renderer.loadTerrain === 'function') {
      if (this._loadingActive) {
        this.hud?.updateLoadingScreen({
          activeStepId: this._loadingMode === 'demo' ? 'world' : 'terrain',
          progress: this._loadingMode === 'demo' ? 84 : 82,
          stageLabel: `Building WebGL2 terrain for ${mId || 'map'}...`,
        });
      }
      this.renderer.loadTerrain(this.world.mapDef);
      if (typeof this.renderer.applyTodPreset === 'function') {
        this.renderer.applyTodPreset(this.world.todPreset || this.settings.todPreset || 'noon', this.world.mapDef);
      }
      if (typeof this.renderer.waitForTerrainTexture === 'function' && this._isInteractiveBrowser()) {
        await this.renderer.waitForTerrainTexture(3000);
      }
    }

    // Re-ground any already-spawned buildings without authoritative server/objpos Y onto the newly loaded .s2z terrain
    if (this.world) {
      for (const b of this.world.buildings || []) {
        if (b.hasServerY) continue;
        const r = (b.radius || 3.4) * 0.6;
        const hMin = Math.min(
          this.world.heightAt(b.x, b.z),
          this.world.heightAt(b.x + r, b.z),
          this.world.heightAt(b.x - r, b.z),
          this.world.heightAt(b.x, b.z + r),
          this.world.heightAt(b.x, b.z - r)
        );
        b.y = hMin - 0.25;
      }
    }
    const mapLbl = document.getElementById('map-title-label');
    if (mapLbl && mapData.map) {
      mapLbl.textContent = String(mapData.map).toUpperCase();
    }
    if (this._demoLoadWaiter) {
      this._demoLoadWaiter.markMapReady();
    }
    if (opts.mapChange && this._loadingActive && this._loadingMode === 'map_change') {
      this.hud?.updateLoadingScreen({
        activeStepId: 'sync',
        progress: 92,
        stageLabel: `Map ${mId} loaded — resynchronizing server entities...`,
      });
    }
    return true;
  }

  connectToDrxServer(addr = '', opts = {}) {
    const cleanAddr = String(addr || '').trim();
    if (!cleanAddr) {
      return { ok: false, message: 'No DRX server address provided' };
    }
    const launchRoom = Boolean(opts && opts.launchRoom);
    const reqTeam =
      opts?.team !== undefined && opts?.team !== null
        ? Number(opts.team)
        : opts?.spectate
          ? 0
          : null;
    if (this.hud && typeof this.hud.appendConsoleLog === 'function') {
      this.hud.appendConsoleLog(
        `[DRX] Probing Savage DRX server ${cleanAddr} (Silverback protocol 12${reqTeam !== null ? `, Team ${reqTeam}` : ', Lobby'})...`
      );
    }
    if (this.mpClient && typeof this.mpClient.connectToDrxServer === 'function') {
      if (!launchRoom) {
        this.mpClient.connectToDrxServer(cleanAddr, { ...opts, team: reqTeam }).then((res) => {
          const probeMsg = res?.message || `Probed ${cleanAddr}`;
          if (this.hud && typeof this.hud.appendConsoleLog === 'function') {
            this.hud.appendConsoleLog(`[DRX] ${probeMsg}`);
          }
          if (this.hud?.els?.drxSbStatusText) {
            this.hud._setText(this.hud.els.drxSbStatusText, probeMsg);
          }
        });
        return { ok: true, addr: cleanAddr, message: `Connecting to Savage DRX server ${cleanAddr}...` };
      }

      const srv = (this.mpClient.drxServers || []).find((s) => s.addr === cleanAddr) || null;
      const initialMapId = String(srv?.map || srv?.svr_world || opts?.map || 'eden2').trim() || 'eden2';
      const roomName = (srv?.name || `DRX ${cleanAddr}`).slice(0, 32);

      this._drxConnectingAddr = cleanAddr;
      this._drxRemoteInitialSynced = false;
      this._drxExplicitTeam = reqTeam;
      this._drxAwaitingUnitSelect = false;
      this._drxLoadoutOpenedForStatus1 = false;
      this._drxLobbyCamInit = false;
      this._lastDrxPovStatus = null;
      this._drxAttackPressPending = false;
      this._drxAttackReleasePending = false;
      this._drxLastSentAttack = false;
      this._drxAutoAttackTimer = 0;
      this._drxJumpPressPending = false;
      this._drxLeapPressPending = false;
      this._drxClientInputSeq = 0;
      this._drxPrevSentPosX = null;
      this._drxPrevSentPosZ = null;
      this._lastDrxInputSentMs = 0;
      this._pendingDrxMapData = null;
      this._lastAppliedDrxMap = '';
      this.mpClient.roomId = null;
      this.mpClient.roomInfo = null;

      const myToken = this._beginLoadingSession(
        'server',
        {
          title: `CONNECTING TO ${roomName.toUpperCase()}`,
          subtitle: `${cleanAddr} • Silverback Protocol 12`,
          mapId: initialMapId,
          mapBadge: initialMapId.toUpperCase(),
          mapMeta: `Target Map: ${initialMapId} • ${reqTeam === 0 ? 'Spectator' : reqTeam === null ? 'Team Lobby' : `Team ${reqTeam}`}`,
          serverInfo: {
            addr: cleanAddr,
            rttMs: typeof srv?.ping === 'number' && srv.ping >= 0 ? srv.ping : undefined,
            players: srv?.players || '—',
          },
          progress: 6,
          stageLabel: 'Connecting to local Savage DRX bridge...',
          detail: `Preparing UDP S2Connect handshake for ${cleanAddr}`,
          activeStepId: 'relay',
        },
        {
          retryFn: () => this.connectToDrxServer(cleanAddr, { ...opts, launchRoom: true }),
        }
      );

      // Prepare waiters before dispatching connect_drx so fast responses are never missed
      const statusPromise = new Promise((resolve) => {
        const timer = setTimeout(() => {
          if (this._drxStatusWaiter) {
            this._drxStatusWaiter = null;
            resolve({ connected: false, addr: cleanAddr, message: `Connection timed out waiting for ${cleanAddr}` });
          }
        }, 12000);
        this._drxStatusWaiter = (st) => {
          clearTimeout(timer);
          resolve(st);
        };
      });
      const mapPushPromise = new Promise((resolve) => {
        this._drxMapWaiter = (mData) => resolve(mData);
      });

      (async () => {
        try {
          if (this.assetsReadyPromise) {
            await this.assetsReadyPromise.catch(() => null);
          }
          if (this._loadingToken !== myToken) return;

          const res = await this.mpClient.connectToDrxServer(cleanAddr, { ...opts, team: reqTeam, map: initialMapId });
          if (this._loadingToken !== myToken) return;
          const probeMsg = res?.message || `Probed ${cleanAddr}`;
          if (this.hud && typeof this.hud.appendConsoleLog === 'function') {
            this.hud.appendConsoleLog(`[DRX] ${probeMsg}`);
          }
          if (!res || !res.ok) {
            this.hud?.showLoadingError(res?.message || `Unable to reach local WebSocket bridge for ${cleanAddr}`, {
              stageLabel: 'Bridge Unavailable',
              errorStepId: 'relay',
              canRetry: true,
            });
            return;
          }

          this.hud?.updateLoadingScreen({
            activeStepId: 'handshake',
            progress: 18,
            stageLabel: `Handshaking with ${cleanAddr} (S2Connect 0xC2)...`,
            detail: probeMsg,
          });

          const st = await statusPromise;
          if (this._loadingToken !== myToken) return;
          if (!st || !st.connected) {
            this.hud?.showLoadingError(
              st?.message || `UDP handshake failed for ${cleanAddr}`,
              {
                stageLabel: 'Server Connection Failed',
                detail: 'The server may be offline, full, or unreachable on UDP.',
                errorStepId: 'handshake',
                canRetry: true,
              }
            );
            return;
          }

          let actualMapId = String(st.world || initialMapId || 'eden2').trim() || 'eden2';
          const actualServerName = String(st.info?.name || roomName)
            .replace(/\^clan\s+\d+\^/gi, '')
            .replace(/\^(?:\d{3}|[a-zA-Z])/g, '')
            .trim() || roomName;
          const rawMode = String(srv?.mode || 'RTS').toLowerCase();
          // Live external DRX servers (including Duel servers) MUST run in 'multiplayer' mode,
          // NEVER offline 1v1 bot 'duel' mode (which clamps player to a 16.5m ring & shows offline duel HUD!).
          const gameMode = 'multiplayer';
          const scriptMode = rawMode === 'instagib' ? 'instagib' : 'standard';

          this.hud?.updateLoadingScreen({
            title: `LOADING ${actualMapId.toUpperCase()}`,
            subtitle: `${actualServerName} (${cleanAddr})`,
            mapId: actualMapId,
            mapBadge: actualMapId.toUpperCase(),
            serverInfo: {
              addr: cleanAddr,
              rttMs: st.rttMs !== undefined ? st.rttMs : srv?.ping,
              players: Array.isArray(st.playerList) ? `${st.playerList.length} online` : (srv?.players || '—'),
            },
            activeStepId: 'map',
            progress: 48,
            stageLabel: `Downloading & parsing ${actualMapId}.s2z...`,
            detail: st.message || `Handshake accepted (${st.rttMs ?? '—'} ms)`,
          });

          // Wait for server-pushed drx_map (or fall back to /api/drx_map after brief grace window)
          let mapData = this._pendingDrxMapData && this._pendingDrxMapData.map === actualMapId
            ? this._pendingDrxMapData
            : null;
          if (!mapData) {
            mapData = await Promise.race([
              mapPushPromise,
              new Promise((resolve) => setTimeout(() => resolve(null), 1200)),
            ]);
          }
          if (this._loadingToken !== myToken) return;
          if ((!mapData || !mapData.ok) && typeof this.mpClient.fetchDrxMap === 'function') {
            const fallbackPromise = this.mpClient.fetchDrxMap(actualMapId, st.mapUrl);
            mapData = await Promise.race([mapPushPromise, fallbackPromise]);
          }
          if (this._loadingToken !== myToken) return;
          if (mapData && mapData.ok) {
            this._pendingDrxMapData = mapData;
            if (mapData.map) {
              actualMapId = String(mapData.map).trim() || actualMapId;
            }
          }

          this.hud?.updateLoadingScreen({
            activeStepId: 'terrain',
            progress: 78,
            stageLabel: `Compiling WebGL2 terrain for ${actualMapId}...`,
            detail: mapData?.ok
              ? `Loaded ${actualMapId}.s2z (${mapData.origGw || mapData.gw}x${mapData.origGh || mapData.gh} heightmap)`
              : `Using built-in Newerth terrain for ${actualMapId}`,
            mapImg: resolveBridgeAssetUrl(mapData?.overheadUrl || mapData?.terrainTex) || undefined,
          });
          await this._yieldUiFrame();
          if (this._loadingToken !== myToken) return;

          this.menuConfig.mapId = actualMapId;
          this.menuConfig.gameMode = gameMode;
          this.menuConfig.scriptMode = scriptMode;
          this.menuConfig.teamSize = 1;
          if (reqTeam === 0 || reqTeam === null) {
            // Official Silverback connect: enter Team 0 spectator vantage & open Team Lobby
            // so the user picks Team -> Unit -> Spawn instead of auto-spawning.
            this.menuConfig.role = 'spectator';
          } else if (this.menuConfig.role === 'spectator') {
            this.menuConfig.role = 'warrior';
          }
          this.mpClient.roomId = null;
          this.mpClient.roomInfo = null;

          this._loadingOwnedByCaller = true;
          try {
            await this.startNewMatch({ skipLoadingScreen: true });
          } finally {
            this._loadingOwnedByCaller = false;
          }
          if (this._loadingToken !== myToken) return;

          if (reqTeam === 0 || reqTeam === null) {
            this.setSpectatorMode(true, { skipDrxTeamCmd: reqTeam === null });
          } else if (this.uiState.spectatorMode || this.uiState.mode === 'spectator') {
            this.setSpectatorMode(false);
          }
          if (this.world) {
            this.world.drxRemoteActive = true;
            this.world.events = [];
            this.world.duelState = null;
            this.world.endgameDuel = null;
            this.world.drxLivePlayers = Array.isArray(st.playerList) ? st.playerList : [];
            this.world.drxServerTeam = reqTeam === 0 || reqTeam === null ? 0 : null;
            this.world._drxWarnedTeamBlocked = false;
            this.world.units = this.world.units.filter((u) => u === this.world.player || u.isWorker || u.isRemotePeer);
            if (this._pendingDrxMapData) {
              await this._applyDownloadedDrxMapToWorld(this._pendingDrxMapData);
            }
            if (this._loadingToken !== myToken) return;
            this.world.pushEvent(
              `[DRX] Live UDP connected to ${actualServerName} (${actualMapId})`,
              'ally'
            );
            this._syncInitialDrxRoleOnConnect();
          }

          // Wait briefly for initial SNET_FRAME world sync so the player enters a populated battlefield
          const alreadySynced = Boolean(
            this.mpClient.lastDrxSyncState?.synced ||
            (this.world?.buildings || []).some((b) => b.isRemoteBuilding)
          );
          if (!alreadySynced && !this.qaMode) {
            this.hud?.updateLoadingScreen({
              activeStepId: 'sync',
              progress: 90,
              stageLabel: 'Synchronizing live server entities & team roster...',
              detail: 'Waiting for initial SNET_FRAME world snapshot',
            });
            await new Promise((resolve) => {
              const timer = setTimeout(() => {
                this._drxSyncWaiter = null;
                resolve(null);
              }, 3200);
              this._drxSyncWaiter = (syncInfo) => {
                clearTimeout(timer);
                resolve(syncInfo);
              };
            });
          }
          if (this._loadingToken !== myToken) return;

          this.hud?.updateLoadingScreen({
            allDone: true,
            progress: 100,
            stageLabel: `Connected to ${actualServerName} — Entering ${actualMapId}!`,
            detail: 'Silverback 83 Hz live session synchronized',
          });
          this._finishLoadingSession(myToken);
          this._focusCanvas();
        } catch (err) {
          if (this._loadingToken !== myToken) return;
          this.hud?.showLoadingError(
            String(err?.message || 'Unexpected error while connecting to server.'),
            {
              stageLabel: 'Connection Error',
              canRetry: true,
            }
          );
        }
      })();
    }
    return { ok: true, addr: cleanAddr, message: `Connecting to Savage DRX server ${cleanAddr}...` };
  }

  _syncInitialDrxRoleOnConnect() {
    if (this._drxRemoteInitialSynced || !this.world || !this.world.drxRemoteActive || this.world.isNativeDemo) {
      return;
    }
    if (!this.mpClient || typeof this.mpClient.sendDrxCommand !== 'function') return;
    this._drxRemoteInitialSynced = true;
    // Official silverback.bin Client_Prep (0x75e9f) + game64.so SV_ClientConnect (0x1d9430):
    // Fresh clients start on Team 0 (STATUS_SPECTATE) and open Team Lobby so the player
    // explicitly picks a Team -> Unit -> Spawn rather than auto-spawning.
    if (this._drxExplicitTeam === null || this._drxExplicitTeam === undefined) {
      if (!this.qaMode && this.hud && typeof this.hud.openTeamLobby === 'function') {
        this._exitPointerLock();
        this.uiState.hoverAimActive = false;
        this.hud.openTeamLobby(this.world);
      }
      return;
    }
    const teamNum = this._drxExplicitTeam === 2 ? 2 : this._drxExplicitTeam === 1 ? 1 : 0;
    if (teamNum === 0 || this.uiState.spectatorMode || this.uiState.mode === 'spectator' || this.world.player?.isSpectator) {
      return;
    }
    if (this.uiState.mode === 'commander' || this.world.player?.inCommanderSeat) {
      this.mpClient.sendDrxCommand({ action: 'request_commander', team: teamNum });
      return;
    }
    const p = this.world.player;
    const faction = teamNum === 2 ? 'beast' : 'human';
    const def = p?.def || FACTIONS[faction]?.units?.[0];
    if (def) {
      const wepDef = p?.equippedWeapon || WEAPON_DEFS[def.defaultWeapon];
      this.world._drxLastDeployAt = this.world.time;
      this.world._drxAwaitingSpawnSnap = true;
      this.mpClient.sendDrxCommand({
        action: 'deploy',
        unitObjectKey: def.objectKey || `${faction}_${def.id}`,
        weaponObjectKey: wepDef?.objectKey || '',
        spawnId: -1,
      });
    }
  }

  _bindNativeDemoUI() {
    this._nativeDemoState = null;
    this._nativeDemoScrubbing = false;
    const openBtn = document.getElementById('open-demo-browser-btn');
    const modal = document.getElementById('demo-browser-modal');
    const closeBtn = document.getElementById('demo-browser-close');
    const refreshBtn = document.getElementById('demo-refresh-btn');
    const uploadBtn = document.getElementById('demo-upload-btn');
    const uploadInput = document.getElementById('demo-upload-input');
    const playPauseBtn = document.getElementById('native-demo-playpause');
    const scrubber = document.getElementById('native-demo-scrubber');
    const speedSel = document.getElementById('native-demo-speed');
    const nextDeathBtn = document.getElementById('native-demo-next-death');
    const shadowBtn = document.getElementById('native-demo-shadow-btn');
    const stopBtn = document.getElementById('native-demo-stop');
    this.demoShadowEnabled =
      typeof window !== 'undefined' &&
      typeof URLSearchParams === 'function' &&
      new URLSearchParams(window.location?.search || '').get('shadow') === '1';
    this.shadowWorld = null;
    this._shadowPrevPov = null;
    this._shadowPrevTime = null;
    this.shadowMetrics = { active: false, dxz: 0, dy: 0, dhp: 0, dstam: 0, rmseXz: 0, sqXzSum: 0, samples: 0 };

    if (openBtn) {
      openBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.openDemoBrowser();
      });
    }
    if (closeBtn && modal) {
      closeBtn.addEventListener('click', () => modal.classList.add('hidden'));
    }
    if (refreshBtn) {
      refreshBtn.addEventListener('click', () => this.refreshNativeDemoList());
    }
    if (uploadBtn && uploadInput) {
      uploadBtn.addEventListener('click', () => uploadInput.click());
      uploadInput.addEventListener('change', async () => {
        const file = uploadInput.files && uploadInput.files[0];
        uploadInput.value = '';
        if (!file) return;
        const stEl = document.getElementById('demo-browser-status');
        if (stEl) stEl.textContent = `Uploading ${file.name}...`;
        try {
          const buf = await file.arrayBuffer();
          const resp = await fetch('/api/demos/upload', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/octet-stream',
              'X-Demo-Filename': file.name,
            },
            body: buf,
          });
          const data = await resp.json();
          if (data && data.ok) {
            if (stEl) stEl.textContent = `Loaded ${data.filename} (${data.map}, ${data.engine})`;
            await this.refreshNativeDemoList();
          } else {
            if (stEl) stEl.textContent = (data && data.error) || 'Upload failed';
          }
        } catch (err) {
          if (stEl) stEl.textContent = `Upload error: ${err?.message || err}`;
        }
      });
    }
    if (playPauseBtn) {
      playPauseBtn.addEventListener('click', () => {
        if (!this._nativeDemoState || !this.mpClient) return;
        const act = this._nativeDemoState.paused ? 'resume' : 'pause';
        this.mpClient.controlNativeDemo({ action: act });
      });
    }
    if (scrubber) {
      scrubber.addEventListener('pointerdown', () => { this._nativeDemoScrubbing = true; });
      scrubber.addEventListener('pointerup', () => { this._nativeDemoScrubbing = false; });
      scrubber.addEventListener('change', () => {
        this._nativeDemoScrubbing = false;
        if (!this.mpClient) return;
        this.mpClient.controlNativeDemo({ action: 'seek', timeSec: Number(scrubber.value || 0) });
      });
    }
    if (speedSel) {
      speedSel.addEventListener('change', () => {
        if (!this.mpClient) return;
        this.mpClient.controlNativeDemo({ action: 'speed', speed: Number(speedSel.value || 1) });
      });
    }
    if (nextDeathBtn) {
      nextDeathBtn.addEventListener('click', () => {
        const st = this._nativeDemoState;
        if (!st || !Array.isArray(st.deathTimestamps) || st.deathTimestamps.length === 0 || !this.mpClient) return;
        const cur = Number(st.currentTime || 0);
        const nextD = st.deathTimestamps.find((d) => Number(d.time) > cur + 1.0) || st.deathTimestamps[0];
        const seekT = Math.max(0, Number(nextD.time) - 3.0);
        this.mpClient.controlNativeDemo({ action: 'seek', timeSec: seekT });
        if (this.world && Number.isFinite(Number(nextD.x)) && Number.isFinite(Number(nextD.z))) {
          const sx = Number(nextD.x);
          const sz = Number(nextD.z);
          this.uiState.specMode = 'freecam';
          this.uiState.specCamX = sx;
          this.uiState.specCamZ = sz + 14;
          this.uiState.specCamY = this.world.heightAt(sx, sz) + 12;
          this.uiState.specYaw = Math.PI;
          this.uiState.specPitch = -0.52;
          this.world.pushEvent(
            `[DEMO] Jumping to ${nextD.victim || 'Player'} death at ${this._fmtDemoTime(nextD.time)} (${nextD.typeName || ''})`,
            'ally'
          );
        }
      });
    }
    if (shadowBtn) {
      shadowBtn.addEventListener('click', () => {
        this.setDemoShadowMode(!this.demoShadowEnabled);
      });
    }
    if (stopBtn) {
      stopBtn.addEventListener('click', () => {
        this.setDemoShadowMode(false);
        this._returnToMainMenu();
      });
    }
  }

  setDemoShadowMode(enabled) {
    this.demoShadowEnabled = Boolean(enabled);
    const btn = document.getElementById('native-demo-shadow-btn');
    const deltaEl = document.getElementById('native-demo-shadow-delta');
    if (btn) btn.textContent = this.demoShadowEnabled ? 'Shadow: ON' : 'Shadow: OFF';
    if (deltaEl) {
      if (this.demoShadowEnabled) {
        deltaEl.classList.remove('hidden');
      } else {
        deltaEl.classList.add('hidden');
      }
    }
    if (!this.demoShadowEnabled) {
      this.shadowWorld = null;
      this._shadowPrevPov = null;
      this._shadowPrevTime = null;
      this.shadowMetrics = { active: false, dxz: 0, dy: 0, dhp: 0, dstam: 0, rmseXz: 0, sqXzSum: 0, samples: 0 };
      if (this.world) this.world.shadowGhostUnit = null;
    } else if (this.world) {
      this._shadowPrevPov = null;
      this._shadowPrevTime = null;
      this.shadowMetrics = { active: true, dxz: 0, dy: 0, dhp: 0, dstam: 0, rmseXz: 0, sqXzSum: 0, samples: 0 };
    }
    return this.demoShadowEnabled;
  }

  _stepDemoShadowWorld(snap) {
    if (!this.demoShadowEnabled || !this.world || !snap || !snap.pov) return;
    const pov = snap.pov;
    if (pov.isCommander || pov.isFreecam) {
      this.world.shadowGhostUnit = null;
      return;
    }
    const nowT = Number(snap.serverTime || 0);
    const msPerPt = PHYSICS_PARAMS.staminaMsPerPoint || 50;
    const sb2m = PHYSICS_PARAMS.sbToMeters || 0.05;
    const tName = String(pov.typeName || '').toLowerCase();
    const faction = tName.startsWith('beast_') || Number(pov.team || 1) === 2 ? 'beast' : 'human';
    let clsId = tName.replace(/^(human_|beast_|npc_)/, '');
    if (clsId === 'medic') clsId = faction === 'beast' ? 'summoner' : 'chaplain';
    const facDef = FACTIONS[faction] || FACTIONS.human;
    const uDef = facDef.units.find((u) => u.id === clsId) || facDef.units[0];

    const needInit =
      !this.shadowWorld ||
      Boolean(snap.seeked) ||
      this.shadowWorld.allyFaction !== faction ||
      !this._shadowPrevPov ||
      this._shadowPrevTime === null ||
      nowT < this._shadowPrevTime ||
      nowT - this._shadowPrevTime > 1.2 ||
      Math.hypot(Number(pov.x || 0) - Number(this._shadowPrevPov.x || 0), Number(pov.z || 0) - Number(this._shadowPrevPov.z || 0)) > 14.0;

    if (needInit) {
      const silentSfx = {
        lastFootstepSurface: 'earth',
        play() {},
        playAt() {},
        playUnitJump() { return {}; },
        playFootstep(s) { this.lastFootstepSurface = s || 'earth'; return this.lastFootstepSurface; },
      };
      const sw = new GameWorld({ mapId: this.world.mapDef?.id || 'eden2', faction, teamSize: 1 }, silentSfx);
      sw.autoCommander = false;
      if (this.world.mapDef) {
        sw.mapDef = this.world.mapDef;
        sw.worldHalf = this.world.worldHalf || sw.worldHalf;
        sw.props = this.world.props || [];
      }
      const sp = sw.player;
      if (sp) {
        sp.classId = uDef.id;
        sp.def = uDef;
        sp.meshKey = uDef.meshKey || uDef.id;
        sp.rigKey = uDef.rigKey || uDef.meshKey || uDef.id;
        sp.speed = uDef.speed || 7.35;
        sp.maxStamina = uDef.maxStamina || 100;
        sp.dead = false;
        sp.inCommanderSeat = false;
        sp.x = Number(pov.x || 0);
        sp.z = Number(pov.z || 0);
        const gy = sw.heightAt(sp.x, sp.z);
        sp.y = Number.isFinite(Number(pov.y)) ? Math.max(gy, Number(pov.y)) : gy;
        sp.onGround = sp.y - gy <= 0.25;
        sp.yaw = Number(pov.yaw || 0);
        sp.pitch = Number(pov.pitch || 0);
        sp.maxHp = Math.max(uDef.hp || 250, Number(pov.maxHp || 250));
        sp.hp = Math.max(1, Math.min(sp.maxHp, Number(pov.hp || sp.maxHp)));
        sp.stamina = Number(pov.stamina || 0) > 0 ? Math.min(sp.maxStamina, Number(pov.stamina) / msPerPt) : sp.maxStamina;
      }
      this.shadowWorld = sw;
      this._shadowPrevPov = { ...pov };
      this._shadowPrevTime = nowT;
      this.shadowMetrics = { active: true, dxz: 0, dy: 0, dhp: 0, dstam: 0, rmseXz: 0, sqXzSum: 0, samples: 0 };
      this.world.shadowGhostUnit = sw.player || null;
      return;
    }

    const sw = this.shadowWorld;
    const sp = sw.player;
    if (!sp) return;
    if (sp.classId !== uDef.id) {
      sp.classId = uDef.id;
      sp.def = uDef;
      sp.meshKey = uDef.meshKey || uDef.id;
      sp.rigKey = uDef.rigKey || uDef.meshKey || uDef.id;
      sp.speed = uDef.speed || 7.35;
      sp.maxStamina = uDef.maxStamina || 100;
    }

    const dtTotal = Math.max(1 / 83, Math.min(0.4, nowT - this._shadowPrevTime));
    const prev = this._shadowPrevPov;
    const yaw = Number(pov.yaw || 0);
    const pitch = Number(pov.pitch || 0);
    const hasVel = Math.abs(Number(pov.vel_x || 0)) + Math.abs(Number(pov.vel_y || 0)) > 0.01;
    const vxM = hasVel ? Number(pov.vel_x || 0) * sb2m : (Number(pov.x || 0) - Number(prev.x || 0)) / dtTotal;
    const vzM = hasVel ? -Number(pov.vel_y || 0) * sb2m : (Number(pov.z || 0) - Number(prev.z || 0)) / dtTotal;
    const vyM = hasVel ? Number(pov.vel_z || 0) * sb2m : (Number(pov.y || 0) - Number(prev.y || 0)) / dtTotal;
    const sinY = Math.sin(yaw);
    const cosY = Math.cos(yaw);
    const fwdMps = vxM * sinY + vzM * cosY;
    const strafeMps = -vxM * cosY + vzM * sinY;
    const fwd = Math.abs(fwdMps) > 1.15 ? (fwdMps > 0 ? 1 : -1) : 0;
    const strafe = Math.abs(strafeMps) > 1.15 ? (strafeMps > 0 ? 1 : -1) : 0;
    const anim = Number(pov.anim || 0);
    const prevAnim = Number(prev.anim || 0);
    const dStam = Number(pov.stamina || 0) - Number(prev.stamina || 0);
    const inAir = (anim >= 30 && anim <= 44) || vyM > 2.8;
    const prevInAir = prevAnim >= 30 && prevAnim <= 44;
    const wx = sinY * fwd - cosY * strafe;
    const wz = cosY * fwd + sinY * strafe;
    const wlen = Math.hypot(wx, wz);

    sp.yaw = yaw;
    sp.pitch = pitch;
    sp.blocking = Boolean(faction === 'human' && !sp.def?.isSiege && (anim === 17 || Number(pov.anim2 || 0) === 17));
    if (inAir && !prevInAir) {
      if (faction === 'beast' && dStam <= -1000) {
        sw.triggerLeap(sp, wlen > 0.01 ? wx / wlen : sinY, wlen > 0.01 ? wz / wlen : cosY);
      } else {
        sw.triggerUnitJump(sp, wlen > 0.01 ? wx / wlen : 0, wlen > 0.01 ? wz / wlen : 0);
      }
    }
    if (anim >= 48 && anim <= 70 && anim !== prevAnim) {
      sw.swingMelee(sp, { timed: true });
    }

    const sprint = Boolean(fwd > 0 && ((anim >= 26 && anim <= 29) || (dStam / dtTotal < -850 && dStam > -450)));
    const fixedDt = 1 / 83;
    const steps = Math.max(1, Math.round(dtTotal / fixedDt));
    const stepDt = dtTotal / steps;
    for (let i = 0; i < steps; i++) {
      if (wlen > 0.01 && !sp.blocking) {
        const nx = wx / wlen;
        const nz = wz / wlen;
        sp.moveDirX = nx;
        sp.moveDirZ = nz;
        sp.isMoving = true;
        sp.sprinting = Boolean(sprint && sp.onGround && !sp.sprintExhausted && sp.stamina > 0.5 && !sp.def?.isSiege);
        let mult = 1.0;
        if (fwd < 0) mult *= PHYSICS_PARAMS.p_backwardsSpeed;
        else if (fwd === 0 && strafe !== 0) mult *= PHYSICS_PARAMS.p_strafeSpeed;
        else if (sp.sprinting) mult *= PHYSICS_PARAMS.p_sprintSpeed;
        if (sp.activeSwing || sp.meleeCooldown > 0.08) mult *= PHYSICS_PARAMS.p_attackingSpeed;
        const effSpeed = (sp.speed || 7.35) * mult;
        if (typeof sw.applyPlayerLocomotionStep === 'function') {
          sw.applyPlayerLocomotionStep(sp, nx, nz, effSpeed, stepDt);
        } else if (sp.onGround || Math.hypot(sp.leapVx || 0, sp.leapVz || 0) < 0.25) {
          sw.moveEntityWithCollisionAndSlope(sp, nx * effSpeed * stepDt, nz * effSpeed * stepDt, stepDt);
        }
      } else {
        sp.isMoving = false;
        sp.sprinting = false;
      }
      sw.update(stepDt);
    }

    const dxz = Math.hypot(sp.x - Number(pov.x || 0), sp.z - Number(pov.z || 0));
    const dy = Math.abs(sp.y - Number(pov.y || 0));
    const dhp = Math.abs(Math.round(sp.hp) - Math.round(Number(pov.hp || 0)));
    const dstam = Math.abs(Math.round(sp.stamina) - Math.round(Number(pov.stamina || 0) / msPerPt));
    const m = this.shadowMetrics;
    m.active = true;
    m.dxz = Number(dxz.toFixed(2));
    m.dy = Number(dy.toFixed(2));
    m.dhp = dhp;
    m.dstam = dstam;
    m.samples += 1;
    m.sqXzSum += dxz * dxz;
    m.rmseXz = Number(Math.sqrt(m.sqXzSum / m.samples).toFixed(2));

    this.world.shadowGhostUnit = sp;
    const deltaEl = document.getElementById('native-demo-shadow-delta');
    if (deltaEl) {
      deltaEl.textContent = `ΔXZ ${m.dxz.toFixed(2)}m (RMSE ${m.rmseXz.toFixed(2)}m) · ΔY ${m.dy.toFixed(2)}m · ΔHP ${m.dhp} · ΔStam ${m.dstam}`;
    }
    this._shadowPrevPov = { ...pov };
    this._shadowPrevTime = nowT;
  }

  _fmtDemoTime(sec) {
    const s = Math.max(0, Math.floor(Number(sec || 0)));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  }

  async openDemoBrowser() {
    const modal = document.getElementById('demo-browser-modal');
    if (modal) modal.classList.remove('hidden');
    await this.refreshNativeDemoList();
  }

  async refreshNativeDemoList() {
    const listEl = document.getElementById('demo-browser-list');
    const stEl = document.getElementById('demo-browser-status');
    if (!listEl) return;
    if (stEl) stEl.textContent = 'Scanning demos/...';
    try {
      const resp = await fetch('/api/demos', { cache: 'no-store' });
      const data = await resp.json();
      const demos = Array.isArray(data?.demos) ? data.demos : [];
      listEl.replaceChildren();
      if (demos.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'demo-item-meta';
        empty.textContent = 'No .demo files found in demos/. Click "Load Local .demo File..." to add one.';
        listEl.appendChild(empty);
      } else {
        for (const d of demos) {
          const row = document.createElement('div');
          row.className = 'demo-item-row';
          const info = document.createElement('div');
          info.className = 'demo-item-info';
          const nameEl = document.createElement('div');
          nameEl.className = 'demo-item-name';
          nameEl.textContent = d.filename;
          const metaEl = document.createElement('div');
          metaEl.className = 'demo-item-meta';
          const kb = Math.round((Number(d.size || 0) / 1024));
          metaEl.textContent = `Map: ${d.map || 'eden2'} • ${d.engine || 'Silverback XR'} • ${kb >= 1024 ? (kb / 1024).toFixed(1) + ' MB' : kb + ' KB'}${d.serverName ? ' • ' + d.serverName : ''}`;
          info.appendChild(nameEl);
          info.appendChild(metaEl);
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'savage-wood-btn';
          btn.textContent = 'WATCH';
          btn.addEventListener('click', () => this.startNativeDemo(d.filename));
          row.appendChild(info);
          row.appendChild(btn);
          listEl.appendChild(row);
        }
      }
      if (stEl) stEl.textContent = `${demos.length} native .demo file${demos.length === 1 ? '' : 's'} ready`;
    } catch (err) {
      if (stEl) stEl.textContent = `Error loading demo list: ${err?.message || err}`;
    }
  }

  isHdNomadBlockedByMode() {
    if (this.qaMode) return true;
    if (typeof globalThis !== 'undefined' && (globalThis.__SAVAGE_FAST_TEST || globalThis.__SAVAGE_TRAINING_MODE)) {
      return true;
    }
    if (this.uiState?.nativeDemoActive || this._nativeDemoState) return true;
    if (this.world?.isNativeDemo || this.world?.demoPlaying) return true;
    const wMode = String(this.world?.gameMode || '').toLowerCase();
    const mMode = String(this.menuConfig?.gameMode || '').toLowerCase();
    if (wMode === 'tutorial' || wMode === 'training' || mMode === 'tutorial' || mMode === 'training') {
      return true;
    }
    if (this.world?.tutorialState?.active) return true;
    if (typeof document !== 'undefined' && document.body?.classList?.contains('demo-replay-mode')) {
      return true;
    }
    if (typeof window !== 'undefined' && window.location?.search) {
      const sp = new URLSearchParams(window.location.search);
      if (sp.has('demo') || sp.has('replay') || sp.has('train') || sp.has('training') || sp.has('parity')) {
        return true;
      }
    }
    return false;
  }

  _syncHdNomadMode() {
    if (!this.renderer || typeof this.renderer.setHdNomadEnabled !== 'function') return;
    const enabled = Boolean(this.settings?.hdNomadModel) && !this.isHdNomadBlockedByMode();
    this.renderer.setHdNomadEnabled(enabled);
  }

  async startNativeDemo(filename) {
    const clean = String(filename || '').trim();
    if (!clean || !this.mpClient) return false;
    if (this.renderer && typeof this.renderer.setHdNomadEnabled === 'function') {
      this.renderer.setHdNomadEnabled(false);
    }
    const modal = document.getElementById('demo-browser-modal');
    if (modal) modal.classList.add('hidden');

    const myToken = this._beginLoadingSession(
      'demo',
      {
        title: `LOADING REPLAY: ${clean}`,
        subtitle: 'Native Silverback s2demo Replay Stream',
        mapId: 'eden2',
        mapBadge: 'REPLAY',
        mapMeta: 'Decoding Silverback packet timeline & .s2z map',
        progress: 10,
        stageLabel: `Opening native replay stream for ${clean}...`,
        detail: 'Connecting to local Savage DRX bridge',
        activeStepId: 'stream',
      },
      {
        retryFn: () => this.startNativeDemo(clean),
      }
    );

    let gotMap = false;
    let gotState = false;
    let doneDemo = false;
    const finishIfReady = () => {
      if (doneDemo || this._loadingToken !== myToken) return;
      if (gotState && gotMap) {
        doneDemo = true;
        this._demoLoadWaiter = null;
        this.hud?.updateLoadingScreen({
          allDone: true,
          progress: 100,
          stageLabel: `Replay ${clean} ready!`,
          detail: 'Synchronized with Silverback POV camera',
        });
        this._finishLoadingSession(myToken);
      }
    };
    let stateGraceTimer = null;
    this._demoLoadWaiter = {
      markMapReady: () => {
        gotMap = true;
        finishIfReady();
      },
      markStateReady: (st) => {
        gotState = true;
        if (st && st.map) {
          this.hud?.updateLoadingScreen({
            mapId: st.map,
            mapBadge: String(st.map).toUpperCase(),
            activeStepId: 'world',
            progress: gotMap ? 96 : 86,
            stageLabel: `Syncing POV on ${st.map}...`,
          });
        }
        finishIfReady();
        if (!doneDemo && !stateGraceTimer) {
          stateGraceTimer = setTimeout(() => {
            gotMap = true;
            finishIfReady();
          }, 1800);
        }
      },
      reject: () => {
        doneDemo = true;
        if (stateGraceTimer) clearTimeout(stateGraceTimer);
      },
      cancel: () => {
        doneDemo = true;
        if (stateGraceTimer) clearTimeout(stateGraceTimer);
      },
    };

    this._loadingOwnedByCaller = true;
    try {
      await this.startNewMatch({ isNativeDemo: true });
    } finally {
      this._loadingOwnedByCaller = false;
    }
    if (this._loadingToken !== myToken) return false;
    if (this.uiState) {
      this.uiState.nativeDemoActive = true;
      this.uiState.demoCurrentTime = 0;
    }
    this.setSpectatorMode(true);
    if (this.world) {
      this.world.drxRemoteActive = true;
      this.world.isNativeDemo = true;
      if (this.world.player) {
        this.world.player.isSpectator = true;
        this.world.player.inCommanderSeat = true;
        this.world.player.dead = false;
      }
      this.world.units = this.world.units.filter((u) => u.isRemotePeer);
      this.world.pushEvent(`[DEMO] Decoding & loading native replay: ${clean}...`, 'ally');
    }
    document.body.classList.add('demo-replay-mode');
    const bar = document.getElementById('native-demo-bar');
    if (bar) bar.classList.remove('hidden');
    const titleEl = document.getElementById('native-demo-title');
    if (titleEl) titleEl.textContent = `LOADING ${clean}...`;
    const started = await this.mpClient.playNativeDemo(clean);
    if (!started && this._loadingToken === myToken) {
      this.hud?.showLoadingError(`Unable to start native replay ${clean}.`, {
        stageLabel: 'Replay Bridge Unavailable',
        errorStepId: 'stream',
        canRetry: true,
      });
    }
    return started;
  }

  _handleNativeDemoState(st) {
    if (!st || typeof st !== 'object') return;
    this._nativeDemoState = st;
    if (this._demoLoadWaiter) {
      this._demoLoadWaiter.markStateReady(st);
    }
    if (this.world) {
      this.world.isNativeDemo = true;
      this.world.drxDemoEngine = st.engine || '';
      this.world.demoPaused = Boolean(st.paused);
      if (st.allyTeam === 1 || st.allyTeam === 2) {
        this.world.setDrxDemoAllyTeam(st.allyTeam);
      }
    }
    if (this.uiState) {
      this.uiState.nativeDemoActive = true;
      this.uiState.demoCurrentTime = Number(st.currentTime) || 0;
    }
    document.body.classList.add('demo-replay-mode');
    const bar = document.getElementById('native-demo-bar');
    if (bar) bar.classList.remove('hidden');
    // Hide the live-match Spectator Join-Team banner during native demo playback so it doesn't overlap the replay bar
    const specBanner = document.getElementById('spectator-banner');
    if (specBanner) specBanner.classList.add('hidden');
    // Auto-follow the demo recorder POV player (or exact spectated chaseIndex when dead, matching silverback.bin demoplay)
    this._syncNativeDemoPovCamera();
    const titleEl = document.getElementById('native-demo-title');
    if (titleEl) {
      const deaths = Array.isArray(st.deathTimestamps) ? st.deathTimestamps.length : 0;
      titleEl.textContent = `REPLAY: ${st.filename} (${st.map} • ${st.engine}${deaths ? ' • ' + deaths + ' deaths' : ''})`;
    }
    const timeEl = document.getElementById('native-demo-time');
    if (timeEl) {
      timeEl.textContent = `${this._fmtDemoTime(st.currentTime)} / ${this._fmtDemoTime(st.duration)}`;
    }
    const playPauseBtn = document.getElementById('native-demo-playpause');
    if (playPauseBtn) {
      playPauseBtn.textContent = st.paused ? 'Play' : 'Pause';
    }
    const scrubber = document.getElementById('native-demo-scrubber');
    if (scrubber && !this._nativeDemoScrubbing) {
      scrubber.max = String(Math.max(1, Number(st.duration || 0)));
      scrubber.value = String(Number(st.currentTime || 0));
    }
    const speedSel = document.getElementById('native-demo-speed');
    if (speedSel && st.speed) {
      speedSel.value = String(st.speed);
    }
  }

  _syncNativeDemoPovCamera() {
    if (!this.world || !this._nativeDemoState || this._demoUserFreecam) return;
    const drxPov = this.world.drxPov;
    const recNum = Number(this._nativeDemoState.clientNum);
    const units = this.world.units || [];
    let pov = null;
    const pHp = drxPov ? drxPov.hp : null;
    const px = drxPov ? Number(drxPov.x) : NaN;
    const pz = drxPov ? Number(drxPov.z) : NaN;
    const py = drxPov ? Number(drxPov.y ?? (Number.isFinite(px) && Number.isFinite(pz) ? this.world.heightAt(px, pz) : 0)) : 0;

    // -1. Commander seat in native demo (ps1_96 === 3 or active team commander)
    if (drxPov && drxPov.isCommander && Number.isFinite(px) && Number.isFinite(pz)) {
      this.uiState.mode = 'commander';
      this.uiState.spectatorMode = false;
      this.uiState.specTargetUnit = null;
      this.uiState.rtsCamX = px;
      this.uiState.rtsCamZ = pz;
      this.uiState.rtsZoom = 34;
      return;
    } else if (this.uiState.mode === 'commander') {
      this.uiState.mode = 'spectator';
      this.uiState.spectatorMode = true;
    }

    // 0. Explicit free-camera spectator (no attached unit): smooth 60-120Hz interpolation between ~15Hz demo snapshots!
    const pushDemoFreecamPose = (tx, ty, tz, tyaw, tpitch) => {
      const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const prev = this._demoSpecInterp;
      const curX = Number.isFinite(this.uiState.specCamX) ? this.uiState.specCamX : tx;
      const curY = Number.isFinite(this.uiState.specCamY) ? this.uiState.specCamY : ty;
      const curZ = Number.isFinite(this.uiState.specCamZ) ? this.uiState.specCamZ : tz;
      const curYaw = Number.isFinite(this.uiState.specYaw) ? this.uiState.specYaw : tyaw;
      const curPitch = Number.isFinite(this.uiState.specPitch) ? this.uiState.specPitch : tpitch;
      const jumpDist = Math.hypot(tx - curX, ty - curY, tz - curZ);
      const isCut = !prev || this._nativeDemoLastSeeked || jumpDist > 24.0;
      const elapsedMs = prev ? clamp(nowMs - prev.snapAtMs, 24, 180) : 67;
      const smoothDurMs = prev ? prev.snapDurMs * 0.72 + elapsedMs * 0.28 : 67;
      this._nativeDemoLastSeeked = false;
      if (isCut) {
        this._demoSpecInterp = {
          prevX: tx, prevY: ty, prevZ: tz, prevYaw: tyaw, prevPitch: tpitch,
          targetX: tx, targetY: ty, targetZ: tz, targetYaw: tyaw, targetPitch: tpitch,
          snapAtMs: nowMs, snapDurMs: 67,
        };
        this.uiState.specCamX = tx;
        this.uiState.specCamY = ty;
        this.uiState.specCamZ = tz;
        this.uiState.specYaw = tyaw;
        this.uiState.specPitch = tpitch;
      } else {
        this._demoSpecInterp = {
          prevX: curX, prevY: curY, prevZ: curZ, prevYaw: curYaw, prevPitch: curPitch,
          targetX: tx, targetY: ty, targetZ: tz, targetYaw: tyaw, targetPitch: tpitch,
          snapAtMs: nowMs, snapDurMs: clamp(smoothDurMs * 1.12, 42, 185),
        };
      }
    };

    if (drxPov && drxPov.isFreecam && Number.isFinite(px) && Number.isFinite(pz)) {
      this.uiState.specMode = 'freecam';
      this.uiState.specTargetUnit = null;
      const tyaw = Number.isFinite(Number(drxPov.yaw)) ? Number(drxPov.yaw) : (this.uiState.specYaw || 0);
      const tpitch = Number.isFinite(Number(drxPov.pitch)) ? Number(drxPov.pitch) : (this.uiState.specPitch || 0);
      pushDemoFreecamPose(px, py + 1.65, pz, tyaw, tpitch);
      return;
    }

    // 1. Primary: match explicit followClientNum (spectating another alive unit) or PLAYER_STATE1 3D position
    if (drxPov && typeof drxPov.followClientNum === 'number') {
      pov = units.find((u) => u && u !== this.world.player && u.drxEntId === drxPov.followClientNum && !u.dead) || null;
    }
    if (!pov && drxPov && Number.isFinite(px) && Number.isFinite(pz)) {
      let bestScore = Infinity;
      for (const u of units) {
        if (!u || u === this.world.player || !u.isRemotePeer || u.dead || u.hp <= 0) continue;
        const d2 = Math.hypot((u.x || 0) - px, (u.z || 0) - pz);
        const dy = Math.abs((u.y || 0) - py);
        if (d2 >= 4.5 || dy >= 6.0) continue;
        const hpDiff = typeof pHp === 'number' ? Math.abs((u.hp || 0) - pHp) : 999;
        const score = d2 + (u.isWorker ? 3.5 : 0) + (hpDiff < 25 ? -1.5 : 0);
        if (score < bestScore) {
          bestScore = score;
          pov = u;
        }
      }
    }
    // 2. Fallback: recorder clientNum when alive
    if (!pov && (pHp === null || pHp > 0) && Number.isFinite(recNum)) {
      pov = units.find((u) => u && u !== this.world.player && u.drxEntId === recNum && !u.dead);
    }
    // 3. Overhead / Free-Spectator camera (commander/spectator freecam high above terrain or hp === 0 with no unit)
    if (!pov && drxPov && Number.isFinite(px) && Number.isFinite(pz)) {
      const gH = this.world.heightAt(px, pz);
      if (pHp === 0 || Math.abs(py - gH) > 2.5) {
        this.uiState.specMode = 'freecam';
        this.uiState.specTargetUnit = null;
        const tyaw = Number.isFinite(Number(drxPov.yaw)) ? Number(drxPov.yaw) : (this.uiState.specYaw || 0);
        const tpitch = Number.isFinite(Number(drxPov.pitch)) ? Number(drxPov.pitch) : (this.uiState.specPitch || 0);
        pushDemoFreecamPose(px, py + (Math.abs(py - gH) > 2.5 ? 0.6 : 1.6), pz, tyaw, tpitch);
        return;
      }
    }
    // 4. Last fallback: first non-worker live player
    if (!pov) {
      pov =
        units.find((u) => u && u !== this.world.player && u.isRemotePeer && !u.isWorker && !u.dead) ||
        units.find((u) => u && u !== this.world.player && u.isRemotePeer && !u.dead);
    }
    if (pov) {
      this.uiState.specMode = 'follow';
      this.uiState.specTargetUnit = pov;
      this.uiState.specFollowDist = 3.8;
    } else if (!drxPov) {
      // 5. Scene-focus fallback for spectator demos lacking PLAYER_STATE1 & player entities (frame bases/units)
      const anchor = (this.world.buildings || []).find((b) => b && b.hp > 0) || (this.world.npcs || [])[0];
      if (anchor && Number.isFinite(anchor.x) && Number.isFinite(anchor.z)) {
        this.uiState.specMode = 'freecam';
        this.uiState.specTargetUnit = null;
        this.uiState.specCamX = anchor.x - 16;
        this.uiState.specCamY = (anchor.y || this.world.heightAt(anchor.x, anchor.z)) + 16;
        this.uiState.specCamZ = anchor.z + 16;
        this.uiState.specYaw = Math.PI * 0.75;
        this.uiState.specPitch = -0.45;
      }
    }
  }

  _toggleOptionsModal(forceState = undefined) {
    if (this.hud && typeof this.hud.toggleOptionsModal === 'function') {
      this.hud.toggleOptionsModal(forceState, this.settings);
      return;
    }
    const modal = document.getElementById('options-modal');
    if (!modal) return;
    const nextOpen =
      typeof forceState === 'boolean' ? forceState : modal.classList.contains('hidden');
    modal.classList.toggle('hidden', !nextOpen);
  }

  _toggleScoreboardModal(forceState = undefined) {
    if (this.hud && typeof this.hud.toggleScoreboard === 'function') {
      this.hud.toggleScoreboard(forceState, this.world);
      return;
    }
    const modal = document.getElementById('scoreboard-modal');
    if (!modal) return;
    const nextOpen =
      typeof forceState === 'boolean' ? forceState : modal.classList.contains('hidden');
    modal.classList.toggle('hidden', !nextOpen);
    if (nextOpen && this.hud && typeof this.hud.renderScoreboard === 'function') {
      this.hud.renderScoreboard(this.world);
    }
  }

  _toggleVoiceCalloutMenu(forceState = undefined) {
    if (this.hud && typeof this.hud.toggleVoiceMenu === 'function') {
      this.hud.toggleVoiceMenu(forceState);
      return;
    }
    const menu = document.getElementById('voice-callout-menu');
    if (!menu) return;
    const nextOpen =
      typeof forceState === 'boolean' ? forceState : menu.classList.contains('hidden');
    menu.classList.toggle('hidden', !nextOpen);
  }

  _toggleConsoleModal(forceState = undefined) {
    if (this.hud && typeof this.hud.toggleConsoleModal === 'function') {
      this.hud.toggleConsoleModal(forceState);
      return;
    }
    const modal = document.getElementById('console-modal');
    if (!modal) return;
    const nextOpen =
      typeof forceState === 'boolean' ? forceState : modal.classList.contains('hidden');
    modal.classList.toggle('hidden', !nextOpen);
  }

  execConsoleCommand(rawCmd = '') {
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

      if (cmd === 'set' || cmd === 'createvar') {
        const cvar = arg1;
        if (cvar === 'cl_alwaysThirdPerson') {
          const on = arg2 === '1' || arg2.toLowerCase() === 'true';
          this.applySettings({ cameraMode: on ? 'thirdperson' : 'auto' });
          outLines.push(`cl_alwaysThirdPerson set to ${on ? 1 : 0}`);
          continue;
        }
        if (cvar === 'gfx_fov' || cvar === 'fov') {
          const fv = clamp(Number(arg2) || 74, 65, 105);
          this.applySettings({ fov: fv });
          outLines.push(`${cvar} set to ${fv}`);
          continue;
        }
        const valNum = Number(arg2);
        if (
          cvar &&
          Object.prototype.hasOwnProperty.call(PHYSICS_PARAMS, cvar) &&
          Number.isFinite(valNum)
        ) {
          PHYSICS_PARAMS[cvar] = valNum;
          outLines.push(`${cvar} set to ${valNum}`);
          continue;
        }
      }

      if (cmd === 'tod') {
        const preset = TOD_PRESETS[arg1.toLowerCase()] ? arg1.toLowerCase() : 'noon';
        this.applySettings({ todPreset: preset });
        outLines.push(
          `Time-of-Day (.tod) preset set to ${preset} (${TOD_PRESETS[preset].todFile})`
        );
        continue;
      }

      if (cmd === 'connect' && arg1) {
        const res = this.connectToDrxServer(arg1, { launchRoom: true });
        outLines.push(res?.message || `Connecting to Savage DRX server ${arg1}...`);
        continue;
      }

      if (cmd === 'map' && arg1) {
        const reqMap = arg1.toLowerCase();
        const canonical = reqMap === 'crimson' ? 'xr_skirmish' : reqMap;
        if (MAPS[canonical]) {
          this.menuConfig.mapId = canonical;
          this.startNewMatch();
          outLines.push(`Loading map ${canonical} (${MAPS[canonical].name || canonical})...`);
        } else {
          outLines.push(`Unknown map "${arg1}". Try: eden2, xr_skirmish, crossroads, xr_duel_show`);
        }
        continue;
      }

      if (cmd === 'team') {
        const teamNum = parseInt(arg1, 10);
        if (!isNaN(teamNum) && teamNum >= 0 && teamNum <= 2) {
          this.setTeam(teamNum);
          outLines.push(`Switched to team ${teamNum} (${teamNum === 0 ? 'Spectator' : teamNum === 1 ? 'Legion / Human' : 'Horde / Beast'})`);
        } else {
          outLines.push('Usage: team <0|1|2> (0=Spectator, 1=Legion, 2=Horde)');
        }
        continue;
      }

      if (cmd === 'say' || cmd === 'say_team' || cmd === 'chat') {
        const chatText = stmt.substring(stmt.indexOf(' ') + 1).trim();
        if (chatText) {
          let sentToDrx = false;
          if (this.mpClient && typeof this.mpClient.sendDrxChat === 'function') {
            const prefix = cmd === 'say_team' ? '/team ' : '';
            sentToDrx = Boolean(this.mpClient.sendDrxChat(prefix + chatText) && this.world?.drxRemoteActive);
          }
          if (!sentToDrx) {
            if (this.world) this.world.pushEvent(`[CHAT] You: ${chatText}`, 'chat');
            outLines.push(`[CHAT] You: ${chatText}`);
          }
        }
        continue;
      }

      if (cmd === 'spectate' || cmd === 'spec') {
        this.setSpectatorMode(!this.uiState.spectatorMode);
        outLines.push(`Spectator mode: ${this.uiState.spectatorMode ? 'ENABLED' : 'DISABLED'}`);
        continue;
      }

      if (cmd === 'spec_freecam') {
        this.toggleSpecFreecam();
        outLines.push(`Spectator Freecam: ${this.uiState.specMode}`);
        continue;
      }

      if (cmd === 'spec_next') {
        this.cycleSpectateTarget(1);
        outLines.push(`Spectating: ${this.uiState.specTargetUnit ? this.uiState.specTargetUnit.remoteName || this.uiState.specTargetUnit.name || 'Unit' : 'Freecam'}`);
        continue;
      }

      if (cmd === 'spec_prev') {
        this.cycleSpectateTarget(-1);
        outLines.push(`Spectating: ${this.uiState.specTargetUnit ? this.uiState.specTargetUnit.remoteName || this.uiState.specTargetUnit.name || 'Unit' : 'Freecam'}`);
        continue;
      }

      if (cmd === 'benchmark') {
        const bRes = this.runBenchmarkMode(arg1 || 'fps');
        outLines.push(bRes.summary);
        continue;
      }

      if (cmd === 'bind') {
        const action = arg1;
        const keyCode = arg2 || 'Space';
        if (action) {
          this.rebindKey(action, keyCode);
          outLines.push(`Bound ${action} to ${keyCode}`);
        }
        continue;
      }

      if (cmd === 'record') {
        const r = this.startDemoRecording();
        outLines.push(`Started s2demo recording (${r.header}, ${r.frameCount} frames)`);
        continue;
      }

      if (cmd === 'stoprecord') {
        const r = this.stopDemoRecording();
        outLines.push(`Stopped s2demo recording (${r.frameCount} frames captured)`);
        continue;
      }

      if (cmd === 'playdemo') {
        const r = this.playRecordedDemo();
        outLines.push(`Playing s2demo (${r.header}, ${r.frameCount} frames)`);
        continue;
      }

      if (cmd === 'codex') {
        outLines.push(
          `Savage DRX Codex: 14,193 Archive Files | 64 Extensions | 34 .s2z Archives (${ARCHIVE_CODEX.archives.length} groups, ${ARCHIVE_CODEX.objects.length} object families, ${ARCHIVE_CODEX.states.length} state families) | 7 Script Modes (standard, instagib, samurai, deathmatch, footy, tag, elementary)`
        );
        continue;
      }

      if (cmd === 'exec') {
        const cfgName = arg1.toLowerCase();
        if (cfgName.includes('dusk')) {
          this.applySettings({ todPreset: 'dusk' });
        } else if (cfgName.includes('night')) {
          this.applySettings({ todPreset: 'night' });
        } else if (cfgName.includes('instagib')) {
          this.menuConfig.scriptMode = 'instagib';
        } else if (cfgName.includes('samurai')) {
          this.menuConfig.scriptMode = 'samurai';
        } else if (cfgName.includes('dm') || cfgName.includes('deathmatch')) {
          this.menuConfig.scriptMode = 'deathmatch';
        } else if (cfgName.includes('footy')) {
          this.menuConfig.scriptMode = 'footy';
        } else if (cfgName.includes('tag')) {
          this.menuConfig.scriptMode = 'tag';
        } else if (cfgName.includes('elementary')) {
          this.menuConfig.scriptMode = 'elementary';
        }
      }

      if (this.world && typeof this.world.execCfgCommand === 'function') {
        const wRes = this.world.execCfgCommand(stmt);
        if (wRes) outLines.push(wRes);
        if (this.renderer && this.world.todPreset && this.world.todPreset !== this.renderer.todPreset) {
          this.renderer.applyTodPreset(this.world.todPreset, this.world.mapDef);
        }
      } else if (cmd === 'cvarlist') {
        outLines.push(
          `p_speed=${PHYSICS_PARAMS.p_speed} p_gravity=${PHYSICS_PARAMS.p_gravity} p_jumpheight=${PHYSICS_PARAMS.p_jumpheight} cl_alwaysThirdPerson=${this.settings.cameraMode === 'thirdperson' ? 1 : 0} gfx_fov=${this.settings.fov}`
        );
      } else if (cmd === 'help') {
        outLines.push(
          'Silverback Commands: help, cvarlist, set <cvar> <val>, exec <cfg>, give gold <amt>, give exp <amt>, levelup, heal, god, tod <preset>, scriptmode <mode>, tutorial <track>, callvote <type>, squad <id>, status'
        );
      } else {
        outLines.push(`Executed: ${stmt}`);
      }
    }

    return outLines.join('\n');
  }

  _ensureOfficialMap(mapId) {
    const canonical = mapId === 'crimson' ? 'xr_skirmish' : mapId;
    if (!MAPS[canonical]) return Promise.resolve(null);
    if (this.mapPromises.has(canonical)) return this.mapPromises.get(canonical);

    const p = (async () => {
      const resp = await fetch(`./assets/maps/${canonical}.json`);
      if (!resp.ok) return null;
      const data = await resp.json();
      const mapDef = applyOfficialMapJson(canonical, data);
      if (mapDef && mapDef.overheadImg) {
        const img = new Image();
        img.src = mapDef.overheadImg;
        this.overheadImages[canonical] = img;
      }
      return mapDef;
    })().catch(() => null);

    this.mapPromises.set(canonical, p);
    return p;
  }

  _setBootProgress(pct, stageText, detailText) {
    const bar = document.getElementById('boot-progress-bar');
    const pctEl = document.getElementById('boot-progress-pct');
    const stageEl = document.getElementById('boot-stage-label');
    const detailEl = document.getElementById('boot-detail-line');
    const clamped = Math.max(0, Math.min(100, Math.round(pct)));
    if (bar) bar.value = clamped;
    if (pctEl) pctEl.textContent = `${clamped}%`;
    if (stageEl && stageText) stageEl.textContent = stageText;
    if (detailEl && detailText) detailEl.textContent = detailText;
  }

  _dismissBootScreen() {
    const screen = document.getElementById('boot-loading-screen');
    if (screen) {
      screen.classList.add('boot-hidden');
    }
  }

  async _bootstrapOfficialAssets() {
    const statusEl = document.getElementById('s2z-import-status');
    try {
      this._setBootProgress(10, 'Loading Savage DRX asset manifest...', 'Fetching archive index & GUI sprites');
      const resp = await fetch('./assets/manifest.json');
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const manifest = await resp.json();
      this.officialManifest = manifest;
      // Populate UI icons & GUI sprites immediately once manifest metadata arrives
      this.hud.setOfficialAssets(manifest, this.overheadImages);

      let completedBundles = 0;
      const totalBundles = 5;
      const trackBundle = (promise, label) =>
        promise.then((res) => {
          completedBundles++;
          const pct = 15 + Math.round((completedBundles / totalBundles) * 75);
          this._setBootProgress(pct, label, `Loaded ${completedBundles}/${totalBundles} core asset bundles`);
          return res;
        });

      const paramsPromise = (async () => {
        const pUrl =
          typeof manifest.paramsUrl === 'string' && manifest.paramsUrl.startsWith('./assets/')
            ? manifest.paramsUrl
            : './assets/params.json';
        const pResp = await fetch(pUrl);
        if (!pResp.ok) return null;
        const pData = await pResp.json();
        return applyOfficialParamsJson(pData);
      })().catch(() => null);

      this._setBootProgress(18, 'Streaming 3D models, PBR textures, maps & audio...', '0/5 core asset bundles loaded');

      // Load official gameplay parameters, 305 .effect scripts, Eden2 map JSON, 80 SMDL models + 184 textures, and 5 songs + 160 OGG SFX in parallel
      const assetOpts = this.qaMode ? { fastNormals: true } : undefined;
      const audioOpts = this.qaMode ? { skipAudioFetch: true } : undefined;
      const effectsUrl =
        typeof manifest.effectsUrl === 'string' && manifest.effectsUrl.startsWith('./assets/')
          ? manifest.effectsUrl
          : './assets/effects.json';
      const [, , , , fxEngine] = await Promise.all([
        trackBundle(paramsPromise, 'Gameplay parameters ready'),
        trackBundle(this._ensureOfficialMap('eden2'), 'Eden2 terrain & heightmap ready'),
        trackBundle(this.renderer.loadOfficialAssets(manifest, assetOpts), '80+ 3D models & PBR textures ready'),
        trackBundle(this.sfx.preloadFromManifest(manifest, audioOpts), 'WebAudio SFX & soundtrack ready'),
        trackBundle(loadOfficialEffectsEngine(effectsUrl), 'Visual effects engine ready'),
      ]);
      this.effectsEngine = fxEngine || null;
      if (this.world && this.effectsEngine) {
        this.world.effectsEngine = this.effectsEngine;
      }
      this.hud.setOfficialAssets(manifest, this.overheadImages);
      this._refreshMenuAudioBar();

      this._setBootProgress(94, 'Preparing Newerth 3D battlefield preview...', 'Compiling scene & preloading arenas');

      // Refresh background preview or early-started match so official heightmap, props & parameters take effect
      if (!this.menuScreen.classList.contains('hidden')) {
        this._startPreviewScene();
      } else if (this.world) {
        await this._ensureOfficialMap(this.menuConfig.mapId);
        this.renderer.loadTerrain(this.world.mapDef);
      }

      // Preload remaining official maps in background for zero-wait skirmish & duel launches
      Promise.all([
        this._ensureOfficialMap('xr_skirmish'),
        this._ensureOfficialMap('crossroads'),
        this._ensureOfficialMap('xr_duel_show'),
      ]).then(() => {
        this.hud.setOfficialAssets(manifest, this.overheadImages);
      });

      if (statusEl) {
        statusEl.textContent =
          'Official DRX Archive Ready (270 Objects • 80 Models • 57 GUI • 5 Songs • 160 SFX)';
      }
      this._setBootProgress(100, 'Savage DRX Ready', 'All 3D models, textures, maps & audio loaded');
      this._dismissBootScreen();
      await this._applyQaBootPreset();
    } catch {
      if (statusEl) {
        statusEl.textContent = 'Built-in Newerth HD Procedural Fallback Active';
      }
      this._setBootProgress(100, 'Ready (Procedural Fallback)', 'Entering Newerth');
      this._dismissBootScreen();
      await this._applyQaBootPreset();
    }
  }

  async _applyQaBootPreset() {
    const opts = this.bootOptions;
    if (!opts || (!opts.qaScene && !opts.autostart)) return;

    if (opts.faction) this.menuConfig.faction = opts.faction;
    if (opts.role) this.menuConfig.role = opts.role;
    if (opts.mapId) this.menuConfig.mapId = opts.mapId;
    if (opts.gameMode === 'duel') this.menuConfig.gameMode = 'duel';
    else if (opts.gameMode === 'sandbox') this.menuConfig.gameMode = 'sandbox';
    else if (opts.gameMode === 'tutorial') this.menuConfig.gameMode = 'tutorial';
    else if (opts.gameMode === 'rts') this.menuConfig.gameMode = 'rts';
    if (opts.scriptMode) this.menuConfig.scriptMode = opts.scriptMode;
    if (opts.todPreset) this.applySettings({ todPreset: opts.todPreset });
    if (opts.teamSize > 0) this.menuConfig.teamSize = opts.teamSize;

    if (opts.qaScene === 'duel_arena') {
      this.menuConfig.faction = opts.faction || 'human';
      this.menuConfig.role = 'warrior';
      this.menuConfig.mapId = opts.mapId || 'xr_duel_show';
      this.menuConfig.gameMode = 'duel';
      this.menuConfig.teamSize = 2;
      if (this.renderer) this.renderer.quality = 'ultra';
      await this.startNewMatch();
      return;
    }

    if (opts.qaScene === 'chaplain_glow') {
      this.menuConfig.faction = 'human';
      this.menuConfig.role = 'warrior';
      this.menuConfig.mapId = opts.mapId || 'eden2';
      this.menuConfig.teamSize = 1;
      if (this.renderer) this.renderer.quality = 'ultra';
      await this.startNewMatch();
      if (!this.world || !this.world.player) return;
      const prevPlayer = this.world.player;
      prevPlayer.isPlayer = false;
      prevPlayer.x = -125;
      prevPlayer.z = -125;
      const chap = this.world.spawnWarrior('ally', 'chaplain', true);
      chap.x = 0;
      chap.z = -16;
      chap.y = this.world.heightAt(chap.x, chap.z);
      chap.yaw = 0.25;
      chap.activeSlot = opts.role === 'commander' ? 2 : 1;
      this.world.player = chap;
      return;
    }

    if (opts.qaScene === 'nomad_monkit_block') {
      this.menuConfig.faction = 'human';
      this.menuConfig.role = 'warrior';
      this.menuConfig.mapId = 'eden2';
      this.menuConfig.teamSize = 1;
      if (this.renderer) this.renderer.quality = 'ultra';
      await this.startNewMatch();
      if (!this.world || !this.world.player) return;
      for (const u of this.world.units) {
        if (u !== this.world.player) {
          u.x = -125;
          u.z = -125;
          u.y = this.world.heightAt(-125, -125);
          u.stunTimer = 999;
        }
      }
      const p = this.world.player;
      const mk = this.world.npcs.find((n) => n.npcType === 'monkit' && !n.dead) || this.world.npcs[0];
      for (const n of this.world.npcs) {
        if (n !== mk) {
          n.x = -125;
          n.z = -125;
          n.homeX = -125;
          n.homeZ = -125;
          n.y = this.world.heightAt(-125, -125);
          n.stunTimer = 999;
        }
      }
      if (mk) {
        p.x = mk.x;
        p.z = mk.z - 1.55;
        p.y = this.world.heightAt(p.x, p.z);
        p.yaw = 0;
        mk.yaw = Math.PI;
        mk.attackCooldown = 0.04;
      }
      p.activeSlot = 1;
      this.mouseDownR = true;
      this._lockBlockingUnitState(p);
      for (let i = 0; i < 8; i++) this.world.update(SIM_STEP);
      return;
    }

    if (opts.qaScene === 'human_block_crossbow') {
      this.menuConfig.faction = 'human';
      this.menuConfig.role = 'warrior';
      this.menuConfig.mapId = 'eden2';
      this.menuConfig.teamSize = 1;
      await this.startNewMatch();
      if (!this.world || !this.world.player) return;
      for (const u of this.world.units) {
        if (u !== this.world.player) {
          u.x = -125;
          u.z = -125;
          u.y = this.world.heightAt(-125, -125);
          u.stunTimer = 999;
        }
      }
      const p = this.world.player;
      p.x = 0;
      p.z = -18;
      p.y = this.world.heightAt(p.x, p.z);
      p.yaw = 0;
      p.pitch = 0.04;
      p.activeSlot = 1;
      p.blocking = true;

      const foe = this.world.spawnWarrior('enemy', 'nomad', false);
      foe.x = p.x + 0.45;
      foe.z = p.z + 2.35;
      foe.y = this.world.heightAt(foe.x, foe.z);
      foe.yaw = Math.PI;
      this.world.swingMelee(foe, { timed: true });
      for (let i = 0; i < 16; i++) this.world.update(SIM_STEP);

      const archer = this.world.spawnWarrior('ally', 'nomad', false);
      archer.x = p.x - 1.35;
      archer.z = p.z + 0.6;
      archer.y = this.world.heightAt(archer.x, archer.z);
      archer.yaw = 0.08;
      archer.activeSlot = 2;
      archer.equippedWeapon = WEAPON_DEFS.crossbow;
      archer.ammo = 10;
      archer.rangedCooldown = 0;
      this.world.fireRanged(archer, 0.06, 0.05, 0.997);
      this.world.update(0.035);

      this.uiState.forceThirdPerson = true;
      this.uiState.isFirstPerson = false;
      this.qaFrozen = true;
      if (this.renderer) {
        this.renderer.render(this.world, this._buildCameraState());
        this.hud.update(this.world, this.uiState, this.renderer, this.currentFps);
      }
      return;
    }

    if (opts.qaScene === 'beast_blaze') {
      this.menuConfig.faction = 'beast';
      this.menuConfig.role = 'warrior';
      this.menuConfig.mapId = 'eden2';
      this.menuConfig.teamSize = 1;
      await this.startNewMatch();
      if (!this.world || !this.world.player) return;
      for (const u of this.world.units) {
        if (u !== this.world.player) {
          u.x = -125;
          u.z = -125;
          u.y = this.world.heightAt(-125, -125);
          u.stunTimer = 999;
        }
      }
      const bp = this.world.player;
      bp.x = 0;
      bp.z = -18;
      bp.y = this.world.heightAt(bp.x, bp.z);
      bp.yaw = 0;
      bp.pitch = 0.03;
      bp.activeSlot = 2;
      bp.equippedWeapon = WEAPON_DEFS.beast_blaze;
      bp.mana = bp.maxMana;
      for (let i = 0; i < 6; i++) {
        bp.mana = bp.maxMana;
        this.world.fireRanged(bp, 0, 0.03, 0.999);
        this.world.update(0.052);
      }
      this.uiState.forceThirdPerson = true;
      this.uiState.isFirstPerson = false;
      this.qaFrozen = true;
      if (this.renderer) {
        this.renderer.render(this.world, this._buildCameraState());
        this.hud.update(this.world, this.uiState, this.renderer, this.currentFps);
      }
      return;
    }

    if (opts.qaScene === 'blaze_1p') {
      this.menuConfig.faction = opts.faction || 'beast';
      this.menuConfig.role = 'warrior';
      this.menuConfig.mapId = opts.mapId || 'eden2';
      this.menuConfig.teamSize = 1;
      await this.startNewMatch();
      if (!this.world || !this.world.player) return;
      for (const u of this.world.units) {
        if (u !== this.world.player) {
          u.x = -125;
          u.z = -125;
          u.y = this.world.heightAt(-125, -125);
          u.stunTimer = 999;
        }
      }
      const bp = this.world.player;
      bp.x = 0;
      bp.z = -18;
      bp.y = this.world.heightAt(bp.x, bp.z);
      bp.yaw = 0;
      bp.pitch = 0.02;
      bp.activeSlot = 2;
      bp.equippedWeapon =
        bp.faction === 'human' ? WEAPON_DEFS.blaze : WEAPON_DEFS.beast_blaze;
      bp.mana = bp.maxMana || 100;
      this.uiState.forceThirdPerson = false;
      this.uiState.isFirstPerson = true;
      this.qaFrozen = false;
      if (this.renderer) {
        this.renderer.render(this.world, this._buildCameraState());
        this.hud.update(this.world, this.uiState, this.renderer, this.currentFps);
      }
      return;
    }

    if (opts.qaScene === 'respawn_dead') {
      this.menuConfig.faction = opts.faction || 'beast';
      this.menuConfig.role = 'warrior';
      this.menuConfig.mapId = opts.mapId || 'eden2';
      this.menuConfig.teamSize = 2;
      await this.startNewMatch();
      if (!this.world || !this.world.player) return;
      const p = this.world.player;
      p.personalGold = 1800;
      this.world.teams.ally.tier = 3;
      p.dead = true;
      p.hp = 0;
      p.respawnTimer = 0;
      this.hud.openLoadout(this.world);
      return;
    }

    if (opts.qaScene === 'commander_rotate') {
      this.menuConfig.faction = opts.faction || 'human';
      this.menuConfig.role = 'commander';
      this.menuConfig.mapId = opts.mapId || 'eden2';
      this.menuConfig.teamSize = 2;
      await this.startNewMatch();
      if (!this.world) return;
      const hq = this.world.teams.ally.hq;
      if (hq) {
        this.uiState.rtsCamX = hq.x + 14;
        this.uiState.rtsCamZ = hq.z - 14;
      }
      this.uiState.rtsZoom = 44;
      this.uiState.pendingBuildId = this.world.allyFaction === 'beast' ? 'sanctuary' : 'armory';
      this.uiState.pendingBuildYaw = Math.PI / 4;
      this.uiState.mouseX = (this.renderer ? this.renderer.width : 1280) * 0.52;
      this.uiState.mouseY = (this.renderer ? this.renderer.height : 720) * 0.46;
      return;
    }

    await this.startNewMatch();
    if (opts.fastForwardSec > 0) {
      this.fastForward(opts.fastForwardSec, true);
    }
  }

  _startPreviewScene() {
    if (!this.renderer) return;
    // Live AI battle on Eden2 river valley behind the main menu
    this.world = new GameWorld(
      { faction: 'human', mapId: 'eden2', teamSize: 7, difficulty: 'veteran' },
      this.sfx
    );
    if (this.effectsEngine) {
      this.world.effectsEngine = this.effectsEngine;
    }
    this.ai = new AIController(this.world);
    this.renderer.loadTerrain(this.world.mapDef);
  }

  _setMpStatus(txt) {
    const el = document.getElementById('mp-status-text');
    if (el) el.textContent = String(txt || '');
  }

  _renderMultiplayerRooms(rooms) {
    const listEl = document.getElementById('mp-rooms-list');
    if (!listEl) return;
    listEl.replaceChildren();
    if (!Array.isArray(rooms) || rooms.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'mp-room-empty';
      empty.textContent = 'No active local rooms yet — click HOST & ENTER ROOM to open one!';
      listEl.appendChild(empty);
      return;
    }
    for (const r of rooms) {
      const row = document.createElement('div');
      row.className = 'mp-room-row';
      const meta = document.createElement('span');
      meta.className = 'mp-room-meta';
      const modeTag = r.mode === 'duel' ? '1v1 DUEL' : 'RTS BATTLE';
      const curCount = Number.isFinite(Number(r.playerCount)) ? Number(r.playerCount) : 0;
      const savedTag = curCount === 0 && Array.isArray(r.buildings) && r.buildings.length > 0 ? ' • Persisted' : '';
      meta.textContent = `${r.name} • ${modeTag} • ${String(r.mapId || 'eden2').toUpperCase()} (${curCount}/${r.maxPlayers || 16}${savedTag})`;
      const joinBtn = document.createElement('button');
      joinBtn.type = 'button';
      joinBtn.className = 'hud-btn savage-small-btn';
      joinBtn.textContent = curCount === 0 ? 'RECONNECT' : 'JOIN ROOM';
      joinBtn.addEventListener('click', () => {
        this.sfx.unlock();
        const joinFaction = r.mode === 'duel' ? (this.menuConfig.faction || 'beast') : 'spectator';
        this.mpClient.joinRoom(r.id, joinFaction);
      });
      row.appendChild(meta);
      row.appendChild(joinBtn);
      listEl.appendChild(row);
    }
  }

  async _onMultiplayerRoomJoined(roomInfo) {
    if (!roomInfo) return;
    this.menuConfig.mapId = roomInfo.mapId || 'eden2';
    this.menuConfig.gameMode = roomInfo.mode === 'duel' ? 'duel' : 'rts';
    const me = Array.isArray(roomInfo.members)
      ? roomInfo.members.find((m) => m && m.peerId === this.mpClient?.peerId)
      : null;
    const assignedRole = me?.faction || this.mpClient?.role || (this.menuConfig.gameMode === 'duel' ? 'human' : 'spectator');
    if (this.mpClient) this.mpClient.role = assignedRole;
    if (this.menuConfig.gameMode === 'duel') {
      this.menuConfig.role = 'warrior';
    } else if (assignedRole === 'spectator') {
      this.menuConfig.role = 'spectator';
    } else {
      this.menuConfig.faction = assignedRole;
      this.menuConfig.role = 'warrior';
    }
    this._setMpStatus(`Joined Room "${roomInfo.name}" (${roomInfo.playerCount ?? 1}/${roomInfo.maxPlayers}) as ${String(assignedRole).toUpperCase()}`);
    if (!this.menuScreen.classList.contains('hidden')) {
      await this.startNewMatch();
    }
    if (
      this.world &&
      !this.world.drxRemoteActive &&
      Array.isArray(roomInfo.buildings) &&
      roomInfo.buildings.length > 0
    ) {
      this.world.applyNetBuildings(roomInfo.buildings);
      this.world.pushEvent(`Synced ${roomInfo.buildings.length} room structure(s) from server.`, 'ally');
    }
    if (this.world && Array.isArray(roomInfo.members)) {
      for (const m of roomInfo.members) {
        if (m.peerId && m.peerId !== this.mpClient.peerId) {
          this.world.pushEvent(`Connected with peer ${m.peerId} (${m.faction})!`, 'ally');
        }
      }
    }
  }

  _returnToMainMenu() {
    if (this._nativeDemoState && this.mpClient && typeof this.mpClient.controlNativeDemo === 'function') {
      this.mpClient.controlNativeDemo({ action: 'stop' });
      this._nativeDemoState = null;
      if (this.uiState) this.uiState.nativeDemoActive = false;
      if (this.world) {
        this.world.isNativeDemo = false;
        this.world.drxDemoEngine = '';
      }
    }
    document.body.classList.remove('demo-replay-mode');
    const demoBar = document.getElementById('native-demo-bar');
    if (demoBar) demoBar.classList.add('hidden');
    if (this.mpClient && this.mpClient.roomId) {
      this.mpClient.leaveRoom();
    }
    if (this.world?.drxRemoteActive && this.mpClient && typeof this.mpClient.disconnectDrx === 'function') {
      this.mpClient.disconnectDrx();
      this.world.drxRemoteActive = false;
    }
    this._loadingActive = false;
    this._loadingMode = null;
    this._loadingRetryFn = null;
    if (this.hud && typeof this.hud.hideLoadingScreen === 'function') {
      this.hud.hideLoadingScreen(true);
    }
    this._exitPointerLock();
    this.uiState.hoverAimActive = false;
    this.hud.hideMatchHud();
    this.menuScreen.classList.remove('hidden');
    this.sfx.setMusicMode('menu', 'eden2');
    this._refreshMenuAudioBar();
    this._startPreviewScene();
  }

  _resumeEndgameDuelArena() {
    if (!this.world) return;
    this.hud.els.gameoverModal.classList.add('hidden');
    this.uiState.mode = 'warrior';
    this.world.exitCommanderSeat(this.world.player);
    this.uiState.hoverAimActive = true;
    this._focusCanvas();
  }

  _focusCanvas() {
    if (document.activeElement && document.activeElement !== this.glCanvas && document.activeElement.blur) {
      document.activeElement.blur();
    }
    if (this.glCanvas && this.glCanvas.focus) {
      this.glCanvas.focus({ preventScroll: true });
    }
  }

  _tryRequestPointerLock() {
    if (!this.glCanvas || !this.glCanvas.requestPointerLock || this.uiState.pointerLocked) {
      return;
    }
    try {
      const lockPromise = this.glCanvas.requestPointerLock();
      if (lockPromise && typeof lockPromise.catch === 'function') {
        lockPromise.catch(() => {
          // Non-pointer-lock hover/drag mouse-aim remains active automatically
        });
      }
    } catch (_) {
      // Safari / embedded webviews may reject pointer lock; fallback aim handles it
    }
  }

  _refreshMenuAudioBar() {
    const stat = this.sfx.getAudioStatus();
    const trackEl = document.getElementById('menu-track-label');
    const musicBtn = document.getElementById('menu-music-btn');
    const sfxBtn = document.getElementById('menu-sfx-btn');
    if (trackEl) {
      trackEl.textContent = `Soundtrack: ${stat.trackTitle}`;
    }
    if (musicBtn) {
      musicBtn.textContent = stat.musicEnabled ? 'Music: ON [M]' : 'Music: OFF [M]';
    }
    if (sfxBtn) {
      sfxBtn.textContent = stat.sfxEnabled ? 'Audio: ON' : 'Audio: MUTED';
    }
  }

  _bindMenuAndGlobalInput() {
    // Unlock WebAudio + start "The Savage Age" Main Menu theme on first user pointer/key gesture
    const unlockOnce = () => {
      this.sfx.unlock();
      this._refreshMenuAudioBar();
    };
    window.addEventListener('pointerdown', unlockOnce, { passive: true });
    window.addEventListener('keydown', unlockOnce);

    // Authentic Silverback GUI button hover & click sound cues
    document.addEventListener('mouseover', (ev) => {
      const btn = ev.target && typeof ev.target.closest === 'function' ? ev.target.closest('button') : null;
      if (btn && !btn.disabled && this.sfx.unlocked) {
        this.sfx.play('ui_hover', 0.11);
      }
    });
    document.addEventListener('click', (ev) => {
      const btn = ev.target && typeof ev.target.closest === 'function' ? ev.target.closest('button') : null;
      if (btn && !btn.disabled) {
        this.sfx.unlock();
        if (btn.id === 'start-match-btn' || btn.id === 'rematch-btn') {
          this.sfx.play('ui_forward', 0.2);
        } else if (btn.id === 'return-menu-btn' || btn.id === 'close-loadout-btn' || btn.id === 'close-help-btn') {
          this.sfx.play('ui_back', 0.18);
        } else {
          this.sfx.play('ui_click', 0.16);
        }
      }
    });

    const menuMusicBtn = document.getElementById('menu-music-btn');
    if (menuMusicBtn) {
      menuMusicBtn.addEventListener('click', () => {
        this.sfx.unlock();
        this.sfx.toggleMusic();
        this._refreshMenuAudioBar();
      });
    }
    const menuNextBtn = document.getElementById('menu-next-track-btn');
    if (menuNextBtn) {
      menuNextBtn.addEventListener('click', () => {
        this.sfx.unlock();
        this.sfx.nextTrack();
        this._refreshMenuAudioBar();
      });
    }
    const menuSfxBtn = document.getElementById('menu-sfx-btn');
    if (menuSfxBtn) {
      menuSfxBtn.addEventListener('click', () => {
        this.sfx.unlock();
        this.sfx.toggleMute();
        this._refreshMenuAudioBar();
      });
    }

    // Menu Faction choices — dynamically switches painted hero art & faction button skins
    const factionBtns = document.querySelectorAll('#faction-choices .choice-btn');
    factionBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        factionBtns.forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        const rawFac = btn.dataset.faction || 'human';
        const fac = rawFac === 'beast' || rawFac === 'auto' ? rawFac : 'human';
        this.menuConfig.faction = fac;
        const skinFac = fac === 'beast' ? 'beast' : 'human';
        if (this.menuScreen && this.menuScreen.dataset) {
          this.menuScreen.dataset.faction = skinFac;
        }
        if (document.body && document.body.dataset) {
          document.body.dataset.faction = skinFac;
        }
      });
    });

    // Live Arena Map overhead preview card in Main Menu
    const mapSelectEl = document.getElementById('map-select');
    const mapPreviewImg = document.getElementById('menu-map-preview');
    const mapPreviewCap = document.getElementById('menu-map-caption');
    const MAP_PREVIEW_META = {
      eden2: { src: './assets/maps/eden2_overhead.jpg', label: 'EDEN2 RIVER VALLEY' },
      xr_skirmish: { src: './assets/maps/xr_skirmish_overhead.jpg', label: 'XR SKIRMISH' },
      crossroads: { src: './assets/maps/crossroads_overhead.jpg', label: 'CROSSROADS' },
      xr_duel_show: { src: './assets/maps/xr_duel_show_overhead.jpg', label: 'XR DUEL SHOW ARENA' },
      normandy: { src: './assets/maps/eden2_overhead.jpg', label: 'NORMANDY BEACHHEAD' },
      endofdays: { src: './assets/maps/xr_skirmish_overhead.jpg', label: 'END OF DAYS CALDERA' },
      winter: { src: './assets/maps/crossroads_overhead.jpg', label: 'WINTER GLACIER (XMAS0.S2Z)' },
    };
    const syncMapPreview = () => {
      if (!mapSelectEl) return;
      const meta = MAP_PREVIEW_META[mapSelectEl.value] || MAP_PREVIEW_META.eden2;
      if (mapPreviewImg) mapPreviewImg.setAttribute('src', meta.src);
      if (mapPreviewCap) mapPreviewCap.textContent = meta.label;
    };
    if (mapSelectEl) {
      mapSelectEl.addEventListener('change', syncMapPreview);
    }

    // Menu Game Mode choices (RTS Battle | 1v1 Duel Arena | Sandbox | Multiplayer)
    const mpLobbyBox = document.getElementById('multiplayer-lobby-box');
    const gmBtns = document.querySelectorAll('#gamemode-choices .choice-btn');
    gmBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        gmBtns.forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        const gm = btn.dataset.gamemode || 'rts';
        if (gm === 'multiplayer') {
          if (mpLobbyBox) mpLobbyBox.classList.remove('hidden');
          this.mpClient.fetchRooms();
        } else {
          if (mpLobbyBox) mpLobbyBox.classList.add('hidden');
          this.menuConfig.gameMode =
            gm === 'duel'
              ? 'duel'
              : gm === 'sandbox'
                ? 'sandbox'
                : gm === 'tutorial'
                  ? 'tutorial'
                  : 'rts';
          if (gm === 'duel' && mapSelectEl) {
            mapSelectEl.value = 'xr_duel_show';
            syncMapPreview();
            this.menuConfig.role = 'warrior';
            const rBtns = document.querySelectorAll('#role-choices .choice-btn');
            rBtns.forEach((rb) => rb.classList.toggle('active', rb.dataset.role === 'warrior'));
          } else if (
            (gm === 'rts' || gm === 'sandbox' || gm === 'tutorial') &&
            mapSelectEl &&
            mapSelectEl.value === 'xr_duel_show'
          ) {
            mapSelectEl.value = 'eden2';
            syncMapPreview();
          }
        }
      });
    });

    const mpRefreshBtn = document.getElementById('mp-refresh-btn');
    if (mpRefreshBtn) {
      mpRefreshBtn.addEventListener('click', () => {
        this.mpClient.fetchRooms();
      });
    }
    const mpHostBtn = document.getElementById('mp-host-btn');
    if (mpHostBtn) {
      mpHostBtn.addEventListener('click', () => {
        this.sfx.unlock();
        const nameInput = document.getElementById('mp-room-name');
        const modeSel = document.getElementById('mp-mode-select');
        const chosenMode = modeSel && modeSel.value === 'duel' ? 'duel' : 'rts';
        const chosenMap =
          chosenMode === 'duel'
            ? 'xr_duel_show'
            : mapSelectEl
              ? mapSelectEl.value
              : 'eden2';
        this.mpClient.createRoom({
          name: nameInput ? nameInput.value : 'Newerth Arena',
          mapId: chosenMap,
          mode: chosenMode,
          faction: chosenMode === 'duel' ? (this.menuConfig.faction || 'human') : 'spectator',
        });
      });
    }

    // Menu Role choices
    const roleBtns = document.querySelectorAll('#role-choices .choice-btn');
    roleBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        roleBtns.forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.menuConfig.role = btn.dataset.role || 'warrior';
      });
    });

    // Optional Official Silverback .s2z / SMDL .model / .tga Client-Side Importer
    const importBtn = document.getElementById('import-s2z-btn');
    const fileInput = document.getElementById('s2z-file-input');
    const importStatus = document.getElementById('s2z-import-status');
    if (importBtn && fileInput) {
      importBtn.addEventListener('click', () => fileInput.click());
      fileInput.addEventListener('change', async () => {
        const file = fileInput.files && fileInput.files[0];
        if (!file || !this.renderer) return;
        if (importStatus) importStatus.textContent = `Parsing ${file.name}...`;
        try {
          const res = await importS2ZOrModelFile(file);
          if (res.ok) {
            this.renderer.applyImportedS2ZAssets(res);
          }
          if (importStatus) importStatus.textContent = res.message;
        } catch (err) {
          if (importStatus) {
            importStatus.textContent = `Import failed: ${err && err.message ? err.message : 'Invalid archive'}`;
          }
        }
        fileInput.value = '';
      });
    }

    const scriptSelectEl = document.getElementById('scriptmode-select');
    if (scriptSelectEl) {
      scriptSelectEl.addEventListener('change', () => {
        this.menuConfig.scriptMode = scriptSelectEl.value || 'standard';
      });
    }
    const todSelectEl = document.getElementById('tod-select');
    if (todSelectEl) {
      todSelectEl.addEventListener('change', () => {
        const nextTod = todSelectEl.value || 'noon';
        this.menuConfig.todPreset = nextTod;
        this.applySettings({ todPreset: nextTod });
      });
    }

    document.getElementById('start-match-btn').addEventListener('click', (ev) => {
      ev.currentTarget.blur();
      this.sfx.unlock();
      this.menuConfig.mapId = document.getElementById('map-select').value;
      this.menuConfig.teamSize = Number(document.getElementById('teamsize-select').value) || 10;
      this.menuConfig.difficulty = document.getElementById('difficulty-select').value;
      if (scriptSelectEl) {
        this.menuConfig.scriptMode = scriptSelectEl.value || 'standard';
      }
      if (todSelectEl) {
        this.menuConfig.todPreset = todSelectEl.value || 'noon';
        this.applySettings({ todPreset: this.menuConfig.todPreset });
      }
      this.startNewMatch();
    });

    const bindTopBtn = (id, fn) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.addEventListener('click', (ev) => {
        ev.currentTarget.blur();
        fn();
        this._focusCanvas();
      });
    };

    bindTopBtn('switch-mode-btn', () => this.toggleMode());
    bindTopBtn('toggle-autocmd-btn', () => {
      if (this.world) this.world.autoCommander = !this.world.autoCommander;
    });
    bindTopBtn('toggle-music-btn', () => {
      this.sfx.toggleMusic();
      const st = this.sfx.getAudioStatus();
      if (this.world) {
        this.world.pushEvent(
          st.musicEnabled ? `Music ON — ${st.trackTitle}` : 'Background Music Muted',
          'ally'
        );
      }
      this._refreshMenuAudioBar();
    });
    bindTopBtn('next-track-btn', () => {
      const tr = this.sfx.nextTrack();
      if (this.world && tr) {
        this.world.pushEvent(`Now Playing: ${tr.title}`, 'ally');
      }
      this._refreshMenuAudioBar();
    });
    bindTopBtn('toggle-gfx-btn', () => {
      if (this.renderer) {
        const nextQ = this.renderer.quality === 'ultra' ? 'performance' : 'ultra';
        this.applySettings({ quality: nextQ });
      }
    });
    bindTopBtn('rally-ping-btn', () => this._issueQuickRally());

    // Bind Options / Scoreboard / Voice Callout / Request Officer buttons safely (avoiding double-toggle if HUD also bound them)
    const bindOverlayBtn = (btnId, targetModalId, actionFn) => {
      const btn = document.getElementById(btnId);
      if (!btn) return;
      let wasHiddenBeforeClick = true;
      btn.addEventListener(
        'click',
        () => {
          const targetEl = document.getElementById(targetModalId);
          wasHiddenBeforeClick = targetEl ? targetEl.classList.contains('hidden') : true;
        },
        true
      );
      btn.addEventListener('click', () => {
        const targetEl = document.getElementById(targetModalId);
        const nowHidden = targetEl ? targetEl.classList.contains('hidden') : true;
        if (nowHidden === wasHiddenBeforeClick) {
          actionFn();
        }
      });
    };
    bindOverlayBtn('menu-options-btn', 'options-modal', () => this._toggleOptionsModal());
    bindOverlayBtn('open-options-btn', 'options-modal', () => {
      this._exitPointerLock();
      this._toggleOptionsModal();
    });
    bindOverlayBtn('scoreboard-btn', 'scoreboard-modal', () => {
      this._exitPointerLock();
      this._toggleScoreboardModal();
    });
    bindOverlayBtn('voice-menu-btn', 'voice-callout-menu', () => {
      this._toggleVoiceCalloutMenu();
    });
    bindOverlayBtn('console-btn', 'console-modal', () => {
      this._exitPointerLock();
      this._toggleConsoleModal();
    });

    document.getElementById('rematch-btn').addEventListener('click', (ev) => {
      ev.currentTarget.blur();
      this.startNewMatch();
    });
    document.getElementById('return-menu-btn').addEventListener('click', (ev) => {
      ev.currentTarget.blur();
      this._returnToMainMenu();
    });

    // Pointer lock tracking
    document.addEventListener('pointerlockchange', () => {
      this.uiState.pointerLocked = document.pointerLockElement === this.glCanvas;
      if (this.uiState.pointerLocked) {
        this.uiState.hoverAimActive = true;
      }
    });
    document.addEventListener('pointerlockerror', () => {
      this.uiState.pointerLocked = false;
    });

    // Canvas & window mouse input (supports physical RMB, macOS Ctrl+Click, and HUD-hover RMB)
    this._rmbViaCtrlClick = false;
    this._lastWheelSlotSwapMs = 0;
    this.glCanvas.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('contextmenu', (e) => {
      if (!this.menuScreen.classList.contains('hidden')) {
        e.preventDefault();
      }
    });
    this.glCanvas.addEventListener('mousedown', (e) => this._onCanvasMouseDown(e));
    window.addEventListener('mousedown', (e) => {
      if (e.target === this.glCanvas) return;
      if (this.menuScreen.classList.contains('hidden') && !this.hud.isModalOpen() && this.world) {
        const isRightBtn = e.button === 2 || (e.button === 0 && Boolean(e.ctrlKey));
        if (isRightBtn && this.uiState.mode === 'warrior') {
          const onInteractiveControl =
            e.target &&
            typeof e.target.closest === 'function' &&
            Boolean(e.target.closest('button, select, input, a'));
          if (!onInteractiveControl) {
            e.preventDefault();
            this._activateWarriorRightMouse(Boolean(e.button === 0 && e.ctrlKey), e.clientX, e.clientY);
          }
        }
      }
    });
    window.addEventListener('mousemove', (e) => this._onMouseMove(e));
    window.addEventListener('mouseup', (e) => this._onMouseUp(e));
    this.glCanvas.addEventListener(
      'wheel',
      (e) => {
        if (!this.menuScreen.classList.contains('hidden')) return;
        if (this.uiState.mode === 'commander') {
          e.preventDefault();
          this.uiState.rtsZoom = clamp(this.uiState.rtsZoom + e.deltaY * 0.05, 22, 118);
        } else if (this.uiState.mode === 'warrior' && this.world?.player && !this.world.player.dead) {
          e.preventDefault();
          const p = this.world.player;
          // Ignore micro-scrolls from macOS two-finger right-click / Magic Mouse & never swap while RMB/LMB held!
          if (this.mouseDownR || this.mouseDownL || p.blocking) return;
          if (Math.abs(e.deltaY || 0) < 16) return;
          const nowMs = typeof performance !== 'undefined' && performance.now ? performance.now() : 0;
          if (nowMs > 0 && nowMs - (this._lastWheelSlotSwapMs || 0) < 220) return;
          this._lastWheelSlotSwapMs = nowMs;
          const ownedSlots = [1, 2];
          if (p.def?.isHealer || p.isWorker || (p.utilityItemId && (p.utilityCharges ?? 1) > 0)) ownedSlots.push(3);
          if (p.tacticalItemId && (p.tacticalCharges ?? 1) > 0) ownedSlots.push(4);
          if (p.packItemId && (p.packCharges ?? 1) > 0) ownedSlots.push(5);
          const dir = (e.deltaY || 0) > 0 ? 1 : -1;
          const curIdx = Math.max(0, ownedSlots.indexOf(p.activeSlot || 1));
          const nextSlot = ownedSlots[(curIdx + dir + ownedSlots.length) % ownedSlots.length];
          if (nextSlot === 1 || nextSlot === 2) {
            this._selectWeaponSlot(nextSlot);
          } else {
            p.activeSlot = nextSlot;
          }
        }
      },
      { passive: false }
    );

    // Keyboard input (supports physical WASD, French/Belgian AZERTY ZQSD, and Arrow Keys)
    window.addEventListener('keydown', (e) => this._onKeyDown(e));
    window.addEventListener('keyup', (e) => this._onKeyUp(e));
    window.addEventListener('blur', () => {
      this.keys.clear();
      this.mouseDownL = false;
      this.mouseDownR = false;
      this._jumpKeyLocked = false;
      this._leapRmbLocked = false;
      this._drxAttackReleasePending = true;
      this._rmbViaCtrlClick = false;
      if (this.world?.player) {
        this.world.player.blocking = false;
        this.world.player.blockBrokenUntilRelease = false;
      }
      this.lastClientX = null;
      this.lastClientY = null;
    });
  }

  async startNewMatch(opts = {}) {
    if (!this.renderer) return;
    if (opts.isNativeDemo || opts.gameMode === 'tutorial' || opts.gameMode === 'training') {
      if (typeof this.renderer.setHdNomadEnabled === 'function') {
        this.renderer.setHdNomadEnabled(false);
      }
    } else {
      this._syncHdNomadMode();
    }
    const isDrxConnect = Boolean(this._drxConnectingAddr);
    this._drxConnectingAddr = '';
    const targetMapId = this.menuConfig.mapId || 'eden2';
    const canonicalMapId = targetMapId === 'crimson' ? 'xr_skirmish' : targetMapId;
    const initialMapDef = MAPS[canonicalMapId] || MAPS.eden2;
    const manageLoadingUi = this._isInteractiveBrowser() && !opts.skipLoadingScreen && !this._loadingOwnedByCaller;
    let loadToken = null;

    if (manageLoadingUi) {
      const modeNames = {
        rts: 'RTS Battle',
        duel: '1v1 Duel Arena',
        sandbox: 'Practice / Sandbox',
        tutorial: 'Guided Tutorial',
        multiplayer: 'Multiplayer',
      };
      const modeLabel = modeNames[this.menuConfig.gameMode] || 'Skirmish';
      loadToken = this._beginLoadingSession(
        'map',
        {
          title: `LOADING ${(initialMapDef?.id || canonicalMapId).toUpperCase()}`,
          subtitle: `${initialMapDef?.name || canonicalMapId} • ${modeLabel}`,
          mapId: canonicalMapId,
          mapBadge: canonicalMapId.toUpperCase(),
          mapMeta: `${modeLabel} • ${(this.menuConfig.faction || 'human').toUpperCase()} • 83 Hz RTSS`,
          progress: 12,
          stageLabel: 'Verifying Savage DRX core assets...',
          detail: 'Preparing 3D models, textures, parameters & audio',
          activeStepId: 'assets',
        },
        {
          retryFn: () => this.startNewMatch(opts),
        }
      );
      await this._yieldUiFrame();
      if (this._loadingToken !== loadToken) return;
    }

    if (manageLoadingUi && this.assetsReadyPromise) {
      await this.assetsReadyPromise.catch(() => null);
      if (this._loadingToken !== loadToken) return;
    }

    if (manageLoadingUi) {
      this.hud?.updateLoadingScreen({
        activeStepId: 'map',
        progress: 38,
        stageLabel: `Loading map data for ${canonicalMapId}...`,
        detail: 'Reading official heightmap, bases, mines & props',
      });
    }

    const mapDef = MAPS[canonicalMapId];
    if (mapDef && !mapDef.hasOfficialTerrain) {
      await this._ensureOfficialMap(targetMapId);
    }
    if (manageLoadingUi && this._loadingToken !== loadToken) return;

    if (manageLoadingUi) {
      const refreshedDef = MAPS[canonicalMapId] || mapDef;
      this.hud?.updateLoadingScreen({
        activeStepId: 'terrain',
        progress: 64,
        stageLabel: `Compiling WebGL2 terrain & lighting for ${canonicalMapId}...`,
        detail: `${refreshedDef?.name || canonicalMapId} • Building LOD chunks & shadows`,
        mapImg: refreshedDef?.overheadImg || undefined,
      });
      await this._yieldUiFrame();
      if (this._loadingToken !== loadToken) return;
    }

    this.menuScreen.classList.add('hidden');
    if (this.menuConfig.mapId === 'xr_duel_show' && !this.menuConfig.gameMode) {
      this.menuConfig.gameMode = 'duel';
    }
    const effectiveFaction =
      this.menuConfig.faction === 'auto'
        ? Math.random() < 0.5
          ? 'human'
          : 'beast'
        : this.menuConfig.faction === 'beast'
          ? 'beast'
          : 'human';
    this.world = new GameWorld({ ...this.menuConfig, faction: effectiveFaction, isNativeDemo: Boolean(opts?.isNativeDemo) }, this.sfx);
    if (isDrxConnect) {
      this.world.drxRemoteActive = true;
      this.world._drxConnectGraceUntil = (this.world.time || 0) + 5.0;
    }
    this.world.onCommanderStateChanged = (entered) => {
      this._handleWorldCommanderStateChanged(entered);
    };
    this.world.onBuildingPlaced = (bld) => {
      if (this.mpClient?.roomId && !this.world?.drxRemoteActive && !this.world?.isNativeDemo) {
        const snap = this.world.exportBuildingNetState(bld);
        if (snap) this.mpClient.placeBuilding(snap);
      }
    };
    this.world.onBuildingUpdated = (bld) => {
      if (this.mpClient?.roomId && !this.world?.drxRemoteActive && !this.world?.isNativeDemo) {
        const snap = this.world.exportBuildingNetState(bld);
        if (snap) this.mpClient.updateBuilding(snap);
      }
    };
    if (this.effectsEngine) {
      this.world.effectsEngine = this.effectsEngine;
    }
    this.ai = new AIController(this.world);
    this.renderer.loadTerrain(this.world.mapDef);
    if (typeof this.renderer.applyTodPreset === 'function') {
      this.renderer.applyTodPreset(this.world.todPreset || this.settings.todPreset || 'noon', this.world.mapDef);
    }
    if (manageLoadingUi && typeof this.renderer.waitForTerrainTexture === 'function') {
      await this.renderer.waitForTerrainTexture(2500);
      if (this._loadingToken !== loadToken) return;
    }
    if (manageLoadingUi) {
      this.hud?.updateLoadingScreen({
        activeStepId: 'world',
        progress: 90,
        stageLabel: 'Deploying Stronghold, Lair, squads & HUD...',
        detail: `${(this.world.buildings || []).length} structures • ${(this.world.units || []).length} units ready`,
      });
    }
    this.gameOverShown = false;
    this.keys.clear();
    this.lastClientX = null;
    this.lastClientY = null;

    this.uiState.rtsCamX = this.world.teams.ally.baseX * 0.8;
    this.uiState.rtsCamZ = this.world.teams.ally.baseZ * 0.8;
    this.uiState.rtsZoom = 56;
    this.uiState.pendingBuildId = null;
    this.uiState.pendingBuildYaw = 0;
    this.uiState.pendingPowerId = null;
    this.uiState.autoWalk = false;
    const isSpectator = this.menuConfig.role === 'spectator' && !this.world.duelState?.active;
    this.uiState.spectatorMode = isSpectator;
    this.uiState.mode =
      this.world.duelState?.active
        ? 'warrior'
        : isSpectator
          ? 'spectator'
          : this.menuConfig.role === 'commander'
            ? 'commander'
            : 'warrior';
    this.lastCombatSlot = this.world.player ? this.world.player.activeSlot : 1;

    this._suppressCommanderCallback = true;
    try {
      if (this.uiState.mode === 'commander') {
        this.world.autoCommander = false;
        this.uiState.hoverAimActive = false;
        this._exitPointerLock();
        this.world.enterCommanderSeat(this.world.player);
        if (
          this.world.drxRemoteActive &&
          this.mpClient &&
          typeof this.mpClient.sendDrxCommand === 'function'
        ) {
          const teamNum = this.world.allyFaction === 'beast' ? 2 : 1;
          this.mpClient.sendDrxCommand({ action: 'request_commander', team: teamNum });
        }
      } else if (this.uiState.mode === 'spectator') {
        this.world.autoCommander = true;
        this.uiState.hoverAimActive = true;
        if (this.world.player) {
          this.world.player.isSpectator = true;
          this.world.player.inCommanderSeat = true;
          this.world.player.dead = false;
          this.uiState.specCamX = this.world.player.x;
          this.uiState.specCamY = (this.world.player.y || 20) + 12;
          this.uiState.specCamZ = this.world.player.z - 16;
        }
      } else {
        this.world.autoCommander = true;
        this.uiState.hoverAimActive = true;
        this.world.exitCommanderSeat(this.world.player);
      }
    } finally {
      this._suppressCommanderCallback = false;
    }

    this.hud.showMatchHud(this.world);
    this.hud.update(this.world, this.uiState, this.renderer, this.currentFps);
    this.sfx.setMusicMode(
      this.uiState.mode === 'commander' ? 'commander' : 'battle',
      this.world.mapDef.id
    );
    this.sfx.play('welcome', 0.24);
    this._refreshMenuAudioBar();
    if (manageLoadingUi && loadToken !== null) {
      this.hud?.updateLoadingScreen({
        allDone: true,
        progress: 100,
        stageLabel: `${(this.world.mapDef?.id || canonicalMapId).toUpperCase()} ready — Entering Battlefield!`,
        detail: 'Silverback 83 Hz simulation active',
      });
      this._finishLoadingSession(loadToken);
    }
    if (opts && opts.openLobby) {
      this._exitPointerLock();
      this.uiState.hoverAimActive = false;
      this.hud.openTeamLobby(this.world);
    } else {
      this._focusCanvas();
    }
  }

  _tryInstantPlayerRespawn() {
    if (!this.world || !this.world.player || !this.world.player.dead) return false;
    const p = this.world.player;
    if ((p.respawnTimer || 0) > 0 || p.drxRespawnFlag === 1) return false;
    const spId =
      this.hud?.selectedSpawnId != null
        ? this.hud.selectedSpawnId
        : this.world.teams?.ally?.hq?.id;
    const isLiveDrx = Boolean(this.world.drxRemoteActive && !this.world.isNativeDemo);
    const starterClass = p.faction === 'beast' ? 'scavenger' : 'nomad';
    const starterWeapon = p.faction === 'beast' ? 'spit' : 'bow';
    let classId = this.hud?.selectedClassId || p.classId || starterClass;
    let wepId = this.hud?.selectedWeaponId || p.equippedWeapon?.id || (isLiveDrx ? starterWeapon : p.def?.defaultWeapon);
    let itemId = this.hud?.selectedItemId ?? p.tacticalItemId ?? null;
    let utilId = this.hud?.selectedUtilityId ?? p.utilityItemId ?? null;
    if (isLiveDrx) {
      // On live Silverback64/DRX servers, always send authoritative `deploy` (`unit` + `spawnfrom <stronghold>`)
      // via _deployPlayerUnit so the server respawns us near the Stronghold (status=4) instead of leaving us stuck at death pos!
      this._deployPlayerUnit(classId, spId, wepId, itemId, utilId);
      p._deathPromptShown = false;
      return true;
    }
    const res = this.world.redeployUnit(p, classId, spId, wepId, itemId, utilId);
    if (res && res.ok) {
      p._deathPromptShown = false;
      this.sfx.play('respawn', 0.24);
      this.uiState.hoverAimActive = true;
      this._focusCanvas();
      return true;
    }
    return false;
  }

  setSpectatorMode(enabled = true, opts = {}) {
    if (!this.world) return;
    if (
      Boolean(enabled) &&
      !opts?.skipDrxTeamCmd &&
      this.world?.drxRemoteActive &&
      !this.world.isNativeDemo &&
      Number(this.world.drxPov?.status) === 4 &&
      Number(this.world.drxPov?.hp || 0) > 0
    ) {
      // Official Silverback64 rejects team_join 0 while alive on the field ("You can't switch teams while on the field").
      // Avoid flipping local UI into a desynced Spectator state while still alive on Team 1/2.
      this.world.pushEvent(
        '[DRX] Cannot switch to Spectators while alive on the field — return to respawn first.',
        'warn'
      );
      this.hud.update(this.world, this.uiState, this.renderer, this.currentFps);
      return;
    }
    this.uiState.spectatorMode = Boolean(enabled);
    if (this.uiState.spectatorMode) {
      this.uiState.mode = 'spectator';
      this.world.autoCommander = true;
      if (this.world.player) {
        this.world.player.isSpectator = true;
        this.world.player.inCommanderSeat = true;
        this.world.player.dead = false;
      }
      this.uiState.specMode = this.uiState.specMode || 'freecam';
      if (this.world.player) {
        this.uiState.specCamX = this.world.player.x;
        this.uiState.specCamY = (this.world.player.y || 20) + 12;
        this.uiState.specCamZ = this.world.player.z - 16;
      }
      if (!opts?.skipDrxTeamCmd && this.mpClient && typeof this.mpClient.setDrxTeam === 'function' && this.world.drxRemoteActive) {
        this.mpClient.setDrxTeam(0);
      }
      this.hud.hideLoadout();
      this.world.pushEvent('Entered Spectator Mode (Freecam / Unit Follow)', 'ally');
    } else {
      this.uiState.mode = 'warrior';
      if (this.world.player) {
        this.world.player.isSpectator = false;
        this.world.player.inCommanderSeat = false;
      }
      this.uiState.hoverAimActive = true;
      this.world.pushEvent('Exited Spectator Mode — Returning to combat', 'ally');
    }
    this.hud.update(this.world, this.uiState, this.renderer, this.currentFps);
    this._focusCanvas();
  }

  setTeam(teamNum = 1) {
    const t = Number(teamNum);
    if (
      !this.world?.drxRemoteActive &&
      !this._nativeDemoState &&
      this.mpClient &&
      this.mpClient.roomId &&
      typeof this.mpClient.requestTeam === 'function'
    ) {
      const wanted = t === 0 ? 'spectator' : t === 2 ? 'beast' : 'human';
      this.mpClient.requestTeam(wanted);
      return;
    }
    if (this.world?.drxRemoteActive && this.mpClient && typeof this.mpClient.setDrxTeam === 'function') {
      this.world._drxLastTeamBlockedMsg = '';
      this.world.drxTeamBlockedReason = '';
      this.world.drxTeamCooldownSec = 0;
      this.world._drxLastDeployAt = this.world.time;
      this.mpClient.setDrxTeam(t);
      const label = t === 0 ? 'Spectators' : t === 2 ? 'Team 2 (Beasts)' : 'Team 1 (Legion)';
      this.world.pushEvent(`[DRX] Requesting ${label} from server...`, 'ally');
      if (t === 1 || t === 2) {
        // Never optimistically flip allyFaction or open the new team's Loadout until the live DRX server
        // confirms localTeam === t (prevents split-brain faction / swapped team gold when team_join is rejected!).
        const alreadyOnTeam = Number(this.world.drxServerTeam) === t;
        if (alreadyOnTeam) {
          this._drxPendingTeamJoin = null;
          this._drxAwaitingUnitSelect = true;
          this._drxLoadoutOpenedForStatus1 = true;
          this.hud?.hideTeamLobby?.();
          if (!this.qaMode && this.hud && typeof this.hud.openLoadout === 'function') {
            this._exitPointerLock();
            this.uiState.hoverAimActive = false;
            this.hud.openLoadout(this.world);
          }
        } else {
          this._drxPendingTeamJoin = t;
          this._drxAwaitingUnitSelect = true;
          this._drxLoadoutOpenedForStatus1 = false;
          if (this.hud && typeof this.hud.refreshOpenTeamModals === 'function') {
            this.hud.refreshOpenTeamModals(this.world);
          }
        }
      } else if (t === 0) {
        this._drxPendingTeamJoin = null;
        this._drxAwaitingUnitSelect = false;
        this.hud?.hideTeamLobby?.();
        this.hud?.hideLoadout?.();
        this.setSpectatorMode(true, { skipDrxTeamCmd: true });
      }
      return;
    }
    if (t === 0) {
      this.setSpectatorMode(true);
      return;
    }
    const faction = t === 2 ? 'beast' : 'human';
    this._applyLocalTeamAssignment(faction);
  }

  _handleMultiplayerTeamAck(msg) {
    if (!msg) return;
    if (!msg.accepted) {
      if (this.world) {
        this.world.pushEvent(msg.message || 'Teams are uneven — join the smaller team.', 'warn');
      }
      if (this.hud?.els?.specTargetInfo && this.uiState.spectatorMode) {
        this.hud._setText(
          this.hud.els.specTargetInfo,
          msg.message || 'Teams must stay balanced — join the other team!'
        );
      }
      return;
    }
    this._applyLocalTeamAssignment(msg.faction || 'human');
    if (
      this.world &&
      !this.world.drxRemoteActive &&
      Array.isArray(msg.room?.buildings) &&
      msg.room.buildings.length > 0
    ) {
      this.world.applyNetBuildings(msg.room.buildings);
    }
  }

  _applyLocalTeamAssignment(faction = 'human') {
    if (faction === 'spectator') {
      this.setSpectatorMode(true);
      return;
    }
    const t = faction === 'beast' ? 2 : 1;
    this.setSpectatorMode(false);
    this.menuConfig.faction = faction;
    this.menuConfig.role = 'warrior';
    if (this.world) {
      this.world.setDrxDemoAllyTeam(t);
      const p = this.world.player;
      if (p) {
        p.team = 'ally';
        p.faction = faction;
        p.isSpectator = false;
        p.inCommanderSeat = false;
        p.dead = false;
        const starterDef = FACTIONS[faction]?.units?.[0];
        if (starterDef && typeof this.world.redeployUnit === 'function') {
          this.world.redeployUnit(p, starterDef.id, null, starterDef.defaultWeapon, null, null);
          if (
            this.world.drxRemoteActive &&
            !this.world.isNativeDemo &&
            this.mpClient &&
            typeof this.mpClient.sendDrxCommand === 'function'
          ) {
            this.world._drxLastDeployAt = this.world.time;
            const starterWep = WEAPON_DEFS[starterDef.defaultWeapon];
            this.mpClient.sendDrxCommand({
              action: 'deploy',
              unitObjectKey: starterDef.objectKey || `${faction === 'beast' ? 'beast' : 'human'}_${starterDef.id}`,
              weaponObjectKey: starterWep?.objectKey || '',
              spawnId: -1,
            });
          }
        } else {
          p.hp = p.maxHp || 250;
        }
      }
      if (this.hud) {
        this.hud.showMatchHud(this.world);
        this.hud.update(this.world, this.uiState, this.renderer, this.currentFps);
      }
      this.world.pushEvent(`Joined Team ${t} (${t === 1 ? 'Legion / Humans' : 'Horde / Beasts'})`, 'ally');
    }
    this._focusCanvas();
  }

  _handleWorldCommanderStateChanged(entered) {
    if (this._suppressCommanderCallback || !this.world) return;
    if (this.uiState.spectatorMode || this.world.player?.isSpectator) return;
    if (entered) {
      this.uiState.spectatorMode = false;
      this.uiState.mode = 'commander';
      this.uiState.autoWalk = false;
      this.uiState.hoverAimActive = false;
      this.uiState.pendingBuildId = null;
      this.uiState.pendingPowerId = null;
      this.uiState.dragBox = null;
      this._exitPointerLock();
      this.hud.hideLoadout();
      this.hud.els.scoreboardModal?.classList?.add('hidden');
      const hq = this.world.teams?.ally?.hq;
      if (hq) {
        this.uiState.rtsCamX = hq.x * 0.85;
        this.uiState.rtsCamZ = hq.z * 0.85;
      } else if (this.world.player) {
        this.uiState.rtsCamX = this.world.player.x;
        this.uiState.rtsCamZ = this.world.player.z;
      }
      this.sfx.play('ui_forward', 0.2);
      this.sfx.setMusicMode('commander', this.world.mapDef.id);
      if (
        this.mpClient &&
        this.mpClient.roomId &&
        !this.world.drxRemoteActive &&
        typeof this.mpClient.electCommander === 'function'
      ) {
        this.mpClient.electCommander();
      } else if (
        this.world.drxRemoteActive &&
        this.mpClient &&
        typeof this.mpClient.sendDrxCommand === 'function'
      ) {
        const teamNum = this.world.allyFaction === 'beast' ? 2 : 1;
        this.mpClient.sendDrxCommand({ action: 'request_commander', team: teamNum });
      }
      this.hud.update(this.world, this.uiState, this.renderer, this.currentFps);
      this._focusCanvas();
    } else if (this.uiState.mode === 'commander') {
      this.uiState.mode = 'warrior';
      this.uiState.hoverAimActive = true;
      this.uiState.pendingBuildId = null;
      this.uiState.pendingPowerId = null;
      this.uiState.dragBox = null;
      this.sfx.play('ui_forward', 0.18);
      this.sfx.setMusicMode('battle', this.world.mapDef.id);
      if (
        this.world.drxRemoteActive &&
        !this.world.isNativeDemo &&
        this.mpClient &&
        typeof this.mpClient.sendDrxCommand === 'function'
      ) {
        this.mpClient.sendDrxCommand({ action: 'resign_commander' });
        const p = this.world.player;
        const faction = this.world.allyFaction === 'beast' ? 'beast' : 'human';
        const def = p?.def || FACTIONS[faction]?.units?.[0];
        if (def) {
          const wepDef = p?.equippedWeapon || WEAPON_DEFS[def.defaultWeapon];
          this.world._drxLastDeployAt = this.world.time;
          this.world._drxConnectGraceUntil = (this.world.time || 0) + 3.5;
          this.world._drxAwaitingSpawnSnap = true;
          this.mpClient.sendDrxCommand({
            action: 'deploy',
            unitObjectKey: def.objectKey || `${faction}_${def.id}`,
            weaponObjectKey: wepDef?.objectKey || '',
            spawnId: -1,
          });
        }
      }
      this.hud.update(this.world, this.uiState, this.renderer, this.currentFps);
      this._focusCanvas();
    }
  }

  cycleSpectateTarget(dir = 1) {
    if (!this.world) return;
    const candidates = (this.world.units || []).filter(
      (u) => u && !u.isSpectator && !u.inCommanderSeat && !u.dead
    );
    if (candidates.length === 0) {
      this.uiState.specMode = 'freecam';
      this.uiState.specTargetUnit = null;
      return;
    }
    this.uiState.specMode = 'follow';
    let idx = this.uiState.specTargetUnit ? candidates.indexOf(this.uiState.specTargetUnit) : -1;
    if (idx === -1) {
      idx = dir > 0 ? 0 : candidates.length - 1;
    } else {
      idx = (idx + dir + candidates.length) % candidates.length;
    }
    this.uiState.specTargetUnit = candidates[idx] || null;
    if (this.uiState.specTargetUnit) {
      const name = this.uiState.specTargetUnit.remoteName || this.uiState.specTargetUnit.name || this.uiState.specTargetUnit.def?.name || `Unit #${this.uiState.specTargetUnit.id}`;
      this.world.pushEvent(`Spectating: ${name}`, 'ally');
    }
  }

  toggleSpecFreecam() {
    if (!this.world) return;
    if (this.uiState.specMode === 'freecam') {
      this.cycleSpectateTarget(1);
    } else {
      this.uiState.specMode = 'freecam';
      if (this.uiState.specTargetUnit) {
        this.uiState.specCamX = this.uiState.specTargetUnit.x;
        this.uiState.specCamY = (this.uiState.specTargetUnit.y || 20) + 4;
        this.uiState.specCamZ = this.uiState.specTargetUnit.z - 8;
      }
      this.uiState.specTargetUnit = null;
      this.world.pushEvent('Spectator Freecam Active', 'ally');
    }
  }

  toggleMode() {
    if (!this.world || !this.menuScreen.classList.contains('hidden')) return;
    if (this.uiState.spectatorMode || this.uiState.mode === 'spectator' || this.world.player?.isSpectator) {
      this.world.pushEvent('Join a team [1/2] before entering Warrior or Commander mode!', 'warn');
      return;
    }
    if (this.world.duelState?.active || this.world.endgameDuel?.active) {
      this.world.pushEvent('Commander RTS seat is disabled during 1v1 Duel Arena!', 'warn');
      return;
    }

    if (this.uiState.mode === 'warrior') {
      this.world.enterCommanderSeat(this.world.player);
    } else {
      this.world.exitCommanderSeat(this.world.player);
    }
  }

  _enterCommanderFromLoadout() {
    if (!this.world || !this.menuScreen.classList.contains('hidden')) return;
    if (this.uiState.spectatorMode || this.uiState.mode === 'spectator' || this.world.player?.isSpectator) {
      return;
    }
    this.world.autoCommander = false;
    this.world.enterCommanderSeat(this.world.player);
  }

  _rotatePendingBuilding(stepRad = Math.PI / 4) {
    const twoPi = Math.PI * 2;
    this.uiState.pendingBuildYaw = (((this.uiState.pendingBuildYaw || 0) + stepRad) % twoPi + twoPi) % twoPi;
    this.sfx.play('ui_click', 0.14);
  }

  _canHumanBlock(p) {
    return Boolean(this.world && typeof this.world.canUnitRaiseBlock === 'function' && this.world.canUnitRaiseBlock(p));
  }

  _isHumanBlockingHeld(p) {
    return Boolean(this.mouseDownR && this._canHumanBlock(p));
  }

  _lockBlockingUnitState(p) {
    if (!p) return;
    p.blocking = true;
    p.interruptWindup = 0;
    if (this.world && typeof this.world.cancelComboRecovery === 'function') {
      this.world.cancelComboRecovery(p);
    } else {
      p.activeSwing = null;
      p.queuedFlurry = false;
      p.actionAnimTimer = 0;
    }
    p.sprinting = false;
    p.autoRunTimer = 0;
    p.autoRunning = false;
    p.moveDirX = 0;
    p.moveDirZ = 0;
    p.isMoving = false;
    p.knockVx = 0;
    p.knockVz = 0;
    p._drxVx = 0;
    p._drxVz = 0;
  }

  _activateWarriorRightMouse(viaCtrlClick = false, clientX = null, clientY = null) {
    if (typeof clientX === 'number') this.lastClientX = clientX;
    if (typeof clientY === 'number') this.lastClientY = clientY;
    this.uiState.hoverAimActive = true;
    this._tryRequestPointerLock();
    this.mouseDownR = true;
    this._rmbViaCtrlClick = Boolean(viaCtrlClick);

    const p = this.world?.player;
    if (!p || p.dead) return;
    if (this._canHumanBlock(p)) {
      this._lockBlockingUnitState(p);
    } else if (p.activeSlot === 1 && p.faction === 'beast') {
      // Authentic Savage 2.0e/XR/DRX asymmetry: Beasts pounce-leap on RMB in Slot [1] Melee
      // and cancel post-swing combo recovery (resetting to swing 1 if before 4th-swing exhaustion)!
      const mv = this._getPlayerMoveWorldVector(p);
      // Official game64.so Phys_Walk (0x175eff): set PS_LEAP_LOCKED immediately on ground press
      // (even if water/stamina rejects the leap), while leaving it unlocked if pressed mid-air so
      // holding RMB before Jump landing fires Leap on frame 1 of touchdown!
      const wasGrounded = Boolean(p.onGround);
      const leaped = !this._leapRmbLocked && this.world.triggerLeap(p, mv.x, mv.z);
      if (leaped || wasGrounded) {
        this._leapRmbLocked = true;
      }
      if (!leaped && !p.comboExhausted && typeof this.world.cancelComboRecovery === 'function') {
        this.world.cancelComboRecovery(p);
      }
      if (this.mpClient) {
        if (
          leaped &&
          this.world.drxRemoteActive &&
          !this.world.isNativeDemo &&
          typeof this.mpClient.sendDrxInput === 'function'
        ) {
          this._drxLeapPressPending = true;
          const nowLeap = typeof performance !== 'undefined' ? performance.now() : Date.now();
          if (!this._lastDrxInputSentMs || nowLeap - this._lastDrxInputSentMs >= 12) {
            const deltaMs = this._lastDrxInputSentMs ? clamp(Math.round(nowLeap - this._lastDrxInputSentMs), 12, 255) : 16;
            this._lastDrxInputSentMs = nowLeap;
            this._drxLeapPressPending = false;
            const axes = this._getPlayerMoveAxes();
            const cseq = ++this._drxClientInputSeq;
            if (p._drxJustSnapped) {
              p._drxJustSnapped = false;
              this._drxPrevSentPosX = p.x;
              this._drxPrevSentPosZ = p.z;
              p._drxReconcileShiftX = 0;
              p._drxReconcileShiftZ = 0;
            }
            const dx = this._drxPrevSentPosX !== null ? (p.x - this._drxPrevSentPosX) - (p._drxReconcileShiftX || 0) : 0;
            const dz = this._drxPrevSentPosZ !== null ? (p.z - this._drxPrevSentPosZ) - (p._drxReconcileShiftZ || 0) : 0;
            p._drxReconcileShiftX = 0;
            p._drxReconcileShiftZ = 0;
            this._drxPrevSentPosX = p.x;
            this._drxPrevSentPosZ = p.z;
            const vyImpulse = this._drxPrevOnGround !== false && !p.onGround && (p.vy || 0) > 0.1 ? p.vy : 0;
            this._drxPrevOnGround = Boolean(p.onGround);
            if (typeof this.world.recordDrxInput === 'function') {
              this.world.recordDrxInput({ seq: cseq, dtSec: deltaMs / 1000, x: p.x, y: p.y, z: p.z, dx, dz, vyImpulse, onGround: Boolean(p.onGround) });
            }
            this.mpClient.sendDrxInput({
              clientSeq: cseq,
              deltaMs,
              yaw: p.yaw,
              pitch: p.pitch,
              fwd: axes.fwd,
              strafe: axes.strafe,
              buttons: 2,
            });
          }
        } else if (this.mpClient.roomId) {
          this.mpClient.sendCombatEvent({ kind: 'leap', dx: mv.x, dy: 0, dz: mv.z });
        }
      }
    }
  }

  _selectWeaponSlot(slot) {
    if (!this.world || !this.world.player) return;
    const p = this.world.player;
    if (p.blocking || this._isHumanBlockingHeld(p)) return;
    if (slot === 1 || slot === 2) {
      if (
        slot === 2 &&
        ((this.world.duelState?.active && this.world.duelState.meleeOnly) ||
          (this.world.endgameDuel?.active && this.world.endgameDuel.meleeOnly))
      ) {
        this.world.pushEvent('Melee-Only Duel Ruleset active!', 'warn');
        return;
      }
      this.lastCombatSlot = slot;
      p.activeSlot = slot;
      p._localSlotSelectUntil = (this.world.time || 0) + 0.45;
      if (
        this.world.drxRemoteActive &&
        !this.world.isNativeDemo &&
        this.mpClient &&
        typeof this.mpClient.sendDrxCommand === 'function'
      ) {
        this.mpClient.sendDrxCommand({ action: 'inv_select', slot: slot - 1 });
      }
      if (this.hud?.els?.slot1Btn?.classList && this.hud?.els?.slot2Btn?.classList) {
        this.hud.els.slot1Btn.classList.toggle('active', slot === 1);
        this.hud.els.slot2Btn.classList.toggle('active', slot === 2);
      }
      return;
    }
    if (slot === 5 || slot === 4 || slot === 3) {
      p.activeSlot = slot;
      p._localSlotSelectUntil = (this.world.time || 0) + 0.25;
      if (
        this.world.drxRemoteActive &&
        !this.world.isNativeDemo &&
        this.mpClient &&
        typeof this.mpClient.sendDrxCommand === 'function'
      ) {
        this.mpClient.sendDrxCommand({ action: 'inv_select', slot: slot - 1 });
      }
      if (typeof this.world.activateInventorySlot === 'function') {
        this.world.activateInventorySlot(p, slot);
      } else if (slot === 5) {
        this.world.useSlot5Item(p);
      } else if (slot === 4) {
        this.world.useSlot4Item(p);
      } else {
        this.world.useSlot3Kit(p);
      }
      // Return to active Melee [1] or Ranged [2] combat slot after activating utility/tactical/pack item
      p.activeSlot = this.lastCombatSlot || 1;
    }
  }

  _dropInventorySlot(slotNum = null) {
    if (!this.world || !this.world.player || this.world.player.dead) return null;
    if (this.world.isNativeDemo) return null;
    return this.world.dropInventorySlot(this.world.player, slotNum);
  }

  _swapInventorySlots(slotA, slotB) {
    if (!this.world || !this.world.player || this.world.player.dead) return null;
    if (this.world.isNativeDemo) return null;
    return this.world.swapInventorySlots(this.world.player, slotA, slotB);
  }

  _toggleLoadoutModal() {
    if (!this.world) return;
    if (!this.hud.els.loadoutModal.classList.contains('hidden')) {
      this.hud.hideLoadout();
      this._focusCanvas();
    } else {
      const p = this.world.player;
      if (this.uiState.mode === 'warrior' && p && !p.dead) {
        const chk = this.world.canEnterLoadoutAtHQ(p);
        if (!chk.allowed) {
          this.sfx.play('ui_back', 0.18);
          this.world.pushEvent(chk.reason, 'enemy');
          return;
        }
        // Pull warrior inside the HQ/structure off the battlefield while in Loadout screen
        p._inLoadoutScreen = true;
        p.inCommanderSeat = true;
        if (this.world.drxRemoteActive && this.mpClient && typeof this.mpClient.sendDrxCommand === 'function') {
          this.mpClient.sendDrxCommand({ action: 'enter_loadout' });
        }
      }
      this._exitPointerLock();
      this.hud.openLoadout(this.world);
      if (this.world?.tutorialState?.active && !this.world.tutorialState.completed && this.world.tutorialState.stepIndex === 4) {
        this.world.advanceTutorialStep();
      }
    }
  }

  _deployPlayerUnit(classId, spawnId, weaponId, itemId, utilityId = null) {
    if (!this.world || !this.world.player) return;
    if (this.world.player.dead && ((this.world.player.respawnTimer || 0) > 0 || this.world.player.drxRespawnFlag === 1)) {
      this.sfx.play('ui_back', 0.16);
      return;
    }
    const isLiveDrx = Boolean(this.world.drxRemoteActive && !this.world.isNativeDemo);
    if (isLiveDrx) {
      const f = FACTIONS[this.world.allyFaction] || FACTIONS.human;
      const reqU = f.units.find((u) => u.id === classId);
      if (!reqU || !this.world.isDrxLoadoutObjectUnlocked(reqU.objectKey, 'unit', reqU)) {
        classId = f.units[0].id;
      }
      const reqW = WEAPON_DEFS[weaponId];
      if (!reqW || !this.world.isDrxLoadoutObjectUnlocked(reqW.objectKey, 'weapon', reqW)) {
        weaponId = this.world.allyFaction === 'beast' ? 'spit' : 'bow';
      }
    }
    if (
      this.world.drxRemoteActive &&
      !this.world.isNativeDemo &&
      this.world.drxServerTeam === 0 &&
      this.world.drxTeamBlockedReason &&
      !(Number(this.world.drxTeamCooldownSec || 0) > 0)
    ) {
      this.world.pushEvent(`[DRX] Cannot spawn yet: ${this.world.drxTeamBlockedReason}`, 'warn');
      this.hud?.hideLoadout?.();
      this.hud?.openTeamLobby?.(this.world);
      return;
    }
    const res = this.world.redeployUnit(
      this.world.player,
      classId,
      spawnId,
      weaponId,
      itemId,
      utilityId
    );
    if (res.ok) {
      this.world.player._inLoadoutScreen = false;
      if (
        this.world.drxRemoteActive &&
        !this.world.isNativeDemo &&
        this.mpClient &&
        typeof this.mpClient.sendDrxCommand === 'function'
      ) {
        this.world._drxLastDeployAt = this.world.time;
        this.world._drxConnectGraceUntil =
          (this.world.time || 0) + Math.max(4.5, Number(this.world.drxTeamCooldownSec || 0) + 4.5);
        this.world._drxAwaitingSpawnSnap = true;
        this.world.player.isSpectator = false;
        this.world.player.inCommanderSeat = false;
        this.uiState.spectatorMode = false;
        if (this.uiState.mode === 'spectator') {
          this.uiState.mode = 'warrior';
        }
        const unitDef = this.world.player.def;
        const unitObjectKey =
          unitDef?.objectKey ||
          `${this.world.player.faction === 'beast' ? 'beast' : 'human'}_${unitDef?.id || classId}`;
        const wepDef = this.world.player.equippedWeapon || WEAPON_DEFS[weaponId];
        const weaponObjectKey = wepDef?.objectKey || '';
        const spawnBldg =
          spawnId != null
            ? (this.world.buildings || []).find(
                (b) => Number(b.id) === Number(spawnId) || Number(b.drxEntId) === Number(spawnId)
              )
            : null;
        const spawnTargetId =
          spawnBldg && spawnBldg.drxEntId != null ? Number(spawnBldg.drxEntId) : -1;
        const drxItems = [];
        const pushDrxItem = (slotIdx, itemKeyId) => {
          const itDef = itemKeyId ? TACTICAL_ITEMS[itemKeyId] : null;
          if (itDef?.objectKey && this.world.isDrxLoadoutObjectUnlocked(itDef.objectKey, 'item', itDef)) {
            drxItems.push({ slot: slotIdx, objectKey: itDef.objectKey });
          }
        };
        pushDrxItem(2, this.world.player.utilityItemId);
        pushDrxItem(3, this.world.player.tacticalItemId);
        pushDrxItem(4, this.world.player.packItemId);
        this.mpClient.sendDrxCommand({
          action: 'deploy',
          unitObjectKey,
          weaponObjectKey,
          items: drxItems,
          spawnId: spawnTargetId,
        });
      }
      if (this.uiState.mode === 'commander') {
        this.uiState.mode = 'warrior';
        this.sfx.setMusicMode('battle', this.world.mapDef.id);
      }
      this.uiState.autoWalk = false;
      this.lastCombatSlot = this.world.player.activeSlot;
      this.sfx.play('buy', 0.22);
      this.sfx.play('respawn', 0.25);
      this.hud.hideLoadout();
      this.uiState.hoverAimActive = this.uiState.mode === 'warrior';
      this._focusCanvas();
    } else if (res.reason) {
      this.sfx.play('ui_back', 0.18);
      this.world.pushEvent(res.reason, 'enemy');
    }
  }

  _issueQuickRally() {
    if (!this.world) return;
    let rx = 0;
    let rz = 0;
    if (this.uiState.mode === 'commander') {
      const hit = this._screenToTerrain(this.uiState.mouseX, this.uiState.mouseY);
      if (hit) {
        rx = hit.x;
        rz = hit.z;
      } else {
        rx = this.uiState.rtsCamX;
        rz = this.uiState.rtsCamZ;
      }
    } else if (this.world.player) {
      rx = this.world.player.x + Math.sin(this.world.player.yaw) * 18;
      rz = this.world.player.z + Math.cos(this.world.player.yaw) * 18;
    }
    this.world.teams.ally.rally = { x: rx, z: rz, until: this.world.time + 22 };
    this.world.aoeZones.push({
      x: rx,
      y: this.world.heightAt(rx, rz),
      z: rz,
      radius: 10,
      color: [0.98, 0.80, 0.25],
      life: 1.4,
      maxLife: 1.4,
    });
    this.sfx.play('horn', 0.24);
    this.sfx.play(
      this.world.allyFaction === 'beast' ? 'cmd_attack_beast' : 'cmd_attack_human',
      0.24
    );
    this.world.pushEvent('3D Rally Beacon Pillar projected for allied squads!', 'ally');
  }

  _handleMinimapClick(wx, wz, button) {
    if (!this.world) return;
    const half = this.world.worldHalf || WORLD_HALF;
    if (button === 2 && this.uiState.mode === 'commander') {
      this._issueRTSRightClickAtWorld(wx, wz);
    } else {
      this.uiState.rtsCamX = clamp(wx, -half + 10, half - 10);
      this.uiState.rtsCamZ = clamp(wz, -half + 10, half - 10);
    }
  }

  _onKeyDown(e) {
    const kb = this.settings?.keybinds || DEFAULT_KEYBINDS;
    if (e.code === 'Backquote' || e.code === kb.console) {
      e.preventDefault();
      this._exitPointerLock();
      this._toggleConsoleModal();
      return;
    }

    if (this.hud && typeof this.hud.isLoadingScreenOpen === 'function' && this.hud.isLoadingScreenOpen()) {
      if (e.code === 'Escape') {
        e.preventDefault();
        this._cancelActiveLoading();
      }
      return;
    }

    // Allow Enter / M / N / O / Escape on Main Menu
    if (!this.menuScreen.classList.contains('hidden')) {
      if (e.code === 'Escape') {
        const conModal = document.getElementById('console-modal');
        if (conModal && !conModal.classList.contains('hidden')) {
          this._toggleConsoleModal(false);
          return;
        }
        const optModal = document.getElementById('options-modal');
        if (optModal && !optModal.classList.contains('hidden')) {
          this._toggleOptionsModal(false);
        }
        return;
      }
      if (e.code === 'KeyO' && document.activeElement?.tagName !== 'INPUT') {
        this._toggleOptionsModal();
        return;
      }
      if (e.code === 'Enter' && document.activeElement?.tagName !== 'SELECT') {
        const startBtn = document.getElementById('start-match-btn');
        if (startBtn) startBtn.click();
      } else if (e.code === 'KeyM') {
        if (e.shiftKey) this.sfx.toggleMute();
        else this.sfx.toggleMusic();
        this._refreshMenuAudioBar();
      } else if (e.code === 'KeyN') {
        this.sfx.nextTrack();
        this._refreshMenuAudioBar();
      }
      return;
    }

    // Clear sticky char keys if macOS Command key is held
    if (e.metaKey) return;

    // In-game chat bar ([Enter] to open/send, [Escape] to cancel)
    if (this.hud && typeof this.hud.isChatOpen === 'function' && this.hud.isChatOpen()) {
      if (e.code === 'Enter') {
        e.preventDefault();
        const txt = this.hud.readAndClearChatInput();
        this.hud.closeChatBar();
        if (txt) {
          let sentToDrx = false;
          if (this.mpClient && typeof this.mpClient.sendDrxChat === 'function') {
            sentToDrx = Boolean(this.mpClient.sendDrxChat(txt) && this.world?.drxRemoteActive);
          }
          if (!sentToDrx) {
            if (this.world) this.world.pushEvent(`[CHAT] You: ${txt}`, 'chat');
            if (this.hud && typeof this.hud.appendConsoleLog === 'function') {
              this.hud.appendConsoleLog(`[CHAT] You: ${txt}`);
            }
          }
        }
      } else if (e.code === 'Escape') {
        e.preventDefault();
        this.hud.closeChatBar();
      }
      return;
    }

    if (
      e.code === 'Enter' &&
      this.hud &&
      !this.hud.isModalOpen() &&
      document.activeElement?.tagName !== 'INPUT' &&
      document.activeElement?.tagName !== 'TEXTAREA'
    ) {
      e.preventDefault();
      this._exitPointerLock();
      this.hud.openChatBar();
      return;
    }

    if (
      e.code === 'KeyY' &&
      this.hud &&
      !this.hud.isModalOpen() &&
      !this.hud.isChatOpen() &&
      document.activeElement?.tagName !== 'INPUT' &&
      document.activeElement?.tagName !== 'TEXTAREA'
    ) {
      e.preventDefault();
      this._exitPointerLock();
      this.hud.openChatBar('/team ');
      return;
    }

    if (e.code === 'KeyM') {
      if (e.shiftKey) {
        const on = this.sfx.toggleMute();
        if (this.world) this.world.pushEvent(on ? 'Master Audio Enabled' : 'Master Audio Muted', 'ally');
      } else {
        const on = this.sfx.toggleMusic();
        const st = this.sfx.getAudioStatus();
        if (this.world) {
          this.world.pushEvent(
            on ? `Music ON — ${st.trackTitle}` : 'Background Music Muted',
            'ally'
          );
        }
      }
      this._refreshMenuAudioBar();
      return;
    }
    if (e.code === 'KeyN') {
      const tr = this.sfx.nextTrack();
      if (this.world && tr) {
        this.world.pushEvent(`Now Playing: ${tr.title}`, 'ally');
      }
      this._refreshMenuAudioBar();
      return;
    }

    this.keys.add(e.code);
    if (e.key && e.key.length === 1) {
      this.keys.add(`char:${e.key.toLowerCase()}`);
    }

    if (
      !this.hud.isModalOpen() &&
      (e.code === 'Space' ||
        e.code === 'ArrowUp' ||
        e.code === 'ArrowDown' ||
        e.code === 'ArrowLeft' ||
        e.code === 'ArrowRight' ||
        e.code === 'Tab')
    ) {
      e.preventDefault();
    }

    if (e.code === 'KeyH') {
      this._exitPointerLock();
      this.hud.toggleHelp();
      return;
    }
    if (e.code === 'KeyO') {
      this._exitPointerLock();
      this._toggleOptionsModal();
      return;
    }
    if (e.code === 'Escape') {
      if (this.uiState.pendingBuildId || this.uiState.pendingPowerId) {
        this.uiState.pendingBuildId = null;
        this.uiState.pendingPowerId = null;
        return;
      }
      const conModal = document.getElementById('console-modal');
      if (conModal && !conModal.classList.contains('hidden')) {
        this._toggleConsoleModal(false);
        this._focusCanvas();
        return;
      }
      const optModal = document.getElementById('options-modal');
      if (optModal && !optModal.classList.contains('hidden')) {
        this._toggleOptionsModal(false);
        this._focusCanvas();
        return;
      }
      const sbModal = document.getElementById('scoreboard-modal');
      if (sbModal && !sbModal.classList.contains('hidden')) {
        this._toggleScoreboardModal(false);
        this._focusCanvas();
        return;
      }
      const voiceMenu = document.getElementById('voice-callout-menu');
      if (voiceMenu && !voiceMenu.classList.contains('hidden')) {
        this._toggleVoiceCalloutMenu(false);
        this._focusCanvas();
        return;
      }
      if (!this.hud.els.helpModal.classList.contains('hidden')) {
        this.hud.toggleHelp(false);
        this._focusCanvas();
        return;
      }
      if (!this.hud.els.loadoutModal.classList.contains('hidden')) {
        this.hud.hideLoadout();
        this._focusCanvas();
        return;
      }
      const lobbyModal = document.getElementById('team-lobby-modal');
      if (lobbyModal && !lobbyModal.classList.contains('hidden')) {
        this.hud.hideTeamLobby();
        this._focusCanvas();
        return;
      }
      const igmModal = document.getElementById('ingamemenu-modal');
      if (igmModal && !igmModal.classList.contains('hidden')) {
        this.hud.hideInGameMenu();
        this._focusCanvas();
        return;
      }
      this.uiState.hoverAimActive = false;
      this._exitPointerLock();
      this.hud.openInGameMenu();
      return;
    }

    const sbModalEl = document.getElementById('scoreboard-modal');
    if (e.code === 'Tab' && sbModalEl && !sbModalEl.classList.contains('hidden')) {
      e.preventDefault();
      this._toggleScoreboardModal(false);
      this._focusCanvas();
      return;
    }

    if (!this.hud.els.loadoutModal.classList.contains('hidden')) {
      if (e.code === 'Enter') {
        e.preventDefault();
        this.hud.deploySelectedLoadout(this.world);
        return;
      }
      if (e.code === 'KeyC') {
        e.preventDefault();
        this._enterCommanderFromLoadout();
        return;
      }
      if (e.code === 'KeyB' && (!this.world?.player?.dead || this.uiState.mode === 'commander')) {
        e.preventDefault();
        this.hud.hideLoadout();
        this._focusCanvas();
        return;
      }
    }

    if (this.hud.isModalOpen()) return;

    if (this.world?.activeVote?.active) {
      if (e.code === 'F1') {
        e.preventDefault();
        this.world.castVote(true);
        return;
      }
      if (e.code === 'F2') {
        e.preventDefault();
        this.world.castVote(false);
        return;
      }
    }

    // Voice Callout Menu [T] & Digit1-Digit6 quick-chat interception
    const voiceMenuEl = document.getElementById('voice-callout-menu');
    const voiceMenuOpen = Boolean(voiceMenuEl && !voiceMenuEl.classList.contains('hidden'));
    if (e.code === 'KeyT' || e.code === kb.voice) {
      this._toggleVoiceCalloutMenu();
      return;
    }
    if (voiceMenuOpen) {
      const vIdx = ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6'].indexOf(e.code);
      if (vIdx >= 0) {
        e.preventDefault();
        const calloutIds = [
          'need_medic',
          'attack_base',
          'defend_base',
          'need_gold',
          'enemy_spotted',
          'incoming_siege',
        ];
        if (this.world?.player) {
          this.world.issueVoiceCallout(this.world.player, calloutIds[vIdx]);
        }
        this._toggleVoiceCalloutMenu(false);
        return;
      }
    }

    if (e.code === 'Tab') {
      e.preventDefault();
      if ((this.world?.duelState?.active || this.world?.endgameDuel?.active) && !e.shiftKey) {
        this.world.nextDuelChallenger();
      } else {
        this._exitPointerLock();
        this._toggleScoreboardModal();
      }
      return;
    }

    if (this.uiState.spectatorMode || this.uiState.mode === 'spectator') {
      if (e.code === 'Space') {
        e.preventDefault();
        this.toggleSpecFreecam();
        return;
      }
      if (e.code === 'ArrowLeft' || e.code === 'BracketLeft') {
        e.preventDefault();
        this.cycleSpectateTarget(-1);
        return;
      }
      if (e.code === 'ArrowRight' || e.code === 'BracketRight') {
        e.preventDefault();
        this.cycleSpectateTarget(1);
        return;
      }
      if (e.code === 'KeyV') {
        e.preventDefault();
        this.uiState.specFollowMode =
          this.uiState.specFollowMode === 'firstperson' ? 'thirdperson' : 'firstperson';
        if (this.world) this.world.pushEvent(`Spectator view: ${this.uiState.specFollowMode}`, 'ally');
        return;
      }
      if (e.code === 'Digit1') {
        e.preventDefault();
        this.setTeam(1);
        return;
      }
      if (e.code === 'Digit2') {
        e.preventDefault();
        this.setTeam(2);
        return;
      }
    }

    if (e.code === 'KeyC' || e.code === kb.commander) {
      this.toggleMode();
      return;
    }
    if (e.code === 'KeyB' || e.code === 'KeyL' || e.code === kb.armory) {
      this._toggleLoadoutModal();
      return;
    }
    if (e.code === 'Space' && this.uiState.mode === 'warrior' && this.world?.player?.dead && !this.world.matchOver) {
      e.preventDefault();
      this.setSpectatorMode(true);
      return;
    }
    if (e.code === 'KeyG') {
      this._issueQuickRally();
      return;
    }

    if (this.uiState.mode === 'warrior') {
      const p = this.world?.player;
      if (!p || p.dead) return;
      const isHumanBlocking = Boolean(p.blocking || this._isHumanBlockingHeld(p));
      if (e.code === 'KeyV') {
        this.uiState.forceThirdPerson = !this.uiState.forceThirdPerson;
        return;
      }
      if (e.code === 'Equal' || e.code === 'NumLock') {
        this.uiState.autoWalk = !this.uiState.autoWalk;
        return;
      }
      if (this._isMoveForward() || this._isMoveBackward()) {
        this.uiState.autoWalk = false;
      }
      if (isHumanBlocking) {
        return;
      }
      if (e.code === 'Digit1' || e.key === '1' || e.key === '&') this._selectWeaponSlot(1);
      else if (e.code === 'Digit2' || e.key === '2' || e.key === 'é') this._selectWeaponSlot(2);
      else if (e.code === 'Digit3' || e.key === '3' || e.key === '"') {
        if (e.shiftKey) this._swapInventorySlots(3, 4);
        else this._selectWeaponSlot(3);
      } else if (e.code === 'Digit4' || e.key === '4' || e.key === "'") {
        if (e.shiftKey) this._swapInventorySlots(4, 5);
        else this._selectWeaponSlot(4);
      } else if (e.code === 'Digit5' || e.key === '5' || e.key === '(') {
        if (e.shiftKey) this._swapInventorySlots(5, 3);
        else this._selectWeaponSlot(5);
      } else if (e.code === 'Digit6' || e.key === '6') {
        this._selectWeaponSlot(3);
      } else if (e.code === 'Digit7' || e.key === '7') {
        this._selectWeaponSlot(4);
      } else if (e.code === 'Digit8' || e.key === '8') {
        this._selectWeaponSlot(5);
      } else if (e.code === 'Digit9' || e.key === '9' || e.code === 'Backspace') {
        this._dropInventorySlot(null);
      } else if (e.code === 'KeyF' || e.code === kb.interrupt) {
        this.world.triggerInterrupt(p);
        if (this.mpClient && this.mpClient.roomId) {
          this.mpClient.sendCombatEvent({ kind: 'interrupt', dx: 0, dy: 0, dz: 1 });
        }
      } else if (
        (e.code === 'Space' || e.code === kb.jump) &&
        !e.repeat &&
        !this._jumpKeyLocked &&
        p.onGround &&
        p.stunTimer <= 0 &&
        !p.blocking
      ) {
        const mv = this._getPlayerMoveWorldVector(p);
        if (this.world.triggerUnitJump(p, mv.x, mv.z)) {
          this._jumpKeyLocked = true;
          if (this.mpClient) {
            if (this.world.drxRemoteActive && !this.world.isNativeDemo && typeof this.mpClient.sendDrxInput === 'function') {
              this._drxJumpPressPending = true;
            } else if (this.mpClient.roomId) {
              this.mpClient.sendCombatEvent({ kind: 'jump', dx: mv.x, dy: 0, dz: mv.z });
            }
          }
        }
      }
    } else if (this.uiState.mode === 'commander' && this.world) {
      const f = FACTIONS[this.world.allyFaction];
      const digitIdx = [
        'Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5',
        'Digit6', 'Digit7', 'Digit8', 'Digit9', 'Digit0',
      ].indexOf(e.code);
      if (digitIdx >= 0 && f.buildings[digitIdx]) {
        const nextId = f.buildings[digitIdx].id;
        this.uiState.pendingPowerId = null;
        if (this.uiState.pendingBuildId !== nextId) {
          this.uiState.pendingBuildYaw = 0;
        }
        this.uiState.pendingBuildId = nextId;
      } else if (e.code === 'BracketLeft' && this.uiState.pendingBuildId) {
        this._rotatePendingBuilding(-Math.PI / 4);
      } else if (e.code === 'BracketRight' && this.uiState.pendingBuildId) {
        this._rotatePendingBuilding(Math.PI / 4);
      } else if (e.code === 'KeyR' && this.uiState.pendingBuildId) {
        this._rotatePendingBuilding(Math.PI / 4);
      } else if (e.code === 'KeyQ' && !this.keys.has('char:q')) {
        // On AZERTY physical 'A' emits KeyQ (char:a), whereas physical 'Q' emits KeyA (char:q)
        this.uiState.pendingBuildId = null;
        this.uiState.pendingPowerId = 'heal';
      } else if (e.code === 'KeyQ' && e.key.toLowerCase() === 'q') {
        this.uiState.pendingBuildId = null;
        this.uiState.pendingPowerId = 'heal';
      } else if (e.code === 'KeyW' && e.altKey) {
        this.uiState.pendingBuildId = null;
        this.uiState.pendingPowerId = 'fury';
      } else if (e.code === 'KeyE') {
        this.uiState.pendingBuildId = null;
        this.uiState.pendingPowerId = 'swift';
      } else if (e.code === 'KeyR') {
        this.uiState.pendingBuildId = null;
        this.uiState.pendingPowerId = 'rally';
      }
    }
  }

  _onKeyUp(e) {
    this.keys.delete(e.code);
    const kbJump = this.uiState?.keybinds?.jump;
    if (e.code === 'Space' || (kbJump && e.code === kbJump)) {
      this._jumpKeyLocked = false;
    }
    if (e.key && e.key.length === 1) {
      this.keys.delete(`char:${e.key.toLowerCase()}`);
    }
    if (e.code === 'MetaLeft' || e.code === 'MetaRight') {
      for (const k of Array.from(this.keys)) {
        if (k.startsWith('char:')) this.keys.delete(k);
      }
    }
  }

  _onCanvasMouseDown(e) {
    this.sfx.unlock();
    this._focusCanvas();
    if (!this.menuScreen.classList.contains('hidden') || this.hud.isModalOpen() || !this.world) {
      return;
    }

    this.lastClientX = e.clientX;
    this.lastClientY = e.clientY;

    if (this.uiState.spectatorMode || this.uiState.mode === 'spectator') {
      if (e.button === 0 || e.button === 2) {
        this.uiState.hoverAimActive = true;
        this._tryRequestPointerLock();
        if (e.button === 0) this.mouseDownL = true;
        if (e.button === 2) this.mouseDownR = true;
      }
      return;
    }

    if (this.uiState.mode === 'warrior') {
      if (this.world?.player?.dead && e.button === 0 && !this.world.matchOver) {
        this._tryInstantPlayerRespawn();
        return;
      }
      const isRightBtn = e.button === 2 || (e.button === 0 && Boolean(e.ctrlKey));
      if (isRightBtn) {
        this._activateWarriorRightMouse(Boolean(e.button === 0 && e.ctrlKey), e.clientX, e.clientY);
      } else if (e.button === 0) {
        this.uiState.hoverAimActive = true;
        this._tryRequestPointerLock();
        this.mouseDownL = true;
        this._drxAttackPressPending = true;
        if (!this._isHumanBlockingHeld(this.world.player)) {
          this._performPlayerAttack();
        }
      }
      return;
    }

    // Commander RTS mouse handling
    const rect = this.glCanvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;

    if (e.button === 2 || (e.button === 0 && Boolean(e.ctrlKey))) {
      if (this.uiState.pendingBuildId || this.uiState.pendingPowerId) {
        this.uiState.pendingBuildId = null;
        this.uiState.pendingPowerId = null;
        return;
      }
      const hit = this._screenToTerrain(sx, sy);
      if (hit) this._issueRTSRightClickAtWorld(hit.x, hit.z);
      return;
    }

    if (e.button === 0) {
      const hit = this._screenToTerrain(sx, sy);
      if (this.uiState.pendingBuildId && hit) {
        const yaw = this.uiState.pendingBuildYaw || 0;
        const check = this.world.canPlaceBuilding('ally', this.uiState.pendingBuildId, hit.x, hit.z, yaw);
        if (check.valid && this.world.placeBuilding('ally', this.uiState.pendingBuildId, hit.x, hit.z, yaw)) {
          if (
            this.world.drxRemoteActive &&
            this.mpClient &&
            typeof this.mpClient.sendDrxCommand === 'function'
          ) {
            const bDef = FACTIONS[this.world.allyFaction]?.buildings?.find(
              (b) => b.id === this.uiState.pendingBuildId
            );
            if (bDef?.objectKey) {
              this.mpClient.sendDrxCommand({
                action: 'spawn_bld',
                objectKey: bDef.objectKey,
                x: hit.x,
                y: hit.y ?? this.world.heightAt(hit.x, hit.z),
                z: hit.z,
                yaw,
              });
              const selWorkerIds = (this.world.units || [])
                .filter((u) => u.team === 'ally' && u.isWorker && !u.dead && u.selected && u.drxEntId != null)
                .map((u) => u.drxEntId);
              if (selWorkerIds.length > 0) {
                this._pendingDrxBuildAssign = {
                  x: hit.x,
                  z: hit.z,
                  workerIds: selWorkerIds,
                  expiresAt: performance.now() + 4500,
                };
              }
            }
          }
          this.uiState.buildBlockReason = '';
          if (!e.shiftKey) this.uiState.pendingBuildId = null;
        } else if (!check.valid) {
          this.uiState.buildBlockReason = check.reason || 'Site obstructed.';
          this.world.pushEvent(check.reason || 'Cannot place structure here!', 'enemy');
          this.sfx.play('place_error', 0.24);
        }
        return;
      }
      if (this.uiState.pendingPowerId && hit) {
        if (this.world.castCommanderPower('ally', this.uiState.pendingPowerId, hit.x, hit.z)) {
          this.uiState.pendingPowerId = null;
        }
        return;
      }
      this.uiState.dragBox = { x0: sx, y0: sy, x1: sx, y1: sy };
    }
  }

  _isEventOverHudWidget(target) {
    if (!target || typeof target.closest !== 'function') return false;
    return Boolean(
      target.closest('.taskbar-center-dock') ||
        target.closest('.team-status-dock') ||
        target.closest('.warrior-left-dock') ||
        target.closest('.warrior-right-dock') ||
        target.closest('#commander-hud') ||
        target.closest('#minimap-panel') ||
        target.closest('.modal-panel')
    );
  }

  _onMouseMove(e) {
    const rect = this.glCanvas.getBoundingClientRect();
    this.uiState.mouseX = e.clientX - rect.left;
    this.uiState.mouseY = e.clientY - rect.top;
    this.mouseOverHud = this._isEventOverHudWidget(e.target);

    const prevX = this.lastClientX;
    const prevY = this.lastClientY;
    this.lastClientX = e.clientX;
    this.lastClientY = e.clientY;

    if (
      (this.uiState.spectatorMode || this.uiState.mode === 'spectator') &&
      this.menuScreen.classList.contains('hidden') &&
      !this.hud.isModalOpen()
    ) {
      const userSens = clamp(Number(this.settings?.sensitivity) || 1.0, 0.25, 2.5);
      const invertSign = this.settings?.invertY ? -1 : 1;
      const sens = 0.0028 * userSens;
      let dx = e.movementX || 0;
      let dy = e.movementY || 0;
      if (dx === 0 && dy === 0 && prevX !== null && prevY !== null) {
        dx = clamp(e.clientX - prevX, -75, 75);
        dy = clamp(e.clientY - prevY, -75, 75);
      }
      if (
        this.uiState.pointerLocked ||
        this.mouseDownL ||
        this.mouseDownR ||
        (this.uiState.hoverAimActive && !this.mouseOverHud)
      ) {
        this.uiState.specYaw = wrapAngle((this.uiState.specYaw || 0) - dx * sens);
        this.uiState.specPitch = clamp(
          (this.uiState.specPitch || 0) - dy * sens * invertSign,
          -1.4,
          1.4
        );
      }
    } else if (
      this.uiState.mode === 'warrior' &&
      this.menuScreen.classList.contains('hidden') &&
      !this.hud.isModalOpen() &&
      this.world?.player &&
      !this.world.player.dead
    ) {
      const p = this.world.player;
      if (typeof e.buttons === 'number' && (e.buttons & 2) !== 0 && !this.mouseDownR) {
        this.mouseDownR = true;
        if (this._canHumanBlock(p)) {
          this._lockBlockingUnitState(p);
        }
      }
      const userSens = clamp(Number(this.settings?.sensitivity) || 1.0, 0.25, 2.5);
      const invertSign = this.settings?.invertY ? -1 : 1;
      const sens = (this.uiState.zoomed ? 0.0016 : 0.0028) * userSens;
      const siegeTurnScale = p.def?.turnRate ? clamp(p.def.turnRate / 2.6, 0.45, 0.85) : 1.0;

      if (this.uiState.pointerLocked) {
        p.yaw = wrapAngle(p.yaw - (e.movementX || 0) * sens * siegeTurnScale);
        p.pitch = clamp(p.pitch - (e.movementY || 0) * sens * invertSign, -1.08, 1.08);
      } else if (
        this.mouseDownL ||
        this.mouseDownR ||
        (this.uiState.hoverAimActive && !this.mouseOverHud)
      ) {
        let dx = prevX !== null ? clamp(e.clientX - prevX, -75, 75) : 0;
        let dy = prevY !== null ? clamp(e.clientY - prevY, -75, 75) : 0;
        if (dx === 0 && dy === 0 && (e.movementX || e.movementY)) {
          dx = clamp(e.movementX || 0, -75, 75);
          dy = clamp(e.movementY || 0, -75, 75);
        }
        p.yaw = wrapAngle(p.yaw - dx * (sens * 1.35 * siegeTurnScale));
        p.pitch = clamp(p.pitch - dy * (sens * 1.15) * invertSign, -1.08, 1.08);
      }
    } else if (this.uiState.mode === 'commander' && this.uiState.dragBox) {
      this.uiState.dragBox.x1 = this.uiState.mouseX;
      this.uiState.dragBox.y1 = this.uiState.mouseY;
    }
  }

  _onMouseUp(e) {
    if (e.button === 2 || (e.button === 0 && this._rmbViaCtrlClick)) {
      this.mouseDownR = false;
      this._leapRmbLocked = false;
      this._rmbViaCtrlClick = false;
      if (this.world?.player && this.world.player.faction === 'human') {
        this.world.player.blocking = false;
        this.world.player.blockBrokenUntilRelease = false;
      }
    }
    if (e.button === 0) {
      this.mouseDownL = false;
      this._drxAttackReleasePending = true;
      if (
        this.uiState.mode === 'warrior' &&
        this.world?.player &&
        !this.world.player.dead &&
        this.world.player.weaponCharging
      ) {
        const p = this.world.player;
        const cosP = Math.cos(p.pitch);
        const dx = Math.sin(p.yaw) * cosP;
        const dy = Math.sin(p.pitch);
        const dz = Math.cos(p.yaw) * cosP;
        const prevCd = p.rangedCooldown || 0;
        this.world.releaseWeaponCharge(p, dx, dy, dz);
        if (prevCd <= 0 && (p.rangedCooldown || 0) > 0 && this.mpClient && this.mpClient.roomId) {
          this.mpClient.sendCombatEvent({
            kind: 'ranged',
            dx,
            dy,
            dz,
            weaponId: p.equippedWeapon ? p.equippedWeapon.id : p.def.defaultWeapon,
          });
        }
      }
    }

    if (this.uiState.mode === 'commander' && e.button === 0 && this.uiState.dragBox && this.world) {
      const box = this.uiState.dragBox;
      this.uiState.dragBox = null;
      this._completeRTSSelection(box);
    }
  }

  _completeRTSSelection(box) {
    const w = this.renderer.width;
    const h = this.renderer.height;
    const minX = Math.min(box.x0, box.x1);
    const maxX = Math.max(box.x0, box.x1);
    const minY = Math.min(box.y0, box.y1);
    const maxY = Math.max(box.y0, box.y1);
    const isClick = maxX - minX < 7 && maxY - minY < 7;

    for (const u of this.world.units) u.selected = false;
    this.world.selectedBuilding = null;

    if (isClick) {
      const hit = this._screenToTerrain(box.x0, box.y0);
      if (!hit) return;
      let bestU = null;
      let bestUD = 4.5;
      for (const u of this.world.units) {
        if (u.dead || u.team !== 'ally' || u.isPlayer) continue;
        const d = dist2D(hit.x, hit.z, u.x, u.z);
        if (d < bestUD) {
          bestUD = d;
          bestU = u;
        }
      }
      if (bestU) {
        bestU.selected = true;
        return;
      }
      for (const b of this.world.buildings) {
        if (b.hp <= 0 || b.team !== 'ally') continue;
        if (dist2D(hit.x, hit.z, b.x, b.z) <= b.radius + 2.2) {
          this.world.selectedBuilding = b;
          return;
        }
      }
      return;
    }

    // Box selection of allied Workers & AI Warriors
    for (const u of this.world.units) {
      if (u.dead || u.team !== 'ally' || u.isPlayer) continue;
      const proj = projectToScreen(this.renderer.vpMat, u.x, u.y + 1.2, u.z, w, h);
      if (!proj) continue;
      if (proj.x >= minX && proj.x <= maxX && proj.y >= minY && proj.y <= maxY) {
        u.selected = true;
      }
    }
  }

  _issueRTSRightClickAtWorld(wx, wz) {
    const selected = this.world.units.filter((u) => u.selected && !u.dead);
    if (selected.length === 0) return;

    const mine = this.world.mines.find(
      (m) => m.amount > 0 && dist2D(wx, wz, m.x, m.z) <= m.radius + 3.2
    );
    const friendlyBldg = this.world.buildings.find(
      (b) =>
        b.team === 'ally' &&
        b.hp > 0 &&
        (!b.built || b.hp < b.maxHp) &&
        dist2D(wx, wz, b.x, b.z) <= b.radius + 3.0
    );

    for (const u of selected) {
      if (u.isWorker) {
        if (friendlyBldg) {
          u.order = { type: 'build', targetId: friendlyBldg.id };
          if (
            this.world.drxRemoteActive &&
            u.drxEntId != null &&
            friendlyBldg.drxEntId != null &&
            this.mpClient &&
            typeof this.mpClient.sendDrxCommand === 'function'
          ) {
            this.mpClient.sendDrxCommand({
              action: 'obj_goal',
              unitId: u.drxEntId,
              targetId: friendlyBldg.drxEntId,
            });
          }
        } else if (mine) {
          u.order = { type: 'harvest', mineId: mine.id };
          if (
            this.world.drxRemoteActive &&
            u.drxEntId != null &&
            this.mpClient &&
            typeof this.mpClient.sendDrxCommand === 'function'
          ) {
            this.mpClient.sendDrxCommand({
              action: 'loc_goal',
              unitId: u.drxEntId,
              x: mine.x,
              y: this.world.heightAt(mine.x, mine.z),
              z: mine.z,
            });
          }
        } else {
          const rawX = wx + (Math.random() - 0.5) * 3;
          const rawZ = wz + (Math.random() - 0.5) * 3;
          const snapped = this.world.nav.findNearestWalkablePoint(rawX, rawZ, u.radius, 22);
          u.order = { type: 'move', x: snapped.x, z: snapped.z };
          if (
            this.world.drxRemoteActive &&
            u.drxEntId != null &&
            this.mpClient &&
            typeof this.mpClient.sendDrxCommand === 'function'
          ) {
            this.mpClient.sendDrxCommand({
              action: 'loc_goal',
              unitId: u.drxEntId,
              x: snapped.x,
              y: this.world.heightAt(snapped.x, snapped.z),
              z: snapped.z,
            });
          }
        }
      } else {
        const rawX = wx + (Math.random() - 0.5) * 4;
        const rawZ = wz + (Math.random() - 0.5) * 4;
        const snapped = this.world.nav.findNearestWalkablePoint(rawX, rawZ, u.radius, 22);
        u.order = { type: 'move', x: snapped.x, z: snapped.z };
        if (
          this.world.drxRemoteActive &&
          u.drxEntId != null &&
          this.mpClient &&
          typeof this.mpClient.sendDrxCommand === 'function'
        ) {
          this.mpClient.sendDrxCommand({
            action: 'loc_goal',
            unitId: u.drxEntId,
            x: snapped.x,
            y: this.world.heightAt(snapped.x, snapped.z),
            z: snapped.z,
          });
        }
      }
    }

    const anyWorker = selected.some((u) => u.isWorker);
    const voiceCue = anyWorker
      ? this.world.allyFaction === 'beast'
        ? 'worker_confirm_beast'
        : 'worker_confirm_human'
      : this.world.allyFaction === 'beast'
        ? 'cmd_attack_beast'
        : 'cmd_attack_human';
    this.sfx.play(voiceCue, 0.22);

    this.world.aoeZones.push({
      x: wx,
      y: this.world.heightAt(wx, wz),
      z: wz,
      radius: 2.2,
      color: [0.25, 0.96, 0.55],
      life: 0.45,
      maxLife: 0.45,
    });
  }

  _screenToTerrain(sx, sy) {
    if (!this.world || !this.renderer) return null;
    const half = this.world.worldHalf || WORLD_HALF;
    const ray = screenToWorldRay(
      this.renderer.invVpMat,
      sx,
      sy,
      this.renderer.width,
      this.renderer.height
    );
    return intersectRayTerrain(ray, (x, z) => this.world.heightAt(x, z), half);
  }

  _isMoveForward() {
    const kb = this.settings?.keybinds || DEFAULT_KEYBINDS;
    return (
      this.keys.has('KeyW') ||
      this.keys.has(kb.moveForward) ||
      this.keys.has('char:w') ||
      this.keys.has('char:z') ||
      this.keys.has('ArrowUp')
    );
  }

  _isMoveBackward() {
    const kb = this.settings?.keybinds || DEFAULT_KEYBINDS;
    return (
      this.keys.has('KeyS') ||
      this.keys.has(kb.moveBack) ||
      this.keys.has('char:s') ||
      this.keys.has('ArrowDown')
    );
  }

  _isStrafeLeft() {
    const kb = this.settings?.keybinds || DEFAULT_KEYBINDS;
    return (
      this.keys.has('KeyA') ||
      this.keys.has(kb.moveLeft) ||
      this.keys.has('char:a') ||
      this.keys.has('char:q')
    );
  }

  _isStrafeRight() {
    const kb = this.settings?.keybinds || DEFAULT_KEYBINDS;
    return this.keys.has('KeyD') || this.keys.has(kb.moveRight) || this.keys.has('char:d');
  }

  _isSprintHeld() {
    const kb = this.settings?.keybinds || DEFAULT_KEYBINDS;
    return (
      this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') || this.keys.has(kb.sprint)
    );
  }

  _getPlayerMoveAxes() {
    let fwd = 0;
    let strafe = 0;
    if (this._isMoveForward()) fwd += 1;
    if (this._isMoveBackward()) fwd -= 1;
    if (fwd === 0 && this.uiState.autoWalk && this.uiState.mode === 'warrior') {
      fwd = 1;
    }
    if (this._isStrafeRight()) strafe += 1;
    if (this._isStrafeLeft()) strafe -= 1;
    return { fwd, strafe };
  }

  _getPlayerMoveWorldVector(p) {
    const { fwd, strafe } = this._getPlayerMoveAxes();
    const sinY = Math.sin(p.yaw);
    const cosY = Math.cos(p.yaw);
    const wx = sinY * fwd - cosY * strafe;
    const wz = cosY * fwd + sinY * strafe;
    return { x: wx, z: wz, fwd, strafe };
  }

  _performPlayerAttack() {
    const p = this.world?.player;
    if (!p || p.dead || p.stunTimer > 0) return;
    // Authentic Savage XR / DRX Slot Mapping: [1] = 3P Melee (timed wind-up -> impact -> flurry!), [2] = 1P Ranged
    if (p.activeSlot === 1) {
      if ((p.blockStunTimer || 0) <= 0) {
        const hadSwing = Boolean(p.activeSwing);
        this.world.swingMelee(p, { timed: true });
        if (!hadSwing && p.activeSwing && this.mpClient) {
          if (this.world.drxRemoteActive && !this.world.isNativeDemo) {
            this._drxAttackPressPending = true;
          } else if (this.mpClient.roomId) {
            this.mpClient.sendCombatEvent({ kind: 'melee', dx: Math.sin(p.yaw), dy: 0, dz: Math.cos(p.yaw) });
          }
        }
      }
    } else if (p.activeSlot === 2) {
      const wep = p.equippedWeapon || WEAPON_DEFS[p.def.defaultWeapon];
      // Data-driven chargeable weapons: any weapon with chargeTimeMs > 0 (Bow, Sniper Bow, Discharger, Fireball, Lightning) charges while LMB is held!
      if (
        this.mouseDownL &&
        wep &&
        (wep.chargeTimeMs || 0) > 0 &&
        typeof this.world.startWeaponCharge === 'function'
      ) {
        if (!p.weaponCharging && (p.rangedCooldown || 0) <= 0) {
          this.world.startWeaponCharge(p);
        }
        return;
      }
      const cosP = Math.cos(p.pitch);
      const dx = Math.sin(p.yaw) * cosP;
      const dy = Math.sin(p.pitch);
      const dz = Math.cos(p.yaw) * cosP;
      const prevCd = p.rangedCooldown || 0;
      this.world.fireRanged(p, dx, dy, dz);
      if (prevCd <= 0 && (p.rangedCooldown || 0) > 0 && this.mpClient) {
        if (this.world.drxRemoteActive && !this.world.isNativeDemo) {
          this._drxAttackPressPending = true;
        } else if (this.mpClient.roomId) {
          this.mpClient.sendCombatEvent({
            kind: 'ranged',
            dx,
            dy,
            dz,
            weaponId: p.equippedWeapon ? p.equippedWeapon.id : p.def.defaultWeapon,
          });
        }
      }
    } else if (p.activeSlot === 3) {
      this.world.useSlot3Kit(p);
    } else if (p.activeSlot === 4) {
      const tactId = sanitizeItemForFaction(p.tacticalItemId, p.faction, 'tactical');
      const itemDef = TACTICAL_ITEMS[tactId];
      if (this.mouseDownL && itemDef && itemDef.isThrown && (p.itemCooldown || 0) <= 0 && (p.tacticalCharges ?? 1) > 0) {
        if (!p.itemCharging) {
          p.itemCharging = true;
          p.itemChargeSlot = 4;
          p.itemChargeTime = 0;
          p.itemChargeRatio = 0;
          p.itemChargeMaxMs = itemDef.chargeTimeMs || 1500;
        }
        return;
      }
      this.world.useSlot4Item(p);
    } else if (p.activeSlot === 5) {
      const packId = sanitizeItemForFaction(p.packItemId, p.faction, 'pack');
      const itemDef = TACTICAL_ITEMS[packId];
      if (this.mouseDownL && itemDef && itemDef.isThrown && (p.packCooldown || 0) <= 0 && (p.packCharges ?? 1) > 0) {
        if (!p.itemCharging) {
          p.itemCharging = true;
          p.itemChargeSlot = 5;
          p.itemChargeTime = 0;
          p.itemChargeRatio = 0;
          p.itemChargeMaxMs = itemDef.chargeTimeMs || 1500;
        }
        return;
      }
      this.world.useSlot5Item(p);
    }
  }

  _updatePlayerInput(dt) {
    if (!this.menuScreen.classList.contains('hidden') || !this.world) return;
    const p = this.world.player;

    // Auto-open Loadout/Respawn dialog ONCE per death (player may dismiss [Esc] to view Death/Respawn overlay & LMB respawn)
    if (p && !p.dead) {
      p._deathPromptShown = false;
    } else if (
      p &&
      p.dead &&
      !p._deathPromptShown &&
      !(this.world.drxRemoteActive && !this.world.isNativeDemo && p.drxServerStatus === 4) &&
      this.uiState.mode !== 'commander' &&
      this.uiState.mode !== 'spectator' &&
      !this.uiState.spectatorMode &&
      !this.uiState.nativeDemoActive &&
      !this._nativeDemoState &&
      !this.world.isNativeDemo &&
      !p.inCommanderSeat &&
      !p.isSpectator &&
      this.hud.els.loadoutModal.classList.contains('hidden') &&
      !this.world.matchOver &&
      !this.world.duelState?.active &&
      !this.world.endgameDuel?.active
    ) {
      p._deathPromptShown = true;
      this._exitPointerLock();
      this.hud.openLoadout(this.world);
    }

    if (this.hud.isModalOpen()) return;

    if (this.uiState.spectatorMode || this.uiState.mode === 'spectator') {
      if (p) {
        p.isMoving = false;
        p.blocking = false;
        p.sprinting = false;
      }
      if (
        this.uiState.specMode !== 'freecam' &&
        (this._isMoveForward() || this._isMoveBackward() || this._isStrafeLeft() || this._isStrafeRight())
      ) {
        this.uiState.specMode = 'freecam';
      }
      if (this.uiState.specMode === 'freecam') {
        const speed = (this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') ? 72 : 28) * dt;
        const yaw = this.uiState.specYaw || 0;
        const pitch = this.uiState.specPitch || 0;
        const cosP = Math.cos(pitch);
        const fwdX = Math.sin(yaw) * cosP;
        const fwdY = Math.sin(pitch);
        const fwdZ = Math.cos(yaw) * cosP;
        const rightX = -Math.cos(yaw);
        const rightZ = Math.sin(yaw);

        if (this._isMoveForward()) {
          this.uiState.specCamX = (this.uiState.specCamX || 0) + fwdX * speed;
          this.uiState.specCamY = (this.uiState.specCamY || 0) + fwdY * speed;
          this.uiState.specCamZ = (this.uiState.specCamZ || 0) + fwdZ * speed;
        }
        if (this._isMoveBackward()) {
          this.uiState.specCamX = (this.uiState.specCamX || 0) - fwdX * speed;
          this.uiState.specCamY = (this.uiState.specCamY || 0) - fwdY * speed;
          this.uiState.specCamZ = (this.uiState.specCamZ || 0) - fwdZ * speed;
        }
        if (this._isStrafeLeft()) {
          this.uiState.specCamX = (this.uiState.specCamX || 0) - rightX * speed;
          this.uiState.specCamZ = (this.uiState.specCamZ || 0) - rightZ * speed;
        }
        if (this._isStrafeRight()) {
          this.uiState.specCamX = (this.uiState.specCamX || 0) + rightX * speed;
          this.uiState.specCamZ = (this.uiState.specCamZ || 0) + rightZ * speed;
        }
        if (this.keys.has('Space') || this.keys.has('KeyE') || this.keys.has('PageUp')) {
          this.uiState.specCamY = (this.uiState.specCamY || 0) + speed;
        }
        if (
          this.keys.has('KeyC') ||
          this.keys.has('KeyQ') ||
          this.keys.has('ControlLeft') ||
          this.keys.has('PageDown')
        ) {
          this.uiState.specCamY = Math.max(2, (this.uiState.specCamY || 0) - speed);
        }
      }
      return;
    }

    if (this.uiState.mode === 'commander') {
      if (p) {
        p.isMoving = false;
        p.blocking = false;
        p.sprinting = false;
      }
      const half = this.world.worldHalf || WORLD_HALF;
      const panSpeed = (42 + this.uiState.rtsZoom * 0.65) * dt;
      if (this._isMoveForward()) this.uiState.rtsCamZ -= panSpeed;
      if (this._isMoveBackward()) this.uiState.rtsCamZ += panSpeed;
      if (this._isStrafeLeft() || this.keys.has('ArrowLeft')) this.uiState.rtsCamX -= panSpeed;
      if (this._isStrafeRight() || this.keys.has('ArrowRight')) this.uiState.rtsCamX += panSpeed;
      this.uiState.rtsCamX = clamp(this.uiState.rtsCamX, -half + 8, half - 8);
      this.uiState.rtsCamZ = clamp(this.uiState.rtsCamZ, -half + 8, half - 8);
      return;
    }

    // Warrior Mode controls
    if (!p || p.dead) return;
    if (p.stunTimer > 0) {
      p.isMoving = false;
      p.blocking = false;
      p.sprinting = false;
      return;
    }
    const isLiveDrxPreGate = Boolean(this.world.drxRemoteActive && !this.world.isNativeDemo);
    if (isLiveDrxPreGate && p.drxServerStatus !== null && p.drxServerStatus !== undefined && p.drxServerStatus !== 4) {
      p.sprinting = false;
      p.blocking = false;
      p.autoRunTimer = 0;
      p.autoRunning = false;
      p.moveDirX = 0;
      p.moveDirZ = 0;
      p.isMoving = false;
      p._drxVx = 0;
      p._drxVz = 0;
      return;
    }

    // Smooth ArrowLeft / ArrowRight camera rotation + unlocked viewport edge-turn (clamped to siege turnRate when piloting siege)
    const maxKeyTurnRate = p.def?.turnRate ? Math.min(2.35, p.def.turnRate) : 2.35;
    if (this.keys.has('ArrowLeft')) p.yaw = wrapAngle(p.yaw + maxKeyTurnRate * dt);
    if (this.keys.has('ArrowRight')) p.yaw = wrapAngle(p.yaw - maxKeyTurnRate * dt);
    if (
      !this.uiState.pointerLocked &&
      this.uiState.hoverAimActive &&
      !this.mouseOverHud &&
      this.renderer &&
      this.lastClientX !== null &&
      this.uiState.mouseX > 2 &&
      this.uiState.mouseX < this.renderer.width - 2
    ) {
      const nx = this.uiState.mouseX / Math.max(1, this.renderer.width);
      if (nx < 0.07) {
        p.yaw = wrapAngle(p.yaw + ((0.07 - nx) / 0.07) * 2.1 * dt);
      } else if (nx > 0.93) {
        p.yaw = wrapAngle(p.yaw - ((nx - 0.93) / 0.07) * 2.1 * dt);
      }
    }

    if (this.bootOptions?.qaScene === 'nomad_monkit_block') {
      const mk = this.world.npcs.find((n) => n.npcType === 'monkit' && !n.dead && n.stunTimer < 500);
      if (mk) {
        p.yaw = Math.atan2(mk.x - p.x, mk.z - p.z);
      }
      this.mouseDownR = true;
      p.blockBrokenUntilRelease = false;
      p.blockRecastCooldown = 0;
      if ((p.blockHeldDuration || 0) > 1.8) p.blockHeldDuration = 0.25;
      if (p.hp < 200) p.hp = 225;
    }

    // Asymmetric Savage 2.0e/XR/DRX Melee RMB (Slot 1): Legion of Man holds Timed Shield Guard Block!
    // Locks horizontal movement to 0 (p_blockSpeed=0), auto-expires at p_maxBlockTime (600ms) even if RMB stays held,
    // and permits vertical jumping while blocking (matching game64.so Phys_DoCombat 0x17bf20 & Phys_Walk 0x176550).
    const kbJump = this.uiState?.keybinds?.jump;
    const jumpHeld = this.keys.has('Space') || Boolean(kbJump && this.keys.has(kbJump));
    if (!jumpHeld) this._jumpKeyLocked = false;
    if (!this.mouseDownR) this._leapRmbLocked = false;

    const humanBlockingNow = this._isHumanBlockingHeld(p);
    if (humanBlockingNow) {
      this._lockBlockingUnitState(p);
      if (p.onGround && Math.hypot(p._drxVx || 0, p._drxVz || 0) > 0.02) {
        this.world.applyPlayerLocomotionStep(p, 0, 0, 0, dt);
      }
      if (jumpHeld && !this._jumpKeyLocked && p.onGround && p.stunTimer <= 0) {
        if (this.world.triggerUnitJump(p, 0, 0)) {
          this._jumpKeyLocked = true;
          if (this.mpClient && this.world.drxRemoteActive && !this.world.isNativeDemo && typeof this.mpClient.sendDrxInput === 'function') {
            this._drxJumpPressPending = true;
          }
        }
      }
      return;
    }
    p.blocking = false;

    // Frame-accurate Beast Leap -> Jump -> Leap chaining (game64.so Phys_Walk 0x175a6a / 0x175ef2 PS_LEAP_LOCKED):
    // Pressing/holding RMB right before Jump landing fires Leap immediately on frame 1 of touchdown!
    if (
      this.mouseDownR &&
      !this._leapRmbLocked &&
      p.faction === 'beast' &&
      p.activeSlot === 1 &&
      p.onGround &&
      p.stunTimer <= 0 &&
      !p.blocking
    ) {
      this._leapRmbLocked = true;
      const lMv = this._getPlayerMoveWorldVector(p);
      if (this.world.triggerLeap(p, lMv.x, lMv.z)) {
        if (this.mpClient) {
          if (this.world.drxRemoteActive && !this.world.isNativeDemo && typeof this.mpClient.sendDrxInput === 'function') {
            this._drxLeapPressPending = true;
          } else if (this.mpClient.roomId) {
            this.mpClient.sendCombatEvent({ kind: 'leap', dx: lMv.x, dy: 0, dz: lMv.z });
          }
        }
      }
    }

    // Frame-accurate jump / Leap->Jump momentum chaining / downhill bunny-hop (game64.so Phys_Walk 0x176138 PS_JUMP_LOCKED):
    // Holding Space across Leap touchdown fires Jump on frame 1 carrying full leap horizontal velocity (~12.94 m/s),
    // and locks until Space release so it never auto-pogo-jumps unintentionally.
    if (jumpHeld && !this._jumpKeyLocked && p.onGround && p.stunTimer <= 0) {
      const jMv = this._getPlayerMoveWorldVector(p);
      if (this.world.triggerUnitJump(p, jMv.x, jMv.z)) {
        this._jumpKeyLocked = true;
        if (this.mpClient) {
          if (this.world.drxRemoteActive && !this.world.isNativeDemo && typeof this.mpClient.sendDrxInput === 'function') {
            this._drxJumpPressPending = true;
          } else if (this.mpClient.roomId) {
            this.mpClient.sendCombatEvent({ kind: 'jump', dx: jMv.x, dy: 0, dz: jMv.z });
          }
        }
      }
    }

    // Hold LMB continuous attack, weapon capacitor charge-up, or thrown item hold-to-charge
    if (p.itemCharging && (p.dead || p.blocking || p.activeSlot !== p.itemChargeSlot)) {
      p.itemCharging = false;
      p.itemChargeTime = 0;
      p.itemChargeRatio = 0;
      p.itemChargeSlot = 0;
    }
    // Continuous beam/flame weapon audio loops (fluxgun, surge, blaze, beast_blaze)
    const contWepId = p.equippedWeapon?.id;
    const shouldLoopWeaponAudio =
      this.mouseDownL &&
      !p.dead &&
      !p.blocking &&
      p.activeSlot === 2 &&
      (contWepId === 'fluxgun' || contWepId === 'surge' || contWepId === 'blaze' || contWepId === 'beast_blaze');
    if (shouldLoopWeaponAudio) {
      if (typeof this.sfx?.startWeaponLoop === 'function') this.sfx.startWeaponLoop(contWepId, 0.22);
    } else if (typeof this.sfx?.stopWeaponLoop === 'function') {
      this.sfx.stopWeaponLoop();
    }
    if (this.mouseDownL && !p.blocking) {
      if (p.activeSlot === 2 && p.weaponCharging && typeof this.world.updateWeaponCharge === 'function') {
        this.world.updateWeaponCharge(p, dt);
      } else if (p.itemCharging && p.activeSlot === p.itemChargeSlot) {
        const maxSec = Math.max(0.1, (p.itemChargeMaxMs || 1500) / 1000);
        p.itemChargeTime = Math.min(maxSec, (p.itemChargeTime || 0) + dt);
        p.itemChargeRatio = clamp(p.itemChargeTime / maxSec, 0, 1);
      } else {
        // On live external DRX servers in Slot 1 melee, hold-LMB swings are driven by the
        // official game64.so CL_SEP_Frame _auto_attack 120ms pulse in the DRX input pump
        // and synced back 1:1 from server pov.wpState (preventing out-of-sync local swings).
        const isLiveDrxMeleeHold = Boolean(
          this.world.drxRemoteActive && !this.world.isNativeDemo && p.activeSlot === 1
        );
        if (!isLiveDrxMeleeHold) {
          this._performPlayerAttack();
        }
      }
    } else if (p.itemCharging && !this.mouseDownL) {
      const throwSlot = p.itemChargeSlot;
      const ratio = clamp(p.itemChargeRatio || 0, 0, 1);
      p.itemCharging = false;
      p.itemChargeTime = 0;
      p.itemChargeRatio = 0;
      p.itemChargeSlot = 0;
      if (throwSlot === 4) {
        this.world.useSlot4Item(p, { chargeRatio: ratio });
      } else if (throwSlot === 5) {
        this.world.useSlot5Item(p, { chargeRatio: ratio });
      }
    } else if (p.weaponCharging && !this.mouseDownL && typeof this.world.releaseWeaponCharge === 'function') {
      const cosP = Math.cos(p.pitch);
      const rdx = Math.sin(p.yaw) * cosP;
      const rdy = Math.sin(p.pitch);
      const rdz = Math.cos(p.yaw) * cosP;
      const fired = this.world.releaseWeaponCharge(p, rdx, rdy, rdz);
      if (fired) {
        const wep = p.equippedWeapon || WEAPON_DEFS[p.def.defaultWeapon];
        if (this.mpClient) {
          if (this.world.drxRemoteActive && !this.world.isNativeDemo) {
            this._drxAttackReleasePending = true;
          } else if (this.mpClient.roomId) {
            this.mpClient.sendCombatEvent({
              kind: 'ranged',
              dx: rdx,
              dy: rdy,
              dz: rdz,
              weaponId: wep?.id,
            });
          }
        }
      }
    }

    // Authentic game64.so Phys_GetSpeed movement modifiers:
    // Hold-Shift Sprint (1.4x, forward + grounded only), Auto-Run (1.8x), Backpedal (0.5x), Strafe (1.0x),
    // Attacking (0.8x), Shield Block (0.0x), Ranged speedPenalty, Water Wading (0.95x), Camo (1.18x), Downhill Bunny-Hop (up to 1.85x)
    const isLiveDrx = Boolean(this.world.drxRemoteActive && !this.world.isNativeDemo);
    if (isLiveDrx && p.drxServerStatus !== null && p.drxServerStatus !== undefined && p.drxServerStatus !== 4) {
      p.sprinting = false;
      p.autoRunTimer = 0;
      p.autoRunning = false;
      p.moveDirX = 0;
      p.moveDirZ = 0;
      p.isMoving = false;
      p._drxVx = 0;
      p._drxVz = 0;
      return;
    }
    const drxPhys =
      isLiveDrx && typeof this.world.getDrxPhysicsParams === 'function'
        ? this.world.getDrxPhysicsParams()
        : null;
    const mv = this._getPlayerMoveWorldVector(p);
    const len = Math.hypot(mv.x, mv.z);
    p.sprintInputHeld = Boolean(this._isSprintHeld() && mv.fwd > 0 && !p.blocking);
    if (len > 0.01 && !p.blocking) {
      const deadZoneMs = drxPhys ? drxPhys.p_sprintDeadZone : PHYSICS_PARAMS.p_sprintDeadZone || 1000;
      const deadZonePts = deadZoneMs / (PHYSICS_PARAMS.staminaMsPerPoint || 50);
      const minStaminaToSprint = p.sprinting ? 0.5 : deadZonePts;
      const canSprintNow =
        mv.fwd > 0 &&
        (p.onGround || p.sprinting) &&
        this._isSprintHeld() &&
        !p.sprintExhausted &&
        p.def?.canSprint !== false &&
        !p.def?.isSiege &&
        (p.entangledTimer || 0) <= 0 &&
        (p.immobilizedTimer || 0) <= 0 &&
        p.maxStamina > 0 &&
        p.stamina >= minStaminaToSprint &&
        !p.blocking &&
        p.interruptWindup <= 0;
      p.sprinting = Boolean(canSprintNow);

      const canAutoRunAccum =
        mv.fwd > 0 &&
        mv.strafe === 0 &&
        !p.sprinting &&
        !p.blocking &&
        !p.activeSwing &&
        p.meleeCooldown <= 0 &&
        p.rangedCooldown <= 0 &&
        (p.hitFlash || 0) <= 0 &&
        (p.blockStunTimer || 0) <= 0 &&
        p.activeSlot === 1;
      if (canAutoRunAccum) {
        p.autoRunTimer = (p.autoRunTimer || 0) + dt;
      } else {
        p.autoRunTimer = 0;
      }
      const autoRunTimeMs = drxPhys ? drxPhys.p_autoRunTime : PHYSICS_PARAMS.p_autoRunTime || 4000;
      p.autoRunning = p.autoRunTimer >= autoRunTimeMs / 1000;

      let mult = 1.0;
      if (mv.fwd < 0) {
        mult *= drxPhys ? drxPhys.p_backwardsSpeed : PHYSICS_PARAMS.p_backwardsSpeed;
      } else if (mv.fwd === 0 && mv.strafe !== 0) {
        mult *= drxPhys ? drxPhys.p_strafeSpeed : PHYSICS_PARAMS.p_strafeSpeed;
      }
      if (p.sprinting) mult *= drxPhys ? drxPhys.p_sprintSpeed : PHYSICS_PARAMS.p_sprintSpeed;
      else if (p.autoRunning) mult *= drxPhys ? drxPhys.p_autoRunSpeed : PHYSICS_PARAMS.p_autoRunSpeed;
      if ((p.activeSlot === 1 && p.meleeCooldown > 0) || (p.activeSlot === 2 && p.rangedCooldown > 0)) {
        mult *= drxPhys ? drxPhys.p_attackingSpeed : PHYSICS_PARAMS.p_attackingSpeed;
      }
      if ((p.blockStunTimer || 0) > 0) mult *= 0.55;
      if (
        p.activeSlot === 2 &&
        p.equippedWeapon &&
        typeof p.equippedWeapon.speedPenalty === 'number'
      ) {
        mult *= p.equippedWeapon.speedPenalty;
      }
      if (this.world.mapDef.hasWater && p.y < this.world.mapDef.waterLevel + 0.35) {
        mult *= drxPhys ? drxPhys.p_waterspeed : PHYSICS_PARAMS.p_waterspeed;
      }
      if (p.buffSwift > 0) mult *= 2.0; // Official adrenaline.state speedMult = 2.0
      else if ((p.blessedTimer || 0) > 0) mult *= 1.35; // rabid.state has speedMult = 1.0 (proven live: 4.76 m/s)
      if ((p.camoTimer || 0) > 0) mult *= 1.18;
      if ((p.immobilizedTimer || 0) > 0) mult *= 0.4; // Official imobilize.state & snare.state speedMult = 0.4
      else if ((p.entangledTimer || 0) > 0) mult *= 0.38;
      else if (p.slowTimer > 0) mult *= 0.4;

      // Live external Silverback server speed = sbSpeed * p_speed * 20.0 * worldScale (game64.so Phys_Walk),
      // while offline/local matches preserve locked REQ-010 p.speed (sbTickToMeters = 1.50).
      let baseWalkSpeed = p.speed;
      if (drxPhys) {
        const sbSpd =
          Number(p.def?.sbSpeed) > 0
            ? Number(p.def.sbSpeed)
            : (p.speed || 7.35) / ((PHYSICS_PARAMS.p_speed || 2.8) * (PHYSICS_PARAMS.sbTickToMeters || 1.5));
        baseWalkSpeed = sbSpd * drxPhys.p_speed * 20.0 * drxPhys.worldScale;
      }
      let effSpeed = baseWalkSpeed * mult;
      if (p.onGround && (p.bhopSpeedBonus || 0) > 0 && mv.fwd >= 0) {
        const maxBhopSpeed = baseWalkSpeed * (PHYSICS_PARAMS.p_bhopMaxSpeedMult || 1.85);
        effSpeed = Math.max(effSpeed, Math.min(maxBhopSpeed, effSpeed + p.bhopSpeedBonus));
      }

      p.moveDirX = mv.x / len;
      p.moveDirZ = mv.z / len;
      const moved = this.world.applyPlayerLocomotionStep(p, p.moveDirX, p.moveDirZ, effSpeed, dt);
      p.isMoving = moved;
      if (!moved) {
        p.autoRunTimer = 0;
        p.autoRunning = false;
      }
    } else {
      p.sprinting = false;
      p.autoRunTimer = 0;
      p.autoRunning = false;
      p.moveDirX = 0;
      p.moveDirZ = 0;
      if (isLiveDrx && !p.blocking && p.onGround && Math.hypot(p._drxVx || 0, p._drxVz || 0) > 0.02) {
        // Coast smoothly to a stop via exact game64.so Phys_Walk p_groundfriction
        this.world.applyPlayerLocomotionStep(p, 0, 0, 0, dt);
      }
      p.isMoving = false;
    }
  }

  _buildCameraState(rawDt = 1 / 60, interpAlpha = 1.0) {
    const alpha = clamp(Number.isFinite(interpAlpha) ? interpAlpha : 1.0, 0, 1);
    const dtCam = clamp(Number.isFinite(rawDt) ? rawDt : 1 / 60, 0.001, 0.1);
    const inMenu = !this.menuScreen.classList.contains('hidden');
    if (inMenu && this.world) {
      const ang = this.world.time * 0.14;
      const eyeX = Math.cos(ang) * 72;
      const eyeZ = Math.sin(ang) * 72;
      return {
        mode: 'commander',
        isFirstPerson: false,
        interpAlpha: alpha,
        fovRadians: (56 * Math.PI) / 180,
        eyeX,
        eyeY: Math.max(this.world.heightAt(eyeX, eyeZ), 0) + 26,
        eyeZ,
        targetX: 0,
        targetY: 1.8,
        targetZ: 0,
      };
    }

    if (this.uiState.mode === 'commander' && this.world) {
      this.uiState.zoomed = false;
      const cx = this.uiState.rtsCamX;
      const cz = this.uiState.rtsCamZ;
      const groundY = this.world.heightAt(cx, cz);
      const camState = {
        mode: 'commander',
        isFirstPerson: false,
        interpAlpha: alpha,
        fovRadians: (56 * Math.PI) / 180,
        eyeX: cx,
        eyeY: groundY + this.uiState.rtsZoom,
        eyeZ: cz + this.uiState.rtsZoom * 0.62,
        targetX: cx,
        targetY: groundY,
        targetZ: cz,
        ghostBuild: null,
        powerPreview: null,
      };

      const hover = this._screenToTerrain(this.uiState.mouseX, this.uiState.mouseY);
      if (hover && this.uiState.pendingBuildId) {
        const f = FACTIONS[this.world.allyFaction];
        const bDef = f.buildings.find((b) => b.id === this.uiState.pendingBuildId);
        if (bDef) {
          const yaw = this.uiState.pendingBuildYaw || 0;
          const check = this.world.canPlaceBuilding('ally', bDef, hover.x, hover.z, yaw);
          this.uiState.buildBlockReason = check.valid ? '' : check.reason || '';
          camState.ghostBuild = {
            id: bDef.id,
            meshKey: bDef.meshKey || bDef.id,
            x: hover.x,
            y: hover.y,
            z: hover.z,
            yaw,
            radius: bDef.radius || 4.0,
            valid: check.valid,
            reason: check.reason || '',
          };
        }
      } else if (hover && this.uiState.pendingPowerId) {
        const pow = COMMANDER_POWERS.find((p) => p.id === this.uiState.pendingPowerId);
        if (pow) {
          camState.powerPreview = {
            x: hover.x,
            y: hover.y,
            z: hover.z,
            radius: pow.radius,
            color: pow.color,
          };
        }
      }
      return camState;
    }

    if ((this.uiState.spectatorMode || this.uiState.mode === 'spectator') && this.world) {
      this.uiState.zoomed = false;
      const userFov = clamp(Number(this.settings?.fov) || 74, 65, 105);
      // Native demo replay: Silverback cl_fov 90 at 4:3 equals ~73.74deg vertical FOV Hor+ on widescreen
      const baseFov = this._nativeDemoState
        ? (2 * Math.atan(Math.tan(Math.PI / 4) / (4 / 3)) * 180) / Math.PI
        : userFov;
      if (
        this.uiState.specMode === 'follow' &&
        this.uiState.specTargetUnit &&
        (!this.uiState.specTargetUnit.dead || this._nativeDemoState)
      ) {
        const tu = this.uiState.specTargetUnit;
        const scale = tu.scale || 1.0;
        const povHasCoords = Boolean(
          this.world.drxPov &&
          Number.isFinite(Number(this.world.drxPov.x)) &&
          Number.isFinite(Number(this.world.drxPov.z))
        );
        const tuNearPov = Boolean(
          povHasCoords &&
          Math.hypot((tu.x || 0) - Number(this.world.drxPov.x), (tu.z || 0) - Number(this.world.drxPov.z)) < 5.0
        );
        const isDemoPovFp = Boolean(
          this._nativeDemoState &&
          !this._demoUserOrbit &&
          this.world.drxPov?.firstPerson &&
          povHasCoords
        );
        if (this.uiState.specFollowMode === 'firstperson' || isDemoPovFp) {
          if (isDemoPovFp) {
            if (this.world.drxPov?.weaponName) {
              const wLow = String(this.world.drxPov.weaponName).toLowerCase();
              if (
                !wLow.endsWith('_melee') &&
                wLow !== 'beast_rabid' &&
                wLow !== 'beast_poison' &&
                wLow !== 'beast_revive' &&
                wLow !== 'human_revive'
              ) {
                const povWep = this.world._resolveDrxWeaponDef(this.world.drxPov.weaponName);
                if (povWep) {
                  tu._demoFpWeaponPrev = tu._demoFpWeaponPrev ?? tu.equippedWeapon;
                  tu._demoFpSlotPrev = tu._demoFpSlotPrev ?? tu.activeSlot;
                  tu.equippedWeapon = povWep;
                  tu.drxActiveItemName = '';
                  if (tu.activeSlot !== 2) tu.activeSlot = 2;
                } else {
                  tu._demoFpSlotPrev = tu._demoFpSlotPrev ?? tu.activeSlot;
                  tu.drxActiveItemName = wLow;
                  const itemSlot = Number(this.world.drxPov.slot) >= 3 ? clamp(Number(this.world.drxPov.slot), 3, 5) : 4;
                  if (tu.activeSlot !== itemSlot) tu.activeSlot = itemSlot;
                }
              } else {
                tu.drxActiveItemName = '';
              }
            } else {
              if (!tu.equippedWeapon || !tu.equippedWeapon.vmKey) {
                const fbWep = this.world._resolveDrxWeaponDef(tu.faction === 'beast' ? 'beast_strata2' : 'human_bow');
                if (fbWep) {
                  tu._demoFpWeaponPrev = tu._demoFpWeaponPrev ?? tu.equippedWeapon;
                  tu._demoFpSlotPrev = tu._demoFpSlotPrev ?? tu.activeSlot;
                  tu.equippedWeapon = fbWep;
                }
              }
              if (tu.activeSlot !== 2) tu.activeSlot = 2;
            }
          }
          const fpX = isDemoPovFp && !tuNearPov ? Number(this.world.drxPov.x) : tu.x;
          const fpZ = isDemoPovFp && !tuNearPov ? Number(this.world.drxPov.z) : tu.z;
          const fpBaseY = isDemoPovFp && !tuNearPov
            ? (Number.isFinite(Number(this.world.drxPov.y)) ? Number(this.world.drxPov.y) : this.world.heightAt(fpX, fpZ))
            : tu.y;
          const eyeH = fpBaseY + (tu.def?.eyeHeight || 1.25) * scale;
          const yaw = isDemoPovFp && Number.isFinite(Number(this.world.drxPov?.yaw))
            ? Number(this.world.drxPov.yaw)
            : tu.yaw || 0;
          const pitch = isDemoPovFp && Number.isFinite(Number(this.world.drxPov?.pitch))
            ? clamp(Number(this.world.drxPov.pitch), -1.35, 1.35)
            : tu.pitch || 0;
          const cosP = Math.cos(pitch);
          return {
            mode: 'spectator',
            isFirstPerson: true,
            hideUnit: tuNearPov ? tu : null,
            interpAlpha: alpha,
            fovRadians: (baseFov * Math.PI) / 180,
            eyeX: fpX,
            eyeY: eyeH,
            eyeZ: fpZ,
            targetX: fpX + Math.sin(yaw) * cosP * 10,
            targetY: eyeH + Math.sin(pitch) * 10,
            targetZ: fpZ + Math.cos(yaw) * cosP * 10,
          };
        } else {
          if (tu._demoFpSlotPrev !== undefined) {
            // Never clobber live .demo activeSlot decoded from rp.weaponName/drxPov when switching 1P -> 3P
            if (!this.world.isNativeDemo || !this.world.drxPov?.weaponName) {
              tu.activeSlot = tu._demoFpSlotPrev;
            }
            delete tu._demoFpSlotPrev;
          }
          if (tu._demoFpWeaponPrev !== undefined) {
            if (!this.world.isNativeDemo || !this.world.drxPov?.weaponName) {
              tu.equippedWeapon = tu._demoFpWeaponPrev;
            }
            delete tu._demoFpWeaponPrev;
          }
          if (this.world.isNativeDemo && this.world.drxPov?.weaponName) {
            const wLow3p = String(this.world.drxPov.weaponName).toLowerCase();
            if (wLow3p.endsWith('_melee') || wLow3p === 'beast_rabid' || wLow3p === 'beast_poison' || Number(this.world.drxPov.slot) === 1) {
              tu.activeSlot = 1;
              tu.drxActiveItemName = '';
            } else if (!this.world._resolveDrxWeaponDef(wLow3p)) {
              const itemSlot3p = Number(this.world.drxPov.slot) >= 3 ? clamp(Number(this.world.drxPov.slot), 3, 5) : 4;
              tu.activeSlot = itemSlot3p;
              tu.drxActiveItemName = wLow3p;
            }
          }
          const isDemoPov = Boolean(this._nativeDemoState && !this._demoUserOrbit);
          const drxPov = isDemoPov ? this.world.drxPov : null;
          const useExactPovAngles = Boolean(
            drxPov &&
            Number.isFinite(Number(drxPov.yaw)) &&
            Number.isFinite(Number(drxPov.pitch)) &&
            Math.hypot((tu.x || 0) - Number(drxPov.x), (tu.z || 0) - Number(drxPov.z)) < 5.0
          );
          const yaw = useExactPovAngles
            ? Number(drxPov.yaw)
            : isDemoPov
              ? tu.yaw || 0
              : this.uiState.specYaw !== undefined
                ? this.uiState.specYaw
                : tu.yaw || 0;
          const pitch = clamp(
            useExactPovAngles
              ? Number(drxPov.pitch)
              : isDemoPov
                ? Number.isFinite(tu.pitch)
                  ? tu.pitch - 0.14
                  : -0.22
                : this.uiState.specPitch !== undefined
                  ? this.uiState.specPitch
                  : -0.25,
            -1.2,
            1.2
          );
          // Official game64.so Cam_DetermineViewpoint: live POV uses 55 SB (2.75m) + cl_cameraPosLerp=6.0; spectator chase (0xf3160) snaps at chase distance
          const recClientNum = Number(this._nativeDemoState?.clientNum);
          const isDemoSpecChase = Boolean(
            isDemoPov &&
            drxPov &&
            typeof drxPov.followClientNum === 'number' &&
            drxPov.followClientNum !== recClientNum
          );
          let dist = isDemoPov ? 3.95 * Math.min(1.25, Math.max(1.0, scale * 0.94)) : (this.uiState.specFollowDist || 4.0) * scale;
          if (isDemoPov) dist *= isDemoSpecChase ? 0.86 : 0.6962;
          const cosP = Math.cos(pitch);
          const useCamLerp = Boolean(
            !isDemoSpecChase &&
            useExactPovAngles &&
            Number.isFinite(Number(drxPov?.camX)) &&
            Number.isFinite(Number(drxPov?.camZ)) &&
            Math.hypot(Number(drxPov.camX) - tu.x, Number(drxPov.camZ) - tu.z) < 3.5
          );
          const pivotX = useCamLerp ? Number(drxPov.camX) : tu.x;
          const pivotZ = useCamLerp ? Number(drxPov.camZ) : tu.z;
          const baseGroundY = useCamLerp
            ? Math.max(tu.y, this.world.heightAt(pivotX, pivotZ))
            : tu.y;
          const pivotY = baseGroundY + (isDemoPov ? 1.44 : 1.92) * scale;
          const fwdX = Math.sin(yaw) * cosP;
          const fwdY = Math.sin(pitch);
          const fwdZ = Math.cos(yaw) * cosP;
          const dirX = -fwdX;
          const dirY = -fwdY;
          const dirZ = -fwdZ;
          // Spring-arm raymarch against terrain and building footprints (matches official cl_camera.c)
          const steps = 8;
          for (let si = 1; si <= steps; si++) {
            const frac = si / steps;
            const probeD = dist * frac;
            const px = pivotX + dirX * probeD;
            const py = pivotY + dirY * probeD;
            const pz = pivotZ + dirZ * probeD;
            const groundH = this.world.heightAt(px, pz) + 0.45;
            if (py < groundH) {
              const minCamDist = Math.max(1.85, (tu.radius || 0.30) * 1.9);
              const effMinCamDist = isDemoSpecChase ? Math.max(2.65, minCamDist) : minCamDist;
              dist = Math.max(effMinCamDist, probeD - 0.35);
              break;
            }
            let hitBld = false;
            {
              const blds = this.world.buildings || [];
              for (let bi = 0; bi < blds.length; bi++) {
                const b = blds[bi];
                if (!b || b.hp <= 0) continue;
                const parts = getBuildingOBBs(b);
                const env = parts.envelope || parts[0];
                const br = (env ? env.boundRadius : b.radius || 3.5) + 0.55;
                const dx = px - b.x;
                const dz = pz - b.z;
                if (dx * dx + dz * dz >= br * br) continue;
                for (let pi = 0; pi < parts.length; pi++) {
                  const part = parts[pi];
                  if (
                    py >= part.minY - 0.35 &&
                    py <= part.maxY + 0.45 &&
                    pointToOBBSignedDist2D(px, pz, part) < 0.45
                  ) {
                    hitBld = true;
                    break;
                  }
                }
                if (hitBld) break;
              }
            }
            if (!hitBld) {
              const mines = this.world.mines || [];
              for (let mi = 0; mi < mines.length; mi++) {
                const m = mines[mi];
                if (!m) continue;
                const mr = (m.isSmall ? 1.45 : (m.radius || 3.4)) * (m.scale || 1.0) * 0.95;
                const dx = px - m.x;
                const dz = pz - m.z;
                if (dx * dx + dz * dz < mr * mr && py < (m.y || this.world.heightAt(m.x, m.z)) + 2.6 * (m.scale || 1.0)) {
                  hitBld = 'mine';
                  break;
                }
              }
            }
            if (!hitBld && !isDemoPov) {
              const props = this.world.props || [];
              for (let pri = 0; pri < props.length; pri++) {
                const pr = props[pri];
                if (!pr || !pr.kind || pr.kind.startsWith('blocker')) continue;
                const spec = PROP_OBB_SPECS[pr.kind];
                if (spec && spec.walkable) continue;
                const ps = pr.scale || 1.0;
                const isTree = pr.kind.includes('tree') || pr.kind === 'bush' || pr.kind === 'bush3';
                const prRad = (isTree
                  ? Math.max(1.2, 1.35 * ps)
                  : Math.min(5.8, Math.max(1.1, Math.max(spec?.halfX || 1.6, spec?.halfZ || 1.4) * ps * 0.88))) + 0.48;
                const maxH = isTree ? 7.5 * ps : (spec?.maxY || 3.4) * ps;
                const dx = px - pr.x;
                const dz = pz - pr.z;
                if (dx * dx + dz * dz < prRad * prRad && py >= (pr.y || 0) - 0.5 && py < (pr.y || 0) + maxH) {
                  hitBld = 'prop';
                  break;
                }
              }
            }
            if (hitBld) {
              const minCamDist = hitBld === 'mine'
                ? Math.max(0.65, (tu.radius || 0.30) * 1.4)
                : hitBld === 'prop'
                  ? Math.max(1.25, (tu.radius || 0.30) * 1.8)
                  : (!isDemoPov
                    ? Math.max(0.55, (tu.radius || 0.30) * 1.2)
                    : Math.max(1.25, (tu.radius || 0.30) * 1.8));
              dist = Math.max(minCamDist, probeD - 0.35);
              break;
            }
          }
          const eyeX = pivotX + dirX * dist;
          const eyeZ = pivotZ + dirZ * dist;
          // Multi-sample slope clearance prevents near-plane clipping into steep hillsides behind camera
          const groundEyeMax = Math.max(
            this.world.heightAt(eyeX, eyeZ),
            this.world.heightAt(eyeX + 0.42, eyeZ),
            this.world.heightAt(eyeX - 0.42, eyeZ),
            this.world.heightAt(eyeX, eyeZ + 0.42),
            this.world.heightAt(eyeX, eyeZ - 0.42)
          );
          const eyeY = Math.max(groundEyeMax + 0.58, pivotY + dirY * dist);
          return {
            mode: 'spectator',
            isFirstPerson: false,
            interpAlpha: alpha,
            fovRadians: (baseFov * Math.PI) / 180,
            eyeX,
            eyeY,
            eyeZ,
            targetX: pivotX + fwdX * 12.0,
            targetY: pivotY + fwdY * 12.0,
            targetZ: pivotZ + fwdZ * 12.0,
          };
        }
      }

      // Freecam mode: smoothly interpolate native demo spectator freecam at 60-120Hz between 15Hz snapshots
      if (this._nativeDemoState && !this._demoUserFreecam && this._demoSpecInterp) {
        const dsi = this._demoSpecInterp;
        const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
        const maxU = this._nativeDemoState?.paused ? 1.0 : 1.15;
        const u = clamp((nowMs - dsi.snapAtMs) / Math.max(16, dsi.snapDurMs || 67), 0, maxU);
        this.uiState.specCamX = dsi.prevX + (dsi.targetX - dsi.prevX) * u;
        this.uiState.specCamY = dsi.prevY + (dsi.targetY - dsi.prevY) * u;
        this.uiState.specCamZ = dsi.prevZ + (dsi.targetZ - dsi.prevZ) * u;
        const dYaw = wrapAngle(dsi.targetYaw - dsi.prevYaw);
        this.uiState.specYaw = wrapAngle(dsi.prevYaw + dYaw * u);
        this.uiState.specPitch = dsi.prevPitch + (dsi.targetPitch - dsi.prevPitch) * u;
      }
      const yaw = this.uiState.specYaw || 0;
      const pitch = this.uiState.specPitch || 0;
      const cosP = Math.cos(pitch);
      const dirX = Math.sin(yaw) * cosP;
      const dirY = Math.sin(pitch);
      const dirZ = Math.cos(yaw) * cosP;
      const eyeX = this.uiState.specCamX !== undefined ? this.uiState.specCamX : -88;
      const eyeY = this.uiState.specCamY !== undefined ? this.uiState.specCamY : 28;
      const eyeZ = this.uiState.specCamZ !== undefined ? this.uiState.specCamZ : 88;
      return {
        mode: 'spectator',
        isFirstPerson: false,
        interpAlpha: alpha,
        fovRadians: (baseFov * Math.PI) / 180,
        eyeX,
        eyeY,
        eyeZ,
        targetX: eyeX + dirX * 10,
        targetY: eyeY + dirY * 10,
        targetZ: eyeZ + dirZ * 10,
      };
    }

    // Authentic Savage XR / DRX Camera:
    // Slot [1] = Close 3rd-Person Melee Action Camera!
    // Slot [2] = 1st-Person Ranged FPS Camera with Viewmodel & Optical Scope!
    const p = this.world.player;
    const useFirstPerson =
      !p.dead &&
      p.activeSlot === 2 &&
      !p.def.isSiege &&
      !this.uiState.forceThirdPerson;
    this.uiState.isFirstPerson = useFirstPerson;

    // Sub-tick C0-continuous interpolated player coordinates + smooth DRX reconciliation offset (eliminates 83Hz/60Hz beat & 20Hz snapshot rubber-banding!)
    const canLerpPos =
      typeof p.renderPrevX === 'number' &&
      Math.hypot(p.x - p.renderPrevX, p.y - p.renderPrevY, p.z - p.renderPrevZ) < 4.5;
    const visErrX = p._drxVisErrX || 0;
    const visErrY = p._drxVisErrY || 0;
    const visErrZ = p._drxVisErrZ || 0;
    const px = (canLerpPos ? p.renderPrevX + (p.x - p.renderPrevX) * alpha : p.x) + visErrX;
    const py = (canLerpPos ? p.renderPrevY + (p.y - p.renderPrevY) * alpha : p.y) + visErrY;
    const pz = (canLerpPos ? p.renderPrevZ + (p.z - p.renderPrevZ) * alpha : p.z) + visErrZ;

    const cosP = Math.cos(p.pitch);
    const dirX = Math.sin(p.yaw) * cosP;
    const dirY = Math.sin(p.pitch);
    const dirZ = Math.cos(p.yaw) * cosP;

    const baseFov = clamp(Number(this.settings?.fov) || 74, 65, 105);

    if (useFirstPerson) {
      const eyeH = py + (p.def?.eyeHeight || 1.25) * p.scale;
      const zoomed = this.mouseDownR;
      this.uiState.zoomed = zoomed;
      const eqWep = p.equippedWeapon;
      const wepMinFov = eqWep?.id === 'coilrifle'
        ? 32
        : Number(eqWep?.minFov) > 0 && Number(eqWep?.minFov) < 90
          ? Number(eqWep.minFov)
          : eqWep?.id === 'sniperbow' || eqWep?.id === 'lightning'
            ? 20
            : 48;
      const baseFpFov = clamp(baseFov - 2, 60, 105);
      // Official Savage XR/DRX charge-to-zoom on Marksman's Bow & Lightning (minfov = 20deg) + RMB zoom (Coil Rifle 40deg)
      const chargeZoomRatio =
        p.weaponCharging && wepMinFov < 40 ? clamp(p.weaponChargeRatio || 0, 0, 1) : 0;
      const fovDeg = zoomed
        ? wepMinFov
        : chargeZoomRatio > 0
          ? baseFpFov + (wepMinFov - baseFpFov) * chargeZoomRatio
          : baseFpFov;
      // Authentic Savage XR/DRX bow-draw tension camera tremor while charging bow / sniperbow
      let fpDirX = dirX;
      let fpDirY = dirY;
      let fpDirZ = dirZ;
      const wepIdFp = p.equippedWeapon?.id || '';
      if (
        p.weaponCharging &&
        (p.weaponChargeRatio || 0) > 0.15 &&
        (wepIdFp === 'bow' || wepIdFp === 'sniperbow')
      ) {
        const tShake = this.world?.time || performance.now() * 0.001;
        const cRatio = clamp(p.weaponChargeRatio || 0, 0, 1);
        const maxSec = Math.max(0.1, (p.equippedWeapon?.chargeTimeMs || 800) / 1000);
        const overHold = Math.max(0, (p.weaponChargeTime || 0) - maxSec);
        const amp = 0.0034 * Math.pow(cRatio, 1.5) * (1.0 + Math.min(1.2, overHold * 0.6));
        const dYaw = (Math.sin(tShake * 41.0) * 0.6 + Math.cos(tShake * 63.0) * 0.4) * amp;
        const dPitch = (Math.cos(tShake * 49.0) * 0.6 + Math.sin(tShake * 71.0) * 0.4) * amp;
        const sYaw = p.yaw + dYaw;
        const sPitch = clamp(p.pitch + dPitch, -1.42, 1.42);
        const sCosP = Math.cos(sPitch);
        fpDirX = Math.sin(sYaw) * sCosP;
        fpDirY = Math.sin(sPitch);
        fpDirZ = Math.cos(sYaw) * sCosP;
      }
      return {
        mode: 'warrior',
        isFirstPerson: true,
        interpAlpha: alpha,
        fovRadians: (fovDeg * Math.PI) / 180,
        eyeX: px,
        eyeY: eyeH,
        eyeZ: pz,
        targetX: px + fpDirX * 10,
        targetY: eyeH + fpDirY * 10,
        targetZ: pz + fpDirZ * 10,
      };
    }

    this.uiState.zoomed = false;
    // Close Silverback / Savage XR & DRX 3rd-person melee duel camera (cl_cameraDistance = 40 + 15 = 55 SB):
    // Locked horizontal anchor on interpolated (px, pz) + dt-exponential vertical step smoothing = zero strafe/sprint jitter!
    const targetDist =
      (p.def.isSiege
        ? 9.4
        : p.blocking
          ? 3.05
          : p.sprinting || p.autoRunning
            ? 3.65
            : 3.35) * p.scale;
    const distAlpha = 1 - Math.exp(-(PHYSICS_PARAMS.cl_cameraDistLerp || 8.0) * 1.6 * dtCam);
    if (this._camDist === undefined || Math.abs(targetDist - this._camDist) > 3.5) {
      this._camDist = targetDist;
    } else {
      this._camDist += (targetDist - this._camDist) * distAlpha;
    }

    const vertAlpha = 1 - Math.exp(-16.0 * dtCam);
    const snapTeleport =
      this._camAnchorY === undefined || Math.abs(py - this._camAnchorY) > 3.5;
    this._camAnchorX = px;
    this._camAnchorZ = pz;
    if (snapTeleport) {
      this._camAnchorY = py;
    } else {
      this._camAnchorY += (py - this._camAnchorY) * vertAlpha;
    }

    const distBack = this._camDist;
    const shoulder = p.def.isSiege ? 0 : 0.24 * p.scale;
    const effPitch = clamp(p.pitch - (p.camHitPitch || 0), -1.08, 1.08);
    const camX = this._camAnchorX - Math.sin(p.yaw) * distBack - Math.cos(p.yaw) * shoulder;
    const camZ = this._camAnchorZ - Math.cos(p.yaw) * distBack + Math.sin(p.yaw) * shoulder;
    const minGround = this.world.heightAt(camX, camZ) + 0.72;
    const camY = Math.max(
      minGround,
      this._camAnchorY + (1.42 - effPitch * 1.25) * p.scale - (p.camLandDip || 0)
    );
    const fov3p =
      p.sprinting || p.autoRunning || (p.leapTimer || 0) > 0
        ? Math.min(110, baseFov + 4)
        : baseFov;

    return {
      mode: 'warrior',
      isFirstPerson: false,
      interpAlpha: alpha,
      fovRadians: (fov3p * Math.PI) / 180,
      eyeX: camX,
      eyeY: camY,
      eyeZ: camZ,
      targetX: this._camAnchorX + Math.sin(p.yaw) * 6,
      targetY: this._camAnchorY + 1.48 * p.scale + Math.sin(effPitch) * 2.8,
      targetZ: this._camAnchorZ + Math.cos(p.yaw) * 6,
    };
  }

  _exitPointerLock() {
    if (document.pointerLockElement && document.exitPointerLock) {
      try {
        document.exitPointerLock();
      } catch (_) {
        // Ignore
      }
    }
  }

  setSimSpeed(multiplier) {
    const num = Number(multiplier);
    if (Number.isFinite(num) && num > 0) {
      this.simSpeed = clamp(num, 0.25, 32);
    }
    return this.simSpeed;
  }

  fastForward(seconds, renderAfter = true) {
    if (!this.world) {
      return { ticks: 0, simulatedSeconds: 0, matchOver: false };
    }
    const totalTicks = Math.max(0, Math.round(Math.max(0, Number(seconds) || 0) / SIM_STEP));
    let ticks = 0;
    for (; ticks < totalTicks; ticks++) {
      if (typeof this.world.captureRenderPrevState === 'function') {
        this.world.captureRenderPrevState();
      }
      this._updatePlayerInput(SIM_STEP);
      if (this.ai) this.ai.update(SIM_STEP);
      this.world.update(SIM_STEP);
      if (this.world.matchOver && !this.world.endgameDuel?.active) {
        ticks++;
        break;
      }
    }
    if (renderAfter && this.renderer) {
      const camState = this._buildCameraState(SIM_STEP, 1.0);
      this.renderer.render(this.world, camState);
      if (this.menuScreen && this.menuScreen.classList.contains('hidden')) {
        this.hud.update(this.world, this.uiState, this.renderer, this.currentFps);
      }
    }
    return {
      ticks,
      simulatedSeconds: ticks * SIM_STEP,
      matchOver: Boolean(this.world.matchOver),
    };
  }

  getPerfStats() {
    return {
      currentFps: this.currentFps,
      emaFrameMs: this.renderer ? this.renderer.emaFrameMs : this.emaFrameMs,
      lastSimMs: this.lastSimMs,
      lastRenderMs: this.lastRenderMs,
      lastHudMs: this.lastHudMs,
      renderScale: this.renderer ? this.renderer.renderScale : 1.0,
      shadowFrameInterval: this.renderer ? this.renderer.shadowFrameInterval : 1,
      renderStats: this.renderer ? this.renderer.lastRenderStats : null,
      terrainLodStats: this.renderer ? this.renderer.lastTerrainLodStats : null,
    };
  }

  _loop(nowMs) {
    const rawElapsedMs = nowMs - this.lastFrameMs;
    const rawDt = Math.min(0.1, Math.max(0.001, rawElapsedMs / 1000));
    this.lastFrameMs = nowMs;

    if (rawElapsedMs > 0 && rawElapsedMs < 250) {
      this.emaFrameMs = this.emaFrameMs * 0.9 + rawElapsedMs * 0.1;
      if (!this._nativeDemoState && this.renderer && typeof this.renderer.updateAdaptiveQuality === 'function') {
        this.renderer.updateAdaptiveQuality(rawElapsedMs);
      }
    }

    this.fpsFrames += 1;
    this.fpsTimer += rawDt;
    if (this.fpsTimer >= 0.5) {
      this.currentFps = Math.round(this.fpsFrames / this.fpsTimer);
      this.fpsFrames = 0;
      this.fpsTimer = 0;
    }

    if (this.world && this.ai && this.renderer) {
      const tSim0 = performance.now();
      if (!this.qaFrozen) {
        const speedMult = this.simSpeed || 1.0;
        const maxSteps = Math.min(192, Math.max(6, Math.ceil(6 * speedMult)));
        this.accumulator += rawDt * speedMult;
        let steps = 0;
        while (this.accumulator >= SIM_STEP && steps < maxSteps) {
          if (typeof this.world.captureRenderPrevState === 'function') {
            this.world.captureRenderPrevState();
          }
          this._updatePlayerInput(SIM_STEP);
          if (!this.world?.drxRemoteActive) this.ai.update(SIM_STEP);
          this.world.update(SIM_STEP);
          if (this.world?.drxRemoteActive && !this.world?.isNativeDemo && !this._loadingActive) {
            this._drxSimAccumMs = Math.min(255, (this._drxSimAccumMs || 0) + SIM_STEP * 1000);
          }
          this.accumulator -= SIM_STEP;
          steps += 1;
        }
        if (steps >= maxSteps && this.accumulator > SIM_STEP * maxSteps) {
          this.accumulator = 0;
        }
      }
      const tSim1 = performance.now();
      this.lastSimMs = tSim1 - tSim0;

      if (
        this.mpClient &&
        this.mpClient.roomId &&
        this.menuScreen.classList.contains('hidden') &&
        !this.uiState.spectatorMode &&
        this.uiState.mode !== 'spectator' &&
        !this.world.player?.isSpectator &&
        this.mpClient.role !== 'spectator'
      ) {
        const snap = this.world.exportLocalNetState(this.mpClient.peerId);
        if (snap) this.mpClient.sendState(snap, nowMs);
      }

      if (
        this.world?.drxRemoteActive &&
        !this.world?.isNativeDemo &&
        !this._nativeDemoState &&
        !this._loadingActive &&
        this.mpClient &&
        typeof this.mpClient.sendDrxInput === 'function' &&
        this.menuScreen.classList.contains('hidden')
      ) {
        const now = nowMs || (typeof performance !== 'undefined' ? performance.now() : Date.now());
        // Unified Silverback CNET_INPUTSTATE pump: lock deltaMs 1:1 to accumulated SIM_STEP time
        // (strictly >= 12ms to satisfy svr_stopabusivefps=1 @ 0x144b52) so client & server simulated time never drift!
        const isSpecInput = this.uiState.spectatorMode || this.uiState.mode === 'spectator';
        const hasImmediateEdge = Boolean(
          this._drxAttackPressPending || this._drxJumpPressPending || this._drxLeapPressPending
        );
        const simAccumMs = this._drxSimAccumMs || 0;
        const readyToSend = isSpecInput
          ? !this._lastDrxInputSentMs || now - this._lastDrxInputSentMs >= 20
          : simAccumMs >= (hasImmediateEdge ? 12.0 : 15.5) ||
            (!this._lastDrxInputSentMs && now > 0);
        if (readyToSend) {
          let deltaMs;
          if (!isSpecInput && simAccumMs >= 12.0) {
            deltaMs = clamp(Math.round(simAccumMs), 12, 255);
            this._drxSimAccumMs = Math.max(0, simAccumMs - deltaMs);
          } else {
            deltaMs = this._lastDrxInputSentMs
              ? clamp(Math.round(now - this._lastDrxInputSentMs), 12, 255)
              : 16;
            this._drxSimAccumMs = 0;
          }
          this._lastDrxInputSentMs = now;
          if (this.uiState.spectatorMode || this.uiState.mode === 'spectator') {
            this.mpClient.sendDrxInput({
              deltaMs,
              x: this.uiState.specCamX || 0,
              y: this.uiState.specCamY || 0,
              z: this.uiState.specCamZ || 0,
              yaw: this.uiState.specYaw || 0,
              pitch: this.uiState.specPitch || 0,
              fwd: 0,
              strafe: 0,
              buttons: 0,
            });
          } else if (this.world.player && !this.world.player.dead) {
            const p = this.world.player;
            // Exact game64.so Phys_DoCombat (0x17ba90) + CL_SEP_Frame _auto_attack (0x130b90..0x131c8c):
            // Server latches ps->flags |= 0x04 whenever buttons & 0x01 and rejects both AS_IDLE and
            // AS_MELEE_1..4 flurry chains until a 0-bit packet clears 0x04.
            // Official DRX _auto_attack forces button1=0 while now <= autoAttackTimer, then pulses
            // button1=1 for 1 frame and sets autoAttackTimer = now + 120ms (0x78) so every flurry
            // window and idle recovery catches a clean server rising edge!
            let attackBit = 0;
            if (this._drxLastSentAttack) {
              if (this._drxAttackReleasePending || !this.mouseDownL) {
                attackBit = 0;
                this._drxAttackReleasePending = false;
              } else if (p.activeSlot === 1) {
                // Holding LMB in Slot 1 melee: drop to 0 after 1 tick so server clears ps->flags & 0x04
                attackBit = 0;
              } else {
                attackBit = 1;
              }
            } else {
              if (this._drxAttackPressPending) {
                attackBit = 1;
                this._drxAttackPressPending = false;
                if (p.activeSlot === 1) {
                  // Wait 280ms past initial click before auto-attacking so normal single clicks
                  // (80-220ms) send exactly ONE rising edge and never queue a second flurry swing.
                  this._drxAutoAttackTimer = now + 280;
                }
              } else if (this.mouseDownL) {
                if (p.activeSlot === 1) {
                  const srvAttackLatched = Boolean(Number(p.drxServerFlags || 0) & 0x04);
                  const autoDue = now >= (this._drxAutoAttackTimer || 0);
                  if (autoDue && (!srvAttackLatched || now >= (this._drxAutoAttackTimer || 0) + 80)) {
                    attackBit = 1;
                    this._drxAutoAttackTimer = now + 120;
                  }
                } else {
                  attackBit = 1;
                }
              }
            }
            this._drxLastSentAttack = Boolean(attackBit);

            let buttons = 0;
            if (attackBit) buttons |= 1;
            if (p.blocking || this._drxLeapPressPending || (p.faction === 'beast' && this.mouseDownR && (p.leapTimer || 0) > 0)) {
              buttons |= 2;
              this._drxLeapPressPending = false;
            }
            if (this.keys.has('Space') || this._drxJumpPressPending) {
              buttons |= 4;
              this._drxJumpPressPending = false;
            }
            if (p.sprinting) buttons |= 8;
            if (this.keys.has('KeyE')) buttons |= 16;
            const axes = this._getPlayerMoveAxes();
            const cseq = ++this._drxClientInputSeq;
            if (p._drxJustSnapped) {
              p._drxJustSnapped = false;
              this._drxPrevSentPosX = p.x;
              this._drxPrevSentPosZ = p.z;
              p._drxReconcileShiftX = 0;
              p._drxReconcileShiftZ = 0;
            }
            const dx = this._drxPrevSentPosX !== null ? (p.x - this._drxPrevSentPosX) - (p._drxReconcileShiftX || 0) : 0;
            const dz = this._drxPrevSentPosZ !== null ? (p.z - this._drxPrevSentPosZ) - (p._drxReconcileShiftZ || 0) : 0;
            p._drxReconcileShiftX = 0;
            p._drxReconcileShiftZ = 0;
            this._drxPrevSentPosX = p.x;
            this._drxPrevSentPosZ = p.z;
            const vyImpulse = this._drxPrevOnGround !== false && !p.onGround && (p.vy || 0) > 0.1 ? p.vy : 0;
            this._drxPrevOnGround = Boolean(p.onGround);
            if (typeof this.world.recordDrxInput === 'function') {
              this.world.recordDrxInput({
                seq: cseq,
                dtSec: deltaMs / 1000,
                x: p.x,
                y: p.y,
                z: p.z,
                dx,
                dz,
                vyImpulse,
                onGround: Boolean(p.onGround),
                sprinting: Boolean(p.sprinting),
              });
            }
            this.mpClient.sendDrxInput({
              clientSeq: cseq,
              deltaMs,
              x: p.x,
              y: p.y,
              z: p.z,
              yaw: p.yaw,
              pitch: p.pitch,
              fwd: axes.fwd,
              strafe: axes.strafe,
              buttons,
              slot: p.activeSlot || 1,
            });
          }
        }
      }

      const interpAlpha = this.qaFrozen ? 1.0 : clamp(this.accumulator / SIM_STEP, 0, 1);
      const camState = this._buildCameraState(rawDt, interpAlpha);
      const listenerYaw =
        this.uiState.mode === 'warrior' && this.world.player ? this.world.player.yaw : 0;
      const listenerX =
        this.uiState.mode === 'warrior' && this.world.player ? camState.targetX : camState.targetX;
      const listenerZ =
        this.uiState.mode === 'warrior' && this.world.player ? camState.targetZ : camState.targetZ;
      this.sfx.setListener(listenerX, listenerZ, listenerYaw);

      const tRen0 = performance.now();
      this.renderer.render(this.world, camState);
      const tRen1 = performance.now();
      this.lastRenderMs = tRen1 - tRen0;

      if (this.menuScreen.classList.contains('hidden')) {
        const tHud0 = performance.now();
        this.hud.update(this.world, this.uiState, this.renderer, this.currentFps);
        this.lastHudMs = performance.now() - tHud0;
        if (this.world.matchOver && !this.gameOverShown) {
          this.gameOverShown = true;
          this.hud.hideLoadout();
          this.sfx.setMusicMode('victory', this.world.mapDef.id);
          if (this.world.endgameDuel?.active) {
            // Keep live Post-Game 1v1 Duel Arena interactive instead of freezing behind a blocking modal!
            this.uiState.mode = 'warrior';
            this.world.exitCommanderSeat(this.world.player);
            this.uiState.hoverAimActive = true;
          } else {
            this._exitPointerLock();
            this.hud.showGameOver(this.world);
          }
        }
      }
    }

    requestAnimationFrame((t) => this._loop(t));
  }
}

function bootSavageDRX() {
  if (window.__savageDrxClient) return;
  window.__savageDrxClient = new SavageDRXClient();
  window.game = window.__savageDrxClient;
}

if (document.readyState === 'loading') {
  window.addEventListener('DOMContentLoaded', bootSavageDRX, { once: true });
} else {
  bootSavageDRX();
}
