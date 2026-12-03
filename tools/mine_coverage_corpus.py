#!/usr/bin/env python3
"""Mine all 43 paired official .demo + .mp4 recordings in clean_training_manifest.json
to index every Unit, Weapon, Item/Deployable, Projectile, and Tech Building with timestamps.

Outputs:
  - training_data/corpus_coverage_index.json
  - training_data/items_tech_checkpoints.json  (auto-curated --suite items_tech candidates)
"""

from __future__ import annotations

import concurrent.futures
import json
import math
import os
import sys
import time
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

TRAINING_DIR = ROOT / "training_data"
MANIFEST_PATH = TRAINING_DIR / "clean_training_manifest.json"
ASSETS_PARAMS = ROOT / "public" / "assets" / "params.json"


def _in_fov_score(pov: dict[str, Any], ex: float, ez: float, max_dist: float) -> tuple[float, float]:
    """Return (dist, visibility_score) where score > 0 means in front of camera within max_dist."""
    px = float(pov.get("x", 0.0))
    pz = float(pov.get("z", 0.0))
    dx = ex - px
    dz = ez - pz
    dist = math.hypot(dx, dz)
    if dist > max_dist or dist < 0.05:
        return dist, 0.0
    yaw = float(pov.get("yaw", 0.0))
    # Forward vector in our world space: sin(yaw), cos(yaw) or -sin(yaw), -cos(yaw)
    # Check dot against standard DRX camera forward (-sin(yaw), cos(yaw)) and fallback magnitude
    fx = -math.sin(yaw)
    fz = math.cos(yaw)
    dot = (dx * fx + dz * fz) / dist
    if dot < 0.25:
        # Also tolerate close proximity (< 8m) even at oblique angles
        if dist > 8.0:
            return dist, 0.0
        return dist, max(0.1, (8.0 - dist) / 8.0) * 0.4
    return dist, dot * max(0.1, 1.0 - dist / max_dist)


