// S2 Games Silverback Engine (.s2z ZIP Archive + SMDL .model + .tga Texture) Client-Side Parser
// Allows users who legally own/download Savage: Battle for Newerth, Savage XR, or Savage DRX
// to load original .s2z / .model / .tga assets directly into WebGL2 in browser memory (zero server upload).

import { MAT } from './textures.js';

const MAX_ARCHIVE_BYTES = 350 * 1024 * 1024; // 350 MB cap
const MAX_ZIP_ENTRIES = 4096;
const MAX_ENTRY_UNCOMPRESSED = 32 * 1024 * 1024; // 32 MB per asset cap

// Maps our internal rig/mesh keys to canonical Silverback .s2z model substrings
const CANONICAL_MODEL_MATCHERS = [
  { target: 'nomad', patterns: ['human_nomad', '/nomad/', 'nomad.model'] },
  { target: 'savage', patterns: ['human_savage', '/savage/', 'savage.model'] },
  { target: 'chaplain', patterns: ['human_chaplain', '/chaplain/', 'chaplain.model'] },
  { target: 'legionnaire', patterns: ['legionnaire', 'legionaire'] },
  { target: 'ballista', patterns: ['ballista'] },
  { target: 'catapult', patterns: ['catapult'] },
  { target: 'scavenger', patterns: ['scavenger', 'beast_scav'] },
  { target: 'stalker', patterns: ['stalker', 'beast_stalker'] },
  { target: 'summoner', patterns: ['summoner', 'shaman'] },
  { target: 'predator', patterns: ['predator'] },
  { target: 'behemoth', patterns: ['behemoth'] },
  { target: 'monkit', patterns: ['monkit', 'monkey'] },
  { target: 'chiprel', patterns: ['chiprel'] },
  { target: 'stronghold', patterns: ['stronghold', 'commandcenter'] },
  { target: 'lair', patterns: ['beast_lair', '/lair/', 'lair.model'] },
  { target: 'garrison', patterns: ['garrison'] },
  { target: 'sublair', patterns: ['sublair'] },
  { target: 'armory', patterns: ['armoury', 'armory', 'weaponsfacility'] },
  { target: 'tree', patterns: ['eden_tree', 'pine', 'oak_tree', 'tree1.model'] },
];

function readAscii(bytes, offset, len) {
  let out = '';
  const end = Math.min(bytes.length, offset + len);
  for (let i = offset; i < end; i++) {
    const c = bytes[i];
    if (c === 0) break;
    if (c >= 32 && c <= 126) out += String.fromCharCode(c);
  }
  return out;
}

