// Authentic Savage DRX Audio & Soundtrack Engine:
// - Decodes official Silverback .ogg multi-variant SFX pools via WebAudio (with 3D distance attenuation & stereo pan)
// - Streams all 5 official Savage DRX soundtrack .ogg tracks + map environmental ambience loops
// - Includes zero-latency procedural WebAudio fallback for headless or non-Ogg environments

const NO_PITCH_JITTER = new Set([
  'ui_click',
  'ui_hover',
  'ui_forward',
  'ui_back',
  'welcome',
  'buy',
  'gold',
  'gold_deposit',
  'levelup',
  'levelup_beast',
  'respawn',
  'horn',
  'enemy_ping',
  'duel',
  'place_error',
  'cmd_attack_human',
  'cmd_build_human',
  'cmd_defend_human',
  'cmd_attack_beast',
  'cmd_build_beast',
  'cmd_defend_beast',
  'building_complete_human',
  'building_complete_beast',
  'worker_confirm_human',
  'worker_confirm_beast',
]);

const DEFAULT_MUSIC_TRACKS = [
  { id: 'the_savage_age', title: 'The Savage Age', role: 'menu', url: '/assets/music/the_savage_age.ogg' },
  { id: 'a_new_earth', title: 'A New Earth', role: 'battle', map: 'eden2', url: '/assets/music/a_new_earth.ogg' },
  { id: 'lost_hills', title: 'Lost Hills', role: 'battle', map: 'crossroads', url: '/assets/music/lost_hills.ogg' },
  {
    id: 'the_legion_advances_by_moonlight',
    title: 'The Legion Advances by Moonlight',
    role: 'battle',
    map: 'xr_skirmish',
    url: '/assets/music/the_legion_advances_by_moonlight.ogg',
  },
  {
    id: 'to_rebuild_and_restore',
    title: 'To Rebuild and Restore',
    role: 'victory',
    url: '/assets/music/to_rebuild_and_restore.ogg',
  },
];

export class SoundEffects {
  constructor() {
    this.ctx = null;
    this.enabled = true;
    this.musicEnabled = true;
    this.unlocked = false;

    this.lastPlayed = new Map();
    this.buffers = new Map(); // primary AudioBuffer per key (backwards compatible)
    this.bufferPools = new Map(); // key -> AudioBuffer[]
    this.rawPoolBytes = new Map(); // key -> ArrayBuffer[]
    this.lastVariantIdx = new Map();

    // Per-class jump audio pools (kept separate from bufferPools so each warrior class ONLY plays its own jump sound)
    this.unitJumpUrls = new Map([
      ['nomad', ['/assets/sfx/unit_jump_nomad.ogg']],
      ['savage', ['/assets/sfx/unit_jump_savage.ogg']],
      ['chaplain', ['/assets/sfx/unit_jump_chaplain.ogg']],
      ['legionnaire', ['/assets/sfx/unit_jump_legionnaire.ogg']],
      ['human_worker', ['/assets/sfx/unit_jump_human_worker.ogg']],
      ['scavenger', ['/assets/sfx/unit_jump_scavenger.ogg']],
      ['stalker', ['/assets/sfx/unit_jump_stalker.ogg']],
      ['summoner', ['/assets/sfx/unit_jump_summoner.ogg']],
      ['predator', ['/assets/sfx/unit_jump_predator.ogg']],
      ['beast_worker', ['/assets/sfx/unit_jump_beast_worker.ogg']],
    ]);
    this.rawUnitJumpBytes = new Map();
    this.unitJumpPools = new Map();
    this.lastUnitJumpVariantIdx = new Map();
    this.unitJumpHistory = [];
    this.lastFootstepSurface = 'earth';

    // Spatial 3D listener state (camera / warrior position & yaw)
    this.listenerX = 0;
    this.listenerZ = 0;
    this.listenerYaw = 0;
    this.hasListener = false;

    // Official Soundtrack & Environmental Ambience state
    this.musicTracks = DEFAULT_MUSIC_TRACKS.slice();
    this.ambienceMap = {
      eden2: '/assets/sfx/amb_eden2.ogg',
      eden2_water: '/assets/sfx/amb_eden2_water.ogg',
      xr_skirmish: '/assets/sfx/amb_xr_skirmish.ogg',
      crossroads: '/assets/sfx/amb_crossroads.ogg',
    };
    this.nearWaterAmbience = false;
    this.musicMode = 'menu'; // 'menu' | 'battle' | 'commander' | 'victory'
    this.activeMapId = 'eden2';
    this.playlist = [];
    this.playlistIdx = 0;
    this.currentTrack = null;
    this.masterVolume = 1.0;
    this.sfxVolume = 1.0;
    this.musicVolume = 0.34;
    this.ambienceVolume = 0.14;
    this.announcerEnabled = true;

    this.musicEl = null;
    this.ambienceEl = null;
    this.currentMusicUrl = '';
    this.currentAmbienceUrl = '';
  }

