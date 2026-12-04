// Official Silverback / Savage DRX Terrain Slope, 3D OBB / Hitbox Collision & 8-Way Octile A* Navigation Engine
// Enforces game64.so p_minslope (0.7 normal.y -> blocks climbing steep mountain inclines), p_stepheight (1.0m),
// walkable 3D world props (rope_bridge02, stairs, mossrock_flat), solid 3D Oriented Bounding Boxes (OBBs) for
// Buildings, Mines, Ruins, Towers, Fences & Trees, 3D Unit/NPC Hitboxes, and LOS-smoothed A* pathfinding.

import { clamp, dist2D, wrapAngle } from '../math.js';
import {
  PHYSICS_PARAMS,
  BUILDING_OBB_SPECS,
  MINE_OBB_SPECS,
  PROP_OBB_SPECS,
  UNIT_HITBOX_SPECS,
} from '../config.js';

// Base trunk / footprint collision radii (meters at scale 1.0) kept as fast broadphase / fallback.
// Walkable structures (rope_bridge02, stairs, mossrock_flat, spawnflag) have solid radius 0.
const SOLID_PROP_BASE_RADII = {
  pinetree: 0.92,
  oak_tree: 0.58,
  redwood_tree: 3.08,
  birch_tree: 0.38,
  hawaiintree: 1.53,
  tallforesttree: 0.28,
  mosstree: 1.61,
  mosstree_dead: 6.92,
  full_tree: 4.78,
  mossrock: 1.53,
  mossrock_dark: 0.87,
  ruins_tower: 7.28,
  ruins_bunker: 5.5,
  ruins_building: 8.52,
  ruins_village: 11.18,
  ruins_wall: 13.93,
  stone_wall: 5.2,
  fence: 4.19,
  hutfence: 1.67,
  fence_segment: 2.44,
  stone_fence_straight: 4.07,
  stone_fence_post: 0.52,
  hut1: 2.46,
  hut2: 2.33,
  hut3: 3.25,
  blocker_square: 8.02,
  blocker_long: 16.06,
  fordBridge: 0,
  rope_bridge02: 0,
  stone_bridge: 0,
  moss_bridge: 0,
  mossrock_flat: 0,
  stairs: 0,
  ruins_ramp: 0,
  bush: 0,
  spawnflag: 0,
};

export function getSolidPropRadius(kind, scale = 1.0) {
  const spec = PROP_OBB_SPECS[kind];
  const sc = Math.max(0.35, Math.min(2.4, scale || 1.0));
  if (spec) {
    if (!spec.solid) return 0;
    return Math.max(spec.halfX, spec.halfZ) * sc;
  }
  const base = SOLID_PROP_BASE_RADII[kind];
  if (!base) return 0;
  return base * sc;
}

// Builds a 3D Oriented Bounding Box (OBB) matching Mat4.fromTranslationRotationScale(tx, ty, tz, yaw, 0, 0, s, s, s):
//   local +X axis in world XZ = (cosYaw, -sinYaw)
//   local +Z axis in world XZ = (sinYaw,  cosYaw)
function scalePolyXZ(polyXZ, sc) {
  if (!Array.isArray(polyXZ) || polyXZ.length < 3) return null;
  if (Math.abs(sc - 1.0) < 1e-6) return polyXZ;
  const out = new Array(polyXZ.length);
  for (let i = 0; i < polyXZ.length; i++) {
    out[i] = [polyXZ[i][0] * sc, polyXZ[i][1] * sc];
  }
  return out;
}

export function makeOBB3D(
  cx,
  cy,
  cz,
  yaw,
  halfX,
  halfZ,
  minYOffset = -0.5,
  maxYOffset = 4.0,
  kind = 'box',
  polyXZ = null
) {
  const ang = Number(yaw) || 0;
  const cosYaw = Math.cos(ang);
  const sinYaw = Math.sin(ang);
  const hx = Math.max(0.15, Number(halfX) || 1.0);
  const hz = Math.max(0.15, Number(halfZ) || 1.0);
  const baseY = Number(cy) || 0;
  return {
    kind,
    x: Number(cx) || 0,
    y: baseY,
    z: Number(cz) || 0,
    yaw: ang,
    cosYaw,
    sinYaw,
    halfX: hx,
    halfZ: hz,
    boundRadius: Math.hypot(hx, hz),
    minY: baseY + minYOffset,
    maxY: baseY + maxYOffset,
    polyXZ: Array.isArray(polyXZ) && polyXZ.length >= 3 ? polyXZ : null,
  };
}

export function getBuildingOBBs(
  b,
  defOverride = null,
  xOverride = null,
  zOverride = null,
  yawOverride = null,
  yOverride = null
) {
  const noOverrides =
    b &&
    defOverride === null &&
    xOverride === null &&
    zOverride === null &&
    yawOverride === null &&
    yOverride === null;
  const specKey = defOverride?.meshKey || defOverride?.id || b?.meshKey || b?.defId || b?.id || 'armory';
  const useSmdlSpec = Boolean(defOverride || b?.meshKey);
  const fallbackR = Math.max(1.5, Number(defOverride?.radius ?? b?.radius) || 3.8);
  const scale = Math.max(0.5, Number(b?.scale) || 1.0);
  const bx = xOverride !== null && xOverride !== undefined ? xOverride : b?.x || 0;
  const bz = zOverride !== null && zOverride !== undefined ? zOverride : b?.z || 0;
  const by = yOverride !== null && yOverride !== undefined ? yOverride : b?.y || 0;
  const byaw = yawOverride !== null && yawOverride !== undefined ? yawOverride : b?.yaw || 0;

  if (
    noOverrides &&
    b._cachedOBBs &&
    b._obbX === bx &&
    b._obbY === by &&
    b._obbZ === bz &&
    b._obbYaw === byaw &&
    b._obbScale === scale &&
    b._obbDefId === specKey &&
    b._obbRad === fallbackR &&
    b._obbUseSmdl === useSmdlSpec
  ) {
    return b._cachedOBBs;
  }

  const spec = useSmdlSpec
    ? BUILDING_OBB_SPECS[specKey] || BUILDING_OBB_SPECS[b?.defId] || null
    : null;
  const cosY = Math.cos(byaw);
  const sinY = Math.sin(byaw);
  let parts;
  let envObb;

  if (spec && Array.isArray(spec.parts) && spec.parts.length > 0) {
    parts = new Array(spec.parts.length);
    for (let i = 0; i < spec.parts.length; i++) {
      const p = spec.parts[i];
      const ox = (p.offsetX || 0) * scale;
      const oz = (p.offsetZ || 0) * scale;
      const cx = bx + ox * cosY + oz * sinY;
      const cz = bz - ox * sinY + oz * cosY;
      parts[i] = makeOBB3D(
        cx,
        by,
        cz,
        byaw,
        p.halfX * scale,
        p.halfZ * scale,
        (p.minY ?? spec.minY ?? -0.5) * scale,
        (p.maxY ?? p.height ?? spec.maxY ?? 8.0) * scale,
        specKey,
        scalePolyXZ(p.polyXZ, scale)
      );
    }
    const eox = (spec.offsetX || 0) * scale;
    const eoz = (spec.offsetZ || 0) * scale;
    envObb = makeOBB3D(
      bx + eox * cosY + eoz * sinY,
      by,
      bz - eox * sinY + eoz * cosY,
      byaw,
      spec.halfX * scale,
      spec.halfZ * scale,
      (spec.minY ?? -0.5) * scale,
      (spec.maxY ?? 8.0) * scale,
      specKey
    );
  } else {
    const hx = (spec ? spec.halfX : fallbackR) * scale;
    const hz = (spec ? spec.halfZ : fallbackR) * scale;
    const ox = (spec?.offsetX || 0) * scale;
    const oz = (spec?.offsetZ || 0) * scale;
    const minY = (spec ? spec.minY : -0.5) * scale;
    const maxY = (spec ? spec.maxY : 8.0) * scale;
    envObb = makeOBB3D(
      bx + ox * cosY + oz * sinY,
      by,
      bz - ox * sinY + oz * cosY,
      byaw,
      hx,
      hz,
      minY,
      maxY,
      specKey,
      scalePolyXZ(spec?.polyXZ, scale)
    );
    parts = [envObb];
  }

  if (noOverrides) {
    b._obbX = bx;
    b._obbY = by;
    b._obbZ = bz;
    b._obbYaw = byaw;
    b._obbScale = scale;
    b._obbDefId = specKey;
    b._obbRad = fallbackR;
    b._obbUseSmdl = useSmdlSpec;
    b._cachedOBB = envObb;
    b._cachedOBBs = parts;
  }
  parts.envelope = envObb;
  return parts;
}

export function getBuildingOBB(b, defOverride = null, xOverride = null, zOverride = null, yawOverride = null, yOverride = null) {
  const parts = getBuildingOBBs(b, defOverride, xOverride, zOverride, yawOverride, yOverride);
  return parts.envelope || parts[0];
}

export function getMineOBBs(m) {
  const mx = m?.x || 0;
  const my = m?.y || 0;
  const mz = m?.z || 0;
  const myaw = m?.yaw || 0;
  const r = Math.max(1.2, Number(m?.radius) || 3.5);
  const useSmdl = Boolean(m && m.scale !== undefined);
  const isSmall = Boolean(m && (m.isSmall || m.amount === 2000));
  const sc = Math.max(0.4, Number(m?.scale) || 1.0);
  if (
    m &&
    m._cachedOBBs &&
    m._obbX === mx &&
    m._obbY === my &&
    m._obbZ === mz &&
    m._obbYaw === myaw &&
    m._obbRad === r &&
    m._obbScale === sc &&
    m._obbUseSmdl === useSmdl &&
    m._obbSmall === isSmall
  ) {
    return m._cachedOBBs;
  }

  const specKey = m?.type === 'gold'
    ? 'goldMine'
    : isSmall && MINE_OBB_SPECS.redstoneMineSmall
      ? 'redstoneMineSmall'
      : 'redstoneMine';
  const spec = useSmdl ? MINE_OBB_SPECS[specKey] : null;
  let parts;
  let envObb;
  if (spec && Array.isArray(spec.parts) && spec.parts.length > 0) {
    const cosY = Math.cos(myaw);
    const sinY = Math.sin(myaw);
    parts = new Array(spec.parts.length);
    for (let i = 0; i < spec.parts.length; i++) {
      const p = spec.parts[i];
      const ox = (p.offsetX || 0) * sc;
      const oz = (p.offsetZ || 0) * sc;
      parts[i] = makeOBB3D(
        mx + ox * cosY + oz * sinY,
        my,
        mz - ox * sinY + oz * cosY,
        myaw,
        p.halfX * sc,
        p.halfZ * sc,
        (p.minY ?? -0.4) * sc,
        (p.maxY ?? p.height ?? 2.6) * sc,
        m?.type || 'mine',
        scalePolyXZ(p.polyXZ, sc)
      );
    }
    const eox = (spec.offsetX || 0) * sc;
    const eoz = (spec.offsetZ || 0) * sc;
    envObb = makeOBB3D(
      mx + eox * cosY + eoz * sinY,
      my,
      mz - eox * sinY + eoz * cosY,
      myaw,
      spec.halfX * sc,
      spec.halfZ * sc,
      (spec.minY ?? -0.4) * sc,
      spec.maxY * sc,
      m?.type || 'mine'
    );
  } else {
    envObb = makeOBB3D(mx, my, mz, myaw, r, r, -0.6, 5.2, m?.type || 'mine');
    parts = [envObb];
  }

  if (m) {
    m._obbX = mx;
    m._obbY = my;
    m._obbZ = mz;
    m._obbYaw = myaw;
    m._obbRad = r;
    m._obbScale = sc;
    m._obbUseSmdl = useSmdl;
    m._obbSmall = isSmall;
    m._cachedOBB = envObb;
    m._cachedOBBs = parts;
  }
  parts.envelope = envObb;
  return parts;
}

