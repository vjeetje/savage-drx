// Savage DRX — Real-Time Same-Origin WebSocket Multiplayer Client
// Strictly ephemeral in-memory session state; zero browser persistent storage.

import { WORLD_ATLAS_30_MAPS } from '../config.js';

const ALLOWED_MAPS = new Set([
  ...WORLD_ATLAS_30_MAPS,
  'normandy',
  'endofdays',
  'winter',
]);
const ALLOWED_MODES = new Set([
  'rts', 'duel', 'standard', 'instagib', 'samurai', 'deathmatch', 'footy', 'tag', 'elementary',
]);
const ALLOWED_FACTIONS = new Set(['human', 'beast']);
const ALLOWED_ROOM_ROLES = new Set(['spectator', 'human', 'beast']);

function sanitizeRoomLabel(raw) {
  const cleaned = String(raw || '')
    .replace(/[^A-Za-z0-9 _-]/g, '')
    .trim()
    .slice(0, 24);
  return cleaned || 'Newerth Arena';
}

export class MultiplayerClient {
  constructor(callbacks = {}) {
    this.cb = callbacks;
    this.ws = null;
    this.connected = false;
    this.connecting = false;
    this.peerId = null;
    this.sessionToken = null; // Ephemeral memory-only token; cleared on disconnect
    this.roomId = null;
    this.roomInfo = null;
    this.role = null;
    this.rooms = [];
    this.drxServers = [];
    this.lastDrxStatus = null;
    this._lastStateSentMs = 0;
    this._stateIntervalMs = 48; // ~20.8 Hz snapshot broadcast
  }

  _resolveHttpOrigin() {
    const loc =
      (typeof globalThis !== 'undefined' && (globalThis.location || globalThis.window?.location)) ||
      null;
    if (!loc || !loc.host) return null;
    const proto = loc.protocol === 'https:' ? 'https:' : 'http:';
    return `${proto}//${loc.host}`;
  }

  _resolveWsUrl() {
    const loc =
      (typeof globalThis !== 'undefined' && (globalThis.location || globalThis.window?.location)) ||
      null;
    if (!loc || !loc.host) return null;
    const wsProto = loc.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${wsProto}//${loc.host}/ws`;
  }

  async fetchRooms() {
    const origin = this._resolveHttpOrigin();
    if (!origin || typeof fetch !== 'function') return this.rooms;
    try {
      const resp = await fetch(`${origin}/api/rooms`, {
        method: 'GET',
        cache: 'no-store',
        credentials: 'same-origin',
      });
      if (!resp.ok) return this.rooms;
      const data = await resp.json();
      if (data && Array.isArray(data.rooms)) {
        this.rooms = data.rooms;
        if (typeof this.cb.onRoomsUpdated === 'function') {
          this.cb.onRoomsUpdated(this.rooms);
        }
      }
    } catch {
      // Offline or mock test environment without live HTTP socket
    }
    return this.rooms;
  }

  async fetchDrxServers() {
    const origin = this._resolveHttpOrigin();
    if (!origin || typeof fetch !== 'function') {
      return { protocol: 12, source: 'offline', servers: this.drxServers };
    }
    try {
      const resp = await fetch(`${origin}/api/drx_servers`, {
        method: 'GET',
        cache: 'no-store',
        credentials: 'same-origin',
      });
      if (!resp.ok) return { protocol: 12, source: 'error', servers: this.drxServers };
      const data = await resp.json();
      if (data && Array.isArray(data.servers)) {
        this.drxServers = data.servers;
        return data;
      }
    } catch {
      // Offline or mock environment
    }
    return { protocol: 12, source: 'offline', servers: this.drxServers };
  }

  async connectToDrxServer(address = '', opts = {}) {
    const cleanAddr = String(address || '').trim();
    if (!cleanAddr) return { ok: false, message: 'Missing server address (host:port)' };
    const ok = await this.connect();
    if (!ok) {
      this.lastDrxStatus = {
        addr: cleanAddr,
        reachable: false,
        protocol: 12,
        message: `Local WS bridge unavailable — s2demo offline fallback for ${cleanAddr}`,
      };
      return this.lastDrxStatus;
    }
    const hasExplicitTeam = opts && (opts.team !== undefined && opts.team !== null);
    const team = hasExplicitTeam ? Number(opts.team) : (opts && opts.spectate ? 0 : null);
    const hintMap = String(opts?.map || '').trim();
    const sent = this._sendRaw({
      type: 'connect_drx',
      addr: cleanAddr,
      ...(team !== null ? { team } : {}),
      ...(hintMap ? { map: hintMap } : {}),
    });
    return {
      ok: sent,
      addr: cleanAddr,
      protocol: 12,
      team,
      message: sent ? `UDP S2Connect dispatched to ${cleanAddr} via /ws bridge${team !== null ? ` (team ${team})` : ' (lobby)'}` : 'Failed to send connect_drx',
    };
  }

