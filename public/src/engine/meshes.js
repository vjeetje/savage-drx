// High-Detail UV-Mapped Multi-Material 3D Meshes, Newerth Foliage, Slash Ribbons & Articulated Rigs
// Vertex attributes: position (vec3), normal (vec3), color (vec3), uvMat (vec4: u, v, matLayer, partId)

import { MAT } from './textures.js';
import { valueNoise2D } from '../math.js';

class MeshBuilder {
  constructor() {
    this.positions = [];
    this.normals = [];
    this.colors = [];
    this.uvMats = [];
    this.indices = [];
  }

  addBox(cx, cy, cz, sx, sy, sz, color, mat = MAT.STONE_MASONRY, uvScale = 0.35, partId = 0.0) {
    const hx = sx * 0.5;
    const hy = sy * 0.5;
    const hz = sz * 0.5;
    const faces = [
      { n: [0, 0, 1], u: sx, v: sy, pts: [[-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz]] },
      { n: [0, 0, -1], u: sx, v: sy, pts: [[hx, -hy, -hz], [-hx, -hy, -hz], [-hx, hy, -hz], [hx, hy, -hz]] },
      { n: [1, 0, 0], u: sz, v: sy, pts: [[hx, -hy, hz], [hx, -hy, -hz], [hx, hy, -hz], [hx, hy, hz]] },
      { n: [-1, 0, 0], u: sz, v: sy, pts: [[-hx, -hy, -hz], [-hx, -hy, hz], [-hx, hy, hz], [-hx, hy, -hz]] },
      { n: [0, 1, 0], u: sx, v: sz, pts: [[-hx, hy, hz], [hx, hy, hz], [hx, hy, -hz], [-hx, hy, -hz]] },
      { n: [0, -1, 0], u: sx, v: sz, pts: [[-hx, -hy, -hz], [hx, -hy, -hz], [hx, -hy, hz], [-hx, -hy, hz]] },
    ];
    const uvQuad = [[0, 0], [1, 0], [1, 1], [0, 1]];

    for (const f of faces) {
      const base = this.positions.length / 3;
      for (let i = 0; i < 4; i++) {
        const p = f.pts[i];
        this.positions.push(cx + p[0], cy + p[1], cz + p[2]);
        this.normals.push(f.n[0], f.n[1], f.n[2]);
        this.colors.push(color[0], color[1], color[2]);
        this.uvMats.push(uvQuad[i][0] * f.u * uvScale, uvQuad[i][1] * f.v * uvScale, mat, partId);
      }
      this.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
    return this;
  }

  addCylinder(cx, cyBottom, cz, rBottom, rTop, height, segments, color, mat = MAT.STONE_MASONRY, uvScale = 0.4, partId = 0.0) {
    const y0 = cyBottom;
    const y1 = cyBottom + height;
    const slopeY = (rBottom - rTop) / (height || 1);
    const circum = Math.max(0.5, Math.PI * (rBottom + rTop));

    const ringBase = this.positions.length / 3;
    for (let i = 0; i <= segments; i++) {
      const t = i / segments;
      const a = t * Math.PI * 2;
      const c = Math.cos(a);
      const s = Math.sin(a);
      const nl = Math.hypot(c, slopeY, s) || 1;
      const nx = c / nl, ny = slopeY / nl, nz = s / nl;

      this.positions.push(cx + c * rBottom, y0, cz + s * rBottom);
      this.normals.push(nx, ny, nz);
      this.colors.push(color[0], color[1], color[2]);
      this.uvMats.push(t * circum * uvScale, 0, mat, partId);

      this.positions.push(cx + c * rTop, y1, cz + s * rTop);
      this.normals.push(nx, ny, nz);
      this.colors.push(color[0], color[1], color[2]);
      this.uvMats.push(t * circum * uvScale, height * uvScale, mat, partId);
    }

    for (let i = 0; i < segments; i++) {
      const b0 = ringBase + i * 2;
      const t0 = b0 + 1;
      const b1 = b0 + 2;
      const t1 = b0 + 3;
      this.indices.push(b0, t1, b1, b0, t0, t1);
    }

    if (rTop > 0.01) {
      const centerIdx = this.positions.length / 3;
      this.positions.push(cx, y1, cz);
      this.normals.push(0, 1, 0);
      this.colors.push(color[0], color[1], color[2]);
      this.uvMats.push(0.5, 0.5, mat, partId);
      for (let i = 0; i <= segments; i++) {
        const a = (i / segments) * Math.PI * 2;
        const c = Math.cos(a), s = Math.sin(a);
        this.positions.push(cx + c * rTop, y1, cz + s * rTop);
        this.normals.push(0, 1, 0);
        this.colors.push(color[0], color[1], color[2]);
        this.uvMats.push(0.5 + c * 0.5, 0.5 + s * 0.5, mat, partId);
      }
      for (let i = 0; i < segments; i++) {
        this.indices.push(centerIdx, centerIdx + 1 + i + 1, centerIdx + 1 + i);
      }
    }
    return this;
  }

  addCone(cx, cyBottom, cz, radius, height, segments, color, mat = MAT.STONE_MASONRY, uvScale = 0.4, partId = 0.0) {
    return this.addCylinder(cx, cyBottom, cz, radius, 0.0, height, segments, color, mat, uvScale, partId);
  }

  addEllipsoid(cx, cy, cz, rx, ry, rz, latSteps, lonSteps, color, mat = MAT.BEAST_CHITIN, uvScale = 1.0, partId = 0.0) {
    const startIdx = this.positions.length / 3;
    for (let lat = 0; lat <= latSteps; lat++) {
      const v = lat / latSteps;
      const phi = v * Math.PI;
      const sinP = Math.sin(phi);
      const cosP = Math.cos(phi);

      for (let lon = 0; lon <= lonSteps; lon++) {
        const u = lon / lonSteps;
        const theta = u * Math.PI * 2;
        const sinT = Math.sin(theta);
        const cosT = Math.cos(theta);

        const ux = sinP * cosT;
        const uy = cosP;
        const uz = sinP * sinT;

        this.positions.push(cx + ux * rx, cy + uy * ry, cz + uz * rz);
        const nx = ux / (rx || 1);
        const ny = uy / (ry || 1);
        const nz = uz / (rz || 1);
        const nl = Math.hypot(nx, ny, nz) || 1;
        this.normals.push(nx / nl, ny / nl, nz / nl);
        this.colors.push(color[0], color[1], color[2]);
        this.uvMats.push(u * 2.0 * uvScale, v * uvScale, mat, partId);
      }
    }

    const stride = lonSteps + 1;
    for (let lat = 0; lat < latSteps; lat++) {
      for (let lon = 0; lon < lonSteps; lon++) {
        const i0 = startIdx + lat * stride + lon;
        const i1 = i0 + 1;
        const i2 = i0 + stride;
        const i3 = i2 + 1;
        this.indices.push(i0, i1, i2, i1, i3, i2);
      }
    }
    return this;
  }

  addCurvedHorn(x0, y0, z0, dx, dy, dz, bendX, bendY, bendZ, r0, r1, steps, segs, color, mat = MAT.BEAST_CHITIN, partId = 0.0) {
    const startIdx = this.positions.length / 3;
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const cx = x0 + dx * t + bendX * t * t;
      const cy = y0 + dy * t + bendY * t * t;
      const cz = z0 + dz * t + bendZ * t * t;
      const r = r0 + (r1 - r0) * t;

      for (let i = 0; i <= segs; i++) {
        const a = (i / segs) * Math.PI * 2;
        const ca = Math.cos(a);
        const sa = Math.sin(a);
        this.positions.push(cx + ca * r, cy + sa * r * 0.5, cz + sa * r);
        const nl = Math.hypot(ca, 0.35, sa) || 1;
        this.normals.push(ca / nl, 0.35 / nl, sa / nl);
        this.colors.push(color[0], color[1], color[2]);
        this.uvMats.push(i / segs, t * 2, mat, partId);
      }
    }
    const stride = segs + 1;
    for (let s = 0; s < steps; s++) {
      for (let i = 0; i < segs; i++) {
        const a = startIdx + s * stride + i;
        const b = a + 1;
        const c = a + stride;
        const d = c + 1;
        this.indices.push(a, d, b, a, c, d);
      }
    }
    return this;
  }

  addRing(radiusInner, radiusOuter, segments, color, mat = MAT.CRYSTAL) {
    const y = 0.08;
    for (let i = 0; i < segments; i++) {
      const a0 = (i / segments) * Math.PI * 2;
      const a1 = ((i + 1) / segments) * Math.PI * 2;
      const c0 = Math.cos(a0), s0 = Math.sin(a0);
      const c1 = Math.cos(a1), s1 = Math.sin(a1);
      const base = this.positions.length / 3;
      const pts = [
        [c0 * radiusInner, y, s0 * radiusInner],
        [c0 * radiusOuter, y, s0 * radiusOuter],
        [c1 * radiusOuter, y, s1 * radiusOuter],
        [c1 * radiusInner, y, s1 * radiusInner],
      ];
      for (let k = 0; k < 4; k++) {
        this.positions.push(pts[k][0], pts[k][1], pts[k][2]);
        this.normals.push(0, 1, 0);
        this.colors.push(color[0], color[1], color[2]);
        this.uvMats.push(k & 1, k >> 1, mat, 0.0);
      }
      this.indices.push(base, base + 2, base + 1, base, base + 3, base + 2);
    }
    return this;
  }

