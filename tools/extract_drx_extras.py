#!/usr/bin/env python3
"""
Savage DRX — Official Extra Asset Pack Extractor (`tools/extract_drx_extras.py`).

Extracts additional 1:1 authentic official assets from the Silverback client zip
(`savage-drx.zip` / `savage0.s2z`) into standalone additive packs under `public/assets/`
without mutating `REQ-003`-locked `manifest.json` / `models.bin` / `textureSheets`:

  1. `public/assets/maps/terrain_tile_palette.json`
     Exact decoded RGB palette of all 378 official `textures/terrain/*.s2g`/`.tga` tiles
     so `server.py` bakes any `.s2z` map (including community maps like `energy2`) with
     authentic terrain tile colors instead of hardcoded heuristic guesses.
  2. `public/assets/textures/sky_{storm,blue,peach}_{outer,top}.png`
     Official Silverback skybox dome textures from `models/enviro/sky/`.
  3. `public/assets/textures/fx_strata_glow.png`, `fx_strata_magic.png`
     Official Beast Strata 1P glow & magic swirl textures from `models/beast/weapons/ranged/`.
  4. `public/assets/env_extras.json` + `public/assets/env_extras.bin` +
     `public/assets/textures/sheet_env_extras.png`
     Missing official world props (`waterfall`, `waterfallsteam`, `waterfallrapids`,
     `waterfallsplitstream`, `rock_1`, `mosstree_giant`, `mosstree_platform`, `xr_bush`)
     and true 1st-person ranged weapon viewmodels (`vm_*_1p`).
"""

from __future__ import annotations

import json
import os
import struct
import sys

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_ROOT = os.path.dirname(SCRIPT_DIR)
ASSETS_DIR = os.path.join(PROJECT_ROOT, "public", "assets")
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

import extract_drx_assets as ex  # noqa: E402