export function getMineOBB(m) {
  const parts = getMineOBBs(m);
  return parts.envelope || parts[0];
}

export function getPropOBBs(pr, forPlacement = false) {
  if (!pr) return [];
  const px = Number(pr.x) || 0;
  const py = Number(pr.y) || 0;
  const pz = Number(pr.z) || 0;
  const yaw = Number(pr.yaw) || 0;
  const sc = Math.max(0.25, Math.min(3.5, Number(pr.scale) || 1.0));
  const kind = pr.kind;
  if (
    pr._obbX !== px ||
    pr._obbY !== py ||
    pr._obbZ !== pz ||
    pr._obbYaw !== yaw ||
    pr._obbScale !== sc ||
    pr._obbKind !== kind
  ) {
    pr._obbX = px;
    pr._obbY = py;
    pr._obbZ = pz;
    pr._obbYaw = yaw;
    pr._obbScale = sc;
    pr._obbKind = kind;
    pr._cachedSolidOBBs = undefined;
    pr._cachedPlaceOBBs = undefined;
    pr._cachedSolidOBB = undefined;
    pr._cachedPlaceOBB = undefined;
  }
  const cacheKey = forPlacement ? '_cachedPlaceOBBs' : '_cachedSolidOBBs';
  const legacyKey = forPlacement ? '_cachedPlaceOBB' : '_cachedSolidOBB';
  if (pr[cacheKey] !== undefined) {
    return pr[cacheKey];
  }

  const spec = PROP_OBB_SPECS[kind];
  let parts = [];
  if (spec) {
    if (forPlacement ? spec.blocksPlacement : spec.solid) {
      const cosY = Math.cos(yaw);
      const sinY = Math.sin(yaw);
      if (Array.isArray(spec.parts) && spec.parts.length > 0 && !forPlacement) {
        parts = new Array(spec.parts.length);
        for (let i = 0; i < spec.parts.length; i++) {
          const p = spec.parts[i];
          const ox = (p.offsetX || 0) * sc;
          const oz = (p.offsetZ || 0) * sc;
          parts[i] = makeOBB3D(
            px + ox * cosY + oz * sinY,
            py,
            pz - ox * sinY + oz * cosY,
            yaw,
            p.halfX * sc,
            p.halfZ * sc,
            (p.minY ?? spec.minY ?? -0.5) * sc,
            (p.maxY ?? spec.maxY ?? 5.0) * sc,
            kind,
            scalePolyXZ(p.polyXZ, sc)
          );
        }
        const eox = (spec.offsetX || 0) * sc;
        const eoz = (spec.offsetZ || 0) * sc;
        parts.envelope = makeOBB3D(
          px + eox * cosY + eoz * sinY,
          py,
          pz - eox * sinY + eoz * cosY,
          yaw,
          spec.halfX * sc,
          spec.halfZ * sc,
          (spec.minY ?? -0.5) * sc,
          (spec.maxY ?? 5.0) * sc,
          kind
        );
      } else {
        const ox = (spec.offsetX || 0) * sc;
        const oz = (spec.offsetZ || 0) * sc;
        const obb = makeOBB3D(
          px + ox * cosY + oz * sinY,
          py,
          pz - ox * sinY + oz * cosY,
          yaw,
          spec.halfX * sc,
          spec.halfZ * sc,
          (spec.minY ?? -0.5) * sc,
          (spec.maxY ?? 5.0) * sc,
          kind,
          scalePolyXZ(spec.polyXZ, sc)
        );
        parts = [obb];
        parts.envelope = obb;
      }
    }
  } else {
    const rad = getSolidPropRadius(kind, sc);
    if (rad > 0) {
      const obb = makeOBB3D(px, py, pz, yaw, rad, rad, -0.5, 6.0, kind || 'prop');
      parts = [obb];
      parts.envelope = obb;
    }
  }
  pr[cacheKey] = parts;
  pr[legacyKey] = parts.length > 0 ? parts.envelope || parts[0] : null;
  return parts;
}

export function getPropOBB(pr, forPlacement = false) {
  const parts = getPropOBBs(pr, forPlacement);
  return parts.length > 0 ? parts.envelope || parts[0] : null;
}

export function getUnitHitbox3D(ent) {
  if (!ent) return null;
  const key = ent.isWorker
    ? ent.faction === 'beast'
      ? 'beast_worker'
      : 'human_worker'
    : ent.isNPC
      ? ent.npcType || ent.def?.id || 'monkit'
      : ent.classId || ent.def?.id || 'nomad';
  const ex = Number(ent.x) || 0;
  const ey = Number(ent.y) || 0;
  const ez = Number(ent.z) || 0;
  const eyaw = Number(ent.yaw) || 0;
  const r = Math.max(0.42, Number(ent.radius) || 0.85);
  const hbScale = Number.isFinite(Number(ent.hitboxScale)) && Number(ent.hitboxScale) > 0 ? Number(ent.hitboxScale) : 1.0;
  let obb = ent._cachedHitbox;
  if (obb && obb._hbKey === key && obb._hbRad === r && obb._hbScale === hbScale) {
    obb.x = ex;
    obb.y = ey;
    obb.z = ez;
    if (obb.yaw !== eyaw) {
      obb.yaw = eyaw;
      obb.cosYaw = Math.cos(eyaw);
      obb.sinYaw = Math.sin(eyaw);
    }
    obb.minY = ey + obb._minYOff;
    obb.maxY = ey + obb._maxYOff;
    obb.headMinY = ey + obb._headOff;
    return obb;
  }
  const spec = UNIT_HITBOX_SPECS[key];
  const hx = (spec ? spec.halfX : r * 0.72) * hbScale;
  const hz = (spec ? spec.halfZ : r * 0.72) * hbScale;
  const minYOff = (spec ? spec.minY : 0.0) * hbScale;
  const maxYOff = (spec ? spec.maxY : Math.max(1.8, r * 2.2)) * hbScale;
  const headOff = (spec ? spec.headMinY : maxYOff * 0.76) * hbScale;
  obb = makeOBB3D(ex, ey, ez, eyaw, hx, hz, minYOff, maxYOff, key);
  obb.headMinY = ey + headOff;
  obb.height = maxYOff - minYOff;
  obb._hbKey = key;
  obb._hbRad = r;
  obb._hbScale = hbScale;
  obb._minYOff = minYOff;
  obb._maxYOff = maxYOff;
  obb._headOff = headOff;
  ent._cachedHitbox = obb;
  return obb;
}

function pointToPolySignedDist2D(lx, lz, poly) {
  let maxPlaneD = -Infinity;
  let bestDistSq = Infinity;
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const v0 = poly[i];
    const v1 = poly[(i + 1) % n];
    const ex = v1[0] - v0[0];
    const ez = v1[1] - v0[1];
    const lenSq = ex * ex + ez * ez;
    if (lenSq < 1e-10) continue;
    const len = Math.sqrt(lenSq);
    const nx = ez / len;
    const nz = -ex / len;
    const rx = lx - v0[0];
    const rz = lz - v0[1];
    const planeD = rx * nx + rz * nz;
    if (planeD > maxPlaneD) maxPlaneD = planeD;
    const t = clamp((rx * ex + rz * ez) / lenSq, 0, 1);
    const cx = v0[0] + ex * t;
    const cz = v0[1] + ez * t;
    const dSq = (lx - cx) * (lx - cx) + (lz - cz) * (lz - cz);
    if (dSq < bestDistSq) bestDistSq = dSq;
  }
  if (maxPlaneD <= 0) return maxPlaneD;
  return Math.sqrt(bestDistSq);
}

// Signed 2D distance from point (px, pz) to an OBB (or convex polyXZ hull) in the XZ plane:
//   negative = inside, 0 = on boundary, positive = Euclidean distance to nearest perimeter point.
export function pointToOBBSignedDist2D(px, pz, obb) {
  const dx = px - obb.x;
  const dz = pz - obb.z;
  const lx = dx * obb.cosYaw - dz * obb.sinYaw;
  const lz = dx * obb.sinYaw + dz * obb.cosYaw;
  if (obb.polyXZ) {
    return pointToPolySignedDist2D(lx, lz, obb.polyXZ);
  }
  const qx = Math.abs(lx) - obb.halfX;
  const qz = Math.abs(lz) - obb.halfZ;
  const outDist = Math.hypot(Math.max(qx, 0), Math.max(qz, 0));
  const inDist = Math.min(Math.max(qx, qz), 0);
  return outDist + inDist;
}

export function pointToBuildingOBBDist2D(px, pz, b, defOverride = null, xOverride = null, zOverride = null, yawOverride = null) {
  const parts = getBuildingOBBs(b, defOverride, xOverride, zOverride, yawOverride);
  const by = b?.y ?? 0;
  let best = Infinity;
  for (let i = 0; i < parts.length; i++) {
    if (parts[i].minY - by > 2.3) continue;
    const d = pointToOBBSignedDist2D(px, pz, parts[i]);
    if (d < best) best = d;
  }
  return best;
}

export function pointToMineOBBDist2D(px, pz, m) {
  const parts = getMineOBBs(m);
  let best = Infinity;
  for (let i = 0; i < parts.length; i++) {
    const d = pointToOBBSignedDist2D(px, pz, parts[i]);
    if (d < best) best = d;
  }
  return best;
}

