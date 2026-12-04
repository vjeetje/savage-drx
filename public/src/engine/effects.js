// Savage DRX — Official Silverback Effects Library Runtime (`effects/*.effect`)
// Drives one-shot & continuous `.effect` particle/beam scripts + bone-anchored weapon glows
// (Chaplain radiant heal staff, Summoner spore staff, Blaze/Fire flames, Strata, Entropy, Discharger).

const BUILTIN_EFFECT_FALLBACKS = {
  blood: {
    cameraShake: 0,
    emitters: [
      {
        visclass: 'particle',
        style: 'directional',
        sprite: 'blood_1',
        additive: false,
        sizeM: [0.22, 0.38],
        growthMps: [0.35, 0.65],
        velocityMps: [1.4, 3.2],
        offsetM: [0.02, 0.1],
        lifeSec: [0.24, 0.42],
        count: [5, 8],
        alpha: 0.9,
        color: [0.78, 0.08, 0.08],
        gravity: -7.5,
      },
      {
        visclass: 'particle',
        style: 'point',
        sprite: 'blood_2',
        additive: false,
        sizeM: [0.16, 0.28],
        growthMps: [0.2, 0.4],
        velocityMps: [0.8, 2.1],
        offsetM: [0.02, 0.08],
        lifeSec: [0.2, 0.35],
        count: [3, 5],
        alpha: 0.85,
        color: [0.62, 0.05, 0.05],
        gravity: -6.0,
      },
    ],
  },
  spark: {
    cameraShake: 0,
    emitters: [
      {
        visclass: 'particle',
        style: 'directional',
        sprite: 'blockspark1',
        additive: true,
        sizeM: [0.22, 0.42],
        growthMps: [-0.2, 0.1],
        velocityMps: [2.2, 5.4],
        offsetM: [0.02, 0.08],
        lifeSec: [0.14, 0.28],
        count: [6, 10],
        alpha: 0.95,
        color: [1.0, 0.86, 0.45],
        gravity: -8.5,
      },
      {
        visclass: 'particle',
        style: 'point',
        sprite: 'star',
        additive: true,
        sizeM: [0.34, 0.52],
        growthMps: [0.4, 0.8],
        velocityMps: [0.1, 0.5],
        offsetM: [0.0, 0.04],
        lifeSec: [0.1, 0.18],
        count: [1, 2],
        alpha: 0.95,
        color: [1.0, 0.94, 0.72],
        gravity: 0,
      },
    ],
  },
  cure_impact: {
    cameraShake: 0,
    emitters: [
      {
        visclass: 'particle',
        style: 'radial',
        sprite: 'healglow_0',
        additive: true,
        sizeM: [0.42, 0.68],
        growthMps: [0.5, 0.9],
        velocityMps: [0.6, 1.8],
        offsetM: [0.05, 0.2],
        lifeSec: [0.32, 0.52],
        count: [6, 9],
        alpha: 0.95,
        color: [1.0, 0.92, 0.46],
        gravity: 1.8,
      },
      {
        visclass: 'particle',
        style: 'point',
        sprite: 'healglow_orb',
        additive: true,
        sizeM: [0.55, 0.85],
        growthMps: [0.8, 1.2],
        velocityMps: [0.0, 0.3],
        offsetM: [0.0, 0.05],
        lifeSec: [0.25, 0.4],
        count: [2, 3],
        alpha: 0.9,
        color: [0.65, 1.0, 0.78],
        gravity: 0.6,
      },
    ],
  },
  revive_impact: {
    cameraShake: 0.12,
    emitters: [
      {
        visclass: 'particle',
        style: 'radial',
        sprite: 'healglow_1',
        additive: true,
        sizeM: [0.55, 0.92],
        growthMps: [0.7, 1.3],
        velocityMps: [0.9, 2.4],
        offsetM: [0.1, 0.35],
        lifeSec: [0.45, 0.75],
        count: [10, 14],
        alpha: 0.98,
        color: [1.0, 0.94, 0.52],
        gravity: 2.4,
      },
    ],
  },
  summ_melee: {
    cameraShake: 0,
    emitters: [
      {
        visclass: 'particle',
        style: 'radial',
        sprite: 'ecoglow',
        additive: true,
        sizeM: [0.28, 0.46],
        growthMps: [0.3, 0.6],
        velocityMps: [1.0, 2.4],
        offsetM: [0.04, 0.14],
        lifeSec: [0.22, 0.38],
        count: [5, 8],
        alpha: 0.92,
        color: [0.42, 1.0, 0.56],
        gravity: 1.2,
      },
    ],
  },
  item_medkit_use: {
    cameraShake: 0,
    emitters: [
      {
        visclass: 'particle',
        style: 'radial',
        sprite: 'healglow_0',
        additive: true,
        sizeM: [0.32, 0.54],
        growthMps: [0.3, 0.6],
        velocityMps: [0.5, 1.4],
        offsetM: [0.15, 0.4],
        lifeSec: [0.38, 0.62],
        count: [7, 10],
        alpha: 0.9,
        color: [0.55, 1.0, 0.68],
        gravity: 2.1,
      },
    ],
  },
  item_frenzy: {
    cameraShake: 0.08,
    emitters: [
      {
        visclass: 'particle',
        style: 'radial',
        sprite: 'flames',
        additive: true,
        sizeM: [0.34, 0.56],
        growthMps: [0.35, 0.7],
        velocityMps: [0.7, 1.8],
        offsetM: [0.12, 0.34],
        lifeSec: [0.3, 0.5],
        count: [7, 11],
        alpha: 0.92,
        color: [1.0, 0.36, 0.18],
        gravity: 2.2,
      },
    ],
  },
};