EXTRA_MODEL_SPECS: dict[str, dict] = {
    # Missing official world props referenced by eden2 / moss / crossroads .objpos
    "rock_1": {"path": "models/props/general_props/nature/rocks/mossrock_1.model", "kind": "static", "scale": 1.0},
    "rock_ambient": {"path": "models/props/general_props/nature/rocks/rock.model", "kind": "static", "scale": 1.0},
    "waterfall": {"path": "models/props/general_props/nature/waterfalls/waterfall.model", "kind": "static", "scale": 1.0},
    "waterfallsteam": {"path": "models/props/general_props/nature/waterfalls/waterfallsteam.model", "kind": "static", "scale": 1.0},
    "waterfallrapids": {"path": "models/props/general_props/nature/waterfalls/waterfallrapids.model", "kind": "static", "scale": 1.0},
    "waterfallsplitstream": {"path": "models/props/general_props/nature/waterfalls/waterfallsplitstream.model", "kind": "static", "scale": 1.0},
    "mosstree_giant": {"path": "models/props/general_props/trees/mosstree/mosstree_giant.model", "kind": "tree", "scale": 1.0},
    "mosstree_platform": {"path": "models/props/general_props/ruins/moss_platform/mosstree_platform.model", "kind": "static", "scale": 1.0},
    "mosstree_dead_2": {"path": "models/props/general_props/trees/mosstree/mosstree_dead_2.model", "kind": "tree", "scale": 1.0},
    "xr_bush": {"path": "models/props/xr_props/trees/bush/xr_bush.model", "kind": "tree", "scale": 1.0},
    # 16 additional high-impact official world props across the 28-map corpus
    "birch_tree_fall": {"path": "models/props/general_props/trees/birchtree/birch_tree_fall.model", "kind": "tree", "scale": 1.0},
    "birch_tree_maroon": {"path": "models/props/general_props/trees/birchtree/birch_tree_maroon.model", "kind": "tree", "scale": 1.0},
    "palmtree1": {"path": "models/props/xr_props/trees/palmtree/palmtree1.model", "kind": "tree", "scale": 1.0},
    "palmtree2": {"path": "models/props/xr_props/trees/palmtree/palmtree2.model", "kind": "tree", "scale": 1.0},
    "small_stonearch": {"path": "models/props/general_props/structures/small_stonearch/small_stonearch.model", "kind": "static", "scale": 1.0},
    "wood_bridge": {"path": "models/props/general_props/bridges/wood_bridge/wood_bridge.model", "kind": "static", "scale": 1.0},
    "riverleftarc": {"path": "models/props/general_props/nature/waterfalls/riverleftarc.model", "kind": "static", "scale": 1.0},
    "riverrightarc": {"path": "models/props/general_props/nature/waterfalls/riverrightarc.model", "kind": "static", "scale": 1.0},
    "waterfallskinny": {"path": "models/props/general_props/nature/waterfalls/waterfallSkinny.model", "kind": "static", "scale": 1.0},
    "ladder": {"path": "models/props/dynamic/ladders/ladder.model", "kind": "static", "scale": 1.0},
    "ladder2": {"path": "models/props/general_props/structures/ladders/ladder2.model", "kind": "static", "scale": 1.0},
    "moss_ladder": {"path": "models/props/general_props/ruins/moss_ladder/moss_ladder.model", "kind": "static", "scale": 1.0},
    "aztec_wall": {"path": "models/props/xr_props/aztec/aztec_wall.model", "kind": "static", "scale": 1.0},
    "cave": {"path": "models/props/general_props/nature/cave/cave.model", "kind": "static", "scale": 1.0},
    "ruins_frontgate": {"path": "models/props/general_props/ruins/ruins_frontgate.model", "kind": "static", "scale": 1.0},
    "stone_watchtower": {"path": "models/props/stone/stone_watchtower.model", "kind": "static", "scale": 1.0},
    # Official loot crates / pouches with built-in 1_nl_goldglow flame submesh
    "ammo_box_drx": {"path": "models/ammo_box/ammo_box2.model", "kind": "static", "scale": 1.0},
    "goodiebag_drx": {"path": "models/goodiebag/goodiebag2.model", "kind": "static", "scale": 1.0},
    # True official 1st-person viewmodels (instead of _third.model world props!)
    "vm_strata_1p": {"path": "models/beast/weapons/ranged/strata_staff.model", "kind": "viewmodel", "scale": 1.0},
    "vm_strata2_1p": {"path": "models/beast/weapons/ranged/strata_staff2.model", "kind": "viewmodel", "scale": 1.0},
    "vm_strata3_1p": {"path": "models/beast/weapons/ranged/strata_staff3.model", "kind": "viewmodel", "scale": 1.0},
    "vm_fire_1p": {"path": "models/beast/weapons/ranged/fire_staff.model", "kind": "viewmodel", "scale": 1.0},
    "vm_entropy_1p": {"path": "models/beast/weapons/ranged/entropy_staff.model", "kind": "viewmodel", "scale": 1.0},
    "vm_spore_heal_1p": {"path": "models/beast/weapons/ranged/medic_staff.model", "kind": "viewmodel", "scale": 1.0},
    "vm_fluxgun_1p": {"path": "models/human/weapons/ranged/fluxgun.model", "kind": "viewmodel", "scale": 1.0},
    "vm_coilrifle_1p": {"path": "models/human/weapons/ranged/coilrifle.model", "kind": "viewmodel", "scale": 1.0},
    "vm_bow_1p": {"path": "models/human/weapons/ranged/bow.model", "kind": "viewmodel", "scale": 1.0},
    "vm_crossbow_1p": {"path": "models/human/weapons/ranged/crossbow.model", "kind": "viewmodel", "scale": 1.0},
    "vm_discharger_1p": {"path": "models/human/weapons/ranged/discharger.model", "kind": "viewmodel", "scale": 1.0},
    "vm_repeater_1p": {"path": "models/human/weapons/ranged/repeater.model", "kind": "viewmodel", "scale": 1.0},
    "vm_blaze_1p": {"path": "models/human/weapons/ranged/incinerator.model", "kind": "viewmodel", "scale": 1.0},
    "vm_pulsegun_1p": {"path": "models/human/weapons/ranged/pulsegun.model", "kind": "viewmodel", "scale": 1.0},
    "vm_scattergun_1p": {"path": "models/human/weapons/ranged/scattergun.model", "kind": "viewmodel", "scale": 1.0},
    "vm_launcher_1p": {"path": "models/human/weapons/ranged/launcher.model", "kind": "viewmodel", "scale": 1.0},
    "vm_scepter_heal_1p": {"path": "models/human/weapons/ranged/staff.model", "kind": "viewmodel", "scale": 1.0},
    # Official Tactical Item World Deployable / Projectile Models (savage0.s2z)
    "item_immobilizer_world": {"path": "models/human/items/immobilizer_projectile.model", "kind": "static", "scale": 1.0},
    "item_land_mine_world": {"path": "models/human/items/land_mine_projectile.model", "kind": "static", "scale": 1.0},
    "item_electric_eye_world": {"path": "models/human/items/electric_eye.model", "kind": "static", "scale": 1.0},
    "item_disrupter_world": {"path": "models/human/items/disrupter_projectile.model", "kind": "static", "scale": 1.0},
    "item_demopack_world": {"path": "models/human/items/demopack_projectile.model", "kind": "static", "scale": 1.0},
    "item_medpack_world": {"path": "models/human/items/medpack_projectile.model", "kind": "static", "scale": 1.0},
    "item_relocator_world": {"path": "models/human/items/relocator_projectile.model", "kind": "static", "scale": 1.0},
    "item_fireward_world": {"path": "models/beast/items/fireward_projectile.model", "kind": "static", "scale": 1.0},
    "item_snare_world": {"path": "models/beast/items/snare_projectile.model", "kind": "static", "scale": 1.0},
    "item_mistshroud_world": {"path": "models/beast/items/mistshroud_projectile.model", "kind": "static", "scale": 1.0},
    "item_sacrifice_world": {"path": "models/beast/items/sacrifice_projectile.model", "kind": "static", "scale": 1.0},
    "item_stormshield_world": {"path": "models/beast/items/stormshield_projectile.model", "kind": "static", "scale": 1.0},
    "item_manast_world": {"path": "models/beast/items/manast_projectile.model", "kind": "static", "scale": 1.0},
    "item_frenzy_world": {"path": "models/beast/items/frenzy_projectile.model", "kind": "static", "scale": 1.0},
    "item_portal_world": {"path": "models/beast/items/portal.model", "kind": "static", "scale": 1.0},
    "item_eyes_world": {"path": "models/beast/items/eyes.model", "kind": "static", "scale": 1.0},
    # Official Tactical Item 1st-Person Hand Viewmodels (savage0.s2z)
    "vm_item_immobilizer_1p": {"path": "models/human/items/immobilizer.model", "kind": "viewmodel", "scale": 1.0},
    "vm_item_land_mine_1p": {"path": "models/human/items/land_mine.model", "kind": "viewmodel", "scale": 1.0},
    "vm_item_sensor_1p": {"path": "models/human/items/sensor.model", "kind": "viewmodel", "scale": 1.0},
    "vm_item_disrupter_1p": {"path": "models/human/items/disrupter.model", "kind": "viewmodel", "scale": 1.0},
    "vm_item_demopack_1p": {"path": "models/human/items/demopack.model", "kind": "viewmodel", "scale": 1.0},
    "vm_item_medpack_1p": {"path": "models/human/items/medpack.model", "kind": "viewmodel", "scale": 1.0},
    "vm_item_relocator_1p": {"path": "models/human/items/relocator.model", "kind": "viewmodel", "scale": 1.0},
    "vm_item_relocator_trigger_1p": {"path": "models/human/items/relocator_trigger.model", "kind": "viewmodel", "scale": 1.0},
    "vm_item_fireward_1p": {"path": "models/beast/items/fireward.model", "kind": "viewmodel", "scale": 1.0},
    "vm_item_snare_1p": {"path": "models/beast/items/snare.model", "kind": "viewmodel", "scale": 1.0},
    "vm_item_mistshroud_1p": {"path": "models/beast/items/mistshroud.model", "kind": "viewmodel", "scale": 1.0},
    "vm_item_sacrifice_1p": {"path": "models/beast/items/sacrifice.model", "kind": "viewmodel", "scale": 1.0},
    "vm_item_stormshield_1p": {"path": "models/beast/items/stormshield.model", "kind": "viewmodel", "scale": 1.0},
    "vm_item_manast_1p": {"path": "models/beast/items/manast.model", "kind": "viewmodel", "scale": 1.0},
    "vm_item_frenzy_1p": {"path": "models/beast/items/frenzy.model", "kind": "viewmodel", "scale": 1.0},
}