// Minimum-penetration circle-vs-OBB (or convex polyXZ hull) pushout in XZ
export function resolveCircleOBB2D(px, pz, radius, obb) {
  const dx = px - obb.x;
  const dz = pz - obb.z;
  const r = Math.max(0, radius);
  const broad = obb.boundRadius + r;
  if (dx * dx + dz * dz >= broad * broad) return null;

  const lx = dx * obb.cosYaw - dz * obb.sinYaw;
  const lz = dx * obb.sinYaw + dz * obb.cosYaw;

  let nlx = lx;
  let nlz = lz;
  if (obb.polyXZ) {
    const poly = obb.polyXZ;
    const n = poly.length;
    let maxPlaneD = -Infinity;
    let bestInNx = 0;
    let bestInNz = -1;
    let bestDistSq = Infinity;
    let bestCx = lx;
    let bestCz = lz;
    for (let i = 0; i < n; i++) {
      const v0 = poly[i];
      const v1 = poly[(i + 1) % n];
      const ex = v1[0] - v0[0];
      const ez = v1[1] - v0[1];
      const lenSq = ex * ex + ez * ez;
      if (lenSq < 1e-10) continue;
      const len = Math.sqrt(lenSq);
      const nx = ez / len;
      const nz = -ex / len;
      const rx = lx - v0[0];
      const rz = lz - v0[1];
      const planeD = rx * nx + rz * nz;
      if (planeD > maxPlaneD) {
        maxPlaneD = planeD;
        bestInNx = nx;
        bestInNz = nz;
      }
      const t = clamp((rx * ex + rz * ez) / lenSq, 0, 1);
      const cx = v0[0] + ex * t;
      const cz = v0[1] + ez * t;
      const dSq = (lx - cx) * (lx - cx) + (lz - cz) * (lz - cz);
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestCx = cx;
        bestCz = cz;
      }
    }
    if (maxPlaneD > 0) {
      if (bestDistSq >= r * r) return null;
      const d = Math.sqrt(bestDistSq);
      if (d > 1e-8) {
        nlx = bestCx + ((lx - bestCx) / d) * r;
        nlz = bestCz + ((lz - bestCz) / d) * r;
      } else {
        nlx = lx + bestInNx * r;
        nlz = lz + bestInNz * r;
      }
    } else {
      const pushDist = r - maxPlaneD;
      nlx = lx + bestInNx * pushDist;
      nlz = lz + bestInNz * pushDist;
    }
    return {
      x: obb.x + nlx * obb.cosYaw + nlz * obb.sinYaw,
      z: obb.z - nlx * obb.sinYaw + nlz * obb.cosYaw,
    };
  }

  const cx = clamp(lx, -obb.halfX, obb.halfX);
  const cz = clamp(lz, -obb.halfZ, obb.halfZ);
  const rx = lx - cx;
  const rz = lz - cz;
  const dSq = rx * rx + rz * rz;
  if (dSq >= r * r && (lx !== cx || lz !== cz)) return null;

  if (dSq > 1e-8) {
    const d = Math.sqrt(dSq);
    nlx = cx + (rx / d) * r;
    nlz = cz + (rz / d) * r;
  } else {
    // Circle center is inside the OBB: push out along nearest face normal
    const penX = obb.halfX - Math.abs(lx);
    const penZ = obb.halfZ - Math.abs(lz);
    if (penX <= penZ) {
      const sx = lx >= 0 ? 1 : -1;
      nlx = sx * (obb.halfX + r);
    } else {
      const sz = lz >= 0 ? 1 : -1;
      nlz = sz * (obb.halfZ + r);
    }
  }

  return {
    x: obb.x + nlx * obb.cosYaw + nlz * obb.sinYaw,
    z: obb.z - nlx * obb.sinYaw + nlz * obb.cosYaw,
  };
}

// 2D Separating Axis Theorem (SAT) overlap check between two rotated OBBs in XZ with optional clearance margin
export function obbsOverlap2D(a, b, margin = 0) {
  const m = Math.max(0, margin) * 0.5;
  const ahx = a.halfX + m;
  const ahz = a.halfZ + m;
  const bhx = b.halfX + m;
  const bhz = b.halfZ + m;

  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const maxR = Math.hypot(ahx, ahz) + Math.hypot(bhx, bhz);
  if (dx * dx + dz * dz > maxR * maxR) return false;

  // Axes: A's local X & Z, B's local X & Z
  const axes = [
    [a.cosYaw, -a.sinYaw],
    [a.sinYaw, a.cosYaw],
    [b.cosYaw, -b.sinYaw],
    [b.sinYaw, b.cosYaw],
  ];
  const axX = a.cosYaw;
  const axZ = -a.sinYaw;
  const azX = a.sinYaw;
  const azZ = a.cosYaw;
  const bxX = b.cosYaw;
  const bxZ = -b.sinYaw;
  const bzX = b.sinYaw;
  const bzZ = b.cosYaw;

  for (let i = 0; i < 4; i++) {
    const ux = axes[i][0];
    const uz = axes[i][1];
    const distProj = Math.abs(dx * ux + dz * uz);
    const ra = ahx * Math.abs(axX * ux + axZ * uz) + ahz * Math.abs(azX * ux + azZ * uz);
    const rb = bhx * Math.abs(bxX * ux + bxZ * uz) + bhz * Math.abs(bzX * ux + bzZ * uz);
    if (distProj >= ra + rb) return false;
  }
  return true;
}

// 3D Slab Ray/Segment vs OBB intersection test (with optional horizontal & vertical padding)
export function intersectSegmentOBB3D(x0, y0, z0, x1, y1, z1, obb, pad = 0, padY = null) {
  if (!obb) return null;
  const p = Math.max(0, pad);
  const py = padY !== null ? Math.max(0, padY) : p;
  const minY = obb.minY - py;
  const maxY = obb.maxY + py;
  if ((y0 < minY && y1 < minY) || (y0 > maxY && y1 > maxY)) return null;

  const dx0 = x0 - obb.x;
  const dz0 = z0 - obb.z;
  const lx0 = dx0 * obb.cosYaw - dz0 * obb.sinYaw;
  const lz0 = dx0 * obb.sinYaw + dz0 * obb.cosYaw;

  const dx1 = x1 - obb.x;
  const dz1 = z1 - obb.z;
  const lx1 = dx1 * obb.cosYaw - dz1 * obb.sinYaw;
  const lz1 = dx1 * obb.sinYaw + dz1 * obb.cosYaw;

  const hx = obb.halfX + p;
  const hz = obb.halfZ + p;

  let tMin = 0.0;
  let tMax = 1.0;

  // Slab X
  const dlx = lx1 - lx0;
  if (Math.abs(dlx) < 1e-8) {
    if (lx0 < -hx || lx0 > hx) return null;
  } else {
    let t1 = (-hx - lx0) / dlx;
    let t2 = (hx - lx0) / dlx;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
    tMin = Math.max(tMin, t1);
    tMax = Math.min(tMax, t2);
    if (tMin > tMax) return null;
  }

  // Slab Z
  const dlz = lz1 - lz0;
  if (Math.abs(dlz) < 1e-8) {
    if (lz0 < -hz || lz0 > hz) return null;
  } else {
    let t1 = (-hz - lz0) / dlz;
    let t2 = (hz - lz0) / dlz;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
    tMin = Math.max(tMin, t1);
    tMax = Math.min(tMax, t2);
    if (tMin > tMax) return null;
  }

  // Slab Y
  const dy = y1 - y0;
  if (Math.abs(dy) < 1e-8) {
    if (y0 < minY || y0 > maxY) return null;
  } else {
    let t1 = (minY - y0) / dy;
    let t2 = (maxY - y0) / dy;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
    tMin = Math.max(tMin, t1);
    tMax = Math.min(tMax, t2);
    if (tMin > tMax) return null;
  }

  if (obb.polyXZ) {
    const poly = obb.polyXZ;
    const n = poly.length;
    for (let i = 0; i < n; i++) {
      const v0 = poly[i];
      const v1 = poly[(i + 1) % n];
      const ex = v1[0] - v0[0];
      const ez = v1[1] - v0[1];
      const len = Math.hypot(ex, ez);
      if (len < 1e-6) continue;
      const nx = ez / len;
      const nz = -ex / len;
      const d = v0[0] * nx + v0[1] * nz + p;
      const num = d - (lx0 * nx + lz0 * nz);
      const denom = dlx * nx + dlz * nz;
      if (Math.abs(denom) < 1e-8) {
        if (num < 0) return null;
      } else {
        const te = num / denom;
        if (denom > 0) {
          tMax = Math.min(tMax, te);
        } else {
          tMin = Math.max(tMin, te);
        }
        if (tMin > tMax) return null;
      }
    }
  }

  const hitY = y0 + dy * tMin;
  return {
    hit: true,
    t: tMin,
    x: x0 + (x1 - x0) * tMin,
    y: hitY,
    z: z0 + (z1 - z0) * tMin,
    headshot: obb.headMinY !== undefined ? hitY >= obb.headMinY : false,
  };
}

export function intersectSegmentBuildingOBBs3D(x0, y0, z0, x1, y1, z1, b, pad = 0, padY = null) {
  const parts = getBuildingOBBs(b);
  let best = null;
  for (let i = 0; i < parts.length; i++) {
    const res = intersectSegmentOBB3D(x0, y0, z0, x1, y1, z1, parts[i], pad, padY);
    if (res && (!best || res.t < best.t)) {
      best = res;
    }
  }
  return best;
}

export function getMaxWalkableSlopeGrad() {
  const minNy = clamp(PHYSICS_PARAMS.p_minslope ?? 0.7, 0.35, 0.95);
  return Math.sqrt(Math.max(0, 1 / (minNy * minNy) - 1));
}

export function getTerrainSlopeInfo(world, x, z, eps = 1.0, entY = null) {
  const h = world.heightAt(x, z, entY);
  const ws = world.mapDef?.sampleWalkSurfaceFn ? world.mapDef.sampleWalkSurfaceFn(x, z, null, entY) : null;
  if (ws && ws.onSurface) {
    // Sample gentle slope strictly inside walkable bridge/stair surface so narrow bridge edges
    // above a river gorge do not report cliff-drop gradients!
    const surf = ws.surf;
    let gx = 0;
    let gz = 0;
    if (surf) {
      const step = 0.55;
      const dxAlong = surf.sinYaw * step;
      const dzAlong = surf.cosYaw * step;
      const hFwd = world.heightAt(x + dxAlong, z + dzAlong);
      const hBack = world.heightAt(x - dxAlong, z - dzAlong);
      const gAlong = clamp((hFwd - hBack) / (2 * step), -0.65, 0.65);
      gx = surf.sinYaw * gAlong;
      gz = surf.cosYaw * gAlong;
    }
    const grad = Math.hypot(gx, gz);
    const normalY = 1 / Math.sqrt(1 + grad * grad);
    return {
      h,
      gx,
      gz,
      grad,
      normalY,
      walkable: true,
      onWalkSurface: true,
      walkSurfaceKind: ws.kind,
      walkSurface: ws,
    };
  }

  const wf = world.mapDef?.isDrxDownloaded && Number.isFinite(world.mapDef.physicsWaterFloorY)
    ? world.mapDef.physicsWaterFloorY
    : null;
  const rawFn = typeof world.mapDef?.rawTerrainHeightFn === 'function' ? world.mapDef.rawTerrainHeightFn : null;
  const rawCenter = rawFn ? rawFn(x, z) : h;
  const useRawForSlope = Boolean(
    rawFn &&
      wf !== null &&
      (rawCenter > wf + 0.02 ||
        rawFn(x + eps, z) > wf + 0.02 ||
        rawFn(x - eps, z) > wf + 0.02 ||
        rawFn(x, z + eps) > wf + 0.02 ||
        rawFn(x, z - eps) > wf + 0.02)
  );
  const sampleSlopeH = useRawForSlope ? (sx, sz) => rawFn(sx, sz) : (sx, sz) => world.heightAt(sx, sz);
  const hxPos = sampleSlopeH(x + eps, z);
  const hxNeg = sampleSlopeH(x - eps, z);
  const hzPos = sampleSlopeH(x, z + eps);
  const hzNeg = sampleSlopeH(x, z - eps);
  const gx = (hxPos - hxNeg) / (2 * eps);
  const gz = (hzPos - hzNeg) / (2 * eps);
  const grad = Math.hypot(gx, gz);
  const normalY = 1 / Math.sqrt(1 + grad * grad);
  const minNy = clamp(PHYSICS_PARAMS.p_minslope ?? 0.7, 0.35, 0.95);
  return {
    h,
    gx,
    gz,
    grad,
    normalY,
    walkable: normalY >= minNy,
    onWalkSurface: false,
    walkSurfaceKind: null,
  };
}

