#!/usr/bin/env python3
"""Phase 3 Engine Constant Calibration Optimizer over headless macOS jsc micro-episodes.

Decodes & slices micro-episodes ONCE from clean XR/DRX demos, then runs coordinate
search directly through eval_demo_parity.run_jsc_batch() to optimize physics & combat
constants (p_gravity, p_bhopSlopeGain, p_aircontrol, p_jumpheight, sv_damagePushScale)
against real official binary trajectories.
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path
from typing import Any

ROOT_DIR = Path(__file__).resolve().parent.parent
TOOLS_DIR = ROOT_DIR / "tools"
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

import demo_replay  # noqa: E402
import server  # noqa: E402
import demo_action_extractor as extractor  # noqa: E402
import eval_demo_parity as parity  # noqa: E402

DEFAULT_CALIB_DEMOS = [
    "Foxey.demo",
    "EvO-vs-Rage.demo",
    "BrashCandiBoot-izi-05.29.2020-1.demo",
    "Shagroth-oasis-08.09.2021-demo0000.demo",
    "3ViL-watershipdown2-04.02.2013-1.demo",
    "behejump_eden2_1655.demo",
]

SEARCH_SPACE: dict[str, tuple[float, float, float, float]] = {
    # param_name: (baseline, min_val, max_val, init_step)
    "p_gravity": (1.1, 0.85, 1.45, 0.08),
    "p_bhopSlopeGain": (0.85, 0.35, 1.35, 0.15),
    "p_aircontrol": (1.5, 0.8, 2.4, 0.25),
    "p_jumpheight": (1.2, 0.90, 1.50, 0.08),
    "sv_damagePushScale": (1.0, 0.4, 1.8, 0.2),
}


def load_packed_episodes(demo_paths: list[Path], max_per_tag: int = 2, window: float = 4.0) -> list[dict[str, Any]]:
    packed: list[dict[str, Any]] = []
    for dp in demo_paths:
        if not dp.exists():
            continue
        decoded = demo_replay.decode_native_demo(dp, server.SilverbackNetDecoder)
        extracted = extractor.extract_actions_from_decoded(decoded)
        eps = extractor.slice_micro_episodes(
            decoded, extracted, window_sec=window, max_per_tag=max_per_tag
        )
        for ep in eps:
            pov0 = (ep["frames"][0].get("pov") or {}) if ep.get("frames") else {}
            if pov0.get("isCommander"):
                continue
            packed.append(parity._pack_episode_for_jsc(ep))
    return packed


def aggregate_episodes(episodes: list[dict[str, Any]]) -> dict[str, Any]:
    n_all = max(1, len(episodes))
    overall = {
        "episodeCount": len(episodes),
        "pos_rmse_m": round(sum(r["pos_rmse_m"] for r in episodes) / n_all, 3),
        "y_rmse_m": round(sum(r["y_rmse_m"] for r in episodes) / n_all, 3),
        "stamina_mae": round(sum(r["stamina_mae"] for r in episodes) / n_all, 3),
        "hp_mae": round(sum(r["hp_mae"] for r in episodes) / n_all, 3),
        "event_f1": round(sum(r["event_f1"] for r in episodes) / n_all, 3),
        "economy_mae": round(sum(r["economy_mae"] for r in episodes) / n_all, 2),
    }
    return {"overall": overall, "episodes": episodes}


def objective(summary: dict[str, Any]) -> float:
    ov = summary.get("overall") or {}
    pos = float(ov.get("pos_rmse_m") or 99.0)
    y = float(ov.get("y_rmse_m") or 99.0)
    stam = float(ov.get("stamina_mae") or 99.0)
    f1 = float(ov.get("event_f1") or 0.0)
    return pos + 1.5 * y + 0.015 * stam - 1.5 * f1


def evaluate(packed: list[dict[str, Any]], params: dict[str, float]) -> tuple[float, dict[str, Any]]:
    all_eps: list[dict[str, Any]] = []
    for start in range(0, len(packed), 24):
        res = parity._run_jsc_batch(packed[start : start + 24], params_override=params)
        all_eps.extend(res.get("episodes") or [])
    summary = aggregate_episodes(all_eps)
    return objective(summary), summary


def calibrate(demo_paths: list[Path], max_per_tag: int = 2, rounds: int = 2) -> dict[str, Any]:
    packed = load_packed_episodes(demo_paths, max_per_tag=max_per_tag)
    if not packed:
        raise RuntimeError("No active warrior episodes decoded for calibration")

    best_params = {k: v[0] for k, v in SEARCH_SPACE.items()}
    base_loss, base_summary = evaluate(packed, best_params)
    best_loss = base_loss
    best_summary = base_summary
    history: list[dict[str, Any]] = [
        {"step": 0, "params": dict(best_params), "loss": round(base_loss, 4), "overall": base_summary["overall"]}
    ]

    steps = {k: v[3] for k, v in SEARCH_SPACE.items()}
    eval_idx = 0

    for _rnd in range(rounds):
        improved_round = False
        for key, (_base, lo, hi, _s0) in SEARCH_SPACE.items():
            cur_val = best_params[key]
            step = steps[key]
            candidates = []
            for sign in (-1.0, 1.0):
                cand_val = round(max(lo, min(hi, cur_val + sign * step)), 4)
                if abs(cand_val - cur_val) > 1e-4:
                    candidates.append(cand_val)
            best_for_key = cur_val
            for cand_val in candidates:
                trial = dict(best_params)
                trial[key] = cand_val
                eval_idx += 1
                loss, summ = evaluate(packed, trial)
                history.append(
                    {
                        "step": eval_idx,
                        "param": key,
                        "value": cand_val,
                        "loss": round(loss, 4),
                        "overall": summ["overall"],
                    }
                )
                if loss + 1e-4 < best_loss:
                    best_loss = loss
                    best_summary = summ
                    best_for_key = cand_val
                    improved_round = True
            best_params[key] = best_for_key
            steps[key] *= 0.5
        if not improved_round:
            break

    return {
        "demosUsed": [p.name for p in demo_paths if p.exists()],
        "episodeCount": len(packed),
        "baselineParams": {k: v[0] for k, v in SEARCH_SPACE.items()},
        "baselineLoss": round(base_loss, 4),
        "baselineSummary": base_summary,
        "calibratedParams": best_params,
        "calibratedLoss": round(best_loss, 4),
        "calibratedSummary": best_summary,
        "improvementPct": round(((base_loss - best_loss) / max(1e-6, abs(base_loss))) * 100.0, 2),
        "evaluations": eval_idx + 1,
        "history": history,
    }


def main() -> int:
    ap = argparse.ArgumentParser(description="Calibrate Savage DRX physics constants via jsc micro-episodes")
    ap.add_argument("demos", nargs="*", help="Demo paths (default: curated clean XR/DRX calibration subset)")
    ap.add_argument("--max-per-tag", type=int, default=2)
    ap.add_argument("--rounds", type=int, default=2)
    ap.add_argument("--out", default="", help="Optional JSON output report path")
    args = ap.parse_args()

    if args.demos:
        demo_paths = [Path(d) for d in args.demos]
    else:
        demo_paths = [ROOT_DIR / "demos" / n for n in DEFAULT_CALIB_DEMOS]

    report = calibrate(demo_paths, max_per_tag=args.max_per_tag, rounds=args.rounds)
    if args.out:
        out_p = Path(args.out)
        out_p.parent.mkdir(parents=True, exist_ok=True)
        out_p.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(
        json.dumps(
            {
                "demosUsed": report["demosUsed"],
                "episodeCount": report["episodeCount"],
                "baselineLoss": report["baselineLoss"],
                "calibratedLoss": report["calibratedLoss"],
                "improvementPct": report["improvementPct"],
                "baselineParams": report["baselineParams"],
                "calibratedParams": report["calibratedParams"],
                "baselineOverall": report["baselineSummary"]["overall"],
                "calibratedOverall": report["calibratedSummary"]["overall"],
            },
            indent=2,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
