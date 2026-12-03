#!/usr/bin/env python3
"""Audit, filter, and build clean training manifests for Savage DRX audio+video+telemetry data."""
from __future__ import annotations

import argparse
import json
import pathlib
import re
import struct
import sys
from typing import Any

PROJECT = pathlib.Path(__file__).resolve().parent.parent
DEMOS_DIR = PROJECT / "demos"
VID_DIR = PROJECT / "training_data" / "videos_audio"
TEL_DIR = PROJECT / "training_data" / "telemetry"
FULL_MANIFEST = PROJECT / "training_data" / "videos_audio_manifest.json"
CLEAN_MANIFEST = PROJECT / "training_data" / "clean_training_manifest.json"

sys.path.insert(0, str(PROJECT))
import demo_replay  # noqa: E402


def _parse_audio_logs(log_path: pathlib.Path | None) -> dict[str, tuple[int, float | None]]:
    """Return {stem: (rec_sec, mean_db)} from gLinux render DONE log lines."""
    out: dict[str, tuple[int, float | None]] = {}
    if not log_path or not log_path.exists():
        return out
    pat = re.compile(
        r"DONE\s+(\S+?\.demo)\s+->\s+\S+\s+\([^,]+,\s*(\d+)s,\s*([-\d.]+|n/a)\s*(?:dB)?\)"
    )
    for line in log_path.read_text(errors="replace").splitlines():
        m = pat.search(line)
        if not m:
            continue
        stem = m.group(1)[:-5]
        rec_sec = int(m.group(2))
        db_str = m.group(3)
        db = None if db_str == "n/a" else float(db_str)
        out[stem] = (rec_sec, db)
    return out


def _demo_duration_sec(demo_path: pathlib.Path) -> float:
    raw = demo_path.read_bytes()
    _, _, _, off = demo_replay._read_demo_header_and_ss(raw)
    t0 = t1 = None
    while off < len(raw):
        rt = raw[off]
        off += 1
        if rt != 0 or off + 12 > len(raw):
            break
        tms, _, plen = struct.unpack_from("<III", raw, off)
        off += 12 + plen
        if t0 is None:
            t0 = tms
        t1 = tms
    return round(((t1 or 0) - (t0 or 0)) / 1000.0, 2)


def _telemetry_summary(tel_path: pathlib.Path) -> dict[str, Any]:
    if not tel_path.exists():
        return {"has_telemetry": False}
    # Read just the header metadata without loading huge timeline arrays into memory
    head = tel_path.read_bytes()[:4096].decode("utf-8", "replace")
    tf = re.search(r'"totalFrames"\s*:\s*(\d+)', head)
    dur = re.search(r'"duration"\s*:\s*([\d.]+)', head)
    sch = re.search(r'"schema"\s*:\s*(\{[^}]+\})', head)
    # Count deaths cheaply only if small or use quick regex on head
    return {
        "has_telemetry": True,
        "telemetry_bytes": tel_path.stat().st_size,
        "telemetry_frames": int(tf.group(1)) if tf else None,
        "telemetry_duration_sec": float(dur.group(1)) if dur else None,
        "schema": json.loads(sch.group(1)) if sch else None,
    }


def _recency_sort_key(sample: dict[str, Any]) -> tuple[int, str, float]:
    eng = sample.get("engine", "")
    if "DRX" in eng:
        tier = 0
    elif "64" in eng:
        tier = 1
    elif "XR" in eng:
        tier = 2
    elif "Silverback 2e" in eng:
        tier = 3
    else:
        tier = 4
    # Extract MM.DD.YYYY if present in id
    m = re.search(r"(\d{2})\.(\d{2})\.(\d{4})", sample.get("id", ""))
    date_inv = f"{9999 - int(m.group(3)):04d}-{12 - int(m.group(1)):02d}-{31 - int(m.group(2)):02d}" if m else "9999-99-99"
    return (tier, date_inv, -float(sample.get("demo_duration_sec", 0)))