export function isWalkableTerrain(world, x, z) {
  const half = world.worldHalf || 160;
  if (x < -half + 3 || x > half - 3 || z < -half + 3 || z > half - 3) return false;
  const info = getTerrainSlopeInfo(world, x, z, 1.0);
  if (info.onWalkSurface) return true;
  if (!info.walkable) return false;
  // Block deep underwater abysses while permitting shallow river fords (p_waterspeed = 0.95)
  if (world.mapDef?.hasWater && info.h < (world.mapDef.waterLevel ?? -2.15) - 6.5) {
    return false;
  }
  return true;
}

const DIRS_8 = [
  [1, 0, 1.0],
  [-1, 0, 1.0],
  [0, 1, 1.0],
  [0, -1, 1.0],
  [1, 1, Math.SQRT2],
  [1, -1, Math.SQRT2],
  [-1, 1, Math.SQRT2],
  [-1, -1, Math.SQRT2],
];

export class NavSystem {
  constructor(world, cellSize = 4.0) {
    this.world = world;
    this.cellSize = cellSize;
    this.gridN = 0;
    this.worldHalf = 0;

    this._terrainMapRef = null;
    this._terrainFnRef = null;
    this._terrainMinSlope = 0;
    this._obstacleSig = '';
    this.version = 0;

    this.cellHeight = null;
    this.terrainBlocked = null;
    this.terrainCost = null;
    this.obstacleBlocked = null;
    this.walkSurfaceCell = null;

    // Reusable zero-allocation A* buffers
    this._gScore = null;
    this._fScore = null;
    this._parent = null;
    this._closedStamp = null;
    this._openStamp = null;
    this._heap = null;
    this._stamp = 1;

    // 16x16 Static Solid Prop Spatial Hash (eliminates O(350) prop scans in moveEntity & collisions)
    this._propGridN = 16;
    this._propGridCells = null;
    this._propGridRef = null;
    this._propGridLen = -1;
    this._propGridHalf = 0;
    this._propFirstRef = null;
    this._propLastRef = null;
    this._propFirstX = 0;
    this._propLastX = 0;
    this._propSeenStamp = null;
    this._propQueryStamp = 1;
  }

  _ensurePropSpatialGrid() {
    const w = this.world;
    const props = w.props || [];
    const len = props.length;
    const half = w.worldHalf || 160;
    const first = len > 0 ? props[0] : null;
    const last = len > 0 ? props[len - 1] : null;
    const fx = first ? first.x || 0 : 0;
    const lx = last ? last.x || 0 : 0;
    if (
      this._propGridCells &&
      this._propGridRef === props &&
      this._propGridLen === len &&
      this._propGridHalf === half &&
      this._propFirstRef === first &&
      this._propLastRef === last &&
      this._propFirstX === fx &&
      this._propLastX === lx
    ) {
      return;
    }

    const gn = this._propGridN;
    const cells = new Array(gn * gn);
    for (let i = 0; i < gn * gn; i++) cells[i] = [];
    const span = (half * 2) / gn;
    let nextId = 0;

    for (let i = 0; i < len; i++) {
      const obbs = getPropOBBs(props[i], false);
      for (let pi = 0; pi < obbs.length; pi++) {
        const obb = obbs[pi];
        if (!obb) continue;
        obb._gridId = nextId++;
        const rad = obb.boundRadius + 0.05;
        const minCx = clamp(Math.floor((obb.x - rad + half) / span), 0, gn - 1);
        const maxCx = clamp(Math.floor((obb.x + rad + half) / span), 0, gn - 1);
        const minCz = clamp(Math.floor((obb.z - rad + half) / span), 0, gn - 1);
        const maxCz = clamp(Math.floor((obb.z + rad + half) / span), 0, gn - 1);
        for (let cz = minCz; cz <= maxCz; cz++) {
          const rowOff = cz * gn;
          for (let cx = minCx; cx <= maxCx; cx++) {
            cells[rowOff + cx].push(obb);
          }
        }
      }
    }

    this._propGridCells = cells;
    this._propSeenStamp = new Uint32Array(Math.max(1, nextId));
    this._propQueryStamp = 1;
    this._propGridRef = props;
    this._propGridLen = len;
    this._propGridHalf = half;
    this._propFirstRef = first;
    this._propLastRef = last;
    this._propFirstX = fx;
    this._propLastX = lx;
  }

  forEachNearbyPropOBB(wx, wz, queryRadius, fn) {
    this._ensurePropSpatialGrid();
    const gn = this._propGridN;
    const half = this._propGridHalf || 160;
    const span = (half * 2) / gn;
    const qr = Math.max(0.1, queryRadius);
    const minCx = clamp(Math.floor((wx - qr + half) / span), 0, gn - 1);
    const maxCx = clamp(Math.floor((wx + qr + half) / span), 0, gn - 1);
    const minCz = clamp(Math.floor((wz - qr + half) / span), 0, gn - 1);
    const maxCz = clamp(Math.floor((wz + qr + half) / span), 0, gn - 1);

    let stamp = ++this._propQueryStamp;
    if (stamp >= 0x7ffffff0) {
      this._propSeenStamp.fill(0);
      this._propQueryStamp = 1;
      stamp = 1;
    }
    const seen = this._propSeenStamp;
    const cells = this._propGridCells;

    for (let cz = minCz; cz <= maxCz; cz++) {
      const rowOff = cz * gn;
      for (let cx = minCx; cx <= maxCx; cx++) {
        const bucket = cells[rowOff + cx];
        for (let k = 0; k < bucket.length; k++) {
          const obb = bucket[k];
          const gid = obb._gridId;
          if (seen[gid] === stamp) continue;
          seen[gid] = stamp;
          const dx = wx - obb.x;
          const dz = wz - obb.z;
          const mr = obb.boundRadius + qr;
          if (dx * dx + dz * dz <= mr * mr) {
            fn(obb);
          }
        }
      }
    }
  }

  isPointBlockedByPropOBB(wx, wz, entityRadius) {
    this._ensurePropSpatialGrid();
    const gn = this._propGridN;
    const half = this._propGridHalf || 160;
    const span = (half * 2) / gn;
    const qr = Math.max(0.1, entityRadius);
    const minCx = clamp(Math.floor((wx - qr + half) / span), 0, gn - 1);
    const maxCx = clamp(Math.floor((wx + qr + half) / span), 0, gn - 1);
    const minCz = clamp(Math.floor((wz - qr + half) / span), 0, gn - 1);
    const maxCz = clamp(Math.floor((wz + qr + half) / span), 0, gn - 1);
    const cells = this._propGridCells;
    for (let cz = minCz; cz <= maxCz; cz++) {
      const rowOff = cz * gn;
      for (let cx = minCx; cx <= maxCx; cx++) {
        const bucket = cells[rowOff + cx];
        for (let k = 0; k < bucket.length; k++) {
          const obb = bucket[k];
          const dx = wx - obb.x;
          const dz = wz - obb.z;
          const mr = obb.boundRadius + entityRadius;
          if (dx * dx + dz * dz < mr * mr && pointToOBBSignedDist2D(wx, wz, obb) < entityRadius) {
            return true;
          }
        }
      }
    }
    return false;
  }

  _allocBuffers(totalCells) {
    this.cellHeight = new Float32Array(totalCells);
    this.terrainBlocked = new Uint8Array(totalCells);
    this.terrainCost = new Float32Array(totalCells);
    this.obstacleBlocked = new Uint8Array(totalCells);
    this.walkSurfaceCell = new Uint8Array(totalCells);
    this._gScore = new Float32Array(totalCells);
    this._fScore = new Float32Array(totalCells);
    this._parent = new Int32Array(totalCells);
    this._closedStamp = new Uint32Array(totalCells);
    this._openStamp = new Uint32Array(totalCells);
    this._heap = new Int32Array(totalCells + 4);
  }

  worldToCellX(wx) {
    return clamp(Math.floor((wx + this.worldHalf) / this.cellSize), 0, this.gridN - 1);
  }

  worldToCellZ(wz) {
    return clamp(Math.floor((wz + this.worldHalf) / this.cellSize), 0, this.gridN - 1);
  }

  cellCenterX(cx) {
    return -this.worldHalf + (cx + 0.5) * this.cellSize;
  }

  cellCenterZ(cz) {
    return -this.worldHalf + (cz + 0.5) * this.cellSize;
  }

  _computeObstacleSignature() {
    const w = this.world;
    let sig = `${w.props.length}|`;
    for (let i = 0; i < w.buildings.length; i++) {
      const b = w.buildings[i];
      if (b.hp > 0) {
        sig += `b${b.id}:${Math.round(b.x * 2)},${Math.round(b.z * 2)},${Math.round((b.yaw || 0) * 20)},${Math.round(b.radius * 2)};`;
      }
    }
    for (let i = 0; i < w.mines.length; i++) {
      const m = w.mines[i];
      if (m.amount > 0) {
        sig += `m${m.id};`;
      }
    }
    return sig;
  }

  ensureGrid() {
    const w = this.world;
    const half = w.worldHalf || 160;
    const n = Math.max(16, Math.round((2 * half) / this.cellSize));
    const minSlope = clamp(PHYSICS_PARAMS.p_minslope ?? 0.7, 0.35, 0.95);

    const terrainChanged =
      n !== this.gridN ||
      half !== this.worldHalf ||
      this._terrainMapRef !== w.mapDef ||
      this._terrainFnRef !== w.mapDef?.heightFn ||
      this._terrainMinSlope !== minSlope;

    if (terrainChanged) {
      this.gridN = n;
      this.worldHalf = half;
      this._terrainMapRef = w.mapDef;
      this._terrainFnRef = w.mapDef?.heightFn;
      this._terrainMinSlope = minSlope;
      this._allocBuffers(n * n);
      this._rebuildTerrainGrid();
      this._obstacleSig = '';
    }

    const sig = this._computeObstacleSignature();
    if (sig !== this._obstacleSig) {
      this._obstacleSig = sig;
      this._rebuildObstacleGrid();
      this.version += 1;
    }
  }