  setVolumes({ masterVolume, sfxVolume, musicVolume, announcerEnabled } = {}) {
    const normVol = (v, fallback) => {
      const n = Number(v);
      if (!Number.isFinite(n)) return fallback;
      const scaled = n > 1.0001 ? n / 100 : n;
      return Math.max(0, Math.min(1, scaled));
    };
    if (masterVolume !== undefined) {
      this.masterVolume = normVol(masterVolume, this.masterVolume);
    }
    if (sfxVolume !== undefined) {
      this.sfxVolume = normVol(sfxVolume, this.sfxVolume);
    }
    if (musicVolume !== undefined) {
      this.musicVolume = normVol(musicVolume, this.musicVolume);
    }
    if (announcerEnabled !== undefined) {
      this.announcerEnabled = Boolean(announcerEnabled);
    }
    if (this.musicEl) {
      const baseMusic = this.musicMode === 'commander' ? this.musicVolume * 0.82 : this.musicVolume;
      this.musicEl.volume = Math.max(0, Math.min(1, baseMusic * this.masterVolume));
    }
    if (this.ambienceEl) {
      this.ambienceEl.volume = Math.max(0, Math.min(1, this.ambienceVolume * this.masterVolume));
    }
    if (this.unlocked) {
      this._syncMusicPlayback();
      this._syncAmbiencePlayback();
    }
    return {
      masterVolume: this.masterVolume,
      sfxVolume: this.sfxVolume,
      musicVolume: this.musicVolume,
      announcerEnabled: this.announcerEnabled,
    };
  }

  async preloadFromManifest(manifestOrSfxMap, options = undefined) {
    if (!manifestOrSfxMap) return;

    const isFullManifest =
      typeof manifestOrSfxMap === 'object' &&
      (manifestOrSfxMap.sfx || manifestOrSfxMap.sfxVariants || manifestOrSfxMap.music);

    if (isFullManifest) {
      if (Array.isArray(manifestOrSfxMap.music) && manifestOrSfxMap.music.length > 0) {
        this.musicTracks = manifestOrSfxMap.music.slice();
      }
      if (manifestOrSfxMap.ambience && typeof manifestOrSfxMap.ambience === 'object') {
        this.ambienceMap = { ...this.ambienceMap, ...manifestOrSfxMap.ambience };
      }
      if (manifestOrSfxMap.unitJumpSfx && typeof manifestOrSfxMap.unitJumpSfx === 'object') {
        for (const [uKey, uUrls] of Object.entries(manifestOrSfxMap.unitJumpSfx)) {
          const list = Array.isArray(uUrls) ? uUrls.slice() : [uUrls];
          if (list.length > 0) this.unitJumpUrls.set(uKey, list);
        }
      }
    }

    // Refresh music playlist with official manifest metadata if already initialized
    this._rebuildPlaylist();
    if (this.unlocked) {
      this._syncMusicPlayback();
      this._syncAmbiencePlayback();
    }

    if (typeof fetch !== 'function' || options?.skipAudioFetch) return;

    const variantsObj = isFullManifest
      ? manifestOrSfxMap.sfxVariants || this._wrapSingleSfx(manifestOrSfxMap.sfx || {})
      : this._wrapSingleSfx(manifestOrSfxMap);

    const priorityKeys = [
      'ui_click',
      'ui_hover',
      'ui_forward',
      'welcome',
      'slash',
      'slash_nomad',
      'slash_savage',
      'slash_scavenger',
      'slash_stalker',
      'hitmarker',
      'block',
      'leap',
      'crossbow',
      'repeater',
      'spit',
      'horn',
      'build',
    ];
    const allKeys = Object.keys(variantsObj);
    allKeys.sort((a, b) => {
      const ia = priorityKeys.indexOf(a);
      const ib = priorityKeys.indexOf(b);
      if (ia >= 0 && ib >= 0) return ia - ib;
      if (ia >= 0) return -1;
      if (ib >= 0) return 1;
      return 0;
    });

    // Bounded worker pool (10 concurrent fetches) for fast, smooth loading of 160 .ogg assets
    let cursor = 0;
    const concurrency = Math.min(10, Math.max(1, allKeys.length));
    const workers = [];
    for (let w = 0; w < concurrency; w++) {
      workers.push(
        (async () => {
          while (cursor < allKeys.length) {
            const key = allKeys[cursor++];
            const urls = Array.isArray(variantsObj[key]) ? variantsObj[key] : [variantsObj[key]];
            const byteList = [];
            for (const url of urls) {
              if (typeof url !== 'string') continue;
              try {
                const resp = await fetch(url);
                if (!resp.ok) continue;
                const arr = await resp.arrayBuffer();
                if (arr && arr.byteLength > 0) {
                  byteList.push(arr);
                }
              } catch (_) {
                // Procedural WebAudio synth handles offline/unsupported codecs cleanly
              }
            }
            if (byteList.length > 0) {
              this.rawPoolBytes.set(key, byteList);
              if (this.ctx) {
                await this._decodePoolIntoCache(key, byteList);
              }
            }
          }
        })()
      );
    }
    await Promise.all(workers);

    // Fetch per-class jump SFX into dedicated unitJumpPools (isolated from 95-cue bufferPools)
    for (const [uKey, urls] of this.unitJumpUrls.entries()) {
      const byteList = [];
      for (const url of urls) {
        if (typeof url !== 'string') continue;
        try {
          const resp = await fetch(url);
          if (!resp.ok) continue;
          const arr = await resp.arrayBuffer();
          if (arr && arr.byteLength > 0) byteList.push(arr);
        } catch (_) {
          // Handled via fallback
        }
      }
      if (byteList.length > 0) {
        this.rawUnitJumpBytes.set(uKey, byteList);
        if (this.ctx) {
          await this._decodeUnitJumpIntoCache(uKey, byteList);
        }
      }
    }
  }