  // Iconic Savage XR / DRX 3D Crescent Melee Weapon Slash Ribbon (+Z forward)
  addSlashRibbon(rInner, rOuter, arcRadians, segments, color) {
    const half = arcRadians * 0.5;
    for (let i = 0; i < segments; i++) {
      const t0 = i / segments;
      const t1 = (i + 1) / segments;
      const a0 = -half + t0 * arcRadians;
      const a1 = -half + t1 * arcRadians;

      // Taper ribbon width at start and tip for razor-sharp crescent look
      const w0 = Math.sin(t0 * Math.PI);
      const w1 = Math.sin(t1 * Math.PI);
      const ri0 = rOuter - (rOuter - rInner) * (0.25 + 0.75 * w0);
      const ri1 = rOuter - (rOuter - rInner) * (0.25 + 0.75 * w1);

      const x0i = Math.sin(a0) * ri0, z0i = Math.cos(a0) * ri0;
      const x0o = Math.sin(a0) * rOuter, z0o = Math.cos(a0) * rOuter;
      const x1o = Math.sin(a1) * rOuter, z1o = Math.cos(a1) * rOuter;
      const x1i = Math.sin(a1) * ri1, z1i = Math.cos(a1) * ri1;

      const base = this.positions.length / 3;
      const pts = [
        [x0i, 1.25 - t0 * 0.18, z0i],
        [x0o, 1.32 - t0 * 0.18, z0o],
        [x1o, 1.32 - t1 * 0.18, z1o],
        [x1i, 1.25 - t1 * 0.18, z1i],
      ];
      const intensity = 0.55 + 0.45 * t1;
      for (let k = 0; k < 4; k++) {
        this.positions.push(pts[k][0], pts[k][1], pts[k][2]);
        this.normals.push(0, 1, 0);
        this.colors.push(color[0] * intensity, color[1] * intensity, color[2] * intensity);
        this.uvMats.push(t0, k & 1, MAT.CRYSTAL, 0.0);
      }
      // Double-sided triangles so overhead, left, and right slashes all shine
      this.indices.push(base, base + 2, base + 1, base, base + 3, base + 2);
      this.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
    return this;
  }

  build() {
    return {
      positions: new Float32Array(this.positions),
      normals: new Float32Array(this.normals),
      colors: new Float32Array(this.colors),
      uvMats: new Float32Array(this.uvMats),
      indices: new Uint32Array(this.indices),
    };
  }
}

function distToSegment2D(px, pz, ax, az, bx, bz) {
  const vx = bx - ax;
  const vz = bz - az;
  const wx = px - ax;
  const wz = pz - az;
  const c1 = vx * wx + vz * wz;
  if (c1 <= 0) return Math.hypot(px - ax, pz - az);
  const c2 = vx * vx + vz * vz;
  if (c2 <= c1) return Math.hypot(px - bx, pz - bz);
  const t = c1 / c2;
  return Math.hypot(px - (ax + t * vx), pz - (az + t * vz));
}

export function buildTerrainMesh(mapDef, worldHalf, gridSteps = 0) {
  const positions = [];
  const normals = [];
  const colors = [];
  const uvMats = [];
  const indices = [];

  const half = mapDef.worldHalf || worldHalf || 160;
  const steps = gridSteps > 0 ? gridSteps : half > 200 ? 192 : 156;
  const size = half * 2;
  const step = size / steps;
  const eps = Math.max(0.95, step * 0.5);
  const skipSyntheticDecor = Boolean(mapDef.hasOfficialTerrain || mapDef.isDrxDownloaded);

  const ax = mapDef.allyBase.x, az = mapDef.allyBase.z;
  const ex = mapDef.enemyBase.x, ez = mapDef.enemyBase.z;
  const roadSegs = skipSyntheticDecor
    ? []
    : [
        [ax, az, 0, 0],
        [0, 0, ex, ez],
        [ax, az, -58, -1],
        [-58, -1, ex, ez],
        [ax, az, 58, 1],
        [58, 1, ex, ez],
      ];

  // Sample exact terrain height (without bridge deck override so river canyon carves under the bridge!)
  const terrainHeight = mapDef.rawTerrainHeightFn || mapDef.heightFn;

  for (let gz = 0; gz <= steps; gz++) {
    const z = -half + gz * step;
    for (let gx = 0; gx <= steps; gx++) {
      const x = -half + gx * step;
      const y = terrainHeight(x, z);
      positions.push(x, y, z);

      const hL = terrainHeight(x - eps, z);
      const hR = terrainHeight(x + eps, z);
      const hD = terrainHeight(x, z - eps);
      const hU = terrainHeight(x, z + eps);
      const nx = hL - hR;
      const ny = 2 * eps;
      const nz = hD - hU;
      const nl = Math.hypot(nx, ny, nz) || 1;
      normals.push(nx / nl, ny / nl, nz / nl);

      if (skipSyntheticDecor) {
        // Official .sm / .sm2 / .am / .cm terrain megatexture supplies exact Newerth splats & vertex colors!
        colors.push(1.0, 1.0, 1.0);
        uvMats.push(x * 0.085, z * 0.085, -1.0, 0.0);
      } else {
        const dAlly = Math.hypot(x - ax, z - az);
        const dEnemy = Math.hypot(x - ex, z - ez);
        const padMask = dAlly < 26 || dEnemy < 26;

        let minRoadD = 999;
        for (const s of roadSegs) {
          const d = distToSegment2D(x, z, s[0], s[1], s[2], s[3]);
          if (d < minRoadD) minRoadD = d;
        }
        const wobble = (valueNoise2D(x * 0.08, z * 0.08) - 0.5) * 3.0;
        const onRoad = minRoadD + wobble < 4.6;

        const patch = valueNoise2D(x * 0.035 + 11, z * 0.035 - 7);
        if (onRoad && !padMask) {
          colors.push(0.92, 0.76, 0.56);
        } else {
          const lush = 0.76 + patch * 0.36;
          colors.push(0.84 * lush, 0.96 * lush, 0.76 * lush);
        }

        const matTag = padMask ? -2.0 : onRoad ? -1.6 : -1.0;
        uvMats.push(x * 0.095, z * 0.095, matTag, 0.0);
      }
    }
  }

  const row = steps + 1;
  for (let gz = 0; gz < steps; gz++) {
    for (let gx = 0; gx < steps; gx++) {
      const i0 = gz * row + gx;
      const i1 = i0 + 1;
      const i2 = i0 + row;
      const i3 = i2 + 1;
      // Silverback64 World_CalcPos diagonal (0,1)-(1,0) in heightGrid UV (where v = wh - z is inverted) => i0-i3 diagonal
      indices.push(i0, i2, i3, i0, i3, i1);
    }
  }

  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    colors: new Float32Array(colors),
    uvMats: new Float32Array(uvMats),
    indices: new Uint32Array(indices),
  };
}