// Parse binary SMDL (.model) chunked file (FourCC 'SMDL' followed by HEAD / BONE / MESH / VRTS / NRM1 / TEXC / FACE)
export function parseSMDLModel(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  const view = new DataView(arrayBuffer);
  if (bytes.length < 24) return null;

  const magic = readAscii(bytes, 0, 4);
  if (magic !== 'SMDL') return null;

  const positions = [];
  const normals = [];
  const colors = [];
  const uvMats = [];
  const indices = [];

  // Scan top-level and nested MESH sub-chunks safely
  let pos = 4;
  // Optional 4-byte version int after 'SMDL' if next 4 bytes are not uppercase ASCII FourCC
  const maybeTag = readAscii(bytes, 4, 4);
  if (!/^[A-Z0-9]{4}$/.test(maybeTag)) {
    pos = 8;
  }

  let curVerts = null;
  let curNorms = null;
  let curUVs = null;
  let curFaces = null;

  const flushSubmesh = () => {
    if (!curVerts || !curFaces || curVerts.length < 9 || curFaces.length < 3) {
      curVerts = null;
      curNorms = null;
      curUVs = null;
      curFaces = null;
      return;
    }
    const vCount = (curVerts.length / 3) | 0;
    const baseVertex = (positions.length / 3) | 0;
    for (let i = 0; i < vCount; i++) {
      // Silverback uses Z-up (X right, Y forward, Z up); convert to WebGL Y-up (X, Z, Y)
      const sx = curVerts[i * 3];
      const sy = curVerts[i * 3 + 1];
      const sz = curVerts[i * 3 + 2];
      positions.push(sx * 0.045, sz * 0.045, sy * 0.045);

      if (curNorms && curNorms.length >= (i + 1) * 3) {
        const nx = curNorms[i * 3];
        const ny = curNorms[i * 3 + 1];
        const nz = curNorms[i * 3 + 2];
        const nl = Math.hypot(nx, nz, ny) || 1;
        normals.push(nx / nl, nz / nl, ny / nl);
      } else {
        normals.push(0, 1, 0);
      }

      colors.push(0.86, 0.86, 0.86);
      const u = curUVs && curUVs.length >= (i + 1) * 2 ? curUVs[i * 2] : sx * 0.05;
      const v = curUVs && curUVs.length >= (i + 1) * 2 ? curUVs[i * 2 + 1] : sz * 0.05;
      uvMats.push(u, v, MAT.STONE_MASONRY);
    }

    for (let f = 0; f + 2 < curFaces.length; f += 3) {
      const i0 = curFaces[f];
      const i1 = curFaces[f + 1];
      const i2 = curFaces[f + 2];
      if (i0 < vCount && i1 < vCount && i2 < vCount) {
        indices.push(baseVertex + i0, baseVertex + i2, baseVertex + i1);
      }
    }

    curVerts = null;
    curNorms = null;
    curUVs = null;
    curFaces = null;
  };

  while (pos + 8 <= bytes.length) {
    const tag = readAscii(bytes, pos, 4);
    const chunkLen = view.getUint32(pos + 4, true);
    const dataStart = pos + 8;
    if (!/^[A-Z0-9_]{3,4}$/.test(tag) || chunkLen > bytes.length - dataStart) {
      pos += 4;
      continue;
    }

    if (tag === 'MESH') {
      flushSubmesh();
      // Step inside MESH container header if nested chunks follow, or advance normally
      curVerts = null;
    } else if (tag === 'VRTS') {
      // Some SMDL versions prefix VRTS with meshIdx (int32); detect float alignment
      const floatCount = (chunkLen / 4) | 0;
      const rem = floatCount % 3;
      const skipBytes = rem === 1 ? 4 : rem === 2 ? 8 : 0;
      const count = ((chunkLen - skipBytes) / 4) | 0;
      curVerts = new Float32Array(count);
      for (let i = 0; i < count; i++) {
        curVerts[i] = view.getFloat32(dataStart + skipBytes + i * 4, true);
      }
    } else if (tag === 'NRM1' || tag === 'NRML') {
      const floatCount = (chunkLen / 4) | 0;
      const rem = floatCount % 3;
      const skipBytes = rem === 1 ? 4 : rem === 2 ? 8 : 0;
      const count = ((chunkLen - skipBytes) / 4) | 0;
      curNorms = new Float32Array(count);
      for (let i = 0; i < count; i++) {
        curNorms[i] = view.getFloat32(dataStart + skipBytes + i * 4, true);
      }
    } else if (tag === 'TEXC' || tag === 'TEX1') {
      const floatCount = (chunkLen / 4) | 0;
      const skipBytes = floatCount % 2 === 1 ? 4 : 0;
      const count = ((chunkLen - skipBytes) / 4) | 0;
      curUVs = new Float32Array(count);
      for (let i = 0; i < count; i++) {
        curUVs[i] = view.getFloat32(dataStart + skipBytes + i * 4, true);
      }
    } else if (tag === 'FACE') {
      // Authentic Silverback model_s2.c FACE formats:
      // - v3: int32 meshIdx, int32 numFaces, uint8 idxBytes (1, 2, or 4) + indices
      // - v1/v2: int32 meshIdx, int32 numFaces + uint32[3*numFaces] or uint16[3*numFaces]
      // - Raw index buffer fallback (uint32 or uint16)
      curFaces = null;
      if (chunkLen >= 9) {
        const possibleFaces = view.getUint32(dataStart + 4, true);
        const idxBytes = bytes[dataStart + 8];
        if (
          possibleFaces > 0 &&
          (idxBytes === 1 || idxBytes === 2 || idxBytes === 4) &&
          possibleFaces * 3 * idxBytes + 9 === chunkLen
        ) {
          const offset = dataStart + 9;
          curFaces = new Uint32Array(possibleFaces * 3);
          for (let i = 0; i < possibleFaces * 3; i++) {
            curFaces[i] =
              idxBytes === 1
                ? bytes[offset + i]
                : idxBytes === 2
                  ? view.getUint16(offset + i * 2, true)
                  : view.getUint32(offset + i * 4, true);
          }
        }
      }
      if (!curFaces && chunkLen >= 8) {
        const possibleFaces = view.getUint32(dataStart + 4, true);
        const offset = dataStart + 8;
        if (possibleFaces > 0 && possibleFaces * 12 + 8 === chunkLen) {
          curFaces = new Uint32Array(possibleFaces * 3);
          for (let i = 0; i < possibleFaces * 3; i++) {
            curFaces[i] = view.getUint32(offset + i * 4, true);
          }
        } else if (possibleFaces > 0 && possibleFaces * 6 + 8 === chunkLen) {
          curFaces = new Uint32Array(possibleFaces * 3);
          for (let i = 0; i < possibleFaces * 3; i++) {
            curFaces[i] = view.getUint16(offset + i * 2, true);
          }
        } else if (possibleFaces > 0 && possibleFaces * 3 + 8 === chunkLen) {
          curFaces = new Uint32Array(possibleFaces * 3);
          for (let i = 0; i < possibleFaces * 3; i++) {
            curFaces[i] = bytes[offset + i];
          }
        }
      }
      if (!curFaces) {
        const looksLikeUint32 =
          chunkLen >= 12 &&
          chunkLen % 12 === 0 &&
          view.getUint16(dataStart + 2, true) === 0 &&
          view.getUint16(dataStart + 6, true) === 0;
        if (looksLikeUint32) {
          const n = (chunkLen / 4) | 0;
          curFaces = new Uint32Array(n);
          for (let i = 0; i < n; i++) curFaces[i] = view.getUint32(dataStart + i * 4, true);
        } else if (chunkLen % 6 === 0) {
          const n = (chunkLen / 2) | 0;
          curFaces = new Uint32Array(n);
          for (let i = 0; i < n; i++) curFaces[i] = view.getUint16(dataStart + i * 2, true);
        }
      }
    }

    pos = dataStart + chunkLen;
  }
  flushSubmesh();

  if (indices.length < 3) return null;
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    colors: new Float32Array(colors),
    uvMats: new Float32Array(uvMats),
    indices: new Uint32Array(indices),
  };
}