  async _decodeUnitJumpIntoCache(uKey, byteList) {
    if (!this.ctx || this.unitJumpPools.has(uKey)) return;
    const decodedList = [];
    for (const arr of byteList) {
      try {
        const copy = arr.slice(0);
        const audioBuf = await this.ctx.decodeAudioData(copy);
        if (audioBuf) decodedList.push(audioBuf);
      } catch (_) {
        // Codec fallback handled gracefully
      }
    }
    if (decodedList.length > 0) {
      this.unitJumpPools.set(uKey, decodedList);
    }
  }

  _wrapSingleSfx(sfxMap) {
    const out = {};
    for (const [k, v] of Object.entries(sfxMap)) {
      out[k] = Array.isArray(v) ? v : [v];
    }
    return out;
  }

  async _decodePoolIntoCache(key, byteList) {
    if (!this.ctx || this.bufferPools.has(key)) return;
    const decodedList = [];
    for (const arr of byteList) {
      try {
        const copy = arr.slice(0);
        const audioBuf = await this.ctx.decodeAudioData(copy);
        if (audioBuf) decodedList.push(audioBuf);
      } catch (_) {
        // Codec fallback handled gracefully
      }
    }
    if (decodedList.length > 0) {
      this.bufferPools.set(key, decodedList);
      this.buffers.set(key, decodedList[0]);
    }
  }

  unlock() {
    this.unlocked = true;
    if (!this.ctx && typeof window !== 'undefined') {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        this.ctx = new AudioCtx();
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      const p = this.ctx.resume();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    }
    if (this.ctx && this.rawPoolBytes.size > this.bufferPools.size) {
      for (const [key, byteList] of this.rawPoolBytes.entries()) {
        if (!this.bufferPools.has(key)) {
          this._decodePoolIntoCache(key, byteList);
        }
      }
    }
    if (this.ctx && this.rawUnitJumpBytes.size > this.unitJumpPools.size) {
      for (const [uKey, byteList] of this.rawUnitJumpBytes.entries()) {
        if (!this.unitJumpPools.has(uKey)) {
          this._decodeUnitJumpIntoCache(uKey, byteList);
        }
      }
    }
    this._syncMusicPlayback();
    this._syncAmbiencePlayback();
  }

  setListener(x, z, yaw = 0) {
    this.listenerX = Number.isFinite(x) ? x : 0;
    this.listenerZ = Number.isFinite(z) ? z : 0;
    this.listenerYaw = Number.isFinite(yaw) ? yaw : 0;
    this.hasListener = true;
  }

  // --- BACKGROUND SOUNDTRACK & ENVIRONMENTAL AMBIENCE ---
  _canPlayOggElement() {
    if (typeof Audio === 'undefined') return false;
    try {
      const probe = new Audio();
      if (typeof probe.canPlayType !== 'function') return true;
      const res = probe.canPlayType('audio/ogg; codecs="vorbis"') || probe.canPlayType('audio/ogg');
      return res === 'probably' || res === 'maybe';
    } catch (_) {
      return false;
    }
  }