SKY_SPECS: list[tuple[str, str]] = [
    ("sky_storm_outer.png", "models/enviro/sky/storm/t_storm_outer.s2g"),
    ("sky_storm_top.png", "models/enviro/sky/storm/storm_top.s2g"),
    ("sky_blue_outer.png", "models/enviro/sky/blue_sky/t_blue_sky_outer.s2g"),
    ("sky_blue_top.png", "models/enviro/sky/blue_sky/blue_sky_top.s2g"),
    ("sky_peach_outer.png", "models/enviro/sky/peach/t_sky_peach.s2g"),
    ("sky_peach_top.png", "models/enviro/sky/peach/sky_peach_top.s2g"),
]

STRATA_FX_SPECS: list[tuple[str, str]] = [
    ("fx_strata_glow.png", "models/beast/weapons/ranged/1_nl_strataglow.s2g"),
    ("fx_strata_magic.png", "models/beast/weapons/ranged/1_nl_stratamagic.s2g"),
]

ICON_SPECS: list[tuple[str, str, str]] = [
    ("gui", "pool_chemical.png", "gui/standard/gridmenus/icons/adrenaline.s2g"),
    ("gui", "pool_electric.png", "gui/standard/gridmenus/icons/electrify_icon.s2g"),
    ("gui", "pool_magnetic.png", "gui/standard/gridmenus/icons/magneticshield.s2g"),
    ("gui", "pool_fire.png", "gui/standard/commander/firepool.s2g"),
    ("gui", "pool_strata.png", "gui/standard/commander/stratapool.s2g"),
    ("gui", "pool_entropy.png", "models/beast/items/icons/portal.s2g"),
    ("icons", "wep_bow.png", "models/human/weapons/ranged/icons/bow.s2g"),
]


def extract_extra_icons(vfs: ex.SavageVFS) -> list[str]:
    written: list[str] = []
    for subdir, fname, vpath in ICON_SPECS:
        dec = vfs.decode_image(vpath)
        if not dec:
            print(f"  [WARN] Missing icon {vpath}")
            continue
        w, h, rgba, _ = dec
        out_dir = os.path.join(ASSETS_DIR, subdir)
        os.makedirs(out_dir, exist_ok=True)
        out_p = os.path.join(out_dir, fname)
        with open(out_p, "wb") as fh:
            fh.write(ex.encode_png_rgba(w, h, rgba))
        written.append(f"{subdir}/{fname} ({w}x{h})")
    return written