  _stampWalkSurfaceCorridors() {
    const w = this.world;
    const surfaces = w.mapDef?.walkSurfaces;
    if (!Array.isArray(surfaces) || surfaces.length === 0) return;
    const n = this.gridN;

    for (let s = 0; s < surfaces.length; s++) {
      const ws = surfaces[s];
      const sc = Math.max(0.2, Number(ws.scale) || 1.0);
      const yaw = Number(ws.yaw) || 0;
      const cosY = Math.cos(yaw);
      const sinY = Math.sin(yaw);

      if (ws.kind === 'rope_bridge02' || ws.kind === 'stone_bridge' || ws.kind === 'moss_bridge') {
        const halfSpan = ws.kind === 'stone_bridge' ? 13.0 : 20.0;
        // Stamp centerline cells along the entire bridge deck + entry aprons so A* routes cleanly across the bridge!
        for (let lz = -halfSpan; lz <= halfSpan; lz += 1.0) {
          const wx = ws.x + sc * (lz * sinY);
          const wz = ws.z + sc * (lz * cosY);
          const cx = this.worldToCellX(wx);
          const cz = this.worldToCellZ(wz);
          if (cx <= 0 || cz <= 0 || cx >= n - 1 || cz >= n - 1) continue;
          const idx = cz * n + cx;
          this.cellHeight[idx] = w.heightAt(wx, wz);
          this.terrainBlocked[idx] = 0;
          this.terrainCost[idx] = 0.82;
          this.walkSurfaceCell[idx] = 1;
        }
      } else if (ws.kind === 'stairs') {
        for (let lx = -16.2; lx <= 12.6; lx += 1.0) {
          for (let lz = -2.2; lz <= 2.2; lz += 1.4) {
            const wx = ws.x + sc * (lx * cosY + lz * sinY);
            const wz = ws.z + sc * (-lx * sinY + lz * cosY);
            const cx = this.worldToCellX(wx);
            const cz = this.worldToCellZ(wz);
            if (cx <= 0 || cz <= 0 || cx >= n - 1 || cz >= n - 1) continue;
            const idx = cz * n + cx;
            this.cellHeight[idx] = w.heightAt(wx, wz);
            this.terrainBlocked[idx] = 0;
            this.terrainCost[idx] = 0.88;
            this.walkSurfaceCell[idx] = 2;
          }
        }
      }
    }
  }

  _rebuildTerrainGrid() {
    const w = this.world;
    const n = this.gridN;
    const hasWater = Boolean(w.mapDef?.hasWater);
    const waterMin = (w.mapDef?.waterLevel ?? -2.15) - 6.5;
    this.walkSurfaceCell.fill(0);

    for (let cz = 0; cz < n; cz++) {
      const wz = this.cellCenterZ(cz);
      for (let cx = 0; cx < n; cx++) {
        const wx = this.cellCenterX(cx);
        const idx = cz * n + cx;
        const info = getTerrainSlopeInfo(w, wx, wz, 1.0);
        this.cellHeight[idx] = info.h;
        const border = cx === 0 || cz === 0 || cx === n - 1 || cz === n - 1;
        const drowned = !info.onWalkSurface && hasWater && info.h < waterMin;
        if (border || drowned || !info.walkable) {
          this.terrainBlocked[idx] = 1;
          this.terrainCost[idx] = 999;
        } else {
          this.terrainBlocked[idx] = 0;
          if (info.onWalkSurface) {
            this.terrainCost[idx] = 0.85;
            this.walkSurfaceCell[idx] = 1;
          } else {
            // Prefer gentle valley roads & bridges over steeper hillsides
            this.terrainCost[idx] = 1.0 + info.grad * 0.65;
          }
        }
      }
    }

    this._stampWalkSurfaceCorridors();
  }

  _stampOBB(obb, pad = 0.52) {
    if (!obb) return;
    const n = this.gridN;
    const bound = obb.boundRadius + pad;
    const minCx = clamp(Math.floor((obb.x - bound + this.worldHalf) / this.cellSize), 0, n - 1);
    const maxCx = clamp(Math.floor((obb.x + bound + this.worldHalf) / this.cellSize), 0, n - 1);
    const minCz = clamp(Math.floor((obb.z - bound + this.worldHalf) / this.cellSize), 0, n - 1);
    const maxCz = clamp(Math.floor((obb.z + bound + this.worldHalf) / this.cellSize), 0, n - 1);

    for (let cz = minCz; cz <= maxCz; cz++) {
      const wz = this.cellCenterZ(cz);
      for (let cx = minCx; cx <= maxCx; cx++) {
        const idx = cz * n + cx;
        if (this.walkSurfaceCell[idx] !== 0) continue;
        const wx = this.cellCenterX(cx);
        if (pointToOBBSignedDist2D(wx, wz, obb) <= pad) {
          this.obstacleBlocked[idx] = 1;
        }
      }
    }
  }

  _rebuildObstacleGrid() {
    this.obstacleBlocked.fill(0);
    const w = this.world;

    for (let i = 0; i < w.buildings.length; i++) {
      const b = w.buildings[i];
      if (b.hp <= 0) continue;
      const by = b.y || 0;
      const parts = getBuildingOBBs(b);
      for (let p = 0; p < parts.length; p++) {
        if (parts[p].minY - by > 2.3) continue;
        this._stampOBB(parts[p], 0.55);
      }
    }
    for (let i = 0; i < w.mines.length; i++) {
      const m = w.mines[i];
      if (m.amount <= 0) continue;
      const parts = getMineOBBs(m);
      for (let p = 0; p < parts.length; p++) {
        this._stampOBB(parts[p], 0.50);
      }
    }
    for (let i = 0; i < w.props.length; i++) {
      const pr = w.props[i];
      const obbs = getPropOBBs(pr, false);
      for (let pi = 0; pi < obbs.length; pi++) {
        const obb = obbs[pi];
        if (!obb) continue;
        // Stamp solid tree trunks, rocks, fences, and ruins into A* obstacle cells
        if (Math.max(obb.halfX, obb.halfZ) >= 0.35) {
          const isFenceLike =
            pr.kind === 'fence' ||
            pr.kind === 'hutfence' ||
            pr.kind === 'fence_segment' ||
            pr.kind === 'stone_fence_straight' ||
            pr.kind === 'stone_fence_post';
          const pad = isFenceLike ? 0.35 : Math.max(0.25, Math.min(0.48, Math.max(obb.halfX, obb.halfZ) * 0.45));
          this._stampOBB(obb, pad);
        }
      }
    }
  }

  isCellWalkable(cx, cz) {
    if (cx < 0 || cz < 0 || cx >= this.gridN || cz >= this.gridN) return false;
    const idx = cz * this.gridN + cx;
    return this.terrainBlocked[idx] === 0 && this.obstacleBlocked[idx] === 0;
  }

  findNearestWalkablePoint(wx, wz, entityRadius = 0.9, maxSearchDist = 24) {
    if (
      isWalkableTerrain(this.world, wx, wz) &&
      !this.isPointBlockedByStatic(wx, wz, entityRadius)
    ) {
      return { x: wx, z: wz, found: true };
    }
    for (let r = 1.5; r <= maxSearchDist; r += 1.5) {
      const steps = Math.max(8, Math.round((Math.PI * 2 * r) / 2.0));
      for (let i = 0; i < steps; i++) {
        const ang = (i / steps) * Math.PI * 2;
        const tx = wx + Math.cos(ang) * r;
        const tz = wz + Math.sin(ang) * r;
        if (
          isWalkableTerrain(this.world, tx, tz) &&
          !this.isPointBlockedByStatic(tx, tz, entityRadius)
        ) {
          return { x: tx, z: tz, found: true };
        }
      }
    }
    return { x: wx, z: wz, found: false };
  }

  _findNearestWalkableCell(cx, cz, maxRing = 7) {
    if (this.isCellWalkable(cx, cz)) return cz * this.gridN + cx;
    let bestIdx = -1;
    let bestD2 = Infinity;
    for (let ring = 1; ring <= maxRing; ring++) {
      for (let dz = -ring; dz <= ring; dz++) {
        for (let dx = -ring; dx <= ring; dx++) {
          if (Math.abs(dx) !== ring && Math.abs(dz) !== ring) continue;
          const nx = cx + dx;
          const nz = cz + dz;
          if (!this.isCellWalkable(nx, nz)) continue;
          const d2 = dx * dx + dz * dz;
          if (d2 < bestD2) {
            bestD2 = d2;
            bestIdx = nz * this.gridN + nx;
          }
        }
      }
      if (bestIdx >= 0) return bestIdx;
    }
    return -1;
  }

  isPointBlockedByStatic(wx, wz, entityRadius = 0.85) {
    const w = this.world;
    const half = w.worldHalf || 160;
    if (wx < -half + 3.5 || wx > half - 3.5 || wz < -half + 3.5 || wz > half - 3.5) {
      return true;
    }
    for (let i = 0; i < w.buildings.length; i++) {
      const b = w.buildings[i];
      if (b.hp <= 0) continue;
      const parts = getBuildingOBBs(b);
      const env = parts.envelope || parts[0];
      const dx = wx - env.x;
      const dz = wz - env.z;
      const mr = env.boundRadius + entityRadius + 4.0;
      if (dx * dx + dz * dz >= mr * mr) continue;
      for (let p = 0; p < parts.length; p++) {
        if (pointToOBBSignedDist2D(wx, wz, parts[p]) < entityRadius) {
          return true;
        }
      }
    }
    for (let i = 0; i < w.mines.length; i++) {
      const m = w.mines[i];
      if (m.amount <= 0) continue;
      const parts = getMineOBBs(m);
      const env = parts.envelope || parts[0];
      const dx = wx - env.x;
      const dz = wz - env.z;
      const mr = env.boundRadius + entityRadius + 2.5;
      if (dx * dx + dz * dz >= mr * mr) continue;
      for (let p = 0; p < parts.length; p++) {
        if (pointToOBBSignedDist2D(wx, wz, parts[p]) < entityRadius) {
          return true;
        }
      }
    }
    if (this.isPointBlockedByPropOBB(wx, wz, entityRadius)) {
      return true;
    }
    return false;
  }

