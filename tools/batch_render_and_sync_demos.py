#!/usr/bin/env python3
"""Batch-render all unrendered Savage DRX .demo files on Cloudtop and sync .mp4 + telemetry locally.

For every demos/*.demo missing a local training_data/videos_audio/<stem>.mp4:
  1. Ensures its .s2z map and .demo file are uploaded to Cloudtop.
  2. Runs parallel silverback.bin + Xvfb + PipeWire + ffmpeg renders on Cloudtop
     (longest-job-first across N displays with LP_NUM_THREADS=6).
  3. Immediately downloads each finished .mp4 to local training_data/videos_audio/.
  4. Generates training_data/telemetry/<stem>.telemetry.json if missing.
  5. Atomically updates videos_audio_manifest.json, clean_training_manifest.json
     (for clean renders), and live_recorded_demos.json.
"""

from __future__ import annotations

import argparse
import datetime
import json
import os
import queue
import re
import subprocess
import sys
import threading
import time
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import demo_replay  # noqa: E402
import server  # noqa: E402

DEMOS_DIR = ROOT / "demos"
VA_DIR = ROOT / "training_data" / "videos_audio"
TEL_DIR = ROOT / "training_data" / "telemetry"
VA_MANIFEST = ROOT / "training_data" / "videos_audio_manifest.json"
CLEAN_MANIFEST = ROOT / "training_data" / "clean_training_manifest.json"
LIVE_MANIFEST = ROOT / "training_data" / "live_recorded_demos.json"

REMOTE_HOST = "xrasschaert.c.googlers.com"
REMOTE_CLIENT_DIR = "~/savage-drx-render/client/savage-drx-client_2025.01.28-2"
REMOTE_VID_DIR = "~/savage-drx-render/dataset/videos_audio"
REMOTE_SCRIPT = "~/savage-drx-render/render_one_audio_v3.sh"

_MANIFEST_LOCK = threading.Lock()


def _ts() -> str:
    return datetime.datetime.now().strftime("%H:%M:%S")


def _ssh(cmd: str, timeout: int = 1800) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["ssh", "-o", "BatchMode=yes", "-o", "ServerAliveInterval=30", REMOTE_HOST, cmd],
        text=True,
        capture_output=True,
        timeout=timeout,
    )


def _scp_to(local_paths: list[Path], remote_dir: str, timeout: int = 300) -> None:
    if not local_paths:
        return
    # Batch in chunks of 12 files
    for i in range(0, len(local_paths), 12):
        batch = [str(p) for p in local_paths[i : i + 12]]
        subprocess.run(
            ["scp", "-o", "BatchMode=yes", "-q", *batch, f"{REMOTE_HOST}:{remote_dir}/"],
            check=True,
            timeout=timeout,
        )


def _scp_from(remote_path: str, local_path: Path, timeout: int = 300) -> None:
    tmp = local_path.with_suffix(".mp4.part")
    subprocess.run(
        ["scp", "-o", "BatchMode=yes", "-q", f"{REMOTE_HOST}:{remote_path}", str(tmp)],
        check=True,
        timeout=timeout,
    )
    os.replace(tmp, local_path)


def _install_remote_render_v3() -> None:
    """Create render_one_audio_v3.sh on Cloudtop with configurable LP_NUM_THREADS (arg 4, default 6)."""
    cmd = r"""
sed 's/^export LP_NUM_THREADS=10$/export LP_NUM_THREADS="${4:-6}"/' ~/savage-drx-render/render_one_audio_v2.sh > ~/savage-drx-render/render_one_audio_v3.sh
chmod +x ~/savage-drx-render/render_one_audio_v3.sh
grep LP_NUM_THREADS ~/savage-drx-render/render_one_audio_v3.sh
"""
    r = _ssh(cmd, timeout=30)
    if r.returncode != 0:
        raise RuntimeError(f"Failed to install render_one_audio_v3.sh: {r.stderr}")
    print(f"[{_ts()}] Installed remote render_one_audio_v3.sh ({r.stdout.strip()})", flush=True)


