// Upscaled Procedural PBR Albedo & Normal Texture2DArray Generator (WebGL2)
// Synthesizes tileable 256x256 Albedo + Tangent Normal + Roughness maps with trilinear mipmaps

import { clamp } from '../math.js';

export const MAT = {
  GRASS: 0,
  ROCK: 1,
  STONE_MASONRY: 2,
  LEGION_METAL: 3,
  BEAST_CHITIN: 4,
  WOOD_BARK: 5,
  CRYSTAL: 6,
};

const TEX_SIZE = 256;
const LAYER_COUNT = 7;

// Seamless periodic hash on [0, period)
function tileHash(ix, iy, period, seed) {
  const wx = ((ix % period) + period) % period;
  const wy = ((iy % period) + period) % period;
  let n = (wx * 374761393 + wy * 668265263 + seed * 1442695041) | 0;
  n = ((n ^ (n >>> 13)) * 1274126177) | 0;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

function tileNoise(u, v, freq, seed) {
  const x = u * freq;
  const y = v * freq;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);

  const a = tileHash(ix, iy, freq, seed);
  const b = tileHash(ix + 1, iy, freq, seed);
  const c = tileHash(ix, iy + 1, freq, seed);
  const d = tileHash(ix + 1, iy + 1, freq, seed);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}

function fbmTile(u, v, baseFreq, octaves, seed) {
  let sum = 0;
  let amp = 0.5;
  let freq = baseFreq;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += tileNoise(u, v, freq, seed + i * 31) * amp;
    norm += amp;
    freq *= 2;
    amp *= 0.5;
  }
  return sum / norm;
}

// Cellular Worley distance for scales, cobbles & crystal facets
function worleyTile(u, v, cells, seed) {
  const x = u * cells;
  const y = v * cells;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  let minD1 = 99;
  let minD2 = 99;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const cx = ix + dx + tileHash(ix + dx, iy + dy, cells, seed) * 0.85;
      const cy = iy + dy + tileHash(ix + dx, iy + dy, cells, seed + 77) * 0.85;
      const d = Math.hypot(x - cx, y - cy);
      if (d < minD1) {
        minD2 = minD1;
        minD1 = d;
      } else if (d < minD2) {
        minD2 = d;
      }
    }
  }
  return { f1: minD1, edge: minD2 - minD1 };
}

let _cachedPbrFull = null;
let _cachedPbrFast = null;
let _cachedFxFull = null;
let _cachedFxFast = null;