  _ensureMusicElement() {
    if (this.musicEl || !this._canPlayOggElement()) return this.musicEl;
    const el = new Audio();
    el.preload = 'auto';
    el.volume = this.musicVolume;
    el.addEventListener('ended', () => {
      if (this.musicMode === 'battle' || this.musicMode === 'commander') {
        this.nextTrack();
      } else {
        el.currentTime = 0;
        const p = el.play();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      }
    });
    this.musicEl = el;
    return el;
  }

  _ensureAmbienceElement() {
    if (this.ambienceEl || !this._canPlayOggElement()) return this.ambienceEl;
    const el = new Audio();
    el.preload = 'auto';
    el.loop = true;
    el.volume = this.ambienceVolume;
    this.ambienceEl = el;
    return el;
  }

  _rebuildPlaylist() {
    const canonicalMap = this.activeMapId === 'crimson' ? 'xr_skirmish' : this.activeMapId;
    const menuTrack =
      this.musicTracks.find((t) => t.role === 'menu') ||
      this.musicTracks[0] ||
      DEFAULT_MUSIC_TRACKS[0];
    const victoryTrack =
      this.musicTracks.find((t) => t.role === 'victory') ||
      this.musicTracks[this.musicTracks.length - 1] ||
      DEFAULT_MUSIC_TRACKS[4];
    const battleTracks = this.musicTracks.filter((t) => t.role === 'battle');

    if (this.musicMode === 'menu') {
      this.playlist = [menuTrack];
      this.playlistIdx = 0;
    } else if (this.musicMode === 'victory') {
      this.playlist = [victoryTrack];
      this.playlistIdx = 0;
    } else {
      // Put the map's signature battle track first, followed by the remaining battle tracks + Commander/Rebuild theme
      const lead = battleTracks.find((t) => t.map === canonicalMap) || battleTracks[0] || menuTrack;
      const rest = battleTracks.filter((t) => t.id !== lead.id);
      if (this.musicMode === 'commander') {
        this.playlist = [victoryTrack, lead, ...rest];
      } else {
        this.playlist = [lead, ...rest, victoryTrack];
      }
      this.playlistIdx = 0;
    }
    this.currentTrack = this.playlist[this.playlistIdx] || menuTrack;
  }

  setMusicMode(mode, mapId = null) {
    const nextMap = mapId || this.activeMapId || 'eden2';
    const prevMode = this.musicMode;
    const prevMap = this.activeMapId;
    this.musicMode = mode;
    this.activeMapId = nextMap;

    // Keep continuous battle music flowing when toggling Warrior <-> Commander on the same map!
    const stayInMatchFlow =
      (prevMode === 'battle' || prevMode === 'commander') &&
      (mode === 'battle' || mode === 'commander') &&
      prevMap === nextMap &&
      this.playlist.length > 1;

    if (!stayInMatchFlow) {
      this._rebuildPlaylist();
    } else if (this.musicEl) {
      // Subtle volume duck in RTS Commander view so unit & build confirmations stay crystal-clear
      this.musicEl.volume = mode === 'commander' ? this.musicVolume * 0.82 : this.musicVolume;
    }

    this._syncMusicPlayback();
    this._syncAmbiencePlayback();
  }

  nextTrack() {
    if (this.playlist.length === 0) this._rebuildPlaylist();
    if (this.playlist.length > 1) {
      this.playlistIdx = (this.playlistIdx + 1) % this.playlist.length;
    } else if (this.musicTracks.length > 1) {
      const curId = this.currentTrack ? this.currentTrack.id : '';
      const idx = this.musicTracks.findIndex((t) => t.id === curId);
      const next = this.musicTracks[(idx + 1) % this.musicTracks.length];
      this.playlist = [next];
      this.playlistIdx = 0;
    }
    this.currentTrack = this.playlist[this.playlistIdx] || this.currentTrack;
    this.currentMusicUrl = ''; // Force reload even if 1-track playlist restarted
    this._syncMusicPlayback();
    return this.currentTrack;
  }

  toggleMusic() {
    this.musicEnabled = !this.musicEnabled;
    this._syncMusicPlayback();
    return this.musicEnabled;
  }

  toggleMute() {
    this.enabled = !this.enabled;
    this._syncMusicPlayback();
    this._syncAmbiencePlayback();
    return this.enabled;
  }

  getAudioStatus() {
    const trackTitle = this.currentTrack ? this.currentTrack.title : 'The Savage Age';
    return {
      sfxEnabled: this.enabled,
      musicEnabled: this.enabled && this.musicEnabled,
      trackTitle,
      mode: this.musicMode,
    };
  }