  // Checks if straight line from (ax, az) toward (bx, bz) stopping at stopDist from (bx, bz)
  // is completely clear of steep mountain inclines, cliffs, river gorges, buildings, mines & solid props.
  hasDirectWalkableLine(ax, az, bx, bz, entityRadius = 0.85, stopDist = 0) {
    const w = this.world;
    const dx = bx - ax;
    const dz = bz - az;
    const totalD = Math.hypot(dx, dz);
    const travelD = Math.max(0, totalD - Math.max(0, stopDist));
    if (travelD <= 0.05) return true;

    const maxSlopeGrad = getMaxWalkableSlopeGrad();
    const steps = Math.max(1, Math.ceil(travelD / 1.15));
    let prevH = w.heightAt(ax, az);
    let prevOnSurf = Boolean(w.mapDef?.sampleWalkSurfaceFn?.(ax, az)?.onSurface);

    for (let s = 1; s <= steps; s++) {
      const t = (s / steps) * (travelD / totalD);
      const px = ax + dx * t;
      const pz = az + dz * t;
      if (!isWalkableTerrain(w, px, pz)) return false;
      const curH = w.heightAt(px, pz);
      const ws = w.mapDef?.sampleWalkSurfaceFn ? w.mapDef.sampleWalkSurfaceFn(px, pz) : null;
      const curOnSurf = Boolean(ws?.onSurface);
      // Do not string-pull diagonally off the side of a high bridge into a river gorge!
      if (
        (ws?.kind === 'rope_bridge02' || ws?.kind === 'stone_bridge' || ws?.kind === 'moss_bridge') &&
        Math.abs(ws.lx) > (ws.halfWidLocal ? ws.halfWidLocal * 0.85 : 1.55)
      ) {
        return false;
      }
      const segD = travelD / steps;
      const maxGradHere = prevOnSurf || curOnSurf ? Math.max(maxSlopeGrad * 1.18, 1.15) : maxSlopeGrad * 1.05;
      if (Math.abs(curH - prevH) / Math.max(0.2, segD) > maxGradHere) {
        return false;
      }
      if (this.isPointBlockedByStatic(px, pz, entityRadius * 0.90)) {
        return false;
      }
      prevH = curH;
      prevOnSurf = curOnSurf;
    }
    return true;
  }

  // 8-Way Octile A* Pathfinding with LOS String-Pulling Smoothing
  findPath(startX, startZ, goalX, goalZ, stopDistOrOpts = 0, entityRadiusArg = 0.88) {
    let stopDist = 0;
    let entityRadius = entityRadiusArg;
    if (stopDistOrOpts && typeof stopDistOrOpts === 'object') {
      stopDist = Number(stopDistOrOpts.stopDist) || 0;
      if (typeof stopDistOrOpts.entityRadius === 'number') {
        entityRadius = stopDistOrOpts.entityRadius;
      }
    } else {
      stopDist = Number(stopDistOrOpts) || 0;
    }
    this.ensureGrid();
    const n = this.gridN;
    const maxSlopeGrad = getMaxWalkableSlopeGrad();

    const startCx = this.worldToCellX(startX);
    const startCz = this.worldToCellZ(startZ);
    const startIdx = this._findNearestWalkableCell(startCx, startCz, 8);
    if (startIdx < 0) {
      return { waypoints: [], partial: true };
    }

    const goalCx = this.worldToCellX(goalX);
    const goalCz = this.worldToCellZ(goalZ);
    const searchRing = Math.max(5, Math.ceil((stopDist + 7) / this.cellSize));
    const goalIdx = this._findNearestWalkableCell(goalCx, goalCz, searchRing);
    const goalStopSq = Math.max(stopDist, this.cellSize * 0.72) ** 2;

    this._stamp += 1;
    if (this._stamp >= 0x7ffffff0) {
      this._closedStamp.fill(0);
      this._openStamp.fill(0);
      this._stamp = 1;
    }
    const stamp = this._stamp;

    const gScore = this._gScore;
    const fScore = this._fScore;
    const parent = this._parent;
    const closedStamp = this._closedStamp;
    const openStamp = this._openStamp;
    const heap = this._heap;
    let heapLen = 0;

    const heapPush = (nodeIdx) => {
      heapLen += 1;
      let i = heapLen;
      heap[i] = nodeIdx;
      const nf = fScore[nodeIdx];
      while (i > 1) {
        const p = i >> 1;
        const pNode = heap[p];
        if (fScore[pNode] <= nf) break;
        heap[i] = pNode;
        i = p;
      }
      heap[i] = nodeIdx;
    };

    const heapPop = () => {
      const top = heap[1];
      const last = heap[heapLen];
      heapLen -= 1;
      if (heapLen > 0) {
        let i = 1;
        const lf = fScore[last];
        while ((i << 1) <= heapLen) {
          let child = i << 1;
          if (child + 1 <= heapLen && fScore[heap[child + 1]] < fScore[heap[child]]) {
            child += 1;
          }
          if (lf <= fScore[heap[child]]) break;
          heap[i] = heap[child];
          i = child;
        }
        heap[i] = last;
      }
      return top;
    };

    const targetCx = goalIdx >= 0 ? goalIdx % n : goalCx;
    const targetCz = goalIdx >= 0 ? (goalIdx / n) | 0 : goalCz;

    const heuristic = (cx, cz) => {
      const adx = Math.abs(cx - targetCx);
      const adz = Math.abs(cz - targetCz);
      return adx > adz
        ? (adx - adz) + adz * Math.SQRT2
        : (adz - adx) + adx * Math.SQRT2;
    };

    gScore[startIdx] = 0;
    fScore[startIdx] = heuristic(startIdx % n, (startIdx / n) | 0);
    parent[startIdx] = -1;
    openStamp[startIdx] = stamp;
    heapPush(startIdx);

    let reachedIdx = -1;
    let bestFallbackIdx = startIdx;
    let bestFallbackH = fScore[startIdx];
    let expanded = 0;
    const maxExpanded = n > 110 ? 12000 : 7200;

    while (heapLen > 0 && expanded < maxExpanded) {
      const cur = heapPop();
      if (closedStamp[cur] === stamp) continue;
      closedStamp[cur] = stamp;
      expanded += 1;

      const cx = cur % n;
      const cz = (cur / n) | 0;
      const wx = this.cellCenterX(cx);
      const wz = this.cellCenterZ(cz);

      const dGoalSq = (wx - goalX) * (wx - goalX) + (wz - goalZ) * (wz - goalZ);
      if (cur === goalIdx || (stopDist > 0.5 && dGoalSq <= goalStopSq)) {
        reachedIdx = cur;
        break;
      }

      const hRem = heuristic(cx, cz);
      if (hRem < bestFallbackH) {
        bestFallbackH = hRem;
        bestFallbackIdx = cur;
      }

      const curH = this.cellHeight[cur];
      const curG = gScore[cur];
      const curSurf = this.walkSurfaceCell[cur] !== 0;

      for (let d = 0; d < 8; d++) {
        const step = DIRS_8[d];
        const nx = cx + step[0];
        const nz = cz + step[1];
        if (!this.isCellWalkable(nx, nz)) continue;

        const nIdx = nz * n + nx;
        const nextSurf = this.walkSurfaceCell[nIdx] !== 0;

        // Prevent diagonal corner-cutting across buildings, mines, or mountain ridges
        // (relaxed only between two stamped walkable bridge/stair corridor cells)
        if (step[0] !== 0 && step[1] !== 0 && !(curSurf && nextSurf)) {
          if (!this.isCellWalkable(cx + step[0], cz) || !this.isCellWalkable(cx, cz + step[1])) {
            continue;
          }
        }

        if (closedStamp[nIdx] === stamp) continue;

        const nextH = this.cellHeight[nIdx];
        const worldStepDist = step[2] * this.cellSize;
        const grade = Math.abs(nextH - curH) / worldStepDist;
        const allowedGrade = curSurf || nextSurf ? Math.max(maxSlopeGrad * 1.25, 1.25) : maxSlopeGrad * 1.05;
        if (grade > allowedGrade) continue;

        // Disallow jumping across a narrow cliff peak between non-surface cell centers
        if (!curSurf && !nextSurf && grade > maxSlopeGrad * 0.72) {
          const midX = (wx + this.cellCenterX(nx)) * 0.5;
          const midZ = (wz + this.cellCenterZ(nz)) * 0.5;
          if (!isWalkableTerrain(this.world, midX, midZ)) continue;
        }

        const uphillExtra = nextH > curH ? ((nextH - curH) / worldStepDist) * 0.45 : 0;
        const stepCost = step[2] * (this.terrainCost[nIdx] + uphillExtra);
        const tentG = curG + stepCost;

        if (openStamp[nIdx] !== stamp || tentG < gScore[nIdx]) {
          gScore[nIdx] = tentG;
          fScore[nIdx] = tentG + heuristic(nx, nz) * 1.05;
          parent[nIdx] = cur;
          openStamp[nIdx] = stamp;
          heapPush(nIdx);
        }
      }
    }

    const partial = reachedIdx < 0;
    let trace = reachedIdx >= 0 ? reachedIdx : bestFallbackIdx;
    const rawPts = [];
    let guard = 0;
    while (trace >= 0 && guard < 3072) {
      const tx = this.cellCenterX(trace % n);
      const tz = this.cellCenterZ((trace / n) | 0);
      rawPts.push({ x: tx, z: tz });
      trace = parent[trace];
      guard += 1;
    }
    rawPts.reverse();

    // Snap any bridge-corridor waypoints onto the exact bridge centerline so units walk dead-center across bridges!
    const snapSurfFn = this.world.mapDef?.sampleWalkSurfaceFn;
    if (snapSurfFn) {
      for (let i = 0; i < rawPts.length; i++) {
        const ws = snapSurfFn(rawPts[i].x, rawPts[i].z);
        if (ws && ws.kind === 'rope_bridge02' && ws.surf && Math.abs(ws.lz) <= 18.2) {
          const ps = ws.surf;
          rawPts[i].x = ps.x + ps.scale * (ws.lz * ps.sinYaw);
          rawPts[i].z = ps.z + ps.scale * (ws.lz * ps.cosYaw);
        }
      }
    }

    if (
      !partial &&
      stopDist <= 0.6 &&
      isWalkableTerrain(this.world, goalX, goalZ) &&
      !this.isPointBlockedByStatic(goalX, goalZ, entityRadius * 0.85)
    ) {
      rawPts.push({ x: goalX, z: goalZ });
    } else if (!partial && stopDist > 0.6) {
      rawPts.push({ x: goalX, z: goalZ });
    }

    if (rawPts.length <= 1) {
      return { waypoints: rawPts, partial };
    }

    // String-pulling Line-of-Sight funnel smoothing
    const smoothed = [];
    let anchorX = startX;
    let anchorZ = startZ;
    let idx = 0;
    while (idx < rawPts.length) {
      let furthest = idx;
      for (let probe = rawPts.length - 1; probe > idx; probe--) {
        const isFinalGoal = !partial && probe === rawPts.length - 1 && stopDist > 0.5;
        const segStop = isFinalGoal ? stopDist : 0;
        if (
          this.hasDirectWalkableLine(
            anchorX,
            anchorZ,
            rawPts[probe].x,
            rawPts[probe].z,
            entityRadius * 0.82,
            segStop
          )
        ) {
          furthest = probe;
          break;
        }
      }
      const chosen = rawPts[furthest];
      smoothed.push(chosen);
      anchorX = chosen.x;
      anchorZ = chosen.z;
      idx = furthest + 1;
    }

    return { waypoints: smoothed, partial };
  }