def _parse_mean_db(stdout: str) -> float:
    m = re.search(r"(-?\d+(?:\.\d+)?)\s*dB", stdout)
    if m:
        try:
            return float(m.group(1))
        except ValueError:
            pass
    return -30.0


def _ensure_telemetry_and_manifests(
    demo_path: Path,
    mp4_path: Path,
    rec_dur: int,
    mean_db: float,
    meta_hint: dict[str, Any],
) -> dict[str, Any]:
    stem = demo_path.stem
    tel_path = TEL_DIR / f"{stem}.telemetry.json"
    TEL_DIR.mkdir(parents=True, exist_ok=True)

    dec_dur = float(meta_hint.get("decodedDurationSec") or meta_hint.get("durationSec") or rec_dur)
    tframes = int(meta_hint.get("decodedFrames") or 0)
    map_name = str(meta_hint.get("map") or "")
    engine = "Silverback64 DRX"
    server_name = str(meta_hint.get("serverName") or "")
    schema: dict[str, Any] = dict(meta_hint.get("schema") or {"xrMode": True, "hasPs2": True, "hasObj2": True})

    if not tel_path.is_file() or tel_path.stat().st_size < 100:
        dec = demo_replay.decode_native_demo(demo_path, server.SilverbackNetDecoder)
        dec_dur = round(float(dec.get("duration") or dec_dur), 2)
        tframes = int(dec.get("totalFrames") or 0)
        map_name = str(dec.get("map") or map_name)
        engine = str(dec.get("engine") or engine)
        raw_sn = str(dec.get("serverName") or server_name)
        server_name = "Community's Kingdom" if "kingdom" in raw_sn.lower() else demo_replay.strip_sb_colors(raw_sn)
        schema = dict(dec.get("schema") or schema)
        tel_obj = {
            "filename": dec.get("filename", demo_path.name),
            "engine": engine,
            "map": map_name,
            "mapUrl": dec.get("mapUrl", ""),
            "serverName": server_name,
            "clientNum": dec.get("clientNum", 0),
            "schema": schema,
            "duration": dec_dur,
            "totalFrames": tframes,
            "deathTimestamps": dec.get("deathTimestamps", []),
            "timeline": dec.get("timeline", []),
        }
        raw_tel = json.dumps(tel_obj, separators=(",", ":")).encode("utf-8")
        tmp_tel = tel_path.with_suffix(".telemetry.json.tmp")
        tmp_tel.write_bytes(raw_tel)
        os.replace(tmp_tel, tel_path)
    tel_bytes = tel_path.stat().st_size

    vbytes = mp4_path.stat().st_size
    vkbps = round((vbytes * 8.0) / max(1.0, float(rec_dur)) / 1000.0, 1)

    flags: list[str] = []
    if mean_db < -45.0:
        flags.append("low_audio")
    if vkbps < 250.0:
        flags.append("low_bitrate")
    if rec_dur < 5:
        flags.append("too_short")
    is_clean = len(flags) == 0

    entry: dict[str, Any] = {
        "id": stem,
        "demo_file": str(demo_path),
        "video_audio_file_local": str(mp4_path),
        "video_audio_file_glinux": f"~/savage-drx-render/dataset/videos_audio/{stem}.mp4",
        "telemetry_file": str(tel_path),
        "video_bytes": vbytes,
        "video_kbps": vkbps,
        "audio_mean_db": mean_db,
        "rec_duration_sec": rec_dur,
        "demo_duration_sec": round(dec_dur, 2),
        "engine": engine,
        "map": map_name,
        "server_name": server_name or "Community's Kingdom",
        "has_telemetry": True,
        "telemetry_bytes": tel_bytes,
        "telemetry_frames": tframes,
        "telemetry_duration_sec": round(dec_dur, 2),
        "schema": schema,
        "quality_status": "clean" if is_clean else "flagged",
        "quality_flags": flags,
    }
    if stem.startswith("live_"):
        entry["recording_mode"] = "spectator_chase"

    with _MANIFEST_LOCK:
        for mf_path, clean_only in ((VA_MANIFEST, False), (CLEAN_MANIFEST, True)):
            if clean_only and not is_clean:
                continue
            if not mf_path.is_file():
                continue
            doc = json.loads(mf_path.read_text(encoding="utf-8"))
            samples = [s for s in doc.get("samples", []) if s.get("id") != stem]
            samples.append(entry)
            doc["samples"] = samples
            doc["total_samples"] = len(samples)
            if "clean_samples" in doc:
                doc["clean_samples"] = sum(1 for s in samples if s.get("quality_status") == "clean")
            if "flagged_samples" in doc:
                doc["flagged_samples"] = sum(1 for s in samples if s.get("quality_status") != "clean")
            doc["total_size_bytes"] = sum(int(s.get("video_bytes") or 0) for s in samples)
            if "clean_size_bytes" in doc:
                doc["clean_size_bytes"] = sum(
                    int(s.get("video_bytes") or 0) for s in samples if s.get("quality_status") == "clean"
                )
            if "total_duration_sec" in doc:
                doc["total_duration_sec"] = round(sum(float(s.get("rec_duration_sec") or 0.0) for s in samples), 1)
            if "clean_duration_sec" in doc:
                doc["clean_duration_sec"] = round(
                    sum(float(s.get("rec_duration_sec") or 0.0) for s in samples if s.get("quality_status") == "clean"),
                    1,
                )
            tmp = mf_path.with_suffix(".json.tmp")
            tmp.write_text(json.dumps(doc, indent=2) + "\n", encoding="utf-8")
            os.replace(tmp, mf_path)

        if stem.startswith("live_") and LIVE_MANIFEST.is_file():
            ldoc = json.loads(LIVE_MANIFEST.read_text(encoding="utf-8"))
            for item in ldoc.get("demos", []):
                if Path(item.get("filename", "")).stem == stem:
                    item["videoPath"] = str(mp4_path)
                    item["videoBytes"] = vbytes
                    item["videoKbps"] = vkbps
                    item["audioMeanDb"] = mean_db
                    item["inCleanTrainingManifest"] = is_clean
            tmp_l = LIVE_MANIFEST.with_suffix(".json.tmp")
            tmp_l.write_text(json.dumps(ldoc, indent=2) + "\n", encoding="utf-8")
            os.replace(tmp_l, LIVE_MANIFEST)

    return entry