def _scan_one_demo(sample: dict[str, Any]) -> dict[str, Any]:
    import demo_replay
    import server

    sid = sample["id"]
    demo_path = Path(sample["demo_file"])
    mp4_path = Path(sample.get("video_audio_file_local", ""))
    if not demo_path.exists():
        return {"id": sid, "error": "missing_demo"}

    t0 = time.time()
    dec = demo_replay.decode_native_demo(demo_path, server.SilverbackNetDecoder)
    timeline = dec.get("timeline") or []
    duration = float(dec.get("duration") or 0.0)
    world_map = str(dec.get("map") or sample.get("map") or "")

    # Track per-object hits & best visual candidates inside this demo
    # obj_name -> {"hits": int, "modes": set, "best": list[(score, entry_dict)]}
    obj_hits: dict[str, dict[str, Any]] = {}

    def record(name: str, mode: str, t: float, score: float, meta: dict[str, Any]) -> None:
        if not name:
            return
        rec = obj_hits.get(name)
        if rec is None:
            rec = {"hits": 0, "modes": set(), "best": []}
            obj_hits[name] = rec
        rec["hits"] += 1
        rec["modes"].add(mode)
        # Keep top 3 well-separated (>= 10s apart) visual candidates per demo
        if score <= 0.0 or t < 8.0 or (duration > 20.0 and t > duration - 5.0):
            return
        best = rec["best"]
        for i, (bs, be) in enumerate(best):
            if abs(be["t"] - t) < 10.0:
                if score > bs:
                    best[i] = (score, {"demo": demo_path.name, "sample_id": sid, "map": world_map, "t": round(t, 2), "mode": mode, "score": round(score, 3), **meta})
                return
        best.append((score, {"demo": demo_path.name, "sample_id": sid, "map": world_map, "t": round(t, 2), "mode": mode, "score": round(score, 3), **meta}))
        best.sort(key=lambda x: -x[0])
        if len(best) > 3:
            best.pop()

    last_sample_t = -999.0
    prev_wep = ""
    prev_dep_cnt = 0
    prev_proj_cnt = 0

    for fr in timeline:
        t = float(fr.get("t", 0.0))
        pov = fr.get("pov")
        if not pov or int(pov.get("status", 0) or 0) != 4:
            continue
        if "x" not in pov or "z" not in pov:
            continue

        cur_wep = str(pov.get("weaponName") or "")
        deps = fr.get("deployables") or []
        projs = fr.get("projectiles") or []

        # Sample at ~2 Hz OR immediately on weapon/deployable/projectile transitions
        interesting = (cur_wep != prev_wep) or (len(deps) != prev_dep_cnt) or (len(projs) != prev_proj_cnt)
        if not interesting and (t - last_sample_t) < 0.5:
            continue
        last_sample_t = t
        prev_wep = cur_wep
        prev_dep_cnt = len(deps)
        prev_proj_cnt = len(projs)

        fp = bool(pov.get("fp"))
        pov_unit = str(pov.get("typeName") or "")
        inv = pov.get("inventory") or []

        # 1. POV unit
        if pov_unit:
            record(pov_unit, "pov_unit_3p" if not fp else "pov_unit_1p", t, 1.2 if not fp else 0.7, {"fp": fp, "weapon": cur_wep})

        # 2. Active POV weapon / item
        if cur_wep:
            record(cur_wep, "pov_active_1p" if fp else "pov_active_3p", t, 1.5 if fp else 1.1, {"fp": fp, "unit": pov_unit})

        # 3. POV inventory slots (catches items held in slots 2..4 even before selected)
        for it in inv:
            iname = str(it.get("name") or "")
            if iname:
                is_active = (iname == cur_wep)
                ammo = int(it.get("ammo", -1))
                sc = (1.8 if is_active else 0.55) + (0.2 if ammo > 0 else 0.0)
                record(iname, "pov_inv_active" if is_active else "pov_inv_slot", t, sc, {"fp": fp, "slot": it.get("slot"), "ammo": ammo, "unit": pov_unit})

        # 4. Deployed items / wards / mines / beacons on map near POV
        for d in deps:
            dname = str(d.get("typeName") or "")
            if not dname:
                continue
            dist, vis = _in_fov_score(pov, float(d.get("x", 0.0)), float(d.get("z", 0.0)), 28.0)
            if vis > 0.0:
                record(dname, "deployed_visible", t, 2.2 + vis, {"fp": fp, "dist": round(dist, 1), "unit": pov_unit})
            else:
                record(dname, "deployed_world", t, 0.0, {})

        # 5. In-flight projectiles (Immobilizer, Disruptor, Snare, Rockets, Fireballs, etc.)
        for p in projs:
            pname = str(p.get("typeName") or "")
            if not pname:
                continue
            dist, vis = _in_fov_score(pov, float(p.get("x", 0.0)), float(p.get("z", 0.0)), 32.0)
            if vis > 0.0:
                record(pname, "projectile_visible", t, 2.0 + vis, {"fp": fp, "dist": round(dist, 1), "unit": pov_unit})
            else:
                record(pname, "projectile_world", t, 0.0, {})

        # 6. Nearby other players (units & weapons visible in 3P)
        for pl in (fr.get("players") or []):
            if pl.get("client_num") == dec.get("clientNum"):
                continue
            pname = str(pl.get("typeName") or "")
            if not pname:
                continue
            dist, vis = _in_fov_score(pov, float(pl.get("x", 0.0)), float(pl.get("z", 0.0)), 26.0)
            if vis > 0.25:
                record(pname, "other_unit_visible", t, 0.9 + vis, {"fp": fp, "dist": round(dist, 1)})

        # 7. Nearby buildings (tech-tree buildings visible)
        for b in (fr.get("buildings") or []):
            bname = str(b.get("typeName") or "")
            if not bname:
                continue
            dist, vis = _in_fov_score(pov, float(b.get("x", 0.0)), float(b.get("z", 0.0)), 42.0)
            if vis > 0.3:
                record(bname, "building_visible", t, 0.8 + vis, {"fp": fp, "dist": round(dist, 1)})
            else:
                record(bname, "building_world", t, 0.0, {})

        # 8. Non-player world entities (workers: human_worker/beast_worker & wilderness NPCs: npc_monkit, npc_oschore, etc.)
        for ent in (fr.get("entities") or []):
            ename = str(ent.get("typeName") or "")
            if not ename:
                continue
            dist, vis = _in_fov_score(pov, float(ent.get("x", 0.0)), float(ent.get("z", 0.0)), 32.0)
            if vis > 0.25:
                record(ename, "entity_visible", t, 0.85 + vis, {"fp": fp, "dist": round(dist, 1)})
            else:
                record(ename, "entity_world", t, 0.0, {})

    # Convert sets to lists for JSON serialization
    compact = {}
    for k, v in obj_hits.items():
        compact[k] = {
            "hits": v["hits"],
            "modes": sorted(v["modes"]),
            "best": [b[1] for b in v["best"]],
        }
    return {
        "id": sid,
        "demo": demo_path.name,
        "map": world_map,
        "duration": duration,
        "has_mp4": mp4_path.exists(),
        "elapsed": round(time.time() - t0, 2),
        "objects": compact,
    }