  // Continuous Substepped Movement + Mountain Incline Slide + 3D OBB & Hitbox Collision Slide
  moveEntity(ent, moveDx, moveDz, opts = null) {
    if (!ent || (ent.blocking && !opts?.allowBlockingSlide)) return false;
    const totalStep = Math.hypot(moveDx, moveDz);
    if (totalStep <= 1e-6) return false;

    const w = this.world;
    const half = w.worldHalf || 160;
    const maxSlopeGrad = getMaxWalkableSlopeGrad();
    const maxStepUp = (PHYSICS_PARAMS.p_stepheight ?? 1.0) + 0.55;
    const entRad = ent.radius || 0.85;
    const surfSampler = w.mapDef?.sampleWalkSurfaceFn || null;

    const subSteps = Math.max(1, Math.ceil(totalStep / 0.85));
    const stepX = moveDx / subSteps;
    const stepZ = moveDz / subSteps;
    let movedAny = false;

    for (let s = 0; s < subSteps; s++) {
      const cx = ent.x;
      const cz = ent.z;
      const curEntY = Number.isFinite(ent.y) ? ent.y : null;
      const curH = w.heightAt(cx, cz, curEntY);
      const curSurf = surfSampler ? surfSampler(cx, cz, null, curEntY) : null;

      // Official Silverback64 World_GetBounds: downloaded .s2z maps enforce a 10-cell (1000 SB = 50.0m) playable border
      // when crossing outward from inside the playable box, without teleporting units spawned on outer platforms
      // (e.g. duel_garden_beta11 spawn platforms at x = -120.39).
      const edgeMargin =
        w.drxRemoteActive && !w.isNativeDemo && w.mapDef?.isDrxDownloaded && half >= 120
          ? 50.0
          : 4.0;
      const minB = -half + edgeMargin;
      const maxB = half - edgeMargin;
      const hardPad = Math.max(0.85, entRad);
      const rawNx = cx + stepX;
      const rawNz = cz + stepZ;
      let nx = clamp(rawNx, -half + hardPad, half - hardPad);
      let nz = clamp(rawNz, -half + hardPad, half - hardPad);
      if (edgeMargin > 10.0) {
        if (cx >= minB - 0.02 && nx < minB) nx = minB;
        else if (cx <= maxB + 0.02 && nx > maxB) nx = maxB;
        if (cz >= minB - 0.02 && nz < minB) nz = minB;
        else if (cz <= maxB + 0.02 && nz > maxB) nz = maxB;
        if (rawNx !== nx) {
          ent.airVx = 0;
          ent._drxVx = 0;
          ent.leapVx = 0;
        }
        if (rawNz !== nz) {
          ent.airVz = 0;
          ent._drxVz = 0;
          ent.leapVz = 0;
        }
      } else {
        nx = clamp(rawNx, minB, maxB);
        nz = clamp(rawNz, minB, maxB);
      }

      // Keep crossing units inside rope bridge side-ropes while above deep river water so nobody slips off the plank edge!
      if (curSurf && curSurf.kind === 'rope_bridge02' && curSurf.surf && Math.abs(curSurf.lz) < 16.8) {
        const ps = curSurf.surf;
        const dxL = (nx - ps.x) / ps.scale;
        const dzL = (nz - ps.z) / ps.scale;
        const lx = dxL * ps.cosYaw - dzL * ps.sinYaw;
        const lz = dxL * ps.sinYaw + dzL * ps.cosYaw;
        if (Math.abs(lz) < 17.2 && Math.abs(lx) > 1.55) {
          const clampedLx = clamp(lx, -1.55, 1.55);
          nx = ps.x + ps.scale * (clampedLx * ps.cosYaw + lz * ps.sinYaw);
          nz = ps.z + ps.scale * (-clampedLx * ps.sinYaw + lz * ps.cosYaw);
        }
      }

      // 1. Steep Mountain Incline & Cliff Step-Up Prevention (Phys_SlideMove contour projection)
      const trySlopeMove = (candX, candZ) => {
        const segDist = Math.hypot(candX - cx, candZ - cz);
        if (segDist <= 1e-5) return { ok: false, x: cx, z: cz };
        const nextH = w.heightAt(candX, candZ, curEntY);
        const dh = nextH - curH;
        const dstSurf = surfSampler ? surfSampler(candX, candZ, null, curEntY) : null;
        const onAnyWalkSurf = Boolean(curSurf?.onSurface || dstSurf?.onSurface);
        const onLadderSurf = Boolean(curSurf?.isLadder || dstSurf?.isLadder);

        // Airborne units flying cleanly above steep ridges (or sliding along a Phys_Slide projected tangent)
        // are not blocked by ground slope below, while still enforcing all solid building/prop/blocker colliders!
        if (
          ent.onGround === false &&
          curEntY !== null &&
          (curEntY > nextH + 0.35 || (opts?.allowPhysSlide && curEntY >= nextH - 0.35))
        ) {
          return { ok: true, x: candX, z: candZ };
        }

        if (
          !onAnyWalkSurf &&
          w.mapDef?.hasWater &&
          nextH < (w.mapDef.waterLevel ?? -2.15) - 6.5 &&
          nextH < curH
        ) {
          return { ok: false, x: cx, z: cz };
        }

        // Prevent snapping onto high bridge sides or sheer vertical ledges from below
        const refY = ent.onGround === false ? Math.max(curH, ent.y ?? curH) : curH;
        const stepLimit = onAnyWalkSurf ? maxStepUp + 0.65 : maxStepUp;
        if (!onLadderSurf && nextH - refY > stepLimit && dh / segDist > maxSlopeGrad * 1.15) {
          return { ok: false, x: cx, z: cz };
        }

        if (onLadderSurf) {
          if (nextH - refY > 2.2) {
            return { ok: false, x: cx, z: cz };
          }
          return { ok: true, x: candX, z: candZ };
        }
        if (dstSurf?.onSurface) {
          // If a sheer raw terrain cliff pokes above a flat walkable prop/platform (e.g. spawn deck embedded into hillside),
          // the winning surface is raw terrain — fall through to the steep terrain slope check instead of climbing the cliff!
          const rawDstH =
            typeof w.mapDef?.rawTerrainHeightFn === 'function'
              ? w.mapDef.rawTerrainHeightFn(candX, candZ)
              : -1e9;
          const terrainPokesThrough = rawDstH >= nextH - 0.03 && rawDstH > curH + 0.03;
          if (!terrainPokesThrough) {
            // Walkable stairs, bridges, and flat rock slabs allow full step traversal up to 1.25 grade
            if (dh > 0.06 && dh / segDist > 1.35 && nextH - refY > 1.15) {
              return { ok: false, x: cx, z: cz };
            }
            return { ok: true, x: candX, z: candZ };
          }
        }
        if (curSurf?.onSurface && dh <= 0.02) {
          // Stepping horizontally or downhill off a walkable platform/bridge onto terrain is allowed;
          // stepping UPHILL off a platform onto raw terrain must pass the terrain slope check below!
          return { ok: true, x: candX, z: candZ };
        }

        const dstInfo = getTerrainSlopeInfo(w, candX, candZ, 0.95, curEntY);
        const midInfo = getTerrainSlopeInfo(w, (cx + candX) * 0.5, (cz + candZ) * 0.5, 0.95, curEntY);
        const movingUphill =
          dh > 0.015 ||
          (candX - cx) * dstInfo.gx + (candZ - cz) * dstInfo.gz > 0.01;

        if (
          (!dstInfo.walkable && movingUphill) ||
          (!midInfo.walkable && dh > 0.02) ||
          (dh > 0.04 && dh / segDist > maxSlopeGrad * 1.03)
        ) {
          return { ok: false, x: cx, z: cz, info: dstInfo.grad >= midInfo.grad ? dstInfo : midInfo };
        }
        return { ok: true, x: candX, z: candZ };
      };

      let slopeRes = trySlopeMove(nx, nz);
      if (!slopeRes.ok) {
        const info = slopeRes.info || getTerrainSlopeInfo(w, nx, nz, 0.95);
        if (info.grad > 1e-4) {
          const tx = -info.gz / info.grad;
          const tz = info.gx / info.grad;
          const proj = (nx - cx) * tx + (nz - cz) * tz;
          if (Math.abs(proj) > 1e-4) {
            const slideX = clamp(cx + tx * proj, -half + 4, half - 4);
            const slideZ = clamp(cz + tz * proj, -half + 4, half - 4);
            const slideRes = trySlopeMove(slideX, slideZ);
            if (slideRes.ok) {
              slopeRes = slideRes;
            }
          }
        }
      }

      if (!slopeRes.ok) {
        break;
      }
      nx = slopeRes.x;
      nz = slopeRes.z;

      // 2. Solid 3D OBB & Hitbox Collision Slide against Buildings, Mines, Solid Props, Living NPCs & Living Units
      const entMinY = ent.y ?? curH;
      const entMaxY = entMinY + 2.1;

      const pushOutOBB = (obb) => {
        if (!obb) return;
        if (entMaxY < obb.minY + 0.1 || entMinY > obb.maxY - 0.1) return;
        const pushed = resolveCircleOBB2D(nx, nz, entRad, obb);
        if (pushed) {
          nx = pushed.x;
          nz = pushed.z;
        }
      };

      const pushOutEntity = (other) => {
        if (other.inCommanderSeat) return;
        const dx0 = nx - other.x;
        const dz0 = nz - other.z;
        if (dx0 * dx0 + dz0 * dz0 > 20.0) return;
        const oy = other.y ?? w.heightAt(other.x, other.z);
        if (Math.abs(oy - entMinY) > 2.6) return;
        const hb = getUnitHitbox3D(other);
        if (hb) {
          const pushed = resolveCircleOBB2D(nx, nz, entRad, hb);
          if (pushed) {
            nx = pushed.x;
            nz = pushed.z;
          }
        }
        if (!hb || other.npcType || other.isNPC) {
          const orad = other.radius || 0.85;
          const dx = nx - other.x;
          const dz = nz - other.z;
          const minD = entRad + orad;
          const dSq = dx * dx + dz * dz;
          if (dSq < minD * minD) {
            const d = Math.sqrt(dSq) || 0.001;
            nx = other.x + (dx / d) * minD;
            nz = other.z + (dz / d) * minD;
          }
        }
      };

      for (let pass = 0; pass < 2; pass++) {
        for (let i = 0; i < w.buildings.length; i++) {
          const b = w.buildings[i];
          if (b.hp <= 0) continue;
          const parts = getBuildingOBBs(b);
          const env = parts.envelope || parts[0];
          const dxB = nx - env.x;
          const dzB = nz - env.z;
          const maxB = env.boundRadius + entRad + 4.0;
          if (dxB * dxB + dzB * dzB >= maxB * maxB) continue;
          for (let p = 0; p < parts.length; p++) {
            pushOutOBB(parts[p]);
          }
        }
        for (let i = 0; i < w.mines.length; i++) {
          const m = w.mines[i];
          if (m.amount <= 0) continue;
          const parts = getMineOBBs(m);
          const env = parts.envelope || parts[0];
          const dxM = nx - env.x;
          const dzM = nz - env.z;
          const maxM = env.boundRadius + entRad + 2.5;
          if (dxM * dxM + dzM * dzM >= maxM * maxM) continue;
          for (let p = 0; p < parts.length; p++) {
            pushOutOBB(parts[p]);
          }
        }
        this.forEachNearbyPropOBB(nx, nz, entRad + 0.5, pushOutOBB);
        for (let i = 0; i < w.npcs.length; i++) {
          const npc = w.npcs[i];
          if (npc.dead || npc === ent) continue;
          pushOutEntity(npc);
        }
        for (let i = 0; i < w.units.length; i++) {
          const other = w.units[i];
          if (other.dead || other === ent) continue;
          pushOutEntity(other);
        }
      }

      const boundPad = Math.max(0.85, entRad);
      nx = clamp(nx, -half + boundPad, half - boundPad);
      nz = clamp(nz, -half + boundPad, half - boundPad);

      // Verify obstacle push-out did not shove the entity uphill onto an impassable mountain cliff
      const postH = w.heightAt(nx, nz, curEntY);
      const postSurf = surfSampler ? surfSampler(nx, nz, null, curEntY) : null;
      const flyingClear =
        ent.onGround === false &&
        curEntY !== null &&
        (curEntY > postH + 0.35 || (opts?.allowPhysSlide && curEntY >= postH - 0.35));
      if (!flyingClear && !postSurf?.onSurface && postH - curH > 0.06) {
        const postInfo = getTerrainSlopeInfo(w, nx, nz, 0.95);
        const postDist = Math.hypot(nx - cx, nz - cz);
        if (
          !postInfo.walkable ||
          (postDist > 0.02 && (postH - curH) / postDist > maxSlopeGrad * 1.08)
        ) {
          break;
        }
      }

      if (Math.hypot(nx - cx, nz - cz) > 1e-5) {
        ent.x = nx;
        ent.z = nz;
        movedAny = true;
      }
    }

    return movedAny;
  }

