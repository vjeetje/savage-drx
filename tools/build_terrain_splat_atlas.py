#!/usr/bin/env python3
"""Build official Savage DRX WebGL2 2-layer terrain splat tile atlas (128x128x64)
and per-map GPU control maps (<map>_splat.png + <map>_cm.png) from savage0.s2z."""

from __future__ import annotations

import io
import json
import os
import struct
import sys
import zipfile
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from tools.extract_drx_assets import decode_s2g  # noqa: E402

SAVAGE_ZIP = Path(
    "/Users/xrasschaert/.gemini/antigravity/brain/7292968f-5b20-47f7-aa26-84523f091502/scratch/savage-drx.zip"
)
OUT_TILES_DIR = ROOT / "public" / "assets" / "terrain_tiles"
OUT_MAPS_DIR = ROOT / "public" / "assets" / "maps"

TILE_SIZE = 128
GRID_COLS = 8
MAX_TILES = 64

# Priority terrain tiles (covers eden2, moss, crossroads, energy2, plus common XR maps)
PRIORITY_TILES = [
    "handgrass2.s2g",
    "nm_moss_grass.s2g",
    "ng_dirt.s2g",
    "ng_canyon_rocks.s2g",
    "snow_cliff.s2g",
    "snow.s2g",
    "nm_ng_snow_dirt.s2g",
    "tropicalgrass.s2g",
    "tropicalgrass_512x512.s2g",
    "white.s2g",
]


def write_png_rgba(path: Path, w: int, h: int, rgba: bytes | bytearray) -> None:
    def chunk(tag: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    raw = bytearray()
    stride = w * 4
    for y in range(h):
        raw.append(0)
        raw.extend(rgba[y * stride : (y + 1) * stride])
    ihdr = struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", zlib.compress(bytes(raw), 6))
        + chunk(b"IEND", b"")
    )


def write_png_rgb(path: Path, w: int, h: int, rgb: bytes | bytearray) -> None:
    def chunk(tag: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    raw = bytearray()
    stride = w * 3
    for y in range(h):
        raw.append(0)
        raw.extend(rgb[y * stride : (y + 1) * stride])
    ihdr = struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", zlib.compress(bytes(raw), 6))
        + chunk(b"IEND", b"")
    )


def box_downsample_rgba(w: int, h: int, rgba: bytes | bytearray, tw: int, th: int) -> bytearray:
    """Area-averaged (box-filtered) resize to prevent high-frequency aliasing."""
    out = bytearray(tw * th * 3)
    sx = w / float(tw)
    sy = h / float(th)
    for dy in range(th):
        y0 = int(dy * sy)
        y1 = max(y0 + 1, min(h, int((dy + 1) * sy)))
        for dx in range(tw):
            x0 = int(dx * sx)
            x1 = max(x0 + 1, min(w, int((dx + 1) * sx)))
            sr = sg = sb = cnt = 0
            for yy in range(y0, y1):
                row = yy * w * 4
                for xx in range(x0, x1):
                    p = row + xx * 4
                    sr += rgba[p]
                    sg += rgba[p + 1]
                    sb += rgba[p + 2]
                    cnt += 1
            di = (dy * tw + dx) * 3
            out[di] = sr // cnt
            out[di + 1] = sg // cnt
            out[di + 2] = sb // cnt
    return out


def resolve_s2g_name(raw_val: str) -> str | None:
    v = raw_val.strip().replace("\\", "/")
    if not v or "null.tga" in v.lower():
        return None
    base = v.rsplit("/", 1)[-1].lower()
    if "." in base:
        base = base.rsplit(".", 1)[0] + ".s2g"
    else:
        base = base + ".s2g"
    return base