function buildSingleTerrainPatch(
  mapDef,
  half,
  minX,
  maxX,
  minZ,
  maxZ,
  steps,
  roadSegs,
  skirtDrop = 1.45
) {
  const positions = [];
  const normals = [];
  const colors = [];
  const uvMats = [];
  const indices = [];

  const spanX = maxX - minX;
  const spanZ = maxZ - minZ;
  const stepX = spanX / steps;
  const stepZ = spanZ / steps;
  // Constant LOD-invariant normal sampling radius so grass/rock slope weights never pop across LODs!
  const eps = 0.85;
  const hasOfficial = Boolean(mapDef.hasOfficialTerrain);
  const ax = mapDef.allyBase.x;
  const az = mapDef.allyBase.z;
  const ex = mapDef.enemyBase.x;
  const ez = mapDef.enemyBase.z;
  const terrainHeight = mapDef.rawTerrainHeightFn || mapDef.heightFn;
  let minY = Infinity;
  let maxY = -Infinity;

  const pushSurfaceVertex = (x, z, yOffset = 0) => {
    const y = terrainHeight(x, z) + yOffset;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    positions.push(x, y, z);

    const hL = terrainHeight(x - eps, z);
    const hR = terrainHeight(x + eps, z);
    const hD = terrainHeight(x, z - eps);
    const hU = terrainHeight(x, z + eps);
    const nx = hL - hR;
    const ny = 2 * eps;
    const nz = hD - hU;
    const nl = Math.hypot(nx, ny, nz) || 1;
    normals.push(nx / nl, ny / nl, nz / nl);

    if (hasOfficial || mapDef.isDrxDownloaded) {
      colors.push(1.0, 1.0, 1.0);
      uvMats.push(x * 0.085, z * 0.085, -1.0, 0.0);
    } else {
      const dAlly = Math.hypot(x - ax, z - az);
      const dEnemy = Math.hypot(x - ex, z - ez);
      const padMask = dAlly < 26 || dEnemy < 26;
      let minRoadD = 999;
      for (const s of roadSegs) {
        const d = distToSegment2D(x, z, s[0], s[1], s[2], s[3]);
        if (d < minRoadD) minRoadD = d;
      }
      const wobble = (valueNoise2D(x * 0.08, z * 0.08) - 0.5) * 3.0;
      const onRoad = minRoadD + wobble < 4.6;
      const patch = valueNoise2D(x * 0.035 + 11, z * 0.035 - 7);
      if (onRoad && !padMask) {
        colors.push(0.92, 0.76, 0.56);
      } else {
        const lush = 0.76 + patch * 0.36;
        colors.push(0.84 * lush, 0.96 * lush, 0.76 * lush);
      }
      const matTag = padMask ? -2.0 : onRoad ? -1.6 : -1.0;
      uvMats.push(x * 0.095, z * 0.095, matTag, 0.0);
    }
    return positions.length / 3 - 1;
  };

  for (let gz = 0; gz <= steps; gz++) {
    const z = gz === steps ? maxZ : minZ + gz * stepZ;
    for (let gx = 0; gx <= steps; gx++) {
      const x = gx === steps ? maxX : minX + gx * stepX;
      pushSurfaceVertex(x, z, 0);
    }
  }

  const row = steps + 1;
  for (let gz = 0; gz < steps; gz++) {
    for (let gx = 0; gx < steps; gx++) {
      const i0 = gz * row + gx;
      const i1 = i0 + 1;
      const i2 = i0 + row;
      const i3 = i2 + 1;
      // Silverback64 World_CalcPos diagonal (0,1)-(1,0) in heightGrid UV (where v = wh - z is inverted) => i0-i3 diagonal
      indices.push(i0, i2, i3, i0, i3, i1);
    }
  }

  const gridTriangles = steps * steps * 2;

  // Crack-free vertical boundary skirts along all 4 chunk edges so LOD transitions never expose seams
  if (skirtDrop > 0) {
    const cloneTopAsSkirt = (topIdx) => {
      const p3 = topIdx * 3;
      const p4 = topIdx * 4;
      positions.push(positions[p3], positions[p3 + 1] - skirtDrop, positions[p3 + 2]);
      normals.push(normals[p3], normals[p3 + 1], normals[p3 + 2]);
      colors.push(colors[p3], colors[p3 + 1], colors[p3 + 2]);
      uvMats.push(uvMats[p4], uvMats[p4 + 1], uvMats[p4 + 2], uvMats[p4 + 3]);
      return positions.length / 3 - 1;
    };
    const addSkirtEdge = (edgeIndices, flipWinding) => {
      const skirtVerts = [];
      for (let i = 0; i < edgeIndices.length; i++) {
        skirtVerts.push(cloneTopAsSkirt(edgeIndices[i]));
      }
      for (let i = 0; i < edgeIndices.length - 1; i++) {
        const t0 = edgeIndices[i];
        const t1 = edgeIndices[i + 1];
        const b0 = skirtVerts[i];
        const b1 = skirtVerts[i + 1];
        if (flipWinding) {
          indices.push(t0, t1, b0, t1, b1, b0);
        } else {
          indices.push(t0, b0, t1, t1, b0, b1);
        }
      }
    };

    const north = [];
    const south = [];
    const west = [];
    const east = [];
    for (let i = 0; i <= steps; i++) {
      north.push(i);
      south.push(steps * row + i);
      west.push(i * row);
      east.push(i * row + steps);
    }
    addSkirtEdge(north, true);
    addSkirtEdge(south, false);
    addSkirtEdge(west, false);
    addSkirtEdge(east, true);
  }

  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    colors: new Float32Array(colors),
    uvMats: new Float32Array(uvMats),
    indices: new Uint32Array(indices),
    gridTriangles,
    totalTriangles: indices.length / 3,
    minY: Number.isFinite(minY) ? minY : -16,
    maxY: Number.isFinite(maxY) ? maxY : 64,
  };
}

export function buildTerrainLodChunks(mapDef, worldHalf, chunksPerAxis = 8) {
  const half = mapDef.worldHalf || worldHalf || 160;
  const terrainFn = mapDef.rawTerrainHeightFn || mapDef.heightFn;
  const cache = mapDef._lodChunksCache;
  if (
    cache &&
    cache.half === half &&
    cache.chunksPerAxis === chunksPerAxis &&
    cache.hasOfficial === Boolean(mapDef.hasOfficialTerrain) &&
    cache.isDrxDownloaded === Boolean(mapDef.isDrxDownloaded) &&
    cache.mapId === (mapDef.id || '') &&
    cache.terrainFn === terrainFn
  ) {
    return cache.chunks;
  }
  const size = half * 2;
  const chunkSpan = size / chunksPerAxis;
  const ax = mapDef.allyBase.x;
  const az = mapDef.allyBase.z;
  const ex = mapDef.enemyBase.x;
  const ez = mapDef.enemyBase.z;
  const skipSyntheticDecor = Boolean(mapDef.hasOfficialTerrain || mapDef.isDrxDownloaded);
  const roadSegs = skipSyntheticDecor
    ? []
    : [
        [ax, az, 0, 0],
        [0, 0, ex, ez],
        [ax, az, -58, -1],
        [-58, -1, ex, ez],
        [ax, az, 58, 1],
        [58, 1, ex, ez],
      ];

  // High-detail near-player LOD 0 (~1.25m-1.4m cells), Mid LOD 1 (~2.8m), Far LOD 2 (~5.6m)
  const baseSteps0 = half > 200 ? 32 : 28;
  const lodSteps = [baseSteps0, Math.max(10, baseSteps0 >> 1), Math.max(5, baseSteps0 >> 2)];
  const chunks = [];

  for (let czIdx = 0; czIdx < chunksPerAxis; czIdx++) {
    const minZ = -half + czIdx * chunkSpan;
    const maxZ = czIdx === chunksPerAxis - 1 ? half : minZ + chunkSpan;
    for (let cxIdx = 0; cxIdx < chunksPerAxis; cxIdx++) {
      const minX = -half + cxIdx * chunkSpan;
      const maxX = cxIdx === chunksPerAxis - 1 ? half : minX + chunkSpan;
      // Uniform high-detail UV scale across all LODs so chunk borders never shift texture density
      const lods = lodSteps.map((st) =>
        buildSingleTerrainPatch(mapDef, half, minX, maxX, minZ, maxZ, st, roadSegs, 2.25)
      );
      chunks.push({
        cx: (minX + maxX) * 0.5,
        cz: (minZ + maxZ) * 0.5,
        minX,
        maxX,
        minY: lods[0] ? lods[0].minY : -16,
        maxY: lods[0] ? lods[0].maxY : 64,
        minZ,
        maxZ,
        lods,
      });
    }
  }
  mapDef._lodChunksCache = {
    half,
    chunksPerAxis,
    hasOfficial: Boolean(mapDef.hasOfficialTerrain),
    isDrxDownloaded: Boolean(mapDef.isDrxDownloaded),
    mapId: mapDef.id || '',
    terrainFn,
    chunks,
  };
  return chunks;
}

export function buildWaterMesh(worldHalf, waterY) {
  const mb = new MeshBuilder();
  const s = worldHalf * 2;
  mb.addBox(0, waterY - 0.15, 0, s, 0.3, s, [1, 1, 1], -3.0, 0.05);
  return mb.build();
}