// Parse uncompressed / RLE Truevision .TGA textures used in Silverback .s2z archives
export function parseTGATexture(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  if (bytes.length < 18) return null;
  const idLen = bytes[0];
  const colorMapType = bytes[1];
  const imageType = bytes[2];
  if (colorMapType !== 0 || (imageType !== 2 && imageType !== 10)) return null;

  const width = bytes[12] | (bytes[13] << 8);
  const height = bytes[14] | (bytes[15] << 8);
  const bpp = bytes[16];
  const desc = bytes[17];
  if (width <= 0 || height <= 0 || width > 4096 || height > 4096) return null;
  if (bpp !== 24 && bpp !== 32) return null;

  const bytesPerPixel = bpp >> 3;
  const out = new Uint8Array(width * height * 4);
  let src = 18 + idLen;
  const pixelCount = width * height;

  if (imageType === 2) {
    if (src + pixelCount * bytesPerPixel > bytes.length) return null;
    for (let i = 0; i < pixelCount; i++) {
      out[i * 4] = bytes[src + 2];
      out[i * 4 + 1] = bytes[src + 1];
      out[i * 4 + 2] = bytes[src];
      out[i * 4 + 3] = bytesPerPixel === 4 ? bytes[src + 3] : 255;
      src += bytesPerPixel;
    }
  } else {
    // RLE compressed TGA (type 10)
    let p = 0;
    while (p < pixelCount && src < bytes.length) {
      const header = bytes[src++];
      const count = (header & 0x7f) + 1;
      if (header & 0x80) {
        if (src + bytesPerPixel > bytes.length) break;
        const b = bytes[src];
        const g = bytes[src + 1];
        const r = bytes[src + 2];
        const a = bytesPerPixel === 4 ? bytes[src + 3] : 255;
        src += bytesPerPixel;
        for (let k = 0; k < count && p < pixelCount; k++, p++) {
          out[p * 4] = r;
          out[p * 4 + 1] = g;
          out[p * 4 + 2] = b;
          out[p * 4 + 3] = a;
        }
      } else {
        for (let k = 0; k < count && p < pixelCount; k++, p++) {
          if (src + bytesPerPixel > bytes.length) break;
          out[p * 4] = bytes[src + 2];
          out[p * 4 + 1] = bytes[src + 1];
          out[p * 4 + 2] = bytes[src];
          out[p * 4 + 3] = bytesPerPixel === 4 ? bytes[src + 3] : 255;
          src += bytesPerPixel;
        }
      }
    }
  }

  // Flip vertically if origin is bottom-left (bit 5 of descriptor == 0)
  if ((desc & 0x20) === 0) {
    const rowBytes = width * 4;
    const tmp = new Uint8Array(rowBytes);
    for (let y = 0; y < height >> 1; y++) {
      const topOff = y * rowBytes;
      const botOff = (height - 1 - y) * rowBytes;
      tmp.set(out.subarray(topOff, topOff + rowBytes));
      out.copyWithin(topOff, botOff, botOff + rowBytes);
      out.set(tmp, botOff);
    }
  }

  return { width, height, rgba: out };
}

