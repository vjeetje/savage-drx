#!/usr/bin/env python3
"""
Savage DRX — Fast Timed QA Runner (`tests/run_qa.py`).

Runs:
  1. `test_unit_fast.py` (granular batched unit tests)
  2. `test_server_and_sim.py` (HTTP/security, binary assets, maps, & compact sim QA)
  3. Any user-approved high-level behavioral QA tests (`test_*.py`)

Enforces strict QA runtime budgets:
  - Automated CLI QA target: < 60s
  - Overall QA ideal budget (including any live smoke check): < 600s (10 minutes)
  - Overall QA hard ceiling: <= 1800s (30 minutes)
"""

from __future__ import annotations

import argparse
import sys
import time
import unittest
from pathlib import Path

TESTS_DIR = Path(__file__).resolve().parent
if str(TESTS_DIR) not in sys.path:
    sys.path.insert(0, str(TESTS_DIR))

IDEAL_QA_MAX_SECONDS = 600.0   # 10 minutes ideal ceiling
HARD_QA_MAX_SECONDS = 1800.0   # 30 minutes absolute max ceiling
AUTOMATED_CLI_TARGET_SECONDS = 60.0


class TimedTestResult(unittest.TextTestResult):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self._t0 = 0.0
        self.timings: list[tuple[str, float]] = []

    def startTest(self, test: unittest.TestCase) -> None:
        self._t0 = time.perf_counter()
        super().startTest(test)

    def stopTest(self, test: unittest.TestCase) -> None:
        elapsed_ms = (time.perf_counter() - self._t0) * 1000.0
        self.timings.append((test.id(), elapsed_ms))
        super().stopTest(test)


def run_qa_suite(
    unit_only: bool = False,
    automated_budget_sec: float = AUTOMATED_CLI_TARGET_SECONDS,
    ideal_budget_sec: float = IDEAL_QA_MAX_SECONDS,
    hard_budget_sec: float = HARD_QA_MAX_SECONDS,
    verbosity: int = 2,
) -> int:
    loader = unittest.TestLoader()
    suite = unittest.TestSuite()

    patterns = ["test_unit_fast.py"] if unit_only else [
        "test_*.py",
    ]
    for pat in patterns:
        suite.addTests(loader.discover(start_dir=str(TESTS_DIR), pattern=pat))

    t_start = time.perf_counter()
    runner = unittest.TextTestRunner(verbosity=verbosity, resultclass=TimedTestResult)
    result: TimedTestResult = runner.run(suite)  # type: ignore[assignment]
    total_sec = time.perf_counter() - t_start

    print("\n" + "=" * 78)
    print(
        f"Savage DRX Fast QA Timing Summary — {result.testsRun} tests in {total_sec:.2f}s "
        f"(CLI target < {automated_budget_sec:.0f}s | QA ideal < {ideal_budget_sec / 60:.0f}m | max <= {hard_budget_sec / 60:.0f}m)"
    )
    print("-" * 78)
    slowest = sorted(result.timings, key=lambda item: item[1], reverse=True)[:8]
    for test_id, ms in slowest:
        short_id = test_id.split(".", 1)[-1]
        print(f"  {ms:7.1f} ms  {short_id}")
    print("=" * 78)

    if not result.wasSuccessful():
        return 1
    if total_sec > hard_budget_sec:
        print(
            f"ERROR: QA runtime {total_sec:.2f}s exceeded hard 30-minute limit ({hard_budget_sec:.0f}s)!",
            file=sys.stderr,
        )
        return 2
    if total_sec > automated_budget_sec:
        print(
            f"ERROR: Automated CLI QA runtime {total_sec:.2f}s exceeded fast target ({automated_budget_sec:.0f}s)!",
            file=sys.stderr,
        )
        return 3
    return 0


def main() -> None:
    parser = argparse.ArgumentParser(description="Savage DRX Fast Timed QA Suite Runner")
    parser.add_argument(
        "--unit-only",
        action="store_true",
        help="Run only the sub-second batched unit test suite (test_unit_fast.py)",
    )
    parser.add_argument(
        "--automated-max-seconds",
        type=float,
        default=AUTOMATED_CLI_TARGET_SECONDS,
        help="Maximum allowed wall-clock seconds for automated CLI QA (default: 60s)",
    )
    parser.add_argument(
        "--ideal-seconds",
        type=float,
        default=IDEAL_QA_MAX_SECONDS,
        help="Ideal total QA budget in seconds (default: 600s = 10 min)",
    )
    parser.add_argument(
        "--max-seconds",
        type=float,
        default=HARD_QA_MAX_SECONDS,
        help="Hard ceiling QA budget in seconds (default: 1800s = 30 min)",
    )
    parser.add_argument(
        "-q",
        "--quiet",
        action="store_true",
        help="Concise test output",
    )
    args = parser.parse_args()
    rc = run_qa_suite(
        unit_only=args.unit_only,
        automated_budget_sec=args.automated_max_seconds,
        ideal_budget_sec=args.ideal_seconds,
        hard_budget_sec=args.max_seconds,
        verbosity=1 if args.quiet else 2,
    )
    sys.exit(rc)


if __name__ == "__main__":
    main()