def main() -> int:
    if not SAVAGE_ZIP.is_file():
        print(f"ERROR: missing archive {SAVAGE_ZIP}", file=sys.stderr)
        return 1

    with zipfile.ZipFile(SAVAGE_ZIP) as z:
        s0_bytes = z.read("savage-drx-client_2025.01.28-2/game/savage0.s2z")
        s0 = zipfile.ZipFile(io.BytesIO(s0_bytes))
        s0_by_base: dict[str, str] = {}
        # Prefer textures/terrain/ over weather_effects or others when duplicate basenames exist
        for name in s0.namelist():
            nl = name.lower()
            if not nl.endswith(".s2g"):
                continue
            base = nl.rsplit("/", 1)[-1]
            if base not in s0_by_base or "/terrain/" in nl:
                s0_by_base[base] = name

        # Collect all terrain tiles referenced by bundled maps
        needed_order: list[str] = []
        seen: set[str] = set()

        def add_tile(base: str) -> None:
            if base and base not in seen and base in s0_by_base and len(needed_order) < MAX_TILES:
                seen.add(base)
                needed_order.append(base)

        for pt in PRIORITY_TILES:
            add_tile(pt)

        bundled_maps = ["eden2", "moss", "crossroads"]
        map_zips: dict[str, bytes] = {}
        for m in bundled_maps:
            hit = next((n for n in z.namelist() if n.lower().endswith(f"/{m}.s2z")), None)
            if not hit:
                continue
            mbytes = z.read(hit)
            map_zips[m] = mbytes
            with zipfile.ZipFile(io.BytesIO(mbytes)) as zm:
                shd = next((n for n in zm.namelist() if n.lower().endswith(".shdref")), None)
                if not shd:
                    continue
                for ln in zm.read(shd).decode("latin1", errors="ignore").splitlines():
                    if "=" not in ln:
                        continue
                    _, vs = ln.split("=", 1)
                    b = resolve_s2g_name(vs)
                    if b:
                        add_tile(b)

        # Fill remaining slots up to MAX_TILES with common terrain .s2g textures for live maps
        for base, full_path in sorted(s0_by_base.items()):
            if len(needed_order) >= MAX_TILES:
                break
            if "textures/terrain/" in full_path.lower():
                add_tile(base)

        n_tiles = len(needed_order)
        grid_rows = (n_tiles + GRID_COLS - 1) // GRID_COLS
        atlas_w = GRID_COLS * TILE_SIZE
        atlas_h = grid_rows * TILE_SIZE
        atlas_rgb = bytearray(atlas_w * atlas_h * 3)
        tile_map: dict[str, int] = {}

        for idx, base in enumerate(needed_order):
            full_path = s0_by_base[base]
            dec = decode_s2g(s0.read(full_path))
            if not dec:
                print(f"WARN: failed to decode {full_path}")
                continue
            tw, th, trgba = dec
            resized = box_downsample_rgba(tw, th, trgba, TILE_SIZE, TILE_SIZE)
            gx = (idx % GRID_COLS) * TILE_SIZE
            gy = (idx // GRID_COLS) * TILE_SIZE
            for yy in range(TILE_SIZE):
                src_off = yy * TILE_SIZE * 3
                dst_off = ((gy + yy) * atlas_w + gx) * 3
                atlas_rgb[dst_off : dst_off + TILE_SIZE * 3] = resized[src_off : src_off + TILE_SIZE * 3]
            tile_map[base] = idx

        OUT_TILES_DIR.mkdir(parents=True, exist_ok=True)
        atlas_path = OUT_TILES_DIR / "splat_atlas.png"
        write_png_rgb(atlas_path, atlas_w, atlas_h, atlas_rgb)

        manifest = {
            "version": 1,
            "atlasUrl": "/assets/terrain_tiles/splat_atlas.png",
            "tileSize": TILE_SIZE,
            "cols": GRID_COLS,
            "rows": grid_rows,
            "layerCount": n_tiles,
            "tiles": tile_map,
        }
        (OUT_TILES_DIR / "splat_manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
        print(f"Wrote {atlas_path} ({atlas_w}x{atlas_h}, {n_tiles} official .s2g tiles)")

        # Generate per-map <map>_splat.png (R=sm1, G=sm2, B=0, A=255) & <map>_cm.png (RGB=cm, A=am)
        for m, mbytes in map_zips.items():
            with zipfile.ZipFile(io.BytesIO(mbytes)) as zm:
                nl = {n.lower(): n for n in zm.namelist()}
                hm_raw = zm.read(next(v for k, v in nl.items() if k.endswith(".hm")))
                gw, gh = struct.unpack("<II", hm_raw[:8])
                sm_raw = zm.read(next(v for k, v in nl.items() if k.endswith(".sm")))[8:]
                sm2_raw = zm.read(next(v for k, v in nl.items() if k.endswith(".sm2")))[8:]
                am_raw = zm.read(next(v for k, v in nl.items() if k.endswith(".am")))[8:]
                cm_raw = zm.read(next(v for k, v in nl.items() if k.endswith(".cm")))[8:]
                shd_txt = zm.read(next(v for k, v in nl.items() if k.endswith(".shdref"))).decode("latin1", errors="ignore")

                shd_to_layer: dict[int, int] = {}
                default_layer = 0
                for ln in shd_txt.splitlines():
                    if "=" not in ln:
                        continue
                    ks, vs = ln.split("=", 1)
                    try:
                        si = int(ks.strip())
                    except ValueError:
                        continue
                    b = resolve_s2g_name(vs)
                    if b is None:
                        shd_to_layer[si] = 255
                    elif b in tile_map:
                        shd_to_layer[si] = tile_map[b]
                        if default_layer == 0:
                            default_layer = tile_map[b]
                    else:
                        shd_to_layer[si] = 255

                splat_rgba = bytearray(gw * gh * 4)
                cm_rgba = bytearray(gw * gh * 4)
                # North-at-top orientation: py=0 -> gy=gh-1, matching WebGL mapUv.y=0 at wz=-worldHalf
                for py in range(gh):
                    gy = gh - 1 - py
                    for px in range(gw):
                        src_i = gy * gw + px
                        dst_i = (py * gw + px) * 4
                        l1 = shd_to_layer.get(sm_raw[src_i], default_layer)
                        if l1 == 255:
                            l1 = default_layer
                        l2 = shd_to_layer.get(sm2_raw[src_i], 255)
                        splat_rgba[dst_i] = l1
                        splat_rgba[dst_i + 1] = l2
                        splat_rgba[dst_i + 2] = 0
                        splat_rgba[dst_i + 3] = 255

                        cm_rgba[dst_i] = cm_raw[src_i * 3]
                        cm_rgba[dst_i + 1] = cm_raw[src_i * 3 + 1]
                        cm_rgba[dst_i + 2] = cm_raw[src_i * 3 + 2]
                        cm_rgba[dst_i + 3] = am_raw[src_i]

                write_png_rgba(OUT_MAPS_DIR / f"{m}_splat.png", gw, gh, splat_rgba)
                write_png_rgba(OUT_MAPS_DIR / f"{m}_cm.png", gw, gh, cm_rgba)
                print(f"Wrote {m}_splat.png & {m}_cm.png ({gw}x{gh}, mapped {len(shd_to_layer)} shdref entries)")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