// Builds detailed 7.5-head Newerth Legionnaire / Savage / Nomad / Chaplain rigs
function buildHumanoidRig(opts) {
  const {
    armorCol,
    trimCol,
    clothCol,
    skinCol,
    armorMat,
    helmStyle, // 'hood' | 'crest' | 'halo' | 'greathelm'
    weaponStyle, // 'hatchet' | 'broadsword' | 'mace' | 'greataxe'
    hasCape,
    chestScale = 1.0,
  } = opts;

  const darkLeather = [0.24, 0.18, 0.14];
  const torso = new MeshBuilder()
    // Armored tassets / medieval war-kilt around hips
    .addCylinder(0, 0.72, 0, 0.38 * chestScale, 0.31 * chestScale, 0.30, 12, clothCol, MAT.BEAST_CHITIN)
    .addBox(0, 0.88, 0.22, 0.22 * chestScale, 0.32, 0.06, trimCol, MAT.LEGION_METAL) // Belt tabard buckle
    // Tapered waist & sculpted Gothic cuirass
    .addCylinder(0, 0.98, 0, 0.29 * chestScale, 0.43 * chestScale, 0.62, 12, armorCol, armorMat)
    .addEllipsoid(0, 1.42, 0.07, 0.41 * chestScale, 0.25, 0.28, 9, 12, armorCol, armorMat)
    // Layered shoulder pauldrons + rim guards
    .addEllipsoid(-0.48 * chestScale, 1.56, 0, 0.23 * chestScale, 0.19, 0.23, 8, 10, armorCol, armorMat)
    .addEllipsoid(0.48 * chestScale, 1.56, 0, 0.23 * chestScale, 0.19, 0.23, 8, 10, armorCol, armorMat)
    .addBox(-0.50 * chestScale, 1.66, 0, 0.18 * chestScale, 0.08, 0.30, trimCol, MAT.LEGION_METAL)
    .addBox(0.50 * chestScale, 1.66, 0, 0.18 * chestScale, 0.08, 0.30, trimCol, MAT.LEGION_METAL)
    // Neck & sculpted head
    .addCylinder(0, 1.64, 0, 0.12, 0.11, 0.16, 8, darkLeather, MAT.BEAST_CHITIN)
    .addEllipsoid(0, 1.90, 0.03, 0.20, 0.24, 0.22, 9, 12, skinCol, MAT.BEAST_CHITIN);

  if (helmStyle === 'hood') {
    torso
      .addCone(0, 1.84, -0.02, 0.29, 0.44, 10, clothCol, MAT.BEAST_CHITIN)
      .addBox(0, 1.86, 0.18, 0.26, 0.07, 0.10, darkLeather, MAT.BEAST_CHITIN);
  } else if (helmStyle === 'crest') {
    torso
      .addEllipsoid(0, 1.97, 0.01, 0.24, 0.22, 0.26, 9, 12, armorCol, MAT.LEGION_METAL)
      .addBox(0, 1.90, 0.22, 0.26, 0.05, 0.08, [0.08, 0.10, 0.14], MAT.LEGION_METAL)
      // Iconic Savage horsehair war-crest!
      .addBox(0, 2.22, -0.04, 0.08, 0.26, 0.52, [0.92, 0.20, 0.14], MAT.BEAST_CHITIN);
  } else if (helmStyle === 'halo') {
    torso
      .addCylinder(0, 2.00, 0, 0.23, 0.19, 0.26, 10, trimCol, MAT.LEGION_METAL)
      .addBox(0, 2.36, -0.04, 0.56, 0.08, 0.08, [0.45, 1.0, 0.88], MAT.CRYSTAL)
      .addBox(0, 2.36, -0.04, 0.09, 0.42, 0.08, [0.45, 1.0, 0.88], MAT.CRYSTAL);
  } else if (helmStyle === 'greathelm') {
    torso
      .addCylinder(0, 1.72, 0.02, 0.25, 0.24, 0.44, 12, armorCol, MAT.LEGION_METAL)
      .addBox(0, 1.93, 0.24, 0.30, 0.05, 0.08, [0.25, 0.88, 1.0], MAT.CRYSTAL) // Glowing visor slit
      .addCurvedHorn(-0.21, 2.05, 0, -0.28, 0.36, 0.12, 0.06, 0.14, 0, 0.09, 0.01, 7, 7, trimCol, MAT.LEGION_METAL)
      .addCurvedHorn(0.21, 2.05, 0, 0.28, 0.36, 0.12, -0.06, 0.14, 0, 0.09, 0.01, 7, 7, trimCol, MAT.LEGION_METAL);
  }

  if (hasCape) {
    torso.addBox(0, 1.06, -0.27, 0.72 * chestScale, 1.08, 0.05, clothCol, MAT.BEAST_CHITIN);
  }

  // Two-part sculpted thigh + knee + greave + armored sabaton boot
  const legMesh = new MeshBuilder()
    .addCylinder(0, -0.42, 0, 0.13, 0.17, 0.44, 9, darkLeather, MAT.BEAST_CHITIN)
    .addEllipsoid(0, -0.44, 0.04, 0.14, 0.12, 0.15, 6, 8, trimCol, MAT.LEGION_METAL) // Knee cop
    .addCylinder(0, -0.85, 0, 0.12, 0.14, 0.44, 9, armorCol, armorMat)
    .addBox(0, -0.83, 0.09, 0.21, 0.13, 0.35, darkLeather, MAT.LEGION_METAL)
    .build();

  // Left Arm + Heater/Kite Shield with gold boss
  const armL = new MeshBuilder()
    .addCylinder(0, -0.32, 0.03, 0.11, 0.13, 0.34, 8, darkLeather, MAT.BEAST_CHITIN)
    .addCylinder(0, -0.60, 0.12, 0.11, 0.12, 0.34, 8, armorCol, armorMat)
    .addBox(-0.16, -0.44, 0.20, 0.07, 0.74, 0.56, armorCol, MAT.LEGION_METAL)
    .addEllipsoid(-0.20, -0.42, 0.20, 0.05, 0.16, 0.14, 6, 8, trimCol, MAT.LEGION_METAL)
    .build();

  // Right Arm + Heroic Newerth Melee Weapon
  const armRB = new MeshBuilder()
    .addCylinder(0, -0.32, 0.03, 0.11, 0.13, 0.34, 8, darkLeather, MAT.BEAST_CHITIN)
    .addCylinder(0, -0.58, 0.14, 0.11, 0.12, 0.34, 8, armorCol, armorMat);

  const steel = [0.90, 0.94, 1.0];
  const wood = [0.46, 0.30, 0.16];

  if (weaponStyle === 'hatchet') {
    armRB
      .addBox(0, -0.52, 0.54, 0.06, 0.06, 0.96, wood, MAT.WOOD_BARK)
      .addBox(0, -0.36, 0.84, 0.06, 0.44, 0.42, steel, MAT.LEGION_METAL);
  } else if (weaponStyle === 'broadsword') {
    armRB
      .addBox(0, -0.50, 0.16, 0.07, 0.07, 0.34, darkLeather, MAT.WOOD_BARK)
      .addBox(0, -0.50, 0.34, 0.42, 0.08, 0.09, trimCol, MAT.LEGION_METAL) // Crossguard
      .addBox(0, -0.50, 1.06, 0.05, 0.17, 1.42, steel, MAT.LEGION_METAL) // Heroic Savage greatsword blade!
      .addCone(0, -0.50, 1.78, 0.09, 0.22, 4, steel, MAT.LEGION_METAL);
  } else if (weaponStyle === 'mace') {
    armRB
      .addBox(0, -0.50, 0.72, 0.07, 0.07, 1.38, wood, MAT.WOOD_BARK)
      .addEllipsoid(0, -0.50, 1.38, 0.24, 0.24, 0.28, 8, 10, [0.42, 1.0, 0.86], MAT.CRYSTAL);
  } else if (weaponStyle === 'greataxe') {
    armRB
      .addBox(0, -0.48, 0.88, 0.08, 0.08, 1.88, wood, MAT.WOOD_BARK)
      .addBox(0, -0.48, 1.54, 0.07, 0.86, 0.54, steel, MAT.LEGION_METAL)
      .addBox(0, -0.48, 1.54, 0.11, 0.26, 0.30, trimCol, MAT.LEGION_METAL);
  }

  return {
    hipY: 0.88,
    hipX: 0.21 * chestScale,
    shoulderY: 1.54,
    shoulderX: 0.49 * chestScale,
    torso: torso.build(),
    legL: legMesh,
    legR: legMesh,
    armL,
    armR: armRB.build(),
  };
}