def extract_terrain_palette(vfs: ex.SavageVFS) -> dict[str, list[int]]:
    palette: dict[str, list[int]] = {}
    seen: set[str] = set()
    for _, _, idx in vfs.archives:
        for path_low, real_path in sorted(idx.items()):
            if "textures/terrain/" not in path_low:
                continue
            if not (path_low.endswith(".s2g") or path_low.endswith(".tga")):
                continue
            stem = os.path.splitext(os.path.basename(path_low))[0]
            if stem in seen:
                continue
            dec = vfs.decode_image(real_path)
            if not dec:
                continue
            w, h, rgba, _ = dec
            step = max(1, (w * h) // 256)
            rs = gs = bs = cnt = 0
            for i in range(0, w * h, step):
                p = i * 4
                rs += rgba[p]
                gs += rgba[p + 1]
                bs += rgba[p + 2]
                cnt += 1
            if cnt > 0:
                palette[stem] = [round(rs / cnt), round(gs / cnt), round(bs / cnt)]
                seen.add(stem)
    out_p = os.path.join(ASSETS_DIR, "maps", "terrain_tile_palette.json")
    with open(out_p, "w", encoding="utf-8") as fh:
        json.dump(palette, fh, sort_keys=True)
    return palette


def extract_standalone_textures(vfs: ex.SavageVFS, specs: list[tuple[str, str]], additive_alpha: bool = False) -> list[str]:
    tex_dir = os.path.join(ASSETS_DIR, "textures")
    os.makedirs(tex_dir, exist_ok=True)
    written: list[str] = []
    for fname, vpath in specs:
        dec = vfs.decode_image(vpath)
        if not dec:
            print(f"  [WARN] Missing {vpath}")
            continue
        w, h, rgba, _ = dec
        if additive_alpha:
            out_rgba = bytearray(rgba)
            for i in range(0, len(out_rgba), 4):
                lum = max(out_rgba[i], out_rgba[i + 1], out_rgba[i + 2])
                out_rgba[i + 3] = min(255, int(lum * 1.35))
            rgba = out_rgba
        out_p = os.path.join(tex_dir, fname)
        with open(out_p, "wb") as fh:
            fh.write(ex.encode_png_rgba(w, h, rgba))
        written.append(f"{fname} ({w}x{h})")
    return written


def extract_extra_models(vfs: ex.SavageVFS) -> dict:
    tex_reg = ex.TextureRegistry(vfs)
    bin_blob = bytearray()
    models_meta: dict[str, dict] = {}
    vm_head_cam_map: dict[str, list[float]] = {}
    vm_bounds_map: dict[str, list[float]] = {}

    def append_aligned(b: bytes) -> tuple[int, int]:
        while len(bin_blob) % 4 != 0:
            bin_blob.append(0)
        off = len(bin_blob)
        bin_blob.extend(b)
        return off, len(b)

    total_tris = 0
    for mkey, spec in EXTRA_MODEL_SPECS.items():
        if vfs.read_file(spec["path"]) is None:
            print(f"  [WARN] Missing model {spec['path']}")
            continue
        is_waterfall = mkey.startswith(("waterfall", "river"))
        is_static = spec.get("kind", "static") == "static"
        split_fx = is_static or spec.get("kind") == "viewmodel"
        if is_waterfall:
            prev_add = tex_reg.additive_luminance_alpha
            tex_reg.additive_luminance_alpha = True
            compiled = ex.compile_game_model(vfs, tex_reg, spec, fx_filter="all")
            tex_reg.additive_luminance_alpha = prev_add
            pack_entries = [(mkey, compiled, True)]
        else:
            compiled = ex.compile_game_model(vfs, tex_reg, spec, fx_filter="solid" if split_fx else "all")
            pack_entries = [(mkey, compiled, False)]
            if split_fx:
                prev_add = tex_reg.additive_luminance_alpha
                tex_reg.additive_luminance_alpha = True
                fx_compiled = ex.compile_game_model(
                    vfs,
                    tex_reg,
                    spec,
                    fx_filter="fx_only",
                    vm_bounds_ref=compiled.get("vmBoundsRef"),
                )
                tex_reg.additive_luminance_alpha = prev_add
                if fx_compiled["positions"] and fx_compiled["indices"]:
                    pack_entries.append((f"{mkey}_fx", fx_compiled, True))

        if compiled.get("vmHeadCam") is not None:
            vm_head_cam_map[mkey] = compiled["vmHeadCam"]
        if compiled.get("vmBoundsRef") is not None:
            vm_bounds_map[mkey] = [round(float(v), 6) for v in compiled["vmBoundsRef"]]

        for out_key, comp, is_add in pack_entries:
            cnv = len(comp["positions"]) // 3
            cni = len(comp["indices"])
            if cnv == 0 or cni == 0:
                continue
            total_tris += cni // 3
            pos_off, _ = append_aligned(struct.pack(f"<{cnv * 3}f", *comp["positions"]))
            nrm_off, _ = append_aligned(struct.pack(f"<{cnv * 3}f", *comp["normals"]))
            col_off, _ = append_aligned(struct.pack(f"<{cnv * 3}f", *comp["colors"]))
            uvm_off, _ = append_aligned(struct.pack(f"<{cnv * 4}f", *comp["uvMats"]))
            bidx_off, _ = append_aligned(bytes(comp["boneIndices"]))
            bwgt_off, _ = append_aligned(bytes(comp["boneWeights"]))
            idx_off, _ = append_aligned(struct.pack(f"<{cni}I", *comp["indices"]))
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
                "rigId": None,
                "buildingRigId": None,
            }

    # Write chunked vertical texture sheets (<= 56 layers = 14336px each, safely under 16384px 2D canvas cap)
    tex_size = ex.TEX_SIZE
    layer_count = len(tex_reg.layers)
    slice_bytes = tex_size * tex_size * 4
    max_per_sheet = 56
    sheets_meta: list[dict] = []
    if layer_count == 0:
        sheet_path = os.path.join(ASSETS_DIR, "textures", "sheet_env_extras_0.png")
        with open(sheet_path, "wb") as fh:
            fh.write(ex.encode_png_rgba(tex_size, tex_size, bytearray(slice_bytes)))
        sheets_meta.append({"url": "/assets/textures/sheet_env_extras_0.png", "layerCount": 1, "width": tex_size, "height": tex_size})
    else:
        chunk_idx = 0
        for start in range(0, layer_count, max_per_sheet):
            chunk = tex_reg.layers[start : start + max_per_sheet]
            cnt = len(chunk)
            sheet_rgba = bytearray(slice_bytes * cnt)
            for j, layer in enumerate(chunk):
                sheet_rgba[j * slice_bytes : (j + 1) * slice_bytes] = layer["rgba256"]
            fname = f"sheet_env_extras_{chunk_idx}.png"
            sheet_path = os.path.join(ASSETS_DIR, "textures", fname)
            with open(sheet_path, "wb") as fh:
                fh.write(ex.encode_png_rgba(tex_size, tex_size * cnt, sheet_rgba))
            sheets_meta.append({
                "url": f"/assets/textures/{fname}",
                "layerCount": cnt,
                "width": tex_size,
                "height": tex_size * cnt,
            })
            chunk_idx += 1

    bin_path = os.path.join(ASSETS_DIR, "env_extras.bin")
    with open(bin_path, "wb") as fh:
        fh.write(bin_blob)

    meta = {
        "version": "drx-extras-v2",
        "binUrl": "/assets/env_extras.bin",
        "texSize": tex_size,
        "textureSheet": sheets_meta[0],
        "textureSheets": sheets_meta,
        "layers": [
            {"index": l["index"], "path": l["path"], "alphaCutout": l["alphaCutout"]}
            for l in tex_reg.layers
        ],
        "models": models_meta,
        "vmHeadCam": vm_head_cam_map,
        "vmBounds": vm_bounds_map,
    }
    meta_path = os.path.join(ASSETS_DIR, "env_extras.json")
    with open(meta_path, "w", encoding="utf-8") as fh:
        json.dump(meta, fh, indent=2)
    print(f"  -> Wrote env_extras.bin ({len(bin_blob) / 1024:.1f} KB, {len(models_meta)} models, {total_tris:,} tris, {layer_count} tex layers)")
    return meta