def main() -> int:
    parser = argparse.ArgumentParser(description="Batch-render all missing Savage DRX demo videos on Cloudtop and download locally")
    parser.add_argument("--workers", type=int, default=4, help="Parallel Cloudtop render workers (default: 4)")
    parser.add_argument("--lp-threads", type=int, default=6, help="Mesa llvmpipe threads per worker (default: 6)")
    parser.add_argument("--only-live", action="store_true", help="Only render live_*.demo files")
    args = parser.parse_args()

    VA_DIR.mkdir(parents=True, exist_ok=True)
    TEL_DIR.mkdir(parents=True, exist_ok=True)

    # Build lookup from live_recorded_demos.json
    live_meta: dict[str, dict[str, Any]] = {}
    if LIVE_MANIFEST.is_file():
        ldoc = json.loads(LIVE_MANIFEST.read_text(encoding="utf-8"))
        for d in ldoc.get("demos", []):
            live_meta[str(d.get("filename") or "")] = d

    # Discover all .demo files missing local .mp4
    jobs: list[dict[str, Any]] = []
    for p in sorted(DEMOS_DIR.glob("*.demo")):
        if args.only_live and not p.name.startswith("live_"):
            continue
        mp4 = VA_DIR / f"{p.stem}.mp4"
        if mp4.is_file() and mp4.stat().st_size >= 50000:
            continue
        meta = live_meta.get(p.name, {})
        dur = float(meta.get("decodedDurationSec") or meta.get("durationSec") or 0.0)
        mp = str(meta.get("map") or "")
        if dur <= 0.0 or not mp:
            try:
                dec = demo_replay.decode_native_demo(p, server.SilverbackNetDecoder)
                dur = float(dec.get("duration") or 60.0)
                mp = str(dec.get("map") or "")
                meta = {
                    **meta,
                    "decodedDurationSec": dur,
                    "decodedFrames": int(dec.get("totalFrames") or 0),
                    "map": mp,
                    "serverName": str(dec.get("serverName") or ""),
                    "schema": dec.get("schema") or {},
                }
            except Exception as exc:
                print(f"[{_ts()}] WARN: could not pre-decode {p.name}: {exc}", flush=True)
                dur = 60.0
        rec_dur = max(10, int(round(dur)) + 4)
        jobs.append({"path": p, "dur": int(round(dur)), "rec_dur": rec_dur, "map": mp, "meta": meta})

    if not jobs:
        print(f"[{_ts()}] All demos already have corresponding local .mp4 files!", flush=True)
        return 0

    tot_min = sum(j["dur"] for j in jobs) / 60.0
    print(
        f"[{_ts()}] Found {len(jobs)} unrendered demos (total gameplay {tot_min:.1f} min, "
        f"est. ~{tot_min / max(1, args.workers):.0f} min across {args.workers} workers)",
        flush=True,
    )

    # 1. Check remote maps & upload any missing .s2z archives
    r_maps = _ssh(f"ls {REMOTE_CLIENT_DIR}/game/world/*.s2z 2>/dev/null | xargs -n1 basename", timeout=30)
    remote_maps = {line.strip().lower() for line in r_maps.stdout.splitlines() if line.strip()}
    needed_maps = sorted({j["map"] for j in jobs if j["map"] and f"{j['map'].lower()}.s2z" not in remote_maps})
    if needed_maps:
        print(f"[{_ts()}] Uploading {len(needed_maps)} missing map archives to Cloudtop: {needed_maps}", flush=True)
        tmp_map_dir = Path("/tmp/drx_maps_upload")
        tmp_map_dir.mkdir(parents=True, exist_ok=True)
        to_upload_maps: list[Path] = []
        for m in needed_maps:
            local_m = tmp_map_dir / f"{m}.s2z"
            if not local_m.is_file() or local_m.stat().st_size < 1024:
                for base in ("https://savagedrx.com/public/world", "https://sav1maps.savagedrx.com"):
                    try:
                        url = f"{base}/{urllib.parse.quote(m)}.s2z"
                        req = urllib.request.Request(url, headers={"User-Agent": "Silverback64-DRX"})
                        with urllib.request.urlopen(req, timeout=30.0) as resp:
                            data = resp.read()
                        if len(data) >= 1024:
                            local_m.write_bytes(data)
                            break
                    except Exception:
                        pass
            if local_m.is_file() and local_m.stat().st_size >= 1024:
                to_upload_maps.append(local_m)
            else:
                print(f"[{_ts()}] WARN: could not download map {m}.s2z", flush=True)
        _scp_to(to_upload_maps, f"{REMOTE_CLIENT_DIR}/game/world")
        print(f"[{_ts()}] Uploaded {len(to_upload_maps)} map archives.", flush=True)

    # 2. Upload any missing .demo files to Cloudtop
    r_demos = _ssh(f"ls {REMOTE_CLIENT_DIR}/game/demos/*.demo 2>/dev/null | xargs -n1 basename", timeout=30)
    remote_demos = {line.strip() for line in r_demos.stdout.splitlines() if line.strip()}
    to_upload_demos = [j["path"] for j in jobs if j["path"].name not in remote_demos]
    if to_upload_demos:
        mb_up = sum(p.stat().st_size for p in to_upload_demos) / 1048576.0
        print(f"[{_ts()}] Uploading {len(to_upload_demos)} .demo files ({mb_up:.1f} MB) to Cloudtop...", flush=True)
        _scp_to(to_upload_demos, f"{REMOTE_CLIENT_DIR}/game/demos", timeout=600)
        print(f"[{_ts()}] Upload complete.", flush=True)

    # 3. Install thread-configurable render_one_audio_v3.sh on Cloudtop
    _install_remote_render_v3()

    # 4. Run longest-job-first parallel worker pool, streaming downloads to Mac as each finishes
    jobs.sort(key=lambda x: -x["dur"])
    q: queue.Queue[dict[str, Any]] = queue.Queue()
    for j in jobs:
        q.put(j)

    stats = {"done": 0, "clean": 0, "flagged": 0, "failed": 0}
    stats_lock = threading.Lock()
    total_jobs = len(jobs)

    def _worker(worker_idx: int, disp: int) -> None:
        while True:
            try:
                job = q.get_nowait()
            except queue.Empty:
                return
            p: Path = job["path"]
            dur = max(6, int(job["dur"]))
            stem = p.stem
            mp4_local = VA_DIR / f"{stem}.mp4"
            t0 = time.monotonic()
            print(
                f"[{_ts()}] [W{worker_idx}/:{disp}] START {p.name} (map={job['map']}, dur={dur}s)",
                flush=True,
            )
            try:
                r = _ssh(
                    f"bash {REMOTE_SCRIPT} {p.name!r} {dur} {disp} {args.lp_threads}",
                    timeout=max(300, dur + 300),
                )
                if r.returncode != 0:
                    raise RuntimeError(f"render rc={r.returncode}: {(r.stderr or r.stdout)[-300:]}")
                mean_db = _parse_mean_db(r.stdout)
                _scp_from(f"{REMOTE_VID_DIR}/{stem}.mp4", mp4_local, timeout=300)
                if not mp4_local.is_file() or mp4_local.stat().st_size < 50000:
                    raise RuntimeError("downloaded mp4 missing or <50KB")
                entry = _ensure_telemetry_and_manifests(
                    demo_path=p,
                    mp4_path=mp4_local,
                    rec_dur=dur + 4,
                    mean_db=mean_db,
                    meta_hint=job["meta"],
                )
                elapsed = time.monotonic() - t0
                with stats_lock:
                    stats["done"] += 1
                    if entry["quality_status"] == "clean":
                        stats["clean"] += 1
                    else:
                        stats["flagged"] += 1
                    done_n = stats["done"]
                print(
                    f"[{_ts()}] [W{worker_idx}/:{disp}] DONE ({done_n}/{total_jobs}) {stem}.mp4 "
                    f"({entry['video_bytes']/1048576:.1f} MB, {entry['video_kbps']} kbps, {mean_db:.1f} dB, "
                    f"status={entry['quality_status']}, wall={elapsed:.0f}s)",
                    flush=True,
                )
            except Exception as exc:
                with stats_lock:
                    stats["failed"] += 1
                print(f"[{_ts()}] [W{worker_idx}/:{disp}] FAIL {p.name}: {exc}", flush=True)
            finally:
                q.task_done()

    threads: list[threading.Thread] = []
    for wi in range(max(1, min(4, int(args.workers)))):
        disp = 91 + wi
        t = threading.Thread(target=_worker, args=(wi + 1, disp), daemon=True)
        t.start()
        threads.append(t)
        time.sleep(2.0)

    for t in threads:
        t.join()

    print(
        f"[{_ts()}] BATCH COMPLETE: done={stats['done']}/{total_jobs} "
        f"(clean={stats['clean']}, flagged={stats['flagged']}, failed={stats['failed']})",
        flush=True,
    )
    return 0 if stats["failed"] == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