  setDrxTeam(team = 0) {
    return this._sendRaw({ type: 'drx_set_team', team: Number(team) || 0 });
  }

  async fetchDrxMap(mapId = '', mapUrl = 'https://sav1maps.savagedrx.com') {
    const origin = this._resolveHttpOrigin();
    const cleanMap = String(mapId || '').trim();
    if (!origin || !cleanMap || typeof fetch !== 'function') {
      return { ok: false, map: cleanMap, error: 'Map bridge unavailable' };
    }
    try {
      const qs = `map=${encodeURIComponent(cleanMap)}&url=${encodeURIComponent(mapUrl || 'https://sav1maps.savagedrx.com')}`;
      const resp = await fetch(`${origin}/api/drx_map?${qs}`, {
        method: 'GET',
        cache: 'no-store',
        credentials: 'same-origin',
      });
      return await resp.json();
    } catch {
      return { ok: false, map: cleanMap, error: 'Failed to fetch /api/drx_map' };
    }
  }

  sendDrxInput(input = {}) {
    return this._sendRaw({ type: 'drx_input', input });
  }

  sendDrxCommand(payload = {}) {
    if (!payload || typeof payload !== 'object') return false;
    return this._sendRaw({ type: 'drx_command', ...payload });
  }

  sendDrxChat(text = '') {
    const clean = String(text || '').trim().slice(0, 140);
    if (!clean) return false;
    return this._sendRaw({ type: 'drx_chat', text: clean });
  }

  disconnectDrx() {
    return this._sendRaw({ type: 'drx_disconnect' });
  }

  async playNativeDemo(filename = '') {
    const clean = String(filename || '').trim();
    if (!clean) return false;
    const ok = await this.connect();
    if (!ok) return false;
    return this._sendRaw({ type: 'demo_play', filename: clean });
  }

  controlNativeDemo(payload = {}) {
    if (!payload || typeof payload !== 'object') return false;
    return this._sendRaw({ type: 'demo_control', ...payload });
  }

  connect() {
    if (this.connected && this.ws) {
      return Promise.resolve(true);
    }
    if (this.connecting && this._connectPromise) {
      return this._connectPromise;
    }
    const wsUrl = this._resolveWsUrl();
    if (!wsUrl || typeof WebSocket !== 'function') {
      return Promise.resolve(false);
    }

    this.connecting = true;
    this._connectPromise = new Promise((resolve) => {
      let settled = false;
      const finish = (ok) => {
        if (settled) return;
        settled = true;
        this.connecting = false;
        resolve(ok);
      };

      let sock = null;
      try {
        sock = new WebSocket(wsUrl);
      } catch {
        finish(false);
        return;
      }
      this.ws = sock;

      sock.addEventListener('open', () => {
        this.connected = true;
        if (typeof this.cb.onStatus === 'function') {
          this.cb.onStatus('Connected to Local Multiplayer Relay');
        }
      });

      sock.addEventListener('message', (ev) => {
        if (typeof ev.data !== 'string' || ev.data.length > 2097152) return;
        let msg = null;
        try {
          msg = JSON.parse(ev.data);
        } catch {
          return;
        }
        if (!msg || typeof msg !== 'object') return;
        this._handleServerMessage(msg, finish);
      });

      sock.addEventListener('close', () => {
        const wasConnected = this.connected;
        this._clearEphemeralSession();
        finish(false);
        if (wasConnected && typeof this.cb.onDisconnected === 'function') {
          this.cb.onDisconnected();
        }
      });

      sock.addEventListener('error', () => {
        finish(false);
      });
    });
    return this._connectPromise;
  }

  _clearEphemeralSession() {
    this.ws = null;
    this.connected = false;
    this.connecting = false;
    this.peerId = null;
    this.sessionToken = null;
    this.roomId = null;
    this.roomInfo = null;
    this.role = null;
    this._connectPromise = null;
  }

  disconnect() {
    const sock = this.ws;
    this._clearEphemeralSession();
    if (sock) {
      try {
        sock.close(1000, 'Client disconnect');
      } catch {
        // Ignore close error
      }
    }
  }

  _sendRaw(payload) {
    if (!this.connected || !this.ws || this.ws.readyState !== 1 || !this.sessionToken) return false;
    const body = { ...payload, token: this.sessionToken };
    try {
      this.ws.send(JSON.stringify(body));
      return true;
    } catch {
      return false;
    }
  }