def main() -> None:
    ap = argparse.ArgumentParser(description="Audit and filter Savage DRX audio+video+telemetry training data.")
    ap.add_argument("--audio-log", type=pathlib.Path, default=None, help="Optional gLinux DONE log file with mean_volume dB")
    ap.add_argument("--min-db", type=float, default=-45.0, help="Minimum mean audio volume in dB (default: -45.0)")
    ap.add_argument("--min-kbps", type=float, default=250.0, help="Minimum total bitrate in kbps to filter crashed/blank renders (default: 250.0)")
    ap.add_argument("--min-dur", type=float, default=5.0, help="Minimum demo duration in seconds (default: 5.0)")
    ap.add_argument("--exclude-greenscreen", action="store_true", help="Exclude greenscreen/endscreen trailer test maps")
    args = ap.parse_args()

    # Load any previously saved audio_mean_db from existing manifest
    prev_db: dict[str, tuple[int | None, float | None]] = {}
    if FULL_MANIFEST.exists():
        try:
            old = json.loads(FULL_MANIFEST.read_text())
            for s in old.get("samples", []):
                if s.get("audio_mean_db") is not None:
                    prev_db[s["id"]] = (s.get("rec_duration_sec"), s.get("audio_mean_db"))
        except Exception:
            pass

    log_db = _parse_audio_logs(args.audio_log)
    demos = demo_replay.list_native_demos(DEMOS_DIR)
    samples: list[dict[str, Any]] = []

    for d in demos:
        fn = d["filename"]
        stem = fn[:-5]
        mp4 = VID_DIR / f"{stem}.mp4"
        tel = TEL_DIR / f"{stem}.telemetry.json"
        if not mp4.exists():
            continue
        sz = mp4.stat().st_size
        dur = _demo_duration_sec(DEMOS_DIR / fn)

        if stem in log_db:
            rec_sec, mean_db = log_db[stem]
        elif stem in prev_db:
            rec_sec, mean_db = prev_db[stem]
        else:
            rec_sec, mean_db = (max(6, int(round(dur)) + 4), None)

        rec_sec = rec_sec or max(6, int(round(dur)) + 4)
        kbps = round((sz * 8.0) / (rec_sec * 1000.0), 1)
        tel_info = _telemetry_summary(tel)

        flags: list[str] = []
        if mean_db is not None and mean_db < args.min_db:
            flags.append(f"low_audio({mean_db}dB<{args.min_db}dB)")
        if kbps < args.min_kbps:
            flags.append(f"low_bitrate({kbps}kbps<{args.min_kbps}kbps)")
        if dur < args.min_dur:
            flags.append(f"short_clip({dur}s<{args.min_dur}s)")
        if args.exclude_greenscreen and any(k in d["map"].lower() for k in ("greenscreen", "endscreen")):
            flags.append(f"synthetic_map({d['map']})")
        if not tel_info.get("has_telemetry"):
            flags.append("missing_telemetry")

        sample = {
            "id": stem,
            "demo_file": str(DEMOS_DIR / fn),
            "video_audio_file_local": str(mp4),
            "video_audio_file_glinux": f"~/savage-drx-render/dataset/videos_audio/{stem}.mp4",
            "telemetry_file": str(tel) if tel.exists() else None,
            "video_bytes": sz,
            "video_kbps": kbps,
            "audio_mean_db": mean_db,
            "rec_duration_sec": rec_sec,
            "demo_duration_sec": dur,
            "engine": d["engine"],
            "map": d["map"],
            "server_name": d["serverName"],
            **tel_info,
            "quality_status": "clean" if not flags else "flagged",
            "quality_flags": flags,
        }
        samples.append(sample)

    samples.sort(key=_recency_sort_key)
    clean = [s for s in samples if s["quality_status"] == "clean"]
    flagged = [s for s in samples if s["quality_status"] != "clean"]

    video_spec = {
        "width": 960,
        "height": 540,
        "fps": 30,
        "video_codec": "h264",
        "pix_fmt": "yuv420p",
        "audio_codec": "aac",
        "audio_bitrate": "192k",
        "audio_sample_rate": 48000,
        "audio_channels": 2,
        "engine_audio_channels": 128,
        "renderer": "savage-drx-client_2025.01.28-2 (silverback.bin + Mesa llvmpipe + PipeWire)",
    }
    thresholds = {
        "min_db": args.min_db,
        "min_kbps": args.min_kbps,
        "min_dur": args.min_dur,
        "exclude_greenscreen": args.exclude_greenscreen,
    }

    FULL_MANIFEST.write_text(
        json.dumps(
            {
                "video_spec": video_spec,
                "filter_thresholds": thresholds,
                "total_samples": len(samples),
                "clean_samples": len(clean),
                "flagged_samples": len(flagged),
                "total_size_bytes": sum(s["video_bytes"] for s in samples),
                "clean_size_bytes": sum(s["video_bytes"] for s in clean),
                "clean_duration_sec": round(sum(s["demo_duration_sec"] for s in clean), 1),
                "samples": samples,
            },
            indent=2,
        )
        + "\n"
    )

    CLEAN_MANIFEST.write_text(
        json.dumps(
            {
                "video_spec": video_spec,
                "filter_thresholds": thresholds,
                "total_samples": len(clean),
                "total_size_bytes": sum(s["video_bytes"] for s in clean),
                "total_duration_sec": round(sum(s["demo_duration_sec"] for s in clean), 1),
                "samples": clean,
            },
            indent=2,
        )
        + "\n"
    )

    print(
        f"Audited {len(samples)} samples -> CLEAN: {len(clean)} "
        f"({sum(s['video_bytes'] for s in clean)/1e9:.2f} GB, {sum(s['demo_duration_sec'] for s in clean)/3600:.2f} hrs) | "
        f"FLAGGED: {len(flagged)}"
    )
    print("\nFlagged clips:")
    for s in flagged:
        print(f"  {s['id']:50s} | {s['video_bytes']/1e6:6.1f}MB | {s['video_kbps']:6.1f}kbps | {str(s['audio_mean_db']):>6s}dB | {s['demo_duration_sec']:6.1f}s | {', '.join(s['quality_flags'])}")


if __name__ == "__main__":
    main()
