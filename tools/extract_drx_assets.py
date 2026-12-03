#!/usr/bin/env python3
"""
Savage DRX — Official Silverback Archive (.s2z / SMDL .model / S3TC .s2g / .tga / .hm / .objpos) Extractor.

Extracts 1:1 authentic 3D meshes, modular armor & melee attachments, upscaled S3TC/TGA textures,
terrain heightmaps & splat megatextures, overhead radar maps, GUI icons, and .ogg audio from
the official Savage DRX open-source release archive into `public/assets/`.
"""

from __future__ import annotations

import argparse
import io
import json
import math
import os
import posixpath
import shutil
import struct
import time
import zipfile
import zlib

DEFAULT_ZIP = "/Users/xrasschaert/.gemini/antigravity/brain/7292968f-5b20-47f7-aa26-84523f091502/scratch/savage-drx.zip"
PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ASSETS_DIR = os.path.join(PROJECT_ROOT, "public", "assets")

# Silverback engine world & model scale constants verified from silverback.bin disassembly:
# - World tile spacing = 100.0 Silverback units (64x64 -> 6400 units -> 320m at SB_TO_METERS = 0.05)
# - geom_modelScale = 0.5 -> SMDL vertex unit to meters = 0.5 * 0.05 = 0.025
SB_TO_METERS = 0.05
SMDL_TO_METERS = 0.020  # Official geom_modelScale (0.4) * SB_TO_METERS (0.05) = 0.020 m/SMDL unit

TEX_SIZE = 256
MAX_LAYERS_PER_SHEET = 32
ANIM_TEX_WIDTH = 1024


# ============================================================================
# 1. PURE-PYTHON PNG ENCODER & S3TC (.s2g DXT1/DXT3/DXT5) + .TGA DECODER
# ============================================================================

def encode_png_rgba(width: int, height: int, rgba: bytes | bytearray) -> bytes:
    """Encode raw top-down RGBA8 buffer into standard PNG bytes using stdlib zlib."""
    stride = width * 4
    raw_rows = bytearray((stride + 1) * height)
    pos = 0
    for y in range(height):
        raw_rows[pos] = 0  # Filter type 0 (None)
        pos += 1
        row_start = y * stride
        raw_rows[pos : pos + stride] = rgba[row_start : row_start + stride]
        pos += stride

    def chunk(tag: bytes, payload: bytes) -> bytes:
        crc = zlib.crc32(tag)
        crc = zlib.crc32(payload, crc) & 0xFFFFFFFF
        return struct.pack(">I", len(payload)) + tag + payload + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    compressed = zlib.compress(bytes(raw_rows), level=6)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", compressed) + chunk(b"IEND", b"")


def _rgb565_to_rgb888(c: int) -> tuple[int, int, int]:
    r = ((c >> 11) & 0x1F) * 255 // 31
    g = ((c >> 5) & 0x3F) * 255 // 63
    b = (c & 0x1F) * 255 // 31
    return r, g, b