  _handleServerMessage(msg, onWelcomeDone) {
    switch (msg.type) {
      case 'welcome': {
        this.peerId = typeof msg.peerId === 'string' ? msg.peerId : null;
        this.sessionToken = typeof msg.sessionToken === 'string' ? msg.sessionToken : null;
        if (Array.isArray(msg.rooms)) {
          this.rooms = msg.rooms;
          if (typeof this.cb.onRoomsUpdated === 'function') {
            this.cb.onRoomsUpdated(this.rooms);
          }
        }
        if (typeof onWelcomeDone === 'function') onWelcomeDone(true);
        break;
      }
      case 'rooms': {
        if (Array.isArray(msg.rooms)) {
          this.rooms = msg.rooms;
          if (typeof this.cb.onRoomsUpdated === 'function') {
            this.cb.onRoomsUpdated(this.rooms);
          }
        }
        break;
      }
      case 'room_joined': {
        this.roomId = typeof msg.roomId === 'string' ? msg.roomId : null;
        this.roomInfo = msg.room || null;
        const me = Array.isArray(this.roomInfo?.members)
          ? this.roomInfo.members.find((m) => m && m.peerId === this.peerId)
          : null;
        this.role = me?.faction || null;
        if (typeof this.cb.onRoomJoined === 'function') {
          this.cb.onRoomJoined(this.roomInfo);
        }
        break;
      }
      case 'room_left': {
        this.roomId = null;
        this.roomInfo = null;
        this.role = null;
        if (typeof this.cb.onRoomLeft === 'function') {
          this.cb.onRoomLeft();
        }
        break;
      }
      case 'room_updated': {
        if (msg.room) this.roomInfo = msg.room;
        const me = Array.isArray(this.roomInfo?.members)
          ? this.roomInfo.members.find((m) => m && m.peerId === this.peerId)
          : null;
        if (me?.faction) this.role = me.faction;
        if (typeof this.cb.onRoomUpdated === 'function') {
          this.cb.onRoomUpdated(this.roomInfo, msg);
        }
        break;
      }
      case 'team_ack': {
        if (msg.accepted && msg.room) {
          this.roomInfo = msg.room;
          this.role = msg.faction || this.role;
        }
        if (typeof this.cb.onTeamAck === 'function') {
          this.cb.onTeamAck(msg);
        }
        break;
      }
      case 'building_placed': {
        if (msg.building && typeof this.cb.onBuildingPlaced === 'function') {
          this.cb.onBuildingPlaced(msg.building, msg.peerId);
        }
        break;
      }
      case 'building_updated': {
        if (msg.building && typeof this.cb.onBuildingUpdated === 'function') {
          this.cb.onBuildingUpdated(msg.building, msg.peerId);
        }
        break;
      }
      case 'commander_updated': {
        if (msg.room) this.roomInfo = msg.room;
        if (typeof this.cb.onCommanderUpdated === 'function') {
          this.cb.onCommanderUpdated(msg);
        }
        break;
      }
      case 'peer_joined': {
        if (msg.room) this.roomInfo = msg.room;
        if (typeof this.cb.onPeerJoined === 'function') {
          this.cb.onPeerJoined(msg.peerId, msg.faction, this.roomInfo);
        }
        break;
      }
      case 'peer_left': {
        if (msg.room) this.roomInfo = msg.room;
        if (typeof this.cb.onPeerLeft === 'function') {
          this.cb.onPeerLeft(msg.peerId, this.roomInfo);
        }
        break;
      }
      case 'peer_state': {
        if (typeof this.cb.onPeerState === 'function' && msg.state) {
          this.cb.onPeerState(msg.state);
        }
        break;
      }
      case 'peer_event': {
        if (typeof this.cb.onPeerEvent === 'function' && msg.event) {
          this.cb.onPeerEvent(msg.event);
        }
        break;
      }
      case 'drx_status': {
        this.lastDrxStatus = msg;
        if (typeof this.cb.onDrxStatus === 'function') {
          this.cb.onDrxStatus(msg);
        }
        break;
      }
      case 'drx_players': {
        if (typeof this.cb.onDrxPlayers === 'function') {
          this.cb.onDrxPlayers(Array.isArray(msg.players) ? msg.players : [], msg.addr || '');
        }
        break;
      }
      case 'drx_snapshot': {
        if (typeof this.cb.onDrxSnapshot === 'function') {
          this.cb.onDrxSnapshot(msg);
        }
        break;
      }
      case 'drx_sync_state': {
        this.lastDrxSyncState = msg;
        if (typeof this.cb.onDrxSyncState === 'function') {
          this.cb.onDrxSyncState(msg);
        }
        break;
      }
      case 'drx_chat': {
        if (typeof this.cb.onDrxChat === 'function') {
          this.cb.onDrxChat(msg);
        }
        break;
      }
      case 'drx_command_ack': {
        if (typeof this.cb.onDrxCommandAck === 'function') {
          this.cb.onDrxCommandAck(msg);
        }
        break;
      }
      case 'drx_map': {
        if (typeof this.cb.onDrxMap === 'function') {
          this.cb.onDrxMap(msg);
        }
        break;
      }
      case 'drx_loading': {
        this.lastDrxLoading = msg;
        if (typeof this.cb.onDrxLoading === 'function') {
          this.cb.onDrxLoading(msg);
        }
        break;
      }
      case 'demo_loading': {
        if (typeof this.cb.onDemoLoading === 'function') {
          this.cb.onDemoLoading(msg);
        }
        break;
      }
      case 'demo_state': {
        if (typeof this.cb.onDemoState === 'function') {
          this.cb.onDemoState(msg);
        }
        break;
      }
      case 'demo_stopped': {
        if (typeof this.cb.onDemoStopped === 'function') {
          this.cb.onDemoStopped(msg);
        }
        break;
      }
      case 'demo_error': {
        if (typeof this.cb.onDemoError === 'function') {
          this.cb.onDemoError(String(msg.error || 'Demo playback error'));
        }
        break;
      }
      case 'error': {
        if (typeof this.cb.onError === 'function') {
          this.cb.onError(typeof msg.message === 'string' ? msg.message : 'Multiplayer error');
        }
        break;
      }
      default:
        break;
    }
  }