def curate_items_tech(agg: dict[str, Any]) -> list[dict[str, Any]]:
    # Auto-curate --suite items_tech checkpoints prioritizing:
    # 1) Tactical items (Immobilizer, Landmine, Motion Sensor, Fire Ward, Snare, Disruptor, Relocater, Demo Pack, Medkit)
    # 2) Late-game T2/T3 units & weapons (Legionnaire, Predator, Behemoth, Ballista, Catapult, Summoner, Stalker)
    # 3) Tech buildings (Magnetic/Electric/Chemical Factory, Nexus, Shrines, Stronghold3)
    # Prefer crisp <= 18MB demos so suite evaluation runs fast (< 30s) while preserving visual quality.
    priority_targets = [
        "human_imobilizer", "human_landmine", "human_motion_sensor",
        "beast_fire_trap", "beast_snare", "human_disruptor",
        "human_relocater", "human_demo_pack", "human_medkit",
        "beast_camouflage", "beast_immolate", "beast_protect",
        "beast_tracking_sense", "beast_mana_stone", "beast_stamina_boost",
        "human_legionnaire", "human_ballista", "human_catapult",
        "beast_predator", "beast_behemoth", "beast_summoner",
        "human_launcher", "human_scattergun", "human_discharger",
        "beast_fire2", "beast_entropy2", "beast_strata3",
        "human_magnetic_factory", "human_electric_factory", "human_chemical_factory",
        "beast_fire_shrine", "beast_entropy_shrine", "beast_nexus",
    ]
    demos_dir = ROOT / "demos"
    curated = []
    used_demo_t: list[tuple[str, float]] = []
    for target in priority_targets:
        g = agg.get(target)
        if not g or not g.get("top_candidates"):
            continue
        def _rank_key(c: dict[str, Any]) -> float:
            dp = demos_dir / c["demo"]
            mb = (dp.stat().st_size / (1024 * 1024)) if dp.exists() else 20.0
            # Penalize huge >18MB demos so runtime stays snappy when crisp smaller demos exist
            size_pen = 0.018 * mb + (0.6 if mb > 20.0 else 0.0)
            return float(c["score"]) - size_pen
        ranked = sorted(g["top_candidates"], key=_rank_key, reverse=True)
        chosen = None
        for cand in ranked:
            if any(d == cand["demo"] and abs(ts - cand["t"]) < 5.0 for d, ts in used_demo_t):
                continue
            chosen = cand
            break
        if chosen is None:
            chosen = ranked[0]
        used_demo_t.append((chosen["demo"], chosen["t"]))
        curated.append({
            "id": f"cov_{target}",
            "target_object": target,
            "objclass": g["objclass"],
            "race": g["race"],
            "demo": chosen["demo"],
            "map": chosen["map"],
            "t": chosen["t"],
            "mode": chosen["mode"],
            "score": chosen["score"],
            "desc": f"Coverage [{target}] ({chosen['mode']}) on {chosen['map']} @ {chosen['t']}s",
        })
    return curated


