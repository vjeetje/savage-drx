#!/usr/bin/env python3
"""Phase 4 Behavioral Cloning (BC) Trainer & Headless macOS jsc Gym/Self-Play Runner.

1. Trains a pure-Python Ridge-regression Behavioral Cloning policy directly on the
   exported warrior_episodes.jsonl dataset (no external ML packages needed!).
2. Evaluates both the trained BC policy and the heuristic self-play baseline inside
   tools/savage_gym.mjs via macOS jsc, reporting throughput (sim ticks/sec) and
   episode return summaries.
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path
from typing import Any

ROOT_DIR = Path(__file__).resolve().parent.parent
GYM_MJS = ROOT_DIR / "tools" / "savage_gym.mjs"
JSC_BIN = "/System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc"
DEFAULT_DATA = ROOT_DIR / "training_data" / "rl_trajectories" / "warrior_episodes.jsonl"


def _solve_linear_system(a: list[list[float]], b: list[float]) -> list[float]:
    """Gaussian elimination with partial pivoting for small (25x25) Ridge normal equations."""
    n = len(b)
    mat = [row[:] + [b[i]] for i, row in enumerate(a)]
    for col in range(n):
        piv = max(range(col, n), key=lambda r: abs(mat[r][col]))
        mat[col], mat[piv] = mat[piv], mat[col]
        diag = mat[col][col]
        if abs(diag) < 1e-10:
            continue
        inv = 1.0 / diag
        for j in range(col, n + 1):
            mat[col][j] *= inv
        for r in range(n):
            if r == col:
                continue
            factor = mat[r][col]
            if abs(factor) < 1e-12:
                continue
            for j in range(col, n + 1):
                mat[r][j] -= factor * mat[col][j]
    return [mat[i][n] for i in range(n)]


def fit_bc_ridge_policy(jsonl_path: Path, l2_reg: float = 10.0, max_samples: int = 8000) -> dict[str, Any]:
    obs_dim = 24
    act_dim = 14
    d = obs_dim + 1  # + bias
    xtx = [[0.0] * d for _ in range(d)]
    xty = [[0.0] * d for _ in range(act_dim)]
    n = 0

    with jsonl_path.open("r", encoding="utf-8") as fh:
        for line in fh:
            if not line.strip():
                continue
            ep = json.loads(line)
            for st in ep.get("steps") or ():
                obs = st.get("obs")
                act = st.get("action")
                if not obs or not act or len(obs) != obs_dim or len(act) != act_dim:
                    continue
                x = [float(v) for v in obs] + [1.0]
                for i in range(d):
                    xi = x[i]
                    if xi == 0.0:
                        continue
                    row_i = xtx[i]
                    for j in range(i, d):
                        row_i[j] += xi * x[j]
                    for a in range(act_dim):
                        xty[a][i] += xi * float(act[a])
                n += 1
                if n >= max_samples:
                    break
            if n >= max_samples:
                break

    if n == 0:
        raise RuntimeError(f"No transitions found in {jsonl_path}")

    for i in range(d):
        for j in range(i):
            xtx[i][j] = xtx[j][i]
        if i < obs_dim:
            xtx[i][i] += l2_reg

    weights = []
    for a in range(act_dim):
        w = _solve_linear_system(xtx, xty[a])
        weights.append([round(v, 5) for v in w])

    # Compute training MSE
    sq_err = 0.0
    checked = 0
    with jsonl_path.open("r", encoding="utf-8") as fh:
        for line in fh:
            if not line.strip():
                continue
            ep = json.loads(line)
            for st in ep.get("steps") or ():
                obs = st.get("obs")
                act = st.get("action")
                if not obs or not act:
                    continue
                for a in range(act_dim):
                    row = weights[a]
                    pred = row[obs_dim] + sum(row[j] * float(obs[j]) for j in range(obs_dim))
                    sq_err += (pred - float(act[a])) ** 2
                checked += 1
                if checked >= min(n, 2000):
                    break
            if checked >= min(n, 2000):
                break

    return {
        "samplesUsed": n,
        "obsDim": obs_dim,
        "actionDim": act_dim,
        "trainMse": round(sq_err / max(1, checked * act_dim), 5),
        "weights": weights,
    }


def run_jsc_gym(cfg: dict[str, Any]) -> dict[str, Any]:
    cmd = [JSC_BIN, "-m", str(GYM_MJS), "--", json.dumps(cfg)]
    proc = subprocess.run(cmd, cwd=str(ROOT_DIR), capture_output=True, text=True, timeout=60)
    if proc.returncode != 0:
        raise RuntimeError(f"savage_gym.mjs failed ({proc.returncode}):\n{proc.stdout}\n{proc.stderr}")
    for line in proc.stdout.splitlines():
        if line.startswith("GYM_JSON:"):
            return json.loads(line[len("GYM_JSON:") :])
    raise RuntimeError(f"Missing GYM_JSON in output:\n{proc.stdout}")


def main() -> int:
    ap = argparse.ArgumentParser(description="Train BC policy & benchmark headless jsc Savage DRX gym")
    ap.add_argument("--data", default=str(DEFAULT_DATA))
    ap.add_argument("--episodes", type=int, default=4)
    ap.add_argument("--max-steps", type=int, default=200)
    ap.add_argument("--frame-skip", type=int, default=4)
    ap.add_argument("--skip-bc", action="store_true")
    ap.add_argument("--out", default=str(ROOT_DIR / "training_data" / "bc_gym_benchmark.json"))
    args = ap.parse_args()

    out: dict[str, Any] = {}
    base_res = run_jsc_gym(
        {
            "rootDir": str(ROOT_DIR),
            "episodes": args.episodes,
            "maxSteps": args.max_steps,
            "frameSkip": args.frame_skip,
            "mode": "selfplay",
        }
    )
    out["selfPlayHeuristic"] = base_res

    data_path = Path(args.data)
    if not args.skip_bc and data_path.exists():
        bc = fit_bc_ridge_policy(data_path)
        bc_res = run_jsc_gym(
            {
                "rootDir": str(ROOT_DIR),
                "episodes": args.episodes,
                "maxSteps": args.max_steps,
                "frameSkip": args.frame_skip,
                "mode": "warrior",
                "policyWeights": bc["weights"],
            }
        )
        out["bcTraining"] = {k: v for k, v in bc.items() if k != "weights"}
        out["bcPolicyEval"] = bc_res

    out_p = Path(args.out)
    out_p.parent.mkdir(parents=True, exist_ok=True)
    out_p.write_text(json.dumps(out, indent=2), encoding="utf-8")
    print(json.dumps(out, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