  // Smart Waypoint Navigation + Local Dynamic Unit/NPC Avoidance + Multi-Angle Unstick Recovery
  steerEntity(u, tx, tz, stopDist, dt) {
    if (u.blocking) {
      u.sprinting = false;
      u.isMoving = false;
      u.moveDirX = 0;
      u.moveDirZ = 0;
      return false;
    }

    const dxGoal = tx - u.x;
    const dzGoal = tz - u.z;
    const dGoal = Math.hypot(dxGoal, dzGoal);
    if (dGoal <= stopDist) {
      u.yaw = Math.atan2(dxGoal, dzGoal);
      u.moveDirX = 0;
      u.moveDirZ = 0;
      return true;
    }

    this.ensureGrid();
    const entRad = u.radius || 0.85;
    let aimX = tx;
    let aimZ = tz;

    if (!u._nav) {
      u._nav = {
        goalX: NaN,
        goalZ: NaN,
        version: -1,
        repathTimer: 0,
        stuckTimer: 0,
        unstickSign: (u.id || 1) % 2 === 0 ? 1 : -1,
        lastX: u.x,
        lastZ: u.z,
        waypoints: null,
        wpIdx: 0,
        partial: false,
      };
    }
    const ns = u._nav;
    const movedSinceLast = Math.hypot(u.x - ns.lastX, u.z - ns.lastZ);
    ns.lastX = u.x;
    ns.lastZ = u.z;
    if (movedSinceLast < Math.max(0.015, u.speed * dt * 0.16)) {
      ns.stuckTimer += dt;
    } else {
      ns.stuckTimer = Math.max(0, ns.stuckTimer - dt * 2.0);
    }

    const canGoDirect =
      ns.stuckTimer < 0.25 &&
      dGoal <= 18 &&
      this.hasDirectWalkableLine(u.x, u.z, tx, tz, entRad * 0.88, stopDist);

    if (canGoDirect) {
      ns.waypoints = null;
    } else {
      ns.repathTimer -= dt;
      const goalShift = Math.hypot(tx - ns.goalX, tz - ns.goalZ);
      const needsRepath =
        !ns.waypoints ||
        ns.version !== this.version ||
        goalShift > 2.4 ||
        ns.repathTimer <= 0 ||
        ns.stuckTimer > 0.45;

      if (needsRepath) {
        const res = this.findPath(u.x, u.z, tx, tz, stopDist, entRad);
        ns.waypoints = res.waypoints;
        ns.wpIdx = 0;
        ns.partial = res.partial;
        ns.goalX = tx;
        ns.goalZ = tz;
        ns.version = this.version;
        ns.repathTimer = 0.75 + ((u.id || 1) % 5) * 0.08;
        if (ns.stuckTimer > 0.45) {
          ns.unstickSign = -ns.unstickSign;
          ns.stuckTimer = 0.15;
        }
      }

      if (ns.waypoints && ns.waypoints.length > 0) {
        while (ns.wpIdx < ns.waypoints.length - 1) {
          const wp = ns.waypoints[ns.wpIdx];
          if (dist2D(u.x, u.z, wp.x, wp.z) <= Math.max(1.75, entRad + 0.85)) {
            ns.wpIdx += 1;
          } else {
            break;
          }
        }
        const curWp = ns.waypoints[Math.min(ns.wpIdx, ns.waypoints.length - 1)];
        const dWp = dist2D(u.x, u.z, curWp.x, curWp.z);
        if (ns.partial && ns.wpIdx >= ns.waypoints.length - 1 && dWp <= Math.max(2.0, stopDist)) {
          u.yaw = Math.atan2(dxGoal, dzGoal);
          u.isMoving = false;
          u.moveDirX = 0;
          u.moveDirZ = 0;
          return true;
        }
        aimX = curWp.x;
        aimZ = curWp.z;
      }
    }

    let vx = aimX - u.x;
    let vz = aimZ - u.z;
    const vLen = Math.hypot(vx, vz) || 1;
    vx /= vLen;
    vz /= vLen;

    // Smooth tangential dynamic avoidance around nearby living Units & NPCs
    const w = this.world;
    const wsKind = w.mapDef?.sampleWalkSurfaceFn?.(u.x, u.z)?.kind;
    const onBridge = Boolean(
      wsKind === 'rope_bridge02' || wsKind === 'stone_bridge' || wsKind === 'moss_bridge'
    );
    let avoidX = 0;
    let avoidZ = 0;
    const sideSign = ns.unstickSign || ((u.id || 1) % 2 === 0 ? 1 : -1);
    const avoidScale = onBridge ? 0.35 : 1.15;

    const accumulateAvoid = (ox, oz, orad) => {
      if (Math.hypot(ox - tx, oz - tz) <= orad + 0.6 && dGoal <= stopDist + 2.8) return;
      const rx = u.x - ox;
      const rz = u.z - oz;
      const d = Math.hypot(rx, rz);
      const lookD = entRad + orad + 1.35;
      if (d > 1e-4 && d < lookD) {
        const wgt = (lookD - d) / lookD;
        const nx = rx / d;
        const nz = rz / d;
        avoidX += (nx - nz * 0.65 * sideSign) * wgt * avoidScale;
        avoidZ += (nz + nx * 0.65 * sideSign) * wgt * avoidScale;
      }
    };

    for (let i = 0; i < w.units.length; i++) {
      const other = w.units[i];
      if (!other.dead && !other.inCommanderSeat && other !== u) accumulateAvoid(other.x, other.z, other.radius);
    }
    for (let i = 0; i < w.npcs.length; i++) {
      const npc = w.npcs[i];
      if (!npc.dead && npc !== u) accumulateAvoid(npc.x, npc.z, npc.radius);
    }

    let mx = vx + avoidX;
    let mz = vz + avoidZ;
    const mLen = Math.hypot(mx, mz) || 1;
    mx /= mLen;
    mz /= mLen;

    // AI-vs-player movement speed parity: water, attacking, blockStun, ranged weapon penalty, backpedal, camo, entangled, immobilized, rabid/blessed
    let mult = 1.0;
    const headingDot = mx * Math.sin(u.yaw || 0) + mz * Math.cos(u.yaw || 0);
    if (headingDot < -0.5) {
      mult *= PHYSICS_PARAMS.p_backwardsSpeed;
    } else if (u.sprinting && u.onGround) {
      mult *= PHYSICS_PARAMS.p_sprintSpeed;
    }
    if (u.activeSwing || (u.meleeCooldown || 0) > 0.08) {
      mult *= PHYSICS_PARAMS.p_attackingSpeed;
    }
    if ((u.blockStunTimer || 0) > 0) mult *= 0.55;
    if (u.activeSlot === 2 && u.equippedWeapon) mult *= u.equippedWeapon.speedPenalty || 0.9;
    if (w.mapDef?.hasWater && (u.y || 0) < (w.mapDef.waterLevel ?? -1.5) + 0.15) {
      mult *= PHYSICS_PARAMS.p_waterspeed;
    }
    if ((u.immobilizedTimer || 0) > 0) mult *= 0.4; // Official imobilize.state & snare.state speedMult = 0.4
    else if ((u.entangledTimer || 0) > 0) mult *= 0.38;
    else if ((u.slowTimer || 0) > 0) mult *= 0.4;
    if ((u.buffSwift || 0) > 0) mult *= 2.0; // Official adrenaline.state speedMult = 2.0
    else if ((u.blessedTimer || 0) > 0) mult *= 1.35; // rabid.state has speedMult = 1.0
    if ((u.camoTimer || 0) > 0) mult *= 1.18;
    const spd = u.speed * mult;
    const stepLen = spd * dt;
    // Prevent double horizontal integration if unit is already moving via Beast leap
    const isAirLeaping = !u.onGround && ((u.leapTimer || 0) > 0 || Math.hypot(u.leapVx || 0, u.leapVz || 0) > 0.25);
    let moved = isAirLeaping ? false : this.moveEntity(u, mx * stepLen, mz * stepLen);
    // Multi-angle fan probe if primary heading got caught against a tree/fence/cliff corner!
    if (!moved && stepLen > 1e-4) {
      const angles = [0.60 * sideSign, -0.60 * sideSign, 1.18 * sideSign, -1.18 * sideSign, 1.85 * sideSign];
      for (let a = 0; a < angles.length; a++) {
        const ang = angles[a];
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);
        const rx = mx * ca - mz * sa;
        const rz = mx * sa + mz * ca;
        if (this.moveEntity(u, rx * stepLen, rz * stepLen)) {
          mx = rx;
          mz = rz;
          moved = true;
          break;
        }
      }
    }

    u.yaw = wrapAngle(Math.atan2(mx, mz));
    u.isMoving = moved;
    u.moveDirX = moved ? mx : 0;
    u.moveDirZ = moved ? mz : 0;

    return dist2D(u.x, u.z, tx, tz) <= stopDist;
  }
}