export function createPBRTextureArrays(gl) {
  const fastMode = Boolean(globalThis.__SAVAGE_FAST_TEST);
  const pSize = fastMode ? 8 : TEX_SIZE;
  const cached = fastMode ? _cachedPbrFast : _cachedPbrFull;
  if (cached) {
    return {
      albedoTex: uploadTexArray(gl, cached.albedoAll, LAYER_COUNT, pSize),
      normalTex: uploadTexArray(gl, cached.normalRoughAll, LAYER_COUNT, pSize),
      layerCount: LAYER_COUNT,
    };
  }

  const slicePixels = pSize * pSize;
  const albedoAll = new Uint8Array(slicePixels * 4 * LAYER_COUNT);
  // Normal RGB + Roughness in Alpha!
  const normalRoughAll = new Uint8Array(slicePixels * 4 * LAYER_COUNT);
  const heightBuf = new Float32Array(slicePixels);

  for (let layer = 0; layer < LAYER_COUNT; layer++) {
    const albOffset = layer * slicePixels * 4;
    const nrmOffset = layer * slicePixels * 4;

    // 1. Synthesize Albedo + Heightfield + Roughness
    for (let py = 0; py < pSize; py++) {
      const v = py / pSize;
      for (let px = 0; px < pSize; px++) {
        const u = px / pSize;
        const idx = py * pSize + px;
        const p4 = albOffset + idx * 4;

        let r = 128, g = 128, b = 128, h = 0.5, rough = 0.7;

        if (layer === MAT.GRASS) {
          const n1 = fbmTile(u, v, 8, 4, 10);
          const blades = tileNoise(u, v, 48, 22);
          h = n1 * 0.6 + blades * 0.4;
          r = 52 + n1 * 38 + blades * 18;
          g = 104 + n1 * 56 + blades * 28;
          b = 44 + n1 * 24;
          rough = 0.82;
        } else if (layer === MAT.ROCK) {
          const n = fbmTile(u, v, 6, 4, 40);
          const strata = Math.sin((v * 6 + n * 1.8) * Math.PI * 2) * 0.5 + 0.5;
          const cell = worleyTile(u, v, 7, 55);
          const crack = clamp(cell.edge * 3.5, 0, 1);
          h = (n * 0.65 + strata * 0.35) * (0.45 + 0.55 * crack);
          const base = 92 + h * 72;
          r = base * 1.03;
          g = base * 0.99;
          b = base * 0.95;
          rough = 0.76;
        } else if (layer === MAT.STONE_MASONRY) {
          // Chiseled castle stone blocks with staggered rows
          const rows = 8;
          const cols = 4;
          const rowIdx = Math.floor(v * rows);
          const stagger = (rowIdx & 1) ? 0.5 / cols : 0;
          const bu = ((u + stagger) * cols) % 1;
          const bv = (v * rows) % 1;
          const mortar = (bu < 0.055 || bu > 0.945 || bv < 0.08 || bv > 0.92) ? 0.0 : 1.0;
          const bevel =
            clamp(Math.min(bu, 1 - bu) * 9, 0, 1) *
            clamp(Math.min(bv, 1 - bv) * 7, 0, 1);
          const blockShade = 0.86 + 0.24 * tileHash(Math.floor((u + stagger) * cols), rowIdx, 32, 91);
          const grain = fbmTile(u, v, 16, 3, 105);
          h = mortar * (0.35 + 0.55 * bevel + 0.1 * grain);
          const tone = mortar > 0.5 ? (132 + grain * 42) * blockShade : 62 + grain * 20;
          r = tone * 0.98;
          g = tone * 1.0;
          b = tone * 1.05;
          rough = mortar > 0.5 ? 0.68 : 0.92;
        } else if (layer === MAT.LEGION_METAL) {
          // Brushed steel armor plate with panel seams & rivets
          const streak = fbmTile(u * 0.25, v * 2.0, 16, 3, 210);
          const border = Math.min(Math.min(u, 1 - u), Math.min(v, 1 - v));
          const panel = border > 0.04 ? 1.0 : 0.35;
          h = panel * (0.72 + streak * 0.28);
          const sheen = 158 + streak * 55;
          r = sheen * 0.94 * panel + (1 - panel) * 55;
          g = sheen * 0.98 * panel + (1 - panel) * 58;
          b = sheen * 1.06 * panel + (1 - panel) * 66;
          rough = 0.26; // Shiny metallic specular!
        } else if (layer === MAT.BEAST_CHITIN) {
          // Visceral reptilian/insectoid scales & sinew ridges
          const cell = worleyTile(u, v, 11, 310);
          const scaleDome = clamp(1.0 - cell.f1 * 1.25, 0, 1);
          const micro = fbmTile(u, v, 20, 3, 333);
          h = scaleDome * 0.78 + micro * 0.22;
          r = 88 + scaleDome * 66 + micro * 24;
          g = 82 + scaleDome * 58 + micro * 22;
          b = 72 + scaleDome * 44 + micro * 18;
          rough = 0.44;
        } else if (layer === MAT.WOOD_BARK) {
          // Deep vertical oak bark fissures & wood grain
          const grain = fbmTile(u * 2.5, v * 0.5, 12, 4, 410);
          const groove = Math.sin((u * 14 + grain * 2.4) * Math.PI * 2) * 0.5 + 0.5;
          h = groove * 0.65 + grain * 0.35;
          r = 84 + h * 64;
          g = 56 + h * 44;
          b = 34 + h * 26;
          rough = 0.84;
        } else if (layer === MAT.CRYSTAL) {
          // Sharp crystalline mineral facets
          const cell = worleyTile(u, v, 9, 512);
          const facet = clamp(1.0 - cell.f1 * 0.95, 0, 1);
          const vein = cell.edge < 0.07 ? 1.0 : 0.0;
          h = facet;
          const lum = 150 + facet * 95 + vein * 40;
          r = lum;
          g = lum;
          b = lum;
          rough = 0.18;
        }

        heightBuf[idx] = h;
        albedoAll[p4]     = clamp(Math.round(r), 0, 255);
        albedoAll[p4 + 1] = clamp(Math.round(g), 0, 255);
        albedoAll[p4 + 2] = clamp(Math.round(b), 0, 255);
        albedoAll[p4 + 3] = 255;
        normalRoughAll[nrmOffset + idx * 4 + 3] = clamp(Math.round(rough * 255), 10, 255);
      }
    }

    // 2. Compute Sobel Tangent-Space Normal Map from heightBuf
    const bumpStrength = layer === MAT.STONE_MASONRY || layer === MAT.BEAST_CHITIN ? 3.8 : 2.6;
    for (let py = 0; py < pSize; py++) {
      const ym = ((py - 1 + pSize) % pSize) * pSize;
      const yc = py * pSize;
      const yp = ((py + 1) % pSize) * pSize;
      for (let px = 0; px < pSize; px++) {
        const xm = (px - 1 + pSize) % pSize;
        const xp = (px + 1) % pSize;

        const dX =
          heightBuf[ym + xp] + 2 * heightBuf[yc + xp] + heightBuf[yp + xp] -
          (heightBuf[ym + xm] + 2 * heightBuf[yc + xm] + heightBuf[yp + xm]);
        const dY =
          heightBuf[yp + xm] + 2 * heightBuf[yp + px] + heightBuf[yp + xp] -
          (heightBuf[ym + xm] + 2 * heightBuf[ym + px] + heightBuf[ym + xp]);

        let nx = -dX * bumpStrength;
        let ny = -dY * bumpStrength;
        let nz = 1.0;
        const nl = Math.hypot(nx, ny, nz) || 1;
        nx /= nl; ny /= nl; nz /= nl;

        const n4 = nrmOffset + (yc + px) * 4;
        normalRoughAll[n4]     = clamp(Math.round((nx * 0.5 + 0.5) * 255), 0, 255);
        normalRoughAll[n4 + 1] = clamp(Math.round((ny * 0.5 + 0.5) * 255), 0, 255);
        normalRoughAll[n4 + 2] = clamp(Math.round((nz * 0.5 + 0.5) * 255), 0, 255);
      }
    }
  }

  if (fastMode) {
    _cachedPbrFast = { albedoAll, normalRoughAll };
  } else {
    _cachedPbrFull = { albedoAll, normalRoughAll };
  }

  const albedoTex = uploadTexArray(gl, albedoAll, LAYER_COUNT, pSize);
  const normalTex = uploadTexArray(gl, normalRoughAll, LAYER_COUNT, pSize);
  return { albedoTex, normalTex, layerCount: LAYER_COUNT };
}