  async createRoom({ name, mapId = 'eden2', mode = 'rts', faction = null } = {}) {
    const ok = await this.connect();
    if (!ok) return false;
    const cleanMode = ALLOWED_MODES.has(mode) ? mode : 'rts';
    const fallbackFac = cleanMode === 'duel' ? 'human' : 'spectator';
    const cleanFac = ALLOWED_ROOM_ROLES.has(faction) ? faction : fallbackFac;
    return this._sendRaw({
      type: 'create_room',
      name: sanitizeRoomLabel(name),
      mapId: ALLOWED_MAPS.has(mapId) ? mapId : 'eden2',
      mode: cleanMode,
      faction: cleanFac,
    });
  }

  async joinRoom(roomId, faction = 'spectator') {
    if (!roomId || typeof roomId !== 'string') return false;
    const ok = await this.connect();
    if (!ok) return false;
    return this._sendRaw({
      type: 'join_room',
      roomId: roomId.slice(0, 32),
      faction: ALLOWED_ROOM_ROLES.has(faction) ? faction : 'spectator',
    });
  }

  requestTeam(faction) {
    if (!this.connected || !this.roomId) return false;
    if (!ALLOWED_ROOM_ROLES.has(faction)) return false;
    return this._sendRaw({
      type: 'request_team',
      faction,
    });
  }

  electCommander() {
    if (!this.connected || !this.roomId) return false;
    return this._sendRaw({ type: 'elect_commander' });
  }

  placeBuilding(buildingSnapshot) {
    if (!this.connected || !this.roomId || !buildingSnapshot) return false;
    return this._sendRaw({
      type: 'place_building',
      building: buildingSnapshot,
    });
  }

  updateBuilding(buildingSnapshot) {
    if (!this.connected || !this.roomId || !buildingSnapshot) return false;
    return this._sendRaw({
      type: 'update_building',
      building: buildingSnapshot,
    });
  }

  leaveRoom() {
    if (!this.roomId) return false;
    const sent = this._sendRaw({ type: 'leave_room' });
    this.roomId = null;
    this.roomInfo = null;
    this.role = null;
    return sent;
  }

  requestRoomList() {
    return this._sendRaw({ type: 'list_rooms' });
  }

  sendState(stateSnapshot, nowMs = 0) {
    if (!this.connected || !this.roomId || this.role === 'spectator' || !stateSnapshot) return false;
    const t = nowMs || (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());
    if (t - this._lastStateSentMs < this._stateIntervalMs) return false;
    this._lastStateSentMs = t;
    return this._sendRaw({
      type: 'state',
      state: stateSnapshot,
    });
  }

  sendCombatEvent(evObj) {
    if (!this.connected || !this.roomId || !evObj) return false;
    return this._sendRaw({
      type: 'combat_event',
      event: evObj,
    });
  }
}