def main() -> int:
    idx_path = TRAINING_DIR / "corpus_coverage_index.json"
    ckpt_path = TRAINING_DIR / "items_tech_checkpoints.json"
    if "--curate-only" in sys.argv and idx_path.exists():
        agg = json.loads(idx_path.read_text()).get("objects", {})
        curated = curate_items_tech(agg)
        ckpt_path.write_text(json.dumps({"checkpoints": curated}, indent=2))
        print(f"Re-curated {len(curated)} fast items_tech checkpoints -> {ckpt_path}")
        for c in curated[:10]:
            print(f"  {c['id']:28s} -> {c['demo']:36s} @ {c['t']:7.2f}s ({c['mode']})")
        return 0

    t0 = time.time()
    manifest = json.loads(MANIFEST_PATH.read_text())
    samples = manifest.get("samples", [])
    params = json.loads(ASSETS_PARAMS.read_text())
    obj_defs = params.get("objects", {})

    print(f"Mining {len(samples)} paired official .demo + .mp4 matches...", flush=True)
    results = []
    with concurrent.futures.ProcessPoolExecutor(max_workers=min(6, os.cpu_count() or 4)) as ex:
        futs = [ex.submit(_scan_one_demo, s) for s in samples]
        for f in concurrent.futures.as_completed(futs):
            r = f.result()
            results.append(r)
            if "error" in r:
                print(f"  [WARN] {r['id']}: {r['error']}", flush=True)
            else:
                print(f"  [OK] {r['demo']} ({r['map']}, {r['duration']:.0f}s) -> {len(r['objects'])} unique objects ({r['elapsed']}s)", flush=True)

    # Aggregate global inverted index
    agg: dict[str, dict[str, Any]] = {}
    for r in results:
        if "error" in r or not r.get("has_mp4"):
            continue
        for oname, info in r["objects"].items():
            g = agg.setdefault(oname, {
                "objclass": obj_defs.get(oname, {}).get("objclass", "unknown"),
                "race": obj_defs.get(oname, {}).get("race", "unknown"),
                "total_hits": 0,
                "demo_count": 0,
                "modes": set(),
                "top_candidates": [],
            })
            g["total_hits"] += info["hits"]
            g["demo_count"] += 1
            g["modes"].update(info["modes"])
            g["top_candidates"].extend(info["best"])

    for oname, g in agg.items():
        g["modes"] = sorted(g["modes"])
        g["top_candidates"].sort(key=lambda x: -x["score"])
        # Deduplicate to at most 2 per demo, max 8 overall
        picked = []
        per_demo: dict[str, int] = {}
        for c in g["top_candidates"]:
            d = c["demo"]
            if per_demo.get(d, 0) >= 2:
                continue
            per_demo[d] = per_demo.get(d, 0) + 1
            picked.append(c)
            if len(picked) >= 8:
                break
        g["top_candidates"] = picked

    out_idx = {
        "demos_scanned": len([r for r in results if "error" not in r]),
        "unique_objects_found": len(agg),
        "elapsed_sec": round(time.time() - t0, 2),
        "objects": dict(sorted(agg.items())),
    }
    idx_path = TRAINING_DIR / "corpus_coverage_index.json"
    idx_path.write_text(json.dumps(out_idx, indent=2))

    curated = curate_items_tech(agg)
    ckpt_path.write_text(json.dumps({"checkpoints": curated}, indent=2))

    print(f"\nDone in {time.time() - t0:.1f}s -> {len(agg)} unique official objects found across {out_idx['demos_scanned']} demos!")
    print(f"Auto-curated {len(curated)} items_tech checkpoints -> {ckpt_path}")

    # Print item-specific findings immediately
    print("\n=== TACTICAL ITEMS FOUND IN 43 OFFICIAL DEMOS ===")
    for k, g in sorted(agg.items()):
        if g["objclass"] == "item" and g["race"] in ("human", "beast"):
            top = g["top_candidates"][0] if g["top_candidates"] else None
            top_s = f"{top['demo']} @ {top['t']}s ({top['mode']})" if top else "world-only"
            print(f"  {k:28s} | demos={g['demo_count']:2d} | hits={g['total_hits']:5d} | best={top_s}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