  _syncMusicPlayback() {
    if (!this.currentTrack) this._rebuildPlaylist();
    const el = this._ensureMusicElement();
    if (!el || !this.currentTrack) return;

    const shouldPlay = this.unlocked && this.enabled && this.musicEnabled;
    if (!shouldPlay) {
      if (!el.paused) el.pause();
      return;
    }

    const targetUrl = this.currentTrack.url;
    el.loop = this.musicMode === 'menu' || this.musicMode === 'victory';
    const baseMusic = this.musicMode === 'commander' ? this.musicVolume * 0.82 : this.musicVolume;
    el.volume = Math.max(0, Math.min(1, baseMusic * (this.masterVolume ?? 1.0)));

    if (this.currentMusicUrl !== targetUrl) {
      this.currentMusicUrl = targetUrl;
      el.src = targetUrl;
      el.currentTime = 0;
    }
    if (el.paused) {
      const p = el.play();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    }
  }

  _syncAmbiencePlayback() {
    const el = this._ensureAmbienceElement();
    if (!el) return;

    const inMatch = this.musicMode === 'battle' || this.musicMode === 'commander';
    const shouldPlay = this.unlocked && this.enabled && inMatch;
    if (!shouldPlay) {
      if (!el.paused) el.pause();
      return;
    }

    const canonicalMap = this.activeMapId === 'crimson' ? 'xr_skirmish' : this.activeMapId;
    const ambKey =
      canonicalMap === 'eden2' && this.nearWaterAmbience && this.ambienceMap.eden2_water
        ? 'eden2_water'
        : canonicalMap;
    const ambUrl = this.ambienceMap[ambKey] || this.ambienceMap.eden2;
    if (!ambUrl) return;

    el.volume = Math.max(0, Math.min(1, this.ambienceVolume * (this.masterVolume ?? 1.0)));
    if (this.currentAmbienceUrl !== ambUrl) {
      this.currentAmbienceUrl = ambUrl;
      el.src = ambUrl;
      el.currentTime = 0;
    }
    if (el.paused) {
      const p = el.play();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    }
  }

  // --- SOUND EFFECTS PLAYBACK (2D HUD + 3D SPATIAL DISTANCE & STEREO PAN) ---
  _throttle(key, minGapMs) {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const prev = this.lastPlayed.get(key) || 0;
    if (now - prev < minGapMs) return false;
    this.lastPlayed.set(key, now);
    return true;
  }

  _pickBuffer(type) {
    const pool = this.bufferPools.get(type);
    if (pool && pool.length > 0) {
      if (pool.length === 1) return pool[0];
      const prev = this.lastVariantIdx.get(type) ?? -1;
      let idx = Math.floor(Math.random() * pool.length);
      if (idx === prev) idx = (idx + 1) % pool.length;
      this.lastVariantIdx.set(type, idx);
      return pool[idx];
    }
    return this.buffers.get(type) || null;
  }

  resolveUnitJumpInfo(classId, faction = 'human') {
    const rawCls = typeof classId === 'string' ? classId.toLowerCase() : '';
    const isBeast = faction === 'beast' || ['scavenger', 'stalker', 'summoner', 'predator', 'behemoth', 'beast_worker'].includes(rawCls);
    const defaultCls = isBeast ? 'scavenger' : 'nomad';
    const classKey = this.unitJumpUrls.has(rawCls) ? rawCls : defaultCls;
    const urls = this.unitJumpUrls.get(classKey) || [];
    const prevIdx = this.lastUnitJumpVariantIdx.get(classKey) ?? -1;
    const nextIdx = urls.length <= 1 ? 0 : (prevIdx + 1) % urls.length;
    this.lastUnitJumpVariantIdx.set(classKey, nextIdx);
    const selectedUrl = urls[nextIdx] || (isBeast ? '/assets/sfx/unit_jump_scavenger.ogg' : '/assets/sfx/unit_jump_nomad.ogg');
    return {
      classKey,
      selectedUrl,
      variantIdx: nextIdx,
      fallbackCue: isBeast ? 'jump_beast' : 'jump_human',
    };
  }

  setWaterProximity(nearWater) {
    const next = Boolean(nearWater);
    if (this.nearWaterAmbience === next) return;
    this.nearWaterAmbience = next;
    this._syncAmbiencePlayback();
  }