// Digitigrade Predatory Newerth Beast Horde Rigs (Scavenger, Stalker, Summoner, Predator, Behemoth)
function buildBeastRig(opts) {
  const {
    hideCol,
    bellyCol,
    hornCol,
    eyeCol = [1.0, 0.55, 0.10],
    scaleBulk = 1.0,
    clawLen = 0.72,
    hasTreeClub = false,
    isShaman = false,
  } = opts;

  const torso = new MeshBuilder()
    // Muscular haunches + hunched ribcage
    .addEllipsoid(0, 1.10, 0.05, 0.40 * scaleBulk, 0.44 * scaleBulk, 0.48 * scaleBulk, 10, 12, bellyCol, MAT.BEAST_CHITIN)
    .addEllipsoid(0, 1.46, 0.24, 0.50 * scaleBulk, 0.36 * scaleBulk, 0.46 * scaleBulk, 10, 12, hideCol, MAT.BEAST_CHITIN)
    // Elongated predatory lupine/reptilian skull + lower jaw + fangs!
    .addEllipsoid(0, 1.76, 0.52, 0.25 * scaleBulk, 0.22 * scaleBulk, 0.40 * scaleBulk, 9, 12, hideCol, MAT.BEAST_CHITIN)
    .addEllipsoid(0, 1.61, 0.56, 0.18 * scaleBulk, 0.10 * scaleBulk, 0.34 * scaleBulk, 7, 10, bellyCol, MAT.BEAST_CHITIN)
    .addCone(-0.10 * scaleBulk, 1.62, 0.78, 0.035, 0.12, 5, hornCol, MAT.STONE_MASONRY)
    .addCone(0.10 * scaleBulk, 1.62, 0.78, 0.035, 0.12, 5, hornCol, MAT.STONE_MASONRY)
    // Glowing feral eyes
    .addEllipsoid(-0.13 * scaleBulk, 1.82, 0.72, 0.055, 0.04, 0.055, 5, 6, eyeCol, MAT.CRYSTAL)
    .addEllipsoid(0.13 * scaleBulk, 1.82, 0.72, 0.055, 0.04, 0.055, 5, 6, eyeCol, MAT.CRYSTAL)
    // Swept ram/predator horns + shoulder bone spikes
    .addCurvedHorn(-0.18 * scaleBulk, 1.90, 0.40, -0.26 * scaleBulk, 0.42, -0.38, 0, 0.14, -0.18, 0.095 * scaleBulk, 0.015, 7, 7, hornCol, MAT.STONE_MASONRY)
    .addCurvedHorn(0.18 * scaleBulk, 1.90, 0.40, 0.26 * scaleBulk, 0.42, -0.38, 0, 0.14, -0.18, 0.095 * scaleBulk, 0.015, 7, 7, hornCol, MAT.STONE_MASONRY)
    .addCone(-0.46 * scaleBulk, 1.58, 0.18, 0.09 * scaleBulk, 0.34 * scaleBulk, 6, hornCol, MAT.STONE_MASONRY)
    .addCone(0.46 * scaleBulk, 1.58, 0.18, 0.09 * scaleBulk, 0.34 * scaleBulk, 6, hornCol, MAT.STONE_MASONRY)
    // Dorsal ridge spines & counter-balance tail
    .addCone(0, 1.66, -0.10, 0.09, 0.36, 6, hornCol, MAT.STONE_MASONRY)
    .addCone(0, 1.42, -0.24, 0.08, 0.30, 6, hornCol, MAT.STONE_MASONRY)
    .addCurvedHorn(0, 0.92, -0.28, 0, -0.20, -1.08, 0, 0.28, -0.36, 0.14 * scaleBulk, 0.02, 7, 7, hideCol, MAT.BEAST_CHITIN);

  // Digitigrade reverse-hock hind legs
  const legMesh = new MeshBuilder()
    .addEllipsoid(0, -0.24, -0.05, 0.18 * scaleBulk, 0.28, 0.22 * scaleBulk, 7, 9, hideCol, MAT.BEAST_CHITIN)
    .addCylinder(0, -0.56, -0.10, 0.11 * scaleBulk, 0.14 * scaleBulk, 0.34, 8, hideCol, MAT.BEAST_CHITIN)
    .addCylinder(0, -0.85, 0.06, 0.10 * scaleBulk, 0.11 * scaleBulk, 0.34, 8, hideCol, MAT.BEAST_CHITIN)
    .addCone(-0.06, -0.86, 0.24, 0.05, 0.18, 5, hornCol, MAT.STONE_MASONRY)
    .addCone(0.06, -0.86, 0.24, 0.05, 0.18, 5, hornCol, MAT.STONE_MASONRY)
    .build();

  const armLB = new MeshBuilder()
    .addCylinder(0, -0.58, 0.20, 0.12 * scaleBulk, 0.17 * scaleBulk, 0.66, 9, hideCol, MAT.BEAST_CHITIN)
    .addCurvedHorn(-0.06, -0.56, 0.24, 0, -0.14, clawLen, 0, -0.12, 0.16, 0.065, 0.01, 6, 6, hornCol, MAT.STONE_MASONRY)
    .addCurvedHorn(0.06, -0.56, 0.24, 0, -0.14, clawLen, 0, -0.12, 0.16, 0.065, 0.01, 6, 6, hornCol, MAT.STONE_MASONRY);

  const armRB = new MeshBuilder()
    .addCylinder(0, -0.58, 0.20, 0.13 * scaleBulk, 0.18 * scaleBulk, 0.66, 9, hideCol, MAT.BEAST_CHITIN);

  if (hasTreeClub) {
    // Iconic Savage Behemoth Uprooted Tree Trunk Club!
    armRB
      .addCurvedHorn(0, -0.48, 0.20, 0.06, 0.36, 2.85, -0.08, 0.24, 0.38, 0.22, 0.36, 8, 9, [0.44, 0.28, 0.15], MAT.WOOD_BARK)
      .addCurvedHorn(0.05, -0.20, 1.95, 0.54, 0.45, 0.58, 0, 0.1, 0, 0.12, 0.03, 5, 6, [0.42, 0.26, 0.14], MAT.WOOD_BARK)
      .addCurvedHorn(-0.05, -0.25, 2.25, -0.48, 0.38, 0.52, 0, 0.1, 0, 0.11, 0.03, 5, 6, [0.42, 0.26, 0.14], MAT.WOOD_BARK)
      .addEllipsoid(0.02, 0.16, 3.05, 0.86, 0.72, 0.92, 8, 10, [0.16, 0.48, 0.18], MAT.GRASS)
      .addEllipsoid(0.46, 0.36, 2.58, 0.52, 0.46, 0.52, 7, 9, [0.22, 0.56, 0.22], MAT.GRASS);
  } else if (isShaman) {
    armRB
      .addBox(0, -0.48, 0.72, 0.07, 0.07, 1.45, [0.44, 0.28, 0.16], MAT.WOOD_BARK)
      .addEllipsoid(0, -0.48, 1.46, 0.24, 0.24, 0.26, 8, 10, [0.32, 1.0, 0.66], MAT.CRYSTAL);
  } else {
    armRB
      .addCurvedHorn(-0.06, -0.56, 0.24, 0, -0.15, clawLen * 1.12, 0, -0.14, 0.16, 0.075 * scaleBulk, 0.01, 6, 6, hornCol, MAT.STONE_MASONRY)
      .addCurvedHorn(0.06, -0.56, 0.24, 0, -0.15, clawLen * 1.12, 0, -0.14, 0.16, 0.075 * scaleBulk, 0.01, 6, 6, hornCol, MAT.STONE_MASONRY);
  }

  return {
    hipY: 0.86,
    hipX: 0.26 * scaleBulk,
    shoulderY: 1.44,
    shoulderX: 0.52 * scaleBulk,
    torso: torso.build(),
    legL: legMesh,
    legR: legMesh,
    armL: armLB.build(),
    armR: armRB.build(),
  };
}

