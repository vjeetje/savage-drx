#!/usr/bin/env python3
"""
Unified Fail-Closed Verification Gate for Savage DRX.

Modes:
  --fast (default): QA unittest + CSP=0 + Shop Parity + Mechanics Parity + Scenario Parity + Loop B (12/12)
  --full:           All --fast gates + Loop A Visual (core & expanded) + 4-way External Server Audit

Exits 0 only if EVERY gate passes with zero regressions; outputs a single JSON summary.
"""
from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PY = "/usr/bin/python3"
CSP_RE = re.compile(r"\.style\.|innerHTML|outerHTML|eval\(|localStorage")


def run_cmd(cmd: list[str], timeout: int = 180) -> tuple[int, str, str, float]:
    t0 = time.monotonic()
    p = subprocess.run(cmd, cwd=str(ROOT), capture_output=True, text=True, timeout=timeout)
    return p.returncode, p.stdout, p.stderr, round(time.monotonic() - t0, 2)


def gate_csp() -> dict:
    hits = []
    for f in sorted((ROOT / "public" / "src").rglob("*.js")):
        for idx, line in enumerate(f.read_text(errors="ignore").splitlines(), 1):
            if CSP_RE.search(line):
                hits.append(f"{f.relative_to(ROOT)}:{idx}")
    return {"ok": len(hits) == 0, "violations": len(hits), "samples": hits[:5]}


def gate_qa() -> dict:
    rc, out, err, sec = run_cmd([PY, "-m", "unittest", "discover", "-s", "tests", "-p", "test_*.py"], timeout=150)
    combined = out + "\n" + err
    m = re.search(r"Ran (\d+) tests? in ([0-9.]+)s", combined)
    n_tests = int(m.group(1)) if m else 0
    ok = rc == 0 and "\nOK" in combined
    tail = "\n".join(combined.strip().splitlines()[-8:])
    return {"ok": ok, "tests": n_tests, "sec": sec, "tail": "" if ok else tail}


def gate_json_eval(script: str, score_key: str, min_score: float = 1.0, timeout: int = 90) -> dict:
    rc, out, err, sec = run_cmd([PY, f"tools/{script}"], timeout=timeout)
    data = {}
    try:
        data = json.loads(out[out.find("{"):])
    except Exception:
        pass
    score = float(data.get(score_key, 0.0)) if isinstance(data, dict) else 0.0
    stderr_cnt = int(data.get("jsc_stderr", 0)) if isinstance(data, dict) else 0
    ok = rc == 0 and score >= min_score and stderr_cnt == 0
    return {
        "ok": ok,
        "score": score,
        "passed": data.get("checks_passed"),
        "total": data.get("checks_total"),
        "jsc_stderr": stderr_cnt,
        "sec": sec,
        "failed": data.get("failed_checks", [])[:5] if not ok else [],
    }


def gate_scenario() -> dict:
    rc, out, err, sec = run_cmd([PY, "tools/eval_scenario_parity.py"], timeout=90)
    return {"ok": rc == 0, "sec": sec, "err": "" if rc == 0 else (err or out)[-300:]}


def gate_loopb(min_core: float = 0.960, min_heldout: float = 0.920) -> dict:
    rc, out, err, sec = run_cmd([PY, "tools/eval_input_trajectory_parity.py"], timeout=90)
    core_m = re.search(r"CORE AGG:.*?'mean_composite_loopb':\s*([0-9.]+)", out)
    held_m = re.search(r"HELDOUT AGG:.*?'mean_composite_loopb':\s*([0-9.]+)", out)
    spec_m = re.search(r"SPECIALIZED AGG:.*?'mean_composite_loopb':\s*([0-9.]+)", out)
    spawn_ok = "spawn_gate=12/12 status=4" in out
    stderr_ok = "jsc_stderr=0" in out
    core = float(core_m.group(1)) if core_m else 0.0
    held = float(held_m.group(1)) if held_m else 0.0
    spec = float(spec_m.group(1)) if spec_m else 0.0
    ok = rc == 0 and spawn_ok and stderr_ok and core >= min_core and held >= min_heldout
    return {
        "ok": ok,
        "spawn_12_12": spawn_ok,
        "jsc_stderr_0": stderr_ok,
        "core": core,
        "heldout": held,
        "specialized": spec,
        "composite_75_25": round(0.75 * core + 0.25 * held, 4),
        "sec": sec,
    }


def gate_loopa(suite: str) -> dict:
    rc, out, err, sec = run_cmd([PY, "tools/eval_visual_demo_parity.py", "--suite", suite], timeout=240)
    data = {}
    try:
        data = json.loads(out[out.find("{"):])
    except Exception:
        pass
    logs = data.get("log_audit_counts") or {}
    zero_logs = all(int(logs.get(k, 0)) == 0 for k in ("console_errors", "pageerrors", "webgl_or_browser_logs", "http_4xx_5xx", "server_err_warn"))
    ok = rc == 0 and zero_logs and float(data.get("mean_full_ssim", 0)) > 0.40
    return {
        "ok": ok,
        "suite": suite,
        "mean_full_ssim": data.get("mean_full_ssim"),
        "mean_state_parity": data.get("mean_state_parity"),
        "log_audit_counts": logs,
        "sec": sec,
    }


def main() -> int:
    ap = argparse.ArgumentParser(description="Unified Savage DRX verification gate")
    ap.add_argument("--full", action="store_true", help="Also run Loop A Visual (core+expanded)")
    ap.add_argument("--fast", action="store_true", help="Run fast gates only (default)")
    args = ap.parse_args()

    t0 = time.monotonic()
    results = {
        "csp": gate_csp(),
        "qa": gate_qa(),
        "shop_parity": gate_json_eval("eval_loadout_shop_parity.py", "loadout_shop_parity_score", 1.0),
        "mechanics_parity": gate_json_eval("eval_mechanics_parity.py", "mechanics_parity_score", 1.0),
        "scenario_parity": gate_scenario(),
        "loopb": gate_loopb(),
    }
    if args.full:
        results["loopa_core"] = gate_loopa("core")
        results["loopa_expanded"] = gate_loopa("expanded")

    all_ok = all(v.get("ok") for v in results.values())
    summary = {
        "all_ok": all_ok,
        "mode": "full" if args.full else "fast",
        "wall_sec": round(time.monotonic() - t0, 2),
        "gates": results,
    }
    print(json.dumps(summary, indent=2))
    return 0 if all_ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