  playUnitJump(classId, faction = 'human', volume = 0.22, pan = 0, recordHistory = true) {
    const info = this.resolveUnitJumpInfo(classId, faction);
    if (recordHistory) {
      this.unitJumpHistory.push({
        classId: classId || info.classKey,
        classKey: info.classKey,
        url: info.selectedUrl,
      });
      if (this.unitJumpHistory.length > 48) {
        this.unitJumpHistory.shift();
      }
    }

    if (!this.enabled || !this.ctx || this.ctx.state !== 'running') return info;
    const gainScale = (this.masterVolume ?? 1.0) * (this.sfxVolume ?? 1.0);
    const effVol = volume * gainScale;
    if (effVol <= 0.001) return info;
    if (!this._throttle(`unit_jump_${info.classKey}`, 45)) return info;

    const pool = this.unitJumpPools.get(info.classKey);
    if (pool && pool.length > 0) {
      const decoded = pool[info.variantIdx % pool.length] || pool[0];
      if (decoded) {
        const src = this.ctx.createBufferSource();
        src.buffer = decoded;
        if (src.playbackRate) {
          src.playbackRate.value = 0.98 + Math.random() * 0.04;
        }
        const gain = this.ctx.createGain();
        gain.gain.setValueAtTime(Math.min(0.62, effVol * 1.35), this.ctx.currentTime);
        src.connect(gain);
        if (pan !== 0 && typeof this.ctx.createStereoPanner === 'function') {
          const panner = this.ctx.createStereoPanner();
          panner.pan.setValueAtTime(Math.max(-1, Math.min(1, pan)), this.ctx.currentTime);
          gain.connect(panner);
          panner.connect(this.ctx.destination);
        } else {
          gain.connect(this.ctx.destination);
        }
        src.start(0);
        return info;
      }
    }

    this.play(info.fallbackCue, volume, pan);
    return info;
  }

  playUnitJumpAt(classId, faction, x, z, volume = 0.18, maxDist = 48) {
    if (!this.hasListener) {
      return this.playUnitJump(classId, faction, volume, 0, false);
    }
    const dx = x - this.listenerX;
    const dz = z - this.listenerZ;
    const d = Math.hypot(dx, dz);
    if (d >= maxDist) return null;
    const atten = Math.pow(Math.max(0, 1 - d / maxDist), 1.35);
    const scaledVol = volume * atten;
    if (scaledVol < 0.012) return null;
    let pan = 0;
    if (d > 0.6) {
      const rx = -Math.cos(this.listenerYaw);
      const rz = Math.sin(this.listenerYaw);
      const dotRight = (dx / d) * rx + (dz / d) * rz;
      pan = Math.max(-0.85, Math.min(0.85, dotRight * 0.85));
    }
    return this.playUnitJump(classId, faction, scaledVol, pan, false);
  }

  playFootstep(surface = 'earth', volume = 0.12, pan = 0, cueOverride = null) {
    const normSurf =
      surface === 'water' || surface === 'snow' || surface === 'stone' ? surface : 'earth';
    this.lastFootstepSurface = normSurf;
    const cueMap = {
      water: 'step_beast_light',
      snow: 'step_human_light',
      stone: 'step_human_heavy',
      earth: 'step_human_light',
    };
    this.play(cueOverride || cueMap[normSurf] || 'step_human_light', volume, pan);
    return normSurf;
  }

  playAt(type, x, z, volume = 0.22, maxDist = 66) {
    if (!this.hasListener) {
      this.play(type, volume, 0);
      return;
    }
    const dx = x - this.listenerX;
    const dz = z - this.listenerZ;
    const d = Math.hypot(dx, dz);
    if (d >= maxDist) return;

    const atten = Math.pow(Math.max(0, 1 - d / maxDist), 1.35);
    const scaledVol = volume * atten;
    if (scaledVol < 0.012) return;

    // Right-ear vector for yaw where forward = (sin(yaw), cos(yaw)) -> right = (-cos(yaw), sin(yaw))
    let pan = 0;
    if (d > 0.6) {
      const rx = -Math.cos(this.listenerYaw);
      const rz = Math.sin(this.listenerYaw);
      const dotRight = (dx / d) * rx + (dz / d) * rz;
      pan = Math.max(-0.85, Math.min(0.85, dotRight * 0.85));
    }
    this.play(type, scaledVol, pan);
  }

  stopWeaponLoop(type = null) {
    if (!this._weaponLoops) return;
    const keys = type ? [type] : Array.from(this._weaponLoops.keys());
    for (const k of keys) {
      const entry = this._weaponLoops.get(k);
      if (entry) {
        try { entry.src?.stop?.(); } catch {}
        try { entry.gain?.disconnect?.(); } catch {}
        this._weaponLoops.delete(k);
      }
    }
  }