def extract_extra_jump_anims(vfs: ex.SavageVFS) -> dict:
    """
    Extract official multi-phase jump poses (`jump_mid`, `jump_end`, `jump_mid_left`,
    `jump_mid_right`, `jump_mid_back`) from each combat unit's `.anim` / `.clip` files
    into standalone additive `public/assets/anim_extras.json` + `public/assets/anim_extras.bin`
    without modifying `manifest.json` or `anims.bin`.
    """
    import math
    import posixpath

    man_path = os.path.join(ASSETS_DIR, "manifest.json")
    anims_path = os.path.join(ASSETS_DIR, "anims.bin")
    with open(man_path, "r", encoding="utf-8") as fh:
        manifest = json.load(fh)
    with open(anims_path, "rb") as fh:
        anims_raw = fh.read()

    tex_w = int(manifest["animTexWidth"])
    tex_h = int(manifest["animTexHeight"])
    base_texels = tex_w * tex_h
    cursor_texel = base_texels

    extra_specs = [
        ("jump_mid", ("jump_mid_fwd", "jump_up_mid", "jump_mid")),
        ("jump_end", ("jump_end_fwd", "jump_up_end", "jump_end")),
        ("jump_mid_left", ("jump_mid_left", "jump_mid_fwd", "jump_mid")),
        ("jump_mid_right", ("jump_mid_right", "jump_mid_fwd", "jump_mid")),
        ("jump_mid_back", ("jump_mid_back", "jump_mid_fwd", "jump_mid")),
    ]

    rig_clips_out: dict[str, dict] = {}
    placements: list[tuple[int, list[float]]] = []

    for rig_id, rig_meta in sorted((manifest.get("rigs") or {}).items()):
        spec = ex.MODEL_SPECS.get(rig_id)
        if not spec or spec.get("kind") != "character":
            continue
        jump_clip = (rig_meta.get("clips") or {}).get("jump") or {}
        if int(jump_clip.get("numFrames") or 0) > 2:
            continue

        main_path = spec["path"]
        raw_model = vfs.read_file(main_path)
        if not raw_model:
            continue
        parsed_model = ex.parse_smdl_raw(raw_model)
        bones_full = parsed_model.get("bonesFull") or []
        num_bones = int(rig_meta["numBones"])
        if len(bones_full) != num_bones:
            print(f"  [skip] {rig_id}: bone count mismatch {len(bones_full)} vs {num_bones}")
            continue

        mdir = posixpath.dirname(main_path)
        stem = posixpath.splitext(posixpath.basename(main_path))[0]
        anim_bytes = vfs.read_file(f"{mdir}/{stem}.anim")
        if not anim_bytes:
            continue

        clip_cache: dict[str, dict] = {}

        def resolve_clip(clip_rel: str):
            clean = clip_rel.strip().strip('"').replace("\\", "/")
            for c in (f"{mdir}/{clean}", f"{mdir}/clip/{posixpath.basename(clean)}", clean):
                ck = c.lower()
                if ck in clip_cache:
                    return ck, clip_cache[ck]
                raw = vfs.read_file(c)
                if raw is not None and raw[:4] == b"CLIP":
                    pc = ex.parse_clip_raw(raw)
                    clip_cache[ck] = pc
                    return ck, pc
            return None

        raw_anims: dict[str, dict] = {}
        for raw_line in anim_bytes.decode("latin1", errors="replace").splitlines():
            line = raw_line.split("//", 1)[0].strip()
            if not line:
                continue
            parts = line.split()
            if len(parts) < 3 or parts[0].lower() != "makeanim":
                continue
            aname = parts[1].lower()
            res = resolve_clip(parts[2])
            if res is None:
                continue
            ckey, cdata = res
            total_f = cdata["numFrames"]
            try:
                sf = int(float(parts[3])) if len(parts) > 3 else 0
                nf = int(float(parts[4])) if len(parts) > 4 else 0
                fps = float(parts[5]) if len(parts) > 5 else 30.0
            except ValueError:
                continue
            sf = max(0, min(total_f - 1, sf))
            nf = max(1, total_f - sf) if nf <= 0 else max(1, min(total_f - sf, nf))
            raw_anims[aname] = {"clipKey": ckey, "clip": cdata, "start": sf, "count": nf, "fps": fps if fps > 0 else 30.0}

        idle_src = raw_anims.get("idle")
        if not idle_src:
            continue

        # Recover exact unit_scale & ground_shift_y from anims.bin idle frame 0
        texel_base = int(rig_meta["texelBase"])
        idle_sf = int((rig_meta["clips"].get("idle") or {}).get("startFrame") or 0)
        idle_byte_off = (texel_base + idle_sf * num_bones * 3) * 16
        ref_floats = struct.unpack_from(f"<{num_bones * 12}f", anims_raw, idle_byte_off)
        probe_rows = ex._eval_frame_skin_rows(bones_full, idle_src["clip"]["tracks"], idle_src["start"], 1.0, 0.0)
        # Solve unit_scale from X/Z translation columns (index 3 and 11), ground_shift_y from Y (index 7)
        ratios = []
        for bi in range(num_bones):
            px_t = probe_rows[bi * 12 + 3]
            pz_t = probe_rows[bi * 12 + 11]
            rx_t = ref_floats[bi * 12 + 3]
            rz_t = ref_floats[bi * 12 + 11]
            if abs(px_t) > 0.5:
                ratios.append(rx_t / px_t)
            if abs(pz_t) > 0.5:
                ratios.append(rz_t / pz_t)
        unit_scale = sum(ratios) / len(ratios) if ratios else (0.05 * float(spec.get("scale", 1.0)))
        scaled_rows = ex._eval_frame_skin_rows(bones_full, idle_src["clip"]["tracks"], idle_src["start"], unit_scale, 0.0)
        y_diffs = [ref_floats[bi * 12 + 7] - scaled_rows[bi * 12 + 7] for bi in range(num_bones)]
        ground_shift_y = sum(y_diffs) / len(y_diffs) if y_diffs else 0.0
        verify_rows = ex._eval_frame_skin_rows(bones_full, idle_src["clip"]["tracks"], idle_src["start"], unit_scale, ground_shift_y)
        max_err = max(abs(a - b) for a, b in zip(verify_rows, ref_floats))
        if max_err > 5e-3:
            print(f"  [warn] {rig_id}: idle verification max_err={max_err:.5f} (scale={unit_scale:.5f}, gshift={ground_shift_y:.5f})")

        frame_texels = num_bones * 3
        dedup: dict[tuple[str, int, int], tuple[int, int]] = {}
        clips_map: dict[str, dict] = {}
        for out_name, cands in extra_specs:
            chosen = None
            for cand in cands:
                if cand in raw_anims:
                    chosen = raw_anims[cand]
                    break
            if chosen is None:
                continue
            dkey = (chosen["clipKey"], chosen["start"], chosen["count"])
            if dkey not in dedup:
                start_frame = int(math.ceil((cursor_texel - texel_base) / frame_texels))
                tex_start = texel_base + start_frame * frame_texels
                floats_block: list[float] = []
                for off_f in range(chosen["count"]):
                    cf = chosen["start"] + off_f
                    floats_block.extend(
                        ex._eval_frame_skin_rows(
                            bones_full, chosen["clip"]["tracks"], cf, unit_scale, ground_shift_y
                        )
                    )
                placements.append((tex_start, floats_block))
                cursor_texel = tex_start + chosen["count"] * frame_texels
                dedup[dkey] = (start_frame, chosen["count"])
            sf_baked, nf_baked = dedup[dkey]
            clips_map[out_name] = {
                "startFrame": sf_baked,
                "numFrames": nf_baked,
                "fps": round(float(chosen["fps"]), 3),
                "loop": False,
            }
        if clips_map:
            rig_clips_out[rig_id] = clips_map
            print(f"  [anim_extras] {rig_id:12s}: scale={unit_scale:.5f} gshift={ground_shift_y:+.4f} err={max_err:.1e} clips={list(clips_map.keys())}")

    # Extract authentic 1P viewmodel skeletal .clip animations (bow.clip, crossbow.clip, coilrifle.clip, strata_staff.clip, etc.)
    # Conjugated 1:1 into viewmodel camera space via T_vm * M_skin * T_vm^-1 so bind pose = exact identity!
    vm_rigs_out: dict[str, dict] = {}
    ext_json_p = os.path.join(ASSETS_DIR, "env_extras.json")
    ext_vm_bounds = {}
    if os.path.isfile(ext_json_p):
        try:
            ext_vm_bounds = json.load(open(ext_json_p, "r", encoding="utf-8")).get("vmBounds") or {}
        except Exception:
            ext_vm_bounds = {}

    vm_clip_specs = [
        ("vm_bow_1p", "models/human/weapons/ranged/bow.model", "models/human/weapons/ranged/bow.clip", {
            "idle": (62, 20, 15.0, True),
            "spinup": (0, 6, 20.0, False),
            "charge": (7, 30, 20.0, False),
            "fire": (38, 23, 24.0, False),
        }),
        ("vm_crossbow_1p", "models/human/weapons/ranged/crossbow.model", "models/human/weapons/ranged/crossbow.clip", {
            "idle": (0, 1, 15.0, True),
            "fire": (0, 14, 24.0, False),
        }),
        ("vm_coilrifle_1p", "models/human/weapons/ranged/coilrifle.model", "models/human/weapons/ranged/coilrifle.clip", {
            "idle": (51, 1, 15.0, True),
            "fire": (0, 50, 28.0, False),
        }),
        ("vm_strata_1p", "models/beast/weapons/ranged/strata_staff.model", "models/beast/weapons/ranged/strata_staff.clip", {
            "idle": (122, 78, 30.0, True),
            "spinup": (0, 40, 25.0, False),
            "charge": (41, 47, 25.0, False),
            "fire": (88, 32, 28.0, False),
        }),
        ("vm_strata2_1p", "models/beast/weapons/ranged/strata_staff2.model", "models/beast/weapons/ranged/strata_staff.clip", {
            "idle": (122, 78, 30.0, True),
            "spinup": (0, 40, 25.0, False),
            "charge": (41, 47, 25.0, False),
            "fire": (88, 32, 28.0, False),
        }),
        ("vm_fluxgun_1p", "models/human/weapons/ranged/fluxgun.model", "models/human/weapons/ranged/fluxgun.clip", {
            "idle": (0, 1, 15.0, True),
            "fire": (0, 25, 24.0, False),
        }),
        ("vm_pulsegun_1p", "models/human/weapons/ranged/pulsegun.model", "models/human/weapons/ranged/pulsegun.clip", {
            "idle": (0, 1, 15.0, True),
            "fire": (0, 61, 28.0, False),
        }),
    ]

    def _conjugate_vm_skin_rows(skin_rows: list[float], cx: float, cy: float, cz: float, span: float) -> list[float]:
        k = 0.72 / max(span, 1e-4)
        tx = 0.24 + k * cx
        ty = -0.23 - k * cy
        tz = -0.52 + k * cz
        out: list[float] = []
        for off in range(0, len(skin_rows), 12):
            r00, r01, r02, p0 = skin_rows[off : off + 4]
            r10, r11, r12, p1 = skin_rows[off + 4 : off + 8]
            r20, r21, r22, p2 = skin_rows[off + 8 : off + 12]
            # R' = D R D^-1 with D = diag(-k, +k, -k)
            nr00, nr01, nr02 = r00, -r01, r02
            nr10, nr11, nr12 = -r10, r11, -r12
            nr20, nr21, nr22 = r20, -r21, r22
            np0 = -k * p0 + tx - (nr00 * tx + nr01 * ty + nr02 * tz)
            np1 = k * p1 + ty - (nr10 * tx + nr11 * ty + nr12 * tz)
            np2 = -k * p2 + tz - (nr20 * tx + nr21 * ty + nr22 * tz)
            out.extend((nr00, nr01, nr02, np0, nr10, nr11, nr12, np1, nr20, nr21, nr22, np2))
        return out

    for vm_key, mpath, cpath, clip_defs in vm_clip_specs:
        bref = ext_vm_bounds.get(vm_key)
        raw_m = vfs.read_file(mpath)
        raw_c = vfs.read_file(cpath)
        if not bref or not raw_m or not raw_c or raw_c[:4] != b"CLIP":
            continue
        pm = ex.parse_smdl_raw(raw_m)
        pc = ex.parse_clip_raw(raw_c)
        bones_full = pm.get("bonesFull") or []
        nb = len(bones_full)
        if nb == 0 or pc["numFrames"] <= 0:
            continue
        cx, cy, cz, span = bref
        unit_scale = ex.SMDL_TO_METERS
        frame_texels = nb * 3
        rig_texel_base = cursor_texel
        frame_cursor = 0
        clips_meta: dict[str, dict] = {}
        for cname, (sf, nf, fps, is_loop) in clip_defs.items():
            sf_c = max(0, min(pc["numFrames"] - 1, sf))
            nf_c = max(1, min(pc["numFrames"] - sf_c, nf))
            floats_block: list[float] = []
            for fi in range(nf_c):
                raw_rows = ex._eval_frame_skin_rows(bones_full, pc["tracks"], sf_c + fi, unit_scale, 0.0)
                floats_block.extend(_conjugate_vm_skin_rows(raw_rows, cx, cy, cz, span))
            placements.append((cursor_texel, floats_block))
            clips_meta[cname] = {
                "startFrame": frame_cursor,
                "numFrames": nf_c,
                "fps": fps,
                "loop": is_loop,
            }
            cursor_texel += nf_c * frame_texels
            frame_cursor += nf_c
        vm_rigs_out[vm_key] = {
            "numBones": nb,
            "texelBase": rig_texel_base,
            "clips": clips_meta,
        }
        print(f"  [vm_rigs] {vm_key:16s}: bones={nb:2d} frames={frame_cursor:3d} clips={list(clips_meta.keys())}")

    extra_texels_needed = max(0, cursor_texel - base_texels)
    extra_rows = int(math.ceil(extra_texels_needed / tex_w)) if extra_texels_needed > 0 else 0
    buf = [0.0] * (extra_rows * tex_w * 4)
    for tex_start, floats_block in placements:
        f_off = (tex_start - base_texels) * 4
        buf[f_off : f_off + len(floats_block)] = floats_block

    bin_bytes = struct.pack(f"<{len(buf)}f", *buf) if buf else b""
    bin_path = os.path.join(ASSETS_DIR, "anim_extras.bin")
    with open(bin_path, "wb") as fh:
        fh.write(bin_bytes)

    meta = {
        "version": "drx-anim-extras-v2",
        "binUrl": "/assets/anim_extras.bin",
        "animTexWidth": tex_w,
        "baseAnimTexHeight": tex_h,
        "extraRows": extra_rows,
        "rigClips": rig_clips_out,
        "vmRigs": vm_rigs_out,
    }
    meta_path = os.path.join(ASSETS_DIR, "anim_extras.json")
    with open(meta_path, "w", encoding="utf-8") as fh:
        json.dump(meta, fh, indent=2)
    print(f"  -> Wrote anim_extras.bin ({len(bin_bytes) / 1024:.1f} KB, +{extra_rows} rows, {len(rig_clips_out)} rigs)")
    return meta