export function buildAllGameMeshes() {
  const stone = [0.68, 0.71, 0.76];
  const darkIron = [0.28, 0.32, 0.38];
  const brightSteel = [0.82, 0.86, 0.94];
  const goldCol = [0.95, 0.76, 0.26];
  const redCol = [0.98, 0.18, 0.22];
  const wood = [0.58, 0.40, 0.24];
  const skin = [0.88, 0.71, 0.57];
  const bone = [0.88, 0.83, 0.72];
  const hide = [0.42, 0.34, 0.28];

  const rigs = {
    nomad: buildHumanoidRig({
      armorCol: [0.46, 0.52, 0.60],
      trimCol: wood,
      clothCol: [0.22, 0.42, 0.68],
      skinCol: skin,
      armorMat: MAT.BEAST_CHITIN,
      helmStyle: 'hood',
      weaponStyle: 'hatchet',
      hasCape: true,
      chestScale: 0.96,
    }),
    savage: buildHumanoidRig({
      armorCol: [0.72, 0.76, 0.84],
      trimCol: goldCol,
      clothCol: [0.72, 0.18, 0.16],
      skinCol: skin,
      armorMat: MAT.LEGION_METAL,
      helmStyle: 'crest',
      weaponStyle: 'broadsword',
      hasCape: true,
      chestScale: 1.06,
    }),
    chaplain: buildHumanoidRig({
      armorCol: [0.86, 0.88, 0.94],
      trimCol: goldCol,
      clothCol: [0.18, 0.52, 0.74],
      skinCol: skin,
      armorMat: MAT.LEGION_METAL,
      helmStyle: 'halo',
      weaponStyle: 'mace',
      hasCape: true,
      chestScale: 1.0,
    }),
    legionnaire: buildHumanoidRig({
      armorCol: brightSteel,
      trimCol: goldCol,
      clothCol: [0.68, 0.14, 0.14],
      skinCol: skin,
      armorMat: MAT.LEGION_METAL,
      helmStyle: 'greathelm',
      weaponStyle: 'greataxe',
      hasCape: true,
      chestScale: 1.24,
    }),
    scavenger: buildBeastRig({
      hideCol: [0.42, 0.52, 0.36],
      bellyCol: [0.58, 0.64, 0.46],
      hornCol: bone,
      clawLen: 0.64,
      scaleBulk: 0.94,
    }),
    stalker: buildBeastRig({
      hideCol: [0.22, 0.46, 0.44],
      bellyCol: [0.38, 0.70, 0.56],
      hornCol: [0.96, 0.90, 0.76],
      eyeCol: [0.35, 1.0, 0.68],
      clawLen: 0.98, // Long twin scythe-blades!
      scaleBulk: 1.05,
    }),
    summoner: buildBeastRig({
      hideCol: [0.34, 0.28, 0.52],
      bellyCol: [0.42, 0.76, 0.66],
      hornCol: bone,
      eyeCol: [0.45, 0.95, 1.0],
      scaleBulk: 1.0,
      isShaman: true,
    }),
    predator: buildBeastRig({
      hideCol: [0.56, 0.20, 0.18],
      bellyCol: [0.76, 0.38, 0.24],
      hornCol: bone,
      eyeCol: [1.0, 0.25, 0.15],
      clawLen: 0.92,
      scaleBulk: 1.25,
    }),
    behemoth: buildBeastRig({
      hideCol: [0.38, 0.32, 0.26],
      bellyCol: [0.52, 0.44, 0.34],
      hornCol: bone,
      eyeCol: [1.0, 0.45, 0.12],
      scaleBulk: 1.40,
      hasTreeClub: true,
    }),
    monkit: buildHumanoidRig({
      armorCol: [0.52, 0.34, 0.20],
      trimCol: bone,
      clothCol: [0.42, 0.28, 0.16],
      skinCol: [0.66, 0.46, 0.30],
      armorMat: MAT.BEAST_CHITIN,
      helmStyle: 'hood',
      weaponStyle: 'mace',
      hasCape: false,
      chestScale: 0.88,
    }),
    worker: buildHumanoidRig({
      armorCol: wood,
      trimCol: goldCol,
      clothCol: [0.36, 0.32, 0.24],
      skinCol: skin,
      armorMat: MAT.WOOD_BARK,
      helmStyle: 'hood',
      weaponStyle: 'hatchet',
      hasCape: false,
      chestScale: 0.86,
    }),
  };

  // --- SIEGE VEHICLES & CHIPREL ---
  const ballista = new MeshBuilder()
    .addBox(0, 0.68, 0, 1.85, 0.48, 2.85, wood, MAT.WOOD_BARK)
    .addCylinder(-1.02, 0.05, 0.88, 0.52, 0.52, 0.26, 12, darkIron, MAT.LEGION_METAL)
    .addCylinder(1.02, 0.05, 0.88, 0.52, 0.52, 0.26, 12, darkIron, MAT.LEGION_METAL)
    .addCylinder(-1.02, 0.05, -0.88, 0.52, 0.52, 0.26, 12, darkIron, MAT.LEGION_METAL)
    .addCylinder(1.02, 0.05, -0.88, 0.52, 0.52, 0.26, 12, darkIron, MAT.LEGION_METAL)
    .addCurvedHorn(-0.2, 1.25, 0.70, -1.55, 0, -0.50, 0, 0, -0.25, 0.15, 0.06, 6, 8, darkIron, MAT.LEGION_METAL)
    .addCurvedHorn(0.2, 1.25, 0.70, 1.55, 0, -0.50, 0, 0, -0.25, 0.15, 0.06, 6, 8, darkIron, MAT.LEGION_METAL)
    .addBox(0, 1.30, 0.75, 0.18, 0.18, 2.65, brightSteel, MAT.LEGION_METAL)
    .build();

  const catapult = new MeshBuilder()
    .addBox(0, 0.65, 0, 2.10, 0.56, 3.10, wood, MAT.WOOD_BARK)
    .addCylinder(-1.14, 0.05, 0.95, 0.56, 0.56, 0.28, 12, darkIron, MAT.LEGION_METAL)
    .addCylinder(1.14, 0.05, 0.95, 0.56, 0.56, 0.28, 12, darkIron, MAT.LEGION_METAL)
    .addCylinder(-1.14, 0.05, -0.95, 0.56, 0.56, 0.28, 12, darkIron, MAT.LEGION_METAL)
    .addCylinder(1.14, 0.05, -0.95, 0.56, 0.56, 0.28, 12, darkIron, MAT.LEGION_METAL)
    .addBox(-0.74, 1.65, 0.35, 0.24, 1.65, 0.32, wood, MAT.WOOD_BARK)
    .addBox(0.74, 1.65, 0.35, 0.24, 1.65, 0.32, wood, MAT.WOOD_BARK)
    .addBox(0, 2.25, 0.35, 1.68, 0.22, 0.24, darkIron, MAT.LEGION_METAL)
    .addBox(0, 1.85, -0.35, 0.22, 0.22, 2.50, wood, MAT.WOOD_BARK)
    .addEllipsoid(0, 2.12, -1.45, 0.48, 0.44, 0.48, 8, 10, [1.0, 0.48, 0.14], MAT.CRYSTAL)
    .build();

  const chiprel = new MeshBuilder()
    .addEllipsoid(0, 0.36, 0, 0.32, 0.28, 0.46, 7, 9, [0.72, 0.48, 0.28], MAT.BEAST_CHITIN)
    .addEllipsoid(0, 0.54, 0.34, 0.20, 0.18, 0.22, 6, 8, [0.80, 0.56, 0.34], MAT.BEAST_CHITIN)
    .addCurvedHorn(0, 0.44, -0.36, 0, 0.52, -0.45, 0, 0.12, 0.18, 0.14, 0.05, 5, 6, [0.85, 0.62, 0.36], MAT.BEAST_CHITIN)
    .build();

  // --- STRUCTURES ---
  const stronghold = new MeshBuilder()
    .addBox(0, 2.8, 0, 10.2, 5.6, 10.2, stone, MAT.STONE_MASONRY, 0.26)
    .addBox(0, 1.9, 5.2, 3.4, 3.8, 0.8, darkIron, MAT.LEGION_METAL)
    .addCylinder(-4.8, 0, -4.8, 1.75, 1.60, 8.2, 12, stone, MAT.STONE_MASONRY, 0.3)
    .addCylinder(4.8, 0, -4.8, 1.75, 1.60, 8.2, 12, stone, MAT.STONE_MASONRY, 0.3)
    .addCylinder(-4.8, 0, 4.8, 1.75, 1.60, 8.2, 12, stone, MAT.STONE_MASONRY, 0.3)
    .addCylinder(4.8, 0, 4.8, 1.75, 1.60, 8.2, 12, stone, MAT.STONE_MASONRY, 0.3)
    .addCone(-4.8, 8.2, -4.8, 2.1, 2.8, 12, [0.22, 0.36, 0.58], MAT.LEGION_METAL)
    .addCone(4.8, 8.2, -4.8, 2.1, 2.8, 12, [0.22, 0.36, 0.58], MAT.LEGION_METAL)
    .addCone(-4.8, 8.2, 4.8, 2.1, 2.8, 12, [0.22, 0.36, 0.58], MAT.LEGION_METAL)
    .addCone(4.8, 8.2, 4.8, 2.1, 2.8, 12, [0.22, 0.36, 0.58], MAT.LEGION_METAL)
    .addCylinder(0, 5.6, 0, 2.6, 1.8, 4.8, 12, brightSteel, MAT.LEGION_METAL)
    .addCone(0, 10.4, 0, 2.2, 3.4, 12, goldCol, MAT.CRYSTAL)
    .build();

  const lair = new MeshBuilder()
    .addEllipsoid(0, 2.5, 0, 6.2, 3.4, 6.2, 12, 16, hide, MAT.BEAST_CHITIN, 0.4)
    .addCurvedHorn(-4.4, 0.4, -3.6, -0.9, 8.4, 0.9, 1.5, 1.2, 0.9, 1.35, 0.12, 8, 9, bone, MAT.STONE_MASONRY)
    .addCurvedHorn(4.4, 0.4, -3.6, 0.9, 8.4, 0.9, -1.5, 1.2, 0.9, 1.35, 0.12, 8, 9, bone, MAT.STONE_MASONRY)
    .addCurvedHorn(-4.0, 0.4, 4.0, -0.9, 7.8, -0.9, 1.4, 1.2, -0.9, 1.28, 0.12, 8, 9, bone, MAT.STONE_MASONRY)
    .addCurvedHorn(4.0, 0.4, 4.0, 0.9, 7.8, -0.9, -1.4, 1.2, -0.9, 1.28, 0.12, 8, 9, bone, MAT.STONE_MASONRY)
    .addCylinder(0, 4.2, 0, 2.1, 0.45, 6.8, 10, [0.24, 0.98, 0.54], MAT.CRYSTAL)
    .build();

  const armory = new MeshBuilder()
    .addBox(0, 1.8, 0, 6.6, 3.6, 5.8, stone, MAT.STONE_MASONRY)
    .addCylinder(-2.2, 3.6, -1.6, 0.85, 0.65, 3.4, 10, darkIron, MAT.LEGION_METAL)
    .addEllipsoid(-2.2, 7.1, -1.6, 0.75, 0.48, 0.75, 6, 8, [1.0, 0.48, 0.14], MAT.CRYSTAL)
    .addBox(1.4, 3.8, 0, 3.6, 0.8, 4.8, darkIron, MAT.LEGION_METAL)
    .build();

  const garrison = new MeshBuilder()
    .addBox(0, 1.7, 0, 6.8, 3.4, 6.2, stone, MAT.STONE_MASONRY)
    .addCone(0, 3.4, 0, 5.0, 2.6, 4, wood, MAT.WOOD_BARK)
    .addCylinder(-3.1, 0, 2.8, 1.0, 0.95, 4.6, 10, stone, MAT.STONE_MASONRY)
    .addCylinder(3.1, 0, 2.8, 1.0, 0.95, 4.6, 10, stone, MAT.STONE_MASONRY)
    .build();

  const sublair = new MeshBuilder()
    .addEllipsoid(0, 1.8, 0, 4.2, 2.4, 4.2, 10, 14, hide, MAT.BEAST_CHITIN)
    .addCurvedHorn(-2.6, 0.4, 2.0, -0.4, 4.8, -0.4, 0.8, 0.6, -0.4, 0.75, 0.08, 7, 8, bone, MAT.STONE_MASONRY)
    .addCurvedHorn(2.6, 0.4, 2.0, 0.4, 4.8, -0.4, -0.8, 0.6, -0.4, 0.75, 0.08, 7, 8, bone, MAT.STONE_MASONRY)
    .addEllipsoid(0, 3.8, 0, 1.3, 1.8, 1.3, 8, 10, [0.24, 0.92, 0.54], MAT.CRYSTAL)
    .build();

  const lab = new MeshBuilder()
    .addCylinder(0, 0, 0, 3.8, 3.5, 3.4, 14, stone, MAT.STONE_MASONRY)
    .addEllipsoid(0, 3.4, 0, 3.1, 2.4, 3.1, 10, 14, brightSteel, MAT.LEGION_METAL)
    .addCylinder(0, 5.4, 0, 0.35, 0.12, 2.4, 8, [0.35, 0.88, 1.0], MAT.CRYSTAL)
    .build();

  const sanctuary = new MeshBuilder()
    .addCylinder(0, 0, 0, 3.8, 2.4, 2.2, 10, hide, MAT.BEAST_CHITIN)
    .addCone(0, 2.4, 0, 1.8, 4.8, 9, [0.35, 0.98, 0.68], MAT.CRYSTAL)
    .build();

  const arcana = new MeshBuilder()
    .addCylinder(0, 0, 0, 3.8, 2.6, 2.4, 10, hide, MAT.BEAST_CHITIN)
    .addCurvedHorn(-2.2, 1.2, 0, 0.6, 4.8, 0, 0.4, 0.4, 0, 0.65, 0.08, 7, 8, bone, MAT.STONE_MASONRY)
    .addCurvedHorn(2.2, 1.2, 0, -0.6, 4.8, 0, -0.4, 0.4, 0, 0.65, 0.08, 7, 8, bone, MAT.STONE_MASONRY)
    .addEllipsoid(0, 4.8, 0, 1.2, 1.6, 1.2, 9, 12, [0.78, 0.42, 1.0], MAT.CRYSTAL)
    .build();

  const siegeBldg = new MeshBuilder()
    .addBox(0, 2.1, 0, 7.8, 4.2, 7.0, darkIron, MAT.LEGION_METAL)
    .addCylinder(-2.6, 4.2, -2.0, 0.75, 0.6, 3.0, 10, stone, MAT.STONE_MASONRY)
    .addCylinder(2.6, 4.2, -2.0, 0.75, 0.6, 3.0, 10, stone, MAT.STONE_MASONRY)
    .build();

  const tower = new MeshBuilder()
    .addCylinder(0, 0, 0, 2.15, 1.65, 6.4, 12, stone, MAT.STONE_MASONRY)
    .addBox(0, 6.9, 0, 3.6, 1.5, 3.6, darkIron, MAT.LEGION_METAL)
    .addCone(0, 7.65, 0, 2.6, 2.2, 12, goldCol, MAT.LEGION_METAL)
    .build();

  const spire = new MeshBuilder()
    .addCurvedHorn(0, 0, 0, 0, 6.6, 0, 0.25, 0.4, 0, 2.1, 0.45, 8, 10, hide, MAT.BEAST_CHITIN)
    .addEllipsoid(0.25, 7.4, 0, 0.95, 1.45, 0.95, 8, 10, [0.32, 0.98, 0.72], MAT.CRYSTAL)
    .build();

  const outpost = new MeshBuilder()
    .addBox(0, 1.3, 0, 5.4, 2.6, 5.4, wood, MAT.WOOD_BARK)
    .addCylinder(0, 2.6, 0, 2.4, 1.2, 1.4, 8, goldCol, MAT.LEGION_METAL)
    .build();

  const goldMine = new MeshBuilder()
    .addEllipsoid(0, 0.9, 0, 3.9, 1.8, 3.7, 8, 12, [0.44, 0.40, 0.34], MAT.ROCK)
    .addCone(-1.2, 1.2, 0.8, 1.15, 2.6, 7, goldCol, MAT.CRYSTAL)
    .addCone(1.3, 1.0, -0.7, 1.25, 2.9, 7, goldCol, MAT.CRYSTAL)
    .addCone(0.1, 1.6, 0.0, 1.05, 2.8, 7, [1.0, 0.90, 0.38], MAT.CRYSTAL)
    .build();

  const redstoneMine = new MeshBuilder()
    .addEllipsoid(0, 0.55, 0, 2.95, 1.05, 2.85, 8, 12, [0.34, 0.24, 0.26], MAT.ROCK)
    .addCone(0, 0.7, 0, 0.95, 3.0, 7, redCol, MAT.CRYSTAL)
    .addCone(-1.1, 0.6, 0.75, 0.75, 2.35, 7, [1.0, 0.28, 0.34], MAT.CRYSTAL)
    .addCone(1.0, 0.6, -0.65, 0.8, 2.45, 7, redCol, MAT.CRYSTAL)
    .build();

  // Tall Newerth Alpine Conifer (4 tiered pine bough skirts + bark trunk!)
  const tree = new MeshBuilder()
    .addCylinder(0, 0, 0, 0.65, 0.32, 5.2, 9, [0.42, 0.28, 0.16], MAT.WOOD_BARK)
    .addCone(0, 2.4, 0, 3.15, 3.2, 9, [0.14, 0.38, 0.17], MAT.GRASS)
    .addCone(0, 4.4, 0, 2.55, 3.0, 9, [0.17, 0.44, 0.20], MAT.GRASS)
    .addCone(0, 6.3, 0, 1.90, 2.7, 8, [0.20, 0.50, 0.22], MAT.GRASS)
    .addCone(0, 8.1, 0, 1.15, 2.3, 8, [0.24, 0.56, 0.25], MAT.GRASS)
    .build();

  // Gnarled Newerth Ancient Oak
  const oakTree = new MeshBuilder()
    .addCurvedHorn(0, 0, 0, 0.15, 4.6, 0.1, -0.1, 0.2, 0, 0.72, 0.38, 6, 8, [0.44, 0.29, 0.16], MAT.WOOD_BARK)
    .addCurvedHorn(0.05, 3.8, 0.05, -1.6, 2.0, 0.8, 0, 0.2, 0, 0.32, 0.12, 5, 6, [0.44, 0.29, 0.16], MAT.WOOD_BARK)
    .addCurvedHorn(0.05, 3.8, 0.05, 1.5, 2.2, -0.7, 0, 0.2, 0, 0.32, 0.12, 5, 6, [0.44, 0.29, 0.16], MAT.WOOD_BARK)
    .addEllipsoid(0, 6.2, 0, 2.9, 1.8, 2.8, 8, 10, [0.18, 0.46, 0.18], MAT.GRASS)
    .addEllipsoid(-1.7, 5.6, 0.8, 1.9, 1.4, 1.9, 7, 9, [0.22, 0.52, 0.20], MAT.GRASS)
    .addEllipsoid(1.7, 5.8, -0.7, 1.9, 1.4, 1.9, 7, 9, [0.16, 0.42, 0.16], MAT.GRASS)
    .build();

  // Craggy multi-slab Newerth cliff boulder
  const rock = new MeshBuilder()
    .addCone(-0.6, 0, 0.2, 2.2, 2.6, 6, [0.50, 0.52, 0.55], MAT.ROCK)
    .addCone(0.9, 0, -0.4, 1.8, 3.2, 6, [0.44, 0.46, 0.50], MAT.ROCK)
    .addEllipsoid(0.1, 0.7, 0.3, 2.4, 1.2, 2.0, 6, 8, [0.54, 0.55, 0.58], MAT.ROCK)
    .build();

  // Timber & Stone Ford Bridge across Eden2 River
  const fordBridge = new MeshBuilder()
    .addBox(0, 0.35, 0, 8.6, 0.42, 16.5, wood, MAT.WOOD_BARK, 0.45)
    .addBox(-4.1, 0.95, 0, 0.45, 0.85, 16.5, stone, MAT.STONE_MASONRY)
    .addBox(4.1, 0.95, 0, 0.45, 0.85, 16.5, stone, MAT.STONE_MASONRY)
    .addCylinder(-4.1, -1.5, -7.6, 0.55, 0.50, 3.1, 8, stone, MAT.STONE_MASONRY)
    .addCylinder(4.1, -1.5, -7.6, 0.55, 0.50, 3.1, 8, stone, MAT.STONE_MASONRY)
    .addCylinder(-4.1, -1.5, 7.6, 0.55, 0.50, 3.1, 8, stone, MAT.STONE_MASONRY)
    .addCylinder(4.1, -1.5, 7.6, 0.55, 0.50, 3.1, 8, stone, MAT.STONE_MASONRY)
    .build();

  // Flaming War Brazier
  const brazier = new MeshBuilder()
    .addCylinder(0, 0, 0, 0.55, 0.30, 1.85, 8, darkIron, MAT.LEGION_METAL)
    .addCylinder(0, 1.85, 0, 0.32, 0.78, 0.45, 8, darkIron, MAT.LEGION_METAL)
    .addCone(0, 2.25, 0, 0.62, 1.15, 7, [1.0, 0.52, 0.12], MAT.CRYSTAL)
    .build();

  // Authentic Savage Goodie Bag / Loot Money Bag
  const moneyBag = new MeshBuilder()
    // 1. Plump bulging pouch bottom (leather sack)
    .addEllipsoid(0, 0.22, 0, 0.38, 0.22, 0.38, 10, 14, [0.65, 0.44, 0.22], MAT.BEAST_CHITIN, 0.35)
    // 2. Main pouch body bulging outwards around the lower midsection
    .addCylinder(0, 0.12, 0, 0.36, 0.32, 0.28, 12, [0.74, 0.52, 0.28], MAT.BEAST_CHITIN, 0.35)
    .addEllipsoid(0, 0.32, 0, 0.37, 0.18, 0.37, 10, 14, [0.65, 0.44, 0.22], MAT.BEAST_CHITIN, 0.35)
    // 3. Cinched neck / gathered crease
    .addCylinder(0, 0.42, 0, 0.28, 0.15, 0.10, 12, [0.48, 0.32, 0.16], MAT.BEAST_CHITIN, 0.35)
    // 4. Golden drawstring rope wrapping around the cinch
    .addCylinder(0, 0.47, 0, 0.17, 0.17, 0.05, 12, goldCol, MAT.CRYSTAL)
    // 5. Tied knot & dangling tassel cords
    .addEllipsoid(0.16, 0.48, 0.06, 0.055, 0.055, 0.055, 6, 8, goldCol, MAT.CRYSTAL)
    .addCylinder(0.18, 0.34, 0.08, 0.022, 0.015, 0.14, 6, goldCol, MAT.CRYSTAL)
    .addCylinder(0.14, 0.36, 0.11, 0.020, 0.014, 0.12, 6, goldCol, MAT.CRYSTAL)
    // 6. Ruffled cloth collar opening above cinch
    .addCone(0, 0.52, 0, 0.28, 0.18, 12, [0.74, 0.52, 0.28], MAT.BEAST_CHITIN, 0.35)
    // 7. Shiny golden coins spilling out of top mouth
    .addCylinder(0, 0.56, 0, 0.14, 0.14, 0.08, 10, [1.0, 0.88, 0.28], MAT.CRYSTAL)
    .addEllipsoid(0.04, 0.63, 0.02, 0.08, 0.025, 0.08, 6, 8, [1.0, 0.88, 0.28], MAT.CRYSTAL)
    .addEllipsoid(-0.03, 0.64, -0.02, 0.07, 0.022, 0.07, 6, 8, [1.0, 0.88, 0.28], MAT.CRYSTAL)
    // 8. Embossed golden coin / dollar-sign crest on front (+Z) and back (-Z)
    .addEllipsoid(0, 0.26, 0.32, 0.13, 0.15, 0.035, 8, 10, [1.0, 0.88, 0.28], MAT.CRYSTAL)
    .addEllipsoid(0, 0.26, -0.32, 0.13, 0.15, 0.035, 8, 10, [1.0, 0.88, 0.28], MAT.CRYSTAL)
    .addBox(0, 0.26, 0.34, 0.032, 0.22, 0.02, [0.42, 0.28, 0.12], MAT.STONE_MASONRY)
    .addBox(0, 0.26, -0.34, 0.032, 0.22, 0.02, [0.42, 0.28, 0.12], MAT.STONE_MASONRY)
    .build();

  const demoCharge = new MeshBuilder()
    .addCylinder(0, 0, 0, 0.65, 0.58, 0.52, 10, darkIron, MAT.LEGION_METAL)
    .addEllipsoid(0, 0.62, 0, 0.32, 0.22, 0.32, 6, 8, [1.0, 0.25, 0.15], MAT.CRYSTAL)
    .build();

  const projectile = new MeshBuilder()
    .addEllipsoid(0, 0, 0, 0.20, 0.20, 0.42, 6, 8, [1, 1, 1], MAT.CRYSTAL)
    .build();

  // Procedural 3D fallback projectile meshes aligned tip-forward along +Z
  const projArrow = new MeshBuilder()
    // Wooden quarrel shaft (-0.36 .. +0.24 along Z)
    .addBox(0, 0, -0.06, 0.022, 0.022, 0.60, wood, MAT.WOOD_BARK)
    // Forged steel broadhead tip (+0.24 .. +0.38 along Z)
    .addBox(0, 0, 0.30, 0.046, 0.012, 0.14, brightSteel, MAT.LEGION_METAL)
    .addBox(0, 0, 0.30, 0.012, 0.046, 0.14, brightSteel, MAT.LEGION_METAL)
    // Crossed feather fletching vanes at tail (-0.36 .. -0.22 along Z)
    .addBox(0, 0, -0.29, 0.075, 0.006, 0.14, bone, MAT.STONE_MASONRY)
    .addBox(0, 0, -0.29, 0.006, 0.075, 0.14, bone, MAT.STONE_MASONRY)
    .build();

  const projRock = new MeshBuilder()
    .addEllipsoid(0, 0, 0, 0.36, 0.32, 0.38, 6, 8, [0.54, 0.50, 0.46], MAT.ROCK, 0.25)
    .addBox(0.06, 0.05, -0.04, 0.44, 0.36, 0.40, [0.46, 0.42, 0.38], MAT.ROCK)
    .build();

  const projFireball = new MeshBuilder()
    .addEllipsoid(0, 0, 0.12, 0.24, 0.24, 0.28, 7, 9, [1.0, 0.78, 0.28], MAT.CRYSTAL)
    .addBox(0, 0, -0.42, 0.34, 0.02, 0.96, [1.0, 0.44, 0.10], MAT.CRYSTAL)
    .addBox(0, 0, -0.42, 0.02, 0.34, 0.96, [1.0, 0.44, 0.10], MAT.CRYSTAL)
    .build();

  const ring = new MeshBuilder()
    .addRing(0.86, 1.0, 32, [1, 1, 1], MAT.CRYSTAL)
    .build();

  // Oriented 2D OBB building placement frame ([-1..1] x [-1..1] with +Z facing arrow)
  const obbFrame = new MeshBuilder()
    .addBox(0, 0.12, 1.0, 2.06, 0.08, 0.07, [1, 1, 1], MAT.CRYSTAL)
    .addBox(0, 0.12, -1.0, 2.06, 0.08, 0.07, [1, 1, 1], MAT.CRYSTAL)
    .addBox(1.0, 0.12, 0, 0.07, 0.08, 2.06, [1, 1, 1], MAT.CRYSTAL)
    .addBox(-1.0, 0.12, 0, 0.07, 0.08, 2.06, [1, 1, 1], MAT.CRYSTAL)
    .addCone(0, 0.14, 1.18, 0.18, 0.34, 4, [1, 1, 1], MAT.CRYSTAL)
    .build();

  const slashArc = new MeshBuilder()
    .addSlashRibbon(1.35, 2.75, Math.PI * 0.88, 16, [1.0, 1.0, 1.0])
    .build();

  const shieldArc = new MeshBuilder()
    .addBox(0, 1.25, 0.92, 1.32, 1.42, 0.10, [0.38, 0.88, 1.0], MAT.CRYSTAL)
    .build();

  const beaconPillar = new MeshBuilder()
    .addCylinder(0, 0, 0, 0.55, 0.25, 26.0, 10, [1.0, 0.84, 0.28], MAT.CRYSTAL)
    .build();

  // Detailed First-Person Repeating Crossbow / Coilrifle + Gauntlet Hands
  const fpRangedHuman = new MeshBuilder()
    // Stock & receiver
    .addBox(0.28, -0.28, -0.68, 0.11, 0.15, 0.96, wood, MAT.WOOD_BARK)
    .addBox(0.28, -0.20, -0.74, 0.13, 0.08, 0.88, darkIron, MAT.LEGION_METAL)
    // Crossbow prod limbs & bowstring
    .addCurvedHorn(0.22, -0.21, -1.04, -0.44, 0.02, 0.18, 0, 0, 0.08, 0.045, 0.02, 6, 6, brightSteel, MAT.LEGION_METAL)
    .addCurvedHorn(0.34, -0.21, -1.04, 0.44, 0.02, 0.18, 0, 0, 0.08, 0.045, 0.02, 6, 6, brightSteel, MAT.LEGION_METAL)
    .addBox(0.28, -0.20, -0.84, 0.86, 0.012, 0.012, bone, MAT.STONE_MASONRY)
    // Optical sight + glowing bolt on rail
    .addCylinder(0.28, -0.14, -0.62, 0.042, 0.042, 0.09, 8, brightSteel, MAT.LEGION_METAL)
    .addBox(0.28, -0.16, -0.86, 0.035, 0.035, 0.68, [0.55, 0.92, 1.0], MAT.CRYSTAL)
    // Armored forearm holding grip
    .addCylinder(0.28, -0.48, -0.38, 0.09, 0.075, 0.28, 8, brightSteel, MAT.LEGION_METAL)
    .build();

  // Detailed First-Person Beast Raptorial Claws + Crackling Spell Core
  const fpRangedBeast = new MeshBuilder()
    .addCylinder(-0.36, -0.38, -0.52, 0.10, 0.08, 0.48, 8, hide, MAT.BEAST_CHITIN)
    .addCurvedHorn(-0.39, -0.26, -0.62, 0.06, 0.04, -0.44, 0, -0.06, -0.10, 0.05, 0.01, 6, 6, bone, MAT.STONE_MASONRY)
    .addCurvedHorn(-0.31, -0.26, -0.62, 0.04, 0.02, -0.40, 0, -0.06, -0.10, 0.045, 0.01, 6, 6, bone, MAT.STONE_MASONRY)
    .addCylinder(0.36, -0.38, -0.52, 0.10, 0.08, 0.48, 8, hide, MAT.BEAST_CHITIN)
    .addCurvedHorn(0.39, -0.26, -0.62, -0.06, 0.04, -0.44, 0, -0.06, -0.10, 0.05, 0.01, 6, 6, bone, MAT.STONE_MASONRY)
    .addCurvedHorn(0.31, -0.26, -0.62, -0.04, 0.02, -0.40, 0, -0.06, -0.10, 0.045, 0.01, 6, 6, bone, MAT.STONE_MASONRY)
    .addEllipsoid(0.0, -0.26, -0.82, 0.13, 0.13, 0.13, 8, 10, [0.35, 1.0, 0.58], MAT.CRYSTAL)
    .build();

  const officerFlag = new MeshBuilder()
    .addCylinder(0.0, 2.08, -0.22, 0.024, 0.018, 1.38, 6, brightSteel, MAT.LEGION_METAL)
    .addBox(0.0, 2.46, -0.44, 0.018, 0.54, 0.42, [0.95, 0.85, 0.35], MAT.GOLD_ORE)
    .build();

  return {
    rigs,
    staticMeshes: {
      ballista,
      catapult,
      chiprel,
      stronghold,
      lair,
      armory,
      garrison,
      sublair,
      lab,
      sanctuary,
      arcana,
      siege: siegeBldg,
      den: siegeBldg,
      tower,
      spire,
      outpost,
      burrow: outpost,
      goldMine,
      redstoneMine,
      tree,
      oakTree,
      rock,
      fordBridge,
      brazier,
      demoCharge,
      moneyBag,
      goodiebag: moneyBag,
      projectile,
      proj_arrow: projArrow,
      proj_rock: projRock,
      proj_nade: demoCharge,
      proj_fireball3: projFireball,
      proj_fireball4: projFireball,
      proj_flame: projFireball,
      ring,
      obbFrame,
      slashArc,
      shieldArc,
      beaconPillar,
      officerFlag,
      fpRangedHuman,
      fpRangedBeast,
    },
  };
}