  startWeaponLoop(type, volume = 0.22) {
    if (!this.enabled || !this.ctx || this.ctx.state !== 'running' || !type) return false;
    if (!this._weaponLoops) this._weaponLoops = new Map();
    if (this._weaponLoops.has(type)) return true;
    const buf = typeof this._pickBuffer === 'function' ? this._pickBuffer(type) : null;
    if (!buf) {
      this.play(type, volume);
      return false;
    }
    try {
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      const gain = this.ctx.createGain();
      gain.gain.value = Math.max(0, Math.min(1, volume * (this.masterVolume ?? 1.0) * (this.sfxVolume ?? 1.0)));
      src.connect(gain);
      gain.connect(this.ctx.destination);
      src.start(0);
      this._weaponLoops.set(type, { src, gain });
      return true;
    } catch {
      return false;
    }
  }

  play(type, volume = 0.22, pan = 0) {
    if (!this.enabled || !this.ctx || this.ctx.state !== 'running') return;
    if (
      this.announcerEnabled === false &&
      typeof type === 'string' &&
      (type === 'welcome' ||
        type.startsWith('cmd_') ||
        type.startsWith('building_complete_') ||
        type.startsWith('worker_confirm_'))
    ) {
      return;
    }
    const gainScale = (this.masterVolume ?? 1.0) * (this.sfxVolume ?? 1.0);
    volume = volume * gainScale;
    if (volume <= 0.001) return;
    const minGap =
      type === 'hitmarker'
        ? 30
        : type === 'ui_hover'
          ? 55
          : type.startsWith('step_')
            ? 75
            : 45;
    if (!this._throttle(type, minGap)) return;

    const decoded = this._pickBuffer(type);
    if (decoded) {
      const src = this.ctx.createBufferSource();
      src.buffer = decoded;
      if (!NO_PITCH_JITTER.has(type) && src.playbackRate) {
        src.playbackRate.value = 0.96 + Math.random() * 0.08;
      }

      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(Math.min(0.62, volume * 1.35), this.ctx.currentTime);
      src.connect(gain);

      if (pan !== 0 && typeof this.ctx.createStereoPanner === 'function') {
        const panner = this.ctx.createStereoPanner();
        panner.pan.setValueAtTime(Math.max(-1, Math.min(1, pan)), this.ctx.currentTime);
        gain.connect(panner);
        panner.connect(this.ctx.destination);
      } else {
        gain.connect(this.ctx.destination);
      }

      src.start(0);
      return;
    }

    // Zero-latency WebAudio procedural fallback if browser lacks Ogg Vorbis decode
    const now = this.ctx.currentTime;
    switch (type) {
      case 'ui_click':
      case 'ui_forward':
      case 'ui_back':
        this._tone(now, 'triangle', 520, 740, 0.045, volume * 0.6);
        break;
      case 'ui_hover':
        this._tone(now, 'sine', 640, 700, 0.025, volume * 0.35);
        break;
      case 'bow_draw':
        // Taut wood/bowstring draw creak (distinct from UI hover beep!)
        this._tone(now, 'triangle', 140, 235, 0.16, volume * 0.55);
        this._noise(now, 0.12, 620, volume * 0.22);
        break;
      case 'scattergun':
        // Wide punchy multi-pellet shotgun blast (distinct from Repeater)
        this._tone(now, 'sawtooth', 210, 48, 0.16, volume * 1.05);
        this._noise(now, 0.20, 780, volume * 1.05);
        break;
      case 'crossbow':
        this._tone(now, 'triangle', 420, 140, 0.08, volume * 0.82);
        break;
      case 'repeater':
        this._tone(now, 'sawtooth', 310, 95, 0.055, volume * 0.72);
        this._noise(now, 0.05, 1400, volume * 0.55);
        break;
      case 'coil':
        this._tone(now, 'sawtooth', 1240, 260, 0.14, volume * 0.85);
        break;
      case 'flux':
        this._tone(now, 'sine', 720, 480, 0.09, volume * 0.65);
        break;
      case 'discharger':
        this._tone(now, 'sawtooth', 1050, 180, 0.16, volume * 0.85);
        this._noise(now, 0.10, 1900, volume * 0.55);
        break;
      case 'lightning':
        this._tone(now, 'sawtooth', 1480, 140, 0.22, volume * 0.92);
        this._noise(now, 0.18, 2200, volume * 0.75);
        break;
      case 'tempest':
        this._tone(now, 'triangle', 640, 135, 0.24, volume * 0.85);
        this._noise(now, 0.20, 1100, volume * 0.65);
        break;
      case 'heal_staff':
        this._tone(now, 'sine', 660, 990, 0.18, volume * 0.62);
        break;
      case 'spit':
        this._tone(now, 'sine', 480, 185, 0.11, volume * 0.75);
        break;
      case 'frostbolt':
        this._tone(now, 'triangle', 920, 310, 0.12, volume * 0.78);
        break;
      case 'fire':
        this._noise(now, 0.11, 1050, volume * 0.65);
        break;
      case 'blaze':
        this._noise(now, 0.15, 780, volume * 0.78);
        this._tone(now, 'sawtooth', 160, 90, 0.12, volume * 0.45);
        break;
      case 'fireball':
        this._tone(now, 'sine', 240, 65, 0.22, volume * 0.92);
        this._noise(now, 0.18, 920, volume * 0.82);
        break;
      case 'mortar':
        this._tone(now, 'sine', 135, 32, 0.30, volume * 1.18);
        this._noise(now, 0.24, 420, volume * 0.92);
        break;
      case 'mortar_bounce':
        this._tone(now, 'triangle', 190, 70, 0.09, volume * 0.75);
        break;
      case 'pulsecannon':
        this._tone(now, 'sawtooth', 260, 58, 0.26, volume * 1.12);
        this._noise(now, 0.18, 860, volume * 0.85);
        break;
      case 'ballista_fire':
      case 'catapult_fire':
        this._tone(now, 'sine', 145, 34, 0.3, volume * 1.2);
        this._noise(now, 0.25, 440, volume * 0.95);
        break;
      case 'explosion':
      case 'demopack_explosion':
      case 'building_collapse':
        this._tone(now, 'sine', 110, 24, 0.52, volume * 1.35);
        this._noise(now, 0.46, 520, volume * 1.15);
        break;
      case 'slash':
      case 'slash_nomad':
      case 'slash_savage':
      case 'slash_chaplain':
      case 'slash_legionnaire':
      case 'slash_scavenger':
      case 'slash_stalker':
      case 'slash_summoner':
      case 'slash_predator':
      case 'slash_behemoth':
        this._noise(now, 0.075, 1950, volume * 0.65);
        this._tone(now, 'triangle', 270, 115, 0.07, volume * 0.52);
        break;
      case 'leap':
      case 'jump_human':
      case 'jump_beast':
        this._tone(now, 'sawtooth', 145, 310, 0.16, volume * 0.78);
        this._noise(now, 0.11, 1100, volume * 0.55);
        break;
      case 'block':
        this._tone(now, 'square', 680, 440, 0.09, volume * 0.78);
        break;
      case 'interrupt':
        this._tone(now, 'sawtooth', 180, 560, 0.19, volume * 0.95);
        break;
      case 'guardbreak':
        this._tone(now, 'sawtooth', 780, 105, 0.3, volume * 1.15);
        this._noise(now, 0.2, 2300, volume * 0.9);
        break;
      case 'hitmarker':
      case 'impact_structure':
        this._tone(now, 'sine', 1320, 980, 0.045, volume * 0.58);
        break;
      case 'build':
      case 'gold':
      case 'gold_deposit':
      case 'buy':
      case 'medkit':
      case 'mana_kit':
        this._tone(now, 'triangle', 330, 510, 0.14, volume * 0.75);
        break;
      case 'beep':
      case 'mine_place':
        this._tone(now, 'sine', 880, 880, 0.06, volume * 0.5);
        break;
      case 'teleport':
      case 'respawn':
        this._tone(now, 'sine', 320, 1120, 0.28, volume * 0.85);
        break;
      case 'levelup':
      case 'levelup_beast':
        this._tone(now, 'triangle', 440, 660, 0.22, volume * 0.85);
        this._tone(now + 0.12, 'triangle', 554, 880, 0.28, volume * 0.85);
        break;
      case 'horn':
      case 'welcome':
      case 'duel':
        this._tone(now, 'sawtooth', 220, 277, 0.38, volume * 0.72);
        break;
      default:
        if (type.startsWith('step_')) {
          this._noise(now, 0.04, 420, volume * 0.45);
        }
        break;
    }
  }

  _tone(now, wave, startFreq, endFreq, duration, vol) {
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = wave;
    osc.frequency.setValueAtTime(startFreq, now);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), now + duration);

    gain.gain.setValueAtTime(Math.min(0.38, vol), now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);

    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.01);
  }

  _noise(now, duration, cutoffHz, vol) {
    const sampleCount = Math.floor(this.ctx.sampleRate * duration);
    const buffer = this.ctx.createBuffer(1, sampleCount, this.ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < sampleCount; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(cutoffHz, now);

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(Math.min(0.38, vol), now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.ctx.destination);
    src.start(now);
  }
}