export class EffectsEngine {
  constructor(effectsPayload = null) {
    this.effects = { ...BUILTIN_EFFECT_FALLBACKS };
    this.weaponGlows = {};
    this.loadedCount = Object.keys(this.effects).length;
    if (effectsPayload) {
      this.applyPayload(effectsPayload);
    }
  }

  applyPayload(payload) {
    if (!payload || typeof payload !== 'object') return;
    if (payload.effects && typeof payload.effects === 'object') {
      for (const [k, v] of Object.entries(payload.effects)) {
        if (v && Array.isArray(v.emitters) && v.emitters.length > 0) {
          this.effects[k] = v;
        }
      }
    }
    if (payload.weaponGlows && typeof payload.weaponGlows === 'object') {
      this.weaponGlows = { ...payload.weaponGlows };
    }
    this.loadedCount = Object.keys(this.effects).length;
  }

  hasEffect(name) {
    return Boolean(name && this.effects[name]);
  }

  getEffect(name) {
    return (name && this.effects[name]) || null;
  }

  /**
   * Spawn an official `.effect` burst into `world.particles` (zero-GC capped pool).
   */
  spawnEffect(world, effectName, x, y, z, dirX = 0, dirY = 1, dirZ = 0, scale = 1.0) {
    if (!world || !Array.isArray(world.particles)) return 0;
    const key = String(effectName || '').replace(/^effects\//, '').replace(/\.effect$/i, '').toLowerCase();
    const def = this.effects[key] || BUILTIN_EFFECT_FALLBACKS[key];
    if (!def || !Array.isArray(def.emitters)) return 0;

    let spawned = 0;
    const maxParticles = 620;
    for (let ei = 0; ei < def.emitters.length; ei++) {
      if (world.particles.length >= maxParticles) break;
      const em = def.emitters[ei];
      const cMin = Math.max(1, em.count ? em.count[0] : 3);
      const cMax = Math.max(cMin, em.count ? em.count[1] : cMin);
      const count = Math.min(14, cMin + Math.floor(Math.random() * (cMax - cMin + 1)));
      const sz0 = (em.sizeM ? em.sizeM[0] : 0.25) * scale;
      const sz1 = (em.sizeM ? em.sizeM[1] : sz0) * scale;
      const vel0 = (em.velocityMps ? em.velocityMps[0] : 0.8) * scale;
      const vel1 = (em.velocityMps ? em.velocityMps[1] : vel0) * scale;
      const life0 = em.lifeSec ? em.lifeSec[0] : 0.28;
      const life1 = em.lifeSec ? em.lifeSec[1] : life0;
      const offMax = (em.offsetM ? Math.max(Math.abs(em.offsetM[0]), Math.abs(em.offsetM[1])) : 0.06) * scale;
      const col = em.color || [1, 0.9, 0.6];

      for (let i = 0; i < count; i++) {
        if (world.particles.length >= maxParticles) break;
        const u1 = Math.random() * Math.PI * 2;
        const u2 = Math.random() * 2 - 1;
        const rxy = Math.sqrt(Math.max(0, 1 - u2 * u2));
        let rx = Math.cos(u1) * rxy;
        let ry = u2;
        let rz = Math.sin(u1) * rxy;
        if (em.style === 'directional') {
          rx = dirX * 0.68 + rx * 0.55;
          ry = dirY * 0.68 + Math.abs(ry) * 0.55;
          rz = dirZ * 0.68 + rz * 0.55;
        }
        const spd = vel0 + Math.random() * (vel1 - vel0);
        const life = Math.max(0.08, life0 + Math.random() * (life1 - life0));
        const size = Math.max(0.08, sz0 + Math.random() * (sz1 - sz0));
        world.particles.push({
          x: x + rx * offMax,
          y: y + Math.abs(ry) * offMax,
          z: z + rz * offMax,
          vx: rx * spd,
          vy: ry * spd + (em.gravity > 0 ? em.gravity * 0.25 : 0.35),
          vz: rz * spd,
          gravity: typeof em.gravity === 'number' && em.gravity < 0 ? -em.gravity : em.additive ? -0.8 : 5.5,
          size,
          growth: em.growthMps ? 0.5 * (em.growthMps[0] + em.growthMps[1]) * scale : 0,
          life,
          maxLife: life,
          r: col[0],
          g: col[1],
          b: col[2],
          sprite: em.sprite || 'spark',
          additive: em.additive !== false,
          spin: (Math.random() - 0.5) * 4.5,
          rot: Math.random() * Math.PI * 2,
        });
        spawned++;
      }
    }
    return spawned;
  }

  /**
   * Emit authentic bone/crown additive glows for 1P viewmodels and 3P staffs/weapons
   * directly into the zero-GC `renderer.js` billboard/beam batcher!
   */
  emitWeaponGlowQuads(pushBill, pushBeam, fxIdxFn, vmKey, tipX, tipY, tipZ, axisX, axisY, axisZ, t, scale = 1.0) {
    if (vmKey === 'vm_scepter_heal') {
      // Official Chaplain Scepter (`models/human/weapons/ranged/staff.model` + `1_nl_healglow0000/0001` + `1_nl_healglow` orb)
      const pulse = 0.86 + 0.14 * Math.sin(t * 5.6);
      const pulse2 = 0.84 + 0.16 * Math.cos(t * 3.9 + 1.1);
      // 1. Inner radiant golden-white core orb inside the staff crown prongs
      pushBill(
        tipX,
        tipY,
        tipZ,
        0.34 * scale * pulse,
        0.34 * scale * pulse,
        t * 1.15,
        1.0,
        0.97,
        0.78,
        0.96,
        fxIdxFn('healglow_orb', 33),
        true
      );
      // 2. Primary `1_nl_healglow0000` warm golden-emerald halo
      pushBill(
        tipX,
        tipY,
        tipZ,
        0.58 * scale * pulse,
        0.58 * scale * pulse,
        -t * 0.72,
        1.0,
        0.88,
        0.38,
        0.82,
        fxIdxFn('healglow_0', 31),
        true
      );
      // 3. Counter-rotating `1_nl_healglow0001` celestial emerald-gold starburst
      pushBill(
        tipX,
        tipY,
        tipZ,
        0.68 * scale * pulse2,
        0.68 * scale * pulse2,
        t * 0.54 + 0.78,
        0.58,
        1.0,
        0.76,
        0.66,
        fxIdxFn('healglow_1', 32),
        true
      );
      // 4. Crisp 8-ray cross-star flare + subtle shaft energy filament
      pushBill(
        tipX,
        tipY,
        tipZ,
        0.44 * scale * (0.88 + 0.12 * Math.sin(t * 8.4)),
        0.44 * scale * (0.88 + 0.12 * Math.sin(t * 8.4)),
        t * 0.28,
        1.0,
        0.98,
        0.86,
        0.85,
        fxIdxFn('star', 14),
        true
      );
      if (pushBeam) {
        pushBeam(
          tipX - axisX * 0.24 * scale,
          tipY - axisY * 0.24 * scale,
          tipZ - axisZ * 0.24 * scale,
          tipX + axisX * 0.09 * scale,
          tipY + axisY * 0.09 * scale,
          tipZ + axisZ * 0.09 * scale,
          0.16 * scale,
          0.95,
          0.96,
          0.62,
          0.68 * pulse,
          fxIdxFn('beam_heal', 30),
          true
        );
      }
      // 5. Three gentle rising golden-emerald motes orbiting the scepter head
      for (let m = 0; m < 3; m++) {
        const ph = (t * 1.45 + m * 0.333) % 1.0;
        const ang = t * 2.6 + m * 2.094;
        const rad = (0.08 + 0.11 * Math.sin(ph * Math.PI)) * scale;
        const mx = tipX + Math.cos(ang) * rad;
        const my = tipY + (ph - 0.2) * 0.28 * scale;
        const mz = tipZ + Math.sin(ang) * rad;
        const ma = Math.sin(ph * Math.PI) * 0.82;
        const msz = (0.09 + (1.0 - ph) * 0.06) * scale;
        pushBill(mx, my, mz, msz, msz, ang, 0.86, 1.0, 0.66, ma, fxIdxFn('dust_spec', 36), true);
      }
      return;
    }

    if (vmKey === 'vm_spore_heal') {
      // Official Beast Summoner Staff (`1_nl_ecoglow` + orbiting `1_nl_swarm` motes)
      const pulse = 0.86 + 0.14 * Math.sin(t * 4.8);
      pushBill(
        tipX,
        tipY,
        tipZ,
        0.52 * scale * pulse,
        0.52 * scale * pulse,
        t * 0.85,
        0.38,
        1.0,
        0.52,
        0.84,
        fxIdxFn('ecoglow', 34),
        true
      );
      pushBill(
        tipX,
        tipY,
        tipZ,
        0.36 * scale * pulse,
        0.36 * scale * pulse,
        -t * 1.25,
        0.74,
        1.0,
        0.48,
        0.78,
        fxIdxFn('swarm', 35),
        true
      );
      for (let m = 0; m < 3; m++) {
        const ang = t * 3.4 + m * 2.094;
        const r = 0.14 * scale;
        pushBill(
          tipX + Math.cos(ang) * r,
          tipY + Math.sin(ang * 1.3) * 0.09 * scale,
          tipZ + Math.sin(ang) * r,
          0.12 * scale,
          0.12 * scale,
          ang,
          0.52,
          1.0,
          0.44,
          0.76,
          fxIdxFn('swarm', 35),
          true
        );
      }
      return;
    }

    if (vmKey === 'vm_strata') {
      const pulse = 0.85 + 0.15 * Math.sin(t * 5.2);
      pushBill(
        tipX,
        tipY,
        tipZ,
        0.34 * scale * pulse,
        0.34 * scale * pulse,
        t * 0.9,
        0.42,
        0.88,
        1.0,
        0.92,
        fxIdxFn('exp_blast_blue', 12),
        true
      );
      pushBill(
        tipX,
        tipY,
        tipZ,
        0.26 * scale,
        0.26 * scale,
        -t * 0.6,
        0.78,
        0.96,
        1.0,
        0.84,
        fxIdxFn('star', 14),
        true
      );
      return;
    }

    if (vmKey === 'vm_entropy') {
      const pulse = 0.85 + 0.15 * Math.sin(t * 6.0);
      pushBill(
        tipX,
        tipY,
        tipZ,
        0.48 * scale * pulse,
        0.48 * scale * pulse,
        t * 1.8,
        0.76,
        0.38,
        1.0,
        0.84,
        fxIdxFn('entropy_swirl', 18),
        true
      );
      pushBill(
        tipX,
        tipY,
        tipZ,
        0.3 * scale,
        0.3 * scale,
        -t * 2.2,
        0.48,
        0.95,
        0.78,
        0.65,
        fxIdxFn('ecoglow', 34),
        true
      );
      return;
    }

    if (vmKey === 'vm_discharger') {
      const flick = 0.7 + 0.3 * Math.sin(t * 23.0);
      pushBill(
        tipX,
        tipY,
        tipZ,
        0.32 * scale * flick,
        0.32 * scale * flick,
        t * 6.5,
        0.52,
        0.84,
        1.0,
        0.82,
        fxIdxFn('spark', 0),
        true
      );
    }
  }
}

export async function loadOfficialEffectsEngine(url = './assets/effects.json') {
  const engine = new EffectsEngine();
  if (typeof fetch !== 'function' || globalThis.__SAVAGE_FAST_TEST) {
    return engine;
  }
  try {
    const res = await fetch(url);
    if (res.ok) {
      const data = await res.json();
      engine.applyPayload(data);
    }
  } catch (_err) {
    // Keep built-in fallback profiles when offline in headless tests
  }
  return engine;
}