export function createDefaultTerrainTexture(gl) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    gl.RGBA8,
    1,
    1,
    0,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    new Uint8Array([112, 138, 86, 255])
  );
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.bindTexture(gl.TEXTURE_2D, null);
  return tex;
}

function loadImageAsync(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    if (/^https?:/i.test(String(url || ''))) {
      img.crossOrigin = 'anonymous';
    }
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to load texture: ${url}`));
    img.src = url;
  });
}

export async function loadMapTerrainTexture(gl, url) {
  const img = await loadImageAsync(url);
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, img);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  applyMaxAnisotropy(gl, gl.TEXTURE_2D);
  gl.bindTexture(gl.TEXTURE_2D, null);
  return tex;
}

export async function loadMapSplatTexture(gl, url, nearest = false) {
  const img = await loadImageAsync(url);
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, img);
  const filt = nearest ? gl.NEAREST : gl.LINEAR;
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filt);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filt);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.bindTexture(gl.TEXTURE_2D, null);
  return { tex, width: img.naturalWidth || img.width || 64, height: img.naturalHeight || img.height || 64 };
}

export async function loadTerrainSplatAtlas(gl) {
  if (typeof fetch !== 'function' || typeof document === 'undefined') return null;
  const resp = await fetch('./assets/terrain_tiles/splat_manifest.json');
  if (!resp.ok) return null;
  const man = await resp.json();
  const layerCount = Number(man.layerCount) || 0;
  const tileSize = Number(man.tileSize) || 128;
  const cols = Number(man.cols) || 8;
  if (!layerCount || !man.atlasUrl) return null;
  const img = await loadImageAsync(man.atlasUrl);
  const cvs = document.createElement('canvas');
  cvs.width = tileSize;
  cvs.height = tileSize;
  const ctx = cvs.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
  gl.texStorage3D(
    gl.TEXTURE_2D_ARRAY,
    Math.floor(Math.log2(tileSize)) + 1,
    gl.RGBA8,
    tileSize,
    tileSize,
    layerCount
  );
  for (let i = 0; i < layerCount; i++) {
    const sx = (i % cols) * tileSize;
    const sy = Math.floor(i / cols) * tileSize;
    ctx.clearRect(0, 0, tileSize, tileSize);
    ctx.drawImage(img, sx, sy, tileSize, tileSize, 0, 0, tileSize, tileSize);
    const data = ctx.getImageData(0, 0, tileSize, tileSize).data;
    gl.texSubImage3D(
      gl.TEXTURE_2D_ARRAY,
      0,
      0,
      0,
      i,
      tileSize,
      tileSize,
      1,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      data
    );
  }
  gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.REPEAT);
  applyMaxAnisotropy(gl, gl.TEXTURE_2D_ARRAY);
  gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
  return { tex, layerCount };
}

// Loads upscaled 256x256 S3TC/TGA official Savage DRX sheets into WebGL2 TEXTURE_2D_ARRAY
// and synthesizes Sobel tangent-space Normal + Roughness maps for modern PBR shading!
export async function loadDRXTextureSheets(gl, manifest, options = undefined) {
  const baseLayers = manifest.layerCount || 0;
  if (!baseLayers || !Array.isArray(manifest.textureSheets)) return null;

  const attSheet =
    manifest.attachmentTextureSheet && manifest.attachmentTextureSheet.layerCount > 0
      ? manifest.attachmentTextureSheet
      : null;
  const attCount = attSheet ? attSheet.layerCount : 0;
  const maxArrLayers = typeof gl.getParameter === 'function' ? (gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS) || 256) : 256;
  const rawExtrasSheets = Array.isArray(options?.extrasMeta?.textureSheets) && options.extrasMeta.textureSheets.length > 0
    ? options.extrasMeta.textureSheets.filter((s) => s && s.layerCount > 0)
    : options?.extrasMeta?.textureSheet && options.extrasMeta.textureSheet.layerCount > 0
      ? [options.extrasMeta.textureSheet]
      : [];
  const extrasTotalLayers = rawExtrasSheets.reduce((acc, s) => acc + (s.layerCount || 0), 0);
  const extrasLayerBase = baseLayers + attCount;
  const useExtras = Boolean(extrasTotalLayers > 0 && extrasLayerBase + extrasTotalLayers <= maxArrLayers);
  const totalLayers = extrasLayerBase + (useExtras ? extrasTotalLayers : 0);
  const sheets = [...manifest.textureSheets];
  if (attSheet) sheets.push(attSheet);
  if (useExtras) {
    let cursor = extrasLayerBase;
    for (const s of rawExtrasSheets) {
      sheets.push({ ...s, startLayer: cursor });
      cursor += s.layerCount;
    }
  }

  const images = await Promise.all(sheets.map((s) => loadImageAsync(s.url)));
  const slicePixels = TEX_SIZE * TEX_SIZE;
  const sliceBytes = slicePixels * 4;
  const albedoAll = new Uint8Array(sliceBytes * totalLayers);
  const normalRoughAll = new Uint8Array(sliceBytes * totalLayers);
  const lumBuf = new Float32Array(slicePixels);
  const fastNormals = Boolean(options?.fastNormals || globalThis.__SAVAGE_FAST_TEST);

  const scratchCanvas = document.createElement('canvas');
  scratchCanvas.width = TEX_SIZE;
  const ctx = scratchCanvas.getContext('2d', { willReadFrequently: true });

  for (let sIdx = 0; sIdx < sheets.length; sIdx++) {
    const sheetMeta = sheets[sIdx];
    const img = images[sIdx];
    scratchCanvas.height = sheetMeta.height;
    ctx.clearRect(0, 0, TEX_SIZE, sheetMeta.height);
    ctx.drawImage(img, 0, 0);
    const imgData = ctx.getImageData(0, 0, TEX_SIZE, sheetMeta.height).data;

    const dstByteStart = sheetMeta.startLayer * sliceBytes;
    albedoAll.set(imgData.subarray(0, sheetMeta.layerCount * sliceBytes), dstByteStart);
  }

  if (fastNormals) {
    new Uint32Array(normalRoughAll.buffer).fill(0xa8ff8080);
  } else {
    // Generate crisp Sobel tangent-space Normal + Roughness for every official DRX texture layer
    for (let layer = 0; layer < totalLayers; layer++) {
      const baseByte = layer * sliceBytes;
      const rawMeta =
        layer < baseLayers
          ? manifest.layers?.[layer]
          : layer < extrasLayerBase
            ? manifest.attachmentLayers?.[layer - baseLayers]
            : options?.extrasMeta?.layers?.[layer - extrasLayerBase];
      const layerPath = (rawMeta?.path || '').toLowerCase();
      const isMetal =
        layerPath.includes('heavy') ||
        layerPath.includes('sword') ||
        layerPath.includes('axe') ||
        layerPath.includes('armor') ||
        layerPath.includes('rifle') ||
        layerPath.includes('gun') ||
        layerPath.includes('shield');
      const isGlow = layerPath.includes('glow') || layerPath.includes('elec') || layerPath.includes('fire');

      for (let i = 0; i < slicePixels; i++) {
        const p4 = baseByte + i * 4;
        const r = albedoAll[p4] / 255;
        const g = albedoAll[p4 + 1] / 255;
        const b = albedoAll[p4 + 2] / 255;
        const lum = r * 0.299 + g * 0.587 + b * 0.114;
        lumBuf[i] = lum;

        let rough = isGlow ? 0.16 : isMetal ? 0.32 + (1.0 - lum) * 0.34 : 0.78 - lum * 0.22;
        normalRoughAll[p4 + 3] = clamp(Math.round(rough * 255), 14, 248);
      }

      const bumpStrength = isMetal ? 2.4 : 2.1;
      for (let py = 0; py < TEX_SIZE; py++) {
        const ym = ((py - 1 + TEX_SIZE) % TEX_SIZE) * TEX_SIZE;
        const yc = py * TEX_SIZE;
        const yp = ((py + 1) % TEX_SIZE) * TEX_SIZE;
        for (let px = 0; px < TEX_SIZE; px++) {
          const xm = (px - 1 + TEX_SIZE) % TEX_SIZE;
          const xp = (px + 1) % TEX_SIZE;

          const dX =
            lumBuf[ym + xp] + 2 * lumBuf[yc + xp] + lumBuf[yp + xp] -
            (lumBuf[ym + xm] + 2 * lumBuf[yc + xm] + lumBuf[yp + xm]);
          const dY =
            lumBuf[yp + xm] + 2 * lumBuf[yp + px] + lumBuf[yp + xp] -
            (lumBuf[ym + xm] + 2 * lumBuf[ym + px] + lumBuf[ym + xp]);

          let nx = -dX * bumpStrength;
          let ny = -dY * bumpStrength;
          let nz = 1.0;
          const nl = Math.hypot(nx, ny, nz) || 1;
          nx /= nl;
          ny /= nl;
          nz /= nl;

          const n4 = baseByte + (yc + px) * 4;
          normalRoughAll[n4] = clamp(Math.round((nx * 0.5 + 0.5) * 255), 0, 255);
          normalRoughAll[n4 + 1] = clamp(Math.round((ny * 0.5 + 0.5) * 255), 0, 255);
          normalRoughAll[n4 + 2] = clamp(Math.round((nz * 0.5 + 0.5) * 255), 0, 255);
        }
      }
    }
  }

  const albedoTex = uploadTexArray(gl, albedoAll, totalLayers, TEX_SIZE);
  const normalTex = uploadTexArray(gl, normalRoughAll, totalLayers, TEX_SIZE);
  return { albedoTex, normalTex, layerCount: totalLayers, extrasLayerBase: useExtras ? extrasLayerBase : -1 };
}

export function applyMaxAnisotropy(gl, target) {
  const ext =
    gl.getExtension('EXT_texture_filter_anisotropic') ||
    gl.getExtension('WEBKIT_EXT_texture_filter_anisotropic');
  if (ext) {
    const maxAniso = Math.min(16, gl.getParameter(ext.MAX_TEXTURE_MAX_ANISOTROPY_EXT) || 4);
    gl.texParameterf(target, ext.TEXTURE_MAX_ANISOTROPY_EXT, maxAniso);
  }
}

function uploadTexArray(gl, data, layerCount, size = TEX_SIZE) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
  gl.texImage3D(
    gl.TEXTURE_2D_ARRAY,
    0,
    gl.RGBA8,
    size,
    size,
    layerCount,
    0,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    data
  );
  gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.REPEAT);
  applyMaxAnisotropy(gl, gl.TEXTURE_2D_ARRAY);
  gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
  return tex;
}

export const DEFAULT_FX_SPRITES = {
  spark: 0,
  spark_alt: 1,
  blockspark1: 2,
  blockspark2: 3,
  blaze_exp_0: 4,
  blaze_exp_1: 5,
  blaze_exp_2: 6,
  incin_flame_0: 7,
  incin_flame_1: 8,
  flames: 9,
  fire_core: 10,
  exp_orange_blast: 11,
  exp_blast_blue: 12,
  chem_exp: 13,
  star: 14,
  pulse_orb: 15,
  mag_ring: 16,
  impact_glow: 17,
  entropy_swirl: 18,
  dust_1: 19,
  dust_2: 20,
  blood_1: 21,
  blood_2: 22,
  black_smoke: 23,
  shamanskull: 24,
  beam_arrow: 25,
  beam_elec2: 26,
  beam_elec3: 27,
  beam_mag: 28,
  beam_entropy: 29,
  beam_heal: 30,
  healglow_0: 31,
  healglow_1: 32,
  healglow_orb: 33,
  ecoglow: 34,
  swarm: 35,
  dust_spec: 36,
};

export function createProceduralFXTextureArray(gl) {
  const fastMode = Boolean(globalThis.__SAVAGE_FAST_TEST);
  const size = fastMode ? 8 : 64;
  const layerCount = 37;
  const cachedData = fastMode ? _cachedFxFast : _cachedFxFull;
  if (cachedData) {
    const fxTex = uploadClampedFXArray(gl, cachedData, size, layerCount);
    return { fxTex, spriteMap: { ...DEFAULT_FX_SPRITES }, layerCount };
  }

  const data = new Uint8Array(size * size * layerCount * 4);
  const sliceBytes = size * size * 4;

  for (let l = 0; l < layerCount; l++) {
    const base = l * sliceBytes;
    const isBeam = l >= 25 && l <= 30;
    const isStarburst = l === 2 || l === 3 || l === 14 || l === 31 || l === 32;
    const isRing = l === 16 || l === 33;
    const isAlphaPuff = l >= 19 && l <= 24;
    for (let y = 0; y < size; y++) {
      const ny = (y + 0.5) / size - 0.5;
      for (let x = 0; x < size; x++) {
        const nx = (x + 0.5) / size - 0.5;
        const p = base + (y * size + x) * 4;
        if (isBeam) {
          const core = Math.pow(clamp(1.0 - Math.abs(ny) * 2.1, 0, 1), 1.7);
          const ripple = l === 26 || l === 27 ? 0.72 + 0.28 * tileNoise(x / size, y / size, 12, l + 101) : 1.0;
          const v = clamp(Math.round(core * ripple * 255), 0, 255);
          data[p] = v;
          data[p + 1] = v;
          data[p + 2] = v;
          data[p + 3] = v;
        } else {
          const dist = Math.hypot(nx, ny) * 2.0;
          let falloff = clamp(1.0 - dist, 0, 1);
          if (isRing) {
            falloff = Math.exp(-Math.pow((dist - 0.68) * 5.2, 2)) * clamp(1.05 - dist, 0, 1);
          } else if (isStarburst) {
            const ang = Math.atan2(ny, nx);
            const rays = Math.pow(0.5 + 0.5 * Math.cos(ang * (l === 3 ? 6 : 8)), 3.0);
            falloff = clamp(Math.pow(falloff, 2.2) * 1.15 + rays * Math.pow(falloff, 1.15) * 0.85, 0, 1);
          } else if (isAlphaPuff) {
            const n = tileNoise(x / size, y / size, 8, l + 201);
            falloff = clamp(falloff * (0.65 + 0.55 * n), 0, 1);
          } else {
            const n = tileNoise(x / size, y / size, 8, l + 301);
            falloff = Math.pow(falloff, 1.45) * (0.72 + 0.42 * n);
          }
          const a = clamp(Math.round(falloff * 255), 0, 255);
          data[p] = isAlphaPuff ? 255 : a;
          data[p + 1] = isAlphaPuff ? 255 : a;
          data[p + 2] = isAlphaPuff ? 255 : a;
          data[p + 3] = a;
        }
      }
    }
  }

  if (fastMode) {
    _cachedFxFast = data;
  } else {
    _cachedFxFull = data;
  }

  const fxTex = uploadClampedFXArray(gl, data, size, layerCount);
  return { fxTex, spriteMap: { ...DEFAULT_FX_SPRITES }, layerCount };
}

export async function loadDRXFXTextureArray(gl, manifest, loadImageElement = loadImageAsync) {
  const fxSheet = manifest?.fxTextureSheet;
  if (!fxSheet?.url || !fxSheet?.layerCount) return null;
  const img = await loadImageElement(fxSheet.url);
  const layerCount = fxSheet.layerCount;
  const cvs = document.createElement('canvas');
  cvs.width = TEX_SIZE;
  cvs.height = TEX_SIZE * layerCount;
  const ctx = cvs.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  const raw = ctx.getImageData(0, 0, cvs.width, cvs.height).data;
  const fxTex = uploadClampedFXArray(gl, raw, TEX_SIZE, layerCount);
  return {
    fxTex,
    spriteMap: { ...DEFAULT_FX_SPRITES, ...(manifest.fxSprites || {}) },
    layerCount,
  };
}

function uploadClampedFXArray(gl, data, size, layerCount) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
  gl.texImage3D(
    gl.TEXTURE_2D_ARRAY,
    0,
    gl.RGBA8,
    size,
    size,
    layerCount,
    0,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    data
  );
  gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
  return tex;
}