def main() -> None:
    force = "--force" in sys.argv
    anims_only = "--anims-only" in sys.argv
    args = [a for a in sys.argv[1:] if a not in ("--force", "--anims-only")]
    zip_path = args[0] if args else ex.DEFAULT_ZIP
    print(f"[extract_drx_extras] Mounting {zip_path}...")
    vfs = ex.SavageVFS(zip_path)

    if anims_only:
        print("[1/1] Extracting official jump_mid/jump_end animation clips...")
        extract_extra_jump_anims(vfs)
        print("DONE!")
        return

    pal_p = os.path.join(ASSETS_DIR, "maps", "terrain_tile_palette.json")
    if not force and os.path.isfile(pal_p) and os.path.getsize(pal_p) > 1000:
        print(f"[1/5] Reusing existing {pal_p} (pass --force to rebuild)")
    else:
        pal = extract_terrain_palette(vfs)
        print(f"[1/5] Extracted {len(pal)} official terrain tile RGBs -> {pal_p}")

    skies = extract_standalone_textures(vfs, SKY_SPECS, additive_alpha=False)
    print(f"[2/5] Extracted {len(skies)} official skybox textures: {', '.join(skies)}")

    fxs = extract_standalone_textures(vfs, STRATA_FX_SPECS, additive_alpha=True)
    print(f"[3/6] Extracted {len(fxs)} official Strata FX textures: {', '.join(fxs)}")

    icons = extract_extra_icons(vfs)
    print(f"[4/6] Extracted {len(icons)} official HUD/weapon icons: {', '.join(icons)}")

    print("[5/6] Extracting missing official props + true 1P viewmodels...")
    extract_extra_models(vfs)

    print("[6/6] Extracting official jump_mid/jump_end animation clips...")
    extract_extra_jump_anims(vfs)
    print("DONE!")


if __name__ == "__main__":
    main()