async function inflateRawBytes(compressedUint8, expectedLen) {
  if (typeof DecompressionStream === 'undefined') return null;
  if (expectedLen > MAX_ENTRY_UNCOMPRESSED) return null;
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  writer.write(compressedUint8);
  writer.close();

  const reader = ds.readable.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_ENTRY_UNCOMPRESSED) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    merged.set(c, off);
    off += c.byteLength;
  }
  return merged.buffer;
}

// Parse .s2z (ZIP Central Directory) safely in client memory
export async function importS2ZOrModelFile(file) {
  if (!file || file.size > MAX_ARCHIVE_BYTES) {
    return { ok: false, message: 'File exceeds 350 MB safety limit.', models: {}, textures: [] };
  }
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  const lowerName = (file.name || '').toLowerCase();

  // Direct standalone .model file
  if (lowerName.endsWith('.model') || readAscii(bytes, 0, 4) === 'SMDL') {
    const parsed = parseSMDLModel(buf);
    if (!parsed) return { ok: false, message: 'Could not parse SMDL .model geometry.', models: {}, textures: [] };
    const matched = CANONICAL_MODEL_MATCHERS.find((m) =>
      m.patterns.some((p) => lowerName.includes(p))
    );
    const key = matched ? matched.target : 'nomad';
    return {
      ok: true,
      message: `Loaded SMDL mesh (${parsed.indices.length / 3} tris) -> ${key}`,
      models: { [key]: parsed },
      textures: [],
    };
  }

  // Direct standalone .tga texture
  if (lowerName.endsWith('.tga')) {
    const tga = parseTGATexture(buf);
    if (!tga) return { ok: false, message: 'Unsupported TGA format.', models: {}, textures: [] };
    return {
      ok: true,
      message: `Loaded ${tga.width}x${tga.height} TGA texture`,
      models: {},
      textures: [tga],
    };
  }

  // .s2z / .zip archive: locate End of Central Directory (0x06054b50)
  const view = new DataView(buf);
  let eocdPos = -1;
  const minPos = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= minPos; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdPos = i;
      break;
    }
  }
  if (eocdPos < 0) {
    return { ok: false, message: 'Not a valid .s2z (ZIP) or SMDL .model file.', models: {}, textures: [] };
  }

  const totalEntries = Math.min(MAX_ZIP_ENTRIES, view.getUint16(eocdPos + 10, true));
  const cdOffset = view.getUint32(eocdPos + 16, true);
  let ptr = cdOffset;

  const loadedModels = {};
  const loadedTextures = [];

  for (let e = 0; e < totalEntries && ptr + 46 <= bytes.length; e++) {
    if (view.getUint32(ptr, true) !== 0x02014b50) break;
    const method = view.getUint16(ptr + 10, true);
    const compSize = view.getUint32(ptr + 20, true);
    const uncompSize = view.getUint32(ptr + 24, true);
    const nameLen = view.getUint16(ptr + 28, true);
    const extraLen = view.getUint16(ptr + 30, true);
    const commentLen = view.getUint16(ptr + 32, true);
    const localHeaderOff = view.getUint32(ptr + 42, true);

    const entryName = readAscii(bytes, ptr + 46, nameLen).toLowerCase().replace(/\\/g, '/');
    ptr += 46 + nameLen + extraLen + commentLen;

    if (entryName.includes('..') || uncompSize === 0 || uncompSize > MAX_ENTRY_UNCOMPRESSED) {
      continue;
    }

    const wantedMatcher = entryName.endsWith('.model')
      ? CANONICAL_MODEL_MATCHERS.find(
          (m) => !loadedModels[m.target] && m.patterns.some((p) => entryName.includes(p))
        )
      : null;
    const wantedTga =
      loadedTextures.length < 4 &&
      entryName.endsWith('.tga') &&
      (entryName.includes('grass') || entryName.includes('rock') || entryName.includes('stone'));

    if (!wantedMatcher && !wantedTga) continue;
    if (localHeaderOff + 30 > bytes.length) continue;
    if (view.getUint32(localHeaderOff, true) !== 0x04034b50) continue;

    const lNameLen = view.getUint16(localHeaderOff + 26, true);
    const lExtraLen = view.getUint16(localHeaderOff + 28, true);
    const dataStart = localHeaderOff + 30 + lNameLen + lExtraLen;
    if (dataStart + compSize > bytes.length) continue;

    let rawEntryBuf = null;
    if (method === 0) {
      rawEntryBuf = buf.slice(dataStart, dataStart + uncompSize);
    } else if (method === 8) {
      rawEntryBuf = await inflateRawBytes(bytes.subarray(dataStart, dataStart + compSize), uncompSize);
    }
    if (!rawEntryBuf) continue;

    if (wantedMatcher) {
      const mdl = parseSMDLModel(rawEntryBuf);
      if (mdl) loadedModels[wantedMatcher.target] = mdl;
    } else if (wantedTga) {
      const tga = parseTGATexture(rawEntryBuf);
      if (tga) loadedTextures.push(tga);
    }
  }

  const mCount = Object.keys(loadedModels).length;
  const tCount = loadedTextures.length;
  if (mCount === 0 && tCount === 0) {
    return {
      ok: false,
      message: 'Scanned .s2z archive, but no matching SMDL .model or .tga entries were found.',
      models: {},
      textures: [],
    };
  }
  return {
    ok: true,
    message: `Imported ${mCount} original SMDL model(s) & ${tCount} TGA texture(s) from ${file.name}!`,
    models: loadedModels,
    textures: loadedTextures,
  };
}