def decode_s2g(data: bytes) -> tuple[int, int, bytearray]:
    """
    Decode Silverback S2Graphic (.s2g) mip-0 S3TC DXT1/DXT3/DXT5 texture to RGBA8.
    Header verified from _Z18Bitmap_LoadS2GFileP6file_sPhhPiP8bitmap_t @ 0x6d360.
    """
    if len(data) < 29 or data[:9] != b"S2Graphic":
        raise ValueError("Invalid S2Graphic magic")
    width, height, fmt = struct.unpack("<III", data[11:23])
    data_size = struct.unpack("<I", data[25:29])[0]
    comp = memoryview(data)[29 : 29 + data_size]

    out = bytearray(width * height * 4)
    bx_count = max(1, (width + 3) // 4)
    by_count = max(1, (height + 3) // 4)

    is_dxt1 = fmt in (0x83F0, 0x83F1)
    has_1bit_alpha = fmt == 0x83F1
    is_dxt3 = fmt == 0x83F2
    is_dxt5 = fmt == 0x83F3
    if not (is_dxt1 or is_dxt3 or is_dxt5):
        raise ValueError(f"Unsupported S2G internalFormat: {hex(fmt)}")

    block_bytes = 8 if is_dxt1 else 16
    off = 0
    alphas = [255] * 16

    for by in range(by_count):
        py_base = by * 4
        for bx in range(bx_count):
            px_base = bx * 4
            if off + block_bytes > len(comp):
                break

            if is_dxt3:
                a_bits = int.from_bytes(comp[off : off + 8], "little")
                for i in range(16):
                    alphas[i] = ((a_bits >> (i * 4)) & 0xF) * 17
                c_off = off + 8
            elif is_dxt5:
                a0 = comp[off]
                a1 = comp[off + 1]
                a_lut = [a0, a1, 0, 0, 0, 0, 0, 0]
                if a0 > a1:
                    a_lut[2] = (6 * a0 + 1 * a1) // 7
                    a_lut[3] = (5 * a0 + 2 * a1) // 7
                    a_lut[4] = (4 * a0 + 3 * a1) // 7
                    a_lut[5] = (3 * a0 + 4 * a1) // 7
                    a_lut[6] = (2 * a0 + 5 * a1) // 7
                    a_lut[7] = (1 * a0 + 6 * a1) // 7
                else:
                    a_lut[2] = (4 * a0 + 1 * a1) // 5
                    a_lut[3] = (3 * a0 + 2 * a1) // 5
                    a_lut[4] = (2 * a0 + 3 * a1) // 5
                    a_lut[5] = (1 * a0 + 4 * a1) // 5
                    a_lut[6] = 0
                    a_lut[7] = 255
                a_idx_bits = int.from_bytes(comp[off + 2 : off + 8], "little")
                for i in range(16):
                    alphas[i] = a_lut[(a_idx_bits >> (i * 3)) & 0x7]
                c_off = off + 8
            else:
                c_off = off

            c0, c1, c_bits = struct.unpack_from("<HHI", comp, c_off)
            r0, g0, b0 = _rgb565_to_rgb888(c0)
            r1, g1, b1 = _rgb565_to_rgb888(c1)

            if is_dxt1 and c0 <= c1:
                colors = (
                    (r0, g0, b0, 255),
                    (r1, g1, b1, 255),
                    ((r0 + r1) >> 1, (g0 + g1) >> 1, (b0 + b1) >> 1, 255),
                    (0, 0, 0, 0 if has_1bit_alpha else 255),
                )
            else:
                colors = (
                    (r0, g0, b0, 255),
                    (r1, g1, b1, 255),
                    ((2 * r0 + r1) // 3, (2 * g0 + g1) // 3, (2 * b0 + b1) // 3, 255),
                    ((r0 + 2 * r1) // 3, (g0 + 2 * g1) // 3, (b0 + 2 * b1) // 3, 255),
                )

            for i in range(16):
                py = py_base + (i >> 2)
                px = px_base + (i & 3)
                if px < width and py < height:
                    c_idx = (c_bits >> (i * 2)) & 0x3
                    cr, cg, cb, ca = colors[c_idx]
                    dst = (py * width + px) * 4
                    out[dst] = cr
                    out[dst + 1] = cg
                    out[dst + 2] = cb
                    out[dst + 3] = ca if is_dxt1 else alphas[i]

            off += block_bytes

    return width, height, out


def decode_tga(data: bytes) -> tuple[int, int, bytearray]:
    """Decode uncompressed or RLE 8/24/32-bit TGA image into top-down RGBA8."""
    if len(data) < 18:
        raise ValueError("TGA header too short")
    id_len = data[0]
    cmap_type = data[1]
    img_type = data[2]
    cmap_len = struct.unpack_from("<H", data, 5)[0]
    cmap_bpp = data[7]
    width, height = struct.unpack_from("<HH", data, 12)
    bpp = data[16]
    desc = data[17]
    top_origin = bool(desc & 0x20)

    pos = 18 + id_len
    if cmap_type == 1:
        pos += cmap_len * max(1, cmap_bpp // 8)

    bytes_pp = max(1, bpp // 8)
    total_px = width * height
    raw_px = bytearray(total_px * 4)

    def read_pixel(p: int) -> tuple[int, int, int, int]:
        if bytes_pp == 4:
            return data[p + 2], data[p + 1], data[p], data[p + 3]
        if bytes_pp == 3:
            return data[p + 2], data[p + 1], data[p], 255
        if bytes_pp == 2:
            v = struct.unpack_from("<H", data, p)[0]
            return ((v >> 10) & 31) * 255 // 31, ((v >> 5) & 31) * 255 // 31, (v & 31) * 255 // 31, 255
        g = data[p]
        return g, g, g, 255

    if img_type in (2, 3):
        for i in range(total_px):
            if pos + bytes_pp > len(data):
                break
            r, g, b, a = read_pixel(pos)
            pos += bytes_pp
            o = i * 4
            raw_px[o] = r
            raw_px[o + 1] = g
            raw_px[o + 2] = b
            raw_px[o + 3] = a
    elif img_type in (10, 11):
        i = 0
        while i < total_px and pos < len(data):
            hdr = data[pos]
            pos += 1
            count = (hdr & 0x7F) + 1
            if hdr & 0x80:
                if pos + bytes_pp > len(data):
                    break
                r, g, b, a = read_pixel(pos)
                pos += bytes_pp
                for _ in range(count):
                    if i >= total_px:
                        break
                    o = i * 4
                    raw_px[o] = r
                    raw_px[o + 1] = g
                    raw_px[o + 2] = b
                    raw_px[o + 3] = a
                    i += 1
            else:
                for _ in range(count):
                    if i >= total_px or pos + bytes_pp > len(data):
                        break
                    r, g, b, a = read_pixel(pos)
                    pos += bytes_pp
                    o = i * 4
                    raw_px[o] = r
                    raw_px[o + 1] = g
                    raw_px[o + 2] = b
                    raw_px[o + 3] = a
                    i += 1
    else:
        raise ValueError(f"Unsupported TGA image type {img_type}")

    if top_origin:
        return width, height, raw_px

    flipped = bytearray(total_px * 4)
    row_bytes = width * 4
    for y in range(height):
        src_y = height - 1 - y
        flipped[y * row_bytes : (y + 1) * row_bytes] = raw_px[src_y * row_bytes : (src_y + 1) * row_bytes]
    return width, height, flipped


def decode_png_rgba(data: bytes) -> tuple[int, int, bytearray]:
    """Decode an 8-bit PNG (RGB, RGBA, Grayscale, Gray+Alpha, or Palette) into top-down RGBA8."""
    if len(data) < 33 or data[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError("Invalid PNG signature")
    pos = 8
    width = height = bit_depth = color_type = 0
    plte = b""
    trns = b""
    idat_parts: list[bytes] = []
    while pos + 8 <= len(data):
        clen = struct.unpack_from(">I", data, pos)[0]
        ctype = data[pos + 4 : pos + 8]
        cdata = data[pos + 8 : pos + 8 + clen]
        pos += 12 + clen
        if ctype == b"IHDR":
            width, height, bit_depth, color_type = struct.unpack_from(">IIBB", cdata, 0)
        elif ctype == b"PLTE":
            plte = cdata
        elif ctype == b"tRNS":
            trns = cdata
        elif ctype == b"IDAT":
            idat_parts.append(cdata)
        elif ctype == b"IEND":
            break
    if bit_depth != 8 or width <= 0 or height <= 0:
        raise ValueError(f"Unsupported PNG format ({width}x{height}, depth={bit_depth}, type={color_type})")

    channels = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}.get(color_type)
    if channels is None:
        raise ValueError(f"Unsupported PNG color_type={color_type}")

    raw = zlib.decompress(b"".join(idat_parts))
    stride = width * channels
    recon = bytearray(height * stride)
    prev_row = bytearray(stride)
    src = 0
    for y in range(height):
        ftype = raw[src]
        src += 1
        row = bytearray(raw[src : src + stride])
        src += stride
        if ftype == 1:  # Sub
            for i in range(channels, stride):
                row[i] = (row[i] + row[i - channels]) & 0xFF
        elif ftype == 2:  # Up
            for i in range(stride):
                row[i] = (row[i] + prev_row[i]) & 0xFF
        elif ftype == 3:  # Average
            for i in range(stride):
                left = row[i - channels] if i >= channels else 0
                row[i] = (row[i] + ((left + prev_row[i]) >> 1)) & 0xFF
        elif ftype == 4:  # Paeth
            for i in range(stride):
                a = row[i - channels] if i >= channels else 0
                b = prev_row[i]
                c = prev_row[i - channels] if i >= channels else 0
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                pr = a if (pa <= pb and pa <= pc) else (b if pb <= pc else c)
                row[i] = (row[i] + pr) & 0xFF
        recon[y * stride : (y + 1) * stride] = row
        prev_row = row

    out = bytearray(width * height * 4)
    total_px = width * height
    if color_type == 6:
        out[:] = recon[: total_px * 4]
    elif color_type == 2:
        for i in range(total_px):
            s = i * 3
            d = i * 4
            out[d] = recon[s]
            out[d + 1] = recon[s + 1]
            out[d + 2] = recon[s + 2]
            out[d + 3] = 255
    elif color_type == 4:
        for i in range(total_px):
            g = recon[i * 2]
            d = i * 4
            out[d] = out[d + 1] = out[d + 2] = g
            out[d + 3] = recon[i * 2 + 1]
    elif color_type == 0:
        for i in range(total_px):
            g = recon[i]
            d = i * 4
            out[d] = out[d + 1] = out[d + 2] = g
            out[d + 3] = 255
    elif color_type == 3:
        for i in range(total_px):
            idx = recon[i]
            ps = idx * 3
            d = i * 4
            out[d] = plte[ps] if ps + 2 < len(plte) else 0
            out[d + 1] = plte[ps + 1] if ps + 2 < len(plte) else 0
            out[d + 2] = plte[ps + 2] if ps + 2 < len(plte) else 0
            out[d + 3] = trns[idx] if idx < len(trns) else 255
    return width, height, out


def resize_and_upscale_rgba(w: int, h: int, rgba: bytearray, target_w: int, target_h: int, sharpen: bool = True) -> bytearray:
    """Resize RGBA8 image to (target_w, target_h) with bilinear sampling + crisp detail sharpening."""
    if w == target_w and h == target_h:
        return bytearray(rgba)

    # Fast exact 2x2 downsample path when w == 2*target_w and h == 2*target_h
    if w == target_w * 2 and h == target_h * 2:
        out = bytearray(target_w * target_h * 4)
        for ty in range(target_h):
            sy0 = ty * 2
            sy1 = sy0 + 1
            for tx in range(target_w):
                sx0 = tx * 2
                sx1 = sx0 + 1
                p00 = (sy0 * w + sx0) * 4
                p10 = (sy0 * w + sx1) * 4
                p01 = (sy1 * w + sx0) * 4
                p11 = (sy1 * w + sx1) * 4
                dst = (ty * target_w + tx) * 4
                out[dst] = (rgba[p00] + rgba[p10] + rgba[p01] + rgba[p11]) >> 2
                out[dst + 1] = (rgba[p00 + 1] + rgba[p10 + 1] + rgba[p01 + 1] + rgba[p11 + 1]) >> 2
                out[dst + 2] = (rgba[p00 + 2] + rgba[p10 + 2] + rgba[p01 + 2] + rgba[p11 + 2]) >> 2
                out[dst + 3] = (rgba[p00 + 3] + rgba[p10 + 3] + rgba[p01 + 3] + rgba[p11 + 3]) >> 2
        return out

    # Bilinear resample with wrap-around for seamless tileable textures
    out = bytearray(target_w * target_h * 4)
    scale_x = w / target_w
    scale_y = h / target_h
    for ty in range(target_h):
        fy = (ty + 0.5) * scale_y - 0.5
        iy0 = int(math.floor(fy)) % h
        iy1 = (iy0 + 1) % h
        wy = fy - math.floor(fy)
        iwy = 1.0 - wy
        for tx in range(target_w):
            fx = (tx + 0.5) * scale_x - 0.5
            ix0 = int(math.floor(fx)) % w
            ix1 = (ix0 + 1) % w
            wx = fx - math.floor(fx)
            iwx = 1.0 - wx

            p00 = (iy0 * w + ix0) * 4
            p10 = (iy0 * w + ix1) * 4
            p01 = (iy1 * w + ix0) * 4
            p11 = (iy1 * w + ix1) * 4
            w00 = iwx * iwy
            w10 = wx * iwy
            w01 = iwx * wy
            w11 = wx * wy

            dst = (ty * target_w + tx) * 4
            for c in range(4):
                val = (
                    rgba[p00 + c] * w00
                    + rgba[p10 + c] * w10
                    + rgba[p01 + c] * w01
                    + rgba[p11 + c] * w11
                )
                out[dst + c] = max(0, min(255, int(val + 0.5)))

    if sharpen and (w < target_w or h < target_h):
        # Light unsharp mask on RGB to restore crisp hand-painted edges after upscaling
        sharp = bytearray(out)
        amount = 0.36
        for ty in range(target_h):
            ym = ((ty - 1) % target_h) * target_w
            yc = ty * target_w
            yp = ((ty + 1) % target_h) * target_w
            for tx in range(target_w):
                xm = (tx - 1) % target_w
                xp = (tx + 1) % target_w
                c_off = (yc + tx) * 4
                n_offs = ((ym + tx) * 4, (yp + tx) * 4, (yc + xm) * 4, (yc + xp) * 4)
                for ch in range(3):
                    center = out[c_off + ch]
                    avg_n = (out[n_offs[0] + ch] + out[n_offs[1] + ch] + out[n_offs[2] + ch] + out[n_offs[3] + ch]) * 0.25
                    boosted = center + (center - avg_n) * amount
                    sharp[c_off + ch] = max(0, min(255, int(boosted + 0.5)))
        return sharp

    return out


# ============================================================================
# 2. VIRTUAL FILE SYSTEM OVER SAVAGE DRX .S2Z ARCHIVES
# ============================================================================

class SavageVFS:
    def __init__(self, outer_zip_path: str) -> None:
        self.outer_zf = zipfile.ZipFile(outer_zip_path, "r")
        self.outer_map: dict[str, str] = {}
        for name in self.outer_zf.namelist():
            idx = name.find("/game/")
            if idx >= 0:
                rel = name[idx + 6 :].lstrip("/")
                self.outer_map[rel.lower()] = name

        # Mount core game archives in Silverback priority order (newerth.s2z overrides savage0.s2z)
        self.archives: list[tuple[str, zipfile.ZipFile, dict[str, str]]] = []
        for s2z_rel in ("newerth.s2z", "savage0.s2z"):
            full_entry = self.outer_map.get(s2z_rel.lower())
            if full_entry:
                zbytes = self.outer_zf.read(full_entry)
                sub_zf = zipfile.ZipFile(io.BytesIO(zbytes), "r")
                lower_idx = {fn.lstrip("/").lower(): fn for fn in sub_zf.namelist() if not fn.endswith("/")}
                self.archives.append((s2z_rel, sub_zf, lower_idx))

    def read_file(self, vpath: str) -> bytes | None:
        norm = posixpath.normpath(vpath.replace("\\", "/").lstrip("/"))
        while norm.startswith("../"):
            norm = norm[3:]
        if norm.startswith("game/"):
            norm = norm[5:]
        key = norm.lower()
        for _, zf, idx in self.archives:
            if key in idx:
                return zf.read(idx[key])
        if key in self.outer_map:
            return self.outer_zf.read(self.outer_map[key])
        return None

    def open_world_s2z(self, map_name: str) -> zipfile.ZipFile:
        key = f"world/{map_name}.s2z".lower()
        entry = self.outer_map[key]
        return zipfile.ZipFile(io.BytesIO(self.outer_zf.read(entry)), "r")

    def decode_image(self, vpath: str, search_dir: str = "") -> tuple[int, int, bytearray, str] | None:
        """Resolve a .tga / .s2g texture reference (trying .s2g first like Silverback) and decode RGBA8."""
        clean = vpath.strip().strip('"').replace("\\", "/")
        while "/../" in clean:
            clean = clean.split("/../", 1)[1]
        if clean.startswith("../"):
            clean = clean[3:]
        clean = clean.lstrip("/")
        if clean.startswith("game/"):
            clean = clean[5:]

        base_no_ext, ext = posixpath.splitext(clean)
        candidates = []
        if "/" in clean:
            candidates.extend([base_no_ext + ".s2g", base_no_ext + ".tga", base_no_ext + ".png", clean])
        else:
            if search_dir:
                sd = search_dir.strip("/")
                candidates.extend([
                    f"{sd}/{base_no_ext}.s2g",
                    f"{sd}/{base_no_ext}.tga",
                    f"{sd}/{base_no_ext}.png",
                    f"{sd}/{clean}",
                ])
                parent = posixpath.dirname(sd)
                if parent:
                    candidates.extend([
                        f"{parent}/{base_no_ext}.s2g",
                        f"{parent}/{base_no_ext}.tga",
                        f"{parent}/{base_no_ext}.png",
                    ])
            candidates.extend([
                f"textures/{base_no_ext}.s2g",
                f"textures/{base_no_ext}.tga",
                f"textures/{base_no_ext}.png",
                base_no_ext + ".s2g",
                base_no_ext + ".tga",
                base_no_ext + ".png",
            ])

        for cand in candidates:
            raw = self.read_file(cand)
            if raw is not None:
                if raw[:8] == b"\x89PNG\r\n\x1a\n" or cand.lower().endswith(".png"):
                    w, h, rgba = decode_png_rgba(raw)
                    return w, h, rgba, cand.lower()
                if raw[:9] == b"S2Graphic" or cand.lower().endswith(".s2g"):
                    w, h, rgba = decode_s2g(raw)
                    return w, h, rgba, cand.lower()
                if cand.lower().endswith(".tga"):
                    w, h, rgba = decode_tga(raw)
                    return w, h, rgba, cand.lower()
        return None


# ============================================================================
# 3. SMDL 3D MODEL PARSER + SKELETAL PART CLASSIFIER + TEXTURE REGISTRY
# ============================================================================

class TextureRegistry:
    def __init__(self, vfs: SavageVFS) -> None:
        self.vfs = vfs
        self.layer_by_key: dict[str, int] = {}
        self.layers: list[dict] = []
        self.additive_luminance_alpha: bool = False

        # Reserve layers 0..4 for universal PBR terrain/water/fallback textures using real Savage DRX tiles!
        reserved = [
            ("terrain_grass", "textures/terrain/tiledgrassroads/handgrass2.s2g"),
            ("terrain_rock", "textures/terrain/canyon_wall/ng_canyon_rocks.s2g"),
            ("stone_wall", "models/human/buildings/t_mud_wall_256x256.s2g"),
            ("terrain_wheat", "textures/terrain/wheat/nm_wheatbright.s2g"),
            ("water_ripples", "models/beast/buildings/t_1_bwfast.s2g"),
        ]
        for alias, path in reserved:
            self.register_path(path, search_dir="", force_alias=alias)

    def register_path(self, tex_ref: str, search_dir: str = "", force_alias: str | None = None) -> tuple[int, bool]:
        decoded = self.vfs.decode_image(tex_ref, search_dir=search_dir)
        if decoded is None:
            # Fallback to stone_wall layer 2
            return 2, False
        w, h, rgba, resolved_key = decoded
        if self.additive_luminance_alpha and ("1_nl_" in resolved_key or "t_1_nl_" in resolved_key):
            cache_key = force_alias or f"{resolved_key}#add_alpha"
        else:
            cache_key = force_alias or resolved_key
        if cache_key in self.layer_by_key:
            idx = self.layer_by_key[cache_key]
            return idx, self.layers[idx]["alphaCutout"]

        if self.additive_luminance_alpha and ("1_nl_" in resolved_key or "t_1_nl_" in resolved_key):
            rgba = bytearray(rgba)
            for p in range(0, len(rgba), 4):
                lum = max(rgba[p], rgba[p + 1], rgba[p + 2])
                rgba[p + 3] = min(255, int(lum * 1.55))

        # Detect alpha cutout (e.g. pine foliage, oak leaves, flags, catapult ropes)
        total_px = w * h
        transparent_px = 0
        semi_px = 0
        for i in range(3, len(rgba), 4):
            a = rgba[i]
            if a < 90:
                transparent_px += 1
            elif a < 220:
                semi_px += 1
        alpha_cutout = (transparent_px > total_px * 0.04)

        resized = resize_and_upscale_rgba(w, h, rgba, TEX_SIZE, TEX_SIZE, sharpen=True)
        idx = len(self.layers)
        self.layer_by_key[cache_key] = idx
        self.layers.append({
            "index": idx,
            "path": resolved_key,
            "origSize": [w, h],
            "alphaCutout": alpha_cutout,
            "rgba256": resized,
        })
        return idx, alpha_cutout


def _classify_bone_name(bname: str) -> int:
    """
    Map Silverback bone names to GPU vertex animation partId:
      1 = torso/head/spine, 2 = legL, 3 = legR, 4 = armL, 5 = armR
    """
    low = bname.lower()
    is_left = (" l " in low) or low.endswith(" l") or ("left" in low) or ("_l" in low) or ("meleel" in low) or ("rangedl" in low)
    is_right = (" r " in low) or low.endswith(" r") or ("right" in low) or ("_r" in low) or ("meleer" in low) or ("rangedr" in low)

    if any(k in low for k in ("thigh", "calf", "foot", "toe", "leg", "knee", "ankle")):
        if is_left:
            return 2
        if is_right:
            return 3
    if any(k in low for k in ("upperarm", "forearm", "hand", "finger", "clavicle", "melee", "ranged", "arm", "wrist", "weapon")):
        if is_left:
            return 4
        if is_right:
            return 5
    return 1


def _mat4_mul(a: list[float] | tuple[float, ...], b: list[float] | tuple[float, ...]) -> list[float]:
    """Multiply two column-major 4x4 matrices: out = a * b."""
    return [
        a[0] * b[0] + a[4] * b[1] + a[8] * b[2] + a[12] * b[3],
        a[1] * b[0] + a[5] * b[1] + a[9] * b[2] + a[13] * b[3],
        a[2] * b[0] + a[6] * b[1] + a[10] * b[2] + a[14] * b[3],
        a[3] * b[0] + a[7] * b[1] + a[11] * b[2] + a[15] * b[3],
        a[0] * b[4] + a[4] * b[5] + a[8] * b[6] + a[12] * b[7],
        a[1] * b[4] + a[5] * b[5] + a[9] * b[6] + a[13] * b[7],
        a[2] * b[4] + a[6] * b[5] + a[10] * b[6] + a[14] * b[7],
        a[3] * b[4] + a[7] * b[5] + a[11] * b[6] + a[15] * b[7],
        a[0] * b[8] + a[4] * b[9] + a[8] * b[10] + a[12] * b[11],
        a[1] * b[8] + a[5] * b[9] + a[9] * b[10] + a[13] * b[11],
        a[2] * b[8] + a[6] * b[9] + a[10] * b[10] + a[14] * b[11],
        a[3] * b[8] + a[7] * b[9] + a[11] * b[10] + a[15] * b[11],
        a[0] * b[12] + a[4] * b[13] + a[8] * b[14] + a[12] * b[15],
        a[1] * b[12] + a[5] * b[13] + a[9] * b[14] + a[13] * b[15],
        a[2] * b[12] + a[6] * b[13] + a[10] * b[14] + a[14] * b[15],
        a[3] * b[12] + a[7] * b[13] + a[11] * b[14] + a[15] * b[15],
    ]


def _det3_col_major(m: list[float] | tuple[float, ...]) -> float:
    return (
        m[0] * (m[5] * m[10] - m[6] * m[9])
        - m[4] * (m[1] * m[10] - m[2] * m[9])
        + m[8] * (m[1] * m[6] - m[2] * m[5])
    )


def _m_get_axis(pitch: float, roll: float, yaw: float, tx: float, ty: float, tz: float, sc: float = 1.0) -> list[float]:
    """Exact Silverback M_GetAxis + scale + translation in column-major 4x4 layout."""
    rp = math.radians(pitch)
    rr = math.radians(roll)
    ry = math.radians(yaw)
    sp, cp = math.sin(rp), math.cos(rp)
    sr, cr = math.sin(rr), math.cos(rr)
    sy, cy = math.sin(ry), math.cos(ry)
    return [
        (cy * cr - sy * sp * sr) * sc,
        (cy * sp * sr + sy * cr) * sc,
        (-cp * sr) * sc,
        0.0,
        (-sy * cp) * sc,
        (cy * cp) * sc,
        sp * sc,
        0.0,
        (cy * sr + sy * sp * cr) * sc,
        (sy * sr - cy * sp * cr) * sc,
        (cp * cr) * sc,
        0.0,
        tx,
        ty,
        tz,
        1.0,
    ]


def parse_clip_raw(data: bytes) -> dict:
    """
    Parse a Silverback CL1P (.clip) skeletal keyframe file.
    Verified from Geom_ParseClipHeader @ 0xc6c80 and Geom_ParseBoneMotionBlock @ 0xc7680.
    """
    if len(data) < 12 or data[:4] != b"CLIP":
        raise ValueError("Invalid CLIP header")
    pos = 4
    num_bones = 0
    num_frames = 1
    tracks: dict[str, dict[int, tuple]] = {}

    while pos + 8 <= len(data):
        tag = data[pos : pos + 4].decode("latin1")
        clen = struct.unpack_from("<I", data, pos + 4)[0]
        pay = memoryview(data)[pos + 8 : pos + 8 + clen]
        pos += 8 + clen

        if tag == "head" and len(pay) >= 12:
            _, num_bones, num_frames = struct.unpack_from("<iii", pay, 0)
            num_frames = max(1, num_frames)
        elif tag == "bmtn" and len(pay) >= 44:
            bname = bytes(pay[0:32]).split(b"\x00", 1)[0].decode("latin1")
            _, key_type, num_keys = struct.unpack_from("<iii", pay, 32)
            if num_keys <= 0 or key_type < 0 or key_type > 7:
                continue
            if key_type == 6:
                if 44 + num_keys <= len(pay):
                    vals = struct.unpack_from(f"<{num_keys}B", pay, 44)
                    tracks.setdefault(bname, {})[key_type] = vals
            else:
                if 44 + num_keys * 4 <= len(pay):
                    vals = struct.unpack_from(f"<{num_keys}f", pay, 44)
                    tracks.setdefault(bname, {})[key_type] = vals

    return {"numBones": num_bones, "numFrames": num_frames, "tracks": tracks}


def parse_smdl_raw(data: bytes) -> dict:
    if len(data) < 16 or data[:4] != b"SMDL":
        raise ValueError("Invalid SMDL header")
    pos = 4
    bones: list[str] = []
    bones_full: list[dict] = []
    meshes: dict[int, dict] = {}
    head_info = {}

    while pos + 8 <= len(data):
        tag = data[pos : pos + 4].decode("latin1")
        clen = struct.unpack_from("<I", data, pos + 4)[0]
        pay = memoryview(data)[pos + 8 : pos + 8 + clen]
        pos += 8 + clen

        if tag == "head" and len(pay) >= 44:
            ver, nm, ns, nsurf, nb, x0, y0, z0, x1, y1, z1 = struct.unpack_from("<iiiiiffffff", pay, 0)
            head_info = {"version": ver, "numMeshes": nm, "numBones": nb, "bmin": [x0, y0, z0], "bmax": [x1, y1, z1]}
        elif tag == "bone":
            nb = len(pay) // 164
            for i in range(nb):
                bo = i * 164
                parent = struct.unpack_from("<i", pay, bo)[0]
                raw_name = bytes(pay[bo + 4 : bo + 36]).split(b"\x00", 1)[0].decode("latin1")
                inv = list(struct.unpack_from("<16f", pay, bo + 36))
                base = list(struct.unpack_from("<16f", pay, bo + 100))
                bones.append(raw_name)
                bones_full.append({
                    "index": i,
                    "parent": parent,
                    "name": raw_name,
                    "inv": inv,
                    "base": base,
                    "detNeg": _det3_col_major(base) < 0.0,
                })
            for b in bones_full:
                p = b["parent"]
                if 0 <= p < len(bones_full):
                    b["localBind"] = _mat4_mul(bones_full[p]["inv"], b["base"])
                else:
                    b["localBind"] = list(b["base"])
        elif tag == "mesh" and len(pay) >= 136:
            mi = struct.unpack_from("<i", pay, 0)[0]
            mname = bytes(pay[4:36]).split(b"\x00", 1)[0].decode("latin1")
            shader = bytes(pay[36:100]).split(b"\x00", 1)[0].decode("latin1")
            mode, nv = struct.unpack_from("<ii", pay, 100)
            bonelink = struct.unpack_from("<i", pay, 132)[0]
            meshes[mi] = {
                "index": mi,
                "name": mname,
                "shader": shader,
                "mode": mode,
                "numVerts": nv,
                "bonelink": bonelink,
                "vrts": [],
                "nrml": [],
                "texc": [],
                "colr": [],
                "faces": [],
                "partIds": [],
                "boneWeights": [],
            }
        elif tag == "vrts" and len(pay) >= 4:
            mi = struct.unpack_from("<i", pay, 0)[0]
            nv = (len(pay) - 4) // 12
            if mi in meshes:
                meshes[mi]["vrts"] = [struct.unpack_from("<fff", pay, 4 + i * 12) for i in range(nv)]
        elif tag == "nrml" and len(pay) >= 4:
            mi = struct.unpack_from("<i", pay, 0)[0]
            nv = (len(pay) - 4) // 12
            if mi in meshes:
                meshes[mi]["nrml"] = [struct.unpack_from("<fff", pay, 4 + i * 12) for i in range(nv)]
        elif tag == "texc" and len(pay) >= 4:
            mi = struct.unpack_from("<i", pay, 0)[0]
            nv = (len(pay) - 4) // 8
            if mi in meshes:
                meshes[mi]["texc"] = [struct.unpack_from("<ff", pay, 4 + i * 8) for i in range(nv)]
        elif tag == "colr" and len(pay) >= 4:
            mi = struct.unpack_from("<i", pay, 0)[0]
            nv = (len(pay) - 4) // 4
            if mi in meshes:
                meshes[mi]["colr"] = [
                    (pay[4 + i * 4] / 255.0, pay[4 + i * 4 + 1] / 255.0, pay[4 + i * 4 + 2] / 255.0)
                    for i in range(nv)
                ]
        elif tag == "face" and len(pay) >= 8:
            mi, nf = struct.unpack_from("<ii", pay, 0)
            if mi in meshes and nf > 0 and len(pay) >= 8 + nf * 12:
                meshes[mi]["faces"] = [struct.unpack_from("<iii", pay, 8 + i * 12) for i in range(nf)]
        elif tag == "lnk1" and len(pay) >= 8:
            mi, nv = struct.unpack_from("<ii", pay, 0)
            if mi in meshes:
                off = 8
                p_ids = []
                b_weights = []
                for _ in range(nv):
                    if off + 4 > len(pay):
                        break
                    nw = struct.unpack_from("<i", pay, off)[0]
                    off += 4
                    if nw <= 0 or nw > 32 or off + nw * 8 > len(pay):
                        p_ids.append(1)
                        b_weights.append([])
                        continue
                    ws = struct.unpack_from(f"<{nw}f", pay, off)
                    off += nw * 4
                    bis = struct.unpack_from(f"<{nw}i", pay, off)
                    off += nw * 4
                    pairs = list(zip(bis, ws))
                    b_weights.append(pairs)
                    best_bi, _ = max(pairs, key=lambda kv: kv[1])
                    bname = bones[best_bi] if 0 <= best_bi < len(bones) else ""
                    p_ids.append(_classify_bone_name(bname))
                meshes[mi]["partIds"] = p_ids
                meshes[mi]["boneWeights"] = b_weights
        elif tag == "lnk2" and len(pay) >= 8:
            # Single-bone per-vertex link table (shields, Predator helmet, Catapult crewman!)
            mi, nv = struct.unpack_from("<ii", pay, 0)
            if mi in meshes and nv > 0 and len(pay) >= 8 + nv * 4:
                bis = struct.unpack_from(f"<{nv}i", pay, 8)
                meshes[mi]["boneWeights"] = [[(bi, 1.0)] for bi in bis]
                meshes[mi]["partIds"] = [
                    _classify_bone_name(bones[bi] if 0 <= bi < len(bones) else "")
                    for bi in bis
                ]

    return {"head": head_info, "bones": bones, "bonesFull": bones_full, "meshes": meshes}


CANONICAL_CLIP_SPEC = [
    ("idle", ["idle"], True),
    ("walk", ["walk_fwd", "run_fwd", "idle"], True),
    ("walk_bag", ["walk_with_bag", "walk_fwd", "run_fwd", "idle"], True),
    ("run_fwd", ["run_fwd", "walk_fwd", "idle"], True),
    ("run_back", ["run_back", "walk_back", "run_fwd", "walk_fwd", "idle"], True),
    ("strafe_left", ["run_left", "walk_left", "run_fwd", "walk_fwd", "idle"], True),
    ("strafe_right", ["run_right", "walk_right", "run_fwd", "walk_fwd", "idle"], True),
    ("sprint", ["sprint_fwd", "run_fwd", "walk_fwd", "idle"], True),
    ("jump", ["jump_up_mid", "jump_mid_fwd", "jump_start_fwd", "run_fwd", "idle"], False),
    ("melee_1", ["melee_1", "melee_2", "weapon_fire_1", "idle"], False),
    ("melee_2", ["melee_2", "melee_1", "weapon_fire_1", "idle"], False),
    ("melee_3", ["melee_3", "melee_4", "melee_1", "weapon_fire_1", "idle"], False),
    ("block", ["block", "idle"], False),
    ("ranged_idle", ["weapon_idle_1", "weapon_idle_2", "weapon_idle_3", "idle"], True),
    ("ranged_fire", ["weapon_fire_1", "weapon_fire_2", "weapon_fire_3", "melee_1", "idle"], False),
    ("construct", ["construct", "construct_1", "melee_1", "idle"], True),
    ("mine", ["mine", "mine_1", "construct", "melee_1", "idle"], True),
    ("wound", ["wounded_fwd", "wounded_left", "wounded_right", "wounded_back", "idle"], False),
    ("death", ["death_generic", "death_fwd", "death_back", "idle"], False),
]


def _find_pelvis_bone_index(bones_full: list[dict]) -> int:
    for i, b in enumerate(bones_full):
        nm = b["name"].lower()
        if nm in ("bip01", "bip01 pelvis", "pelvis"):
            return i
    for i, b in enumerate(bones_full):
        if "bip01" in b["name"].lower() or "pelvis" in b["name"].lower() or "root" in b["name"].lower():
            return i
    return 0


def _eval_bone_world_pos_webgl(
    bones_full: list[dict],
    clip_tracks: dict[str, dict[int, tuple]],
    clip_frame: int,
    bone_idx: int,
    unit_scale: float,
) -> tuple[float, float, float]:
    world_memo: dict[int, list[float]] = {}

    def get_world(bi: int) -> list[float]:
        if bi in world_memo:
            return world_memo[bi]
        b = bones_full[bi]
        tr = None if b["detNeg"] else clip_tracks.get(b["name"])
        if tr:
            def kv(kt: int, default: float) -> float:
                arr = tr.get(kt)
                return float(arr[clip_frame % len(arr)]) if arr else default

            loc = _m_get_axis(
                kv(3, 0.0),
                kv(4, 0.0),
                kv(5, 0.0),
                kv(0, 0.0),
                kv(1, 0.0),
                kv(2, 0.0),
                kv(7, 1.0),
            )
        else:
            loc = b["localBind"]
        p = b["parent"]
        res = _mat4_mul(get_world(p), loc) if (0 <= p < len(bones_full) and p != bi) else loc
        world_memo[bi] = res
        return res

    w = get_world(max(0, min(len(bones_full) - 1, bone_idx)))
    return unit_scale * w[12], unit_scale * w[14], -unit_scale * w[13]


def _eval_frame_skin_rows(
    bones_full: list[dict],
    clip_tracks: dict[str, dict[int, tuple]],
    clip_frame: int,
    unit_scale: float,
    ground_shift_y: float = 0.0,
    shift_x: float = 0.0,
    shift_z: float = 0.0,
) -> list[float]:
    """
    Evaluate 12 conjugated WebGL Y-up skinning floats (3 RGBA32F rows) per bone for `clip_frame`.
    """
    world_memo: dict[int, list[float]] = {}

    def get_world(bi: int) -> list[float]:
        if bi in world_memo:
            return world_memo[bi]
        b = bones_full[bi]
        tr = None if b["detNeg"] else clip_tracks.get(b["name"])
        if tr:
            def kv(kt: int, default: float) -> float:
                arr = tr.get(kt)
                return float(arr[clip_frame % len(arr)]) if arr else default

            loc = _m_get_axis(
                kv(3, 0.0),
                kv(4, 0.0),
                kv(5, 0.0),
                kv(0, 0.0),
                kv(1, 0.0),
                kv(2, 0.0),
                kv(7, 1.0),
            )
        else:
            loc = b["localBind"]

        p = b["parent"]
        if 0 <= p < len(bones_full) and p != bi:
            res = _mat4_mul(get_world(p), loc)
        else:
            res = loc
        world_memo[bi] = res
        return res

    s = unit_scale
    out_floats: list[float] = []
    for bi, b in enumerate(bones_full):
        S = _mat4_mul(get_world(bi), b["inv"])
        # Conjugated to WebGL Y-up meters: wx = s*vx, wy = s*vz, wz = -s*vy
        out_floats.extend((
            S[0], S[8], -S[4], s * S[12] + shift_x,
            S[2], S[10], -S[6], s * S[14] + ground_shift_y,
            -S[1], -S[9], S[5], -s * S[13] + shift_z,
        ))
    return out_floats


def compile_rig_animations(
    vfs: SavageVFS,
    main_path: str,
    bones_full: list[dict],
    unit_scale: float,
    positions: list[float],
    bone_indices: list[int],
    bone_weights: list[int],
    melee_bone_idx: int = -1,
) -> tuple[dict, list[float]] | None:
    """
    Parse `<model_stem>.anim` and referenced `.clip` files, ground `idle` frame 0 flush at y = 0.0m,
    and bake deduplicatedRGBA32F skinning matrices for all 19 canonical animation states.
    """
    if not bones_full:
        return None
    mdir = posixpath.dirname(main_path)
    stem = posixpath.splitext(posixpath.basename(main_path))[0]
    anim_bytes = vfs.read_file(f"{mdir}/{stem}.anim")
    if anim_bytes is None:
        return None

    clip_cache: dict[str, dict] = {}

    def resolve_clip(clip_rel: str) -> tuple[str, dict] | None:
        clean = clip_rel.strip().strip('"').replace("\\", "/")
        cands = [f"{mdir}/{clean}", f"{mdir}/clip/{posixpath.basename(clean)}", clean]
        for c in cands:
            ck = c.lower()
            if ck in clip_cache:
                return ck, clip_cache[ck]
            raw = vfs.read_file(c)
            if raw is not None and raw[:4] == b"CLIP":
                parsed_c = parse_clip_raw(raw)
                clip_cache[ck] = parsed_c
                return ck, parsed_c
        return None

    raw_anims: dict[str, dict] = {}
    for raw_line in anim_bytes.decode("latin1").splitlines():
        line = raw_line.split("//", 1)[0].strip()
        if not line:
            continue
        parts = line.split()
        if len(parts) < 3 or parts[0].lower() != "makeanim":
            continue
        aname = parts[1].lower()
        resolved = resolve_clip(parts[2])
        if resolved is None:
            continue
        ckey, cdata = resolved
        total_f = cdata["numFrames"]
        try:
            sf = int(float(parts[3])) if len(parts) > 3 else 0
            nf = int(float(parts[4])) if len(parts) > 4 else 0
            fps = float(parts[5]) if len(parts) > 5 else 30.0
        except ValueError:
            continue
        sf = max(0, min(total_f - 1, sf))
        if nf <= 0:
            nf = max(1, total_f - sf)
        else:
            nf = max(1, min(total_f - sf, nf))
        if fps <= 0.0:
            fps = 30.0
        raw_anims[aname] = {"clipKey": ckey, "clip": cdata, "start": sf, "count": nf, "fps": fps}

    if not raw_anims:
        return None

    # Grounding shift: evaluate idle frame 0 and place lowest body vertex at y = 0.000m
    idle_src = raw_anims.get("idle") or next(iter(raw_anims.values()))
    idle_rows = _eval_frame_skin_rows(bones_full, idle_src["clip"]["tracks"], idle_src["start"], unit_scale, 0.0)
    nv = len(positions) // 3
    min_posed_y = 1e9
    for vi in range(nv):
        b0 = bone_indices[vi * 4]
        if melee_bone_idx >= 0 and b0 == melee_bone_idx and bone_weights[vi * 4] == 255:
            continue
        px, py, pz = positions[vi * 3], positions[vi * 3 + 1], positions[vi * 3 + 2]
        wy = 0.0
        for k in range(4):
            wt = bone_weights[vi * 4 + k] / 255.0
            if wt <= 0.0:
                continue
            bi = bone_indices[vi * 4 + k]
            r1_off = bi * 12 + 4
            wy += wt * (
                idle_rows[r1_off] * px
                + idle_rows[r1_off + 1] * py
                + idle_rows[r1_off + 2] * pz
                + idle_rows[r1_off + 3]
            )
        if wy < min_posed_y:
            min_posed_y = wy

    ground_shift_y = max(-0.40, min(0.40, -min_posed_y)) if min_posed_y < 1e8 else 0.0
    pelvis_bi = _find_pelvis_bone_index(bones_full)
    idle_px, _, idle_pz = _eval_bone_world_pos_webgl(
        bones_full, idle_src["clip"]["tracks"], idle_src["start"], pelvis_bi, unit_scale
    )
    stabilize_locomotion_set = {
        "walk",
        "walk_bag",
        "run_fwd",
        "run_back",
        "strafe_left",
        "strafe_right",
        "sprint",
    }

    # Bake deduplicated frame ranges across the 19 canonical clips
    slice_map: dict[tuple[str, int, int, int, bool], tuple[int, int]] = {}
    rig_floats: list[float] = []
    rig_total_frames = 0
    clips_out: dict[str, dict] = {}
    fallback_any = next(iter(raw_anims.values()))

    for canon_name, candidates, loop_flag in CANONICAL_CLIP_SPEC:
        chosen = None
        for cand in candidates:
            if cand in raw_anims:
                chosen = raw_anims[cand]
                break
        if chosen is None:
            chosen = fallback_any

        orig_nf = chosen["count"]
        stride = 3 if orig_nf >= 180 else (2 if orig_nf >= 80 else 1)
        stabilize_xy = bool(loop_flag and canon_name in stabilize_locomotion_set)
        slice_key = (chosen["clipKey"], chosen["start"], orig_nf, stride, stabilize_xy)

        if slice_key not in slice_map:
            sample_indices = list(range(0, orig_nf, stride))
            if orig_nf > 1 and sample_indices[-1] != orig_nf - 1 and not loop_flag:
                sample_indices.append(orig_nf - 1)
            local_start = rig_total_frames
            for off_f in sample_indices:
                cf = chosen["start"] + off_f
                sx_corr = 0.0
                sz_corr = 0.0
                if stabilize_xy:
                    # cl_bipedHack: remove root-bone horizontal drift on in-place locomotion loops
                    # so strafing & sprinting never lurch off entity center and snap on loop wrap!
                    cpx, _, cpz = _eval_bone_world_pos_webgl(
                        bones_full, chosen["clip"]["tracks"], cf, pelvis_bi, unit_scale
                    )
                    dx = cpx - idle_px
                    dz = cpz - idle_pz
                    keep_x = max(-0.02, min(0.02, dx * 0.10))
                    keep_z = max(-0.02, min(0.02, dz * 0.10))
                    sx_corr = keep_x - dx
                    sz_corr = keep_z - dz
                frame_floats = _eval_frame_skin_rows(
                    bones_full,
                    chosen["clip"]["tracks"],
                    cf,
                    unit_scale,
                    ground_shift_y,
                    sx_corr,
                    sz_corr,
                )
                rig_floats.extend(frame_floats)
            baked_nf = len(sample_indices)
            slice_map[slice_key] = (local_start, baked_nf)
            rig_total_frames += baked_nf

        baked_start, baked_nf = slice_map[slice_key]
        eff_fps = round(chosen["fps"] / stride, 3)
        clips_out[canon_name] = {
            "startFrame": baked_start,
            "numFrames": baked_nf,
            "fps": eff_fps,
            "loop": loop_flag,
        }

    for fv in rig_floats:
        if not math.isfinite(fv):
            raise RuntimeError(f"Non-finite animation float in {main_path}")

    rig_meta = {
        "numBones": len(bones_full),
        "numFrames": rig_total_frames,
        "bones": [b["name"] for b in bones_full],
        "clips": clips_out,
    }
    return rig_meta, rig_floats


def compile_building_idle_rig(
    vfs: SavageVFS,
    main_path: str,
    bones_full: list[dict],
    unit_scale: float,
) -> tuple[dict, list[float]] | None:
    """
    Compile authentic Silverback `.anim` + `.clip` looping idle animation for static structures
    (e.g. elec_tower, mag_tower, chem_tower, electric, magnetic, chemical, outpost_upgrade).
    Stored in `manifest["buildingRigs"]` so `manifest["rigs"]` (18 character rigs) stays untouched.
    """
    if not bones_full:
        return None
    mdir = posixpath.dirname(main_path)
    stem = posixpath.splitext(posixpath.basename(main_path))[0]
    anim_cands = [f"{mdir}/{stem}.anim"]
    if stem == "outpost":
        anim_cands.insert(0, f"{mdir}/outpost_upgrade.anim")
    anim_bytes = None
    for ac in anim_cands:
        anim_bytes = vfs.read_file(ac)
        if anim_bytes is not None:
            break
    if anim_bytes is None:
        return None

    chosen_idle = None
    for raw_line in anim_bytes.decode("latin1", errors="replace").splitlines():
        line = raw_line.split("//", 1)[0].strip()
        if not line:
            continue
        parts = line.split()
        if len(parts) < 3 or parts[0].lower() != "makeanim":
            continue
        if parts[1].lower() != "idle":
            continue
        clean = parts[2].strip().strip('"').replace("\\", "/")
        cdata = None
        for cc in (f"{mdir}/{clean}", f"{mdir}/clip/{posixpath.basename(clean)}", clean):
            raw_c = vfs.read_file(cc)
            if raw_c is not None and raw_c[:4] == b"CLIP":
                cdata = parse_clip_raw(raw_c)
                break
        if cdata is None or cdata["numFrames"] <= 2:
            continue
        total_f = cdata["numFrames"]
        sf = int(float(parts[3])) if len(parts) > 3 else 0
        nf = int(float(parts[4])) if len(parts) > 4 else 0
        fps = float(parts[5]) if len(parts) > 5 else 20.0
        sf = max(0, min(total_f - 1, sf))
        nf = max(1, total_f - sf) if nf <= 0 else max(1, min(total_f - sf, nf))
        if nf <= 2:
            continue
        chosen_idle = {"clip": cdata, "start": sf, "count": nf, "fps": fps if fps > 0 else 20.0}
        break

    if chosen_idle is None:
        return None

    rig_floats: list[float] = []
    nf = chosen_idle["count"]
    for off_f in range(nf):
        cf = chosen_idle["start"] + off_f
        rig_floats.extend(_eval_frame_skin_rows(bones_full, chosen_idle["clip"]["tracks"], cf, unit_scale, 0.0))

    meta = {
        "numBones": len(bones_full),
        "numFrames": nf,
        "fps": round(chosen_idle["fps"], 3),
        "loop": True,
    }
    return meta, rig_floats


def rasterize_walk_surface_template(compiled: dict, kind: str) -> dict:
    """
    Rasterize upward-facing compiled SMDL triangles (in WebGL local Y-up meters) onto a compact
    2D height grid `(lx, lz) -> max walkable ly` so players & AI walk smoothly on 3D `stairs`,
    `rope_bridge02` catenary planks, and `mossrock_flat` boulders!
    """
    pos = compiled["positions"]
    idx = compiled["indices"]
    cell = 0.55
    min_ny = 0.38 if kind == "stairs" else 0.52
    max_ly_cap = 1.04 if kind == "rope_bridge02" else 999.0
    max_abs_lx = 1.52 if kind == "rope_bridge02" else 999.0

    tris: list[tuple[float, float, float, float, float, float, float, float, float]] = []
    lx_min, lx_max = 1e9, -1e9
    lz_min, lz_max = 1e9, -1e9
    for i in range(0, len(idx), 3):
        i0, i1, i2 = idx[i] * 3, idx[i + 1] * 3, idx[i + 2] * 3
        x0, y0, z0 = pos[i0], pos[i0 + 1], pos[i0 + 2]
        x1, y1, z1 = pos[i1], pos[i1 + 1], pos[i1 + 2]
        x2, y2, z2 = pos[i2], pos[i2 + 1], pos[i2 + 2]
        if max(y0, y1, y2) > max_ly_cap:
            continue
        if max(abs(x0), abs(x1), abs(x2)) > max_abs_lx:
            continue
        ux, uy, uz = x1 - x0, y1 - y0, z1 - z0
        vx, vy, vz = x2 - x0, y2 - y0, z2 - z0
        nx = uy * vz - uz * vy
        ny = uz * vx - ux * vz
        nz = ux * vy - uy * vx
        nl = math.sqrt(nx * nx + ny * ny + nz * nz)
        if nl < 1e-6 or abs(ny) / nl < min_ny:
            continue
        tris.append((x0, y0, z0, x1, y1, z1, x2, y2, z2))
        lx_min = min(lx_min, x0, x1, x2)
        lx_max = max(lx_max, x0, x1, x2)
        lz_min = min(lz_min, z0, z1, z2)
        lz_max = max(lz_max, z0, z1, z2)

    pad = cell
    ox = round(lx_min - pad, 3)
    oz = round(lz_min - pad, 3)
    cols = max(3, int(math.ceil((lx_max - lx_min + 2 * pad) / cell)) + 1)
    rows = max(3, int(math.ceil((lz_max - lz_min + 2 * pad) / cell)) + 1)
    SENT = -9999.0
    grid = [SENT] * (cols * rows)

    for x0, y0, z0, x1, y1, z1, x2, y2, z2 in tris:
        c0 = max(0, int(math.floor((min(x0, x1, x2) - ox) / cell)))
        c1 = min(cols - 1, int(math.ceil((max(x0, x1, x2) - ox) / cell)))
        r0 = max(0, int(math.floor((min(z0, z1, z2) - oz) / cell)))
        r1 = min(rows - 1, int(math.ceil((max(z0, z1, z2) - oz) / cell)))
        denom = (z1 - z2) * (x0 - x2) + (x2 - x1) * (z0 - z2)
        if abs(denom) < 1e-7:
            continue
        inv_d = 1.0 / denom
        for r in range(r0, r1 + 1):
            pz = oz + r * cell
            for c in range(c0, c1 + 1):
                px = ox + c * cell
                w0 = ((z1 - z2) * (px - x2) + (x2 - x1) * (pz - z2)) * inv_d
                w1 = ((z2 - z0) * (px - x2) + (x0 - x2) * (pz - z2)) * inv_d
                w2 = 1.0 - w0 - w1
                if w0 >= -0.06 and w1 >= -0.06 and w2 >= -0.06:
                    py = w0 * y0 + w1 * y1 + w2 * y2
                    gi = r * cols + c
                    if py > grid[gi]:
                        grid[gi] = py

    # Seal narrow inter-plank gaps (1-cell morphological bridge fill) so footsteps never dip between planks
    for _ in range(2 if kind in ("rope_bridge02", "stairs") else 1):
        nxt = list(grid)
        for r in range(1, rows - 1):
            for c in range(1, cols - 1):
                gi = r * cols + c
                if grid[gi] > -9000.0:
                    continue
                nbrs = [
                    grid[(r - 1) * cols + c],
                    grid[(r + 1) * cols + c],
                    grid[r * cols + (c - 1)],
                    grid[r * cols + (c + 1)],
                ]
                valid = [v for v in nbrs if v > -9000.0]
                if len(valid) >= 2:
                    nxt[gi] = sum(valid) / len(valid)
        grid = nxt

    return {
        "kind": kind,
        "ox": ox,
        "oz": oz,
        "cell": cell,
        "cols": cols,
        "rows": rows,
        "heights": [round(v, 3) if v > -9000.0 else None for v in grid],
    }


def compile_game_model(
    vfs: SavageVFS,
    tex_reg: TextureRegistry,
    spec: dict,
    fx_filter: str = "all",
    vm_bounds_ref: tuple[float, float, float, float] | None = None,
) -> dict:
    """
    Compile a base SMDL .model (+ optional modular armor .models + attached melee weapon .model)
    into WebGL2 Y-up vertex arrays with 4-bone GPU skinning weights and baked .clip animations.
    """
    main_path = spec["path"]
    raw_bytes = vfs.read_file(main_path)
    if raw_bytes is None:
        raise RuntimeError(f"Missing required SMDL model: {main_path}")
    parsed = parse_smdl_raw(raw_bytes)
    model_dir = posixpath.dirname(main_path)

    unit_scale = float(spec.get("scale", 1.0)) * SMDL_TO_METERS
    kind = spec.get("kind", "static")  # 'character' | 'tree' | 'viewmodel' | 'static'

    positions: list[float] = []
    normals: list[float] = []
    colors: list[float] = []
    uv_mats: list[float] = []
    bone_indices: list[int] = []
    bone_weights: list[int] = []
    indices: list[int] = []
    has_cutout = False

    bone_accum: dict[str, list[float]] = {
        "hipL": [0.0, 0.0, 0.0, 0.0],
        "hipR": [0.0, 0.0, 0.0, 0.0],
        "shoulderL": [0.0, 0.0, 0.0, 0.0],
        "shoulderR": [0.0, 0.0, 0.0, 0.0],
        "handR": [0.0, 0.0, 0.0, 0.0],
    }
    bones = parsed["bones"]
    bones_full = parsed["bonesFull"]
    building_rig_compiled = compile_building_idle_rig(vfs, main_path, bones_full, unit_scale) if kind == "static" else None
    has_rig = (kind in ("character", "viewmodel") or building_rig_compiled is not None) and len(bones_full) > 0
    base_bone_by_name = {b["name"]: b for b in bones_full}
    base_bone_by_name_lower = {b["name"].lower(): b for b in bones_full}

    def to_webgl_pos(vx: float, vy: float, vz: float) -> tuple[float, float, float]:
        return vx * unit_scale, vz * unit_scale, -vy * unit_scale

    def to_webgl_nrm(nx: float, ny: float, nz: float) -> tuple[float, float, float]:
        ln = math.hypot(nx, ny, nz)
        if ln < 1e-6:
            return 0.0, 1.0, 0.0
        return nx / ln, nz / ln, -ny / ln

    all_raw_z = [
        v[2]
        for m in parsed["meshes"].values()
        if m["faces"]
        for v in m["vrts"]
    ]
    min_raw_z = min(all_raw_z) if all_raw_z else 0.0
    max_raw_z = max(all_raw_z) if all_raw_z else 1.0
    # Skinned characters keep exact raw SMDL bind coordinates and ground via idle frame 0!
    z_ground_shift = 0.0 if has_rig else (-min_raw_z if kind == "character" and min_raw_z > -10.0 else 0.0)

    def _pack_top4_weights(raw_pairs: list[tuple[int, float]]) -> tuple[tuple[int, int, int, int], tuple[int, int, int, int]]:
        merged: dict[int, float] = {}
        max_bi = max(0, len(bones_full) - 1)
        for bi, bw in raw_pairs:
            if bw > 1e-5:
                cbi = max(0, min(255, min(max_bi, int(bi))))
                merged[cbi] = merged.get(cbi, 0.0) + float(bw)
        if not merged:
            return (0, 0, 0, 0), (255, 0, 0, 0)
        top = sorted(merged.items(), key=lambda kv: kv[1], reverse=True)[:4]
        total = sum(w for _, w in top)
        if total <= 1e-6:
            return (top[0][0], 0, 0, 0), (255, 0, 0, 0)
        idxs = [0, 0, 0, 0]
        wgts = [0, 0, 0, 0]
        for k, (bi, bw) in enumerate(top):
            idxs[k] = bi
            wgts[k] = max(0, min(255, int(round((bw / total) * 255.0))))
        wgts[0] = max(0, min(255, 255 - (wgts[1] + wgts[2] + wgts[3])))
        return (idxs[0], idxs[1], idxs[2], idxs[3]), (wgts[0], wgts[1], wgts[2], wgts[3])

    def append_smdl_meshes(
        smdl_dict: dict,
        sdir: str,
        forced_part: int | None = None,
        bone_remap: dict[int, int] | None = None,
        bone_rebind_mats: dict[int, list[float]] | None = None,
        forced_bone: int | None = None,
        raw_xform: list[float] | None = None,
    ) -> None:
        nonlocal has_cutout
        sub_bones = smdl_dict["bones"]
        for mi in sorted(smdl_dict["meshes"].keys()):
            m = smdl_dict["meshes"][mi]
            if not m["faces"] or not m["vrts"]:
                continue
            shd = m["shader"].strip()
            if shd.lower() in ("null.tga", "invisible.tga"):
                continue

            shd_low = shd.lower()
            mname_low = m["name"].lower()
            # Official Silverback64 skips untextured 3ds Max Biped rig helper boxes (Bip01*) in viewmodels (e.g. fire_staff.model)
            if mname_low.startswith("bip01") or (kind == "viewmodel" and not shd):
                continue
            if kind in ("static", "viewmodel") and fx_filter != "all":
                is_vm_flash = kind == "viewmodel" and (
                    mname_low.startswith("weapon_effects")
                    or "strataglow" in shd_low
                    or "muzzle" in shd_low
                )
                is_nl_fx = ("1_nl_" in shd_low) or ("t_1_nl_" in shd_low) or mname_low.startswith("_nohit_")
                if fx_filter == "solid" and (is_nl_fx or is_vm_flash):
                    continue
                if fx_filter == "fx_only" and (not is_nl_fx or is_vm_flash):
                    continue

            tex_layer, is_cut = tex_reg.register_path(shd, search_dir=sdir)
            if (kind in ("character", "viewmodel") or forced_part == 5) and fx_filter != "fx_only":
                if (
                    any(
                        tok in shd_low
                        for tok in (
                            "healglow",
                            "ecoglow",
                            "strataglow",
                            "stratamagic",
                            "beastfireglow",
                            "flametip",
                            "muzzle",
                            "disruptor_glow",
                            "1_nl_elec0000",
                            "1_nl_",
                        )
                    )
                    or mname_low.startswith("weapon_effects")
                ):
                    continue
            if is_cut:
                has_cutout = True

            v_base = len(positions) // 3
            nv = len(m["vrts"])
            nrm_list = m["nrml"]
            uv_list = m["texc"]
            col_list = m["colr"]
            pids = m["partIds"]
            bws = m["boneWeights"]
            bonelink = m["bonelink"]

            use_vcol = False
            if len(col_list) == nv:
                avg_c = sum(c[0] + c[1] + c[2] for c in col_list[: min(32, nv)]) / max(1, min(32, nv) * 3)
                if avg_c > 0.12:
                    use_vcol = True

            for vi in range(nv):
                vx, vy, vz = m["vrts"][vi]
                rebind_pairs: list[tuple[int, float]] | None = None
                if bone_rebind_mats is not None:
                    if vi < len(bws) and bws[vi]:
                        valid_p = [(abi, bw) for abi, bw in bws[vi] if abi in bone_rebind_mats and bw > 1e-5]
                        if valid_p:
                            tot_w = sum(bw for _, bw in valid_p)
                            rebind_pairs = [(abi, bw / tot_w) for abi, bw in valid_p]
                    elif 0 <= bonelink < len(sub_bones) and bonelink in bone_rebind_mats:
                        rebind_pairs = [(bonelink, 1.0)]

                if rebind_pairs is not None and bone_rebind_mats is not None:
                    rx = ry = rz = 0.0
                    for abi, nw in rebind_pairs:
                        rm = bone_rebind_mats[abi]
                        rx += nw * (rm[0] * vx + rm[4] * vy + rm[8] * vz + rm[12])
                        ry += nw * (rm[1] * vx + rm[5] * vy + rm[9] * vz + rm[13])
                        rz += nw * (rm[2] * vx + rm[6] * vy + rm[10] * vz + rm[14])
                    vx, vy, vz = rx, ry, rz
                elif raw_xform is not None:
                    tx = raw_xform[0] * vx + raw_xform[4] * vy + raw_xform[8] * vz + raw_xform[12]
                    ty = raw_xform[1] * vx + raw_xform[5] * vy + raw_xform[9] * vz + raw_xform[13]
                    tz = raw_xform[2] * vx + raw_xform[6] * vy + raw_xform[10] * vz + raw_xform[14]
                    vx, vy, vz = tx, ty, tz
                vz += z_ground_shift

                wx, wy, wz = to_webgl_pos(vx, vy, vz)
                positions.extend((wx, wy, wz))

                if vi < len(nrm_list):
                    nx, ny, nz = nrm_list[vi]
                    if rebind_pairs is not None and bone_rebind_mats is not None:
                        rnx = rny = rnz = 0.0
                        for abi, nw in rebind_pairs:
                            rm = bone_rebind_mats[abi]
                            rnx += nw * (rm[0] * nx + rm[4] * ny + rm[8] * nz)
                            rny += nw * (rm[1] * nx + rm[5] * ny + rm[9] * nz)
                            rnz += nw * (rm[2] * nx + rm[6] * ny + rm[10] * nz)
                        nx, ny, nz = rnx, rny, rnz
                    elif raw_xform is not None:
                        tnx = raw_xform[0] * nx + raw_xform[4] * ny + raw_xform[8] * nz
                        tny = raw_xform[1] * nx + raw_xform[5] * ny + raw_xform[9] * nz
                        tnz = raw_xform[2] * nx + raw_xform[6] * ny + raw_xform[10] * nz
                        nx, ny, nz = tnx, tny, tnz
                    wnx, wny, wnz = to_webgl_nrm(nx, ny, nz)
                else:
                    wnx, wny, wnz = 0.0, 1.0, 0.0
                normals.extend((wnx, wny, wnz))

                if use_vcol:
                    cr, cg, cb = col_list[vi]
                    colors.extend((0.45 + 0.55 * cr, 0.45 + 0.55 * cg, 0.45 + 0.55 * cb))
                else:
                    colors.extend((1.0, 1.0, 1.0))

                if vi < len(uv_list):
                    u, v = uv_list[vi]
                else:
                    u, v = 0.0, 0.0

                if forced_part is not None:
                    part_id = forced_part
                elif kind == "tree":
                    part_id = 6 if (vz > max(20.0, max_raw_z * 0.28) and is_cut) else 0
                elif kind == "character":
                    if vi < len(pids):
                        part_id = pids[vi]
                    elif 0 <= bonelink < len(sub_bones):
                        part_id = _classify_bone_name(sub_bones[bonelink])
                    else:
                        if wy < (max_raw_z * unit_scale) * 0.42:
                            part_id = 2 if wx > 0 else 3
                        else:
                            part_id = 1
                else:
                    part_id = 0

                uv_mats.extend((u, v, float(tex_layer), float(part_id)))

                # 4-bone GPU skinning indices & normalized uint8 weights (lnk1 + lnk2 + bonelink + _boneMeleeR)
                if has_rig:
                    if forced_bone is not None:
                        bi4, bw4 = (forced_bone, 0, 0, 0), (255, 0, 0, 0)
                    elif vi < len(bws) and bws[vi]:
                        if bone_remap is not None:
                            remapped = [(bone_remap[bi], bw) for bi, bw in bws[vi] if bi in bone_remap]
                        else:
                            remapped = bws[vi]
                        bi4, bw4 = _pack_top4_weights(remapped)
                    elif 0 <= bonelink < len(sub_bones):
                        mapped_bl = bone_remap.get(bonelink, 0) if bone_remap is not None else bonelink
                        bi4, bw4 = _pack_top4_weights([(mapped_bl, 1.0)])
                    else:
                        bi4, bw4 = (0, 0, 0, 0), (255, 0, 0, 0)
                    bone_indices.extend(bi4)
                    bone_weights.extend(bw4)
                else:
                    bone_indices.extend((0, 0, 0, 0))
                    bone_weights.extend((255, 0, 0, 0))

                # Accumulate fallback joint pivot positions from bone weights on main character mesh
                if kind == "character" and forced_part is None and vi < len(bws):
                    for bi, bw in bws[vi]:
                        if 0 <= bi < len(bones) and bw > 0.25:
                            bn = bones[bi].lower()
                            if "thigh" in bn:
                                key = "hipL" if (" l " in bn or "left" in bn) else "hipR"
                                acc = bone_accum[key]
                                acc[0] += wx * bw; acc[1] += wy * bw; acc[2] += wz * bw; acc[3] += bw
                            elif "upperarm" in bn:
                                key = "shoulderL" if (" l " in bn or "left" in bn) else "shoulderR"
                                acc = bone_accum[key]
                                acc[0] += wx * bw; acc[1] += wy * bw; acc[2] += wz * bw; acc[3] += bw

            for i0, i1, i2 in m["faces"]:
                if 0 <= i0 < nv and 0 <= i1 < nv and 0 <= i2 < nv:
                    indices.extend((v_base + i0, v_base + i1, v_base + i2))

    # 1. Base model (record exact bodyIndexCount before optional modular armor/weapon overlays!)
    append_smdl_meshes(parsed, model_dir)
    body_index_count = len(indices)

    # 2. Modular armor overlays (rebound 1:1 from armor bind pose into base character skeleton!)
    for armor_entry in spec.get("armor", []):
        apath = armor_entry["path"]
        apart = armor_entry.get("part", 1)
        abytes = vfs.read_file(apath)
        if abytes:
            aparsed = parse_smdl_raw(abytes)
            aremap: dict[int, int] = {}
            arebind: dict[int, list[float]] = {}
            for abi, ab in enumerate(aparsed["bonesFull"]):
                cb = base_bone_by_name.get(ab["name"]) or base_bone_by_name_lower.get(ab["name"].lower())
                if cb is not None:
                    aremap[abi] = cb["index"]
                    arebind[abi] = _mat4_mul(cb["base"], ab["inv"])
            append_smdl_meshes(
                aparsed,
                posixpath.dirname(apath),
                forced_part=apart,
                bone_remap=aremap,
                bone_rebind_mats=arebind,
            )

    # 3. Attached melee weapon locked 1:1 to `_boneMeleeR` bind matrix & bone index!
    melee_bone_idx = -1
    melee_path = spec.get("meleeWeapon")
    if melee_path:
        wbytes = vfs.read_file(melee_path)
        if wbytes:
            wparsed = parse_smdl_raw(wbytes)
            melee_bone = (
                base_bone_by_name.get("_boneMeleeR")
                or base_bone_by_name_lower.get("_bonemeleer")
                or base_bone_by_name.get("Bip01 R Hand")
            )
            if melee_bone is not None:
                melee_bone_idx = melee_bone["index"]
                append_smdl_meshes(
                    wparsed,
                    posixpath.dirname(melee_path),
                    forced_part=5,
                    forced_bone=melee_bone_idx,
                    raw_xform=melee_bone["base"],
                )

    # Center & orient 1st-person viewmodels cleanly in camera space
    vm_head_cam: list[float] | None = None
    is_staff_vm = kind == "viewmodel" and main_path.endswith(
        (
            "staff_third.model",
            "medic_staff_third.model",
            "fire_staff_third.model",
            "strata_staff_third.model",
            "entropy_staff_third.model",
        )
    )
    vm_bounds_out: tuple[float, float, float, float] | None = None
    if kind == "viewmodel" and positions:
        if vm_bounds_ref is not None:
            cx, cy, cz, span = vm_bounds_ref
        else:
            xs = positions[0::3]
            ys = positions[1::3]
            zs = positions[2::3]
            cx = 0.5 * (min(xs) + max(xs))
            cy = 0.5 * (min(ys) + max(ys))
            cz = 0.5 * (min(zs) + max(zs))
            span = max(max(xs) - min(xs), max(ys) - min(ys), max(zs) - min(zs), 1e-4)
        vm_bounds_out = (cx, cy, cz, span)
        if is_staff_vm:
            # Hold ornate scepters/staves closer in the right foreground angled forward-upward
            # so the staff crown & glow sit crisply in view like original Savage XR/DRX!
            vm_scale = 1.06 / span
            anchor_y = min(ys) + 0.66 * (max(ys) - min(ys))
            pitch_a = 0.38  # ~21.8 deg forward tilt into scene (-Z)
            roll_a = 0.15   # ~8.6 deg slight inward cant (-X)
            cp, sp_ang = math.cos(pitch_a), math.sin(pitch_a)
            cr, sr_ang = math.cos(roll_a), math.sin(roll_a)
            top_y_thresh = max(ys) - 0.14 * (max(ys) - min(ys))
            head_acc = [0.0, 0.0, 0.0, 0.0]
            for i in range(0, len(positions), 3):
                orig_y = positions[i + 1]
                px = -(positions[i] - cx) * vm_scale
                py = (orig_y - anchor_y) * vm_scale
                pz = -(positions[i + 2] - cz) * vm_scale
                # Roll inward around Z, then pitch forward around X
                rx = px * cr - py * sr_ang
                ry0 = px * sr_ang + py * cr
                ry = ry0 * cp - pz * sp_ang
                rz = -ry0 * sp_ang - pz * cp
                fx_x = 0.31 + rx
                fy_y = -0.19 + ry
                fz_z = -0.52 + rz
                positions[i] = fx_x
                positions[i + 1] = fy_y
                positions[i + 2] = fz_z
                nx0 = -normals[i]
                ny0 = normals[i + 1]
                nz0 = -normals[i + 2]
                rnx = nx0 * cr - ny0 * sr_ang
                rny0 = nx0 * sr_ang + ny0 * cr
                normals[i] = rnx
                normals[i + 1] = rny0 * cp - nz0 * sp_ang
                normals[i + 2] = -rny0 * sp_ang - nz0 * cp
                if orig_y >= top_y_thresh:
                    head_acc[0] += fx_x
                    head_acc[1] += fy_y
                    head_acc[2] += fz_z
                    head_acc[3] += 1.0
            if head_acc[3] > 0.0:
                cnt = head_acc[3]
                vm_head_cam = [
                    round(head_acc[0] / cnt, 4),
                    round(head_acc[1] / cnt, 4),
                    round(head_acc[2] / cnt, 4),
                ]
        elif main_path.endswith("bow_third.model"):
            # Hold Hunting Bow diagonal-right like Savage 1st-person viewmodel
            vm_scale = 0.86 / span
            roll_a = 0.52
            cr, sr_ang = math.cos(roll_a), math.sin(roll_a)
            for i in range(0, len(positions), 3):
                px = (positions[i] - cx) * vm_scale
                py = (positions[i + 1] - cy) * vm_scale
                pz = (positions[i + 2] - cz) * vm_scale
                rx = px * cr - py * sr_ang
                ry = px * sr_ang + py * cr
                positions[i] = 0.28 + rx
                positions[i + 1] = -0.10 + ry
                positions[i + 2] = -0.50 - pz
                nx0 = normals[i]
                ny0 = normals[i + 1]
                normals[i] = nx0 * cr - ny0 * sr_ang
                normals[i + 1] = nx0 * sr_ang + ny0 * cr
                normals[i + 2] = -normals[i + 2]
        else:
            vm_scale = 0.72 / span
            for i in range(0, len(positions), 3):
                px = (positions[i] - cx) * vm_scale
                py = (positions[i + 1] - cy) * vm_scale
                pz = (positions[i + 2] - cz) * vm_scale
                positions[i] = 0.24 - px
                positions[i + 1] = -0.23 + py
                positions[i + 2] = -0.52 - pz
                normals[i] = -normals[i]
                normals[i + 2] = -normals[i + 2]

    xs = positions[0::3] if positions else [0.0]
    ys = positions[1::3] if positions else [0.0]
    zs = positions[2::3] if positions else [0.0]
    char_h = max(ys) - min(ys)

    def get_pivot(key: str, fallback: list[float]) -> list[float]:
        acc = bone_accum[key]
        if acc[3] > 0.1:
            lift = char_h * (0.07 if "hip" in key else 0.05)
            return [round(acc[0] / acc[3], 4), round(acc[1] / acc[3] + lift, 4), round(acc[2] / acc[3], 4)]
        return [round(v, 4) for v in fallback]

    pivots = None
    rig_compiled = None
    if kind == "character":
        pivots = {
            "hipL": get_pivot("hipL", [0.14 * char_h, 0.48 * char_h, 0.0]),
            "hipR": get_pivot("hipR", [-0.14 * char_h, 0.48 * char_h, 0.0]),
            "shoulderL": get_pivot("shoulderL", [0.20 * char_h, 0.76 * char_h, 0.0]),
            "shoulderR": get_pivot("shoulderR", [-0.20 * char_h, 0.76 * char_h, 0.0]),
        }
        rig_compiled = compile_rig_animations(
            vfs,
            main_path,
            bones_full,
            unit_scale,
            positions,
            bone_indices,
            bone_weights,
            melee_bone_idx=melee_bone_idx,
        )

    return {
        "positions": positions,
        "normals": normals,
        "colors": colors,
        "uvMats": uv_mats,
        "boneIndices": bone_indices,
        "boneWeights": bone_weights,
        "indices": indices,
        "bodyIndexCount": body_index_count,
        "hasAlphaCutout": has_cutout,
        "bmin": [round(min(xs), 3), round(min(ys), 3), round(min(zs), 3)],
        "bmax": [round(max(xs), 3), round(max(ys), 3), round(max(zs), 3)],
        "pivots": pivots,
        "rigCompiled": rig_compiled,
        "buildingRigCompiled": building_rig_compiled,
        "vmHeadCam": vm_head_cam,
        "vmBoundsRef": vm_bounds_out,
    }


def compile_rig_attachment(
    vfs: SavageVFS,
    tex_reg: TextureRegistry,
    base_parsed: dict,
    base_scale: float,
    spec: dict,
) -> dict | None:
    """
    Compile a skeleton-wired attachment mesh (multi-bone rebound modular armor/helmet/shield OR
    single-bone rigid Officer Flag / Melee Weapon / Ranged Weapon / Build-Mine Tool) bound 1:1
    to a parent character's `rigId` skeleton for shared-pose GPU skinning!
    """
    bones_full = base_parsed["bonesFull"]
    if not bones_full:
        return None
    bmap_exact = {b["name"]: b for b in bones_full}
    bmap_lower = {b["name"].lower(): b for b in bones_full}
    unit_scale = float(base_scale) * SMDL_TO_METERS

    attach_type = spec["attachType"]  # "skinned" | "rigid_bone"
    slot = spec.get("slot", "armor")
    double_sided = bool(spec.get("doubleSided", False))
    filter_ranged_fx = bool(spec.get("filterRangedFx", False))

    positions: list[float] = []
    normals: list[float] = []
    colors: list[float] = []
    uv_mats: list[float] = []
    bone_indices: list[int] = []
    bone_weights: list[int] = []
    indices: list[int] = []
    has_cutout = False
    matched_bone_names: set[str] = set()
    attach_bone_name: str | None = None
    attach_bone_idx: int = -1

    def to_webgl_pos(vx: float, vy: float, vz: float) -> tuple[float, float, float]:
        return vx * unit_scale, vz * unit_scale, -vy * unit_scale

    def to_webgl_nrm(nx: float, ny: float, nz: float) -> tuple[float, float, float]:
        ln = math.hypot(nx, ny, nz)
        if ln < 1e-6:
            return 0.0, 1.0, 0.0
        return nx / ln, nz / ln, -ny / ln

    def _pack_top4(raw_pairs: list[tuple[int, float]]) -> tuple[tuple[int, int, int, int], tuple[int, int, int, int]]:
        merged: dict[int, float] = {}
        max_bi = len(bones_full) - 1
        for bi, bw in raw_pairs:
            if bw > 1e-5:
                cbi = max(0, min(255, min(max_bi, int(bi))))
                merged[cbi] = merged.get(cbi, 0.0) + float(bw)
        if not merged:
            return (0, 0, 0, 0), (255, 0, 0, 0)
        top = sorted(merged.items(), key=lambda kv: kv[1], reverse=True)[:4]
        total = sum(w for _, w in top)
        idxs = [0, 0, 0, 0]
        wgts = [0, 0, 0, 0]
        for k, (bi, bw) in enumerate(top):
            idxs[k] = bi
            wgts[k] = max(0, min(255, int(round((bw / total) * 255.0))))
        wgts[0] = max(0, min(255, 255 - (wgts[1] + wgts[2] + wgts[3])))
        return (idxs[0], idxs[1], idxs[2], idxs[3]), (wgts[0], wgts[1], wgts[2], wgts[3])

    target_bone_xform: list[float] | None = None
    if attach_type == "rigid_bone":
        wanted = spec["attachBone"]
        tb = bmap_exact.get(wanted) or bmap_lower.get(wanted.lower())
        if tb is None:
            for fb in spec.get("fallbackBones", []):
                tb = bmap_exact.get(fb) or bmap_lower.get(fb.lower())
                if tb is not None:
                    break
        if tb is None:
            return None
        attach_bone_name = tb["name"]
        attach_bone_idx = tb["index"]
        target_bone_xform = tb["base"]
        matched_bone_names.add(tb["name"])

    for mpath in spec["paths"]:
        mbytes = vfs.read_file(mpath)
        if not mbytes:
            continue
        mparsed = parse_smdl_raw(mbytes)
        mdir = posixpath.dirname(mpath)
        sub_bones = mparsed["bonesFull"]

        aremap: dict[int, int] = {}
        arebind: dict[int, list[float]] = {}
        if attach_type == "skinned":
            for abi, ab in enumerate(sub_bones):
                cb = bmap_exact.get(ab["name"]) or bmap_lower.get(ab["name"].lower())
                if cb is not None:
                    aremap[abi] = cb["index"]
                    arebind[abi] = _mat4_mul(cb["base"], ab["inv"])
                    matched_bone_names.add(cb["name"])

        for mi in sorted(mparsed["meshes"].keys()):
            m = mparsed["meshes"][mi]
            if not m["faces"] or not m["vrts"]:
                continue
            shd = m["shader"].strip()
            shd_low = shd.lower()
            if shd_low in ("null.tga", "invisible.tga"):
                continue
            if filter_ranged_fx:
                mname_low = m["name"].lower()
                if (
                    any(
                        tok in shd_low
                        for tok in (
                            "healglow",
                            "ecoglow",
                            "strataglow",
                            "beastfireglow",
                            "muzzle",
                            "disruptor_glow",
                            "flametip",
                            "1_nl_elec0000",
                        )
                    )
                    or mname_low.startswith("weapon_effects")
                ):
                    continue

            tex_layer, is_cut = tex_reg.register_path(shd, search_dir=mdir)
            if is_cut:
                has_cutout = True

            v_base = len(positions) // 3
            nv = len(m["vrts"])
            nrm_list = m["nrml"]
            uv_list = m["texc"]
            col_list = m["colr"]
            bws = m["boneWeights"]
            bonelink = m["bonelink"]

            use_vcol = False
            if len(col_list) == nv:
                avg_c = sum(c[0] + c[1] + c[2] for c in col_list[: min(32, nv)]) / max(1, min(32, nv) * 3)
                if avg_c > 0.12:
                    use_vcol = True

            for vi in range(nv):
                vx, vy, vz = m["vrts"][vi]
                nx, ny, nz = nrm_list[vi] if vi < len(nrm_list) else (0.0, 0.0, 1.0)

                if attach_type == "skinned":
                    rebind_pairs: list[tuple[int, float]] = []
                    if vi < len(bws) and bws[vi]:
                        valid_p = [(abi, bw) for abi, bw in bws[vi] if abi in arebind and bw > 1e-5]
                        if valid_p:
                            tot_w = sum(bw for _, bw in valid_p)
                            rebind_pairs = [(abi, bw / tot_w) for abi, bw in valid_p]
                    elif 0 <= bonelink < len(sub_bones) and bonelink in arebind:
                        rebind_pairs = [(bonelink, 1.0)]

                    if rebind_pairs:
                        rx = ry = rz = 0.0
                        rnx = rny = rnz = 0.0
                        remapped_w = []
                        for abi, nw in rebind_pairs:
                            rm = arebind[abi]
                            rx += nw * (rm[0] * vx + rm[4] * vy + rm[8] * vz + rm[12])
                            ry += nw * (rm[1] * vx + rm[5] * vy + rm[9] * vz + rm[13])
                            rz += nw * (rm[2] * vx + rm[6] * vy + rm[10] * vz + rm[14])
                            rnx += nw * (rm[0] * nx + rm[4] * ny + rm[8] * nz)
                            rny += nw * (rm[1] * nx + rm[5] * ny + rm[9] * nz)
                            rnz += nw * (rm[2] * nx + rm[6] * ny + rm[10] * nz)
                            remapped_w.append((aremap[abi], nw))
                        vx, vy, vz = rx, ry, rz
                        nx, ny, nz = rnx, rny, rnz
                        bi4, bw4 = _pack_top4(remapped_w)
                    else:
                        bi4, bw4 = (0, 0, 0, 0), (255, 0, 0, 0)
                else:
                    assert target_bone_xform is not None
                    rm = target_bone_xform
                    tx = rm[0] * vx + rm[4] * vy + rm[8] * vz + rm[12]
                    ty = rm[1] * vx + rm[5] * vy + rm[9] * vz + rm[13]
                    tz = rm[2] * vx + rm[6] * vy + rm[10] * vz + rm[14]
                    tnx = rm[0] * nx + rm[4] * ny + rm[8] * nz
                    tny = rm[1] * nx + rm[5] * ny + rm[9] * nz
                    tnz = rm[2] * nx + rm[6] * ny + rm[10] * nz
                    vx, vy, vz = tx, ty, tz
                    nx, ny, nz = tnx, tny, tnz
                    bi4, bw4 = (attach_bone_idx, 0, 0, 0), (255, 0, 0, 0)

                wx, wy, wz = to_webgl_pos(vx, vy, vz)
                wnx, wny, wnz = to_webgl_nrm(nx, ny, nz)
                positions.extend((wx, wy, wz))
                normals.extend((wnx, wny, wnz))

                if use_vcol:
                    cr, cg, cb = col_list[vi]
                    colors.extend((0.45 + 0.55 * cr, 0.45 + 0.55 * cg, 0.45 + 0.55 * cb))
                else:
                    colors.extend((1.0, 1.0, 1.0))

                u, v = uv_list[vi] if vi < len(uv_list) else (0.0, 0.0)
                part_id = 4 if slot == "lshield" else (5 if slot in ("melee_r", "melee_l", "ranged", "tool") else 1)
                uv_mats.extend((u, v, float(tex_layer), float(part_id)))
                bone_indices.extend(bi4)
                bone_weights.extend(bw4)

            for i0, i1, i2 in m["faces"]:
                if 0 <= i0 < nv and 0 <= i1 < nv and 0 <= i2 < nv:
                    indices.extend((v_base + i0, v_base + i1, v_base + i2))

    if not positions or not indices:
        return None

    xs = positions[0::3]
    ys = positions[1::3]
    zs = positions[2::3]
    return {
        "rigId": spec["rigId"],
        "slot": slot,
        "attachType": attach_type,
        "attachBone": attach_bone_name,
        "attachBoneIndex": attach_bone_idx,
        "matchedBones": sorted(matched_bone_names),
        "doubleSided": double_sided,
        "hasAlphaCutout": has_cutout,
        "positions": positions,
        "normals": normals,
        "colors": colors,
        "uvMats": uv_mats,
        "boneIndices": bone_indices,
        "boneWeights": bone_weights,
        "indices": indices,
        "bmin": [round(min(xs), 3), round(min(ys), 3), round(min(zs), 3)],
        "bmax": [round(max(xs), 3), round(max(ys), 3), round(max(zs), 3)],
    }


# ============================================================================
# 4. MAP TERRAIN SPLAT MEGATEXTURE BAKER & .OBJPOS WORLD EXTRACTOR
# ============================================================================

def extract_map_package(vfs: SavageVFS, map_id: str, out_maps_dir: str, walk_surface_templates: dict | None = None) -> dict:
    mzf = vfs.open_world_s2z(map_id)
    prefix = f"world/{map_id}/{map_id}"

    # 1. Heightmap (.hm): float32 * 1000.0 * SB_TO_METERS (= * 50.0 meters!)
    hm_raw = mzf.read(f"{prefix}.hm")
    gw, gh = struct.unpack_from("<II", hm_raw, 0)
    hm_sb = struct.unpack_from(f"<{gw * gh}f", hm_raw, 8)
    heights_m = [round(v * 1000.0 * SB_TO_METERS, 3) for v in hm_sb]

    world_w_sb = gw * 100.0
    world_h_sb = gh * 100.0
    world_half_m = round(world_w_sb * 0.5 * SB_TO_METERS, 2)

    # 2. Colormap (.cm), Shadermaps (.sm, .sm2), Alphamap (.am), and .shdref
    cm_raw = mzf.read(f"{prefix}.cm")[8:]
    sm_raw = mzf.read(f"{prefix}.sm")[8:]
    sm2_raw = mzf.read(f"{prefix}.sm2")[8:]
    am_raw = mzf.read(f"{prefix}.am")[8:]
    shdref_txt = mzf.read(f"{prefix}.shdref").decode("latin1")

    # Decode tile textures referenced in .shdref to 64x64 tiles for fast 512x512 megatexture baking
    TILE_RES = 32
    shd_tiles: dict[int, bytearray | None] = {}
    default_tile: bytearray | None = None
    for line in shdref_txt.splitlines():
        if "=" not in line:
            continue
        k_str, v_str = line.split("=", 1)
        try:
            shd_idx = int(k_str.strip())
        except ValueError:
            continue
        v_clean = v_str.strip()
        if "null.tga" in v_clean.lower():
            shd_tiles[shd_idx] = None
            continue
        dec = vfs.decode_image(v_clean)
        if dec is not None:
            tw, th, trgba, _ = dec
            tile_buf = resize_and_upscale_rgba(tw, th, trgba, TILE_RES, TILE_RES, sharpen=False)
            shd_tiles[shd_idx] = tile_buf
            if default_tile is None:
                default_tile = tile_buf

    if default_tile is None:
        default_tile = bytearray([90, 125, 70, 255] * (TILE_RES * TILE_RES))

    # Bake 512x512 composite terrain megatexture!
    # Orientation matches WebGL world & overhead.jpg:
    #   px = 0..MEGA-1 -> wx = -world_half .. +world_half -> sx = 0 .. world_w_sb
    #   py = 0..MEGA-1 -> wz = -world_half .. +world_half -> sy = world_h_sb .. 0 (North at top!)
    MEGA = 512
    mega_rgba = bytearray(MEGA * MEGA * 4)
    for py in range(MEGA):
        # Normalized North->South v in [0..1], so Silverback gy goes (gh - 1) -> 0
        fg_y = (1.0 - (py + 0.5) / MEGA) * (gh - 1)
        gy0 = max(0, min(gh - 1, int(fg_y)))
        gy1 = min(gh - 1, gy0 + 1)
        wy = fg_y - gy0
        cell_y = max(0, min(gh - 1, int((1.0 - (py + 0.5) / MEGA) * gh)))
        ty_pix = int(((1.0 - (py + 0.5) / MEGA) * gh * 0.5 % 1.0) * TILE_RES) % TILE_RES

        for px in range(MEGA):
            fg_x = ((px + 0.5) / MEGA) * (gw - 1)
            gx0 = max(0, min(gw - 1, int(fg_x)))
            gx1 = min(gw - 1, gx0 + 1)
            wx_f = fg_x - gx0
            cell_x = max(0, min(gw - 1, int(((px + 0.5) / MEGA) * gw)))
            tx_pix = int((((px + 0.5) / MEGA) * gw * 0.5 % 1.0) * TILE_RES) % TILE_RES

            c_idx = cell_y * gw + cell_x
            t1 = shd_tiles.get(sm_raw[c_idx], default_tile) or default_tile
            t2 = shd_tiles.get(sm2_raw[c_idx], None)

            # Bilinearly interpolate vertex alpha (am) and vertex color (cm)
            i00 = gy0 * gw + gx0
            i10 = gy0 * gw + gx1
            i01 = gy1 * gw + gx0
            i11 = gy1 * gw + gx1
            w00 = (1.0 - wx_f) * (1.0 - wy)
            w10 = wx_f * (1.0 - wy)
            w01 = (1.0 - wx_f) * wy
            w11 = wx_f * wy

            alpha = (am_raw[i00] * w00 + am_raw[i10] * w10 + am_raw[i01] * w01 + am_raw[i11] * w11) / 255.0
            cm_r = (cm_raw[i00 * 3] * w00 + cm_raw[i10 * 3] * w10 + cm_raw[i01 * 3] * w01 + cm_raw[i11 * 3] * w11) / 145.0
            cm_g = (cm_raw[i00 * 3 + 1] * w00 + cm_raw[i10 * 3 + 1] * w10 + cm_raw[i01 * 3 + 1] * w01 + cm_raw[i11 * 3 + 1] * w11) / 145.0
            cm_b = (cm_raw[i00 * 3 + 2] * w00 + cm_raw[i10 * 3 + 2] * w10 + cm_raw[i01 * 3 + 2] * w01 + cm_raw[i11 * 3 + 2] * w11) / 145.0

            tp = (ty_pix * TILE_RES + tx_pix) * 4
            r1, g1, b1 = t1[tp], t1[tp + 1], t1[tp + 2]
            if t2 is not None and alpha > 0.01:
                r2, g2, b2 = t2[tp], t2[tp + 1], t2[tp + 2]
                ia = 1.0 - alpha
                rf = (r1 * ia + r2 * alpha) * cm_r
                gf = (g1 * ia + g2 * alpha) * cm_g
                bf = (b1 * ia + b2 * alpha) * cm_b
            else:
                rf = r1 * cm_r
                gf = g1 * cm_g
                bf = b1 * cm_b

            dst = (py * MEGA + px) * 4
            mega_rgba[dst] = max(0, min(255, int(rf)))
            mega_rgba[dst + 1] = max(0, min(255, int(gf)))
            mega_rgba[dst + 2] = max(0, min(255, int(bf)))
            mega_rgba[dst + 3] = 255

    terrain_png_path = os.path.join(out_maps_dir, f"{map_id}_terrain.png")
    with open(terrain_png_path, "wb") as fh:
        fh.write(encode_png_rgba(MEGA, MEGA, mega_rgba))

    # Copy official overhead satellite minimap JPEG (fallback to megatexture PNG if map archive omits overhead.jpg)
    overhead_bytes = vfs.read_file(f"world/{map_id}_overhead.jpg")
    if not overhead_bytes:
        for cand_ov in (f"world/{map_id}_overhead.jpg", f"{map_id}_overhead.jpg"):
            if cand_ov in mzf.namelist():
                overhead_bytes = mzf.read(cand_ov)
                break
    overhead_out_path = os.path.join(out_maps_dir, f"{map_id}_overhead.jpg")
    if overhead_bytes:
        with open(overhead_out_path, "wb") as fh:
            fh.write(overhead_bytes)
    else:
        with open(overhead_out_path, "wb") as fh:
            fh.write(encode_png_rgba(MEGA, MEGA, mega_rgba))

    # 3. Parse .objpos (1:1 HQs, Gold/Redstone Mines, NPCs, Skirmish Bases, Bridges, Trees & Ruins!)
    objpos_lines = mzf.read(f"{prefix}.objpos").decode("latin1").splitlines()

    def sb_to_world(sx: float, sy: float, sz: float, yaw_deg: float) -> tuple[float, float, float, float]:
        wx = round((sx - world_w_sb * 0.5) * SB_TO_METERS, 2)
        wy = round(sz * SB_TO_METERS, 2)
        wz = round((world_h_sb * 0.5 - sy) * SB_TO_METERS, 2)
        yaw_rad = round(math.radians(yaw_deg) + math.pi, 4)
        return wx, wy, wz, yaw_rad

    cmd_centers = []
    mines = []
    npcs = []
    prebuilt_buildings = []
    props = []
    bridges = []
    walk_surfaces = []
    water_markers_z = []

    prop_alias = {
        "pinetree": "pinetree",
        "oak_tree": "oak_tree",
        "redwood_tree": "redwood_tree",
        "birch_tree": "birch_tree",
        "hawaiintree": "hawaiintree",
        "hawaiintreebrownleaves": "hawaiintree",
        "rope_bridge02": "rope_bridge02",
        "mossrock": "mossrock",
        "mossrock_flat": "mossrock_flat",
        "mossrock_dark": "mossrock_dark",
        "rock_1": "mossrock_dark",
        "stairs": "stairs",
        "fence": "fence",
        "ruins_tower": "ruins_tower",
        "ruins_village": "ruins_village",
        "ruins_bunker": "ruins_bunker",
        "ruins_building": "ruins_building",
    }

    last_ref_building = None
    for raw_line in objpos_lines:
        parts = raw_line.strip().split()
        if not parts:
            continue
        cmd = parts[0].lower()
        if cmd == "refset" and len(parts) >= 3 and parts[1].lower() == "team" and last_ref_building is not None:
            last_ref_building["teamNum"] = int(parts[2])
            continue

        if cmd in ("createreference", "createobject") and len(parts) >= 7:
            otype = parts[1]
            olow = otype.lower()
            sx, sy, sz = float(parts[2]), float(parts[3]), float(parts[4])
            yaw_deg = float(parts[5])
            oscale = float(parts[6])
            wx, wy, wz, wyaw = sb_to_world(sx, sy, sz, yaw_deg)

            if cmd == "createreference":
                last_ref_building = None
                if olow == "command_center":
                    cmd_centers.append({"x": wx, "y": wy, "z": wz, "yaw": wyaw, "scale": oscale})
                elif olow in ("gold_mine", "redstone_mine", "redstone_mine_small"):
                    mtype = "gold" if "gold" in olow else "redstone"
                    is_small = olow == "redstone_mine_small"
                    amt = 14000 if mtype == "gold" else (2000 if is_small else 12000)
                    mine_rec = {"type": mtype, "x": wx, "y": wy, "z": wz, "yaw": wyaw, "scale": oscale, "amount": amt}
                    if is_small:
                        mine_rec["isSmall"] = True
                    mines.append(mine_rec)
                elif olow.startswith("npc_"):
                    ntype = olow[4:]
                    if ntype in ("monkit", "chiprel", "oschore", "kongor", "bearloth"):
                        npcs.append({"type": ntype, "x": wx, "y": wy, "z": wz, "yaw": wyaw, "scale": oscale})
                elif olow == "spawnflag":
                    props.append({"kind": "spawnflag", "x": wx, "y": wy, "z": wz, "yaw": wyaw, "scale": oscale})
                elif olow.startswith(("human_", "beast_")):
                    rec = {"objType": olow, "x": wx, "y": wy, "z": wz, "yaw": wyaw, "scale": oscale, "teamNum": 1 if olow.startswith("human_") else 2}
                    prebuilt_buildings.append(rec)
                    last_ref_building = rec
            else:
                if any(w in olow for w in ("river", "waterfallrapids")):
                    water_markers_z.append(sz)
                mapped = prop_alias.get(olow)
                if mapped:
                    # Skip hidden under-terrain editor leftovers (e.g. z < hm - 120)
                    gx = max(0, min(gw - 1, int(round(sx / 100.0))))
                    gy = max(0, min(gh - 1, int(round(sy / 100.0))))
                    ground_sb = hm_sb[gy * gw + gx] * 1000.0
                    if sz < ground_sb - 120.0:
                        continue
                    props.append({"kind": mapped, "x": wx, "y": wy, "z": wz, "yaw": wyaw, "scale": round(oscale, 3)})
                    if mapped in ("rope_bridge02", "stairs", "mossrock_flat"):
                        walk_surfaces.append({
                            "kind": mapped,
                            "x": wx,
                            "y": wy,
                            "z": wz,
                            "yaw": wyaw,
                            "scale": round(oscale, 3),
                        })
                    if mapped == "rope_bridge02":
                        # Walkable bridge deck oriented box in world meters (exact catenary profile in walkSurfaces!)
                        bridges.append({
                            "x": wx,
                            "deckY": round(wy - 0.15 * oscale, 2),
                            "z": wz,
                            "yaw": wyaw,
                            "halfLen": round(14.28 * oscale, 2),
                            "halfWid": round(1.54 * oscale, 2),
                            "scale": round(oscale, 3),
                            "baseY": wy,
                        })

    # Determine bases: Team 1 = first command_center (SE on eden2), Team 2 = second command_center (NW on eden2)
    spawnflags = [p for p in props if p.get("kind") == "spawnflag"]
    if len(cmd_centers) >= 2:
        ally_base = cmd_centers[0]
        enemy_base = cmd_centers[1]
    elif len(spawnflags) >= 2:
        ally_base = {"x": spawnflags[0]["x"], "y": spawnflags[0]["y"], "z": spawnflags[0]["z"], "yaw": spawnflags[0]["yaw"]}
        enemy_base = {"x": spawnflags[1]["x"], "y": spawnflags[1]["y"], "z": spawnflags[1]["z"], "yaw": spawnflags[1]["yaw"]}
    else:
        ally_base = {"x": -40.0, "y": 0.0, "z": 0.0, "yaw": 1.57}
        enemy_base = {"x": 40.0, "y": 0.0, "z": 0.0, "yaw": -1.57}

    # Determine exact river water plane level so dry land bases stay dry while river gorge has water
    min_hm_m = min(heights_m)
    has_water = min_hm_m < -2.2
    if map_id in ("eden2", "xr_skirmish"):
        water_level_m = -2.15  # River gorge sits at -2.2m .. -12.9m, while NW base is at -1.55m!
    else:
        water_level_m = -2.35 if has_water else -20.0

    names = {
        "eden2": "Eden2 — Official Newerth River Valley",
        "xr_skirmish": "XR Skirmish — Fortified Stronghold vs Lair + Kongor",
        "crossroads": "Crossroads — Official 128x128 Wheatlands & Ruins",
        "xr_duel_show": "XR Duel Show — Official 1v1 Duel Championship Arena",
    }

    atmosphere = {
        "eden2": {
            "skyZenith": [0.17, 0.37, 0.69],
            "skyHorizon": [0.64, 0.75, 0.88],
            "fogColor": [0.58, 0.69, 0.82],
            "sunColor": [1.0, 0.96, 0.86],
            "waterColor": [0.09, 0.34, 0.46],
        },
        "xr_skirmish": {
            "skyZenith": [0.16, 0.34, 0.65],
            "skyHorizon": [0.62, 0.72, 0.86],
            "fogColor": [0.56, 0.66, 0.80],
            "sunColor": [1.0, 0.94, 0.82],
            "waterColor": [0.10, 0.36, 0.48],
        },
        "crossroads": {
            "skyZenith": [0.20, 0.40, 0.70],
            "skyHorizon": [0.72, 0.76, 0.82],
            "fogColor": [0.66, 0.70, 0.78],
            "sunColor": [1.0, 0.93, 0.80],
            "waterColor": [0.12, 0.36, 0.44],
        },
        "xr_duel_show": {
            "skyZenith": [0.18, 0.36, 0.66],
            "skyHorizon": [0.68, 0.74, 0.84],
            "fogColor": [0.60, 0.68, 0.80],
            "sunColor": [1.0, 0.95, 0.84],
            "waterColor": [0.10, 0.34, 0.45],
        },
    }[map_id]

    map_json = {
        "id": map_id,
        "name": names.get(map_id, map_id),
        "gridW": gw,
        "gridH": gh,
        "worldHalf": world_half_m,
        "hasWater": has_water,
        "waterLevel": water_level_m,
        **atmosphere,
        "terrainTex": f"/assets/maps/{map_id}_terrain.png",
        "overheadImg": f"/assets/maps/{map_id}_overhead.jpg",
        "allyBase": ally_base,
        "enemyBase": enemy_base,
        "heights": heights_m,
        "mines": mines,
        "npcs": npcs,
        "prebuiltBuildings": prebuilt_buildings,
        "bridges": bridges,
        "walkSurfaces": walk_surfaces,
        "walkSurfaceTemplates": walk_surface_templates or {},
        "props": props,
    }

    with open(os.path.join(out_maps_dir, f"{map_id}.json"), "w", encoding="utf-8") as fh:
        json.dump(map_json, fh, separators=(",", ":"))

    return {
        "id": map_id,
        "name": map_json["name"],
        "worldHalf": world_half_m,
        "mines": len(mines),
        "npcs": len(npcs),
        "props": len(props),
        "prebuilt": len(prebuilt_buildings),
    }


# ============================================================================
# 5. MAIN EXTRACTION ORCHESTRATOR
# ============================================================================

MODEL_SPECS = {
    # --- LEGION OF MAN UNITS (with 1:1 Modular Armor, Shields & Melee Weapons!) ---
    "nomad": {
        "path": "models/human/units/nomad/character.model",
        "kind": "character",
        "scale": 1.0,
    },
    "savage": {
        "path": "models/human/units/savage/character.model",
        "kind": "character",
        "scale": 1.0,
    },
    "chaplain": {
        "path": "models/human/units/medic/character.model",
        "kind": "character",
        "scale": 1.1,
    },
    "legionnaire": {
        "path": "models/human/units/legionnaire/character.model",
        "kind": "character",
        "scale": 1.0,
    },
    "human_worker": {
        "path": "models/human/units/worker/character.model",
        "kind": "character",
        "scale": 1.0,
    },
    "ballista": {
        "path": "models/human/units/ballista/ballista.model",
        "kind": "character",
        "scale": 1.0,
    },
    "catapult": {
        "path": "models/human/units/catapult/catapult.model",
        "kind": "character",
        "scale": 1.5,
    },

    # --- BEAST HORDE UNITS (modular armor & bone weapons equipped cleanly via attachments.bin!) ---
    "scavenger": {
        "path": "models/beast/units/scavenger/character.model",
        "kind": "character",
        "scale": 0.9,
    },
    "stalker": {
        "path": "models/beast/units/stalker/character.model",
        "kind": "character",
        "scale": 1.2,
    },
    "summoner": {
        "path": "models/beast/units/shaman/shaman.model",
        "kind": "character",
        "scale": 1.5,
    },
    "predator": {
        "path": "models/beast/units/predator/character.model",
        "kind": "character",
        "scale": 1.0,
    },
    "behemoth": {
        "path": "models/beast/units/behemoth/behemoth.model",
        "kind": "character",
        "scale": 2.0,
    },
    "beast_worker": {
        "path": "models/beast/units/worker/worker.model",
        "kind": "character",
        "scale": 1.0,
    },

    # --- WILDERNESS NPC CREATURES ---
    "monkit": {"path": "models/npc/monkit/monkit.model", "kind": "character", "scale": 1.0},
    "chiprel": {"path": "models/npc/chiprel/chiprel.model", "kind": "character", "scale": 1.0},
    "oschore": {"path": "models/npc/oschore/oschore.model", "kind": "character", "scale": 1.0},
    "kongor": {"path": "models/npc/gorey/kongor.model", "kind": "character", "scale": 0.45},
    "bearloth": {"path": "models/npc/bearloth/bearloth.model", "kind": "character", "scale": 1.0},
    # npc_gerkat.object: objSet scale 1.0 (x1.1 unit factor, same as stalker 1.2 -> 1.32)
    "gerkat": {"path": "models/npc/gerkat/gerkat.model", "kind": "character", "scale": 1.0},

    # --- LEGION STRUCTURES ---
    "stronghold": {"path": "models/human/buildings/stronghold.model", "kind": "static", "scale": 0.75},
    "stronghold2": {"path": "models/human/buildings/stronghold2.model", "kind": "static", "scale": 0.75},
    "stronghold3": {"path": "models/human/buildings/stronghold3.model", "kind": "static", "scale": 0.75},
    "armory": {"path": "models/human/buildings/arsenal.model", "kind": "static", "scale": 0.75},
    "garrison": {"path": "models/human/buildings/garrison.model", "kind": "static", "scale": 0.75},
    "lab": {"path": "models/human/buildings/monastery.model", "kind": "static", "scale": 0.75},
    "siege": {"path": "models/human/buildings/siege.model", "kind": "static", "scale": 0.75},
    "tower": {"path": "models/human/buildings/arrow_tower.model", "kind": "static", "scale": 0.75},
    "elec_tower": {"path": "models/human/buildings/elec_tower.model", "kind": "static", "scale": 0.75},
    "mag_tower": {"path": "models/human/buildings/mag_tower.model", "kind": "static", "scale": 0.75},
    "chem_tower": {"path": "models/human/buildings/chem_tower.model", "kind": "static", "scale": 0.75},
    "magnetic": {"path": "models/human/buildings/magnetic.model", "kind": "static", "scale": 0.75},
    "electric": {"path": "models/human/buildings/electric.model", "kind": "static", "scale": 0.75},
    "chemical": {"path": "models/human/buildings/chemical.model", "kind": "static", "scale": 0.75},
    "research": {"path": "models/human/buildings/research.model", "kind": "static", "scale": 0.75},
    "outpost": {"path": "models/human/buildings/outpost.model", "kind": "static", "scale": 0.75},

    # --- BEAST STRUCTURES ---
    "lair": {"path": "models/beast/buildings/lair.model", "kind": "static", "scale": 0.75},
    "sublair": {"path": "models/beast/buildings/sublair.model", "kind": "static", "scale": 0.75},
    "sanctuary": {"path": "models/beast/buildings/medic.model", "kind": "static", "scale": 0.75},
    "arcana": {"path": "models/beast/buildings/arcana.model", "kind": "static", "scale": 0.75},
    "entropy_shrine": {"path": "models/beast/buildings/entropy.model", "kind": "static", "scale": 0.75},
    "fire_shrine": {"path": "models/beast/buildings/fire.model", "kind": "static", "scale": 0.75},
    "strata_shrine": {"path": "models/beast/buildings/strata.model", "kind": "static", "scale": 0.75},
    "nexus": {"path": "models/beast/buildings/nexus.model", "kind": "static", "scale": 0.75},
    "den": {"path": "models/beast/buildings/siege.model", "kind": "static", "scale": 0.75},
    "spire": {"path": "models/beast/buildings/spire.model", "kind": "static", "scale": 0.75},
    "fire_spire": {"path": "models/beast/buildings/fire_spire.model", "kind": "static", "scale": 0.75},
    "strata_spire": {"path": "models/beast/buildings/strata_spire.model", "kind": "static", "scale": 0.75},
    "entropy_spire": {"path": "models/beast/buildings/entropy_spire.model", "kind": "static", "scale": 0.75},
    "burrow": {"path": "models/beast/buildings/burrow.model", "kind": "static", "scale": 0.75},

    # --- MINES, TACTICAL ITEMS, & 1ST-PERSON WEAPON VIEWMODELS ---
    "goldMine": {"path": "models/props/reference/mines/gold_mine.model", "kind": "static", "scale": 0.75},
    "redstoneMine": {"path": "models/props/reference/mines/redstone_mine.model", "kind": "static", "scale": 0.75},
    "redstoneMineSmall": {"path": "models/props/reference/mines/redstone_mine_small.model", "kind": "static", "scale": 0.75},
    "demoCharge": {"path": "models/human/items/demopack_projectile.model", "kind": "static", "scale": 1.2},
    "relocator": {"path": "models/human/items/relocator_projectile.model", "kind": "static", "scale": 1.2},
    "vm_bow": {"path": "models/human/weapons/ranged/bow_third.model", "kind": "viewmodel", "scale": 1.0},
    "vm_crossbow": {"path": "models/human/weapons/ranged/crossbow_third.model", "kind": "viewmodel", "scale": 1.0},
    "vm_discharger": {"path": "models/human/weapons/ranged/discharger_third.model", "kind": "viewmodel", "scale": 1.0},
    "vm_blaze": {"path": "models/human/weapons/ranged/incinerator_third.model", "kind": "viewmodel", "scale": 1.0},
    "vm_repeater": {"path": "models/human/weapons/ranged/repeater_third.model", "kind": "viewmodel", "scale": 1.0},
    "vm_fluxgun": {"path": "models/human/weapons/ranged/fluxgun_third.model", "kind": "viewmodel", "scale": 1.0},
    "vm_coilrifle": {"path": "models/human/weapons/ranged/coilrifle_third.model", "kind": "viewmodel", "scale": 1.0},
    "vm_pulsegun": {"path": "models/human/weapons/ranged/pulsegun_third.model", "kind": "viewmodel", "scale": 1.0},
    "vm_scepter_heal": {"path": "models/human/weapons/ranged/staff_third.model", "kind": "viewmodel", "scale": 1.0},
    "vm_fire": {"path": "models/beast/weapons/ranged/fire_staff_third.model", "kind": "viewmodel", "scale": 1.0},
    "vm_strata": {"path": "models/beast/weapons/ranged/strata_staff_third.model", "kind": "viewmodel", "scale": 1.0},
    "vm_entropy": {"path": "models/beast/weapons/ranged/entropy_staff_third.model", "kind": "viewmodel", "scale": 1.0},
    "vm_spore_heal": {"path": "models/beast/weapons/ranged/medic_staff_third.model", "kind": "viewmodel", "scale": 1.0},

    # --- OFFICIAL NEWERTH WORLD PROPS, BRIDGES, TREES, & RUINS ---
    "pinetree": {"path": "models/props/general_props/trees/pinetree/Pinetree.model", "kind": "tree", "scale": 1.0},
    "oak_tree": {"path": "models/props/general_props/trees/oaktree/oak_tree.model", "kind": "tree", "scale": 1.0},
    "redwood_tree": {"path": "models/props/general_props/trees/redwoodtree/redwood_tree.model", "kind": "tree", "scale": 1.0},
    "birch_tree": {"path": "models/props/general_props/trees/birchtree/birch_tree.model", "kind": "tree", "scale": 1.0},
    "hawaiintree": {"path": "models/props/general_props/trees/hawaiintree/hawaiintree.model", "kind": "tree", "scale": 1.0},
    "tallforesttree": {"path": "models/props/general_props/trees/tallforesttree/tallforesttree.model", "kind": "tree", "scale": 1.0},
    "mosstree": {"path": "models/props/general_props/trees/mosstree/mosstree.model", "kind": "tree", "scale": 1.0},
    "mosstree_dead": {"path": "models/props/general_props/trees/mosstree/mosstree_dead.model", "kind": "tree", "scale": 1.0},
    "full_tree": {"path": "models/props/general_props/trees/fulltree/full_tree.model", "kind": "tree", "scale": 1.0},
    "bush": {"path": "models/props/general_props/trees/bushes/bush.model", "kind": "tree", "scale": 1.0},
    "rope_bridge02": {"path": "models/props/general_props/bridges/rope_bridge02/rope_bridge02.model", "kind": "static", "scale": 1.0},
    "stone_bridge": {"path": "models/props/general_props/bridges/stone_bridge/stone_bridge.model", "kind": "static", "scale": 1.0},
    "moss_bridge": {"path": "models/props/general_props/bridges/moss_bridge/moss_bridge.model", "kind": "static", "scale": 1.0},
    "mossrock": {"path": "models/props/general_props/nature/rocks/mossrock.model", "kind": "static", "scale": 1.0},
    "mossrock_flat": {"path": "models/props/general_props/nature/rocks/mossrock_flat.model", "kind": "static", "scale": 1.0},
    "mossrock_dark": {"path": "models/props/general_props/nature/rocks/mossrock_dark.model", "kind": "static", "scale": 1.0},
    "stairs": {"path": "models/props/general_props/structures/stairs/stairs.model", "kind": "static", "scale": 1.0},
    "fence": {"path": "models/props/tombstone_props/western/fence.model", "kind": "static", "scale": 1.0},
    "hut1": {"path": "models/props/general_props/structures/hut1/hut1.model", "kind": "static", "scale": 1.0},
    "hut2": {"path": "models/props/general_props/structures/hut1/hut2.model", "kind": "static", "scale": 1.0},
    "hut3": {"path": "models/props/general_props/structures/hut1/hut3.model", "kind": "static", "scale": 1.0},
    "ruins_wall": {"path": "models/props/general_props/ruins/ruins_wall.model", "kind": "static", "scale": 1.0},
    "ruins_ramp": {"path": "models/props/general_props/ruins/ruins_ramp.model", "kind": "static", "scale": 1.0},
    "ruins_tower": {"path": "models/props/general_props/structures/towers/ruins_tower.model", "kind": "static", "scale": 1.0},
    "ruins_village": {"path": "models/props/general_props/ruins/ruins_village.model", "kind": "static", "scale": 1.0},
    "ruins_bunker": {"path": "models/props/general_props/ruins/ruins_bunker.model", "kind": "static", "scale": 1.0},
    "ruins_building": {"path": "models/props/general_props/ruins/ruins_building.model", "kind": "static", "scale": 1.0},
    "spawnflag": {"path": "models/props/reference/flags/flag.model", "kind": "static", "scale": 1.0},
}

ICON_SPECS = {
    # Units
    "unit_nomad": "models/human/units/nomad/icon",
    "unit_savage": "models/human/units/savage/icon",
    "unit_chaplain": "models/human/units/medic/icon",
    "unit_legionnaire": "models/human/units/legionnaire/icon",
    "unit_ballista": "models/human/units/ballista/icon",
    "unit_catapult": "models/human/units/catapult/icon",
    "unit_scavenger": "models/beast/units/scavenger/icon",
    "unit_stalker": "models/beast/units/stalker/icon",
    "unit_summoner": "models/beast/units/shaman/icon",
    "unit_predator": "models/beast/units/predator/icon",
    "unit_behemoth": "models/beast/units/behemoth/icon",
    "unit_human_worker": "models/human/units/worker/icon",
    "unit_beast_worker": "models/beast/units/worker/icon",
    # Melee & Ranged Weapons / Spells / Items
    "melee_hatchet": "models/human/weapons/melee/icons/hatchet",
    "melee_saber": "models/human/weapons/melee/icons/saber",
    "melee_axe": "models/human/weapons/melee/icons/axe",
    "melee_staff": "models/human/weapons/melee/icons/staff",
    "melee_claw": "models/beast/weapons/melee/icons/stalkerclaw",
    "melee_bonesword": "models/beast/weapons/melee/icons/bonesword",
    "melee_predatorclaw": "models/beast/weapons/melee/icons/predatorclaw",
    "melee_venomous": "models/beast/weapons/melee/icons/venomous",
    "melee_rabid": "models/beast/weapons/melee/icons/rabid",
    "melee_vamp": "models/beast/weapons/melee/icons/vamp",
    "melee_summoner": "models/beast/weapons/siege/summoner_melee",
    "melee_behemoth": "models/beast/weapons/siege/behemoth",
    "wep_crossbow": "models/human/weapons/ranged/icons/crossbow",
    "wep_discharger": "models/human/weapons/ranged/icons/discharger",
    "wep_blaze": "models/human/weapons/ranged/icons/incinerator",
    "wep_repeater": "models/human/weapons/ranged/icons/repeater",
    "wep_fluxgun": "models/human/weapons/ranged/icons/fluxgun",
    "wep_coilrifle": "models/human/weapons/ranged/icons/coilrifle",
    "wep_pulsegun": "models/human/weapons/ranged/icons/pulsegun",
    "wep_scepter_heal": "models/human/weapons/ranged/icons/cure",
    "wep_blessed_potion": "models/human/weapons/ranged/icons/regenerate",
    "wep_revive": "models/human/weapons/ranged/icons/revive",
    "wep_spit": "models/beast/weapons/ranged/icons/chaosbolt",
    "wep_ember": "models/beast/weapons/ranged/icons/ember",
    "wep_beast_blaze": "models/beast/weapons/ranged/icons/blaze",
    "wep_frostbolt": "models/beast/weapons/ranged/icons/frost",
    "wep_surge": "models/beast/weapons/ranged/icons/surge",
    "wep_fireball": "models/beast/weapons/ranged/icons/fireball",
    "wep_tempest": "models/beast/weapons/ranged/icons/tempest",
    "wep_spore_heal": "models/beast/weapons/ranged/icons/heal",
    "wep_beast_revive": "models/beast/weapons/ranged/icons/revive",
    "item_democharge": "models/human/items/icons/demopack",
    "item_relocater": "models/human/items/icons/relocater",
    "item_medkit": "models/human/items/icons/medipack",
    "item_ammo_pack": "models/human/items/icons/generic_ammo",
    "item_landmine": "models/human/items/icons/mine",
    "item_motion_sensor": "models/human/items/icons/electric_eye",
    "item_imobilizer": "models/human/items/icons/immobilizer",
    "item_disruptor": "models/human/items/icons/disruptor",
    "item_stamina_boost": "models/beast/items/icons/staminaboost",
    "item_mana_stone": "models/beast/items/icons/manarestore",
    "item_beast_fire_trap": "models/beast/items/icons/fireward",
    "item_beast_snare": "models/beast/items/icons/snare",
    "item_beast_camo": "models/beast/items/icons/camouflage",
    "item_beast_portal": "models/beast/items/icons/portal",
    "item_beast_regen": "models/beast/items/icons/healthrestore",
    "item_beast_rabid": "models/beast/items/icons/6thsense",
    "item_beast_immolate": "models/beast/items/icons/sacrifice",
    "item_beast_protect": "models/beast/items/icons/stormshield",
    "item_beast_6thsense": "models/beast/items/icons/6thsense",
    # Buildings
    "bldg_stronghold": "models/human/buildings/icons/stronghold",
    "bldg_armory": "models/human/buildings/icons/arsenal",
    "bldg_garrison": "models/human/buildings/icons/garrison",
    "bldg_lab": "models/human/buildings/icons/monastery",
    "bldg_siege": "models/human/buildings/icons/siege",
    "bldg_tower": "models/human/buildings/icons/arrow_tower",
    "bldg_outpost": "models/human/buildings/icons/outpost",
    "bldg_lair": "models/beast/buildings/icons/lair",
    "bldg_sublair": "models/beast/buildings/icons/sublair",
    "bldg_sanctuary": "models/beast/buildings/icons/sanctuary",
    "bldg_arcana": "models/beast/buildings/icons/entropy",
    "bldg_den": "models/beast/buildings/icons/siege",
    "bldg_spire": "models/beast/buildings/icons/fire_spire",
    "bldg_burrow": "models/beast/buildings/icons/burrow",
    # Commander & Tactical Grid Icons
    "cmd_attack": "gui/elementary/gridmenus/icons/attack_icon",
    "cmd_build": "gui/elementary/gridmenus/icons/build_icon",
    "cmd_move": "gui/elementary/gridmenus/icons/move_icon",
    "cmd_guard": "gui/elementary/gridmenus/icons/guard",
    "cmd_rally": "gui/standard/flag0000",
    "cmd_promote_human": "gui/elementary/gridmenus/icons/promote_human",
    "cmd_promote_beast": "gui/elementary/gridmenus/icons/promote_beast",
    "cmd_electrify": "gui/elementary/gridmenus/icons/electrify_icon",
    "cmd_magshield": "gui/elementary/gridmenus/icons/magneticshield",
    "cmd_adrenaline": "gui/elementary/gridmenus/icons/adrenaline",
    "cmd_demolish": "gui/elementary/gridmenus/icons/demolish",
}

PORTRAIT_SPECS = {
    "nomad": "gui/standard/human_nomad_unit.s2g",
    "savage": "gui/standard/human_savage_unit.s2g",
    "chaplain": "gui/standard/human_medic_unit.s2g",
    "legionnaire": "gui/standard/human_legionnaire_unit.s2g",
    "ballista": "gui/standard/human_ballista_unit.s2g",
    "catapult": "gui/standard/human_catapult_unit.s2g",
    "scavenger": "gui/standard/beast_scavenger_unit.s2g",
    "stalker": "gui/standard/beast_stalker_unit.s2g",
    "summoner": "gui/standard/beast_summoner_unit.s2g",
    "predator": "gui/standard/beast_predator_unit.s2g",
    "behemoth": "gui/standard/beast_behemoth_unit.s2g",
}

GUI_SPECS: dict[str, dict] = {
    # Logos, Main Menu & Faction Splash Art
    "logo_savage": {"path": "gui/standard/nfm_savage_logo.tga"},
    "logo_savage_shd": {"path": "gui/standard/nfm_savage_logo_shd.tga"},
    "logo_newerth": {"path": "gui/standard/nfm_newerth_logo.tga"},
    "mainmenu_sidebar": {"path": "gui/standard/nfm_mainmenu_buttons.tga"},
    "race_human": {"path": "gui/standard/nfm_human_race.tga", "size": (594, 800)},
    "race_beast": {"path": "gui/standard/nfm_beast_race.tga", "size": (1066, 800)},
    "team_human": {"path": "gui/standard/startup/nfm_human_team_select.s2g"},
    "team_beast": {"path": "gui/standard/startup/nfm_beast_team_select.s2g"},
    "unit_select_bg": {"path": "gui/standard/nfm_unit_select.s2g"},
    "paper_bg": {"path": "gui/standard/nfm_paper_background.s2g"},
    "victory": {"path": "gui/standard/victory.s2g"},
    "defeat": {"path": "gui/standard/defeat.s2g"},
    # Carved Stone / Wood / Organic Buttons & Slot Frames
    "small_btn": {"path": "gui/standard/small_button.s2g"},
    "small_btn_over": {"path": "gui/standard/small_button_over.s2g"},
    "small_btn_down": {"path": "gui/standard/small_button_down.s2g"},
    "medium_btn": {"path": "gui/standard/medium_button.s2g"},
    "medium_btn_over": {"path": "gui/standard/medium_button_over.s2g"},
    "large_btn": {"path": "gui/standard/large_button.s2g"},
    "large_btn_over": {"path": "gui/standard/large_button_over.s2g"},
    "human_btn_1": {"path": "gui/standard/human_button_1.s2g"},
    "human_btn_1_over": {"path": "gui/standard/human_button_1_over.s2g"},
    "beast_btn_1": {"path": "gui/standard/beast_button_1.s2g"},
    "beast_btn_1_over": {"path": "gui/standard/beast_button_1_over.s2g"},
    "item_box": {"path": "gui/standard/item_box.s2g"},
    "itemselection": {"path": "gui/standard/itemselection.s2g"},
    # Faction In-Game Warrior & RTS Commander HUD Containers
    "human_minimap_frame": {"path": "gui/standard/fps/human_minimap_frame.s2g"},
    "beast_minimap_frame": {"path": "gui/standard/fps/beast_minimap_frame.s2g"},
    "human_health_container": {"path": "gui/standard/fps/human_health_container.s2g"},
    "beast_health_container": {"path": "gui/standard/fps/beast_health_container.s2g"},
    "human_exp_sprint": {"path": "gui/standard/fps/human_exp_sprint_containers.s2g"},
    "beast_exp_sprint": {"path": "gui/standard/fps/beast_exp_sprint_containers.s2g"},
    "human_inventory": {"path": "gui/standard/fps/human_inventory.s2g"},
    "beast_inventory": {"path": "gui/standard/fps/beast_inventory.s2g"},
    "human_taskbar": {"path": "gui/standard/fps/human_taskbar_new.s2g"},
    "beast_taskbar": {"path": "gui/standard/fps/beast_taskbar_new.s2g"},
    "human_officerbar": {"path": "gui/standard/fps/human_officerbar.s2g"},
    "beast_officerbar": {"path": "gui/standard/fps/beast_officerbar.s2g"},
    "human_team_status": {"path": "gui/standard/fps/human_team_status.s2g", "size": (512, 256)},
    "beast_team_status": {"path": "gui/standard/fps/beast_team_status.s2g", "size": (512, 256)},
    "minimal_team": {"path": "gui/standard/fps/minimal_team.s2g"},
    "human_cmd_panel": {"path": "gui/standard/commander/human_nfm_command_panel.s2g"},
    "beast_cmd_panel": {"path": "gui/standard/commander/beast_nfm_command_panel.s2g"},
    "human_cmd_top": {"path": "gui/standard/commander/human_nfm_command_topstrip.s2g"},
    "beast_cmd_top": {"path": "gui/standard/commander/beast_nfm_command_topstrip.s2g"},
    # Economy, Worker Status, Cursors, Crosshairs & Minimap Blips
    "gold_icon": {"path": "gui/standard/gold.s2g"},
    "redstone_icon": {"path": "gui/standard/redstone.s2g"},
    "coins_icon": {"path": "gui/standard/coins/nl_coins30.s2g"},
    "worker_human_status": {"path": "gui/standard/status_worker.s2g"},
    "worker_beast_status": {"path": "gui/standard/status_beastworker.s2g", "size": (64, 64)},
    "cursor_arrow": {"path": "textures/cursors/arrow.s2g"},
    "xhair_ranged": {"path": "textures/cursors/xhair1.s2g", "size": (128, 128)},
    "xhair_melee": {"path": "textures/cursors/xhair_circle.s2g", "size": (128, 128)},
    "mm_friend_arrow": {"path": "textures/minimap/friend_arrow.s2g"},
    "mm_friend_bldg": {"path": "textures/minimap/friend_building.s2g"},
    "mm_enemy_bldg": {"path": "textures/minimap/enemy_building.s2g"},
    "mm_friend_officer": {"path": "textures/minimap/friend_officer.s2g"},
    "mm_rally_flag": {"path": "gui/standard/flag0000.s2g"},
}

FONT_SPECS = {
    "standard": "standard.ttf",
    "englishtowne": "englishtowne.ttf",
}

SFX_SPECS = {
    # GUI, Economy & Alerts
    "ui_click": ["sound/gui/button_click.ogg"],
    "ui_hover": ["sound/gui/button_over.ogg"],
    "ui_forward": ["sound/gui/button_forward.ogg"],
    "ui_back": ["sound/gui/button_back.ogg"],
    "welcome": ["sound/general/welcome.ogg"],
    "buy": ["sound/general/buy.ogg", "sound/gui/gold_coin.ogg"],
    "gold": ["sound/general/get_gold.ogg", "sound/gui/gold_coin.ogg"],
    "gold_deposit": ["sound/general/gold_deposit.ogg"],
    "levelup": ["sound/human/player/levelup.ogg", "sound/general/goodiebag_pickup.ogg"],
    "levelup_beast": ["sound/beast/player/levelup.ogg"],
    "respawn": ["sound/human/player/respawn.ogg"],
    "horn": ["sound/general/friendly_ping.ogg", "sound/general/notification.ogg"],
    "enemy_ping": ["sound/general/enemy_ping.ogg"],
    "duel": ["sound/general/duel.ogg"],
    "place_error": ["sound/general/place_error.ogg"],
    # Ranged Weapons & Siege
    "crossbow": ["sound/human/weapons/crossbow_fire.ogg", "sound/human/weapons/marksmanbow_release.ogg"],
    "discharger": ["sound/human/weapons/discharger_fire.ogg"],
    "blaze": ["sound/beast/weapons/blaze_fire.ogg"],
    "repeater": ["sound/human/weapons/repeater_fire.ogg"],
    "flux": ["sound/human/weapons/fluxgun_fire_1.ogg", "sound/human/weapons/fluxgun_fire_2.ogg"],
    "coil": ["sound/human/weapons/coilrifle_fire.ogg"],
    "pulsecannon": ["sound/human/weapons/pulsecannon_fire.ogg"],
    "mortar": ["sound/human/weapons/mortar_fire.ogg", "sound/human/weapons/pulsecannon_fire.ogg"],
    "ballista_fire": ["sound/human/weapons/ballista_fire.ogg"],
    "ballista_reload": ["sound/human/weapons/ballista_reload.ogg"],
    "catapult_fire": ["sound/human/weapons/catapult_fire.ogg"],
    "catapult_reload": ["sound/human/weapons/catapult_reload.ogg"],
    "heal_staff": ["sound/human/units/medic/heal.ogg"],
    "arise": ["sound/human/units/medic/arise.ogg"],
    "spit": ["sound/beast/weapons/chaos_bolt_fire.ogg"],
    "fire": ["sound/beast/weapons/ember_fire.ogg", "sound/beast/weapons/blaze_fire.ogg"],
    "frostbolt": ["sound/beast/weapons/frost_bolt_fire.ogg"],
    "lightning": ["sound/beast/weapons/lightning_strike.ogg"],
    "fireball": ["sound/beast/weapons/fireball_fire.ogg"],
    "tempest": ["sound/beast/weapons/tempest_fire.ogg"],
    "explosion": ["sound/beast/weapons/fireball_explosion.ogg", "sound/effects/pulse_explosion_1.ogg"],
    "demopack_explosion": ["sound/human/items/demopack_explosion.ogg"],
    # Melee Swings, Grunts, Impacts, Shield Block & Leap
    "slash": [
        "sound/human/units/savage/attack_1.ogg",
        "sound/human/units/savage/attack_2.ogg",
        "sound/human/units/savage/attack_3.ogg",
    ],
    "slash_nomad": [
        "sound/human/units/nomad/attack_1.ogg",
        "sound/human/units/nomad/attack_2.ogg",
    ],
    "slash_savage": [
        "sound/human/units/savage/attack_1.ogg",
        "sound/human/units/savage/attack_2.ogg",
        "sound/human/units/savage/attack_3.ogg",
    ],
    "slash_chaplain": [
        "sound/human/units/medic/attack_1.ogg",
        "sound/human/units/medic/attack_2.ogg",
    ],
    "slash_legionnaire": [
        "sound/human/units/legionnaire/attack_1.ogg",
        "sound/human/units/legionnaire/attack_2.ogg",
        "sound/human/units/legionnaire/attack_3.ogg",
    ],
    "slash_scavenger": [
        "sound/beast/units/scavenger/attack_1.ogg",
        "sound/beast/units/scavenger/attack_2.ogg",
        "sound/beast/units/scavenger/attack_3.ogg",
    ],
    "slash_stalker": [
        "sound/beast/units/stalker/attack_1.ogg",
        "sound/beast/units/stalker/attack_2.ogg",
        "sound/beast/units/stalker/attack_3.ogg",
    ],
    "slash_summoner": [
        "sound/beast/units/shaman/shaman_attack_1.ogg",
        "sound/beast/units/shaman/shaman_attack_2.ogg",
    ],
    "slash_predator": [
        "sound/beast/units/predator/attack_1.ogg",
        "sound/beast/units/predator/attack_2.ogg",
        "sound/beast/units/predator/attack_3.ogg",
    ],
    "slash_behemoth": [
        "sound/beast/units/behemoth/attack_1.ogg",
        "sound/beast/units/treant/melee_1.ogg",
        "sound/beast/units/treant/melee_2.ogg",
        "sound/beast/units/treant/melee_3.ogg",
    ],
    "grunt_human": [
        "sound/human/units/savage/attack_grunt_1.ogg",
        "sound/human/units/savage/attack_grunt_2.ogg",
    ],
    "hitmarker": [
        "sound/general/impact/melee/flesh_1.ogg",
        "sound/general/impact/melee/flesh_2.ogg",
        "sound/general/impact/melee/flesh_3.ogg",
    ],
    "impact_structure": [
        "sound/general/impact/melee/generic_1.ogg",
        "sound/general/impact/melee/generic_2.ogg",
        "sound/beast/units/behemoth/trunk_impact.ogg",
    ],
    "block": [
        "sound/general/block_1.ogg",
        "sound/general/block_2.ogg",
        "sound/general/block_3.ogg",
    ],
    "interrupt": ["sound/effects/protection_hit_1.ogg"],
    "guardbreak": ["sound/beast/items/frenzy_crystal_shatter.ogg"],
    "leap": ["sound/general/beast_pounce.ogg"],
    # Jumps, Footsteps & Deaths
    "jump_human": [
        "sound/human/units/nomad/jump.ogg",
        "sound/general/footsteps/human/jump_light.ogg",
    ],
    "jump_beast": [
        "sound/beast/units/shared/jump.ogg",
        "sound/beast/units/predator/jump.ogg",
    ],
    "step_human_light": [
        "sound/general/footsteps/human/grass_light_1.ogg",
        "sound/general/footsteps/human/grass_light_2.ogg",
        "sound/general/footsteps/human/grass_light_3.ogg",
        "sound/general/footsteps/human/grass_light_4.ogg",
    ],
    "step_human_heavy": [
        "sound/general/footsteps/human/grass_heavy_1.ogg",
        "sound/general/footsteps/human/grass_heavy_2.ogg",
        "sound/general/footsteps/human/grass_heavy_3.ogg",
        "sound/general/footsteps/human/grass_heavy_4.ogg",
    ],
    "step_beast_light": [
        "sound/general/footsteps/beast/grass_light_1.ogg",
        "sound/general/footsteps/beast/grass_light_2.ogg",
        "sound/general/footsteps/beast/grass_light_3.ogg",
        "sound/general/footsteps/beast/grass_light_4.ogg",
    ],
    "step_behemoth": [
        "sound/general/footsteps/beast/behemoth_1.ogg",
        "sound/general/footsteps/beast/behemoth_2.ogg",
        "sound/general/footsteps/beast/behemoth_3.ogg",
        "sound/general/footsteps/beast/behemoth_4.ogg",
    ],
    "step_ballista": ["sound/general/footsteps/human/ballista_move.ogg"],
    "step_catapult": ["sound/general/footsteps/human/catapult_move.ogg"],
    "death_human": [
        "sound/human/units/savage/death.ogg",
        "sound/human/units/legionnaire/death.ogg",
        "sound/human/units/medic/death.ogg",
    ],
    "death_beast": [
        "sound/beast/units/stalker/death.ogg",
        "sound/beast/units/scavenger/death.ogg",
        "sound/beast/units/predator/death.ogg",
    ],
    "death_behemoth": [
        "sound/beast/units/behemoth/death.ogg",
        "sound/beast/units/behemoth/body_fall.ogg",
    ],
    "player_death": ["sound/general/player_death.ogg"],
    "enemy_death": ["sound/general/enemy_death.ogg"],
    # Items, Workers, Construction & Commander Callouts
    "medkit": ["sound/human/items/medkit_use.ogg"],
    "mana_kit": ["sound/beast/items/mana_restore.ogg"],
    "beep": ["sound/human/items/landmine_ping.ogg"],
    "mine_place": ["sound/human/items/landmine_place.ogg"],
    "teleport": ["sound/human/items/relocator.ogg"],
    "build": ["sound/general/building_place.ogg", "sound/general/construction.ogg"],
    "building_complete_human": ["sound/human/worker/building_constructed_1.ogg"],
    "building_complete_beast": ["sound/beast/worker/building_constructed_1.ogg"],
    "building_collapse": ["sound/effects/building_collapse.ogg"],
    "worker_mine": [
        "sound/human/units/worker/mine_1.ogg",
        "sound/human/units/worker/mine_2.ogg",
        "sound/beast/units/worker/mine.ogg",
        "sound/general/mine.ogg",
    ],
    "worker_repair": [
        "sound/human/units/worker/repair_1.ogg",
        "sound/human/units/worker/repair_2.ogg",
        "sound/beast/units/worker/repair.ogg",
    ],
    "worker_confirm_human": [
        "sound/human/worker/confirm_1.ogg",
        "sound/human/worker/confirm_2.ogg",
        "sound/human/worker/confirm_3.ogg",
    ],
    "worker_confirm_beast": [
        "sound/beast/worker/confirm_1.ogg",
        "sound/beast/worker/confirm_2.ogg",
        "sound/beast/worker/confirm_3.ogg",
    ],
    "cmd_attack_human": ["sound/human/commander/attack_here_1.ogg"],
    "cmd_build_human": ["sound/human/commander/build_here_1.ogg"],
    "cmd_defend_human": ["sound/human/commander/defend_area_1.ogg"],
    "cmd_attack_beast": ["sound/beast/commander/attack_here_1.ogg"],
    "cmd_build_beast": ["sound/beast/commander/build_here_1.ogg"],
    "cmd_defend_beast": ["sound/beast/commander/defend_area_1.ogg"],
    # Wilderness NPCs (Monkits, Kongor, Bearloths, Oschores, Chiprels)
    "npc_monkit_atk": ["sound/npc/monkit_attack_1.ogg", "sound/npc/monkit_attack_2.ogg"],
    "npc_monkit_hit": ["sound/npc/monkit_wounded_1.ogg"],
    "npc_kongor_atk": ["sound/npc/gorilla_attack_1.ogg", "sound/npc/gorilla_attack_2.ogg"],
    "npc_kongor_death": ["sound/npc/gorilla_death.ogg"],
    "npc_bearloth_atk": ["sound/npc/snowbeast_attack.ogg"],
    "npc_bearloth_death": ["sound/npc/snowbeast_death.ogg"],
    "npc_oschore_atk": ["sound/npc/oschore_attack.ogg"],
    "npc_oschore_hit": ["sound/npc/oschore_wounded.ogg"],
    "npc_chiprel_atk": ["sound/npc/squirrel_attack_1.ogg"],
}

MUSIC_SPECS = [
    {
        "id": "the_savage_age",
        "title": "The Savage Age",
        "role": "menu",
        "path": "music/the_savage_age.ogg",
    },
    {
        "id": "a_new_earth",
        "title": "A New Earth",
        "role": "battle",
        "map": "eden2",
        "path": "music/a_new_earth.ogg",
    },
    {
        "id": "lost_hills",
        "title": "Lost Hills",
        "role": "battle",
        "map": "crossroads",
        "path": "music/lost_hills.ogg",
    },
    {
        "id": "the_legion_advances_by_moonlight",
        "title": "The Legion Advances by Moonlight",
        "role": "battle",
        "map": "xr_skirmish",
        "path": "music/the_legion_advances_by_moonlight.ogg",
    },
    {
        "id": "to_rebuild_and_restore",
        "title": "To Rebuild and Restore",
        "role": "victory",
        "path": "music/to_rebuild_and_restore.ogg",
    },
]

AMBIENCE_SPECS = {
    "eden2": "sound/environment/ambient_forest.ogg",
    "eden2_water": "sound/environment/ambient_creek.ogg",
    "xr_skirmish": "sound/environment/ambient_jungle_1.ogg",
    "crossroads": "sound/environment/ambient_wind_leaves.ogg",
}

UNIT_JUMP_SFX_SPECS: dict[str, list[str]] = {
    "nomad": ["sound/human/units/nomad/jump.ogg"],
    "savage": ["sound/human/units/savage/jump.ogg"],
    "chaplain": ["sound/human/units/medic/jump.ogg"],
    "legionnaire": ["sound/human/units/legionnaire/jump.ogg"],
    "human_worker": ["sound/human/units/nomad/jump.ogg"],
    "scavenger": ["sound/beast/units/shared/jump.ogg"],
    "stalker": ["sound/beast/units/shared/jump.ogg"],
    "summoner": ["sound/beast/units/shared/jump.ogg"],
    "predator": ["sound/beast/units/predator/jump.ogg"],
    "beast_worker": ["sound/beast/units/shared/jump.ogg"],
}


def extract_all_audio(vfs: SavageVFS, sfx_dir: str, music_dir: str) -> tuple[dict[str, str], dict[str, list[str]], list[dict], dict[str, str], dict[str, list[str]]]:
    """Extract all official SFX multi-variants, per-class jump SFX, music tracks, and map ambience loops."""
    if os.path.isdir(sfx_dir):
        shutil.rmtree(sfx_dir)
    if os.path.isdir(music_dir):
        shutil.rmtree(music_dir)
    os.makedirs(sfx_dir, exist_ok=True)
    os.makedirs(music_dir, exist_ok=True)

    sfx_map: dict[str, str] = {}
    sfx_variants: dict[str, list[str]] = {}
    for skey, cands in SFX_SPECS.items():
        urls: list[str] = []
        for idx, cpath in enumerate(cands):
            sbytes = vfs.read_file(cpath)
            if sbytes is None:
                continue
            ext = posixpath.splitext(cpath)[1].lower()
            out_name = f"{skey}{ext}" if idx == 0 else f"{skey}_{idx + 1}{ext}"
            with open(os.path.join(sfx_dir, out_name), "wb") as fh:
                fh.write(sbytes)
            urls.append(f"/assets/sfx/{out_name}")
        if urls:
            sfx_map[skey] = urls[0]
            sfx_variants[skey] = urls

    unit_jump_sfx: dict[str, list[str]] = {}
    for ucls, jcands in UNIT_JUMP_SFX_SPECS.items():
        jurls: list[str] = []
        for idx, jpath in enumerate(jcands):
            jbytes = vfs.read_file(jpath)
            if jbytes is None:
                continue
            ext = posixpath.splitext(jpath)[1].lower()
            out_name = f"unit_jump_{ucls}{ext}" if idx == 0 else f"unit_jump_{ucls}_{idx + 1}{ext}"
            with open(os.path.join(sfx_dir, out_name), "wb") as fh:
                fh.write(jbytes)
            jurls.append(f"/assets/sfx/{out_name}")
        if jurls:
            unit_jump_sfx[ucls] = jurls

    music_list: list[dict] = []
    for mspec in MUSIC_SPECS:
        mbytes = vfs.read_file(mspec["path"])
        if mbytes is None:
            continue
        ext = posixpath.splitext(mspec["path"])[1].lower()
        out_name = f"{mspec['id']}{ext}"
        with open(os.path.join(music_dir, out_name), "wb") as fh:
            fh.write(mbytes)
        entry = {
            "id": mspec["id"],
            "title": mspec["title"],
            "role": mspec["role"],
            "url": f"/assets/music/{out_name}",
            "bytes": len(mbytes),
        }
        if "map" in mspec:
            entry["map"] = mspec["map"]
        music_list.append(entry)

    ambience_map: dict[str, str] = {}
    for akey, apath in AMBIENCE_SPECS.items():
        abytes = vfs.read_file(apath)
        if abytes is None:
            continue
        ext = posixpath.splitext(apath)[1].lower()
        out_name = f"amb_{akey}{ext}"
        with open(os.path.join(sfx_dir, out_name), "wb") as fh:
            fh.write(abytes)
        ambience_map[akey] = f"/assets/sfx/{out_name}"

    return sfx_map, sfx_variants, music_list, ambience_map, unit_jump_sfx


def resize_gui_rgba_clamped(w: int, h: int, rgba: bytearray, target_w: int, target_h: int) -> bytearray:
    """Clamped-edge bilinear resampler for non-tiling GUI artwork & alpha-cutout HUD frames."""
    if w == target_w and h == target_h:
        return bytearray(rgba)
    if w == target_w * 2 and h == target_h * 2:
        return resize_and_upscale_rgba(w, h, rgba, target_w, target_h, sharpen=False)
    out = bytearray(target_w * target_h * 4)
    scale_x = w / target_w
    scale_y = h / target_h
    max_x = w - 1
    max_y = h - 1
    for ty in range(target_h):
        fy = (ty + 0.5) * scale_y - 0.5
        iy = int(math.floor(fy))
        wy = fy - iy
        iwy = 1.0 - wy
        iy0 = 0 if iy < 0 else (max_y if iy > max_y else iy)
        iy1 = 0 if iy + 1 < 0 else (max_y if iy + 1 > max_y else iy + 1)
        for tx in range(target_w):
            fx = (tx + 0.5) * scale_x - 0.5
            ix = int(math.floor(fx))
            wx = fx - ix
            iwx = 1.0 - wx
            ix0 = 0 if ix < 0 else (max_x if ix > max_x else ix)
            ix1 = 0 if ix + 1 < 0 else (max_x if ix + 1 > max_x else ix + 1)
            p00 = (iy0 * w + ix0) * 4
            p10 = (iy0 * w + ix1) * 4
            p01 = (iy1 * w + ix0) * 4
            p11 = (iy1 * w + ix1) * 4
            w00 = iwx * iwy
            w10 = wx * iwy
            w01 = iwx * wy
            w11 = wx * wy
            dst = (ty * target_w + tx) * 4
            for c in range(4):
                val = (
                    rgba[p00 + c] * w00
                    + rgba[p10 + c] * w10
                    + rgba[p01 + c] * w01
                    + rgba[p11 + c] * w11
                )
                out[dst + c] = max(0, min(255, int(val + 0.5)))
    return out


def extract_all_gui(
    vfs: SavageVFS,
    icons_dir: str,
    gui_dir: str,
    fonts_dir: str,
) -> tuple[dict[str, str], dict[str, str], dict[str, str], dict[str, str]]:
    """Extract 64x64 icons, authentic HUD/Menu GUI frames, 256x256 unit portraits, and official TTF fonts."""
    for d in (icons_dir, gui_dir, fonts_dir):
        if os.path.isdir(d):
            shutil.rmtree(d)
        os.makedirs(d, exist_ok=True)

    icons_map: dict[str, str] = {}
    for ikey, ipath in ICON_SPECS.items():
        dec = vfs.decode_image(ipath)
        if dec is not None:
            iw, ih, irgba, _ = dec
            icon64 = resize_gui_rgba_clamped(iw, ih, irgba, 64, 64)
            out_icon = os.path.join(icons_dir, f"{ikey}.png")
            with open(out_icon, "wb") as fh:
                fh.write(encode_png_rgba(64, 64, icon64))
            icons_map[ikey] = f"/assets/icons/{ikey}.png"

    gui_map: dict[str, str] = {}
    for gkey, gspec in GUI_SPECS.items():
        dec = vfs.decode_image(gspec["path"])
        if dec is None:
            continue
        gw, gh, grgba, _ = dec
        if "size" in gspec:
            tw, th = gspec["size"]
            grgba = resize_gui_rgba_clamped(gw, gh, grgba, tw, th)
            gw, gh = tw, th
        out_gui = os.path.join(gui_dir, f"{gkey}.png")
        with open(out_gui, "wb") as fh:
            fh.write(encode_png_rgba(gw, gh, grgba))
        gui_map[gkey] = f"/assets/gui/{gkey}.png"

    portraits_map: dict[str, str] = {}
    for pkey, ppath in PORTRAIT_SPECS.items():
        dec = vfs.decode_image(ppath)
        if dec is None:
            continue
        pw, ph, prgba, _ = dec
        out_p = os.path.join(gui_dir, f"portrait_{pkey}.png")
        with open(out_p, "wb") as fh:
            fh.write(encode_png_rgba(pw, ph, prgba))
        portraits_map[pkey] = f"/assets/gui/portrait_{pkey}.png"

    fonts_map: dict[str, str] = {}
    for fkey, fpath in FONT_SPECS.items():
        fbytes = vfs.read_file(fpath)
        if fbytes is None:
            continue
        out_f = os.path.join(fonts_dir, f"{fkey}.ttf")
        with open(out_f, "wb") as fh:
            fh.write(fbytes)
        fonts_map[fkey] = f"/assets/fonts/{fkey}.ttf"

    return icons_map, gui_map, portraits_map, fonts_map


# ============================================================================
# 7. OFFICIAL GAMEPLAY PARAMETERS, OBJECT STATS, XP TABLES & ENGINE CVARS
# ============================================================================

def _shlex_split_line(line: str) -> list[str]:
    """Tokenize a Silverback .object / .cfg line respecting double quotes and // comments."""
    out: list[str] = []
    cur: list[str] = []
    in_quote = False
    i = 0
    n = len(line)
    while i < n:
        ch = line[i]
        if not in_quote and ch == "/" and i + 1 < n and line[i + 1] == "/":
            break
        if ch == '"':
            in_quote = not in_quote
            i += 1
            continue
        if not in_quote and ch in (" ", "\t", "\r", "\n"):
            if cur:
                out.append("".join(cur))
                cur = []
            i += 1
            continue
        cur.append(ch)
        i += 1
    if cur:
        out.append("".join(cur))
    return out


def _coerce_scalar(val: str) -> int | float | str:
    try:
        return int(val)
    except ValueError:
        pass
    try:
        f = float(val)
        if math.isfinite(f):
            return round(f, 6)
    except ValueError:
        pass
    return val


def _parse_silverback_kv_script(text: str, cmd_prefix: str) -> dict:
    """Parse objSet / meleeEdit+meleeSet / stateSet directives from a Silverback .object or .state script."""
    props: dict[str, object] = {}
    melee_moves: dict[str, dict[str, object]] = {}
    cur_melee: str | None = None
    for raw_line in text.splitlines():
        toks = _shlex_split_line(raw_line)
        if len(toks) < 2:
            continue
        if toks[0] in ("atkEdit", "meleeEdit"):
            cur_melee = str(toks[1])
            melee_moves.setdefault(cur_melee, {})
            continue
        if toks[0] in ("atkSet", "meleeSet") and cur_melee is not None and len(toks) >= 3:
            mvals = [_coerce_scalar(t) for t in toks[2:]]
            melee_moves[cur_melee][str(toks[1])] = mvals[0] if len(mvals) == 1 else mvals
            continue
        if len(toks) < 3 or toks[0] != cmd_prefix:
            continue
        key = toks[1]
        vals = [_coerce_scalar(t) for t in toks[2:]]
        if key.startswith("[") and key.endswith("]") and len(vals) >= 2:
            move_name = key[1:-1]
            sub_key = str(vals[0])
            sub_val = vals[1] if len(vals) == 2 else vals[1:]
            melee_moves.setdefault(move_name, {})[sub_key] = sub_val
        elif key in ("maxCarry", "mineRateAdv", "cost") and len(vals) >= 2:
            sub_map = props.setdefault(key, {})
            if isinstance(sub_map, dict):
                sub_map[str(vals[0])] = vals[1]
        else:
            props[key] = vals[0] if len(vals) == 1 else vals
    if melee_moves:
        props["moves"] = melee_moves
    return props


def _parse_exptable_cfg(text: str) -> list[dict]:
    """Parse configs/exptable_*.cfg into ordered per-level XP thresholds & stat bonuses."""
    levels: dict[int, dict[str, object]] = {}
    cur_lvl: int | None = None
    default_points = 100
    for raw_line in text.splitlines():
        toks = _shlex_split_line(raw_line)
        if len(toks) < 2:
            continue
        if toks[0] == "expEdit":
            cur_lvl = int(toks[1])
            levels.setdefault(cur_lvl, {"level": cur_lvl, "points": default_points if cur_lvl > 1 else 0})
        elif toks[0] == "expSet" and cur_lvl is not None and len(toks) >= 3:
            k = toks[1]
            v = _coerce_scalar(toks[2]) if len(toks) == 3 else [_coerce_scalar(x) for x in toks[2:]]
            levels[cur_lvl][k] = v
            if k == "points" and isinstance(v, (int, float)):
                default_points = int(v)
    ordered = []
    cum_xp = 0
    for lvl in sorted(levels.keys()):
        entry = dict(levels[lvl])
        pts = int(entry.get("points", 100 if lvl > 1 else 0))
        if lvl > 1:
            cum_xp += pts
        entry["cumulativeXp"] = cum_xp
        ordered.append(entry)
    return ordered


def _extract_elf64_cvars(elf_bytes: bytes) -> dict[str, int | float | str]:
    """
    Pure-Python ELF64 x86_64 CVar extractor for game64.so.
    Decodes .rela.dyn GOT symbol bindings and RIP-relative movq/leaq pairs inside
    _GLOBAL__sub_I_*.cpp static constructors to recover exact engine physics & server CVars.
    """
    if len(elf_bytes) < 64 or elf_bytes[:4] != b"\x7fELF" or elf_bytes[4] != 2:
        return {}
    e_shoff = struct.unpack_from("<Q", elf_bytes, 40)[0]
    e_shentsize, e_shnum, e_shstrndx = struct.unpack_from("<HHH", elf_bytes, 58)
    sections: dict[str, tuple[int, int, int, int, int]] = {}
    shstr_hdr = e_shoff + e_shstrndx * e_shentsize
    shstr_off = struct.unpack_from("<Q", elf_bytes, shstr_hdr + 24)[0]
    shstr_sz = struct.unpack_from("<Q", elf_bytes, shstr_hdr + 32)[0]
    shstr = elf_bytes[shstr_off : shstr_off + shstr_sz]

    for i in range(e_shnum):
        sh = e_shoff + i * e_shentsize
        nm_off, sh_type, _, sh_addr, sh_offset, sh_size, sh_link = struct.unpack_from("<IIQQQQI", elf_bytes, sh)
        end = shstr.find(b"\x00", nm_off)
        sname = shstr[nm_off:end].decode("ascii", errors="ignore")
        sections[sname] = (sh_type, sh_addr, sh_offset, sh_size, sh_link)

    if ".dynsym" not in sections or ".dynstr" not in sections or ".rela.dyn" not in sections:
        return {}

    _, _, dynsym_off, dynsym_sz, _ = sections[".dynsym"]
    _, _, dynstr_off, dynstr_sz, _ = sections[".dynstr"]
    dynstr = elf_bytes[dynstr_off : dynstr_off + dynstr_sz]

    dynsym_names: list[str] = []
    for pos in range(dynsym_off, dynsym_off + dynsym_sz, 24):
        st_name = struct.unpack_from("<I", elf_bytes, pos)[0]
        end = dynstr.find(b"\x00", st_name)
        dynsym_names.append(dynstr[st_name:end].decode("ascii", errors="ignore") if end > st_name else "")

    got_to_sym: dict[int, str] = {}
    _, _, rela_off, rela_sz, _ = sections[".rela.dyn"]
    for pos in range(rela_off, rela_off + rela_sz, 24):
        r_offset, r_info, _ = struct.unpack_from("<QQq", elf_bytes, pos)
        sym_idx = r_info >> 32
        if 0 < sym_idx < len(dynsym_names) and dynsym_names[sym_idx]:
            got_to_sym[r_offset] = dynsym_names[sym_idx]

    ro_ranges: list[tuple[int, int, int]] = []
    for rn in (".rodata", ".data.rel.ro"):
        if rn in sections:
            _, r_addr, r_off, r_sz, _ = sections[rn]
            ro_ranges.append((r_addr, r_off, r_sz))

    def read_ro_cstr(vaddr: int) -> str | None:
        for r_addr, r_off, r_sz in ro_ranges:
            if r_addr <= vaddr < r_addr + r_sz:
                foff = r_off + (vaddr - r_addr)
                end = elf_bytes.find(b"\x00", foff, min(len(elf_bytes), foff + 128))
                if end < 0:
                    return None
                raw = elf_bytes[foff:end]
                if all(32 <= b < 127 for b in raw):
                    return raw.decode("ascii")
        return None

    # Locate _GLOBAL__sub_I_*.cpp constructors via .symtab (if unstripped)
    sub_ranges: list[tuple[int, int]] = []
    if ".symtab" in sections and ".strtab" in sections and ".text" in sections:
        _, _, sym_off, sym_sz, _ = sections[".symtab"]
        _, _, str_off, str_sz, _ = sections[".strtab"]
        _, txt_addr, txt_off, _, _ = sections[".text"]
        strtab = elf_bytes[str_off : str_off + str_sz]
        for pos in range(sym_off, sym_off + sym_sz, 24):
            st_name, _, _, _, st_value, st_size = struct.unpack_from("<IBBHQQ", elf_bytes, pos)
            end = strtab.find(b"\x00", st_name)
            nm = strtab[st_name:end].decode("ascii", errors="ignore") if end > st_name else ""
            if (nm.startswith("_GLOBAL__sub_I_") or "Init" in nm) and st_value >= txt_addr and st_size > 0:
                fstart = txt_off + (st_value - txt_addr)
                sub_ranges.append((st_value, fstart, int(st_size)))

    cvars: dict[str, int | float | str] = {}
    for base_vaddr, fstart, fsize in sub_ranges:
        if fsize > 65536:
            continue
        buf = elf_bytes[fstart : fstart + fsize]
        reg_cvar: dict[int, str] = {}
        reg_str: dict[int, str] = {}
        i = 0
        limit = len(buf) - 4
        while i <= limit:
            b0 = buf[i]
            if b0 in (0x48, 0x49, 0x4C, 0x4D):
                rex_r = 8 if (b0 & 0x04) else 0
                rex_b = 8 if (b0 & 0x01) else 0
                op = buf[i + 1]
                modrm = buf[i + 2]
                mod = (modrm >> 6) & 3
                reg = ((modrm >> 3) & 7) | rex_r
                rm = (modrm & 7) | rex_b

                # RIP-relative movq / leaq: mod == 0 and (modrm & 7) == 5 (7-byte instruction)
                if i + 7 <= len(buf) and op in (0x8B, 0x8D) and mod == 0 and (modrm & 7) == 5:
                    disp = struct.unpack_from("<i", buf, i + 3)[0]
                    target = (base_vaddr + i + 7) + disp
                    if op == 0x8B and target in got_to_sym:
                        reg_cvar[reg] = got_to_sym[target]
                        reg_str.pop(reg, None)
                        i += 7
                        continue
                    if op == 0x8D:
                        s = read_ro_cstr(target)
                        if s is not None:
                            reg_str[reg] = s
                            reg_cvar.pop(reg, None)
                            i += 7
                            continue

                # Store movq %src_reg, 0x8(%dst_base): op == 0x89, mod == 1, disp8 == 0x08
                if op == 0x89 and mod == 1 and (modrm & 7) != 4 and i + 4 <= len(buf):
                    disp8 = buf[i + 3]
                    if disp8 == 0x08 and rm in reg_cvar and reg in reg_str:
                        sym_name = reg_cvar[rm]
                        if sym_name.startswith("p_") or sym_name.startswith("sv_") or sym_name.startswith("g_"):
                            cvars[sym_name] = _coerce_scalar(reg_str[reg])
                        i += 4
                        continue
            i += 1

    return cvars


def extract_gameplay_params(vfs: SavageVFS) -> dict:
    """
    Extract 1:1 authentic Savage DRX gameplay parameters from:
    - game64.so physics & server CVars (merged with script/standard/XR_normal.cfg)
    - script/standard/configs/exptable_human.cfg & exptable_beast.cfg
    - script/standard/objects/*.object (workers, combat units, melee, weapons, items, buildings, mines, NPCs)
    - script/standard/states/*.state (Commander buffs & combat states)
    """
    elf_bytes = vfs.read_file("game64.so") or b""
    cvars = _extract_elf64_cvars(elf_bytes)

    xr_cfg_bytes = vfs.read_file("script/standard/XR_normal.cfg")
    if xr_cfg_bytes:
        for raw_line in xr_cfg_bytes.decode("latin-1", errors="replace").splitlines():
            toks = _shlex_split_line(raw_line)
            if len(toks) >= 3 and toks[0] == "set":
                cvars[toks[1]] = _coerce_scalar(toks[2])

    # Collect all .object and .state files with newerth.s2z priority over savage0.s2z
    obj_names: set[str] = set()
    state_names: set[str] = set()
    for _, _, lower_idx in vfs.archives:
        for lpath in lower_idx.keys():
            if lpath.startswith("script/standard/objects/") and lpath.endswith(".object"):
                obj_names.add(posixpath.basename(lpath)[:-7])
            elif lpath.startswith("script/standard/states/") and lpath.endswith(".state"):
                state_names.add(posixpath.basename(lpath)[:-6])

    objects_data: dict[str, dict] = {}
    for oname in sorted(obj_names):
        raw = vfs.read_file(f"script/standard/objects/{oname}.object")
        if raw:
            objects_data[oname] = _parse_silverback_kv_script(
                raw.decode("latin-1", errors="replace"), "objSet"
            )

    states_data: dict[str, dict] = {}
    for sname in sorted(state_names):
        raw = vfs.read_file(f"script/standard/states/{sname}.state")
        if raw:
            states_data[sname] = _parse_silverback_kv_script(
                raw.decode("latin-1", errors="replace"), "stateSet"
            )

    exp_human_raw = vfs.read_file("script/standard/configs/exptable_human.cfg")
    # Network state IDs are 1-indexed positions in statelist.cfg (state0..7 fields carry these IDs)
    state_list: list[str] = []
    sl_raw = vfs.read_file("script/standard/states/statelist.cfg")
    if sl_raw:
        for raw_line in sl_raw.decode("latin-1", errors="replace").splitlines():
            toks = raw_line.split("//", 1)[0].split()
            if len(toks) >= 2 and toks[0].lower() == "stateload":
                state_list.append(toks[1].strip('"'))
    exp_beast_raw = vfs.read_file("script/standard/configs/exptable_beast.cfg")
    xp_tables = {
        "human": _parse_exptable_cfg(exp_human_raw.decode("latin-1", errors="replace")) if exp_human_raw else [],
        "beast": _parse_exptable_cfg(exp_beast_raw.decode("latin-1", errors="replace")) if exp_beast_raw else [],
    }

    physics = {
        "sbToMeters": SB_TO_METERS,
        "sbTickHz": 30.0,
        "sbTickToMeters": round(30.0 * SB_TO_METERS, 4),
        "p_speed": float(cvars.get("p_speed", 2.8)),
        "p_sprintSpeed": float(cvars.get("p_sprintSpeed", 1.4)),
        "p_autoRunSpeed": float(cvars.get("p_autoRunSpeed", 1.8)),
        "p_autoRunTime": int(cvars.get("p_autoRunTime", 4000)),
        "p_backwardsSpeed": float(cvars.get("p_backwardsSpeed", 0.5)),
        "p_strafeSpeed": float(cvars.get("p_strafeSpeed", 1.0)),
        "p_attackingSpeed": float(cvars.get("p_attackingSpeed", 0.8)),
        "p_waterspeed": float(cvars.get("p_waterspeed", 0.95)),
        "p_gravity": float(cvars.get("p_gravity", 1.0)),
        "p_jumpheight": float(cvars.get("p_jumpheight", 1.0)),
        "p_jumpStaminaCost": int(cvars.get("p_jumpStaminaCost", 500)),
        "p_dodgeStaminaCost": int(cvars.get("p_dodgeStaminaCost", 1600)),
        "p_staminaDepleteSpeed": float(cvars.get("p_staminaDepleteSpeed", 1.2)),
        "p_sprintRegainDelay": int(cvars.get("p_sprintRegainDelay", 200)),
        "p_sprintRegenFast": float(cvars.get("p_sprintRegenFast", 0.6)),
        "p_sprintRegenSlow": float(cvars.get("p_sprintRegenSlow", 0.2)),
        "p_sprintDeadZone": int(cvars.get("p_sprintDeadZone", 1000)),
        "p_maxBlockTime": int(cvars.get("p_maxBlockTime", 600)),
        "staminaMsPerPoint": 50.0,
    }

    economy = {
        "sv_startingTeamGold": int(cvars.get("sv_startingTeamGold", 1500)),
        "sv_startingTeamStone": int(cvars.get("sv_startingTeamStone", 1500)),
        "sv_clientConnectMoney": int(cvars.get("sv_clientConnectMoney", 5000)),
        "sv_maxMoney": int(cvars.get("sv_maxMoney", 15000)),
        "sv_buildingInitialHealthPercent": float(cvars.get("sv_buildingInitialHealthPercent", 0.05)),
        "sv_repairMult": float(cvars.get("sv_repairMult", 0.5)),
        "sv_mineDepletion": int(cvars.get("sv_mineDepletion", 1)),
        "sv_respawnNPCInterval": int(cvars.get("sv_respawnNPCInterval", 40000)),
        "sv_officerCommandRadius": int(cvars.get("sv_officerCommandRadius", 600)),
        "goldMineAmount": int(objects_data.get("gold_mine", {}).get("mineAmount", 100000)),
        "redstoneMineAmount": int(objects_data.get("redstone_mine", {}).get("mineAmount", 12000)),
        "redstoneMineSmallAmount": int(objects_data.get("redstone_mine_small", {}).get("mineAmount", 2000)),
    }

    return {
        "version": "drx-2025.01.28-6-params",
        "physics": physics,
        "economy": economy,
        "xpTables": xp_tables,
        "cvars": cvars,
        "objects": objects_data,
        "states": states_data,
        "stateList": state_list,
    }


def _map_effect_shader_to_sprite(shader_path: str, fx_sprites_map: dict[str, int]) -> tuple[str, bool]:
    """Map a Silverback .effect vfSet shader path to a packed sheet_fx.png sprite key & additive flag."""
    s = shader_path.strip().lower()
    if not s:
        return "spark", True
    if "healglow0001" in s:
        return "healglow_1", True
    if "healglow" in s:
        return ("healglow_0" if "0000" in s else "healglow_orb"), True
    if "1_nl_heal" in s:
        return "beam_heal", True
    if "ecoglow" in s:
        return "ecoglow", True
    if "swarm" in s:
        return "swarm", True
    if "dust_spec" in s:
        return "dust_spec", True
    if "blockspark2" in s:
        return "blockspark2", True
    if "blockspark" in s:
        return "blockspark1", True
    if "spark0004" in s:
        return "spark_alt", True
    if "spark" in s:
        return "spark", True
    if "star" in s:
        return "star", True
    if "1_nl_mag2" in s or "magring" in s:
        return "mag_ring", True
    if "magbeam" in s:
        return "beam_mag", True
    if "elecbeam3" in s:
        return "beam_elec3", True
    if "elecbeam" in s or "elec" in s:
        return "beam_elec2", True
    if "arrow_trail" in s:
        return "beam_arrow", True
    if "entropybeam" in s:
        return "beam_entropy", True
    if "entropyswirl" in s or "entropy" in s:
        return "entropy_swirl", True
    if "pulse" in s:
        return "pulse_orb", True
    if "chemical" in s:
        return "chem_exp", True
    if "blast_blue" in s:
        return "exp_blast_blue", True
    if "orange_blast" in s:
        return "exp_orange_blast", True
    if "orange/1_nl_exp" in s:
        return "blaze_exp_1", True
    if "flame_b" in s:
        return "incin_flame_0", True
    if "flames" in s:
        return "flames", True
    if "1_nl_fire" in s or "fire" in s:
        return "fire_core", True
    if "blood_2" in s:
        return "blood_2", False
    if "blood" in s:
        return "blood_1", False
    if "black_smoke" in s or "smoke" in s:
        return "black_smoke", False
    if "dust_2" in s:
        return "dust_2", False
    if "dust" in s:
        return "dust_1", False
    if "skull" in s:
        return "shamanskull", False
    if "impact_glow" in s:
        return "impact_glow", True
    return ("spark" if "spark" in fx_sprites_map else next(iter(fx_sprites_map.keys()))), True


def extract_effects_library(vfs: SavageVFS, fx_sprites_map: dict[str, int]) -> dict:
    """
    Parse the entire official Silverback `effects/*.effect` library (all 305 scripts, newerth.s2z
    overriding savage0.s2z) into structured WebGL2 particle/beam/weapon-glow emitter definitions.
    """
    effect_names: set[str] = set()
    for _, _, lower_idx in vfs.archives:
        for lpath in lower_idx.keys():
            if lpath.startswith("effects/") and lpath.endswith(".effect"):
                effect_names.add(posixpath.basename(lpath)[:-7])

    def _pair_floats(val: object, d0: float = 0.0, d1: float | None = None) -> list[float]:
        if d1 is None:
            d1 = d0
        if isinstance(val, list) and len(val) >= 2:
            try:
                return [round(float(val[0]), 4), round(float(val[1]), 4)]
            except (TypeError, ValueError):
                return [d0, d1]
        if isinstance(val, (int, float)):
            f = round(float(val), 4)
            return [f, f]
        return [d0, d1]

    compiled_effects: dict[str, dict] = {}
    for ef_name in sorted(effect_names):
        raw = vfs.read_file(f"effects/{ef_name}.effect")
        if not raw:
            continue
        txt = raw.decode("latin-1", errors="replace")
        ef_props: dict[str, object] = {}
        vf_slots: dict[int, dict[str, object]] = {}
        cur_vf: int | None = None
        for raw_line in txt.splitlines():
            toks = _shlex_split_line(raw_line)
            if len(toks) < 2:
                continue
            cmd = toks[0]
            if cmd == "efSet" and len(toks) >= 3:
                vals = [_coerce_scalar(t) for t in toks[2:]]
                ef_props[toks[1]] = vals[0] if len(vals) == 1 else vals
            elif cmd == "vfEdit":
                try:
                    cur_vf = int(toks[1])
                    vf_slots.setdefault(cur_vf, {})
                except ValueError:
                    cur_vf = None
            elif cmd == "vfSet" and cur_vf is not None and len(toks) >= 3:
                vals = [_coerce_scalar(t) for t in toks[2:]]
                vf_slots[cur_vf][toks[1]] = vals[0] if len(vals) == 1 else vals

        emitters: list[dict] = []
        for slot_idx in sorted(vf_slots.keys()):
            vf = vf_slots[slot_idx]
            vis = str(vf.get("visclass", "null")).strip().lower()
            shd = str(vf.get("shader", "")).strip()
            if vis in ("null", "") or (not shd and vis != "model"):
                continue
            sprite_key, additive = _map_effect_shader_to_sprite(shd, fx_sprites_map)
            sz_sb = _pair_floats(vf.get("size"), 6.0, 10.0)
            gr_sb = _pair_floats(vf.get("growth"), 0.0, 0.0)
            vel_sb = _pair_floats(vf.get("velocity"), 0.0, 0.0)
            off_sb = _pair_floats(vf.get("offset"), 0.0, 0.0)
            life_ms = _pair_floats(vf.get("lifetime"), 450.0, 650.0)
            cnt_pair = _pair_floats(vf.get("count"), 4.0, 6.0)
            alpha_p = _pair_floats(vf.get("alpha"), 1.0, 1.0)
            white_p = _pair_floats(vf.get("white"), 1.0, 1.0)
            r_p = _pair_floats(vf.get("red"), 0.0, 0.0)
            g_p = _pair_floats(vf.get("green"), 0.0, 0.0)
            b_p = _pair_floats(vf.get("blue"), 0.0, 0.0)
            w_val = max(0.0, min(1.0, 0.5 * (white_p[0] + white_p[1])))
            cr = round(min(1.0, max(w_val, 0.5 * (r_p[0] + r_p[1]))), 3)
            cg = round(min(1.0, max(w_val, 0.5 * (g_p[0] + g_p[1]))), 3)
            cb = round(min(1.0, max(w_val, 0.5 * (b_p[0] + b_p[1]))), 3)
            grav_p = _pair_floats(vf.get("gravity"), 0.0, 0.0)
            spin_p = _pair_floats(vf.get("spin"), 0.0, 0.0)
            emitters.append({
                "visclass": vis,
                "style": str(vf.get("style", "point")).lower(),
                "sprite": sprite_key,
                "spriteLayer": int(fx_sprites_map.get(sprite_key, 0)),
                "additive": additive,
                "sizeM": [round(max(0.06, sz_sb[0] * SB_TO_METERS), 3), round(max(0.08, sz_sb[1] * SB_TO_METERS), 3)],
                "growthMps": [round(gr_sb[0] * SB_TO_METERS, 3), round(gr_sb[1] * SB_TO_METERS, 3)],
                "velocityMps": [round(vel_sb[0] * SB_TO_METERS, 3), round(vel_sb[1] * SB_TO_METERS, 3)],
                "offsetM": [round(off_sb[0] * SB_TO_METERS, 3), round(off_sb[1] * SB_TO_METERS, 3)],
                "lifeSec": [round(max(0.06, life_ms[0] * 0.001), 3), round(max(0.08, life_ms[1] * 0.001), 3)],
                "count": [max(1, min(36, int(round(cnt_pair[0])))), max(1, min(48, int(round(cnt_pair[1]))))],
                "alpha": round(max(0.1, min(1.0, 0.5 * (alpha_p[0] + alpha_p[1]))), 3),
                "color": [cr, cg, cb],
                "gravity": round(0.5 * (grav_p[0] + grav_p[1]) * 9.8, 3),
                "spin": round(0.5 * (spin_p[0] + spin_p[1]) * 0.01745, 3),
                "bone": str(vf.get("bone", "")).strip(),
            })

        sounds = [
            str(ef_props[sk]).strip()
            for sk in ("sound1", "sound2", "sound3", "sound4")
            if sk in ef_props and str(ef_props[sk]).strip()
        ]
        shake_raw = ef_props.get("cameraShake", ef_props.get("shakeScale", 0.0))
        shake_scale = float(shake_raw[0] if isinstance(shake_raw, list) and shake_raw else (shake_raw if isinstance(shake_raw, (int, float)) else 0.0))
        compiled_effects[ef_name] = {
            "sounds": sounds,
            "cameraShake": round(shake_scale, 3),
            "emitters": emitters,
        }

    # Authentic continuous weapon-head & scepter aura emitters (referencing official models/*/1_nl_* shaders!)
    weapon_glow_defs = {
        "chaplain_staff_glow": {
            "sourceShaders": [
                "models/human/weapons/ranged/1_nl_healglow0000.s2g",
                "models/human/weapons/ranged/1_nl_healglow0001.s2g",
                "models/ammo_box/1_nl_healglow.s2g",
                "textures/effects/stars/1_nl_star0000.s2g",
                "models/human/weapons/ranged/1_nl_mag2.s2g",
            ],
            "primarySprites": ["healglow_0", "healglow_1", "healglow_orb"],
            "raySprite": "star",
            "moteSprite": "mag_ring",
            "beamSprite": "beam_heal",
            "coreColor": [1.0, 0.96, 0.72],
            "auraColor": [0.42, 1.0, 0.68],
            "rayColor": [1.0, 0.88, 0.44],
            "pulseHz": 3.4,
            "moteCount": 4,
        },
        "summoner_staff_glow": {
            "sourceShaders": [
                "models/beast/weapons/ranged/1_nl_ecoglow0000.s2g",
                "models/beast/units/shaman/1_nl_swarm.s2g",
            ],
            "primarySprites": ["ecoglow", "swarm"],
            "raySprite": "star",
            "moteSprite": "swarm",
            "beamSprite": "beam_entropy",
            "coreColor": [0.48, 1.0, 0.56],
            "auraColor": [0.22, 0.92, 0.44],
            "rayColor": [0.65, 1.0, 0.52],
            "pulseHz": 2.9,
            "moteCount": 4,
        },
    }

    return {
        "version": "drx-2025.01.28-effects-v1",
        "effectCount": len(compiled_effects),
        "effects": compiled_effects,
        "weaponGlows": weapon_glow_defs,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Extract Savage DRX official assets into public/assets/")
    parser.add_argument("--zip", default=DEFAULT_ZIP, help="Path to savage-drx release zip")
    parser.add_argument(
        "--audio-only",
        action="store_true",
        help="Fast incremental update of public/assets/sfx/, public/assets/music/ and manifest.json",
    )
    parser.add_argument(
        "--gui-only",
        action="store_true",
        help="Fast incremental update of public/assets/gui/, icons/, fonts/ and manifest.json",
    )
    parser.add_argument(
        "--params-only",
        action="store_true",
        help="Fast incremental extraction of gameplay parameters into public/assets/params.json and manifest.json",
    )
    args = parser.parse_args()

    t0 = time.monotonic()
    print(f"[1/5] Mounting official Savage DRX archive: {args.zip}")
    vfs = SavageVFS(args.zip)

    sfx_dir = os.path.join(ASSETS_DIR, "sfx")
    music_dir = os.path.join(ASSETS_DIR, "music")
    icons_dir = os.path.join(ASSETS_DIR, "icons")
    gui_dir = os.path.join(ASSETS_DIR, "gui")
    fonts_dir = os.path.join(ASSETS_DIR, "fonts")
    manifest_path = os.path.join(ASSETS_DIR, "manifest.json")
    params_path = os.path.join(ASSETS_DIR, "params.json")

    if args.params_only and os.path.isfile(manifest_path):
        with open(manifest_path, "r", encoding="utf-8") as fh:
            manifest = json.load(fh)
        params_payload = extract_gameplay_params(vfs)
        with open(params_path, "w", encoding="utf-8") as fh:
            json.dump(params_payload, fh, indent=2)
        manifest["version"] = "drx-2025.01.28-6-params"
        manifest["paramsUrl"] = "/assets/params.json"
        with open(manifest_path, "w", encoding="utf-8") as fh:
            json.dump(manifest, fh, indent=2)
        dt = time.monotonic() - t0
        n_obj = len(params_payload["objects"])
        n_cv = len(params_payload["cvars"])
        n_st = len(params_payload["states"])
        print(
            f"DONE (--params-only) in {dt:.2f}s! Extracted {n_obj} .object definitions, "
            f"{n_st} .state modifiers, XP tables, and {n_cv} game64.so/XR_normal CVars -> params.json."
        )
        return 0

    if args.audio_only and os.path.isfile(manifest_path):
        with open(manifest_path, "r", encoding="utf-8") as fh:
            manifest = json.load(fh)
        sfx_map, sfx_variants, music_list, ambience_map, unit_jump_sfx = extract_all_audio(vfs, sfx_dir, music_dir)
        manifest["version"] = "drx-2025.01.28-9-full"
        manifest["sfx"] = sfx_map
        manifest["sfxVariants"] = sfx_variants
        manifest["unitJumpSfx"] = unit_jump_sfx
        manifest["music"] = music_list
        manifest["ambience"] = ambience_map
        with open(manifest_path, "w", encoding="utf-8") as fh:
            json.dump(manifest, fh, indent=2)
        total_sfx_files = sum(len(v) for v in sfx_variants.values())
        dt = time.monotonic() - t0
        print(
            f"DONE (--audio-only) in {dt:.2f}s! Extracted {len(music_list)} music tracks, "
            f"{len(ambience_map)} ambience loops, and {total_sfx_files} SFX files ({len(sfx_map)} logical cues)."
        )
        return 0

    if args.gui_only and os.path.isfile(manifest_path):
        with open(manifest_path, "r", encoding="utf-8") as fh:
            manifest = json.load(fh)
        icons_map, gui_map, portraits_map, fonts_map = extract_all_gui(vfs, icons_dir, gui_dir, fonts_dir)
        manifest["version"] = "drx-2025.01.28-5-ux"
        manifest["icons"] = icons_map
        manifest["gui"] = gui_map
        manifest["portraits"] = portraits_map
        manifest["fonts"] = fonts_map
        with open(manifest_path, "w", encoding="utf-8") as fh:
            json.dump(manifest, fh, indent=2)
        dt = time.monotonic() - t0
        print(
            f"DONE (--gui-only) in {dt:.2f}s! Extracted {len(gui_map)} GUI frames/artwork, "
            f"{len(portraits_map)} unit portraits, {len(icons_map)} icons, and {len(fonts_map)} official fonts."
        )
        return 0

    tex_reg = TextureRegistry(vfs)

    if os.path.isdir(ASSETS_DIR):
        shutil.rmtree(ASSETS_DIR)
    tex_dir = os.path.join(ASSETS_DIR, "textures")
    maps_dir = os.path.join(ASSETS_DIR, "maps")
    for d in (tex_dir, maps_dir, icons_dir, gui_dir, fonts_dir, sfx_dir, music_dir):
        os.makedirs(d, exist_ok=True)

    # Check if flag.model path differs slightly
    if vfs.read_file(MODEL_SPECS["spawnflag"]["path"]) is None:
        MODEL_SPECS["spawnflag"]["path"] = "models/props/general_props/structures/stairs/stairs.model"

    print(f"[2/5] Compiling {len(MODEL_SPECS)} SMDL 3D models + 18 .clip/.anim skeletal rigs + modular armor & weapons...")
    models_meta: dict[str, dict] = {}
    rigs_meta: dict[str, dict] = {}
    building_rigs_meta: dict[str, dict] = {}
    vm_head_cam_map: dict[str, list[float]] = {}
    walk_surface_templates: dict[str, dict] = {}
    bin_blob = bytearray()
    anim_floats: list[float] = []

    def append_aligned_bytes(raw: bytes) -> tuple[int, int]:
        while len(bin_blob) % 4 != 0:
            bin_blob.append(0)
        offset = len(bin_blob)
        bin_blob.extend(raw)
        return offset, len(raw)

    total_tris = 0
    total_rig_frames = 0
    for mkey, spec in MODEL_SPECS.items():
        is_static = spec.get("kind", "static") == "static"
        compiled = compile_game_model(vfs, tex_reg, spec, fx_filter="solid" if is_static else "all")
        nv = len(compiled["positions"]) // 3
        ni = len(compiled["indices"])
        total_tris += ni // 3

        if mkey in ("rope_bridge02", "stairs", "mossrock_flat"):
            walk_surface_templates[mkey] = rasterize_walk_surface_template(compiled, mkey)
        if compiled.get("vmHeadCam") is not None:
            vm_head_cam_map[mkey] = compiled["vmHeadCam"]

        rig_id = None
        if compiled["rigCompiled"] is not None:
            rig_meta, r_floats = compiled["rigCompiled"]
            texel_base = len(anim_floats) // 4
            anim_floats.extend(r_floats)
            rig_meta["texelBase"] = texel_base
            rigs_meta[mkey] = rig_meta
            rig_id = mkey
            total_rig_frames += rig_meta["numFrames"]

        building_rig_id = None
        if compiled["buildingRigCompiled"] is not None:
            brig_meta, br_floats = compiled["buildingRigCompiled"]
            b_texel_base = len(anim_floats) // 4
            anim_floats.extend(br_floats)
            brig_meta["texelBase"] = b_texel_base
            building_rigs_meta[mkey] = brig_meta
            building_rig_id = mkey

        pack_entries = [(mkey, compiled, rig_id, building_rig_id, False)]
        if is_static:
            prev_add = tex_reg.additive_luminance_alpha
            tex_reg.additive_luminance_alpha = True
            fx_compiled = compile_game_model(vfs, tex_reg, spec, fx_filter="fx_only")
            tex_reg.additive_luminance_alpha = prev_add
            if fx_compiled["positions"] and fx_compiled["indices"]:
                total_tris += len(fx_compiled["indices"]) // 3
                pack_entries.append((f"{mkey}_fx", fx_compiled, None, building_rig_id, True))

        for out_key, comp, out_rig_id, out_brig_id, is_add in pack_entries:
            cnv = len(comp["positions"]) // 3
            cni = len(comp["indices"])
            pos_off, _ = append_aligned_bytes(struct.pack(f"<{cnv * 3}f", *comp["positions"]))
            nrm_off, _ = append_aligned_bytes(struct.pack(f"<{cnv * 3}f", *comp["normals"]))
            col_off, _ = append_aligned_bytes(struct.pack(f"<{cnv * 3}f", *comp["colors"]))
            uvm_off, _ = append_aligned_bytes(struct.pack(f"<{cnv * 4}f", *comp["uvMats"]))
            bidx_off, _ = append_aligned_bytes(bytes(comp["boneIndices"]))
            bwgt_off, _ = append_aligned_bytes(bytes(comp["boneWeights"]))
            idx_off, _ = append_aligned_bytes(struct.pack(f"<{cni}I", *comp["indices"]))
            models_meta[out_key] = {
                "vertexCount": cnv,
                "indexCount": cni,
                "bodyIndexCount": comp["bodyIndexCount"],
                "posByteOffset": pos_off,
                "nrmByteOffset": nrm_off,
                "colByteOffset": col_off,
                "uvmByteOffset": uvm_off,
                "bidxByteOffset": bidx_off,
                "bwgtByteOffset": bwgt_off,
                "idxByteOffset": idx_off,
                "hasAlphaCutout": False if is_add else comp["hasAlphaCutout"],
                "additive": is_add,
                "bmin": comp["bmin"],
                "bmax": comp["bmax"],
                "pivots": comp["pivots"],
                "rigId": out_rig_id,
                "buildingRigId": out_brig_id,
            }

    models_bin_path = os.path.join(ASSETS_DIR, "models.bin")
    with open(models_bin_path, "wb") as fh:
        fh.write(bin_blob)
    print(f"      -> Wrote models.bin ({len(bin_blob) / (1024 * 1024):.2f} MB, {len(models_meta)} models, {total_tris:,} triangles)")

    base_layer_count = len(tex_reg.layers)

    # Compile skeleton-wired attachments (Officer Flags, Modular Armor, Shields, Dual-Wield/Lv4 Melee, 3P Ranged & Tools!)
    attachment_specs: dict[str, dict] = {
        # --- A. OFFICER SQUAD FLAGS / BANNERS (wired to officerFlagBone on all 11 playable classes!) ---
        "nomad_officer_flag": {
            "rigId": "nomad", "slot": "officer_flag", "attachType": "rigid_bone", "attachBone": "Bip01 Spine2",
            "doubleSided": True, "paths": ["models/human/squads/officer_human_nomad.model"],
        },
        "savage_officer_flag": {
            "rigId": "savage", "slot": "officer_flag", "attachType": "rigid_bone", "attachBone": "Bip01 Spine2",
            "doubleSided": True, "paths": ["models/human/squads/officer_human_savage.model"],
        },
        "chaplain_officer_flag": {
            "rigId": "chaplain", "slot": "officer_flag", "attachType": "rigid_bone", "attachBone": "Bip01 Spine2",
            "doubleSided": True, "paths": ["models/human/squads/officer_human_medic.model"],
        },
        "legionnaire_officer_flag": {
            "rigId": "legionnaire", "slot": "officer_flag", "attachType": "rigid_bone", "attachBone": "Bip01 Spine2",
            "doubleSided": True, "paths": ["models/human/squads/officer_human_legionnaire.model"],
        },
        "ballista_officer_flag": {
            "rigId": "ballista", "slot": "officer_flag", "attachType": "rigid_bone", "attachBone": "Bip01 Spine2",
            "doubleSided": True, "paths": ["models/human/squads/officer_human_ballista.model"],
        },
        "catapult_officer_flag": {
            "rigId": "catapult", "slot": "officer_flag", "attachType": "rigid_bone", "attachBone": "Object03",
            "doubleSided": True, "paths": ["models/human/squads/officer_human_catapult.model"],
        },
        "scavenger_officer_flag": {
            "rigId": "scavenger", "slot": "officer_flag", "attachType": "rigid_bone", "attachBone": "Bip01 Spine2",
            "doubleSided": True, "paths": ["models/beast/squads/officer_beast_scavenger.model"],
        },
        "stalker_officer_flag": {
            "rigId": "stalker", "slot": "officer_flag", "attachType": "rigid_bone", "attachBone": "Bip01 Spine2",
            "doubleSided": True, "paths": ["models/beast/squads/officer_beast_stalker.model"],
        },
        "summoner_officer_flag": {
            "rigId": "summoner", "slot": "officer_flag", "attachType": "rigid_bone", "attachBone": "Bip01 Spine2",
            "doubleSided": True, "paths": ["models/beast/squads/officer_beast_summoner.model"],
        },
        "predator_officer_flag": {
            "rigId": "predator", "slot": "officer_flag", "attachType": "rigid_bone", "attachBone": "Bip01 Spine2",
            "doubleSided": True, "paths": ["models/beast/squads/officer_beast_predator.model"],
        },
        "behemoth_officer_flag": {
            "rigId": "behemoth", "slot": "officer_flag", "attachType": "rigid_bone", "attachBone": "Bip01 Spine2",
            "doubleSided": True, "paths": ["models/beast/squads/officer_beast_behemoth.model"],
        },

        # --- B. MULTI-BONE REBOUND BODY ARMOR, LIMB ARMOR, HELMETS, OFFICER HELMETS & LEFT-ARM SHIELDS ---
        "nomad_armor_body": {
            "rigId": "nomad", "slot": "armor_body", "attachType": "skinned", "doubleSided": True,
            "paths": ["models/human/armor/human_nomad_belt.model", "models/human/armor/human_nomad_body.model"],
        },
        "nomad_armor_limbs": {
            "rigId": "nomad", "slot": "armor_limbs", "attachType": "skinned", "doubleSided": True,
            "paths": [
                "models/human/armor/human_nomad_legging.model",
                "models/human/armor/human_nomad_boots.model",
                "models/human/armor/human_nomad_bracers.model",
            ],
        },
        "nomad_armor_head": {
            "rigId": "nomad", "slot": "armor_head", "attachType": "skinned", "doubleSided": True,
            "paths": ["models/human/armor/human_nomad_helmet.model", "models/human/armor/human_nomad_shoulders.model"],
        },
        "nomad_officer_helmet": {
            "rigId": "nomad", "slot": "officer_helmet", "attachType": "skinned", "doubleSided": True,
            "paths": ["models/human/armor/officer_helmet.model", "models/human/armor/human_nomad_shoulders.model"],
        },
        "nomad_lshield": {
            "rigId": "nomad", "slot": "lshield", "attachType": "skinned", "doubleSided": True,
            "paths": ["models/human/armor/human_nomad_lshield.model"],
        },

        "savage_armor_body": {
            "rigId": "savage", "slot": "armor_body", "attachType": "skinned", "doubleSided": True,
            "paths": ["models/human/armor/human_savage_belt.model", "models/human/armor/human_savage_body.model"],
        },
        "savage_armor_limbs": {
            "rigId": "savage", "slot": "armor_limbs", "attachType": "skinned", "doubleSided": True,
            "paths": [
                "models/human/armor/human_savage_legging.model",
                "models/human/armor/human_savage_boots.model",
                "models/human/armor/human_savage_bracers.model",
            ],
        },
        "savage_armor_head": {
            "rigId": "savage", "slot": "armor_head", "attachType": "skinned", "doubleSided": True,
            "paths": ["models/human/armor/human_savage_helmet.model", "models/human/armor/human_savage_shoulders.model"],
        },
        "savage_officer_helmet": {
            "rigId": "savage", "slot": "officer_helmet", "attachType": "skinned", "doubleSided": True,
            "paths": ["models/human/armor/officer_helmet.model", "models/human/armor/human_savage_shoulders.model"],
        },
        "savage_lshield": {
            "rigId": "savage", "slot": "lshield", "attachType": "skinned", "doubleSided": True,
            "paths": ["models/human/armor/human_savage_lshield.model"],
        },

        "chaplain_armor_head": {
            "rigId": "chaplain", "slot": "armor_head", "attachType": "skinned", "doubleSided": True,
            "paths": ["models/human/armor/human_medic_helmet.model"],
        },
        "chaplain_officer_helmet": {
            "rigId": "chaplain", "slot": "officer_helmet", "attachType": "skinned", "doubleSided": True,
            "paths": ["models/human/armor/officer_helmet.model", "models/human/armor/human_medic_helmet.model"],
        },

        "legionnaire_armor_body": {
            "rigId": "legionnaire", "slot": "armor_body", "attachType": "skinned", "doubleSided": True,
            "paths": ["models/human/armor/human_legionnaire_belt.model", "models/human/armor/human_legionnaire_body.model"],
        },
        "legionnaire_armor_limbs": {
            "rigId": "legionnaire", "slot": "armor_limbs", "attachType": "skinned", "doubleSided": True,
            "paths": ["models/human/armor/human_legionnaire_legging.model", "models/human/armor/human_legionnaire_boots.model"],
        },
        "legionnaire_armor_head": {
            "rigId": "legionnaire", "slot": "armor_head", "attachType": "skinned", "doubleSided": True,
            "paths": ["models/human/armor/human_legionnaire_helmet.model", "models/human/armor/human_legionnaire_shoulders.model"],
        },
        "legionnaire_officer_helmet": {
            "rigId": "legionnaire", "slot": "officer_helmet", "attachType": "skinned", "doubleSided": True,
            "paths": ["models/human/armor/officer_helmet.model", "models/human/armor/human_legionnaire_shoulders.model"],
        },
        "legionnaire_lshield": {
            "rigId": "legionnaire", "slot": "lshield", "attachType": "skinned", "doubleSided": True,
            "paths": ["models/human/armor/human_legionnaire_lshield.model"],
        },

        "scavenger_armor_body": {
            "rigId": "scavenger", "slot": "armor_body", "attachType": "skinned", "doubleSided": True,
            "paths": ["models/beast/armor/beast_scavenger_body.model"],
        },
        "scavenger_armor_limbs": {
            "rigId": "scavenger", "slot": "armor_limbs", "attachType": "skinned", "doubleSided": True,
            "paths": ["models/beast/armor/beast_scavenger_legging.model"],
        },
        "scavenger_armor_head": {
            "rigId": "scavenger", "slot": "armor_head", "attachType": "skinned", "doubleSided": True,
            "paths": ["models/beast/armor/beast_scavenger_helmet.model"],
        },

        "stalker_armor_body": {
            "rigId": "stalker", "slot": "armor_body", "attachType": "skinned", "doubleSided": True,
            "paths": ["models/beast/armor/beast_stalker_body.model"],
        },
        "stalker_armor_limbs": {
            "rigId": "stalker", "slot": "armor_limbs", "attachType": "skinned", "doubleSided": True,
            "paths": ["models/beast/armor/beast_stalker_legging.model"],
        },
        "stalker_armor_head": {
            "rigId": "stalker", "slot": "armor_head", "attachType": "skinned", "doubleSided": True,
            "paths": ["models/beast/armor/beast_stalker_helmet.model"],
        },

        "summoner_armor_head": {
            "rigId": "summoner", "slot": "armor_head", "attachType": "skinned", "doubleSided": True,
            "paths": ["models/beast/armor/beast_medic_helmet.model"],
        },

        "predator_armor_body": {
            "rigId": "predator", "slot": "armor_body", "attachType": "skinned", "doubleSided": True,
            "paths": ["models/beast/armor/beast_predator_body.model"],
        },
        "predator_armor_limbs": {
            "rigId": "predator", "slot": "armor_limbs", "attachType": "skinned", "doubleSided": True,
            "paths": ["models/beast/armor/beast_predator_legging.model"],
        },
        "predator_armor_head": {
            "rigId": "predator", "slot": "armor_head", "attachType": "skinned", "doubleSided": True,
            "paths": ["models/beast/armor/beast_predator_helmet.model"],
        },

        # --- C. DUAL-WIELD & LV4 UPGRADED MELEE WEAPONS + BUILD/MINE HAND TOOLS ---
        "nomad_melee_r": {"rigId": "nomad", "slot": "melee_r", "attachType": "rigid_bone", "attachBone": "_boneMeleeR", "paths": ["models/human/weapons/melee/tomahawk/tomahawk.model"]},
        "nomad_melee_l": {"rigId": "nomad", "slot": "melee_l", "attachType": "rigid_bone", "attachBone": "_boneMeleeL", "paths": ["models/human/weapons/melee/tomahawk/tomahawk.model"]},
        "nomad_melee_up_r": {"rigId": "nomad", "slot": "melee_r", "attachType": "rigid_bone", "attachBone": "_boneMeleeR", "paths": ["models/human/weapons/melee/melee_upgrade/rmelee_weapon_human_nomad.model"]},
        "nomad_melee_up_l": {"rigId": "nomad", "slot": "melee_l", "attachType": "rigid_bone", "attachBone": "_boneMeleeL", "paths": ["models/human/weapons/melee/melee_upgrade/lmelee_weapon_human_nomad.model"]},

        "savage_melee_r": {"rigId": "savage", "slot": "melee_r", "attachType": "rigid_bone", "attachBone": "_boneMeleeR", "paths": ["models/human/weapons/melee/sword/sword.model"]},
        "savage_melee_up_r": {"rigId": "savage", "slot": "melee_r", "attachType": "rigid_bone", "attachBone": "_boneMeleeR", "paths": ["models/human/weapons/melee/melee_upgrade/rmelee_weapon_human_savage.model"]},

        "chaplain_melee_r": {"rigId": "chaplain", "slot": "melee_r", "attachType": "rigid_bone", "attachBone": "_boneMeleeR", "paths": ["models/human/weapons/ranged/staff_third.model"], "filterRangedFx": True},

        "legionnaire_melee_r": {"rigId": "legionnaire", "slot": "melee_r", "attachType": "rigid_bone", "attachBone": "_boneMeleeR", "paths": ["models/human/weapons/melee/great_axe/great_axe.model"]},
        "legionnaire_melee_up_r": {"rigId": "legionnaire", "slot": "melee_r", "attachType": "rigid_bone", "attachBone": "_boneMeleeR", "paths": ["models/human/weapons/melee/melee_upgrade/rmelee_weapon_human_legionnaire.model"]},

        "scavenger_melee_r": {"rigId": "scavenger", "slot": "melee_r", "attachType": "rigid_bone", "attachBone": "_boneMeleeR", "paths": ["models/beast/weapons/melee/boneaxe/boneaxe.model"]},
        "scavenger_melee_l": {"rigId": "scavenger", "slot": "melee_l", "attachType": "rigid_bone", "attachBone": "_boneMeleeL", "paths": ["models/beast/weapons/melee/boneaxe/boneaxe.model"]},
        "scavenger_melee_up_r": {"rigId": "scavenger", "slot": "melee_r", "attachType": "rigid_bone", "attachBone": "_boneMeleeR", "paths": ["models/beast/weapons/melee/melee_upgrade/rmelee_weapon_beast_scavenger.model"]},
        "scavenger_melee_up_l": {"rigId": "scavenger", "slot": "melee_l", "attachType": "rigid_bone", "attachBone": "_boneMeleeL", "paths": ["models/beast/weapons/melee/melee_upgrade/lmelee_weapon_beast_scavenger.model"]},
    }

    # Add Build & Mine Hand Tools + 3rd-Person Ranged Weapons (`_boneRangedR`) across warrior rigs!
    human_ranged_map = {
        "vm_bow": "models/human/weapons/ranged/bow_third.model",
        "vm_crossbow": "models/human/weapons/ranged/crossbow_third.model",
        "vm_discharger": "models/human/weapons/ranged/discharger_third.model",
        "vm_blaze": "models/human/weapons/ranged/incinerator_third.model",
        "vm_repeater": "models/human/weapons/ranged/repeater_third.model",
        "vm_fluxgun": "models/human/weapons/ranged/fluxgun_third.model",
        "vm_coilrifle": "models/human/weapons/ranged/coilrifle_third.model",
        "vm_pulsegun": "models/human/weapons/ranged/pulsegun_third.model",
    }
    for h_rig in ("nomad", "savage", "legionnaire"):
        attachment_specs[f"{h_rig}_tool_build"] = {
            "rigId": h_rig, "slot": "tool", "attachType": "rigid_bone", "attachBone": "_boneMeleeR",
            "paths": ["models/human/weapons/tools/hammer_lp.model"],
        }
        attachment_specs[f"{h_rig}_tool_mine"] = {
            "rigId": h_rig, "slot": "tool", "attachType": "rigid_bone", "attachBone": "_boneMeleeR",
            "paths": ["models/human/weapons/tools/handpick.model"],
        }
        for vm_k, r_path in human_ranged_map.items():
            attachment_specs[f"{h_rig}_ranged_{vm_k}"] = {
                "rigId": h_rig, "slot": "ranged", "attachType": "rigid_bone", "attachBone": "_boneRangedR",
                "filterRangedFx": True, "paths": [r_path],
            }
    attachment_specs["chaplain_ranged_vm_scepter_heal"] = {
        "rigId": "chaplain", "slot": "ranged", "attachType": "rigid_bone", "attachBone": "_boneRangedR",
        "filterRangedFx": True, "paths": ["models/human/weapons/ranged/staff_third.model"],
    }

    beast_ranged_map = {
        "vm_fire": "models/beast/weapons/ranged/fire_staff_third.model",
        "vm_strata": "models/beast/weapons/ranged/strata_staff_third.model",
        "vm_entropy": "models/beast/weapons/ranged/entropy_staff_third.model",
    }
    for b_rig in ("scavenger", "stalker", "predator"):
        attachment_specs[f"{b_rig}_tool_build"] = {
            "rigId": b_rig, "slot": "tool", "attachType": "rigid_bone", "attachBone": "_boneMeleeR",
            "paths": ["models/beast/weapons/tools/stonehammer.model"],
        }
        attachment_specs[f"{b_rig}_tool_mine"] = {
            "rigId": b_rig, "slot": "tool", "attachType": "rigid_bone", "attachBone": "_boneMeleeR",
            "paths": ["models/beast/weapons/tools/stonehammer.model"],
        }
        for vm_k, r_path in beast_ranged_map.items():
            attachment_specs[f"{b_rig}_ranged_{vm_k}"] = {
                "rigId": b_rig, "slot": "ranged", "attachType": "rigid_bone", "attachBone": "_boneRangedR",
                "filterRangedFx": True, "paths": [r_path],
            }

    parsed_rig_cache: dict[str, tuple[dict, float]] = {}
    for rkey, rspec in MODEL_SPECS.items():
        if rspec.get("kind") == "character":
            rb = vfs.read_file(rspec["path"])
            if rb:
                parsed_rig_cache[rkey] = (parse_smdl_raw(rb), float(rspec.get("scale", 1.0)))

    attach_blob = bytearray()

    def append_attach_bytes(raw: bytes) -> int:
        while len(attach_blob) % 4 != 0:
            attach_blob.append(0)
        off = len(attach_blob)
        attach_blob.extend(raw)
        return off

    attachments_meta: dict[str, dict] = {}
    attach_tris = 0
    for akey, aspec in attachment_specs.items():
        rig_id = aspec["rigId"]
        if rig_id not in parsed_rig_cache:
            continue
        base_parsed, base_scale = parsed_rig_cache[rig_id]
        acomp = compile_rig_attachment(vfs, tex_reg, base_parsed, base_scale, aspec)
        if acomp is None:
            continue
        anv = len(acomp["positions"]) // 3
        ani = len(acomp["indices"])
        attach_tris += ani // 3

        apos_off = append_attach_bytes(struct.pack(f"<{anv * 3}f", *acomp["positions"]))
        anrm_off = append_attach_bytes(struct.pack(f"<{anv * 3}f", *acomp["normals"]))
        acol_off = append_attach_bytes(struct.pack(f"<{anv * 3}f", *acomp["colors"]))
        auvm_off = append_attach_bytes(struct.pack(f"<{anv * 4}f", *acomp["uvMats"]))
        abidx_off = append_attach_bytes(bytes(acomp["boneIndices"]))
        abwgt_off = append_attach_bytes(bytes(acomp["boneWeights"]))
        aidx_off = append_attach_bytes(struct.pack(f"<{ani}I", *acomp["indices"]))

        attachments_meta[akey] = {
            "rigId": acomp["rigId"],
            "slot": acomp["slot"],
            "attachType": acomp["attachType"],
            "attachBone": acomp["attachBone"],
            "attachBoneIndex": acomp["attachBoneIndex"],
            "matchedBones": acomp["matchedBones"],
            "doubleSided": acomp["doubleSided"],
            "hasAlphaCutout": acomp["hasAlphaCutout"],
            "vertexCount": anv,
            "indexCount": ani,
            "posByteOffset": apos_off,
            "nrmByteOffset": anrm_off,
            "colByteOffset": acol_off,
            "uvmByteOffset": auvm_off,
            "bidxByteOffset": abidx_off,
            "bwgtByteOffset": abwgt_off,
            "idxByteOffset": aidx_off,
            "bmin": acomp["bmin"],
            "bmax": acomp["bmax"],
        }

    attachments_bin_path = os.path.join(ASSETS_DIR, "attachments.bin")
    with open(attachments_bin_path, "wb") as fh:
        fh.write(attach_blob)
    print(
        f"      -> Wrote attachments.bin ({len(attach_blob) / (1024 * 1024):.2f} MB, "
        f"{len(attachments_meta)} skeleton-wired attachments, {attach_tris:,} triangles)"
    )

    # Compile authentic 3D projectile SMDL meshes (arrow, boulder, grenade, ember/blaze fireballs, lingering flame)
    tex_reg.additive_luminance_alpha = True
    projectile_model_specs: dict[str, dict] = {
        "proj_arrow": {
            "path": "models/human/weapons/ranged/arrow.model",
            "kind": "static",
            "scale": 1.0,
            "additive": False,
            "doubleSided": True,
        },
        "proj_rock": {
            "path": "models/human/weapons/ranged/rock.model",
            "kind": "static",
            "scale": 1.0,
            "additive": False,
            "doubleSided": False,
        },
        "proj_nade": {
            "path": "models/human/weapons/ranged/nade.model",
            "kind": "static",
            "scale": 1.0,
            "additive": False,
            "doubleSided": False,
        },
        "proj_fireball3": {
            "path": "models/beast/weapons/ranged/fireball3.model",
            "kind": "static",
            "scale": 1.0,
            "additive": True,
            "doubleSided": True,
        },
        "proj_fireball4": {
            "path": "models/beast/weapons/ranged/fireball4.model",
            "kind": "static",
            "scale": 1.0,
            "additive": True,
            "doubleSided": True,
        },
        "proj_flame": {
            "path": "models/effects/flame.model",
            "kind": "static",
            "scale": 1.0,
            "additive": True,
            "doubleSided": True,
        },
    }
    proj_blob = bytearray()

    def append_proj_bytes(raw: bytes) -> int:
        while len(proj_blob) % 4 != 0:
            proj_blob.append(0)
        off = len(proj_blob)
        proj_blob.extend(raw)
        return off

    projectiles_meta: dict[str, dict] = {}
    proj_tris = 0
    for pkey, pspec in projectile_model_specs.items():
        pcomp = compile_game_model(vfs, tex_reg, pspec)
        pnv = len(pcomp["positions"]) // 3
        pni = len(pcomp["indices"])
        proj_tris += pni // 3

        ppos_off = append_proj_bytes(struct.pack(f"<{pnv * 3}f", *pcomp["positions"]))
        pnrm_off = append_proj_bytes(struct.pack(f"<{pnv * 3}f", *pcomp["normals"]))
        pcol_off = append_proj_bytes(struct.pack(f"<{pnv * 3}f", *pcomp["colors"]))
        puvm_off = append_proj_bytes(struct.pack(f"<{pnv * 4}f", *pcomp["uvMats"]))
        pbidx_off = append_proj_bytes(bytes(pcomp["boneIndices"]))
        pbwgt_off = append_proj_bytes(bytes(pcomp["boneWeights"]))
        pidx_off = append_proj_bytes(struct.pack(f"<{pni}I", *pcomp["indices"]))

        projectiles_meta[pkey] = {
            "vertexCount": pnv,
            "indexCount": pni,
            "posByteOffset": ppos_off,
            "nrmByteOffset": pnrm_off,
            "colByteOffset": pcol_off,
            "uvmByteOffset": puvm_off,
            "bidxByteOffset": pbidx_off,
            "bwgtByteOffset": pbwgt_off,
            "idxByteOffset": pidx_off,
            "hasAlphaCutout": pcomp["hasAlphaCutout"],
            "additive": bool(pspec.get("additive", False)),
            "doubleSided": bool(pspec.get("doubleSided", False)),
            "bmin": pcomp["bmin"],
            "bmax": pcomp["bmax"],
        }

    projectiles_bin_path = os.path.join(ASSETS_DIR, "projectiles.bin")
    with open(projectiles_bin_path, "wb") as fh:
        fh.write(proj_blob)
    print(
        f"      -> Wrote projectiles.bin ({len(proj_blob) / 1024.0:.1f} KB, "
        f"{len(projectiles_meta)} 3D projectile models, {proj_tris:,} triangles)"
    )

    total_anim_texels = max(1, len(anim_floats) // 4)
    anim_tex_height = (total_anim_texels + ANIM_TEX_WIDTH - 1) // ANIM_TEX_WIDTH
    padded_floats = ANIM_TEX_WIDTH * anim_tex_height * 4
    if len(anim_floats) < padded_floats:
        anim_floats.extend([0.0] * (padded_floats - len(anim_floats)))
    anims_bin_bytes = struct.pack(f"<{padded_floats}f", *anim_floats)
    anims_bin_path = os.path.join(ASSETS_DIR, "anims.bin")
    with open(anims_bin_path, "wb") as fh:
        fh.write(anims_bin_bytes)
    print(
        f"      -> Wrote anims.bin ({len(anims_bin_bytes) / (1024 * 1024):.2f} MB, "
        f"{len(rigs_meta)} rigs, {total_rig_frames:,} baked frames, {ANIM_TEX_WIDTH}x{anim_tex_height} RGBA32F)"
    )

    print(f"[3/5] Packing {base_layer_count} base + {len(tex_reg.layers) - base_layer_count} attachment upscaled 256x256 S3TC/TGA textures...")
    sheets_meta = []
    num_sheets = (base_layer_count + MAX_LAYERS_PER_SHEET - 1) // MAX_LAYERS_PER_SHEET
    slice_bytes = TEX_SIZE * TEX_SIZE * 4
    for s_idx in range(num_sheets):
        start_l = s_idx * MAX_LAYERS_PER_SHEET
        end_l = min(base_layer_count, start_l + MAX_LAYERS_PER_SHEET)
        count_l = end_l - start_l
        sheet_rgba = bytearray(TEX_SIZE * (TEX_SIZE * count_l) * 4)
        for local_i, layer_i in enumerate(range(start_l, end_l)):
            sheet_rgba[local_i * slice_bytes : (local_i + 1) * slice_bytes] = tex_reg.layers[layer_i]["rgba256"]
        fname = f"sheet_{s_idx}.png"
        with open(os.path.join(tex_dir, fname), "wb") as fh:
            fh.write(encode_png_rgba(TEX_SIZE, TEX_SIZE * count_l, sheet_rgba))
        sheets_meta.append({
            "url": f"/assets/textures/{fname}",
            "startLayer": start_l,
            "layerCount": count_l,
            "width": TEX_SIZE,
            "height": TEX_SIZE * count_l,
        })

    attach_sheet_meta = None
    extra_layer_count = len(tex_reg.layers) - base_layer_count
    if extra_layer_count > 0:
        att_rgba = bytearray(TEX_SIZE * (TEX_SIZE * extra_layer_count) * 4)
        for local_i, layer_i in enumerate(range(base_layer_count, len(tex_reg.layers))):
            att_rgba[local_i * slice_bytes : (local_i + 1) * slice_bytes] = tex_reg.layers[layer_i]["rgba256"]
        att_fname = "sheet_attach.png"
        with open(os.path.join(tex_dir, att_fname), "wb") as fh:
            fh.write(encode_png_rgba(TEX_SIZE, TEX_SIZE * extra_layer_count, att_rgba))
        attach_sheet_meta = {
            "url": f"/assets/textures/{att_fname}",
            "startLayer": base_layer_count,
            "layerCount": extra_layer_count,
            "width": TEX_SIZE,
            "height": TEX_SIZE * extra_layer_count,
        }

    # Pack official Silverback particle billboard & beam FX textures into sheet_fx.png (256x256 per layer)
    fx_sprite_specs: list[tuple[str, str, str]] = [
        ("spark", "textures/effects/spark/1_nl_spark0005.s2g", "billboard_add"),
        ("spark_alt", "textures/effects/spark/1_nl_spark0004.s2g", "billboard_add"),
        ("blockspark1", "textures/effects/blockspark1.png", "billboard_add"),
        ("blockspark2", "textures/effects/blockspark2.png", "billboard_add"),
        ("blaze_exp_0", "textures/effects/explosions/orange/1_nl_exp0002.s2g", "billboard_add"),
        ("blaze_exp_1", "textures/effects/explosions/orange/1_nl_exp0006.s2g", "billboard_add"),
        ("blaze_exp_2", "textures/effects/explosions/orange/1_nl_exp0010.s2g", "billboard_add"),
        ("incin_flame_0", "textures/effects/fire/1_nl_flame_b_0008.s2g", "billboard_add"),
        ("incin_flame_1", "textures/effects/fire/1_nl_flame_b_0014.s2g", "billboard_add"),
        ("flames", "models/effects/t_1_nl_flames1.s2g", "billboard_add"),
        ("fire_core", "textures/effects/explosions/fire/1_nl_fire.s2g", "billboard_add"),
        ("exp_orange_blast", "textures/effects/explosions/1_nl_exp_orange_blast.s2g", "billboard_add"),
        ("exp_blast_blue", "textures/effects/explosions/1_nl_exp_blast_blue.s2g", "billboard_add"),
        ("chem_exp", "textures/effects/explosions/chemical/1_nl_exp0006.s2g", "billboard_add"),
        ("star", "textures/effects/stars/1_nl_star0000.s2g", "billboard_add"),
        ("pulse_orb", "textures/effects/trails/1_nl_pulse0004.s2g", "billboard_add"),
        ("mag_ring", "models/human/weapons/ranged/1_nl_mag2.s2g", "billboard_add"),
        ("impact_glow", "textures/xr/effects/impacts/nl_projectile_impact_glow.s2g", "billboard_add"),
        ("entropy_swirl", "models/effects/snare/t_1_nl_entropyswirl.s2g", "billboard_add"),
        ("dust_1", "textures/effects/impacts/dust_1.s2g", "billboard_alpha"),
        ("dust_2", "textures/effects/impacts/dust_2.s2g", "billboard_alpha"),
        ("blood_1", "textures/effects/impacts/blood_1.s2g", "billboard_alpha"),
        ("blood_2", "textures/effects/impacts/blood_2.s2g", "billboard_alpha"),
        ("black_smoke", "textures/effects/explosions/fire/black_smoke.s2g", "smoke_alpha"),
        ("shamanskull", "textures/effects/shamanskull.s2g", "billboard_alpha"),
        ("beam_arrow", "textures/effects/beams/1_nl_arrow_trail.s2g", "beam_add"),
        ("beam_elec2", "textures/effects/beams/t_1_nl_elecbeam2.s2g", "beam_add"),
        ("beam_elec3", "textures/effects/beams/t_1_nl_elecbeam3.s2g", "beam_add"),
        ("beam_mag", "textures/effects/beams/1_nl_magbeam.s2g", "beam_add"),
        ("beam_entropy", "textures/effects/beams/t_1_nl_entropybeam.s2g", "beam_add"),
        ("beam_heal", "textures/effects/beams/1_nl_heal.s2g", "beam_add"),
        ("healglow_0", "models/human/weapons/ranged/1_nl_healglow0000.s2g", "billboard_add"),
        ("healglow_1", "models/human/weapons/ranged/1_nl_healglow0001.s2g", "billboard_add"),
        ("healglow_orb", "models/ammo_box/1_nl_healglow.s2g", "billboard_add"),
        ("ecoglow", "models/beast/weapons/ranged/1_nl_ecoglow0000.s2g", "billboard_add"),
        ("swarm", "models/beast/units/shaman/1_nl_swarm.s2g", "billboard_add"),
        ("dust_spec", "textures/effects/dust_flash/dust_spec.s2g", "billboard_add"),
    ]
    fx_sprites_map: dict[str, int] = {}
    fx_layers_rgba: list[bytearray] = []
    for fx_key, fx_path, fx_mode in fx_sprite_specs:
        fdec = vfs.decode_image(fx_path)
        if fdec is None:
            raise RuntimeError(f"Missing required FX sprite in SavageVFS: {fx_path}")
        fw, fh_px, frgba, _ = fdec
        resized_fx = resize_gui_rgba_clamped(fw, fh_px, frgba, TEX_SIZE, TEX_SIZE)
        min_a = min(resized_fx[i] for i in range(3, len(resized_fx), 4))
        if fx_mode == "smoke_alpha":
            for p in range(0, len(resized_fx), 4):
                resized_fx[p] = 255
                resized_fx[p + 1] = 255
                resized_fx[p + 2] = 255
        elif fx_mode == "billboard_add":
            for ty in range(TEX_SIZE):
                vy = abs((ty + 0.5) / TEX_SIZE - 0.5)
                for tx in range(TEX_SIZE):
                    vx_u = abs((tx + 0.5) / TEX_SIZE - 0.5)
                    edge_d = max(vx_u, vy)
                    vig = 1.0 if edge_d <= 0.43 else max(0.0, (0.50 - edge_d) / 0.07)
                    p = (ty * TEX_SIZE + tx) * 4
                    lum = max(resized_fx[p], resized_fx[p + 1], resized_fx[p + 2])
                    base_a = min(255, int(lum * 1.4)) if min_a >= 250 else min(resized_fx[p + 3], min(255, int(lum * 1.6)))
                    resized_fx[p] = int(resized_fx[p] * vig)
                    resized_fx[p + 1] = int(resized_fx[p + 1] * vig)
                    resized_fx[p + 2] = int(resized_fx[p + 2] * vig)
                    resized_fx[p + 3] = int(base_a * vig)
        elif fx_mode == "beam_add":
            for ty in range(TEX_SIZE):
                vy = abs((ty + 0.5) / TEX_SIZE - 0.5)
                vig_y = 1.0 if vy <= 0.45 else max(0.0, (0.50 - vy) / 0.05)
                for tx in range(TEX_SIZE):
                    p = (ty * TEX_SIZE + tx) * 4
                    lum = max(resized_fx[p], resized_fx[p + 1], resized_fx[p + 2])
                    base_a = min(255, int(lum * 1.4)) if min_a >= 250 else resized_fx[p + 3]
                    resized_fx[p] = int(resized_fx[p] * vig_y)
                    resized_fx[p + 1] = int(resized_fx[p + 1] * vig_y)
                    resized_fx[p + 2] = int(resized_fx[p + 2] * vig_y)
                    resized_fx[p + 3] = int(base_a * vig_y)
        fx_idx = len(fx_layers_rgba)
        fx_sprites_map[fx_key] = fx_idx
        fx_layers_rgba.append(resized_fx)

    fx_sheet_rgba = bytearray(TEX_SIZE * (TEX_SIZE * len(fx_layers_rgba)) * 4)
    for fi, flayer in enumerate(fx_layers_rgba):
        fx_sheet_rgba[fi * slice_bytes : (fi + 1) * slice_bytes] = flayer
    fx_fname = "sheet_fx.png"
    with open(os.path.join(tex_dir, fx_fname), "wb") as fh:
        fh.write(encode_png_rgba(TEX_SIZE, TEX_SIZE * len(fx_layers_rgba), fx_sheet_rgba))
    fx_sheet_meta = {
        "url": f"/assets/textures/{fx_fname}",
        "layerCount": len(fx_layers_rgba),
        "width": TEX_SIZE,
        "height": TEX_SIZE * len(fx_layers_rgba),
    }
    print(f"      -> Wrote {fx_fname} ({len(fx_layers_rgba)} official FX billboard & beam layers)")

    print("[4/5] Baking 1:1 official maps (eden2, xr_skirmish, crossroads, xr_duel_show) + splat megatextures + overhead radars...")
    maps_summary = {}
    for map_id in ("eden2", "xr_skirmish", "crossroads", "xr_duel_show"):
        maps_summary[map_id] = extract_map_package(vfs, map_id, maps_dir, walk_surface_templates)
        print(f"      -> {map_id}: {maps_summary[map_id]}")

    print("[5/5] Extracting official GUI frames, portraits, fonts, icons (.png), music & combat SFX (.ogg)...")
    icons_map, gui_map, portraits_map, fonts_map = extract_all_gui(vfs, icons_dir, gui_dir, fonts_dir)
    sfx_map, sfx_variants, music_list, ambience_map, unit_jump_sfx = extract_all_audio(vfs, sfx_dir, music_dir)
    total_sfx_files = sum(len(v) for v in sfx_variants.values())
    params_payload = extract_gameplay_params(vfs)
    with open(params_path, "w", encoding="utf-8") as fh:
        json.dump(params_payload, fh, indent=2)

    effects_path = os.path.join(ASSETS_DIR, "effects.json")
    effects_payload = extract_effects_library(vfs, fx_sprites_map)
    with open(effects_path, "w", encoding="utf-8") as fh:
        json.dump(effects_payload, fh, separators=(",", ":"))
    print(f"      -> Wrote effects.json ({effects_payload['effectCount']} official .effect definitions)")

    weapon_anims_meta = {
        "vm_scepter_heal": {
            "flameTopCam": vm_head_cam_map.get("vm_scepter_heal", [0.25, 0.14, -0.66]),
            "flameThirdHandOffset": [0.34, 1.62, 0.58],
            "sprites": ["healglow_0", "healglow_1", "healglow_orb", "star", "mag_ring"],
            "idleSwayHz": 2.1,
            "hasTopFlame": False,
            "hasScepterGlow": True,
            "glowProfile": "chaplain_staff_glow",
        },
        "vm_spore_heal": {
            "flameTopCam": vm_head_cam_map.get("vm_spore_heal", [0.25, 0.14, -0.66]),
            "flameThirdHandOffset": [0.36, 1.68, 0.58],
            "sprites": ["ecoglow", "swarm", "star"],
            "idleSwayHz": 2.0,
            "hasTopFlame": False,
            "hasScepterGlow": True,
            "glowProfile": "summoner_staff_glow",
        },
        "vm_fire": {
            "flameTopCam": vm_head_cam_map.get("vm_fire", [0.25, 0.14, -0.66]),
            "flameThirdHandOffset": [0.34, 1.56, 0.56],
            "sprites": ["flames", "incin_flame_0", "incin_flame_1", "fire_core"],
            "idleSwayHz": 2.4,
            "hasTopFlame": True,
        },
        "vm_blaze": {
            "flameTopCam": [0.24, -0.15, -0.86],
            "flameThirdHandOffset": [0.30, 1.18, 0.82],
            "sprites": ["incin_flame_0", "incin_flame_1", "flames", "fire_core"],
            "idleSwayHz": 2.8,
            "hasTopFlame": True,
        },
        "vm_strata": {
            "flameTopCam": vm_head_cam_map.get("vm_strata", [0.25, 0.14, -0.66]),
            "flameThirdHandOffset": [0.34, 1.54, 0.54],
            "sprites": ["pulse_orb", "star"],
            "idleSwayHz": 2.1,
            "hasTopFlame": False,
        },
        "vm_entropy": {
            "flameTopCam": vm_head_cam_map.get("vm_entropy", [0.25, 0.14, -0.66]),
            "flameThirdHandOffset": [0.34, 1.54, 0.54],
            "sprites": ["ecoglow", "entropy_swirl", "swarm"],
            "idleSwayHz": 2.3,
            "hasTopFlame": False,
        },
        "vm_discharger": {
            "flameTopCam": [0.24, -0.16, -0.82],
            "flameThirdHandOffset": [0.30, 1.18, 0.78],
            "sprites": ["spark", "spark_alt"],
            "idleSwayHz": 3.0,
            "hasTopFlame": False,
        },
    }

    building_anims_meta: dict[str, dict] = {}
    for bkey in (
        "stronghold", "stronghold2", "stronghold3", "armory", "garrison", "lab", "siege",
        "tower", "elec_tower", "mag_tower", "chem_tower", "magnetic", "electric", "chemical",
        "research", "outpost", "lair", "sublair", "sanctuary", "arcana", "entropy_shrine",
        "fire_shrine", "strata_shrine", "nexus", "den", "spire", "fire_spire", "strata_spire",
        "entropy_spire", "burrow",
    ):
        bm = models_meta.get(bkey)
        if not bm:
            continue
        bmin, bmax = bm["bmin"], bm["bmax"]
        cx = round(0.5 * (bmin[0] + bmax[0]), 3)
        cz = round(0.5 * (bmin[2] + bmax[2]), 3)
        top_y = round(bmax[1] * 0.86, 3)
        is_beast = bkey in (
            "lair", "sublair", "sanctuary", "arcana", "entropy_shrine", "fire_shrine",
            "strata_shrine", "nexus", "den", "spire", "fire_spire", "strata_spire",
            "entropy_spire", "burrow",
        )
        fx_kind = "torch"
        if "elec" in bkey:
            fx_kind = "electric"
        elif "mag" in bkey:
            fx_kind = "magnetic"
        elif "chem" in bkey:
            fx_kind = "chemical"
        elif "fire" in bkey:
            fx_kind = "blaze_fire"
        elif "strata" in bkey:
            fx_kind = "strata"
        elif "entropy" in bkey or bkey == "arcana":
            fx_kind = "entropy"
        elif bkey in ("lab", "sanctuary"):
            fx_kind = "sanctuary"
        elif is_beast:
            fx_kind = "beast_organic"
        building_anims_meta[bkey] = {
            "hasClipIdle": bkey in building_rigs_meta,
            "idleMode": "clip" if bkey in building_rigs_meta else ("organic_pulse" if is_beast else "banner_brazier"),
            "fxKind": fx_kind,
            "emitterLocal": [cx, top_y, cz],
            "height": round(bmax[1] - bmin[1], 3),
        }

    manifest = {
        "version": "drx-2025.01.28-10-effects",
        "paramsUrl": "/assets/params.json",
        "effectsUrl": "/assets/effects.json",
        "texSize": TEX_SIZE,
        "layerCount": base_layer_count,
        "textureSheets": sheets_meta,
        "layers": [
            {"index": l["index"], "path": l["path"], "alphaCutout": l["alphaCutout"]}
            for l in tex_reg.layers[:base_layer_count]
        ],
        "attachmentTextureSheet": attach_sheet_meta,
        "attachmentLayers": [
            {"index": l["index"], "path": l["path"], "alphaCutout": l["alphaCutout"]}
            for l in tex_reg.layers[base_layer_count:]
        ],
        "fxTextureSheet": fx_sheet_meta,
        "fxSprites": fx_sprites_map,
        "modelsBinUrl": "/assets/models.bin",
        "attachmentsBinUrl": "/assets/attachments.bin",
        "projectilesBinUrl": "/assets/projectiles.bin",
        "animsBinUrl": "/assets/anims.bin",
        "animTexWidth": ANIM_TEX_WIDTH,
        "animTexHeight": anim_tex_height,
        "rigs": rigs_meta,
        "buildingRigs": building_rigs_meta,
        "buildingAnims": building_anims_meta,
        "weaponAnims": weapon_anims_meta,
        "models": models_meta,
        "attachments": attachments_meta,
        "projectileModels": projectiles_meta,
        "maps": maps_summary,
        "icons": icons_map,
        "gui": gui_map,
        "portraits": portraits_map,
        "fonts": fonts_map,
        "sfx": sfx_map,
        "sfxVariants": sfx_variants,
        "unitJumpSfx": unit_jump_sfx,
        "music": music_list,
        "ambience": ambience_map,
    }
    with open(manifest_path, "w", encoding="utf-8") as fh:
        json.dump(manifest, fh, indent=2)

    dt = time.monotonic() - t0
    print(
        f"DONE in {dt:.1f}s! Extracted {len(models_meta)} models, {len(attachments_meta)} attachments, "
        f"{len(tex_reg.layers)} textures ({base_layer_count} base + {extra_layer_count} attach), "
        f"{len(gui_map)} GUI frames, {len(portraits_map)} portraits, {len(icons_map)} icons, "
        f"{len(music_list)} music tracks, {total_sfx_files} SFX files."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
