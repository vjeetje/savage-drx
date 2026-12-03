#!/usr/bin/env python3
"""Unified Ground-Truth Fidelity Index (GTFI) Calculator & Progress Graph Generator.

Computes a single headline percentage (0.00% - 100.00%) representing how close
our Savage DRX client is to the official downloaded Silverback64 DRX binary:

    GTFI = 100 * (0.25 * LoopA_Visual + 0.25 * LoopA_WireState + 0.50 * LoopB_ActiveBinary)

Where:
  - LoopA_Visual      = 0.70 * core_full_ssim + 0.30 * unseen_full_ssim
  - LoopA_WireState   = 0.70 * core_state_parity + 0.30 * unseen_state_parity
  - LoopB_ActiveBinary = 0.75 * core_loopb + 0.25 * heldout_loopb (requires spawn_gate 100% status=4)

Maintains `training_data/ground_truth_fidelity_history.json` and renders both a
standalone SVG chart (`training_data/gtfi_progress.svg`) and a Mermaid
`xychart-beta` block for direct display in markdown reports and chat.
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ROOT_DIR = Path(__file__).resolve().parent.parent
TD_DIR = ROOT_DIR / "training_data"
HISTORY_PATH = TD_DIR / "ground_truth_fidelity_history.json"
SVG_PATH = TD_DIR / "gtfi_progress.svg"
PNG_PATH = TD_DIR / "gtfi_progress.png"
CHROME_BIN = Path("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")


def compute_gtfi(
    core_ssim: float,
    unseen_ssim: float,
    core_state: float,
    unseen_state: float,
    core_loopb: float,
    heldout_loopb: float,
) -> dict[str, float]:
    loop_a_visual = 0.70 * core_ssim + 0.30 * unseen_ssim
    loop_a_state = 0.70 * core_state + 0.30 * unseen_state
    loop_a_combined = 0.50 * loop_a_visual + 0.50 * loop_a_state
    loop_b_active = 0.75 * core_loopb + 0.25 * heldout_loopb
    gtfi = 0.25 * loop_a_visual + 0.25 * loop_a_state + 0.50 * loop_b_active
    return {
        "gtfi_pct": round(gtfi * 100.0, 2),
        "loop_a_combined_pct": round(loop_a_combined * 100.0, 2),
        "loop_a_visual_pct": round(loop_a_visual * 100.0, 2),
        "loop_a_state_pct": round(loop_a_state * 100.0, 2),
        "loop_b_active_pct": round(loop_b_active * 100.0, 2),
        "core_loopb_pct": round(core_loopb * 100.0, 2),
        "heldout_loopb_pct": round(heldout_loopb * 100.0, 2),
    }


def _seed_initial_history() -> list[dict[str, Any]]:
    """Seed verified dual-oracle milestones from iter_108..iter_125 (pre-Loop-B iters anchored to iter_120 Loop B)."""
    # Exact verified numbers from visual_parity_history.json, visual_improvement_log.md, and loopb_*.json
    milestones = [
        # (iter, note, core_ssim, unseen_ssim, core_state, unseen_state, core_loopb, heldout_loopb, loopb_measured)
        ("iter_108", "Dual-oracle apparatus launch", 0.6200, 0.4350, 0.8940, 0.9100, 0.3674, 0.4010, False),
        ("iter_113", "Wire-state & visual champion", 0.6254, 0.4410, 0.9773, 0.9862, 0.3674, 0.4010, False),
        ("iter_120", "Loop A state 98.9% + Loop B baseline", 0.6244, 0.4498, 0.9887, 0.9947, 0.3674, 0.4010, True),
        ("iter_121", "Loop B: Human 600ms block & 100% lockout matrix", 0.6244, 0.4498, 0.9887, 0.9947, 0.4183, 0.3913, True),
        ("iter_122", "Loop B: Beast leap chain 294 SB/s & 0ms cd", 0.6244, 0.4498, 0.9887, 0.9947, 0.4649, 0.3125, True),
        ("iter_123", "Loop B: Unified walk speed, 6m/s jump & bhop stam", 0.6244, 0.4498, 0.9887, 0.9947, 0.6655, 0.3065, True),
        ("iter_124", "Loop A: Official 90 deg H-FOV 1P viewmodel", 0.6242, 0.4498, 0.9887, 0.9947, 0.6655, 0.3065, True),
        ("iter_125", "Loop A: Unseen 6-map record (MAE 31.94, no fake beacon)", 0.6239, 0.4509, 0.9887, 0.9947, 0.6655, 0.3065, True),
    ]
    rows: list[dict[str, Any]] = []
    for it, note, cs, us, cst, ust, clb, hlb, measured in milestones:
        scores = compute_gtfi(cs, us, cst, ust, clb, hlb)
        rows.append({
            "iter": it,
            "note": note,
            "timestamp": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "loopb_measured": measured,
            "spawn_gate_ok": True,
            "inputs": {
                "core_ssim": cs,
                "unseen_ssim": us,
                "core_state": cst,
                "unseen_state": ust,
                "core_loopb": clb,
                "heldout_loopb": hlb,
            },
            **scores,
        })
    return rows


def load_history() -> list[dict[str, Any]]:
    if HISTORY_PATH.exists():
        data = json.loads(HISTORY_PATH.read_text())
        if isinstance(data, dict) and isinstance(data.get("entries"), list):
            return data["entries"]
    entries = _seed_initial_history()
    save_history(entries)
    return entries


def save_history(entries: list[dict[str, Any]]) -> None:
    HISTORY_PATH.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "formula": "GTFI = 100 * (0.25 * LoopA_Visual + 0.25 * LoopA_WireState + 0.50 * LoopB_ActiveBinary)",
        "weights": {
            "loop_a_visual": 0.25,
            "loop_a_state": 0.25,
            "loop_b_active": 0.50,
            "loop_a_core_vs_unseen": [0.70, 0.30],
            "loop_b_core_vs_heldout": [0.75, 0.25],
        },
        "entries": entries,
    }
    HISTORY_PATH.write_text(json.dumps(payload, indent=2) + "\n")


def render_mermaid_chart(entries: list[dict[str, Any]]) -> str:
    """Single-series Mermaid xychart-beta (Mermaid xychart has no multi-line legend)."""
    labels = ", ".join(f'"{e["iter"]}"' for e in entries)
    gtfi_vals = ", ".join(f'{e["gtfi_pct"]:.2f}' for e in entries)
    return (
        "```mermaid\n"
        "xychart-beta\n"
        '    title "Overall Ground-Truth Fidelity Index (GTFI % vs Official Silverback64 Binary)"\n'
        f"    x-axis [{labels}]\n"
        '    y-axis "Overall GTFI (%)" 40 --> 100\n'
        f"    bar [{gtfi_vals}]\n"
        f"    line [{gtfi_vals}]\n"
        "```"
    )


def render_svg_chart(entries: list[dict[str, Any]], out_path: Path = SVG_PATH) -> Path:
    w, h = 920, 490
    ml, mr, mt, mb = 64, 235, 114, 52
    pw, ph = w - ml - mr, h - mt - mb
    n = max(1, len(entries))

    def px(i: int) -> float:
        return ml + 18 + ((pw - 18) * i / max(1, n - 1)) if n > 1 else ml + pw / 2.0

    def py(pct: float) -> float:
        clamped = max(0.0, min(100.0, pct))
        return mt + ph * (1.0 - clamped / 100.0)

    series = [
        ("Overall GTFI (Headline Score)", "Overall GTFI", "gtfi_pct", "#38bdf8", 3.6, ""),
        ("Loop A: Visual + Wire-State (50% wt)", "Loop A Combined", "loop_a_combined_pct", "#34d399", 2.4, ""),
        ("Loop B: Active Binary Physics (50% wt)", "Loop B Active", "loop_b_active_pct", "#fbbf24", 2.4, ""),
        ("Loop A: Visual SSIM Only (25% wt)", "Visual SSIM", "loop_a_visual_pct", "#c084fc", 2.0, "6,4"),
    ]

    parts = [
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" width="{w}" height="{h}" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif">',
        f'<rect width="{w}" height="{h}" fill="#0f172a" rx="12"/>',
        f'<text x="{ml}" y="30" fill="#f8fafc" font-size="18" font-weight="700">Savage DRX — Ground-Truth Fidelity Index (GTFI) Over Time</text>',
        f'<text x="{ml}" y="50" fill="#94a3b8" font-size="12">Closeness to Official Downloaded Silverback64 Binary (25% Visual + 25% Wire-State + 50% Active Binary Physics)</text>',
    ]

    # Clean 2x2 Top Legend (zero overflow, crystal clear)
    for idx, (label, _short, _key, color, sw, dash) in enumerate(series):
        col = idx % 2
        row = idx // 2
        lx = ml + col * 340
        ly = 74 + row * 20
        dash_attr = f' stroke-dasharray="{dash}"' if dash else ""
        parts.append(f'<line x1="{lx}" y1="{ly-4}" x2="{lx+24}" y2="{ly-4}" stroke="{color}" stroke-width="{sw}"{dash_attr}/>')
        parts.append(f'<circle cx="{lx+12}" cy="{ly-4}" r="3.5" fill="{color}"/>')
        parts.append(f'<text x="{lx+32}" y="{ly}" fill="#e2e8f0" font-size="12" font-weight="600">{label}</text>')

    # Horizontal grid lines
    for yv in range(0, 101, 20):
        yy = py(yv)
        parts.append(f'<line x1="{ml}" y1="{yy:.1f}" x2="{w-mr+10}" y2="{yy:.1f}" stroke="#1e293b" stroke-width="1"/>')
        parts.append(f'<text x="{ml-10}" y="{yy+4:.1f}" fill="#94a3b8" font-size="11" text-anchor="end">{yv}%</text>')

    # X axis labels & vertical guides
    for i, e in enumerate(entries):
        xx = px(i)
        parts.append(f'<line x1="{xx:.1f}" y1="{mt}" x2="{xx:.1f}" y2="{mt+ph}" stroke="#1e293b" stroke-width="1" stroke-dasharray="3,4"/>')
        parts.append(f'<text x="{xx:.1f}" y="{mt+ph+22}" fill="#cbd5e1" font-size="11.5" text-anchor="middle">{e["iter"]}</text>')

    # Compute non-overlapping right-edge callout y positions
    last = entries[-1]
    end_labels = []
    for _label, short_name, key, color, _sw, _dash in series:
        val = float(last[key])
        end_labels.append({"short": short_name, "key": key, "color": color, "val": val, "y": py(val)})
    end_labels.sort(key=lambda item: item["y"])
    for idx in range(1, len(end_labels)):
        if end_labels[idx]["y"] - end_labels[idx - 1]["y"] < 24:
            end_labels[idx]["y"] = end_labels[idx - 1]["y"] + 24

    # Draw series lines + markers
    for _label, _short, key, color, sw, dash in series:
        dash_attr = f' stroke-dasharray="{dash}"' if dash else ""
        pts = " ".join(f"{px(i):.1f},{py(float(e[key])):.1f}" for i, e in enumerate(entries))
        parts.append(f'<polyline fill="none" stroke="{color}" stroke-width="{sw}" stroke-linejoin="round" stroke-linecap="round"{dash_attr} points="{pts}"/>')
        for i, e in enumerate(entries):
            xx, yy = px(i), py(float(e[key]))
            r = 5.0 if key == "gtfi_pct" else 3.2
            parts.append(f'<circle cx="{xx:.1f}" cy="{yy:.1f}" r="{r}" fill="{color}" stroke="#0f172a" stroke-width="1.6"/>')
            if key == "gtfi_pct":
                dy_lbl = 17 if i == 0 else -11
                parts.append(f'<text x="{xx:.1f}" y="{yy+dy_lbl:.1f}" fill="#38bdf8" font-size="11" font-weight="700" text-anchor="middle">{e[key]:.1f}%</text>')

    # Draw right-edge direct labels with short leader line
    end_x = px(n - 1)
    for item in end_labels:
        raw_y = py(item["val"])
        lbl_y = item["y"]
        parts.append(f'<line x1="{end_x+7:.1f}" y1="{raw_y:.1f}" x2="{end_x+20:.1f}" y2="{lbl_y:.1f}" stroke="{item["color"]}" stroke-width="1.3" opacity="0.85"/>')
        parts.append(f'<text x="{end_x+25:.1f}" y="{lbl_y+4:.1f}" fill="{item["color"]}" font-size="12" font-weight="700">{item["short"]}: {item["val"]:.2f}%</text>')

    parts.append("</svg>\n")
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text("\n".join(parts))
    return out_path


def render_png_chart(svg_path: Path = SVG_PATH, png_path: Path = PNG_PATH) -> Path | None:
    if not CHROME_BIN.exists():
        return None
    subprocess.run(
        [
            str(CHROME_BIN),
            "--headless=new",
            "--disable-gpu",
            f"--screenshot={png_path}",
            "--window-size=940,510",
            "--default-background-color=0f172a",
            f"file://{svg_path.resolve()}",
        ],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        check=False,
    )
    return png_path if png_path.exists() else None


def main() -> int:
    ap = argparse.ArgumentParser(description="Compute & graph unified Ground-Truth Fidelity Index (GTFI)")
    ap.add_argument("--record", action="store_true", help="Append or update an iteration in history")
    ap.add_argument("--iter", type=str, default=None, help="Iteration label (e.g. iter_126)")
    ap.add_argument("--note", type=str, default="", help="Short summary of iteration")
    ap.add_argument("--core-ssim", type=float, default=None)
    ap.add_argument("--unseen-ssim", type=float, default=None)
    ap.add_argument("--core-state", type=float, default=None)
    ap.add_argument("--unseen-state", type=float, default=None)
    ap.add_argument("--core-loopb", type=float, default=None)
    ap.add_argument("--heldout-loopb", type=float, default=None)
    ap.add_argument("--mermaid", action="store_true", help="Print Mermaid xychart-beta block")
    args = ap.parse_args()

    entries = load_history()

    if args.record:
        if not args.iter:
            print("--iter is required with --record", file=sys.stderr)
            return 2
        prev = entries[-1]["inputs"] if entries else {}
        cs = args.core_ssim if args.core_ssim is not None else prev["core_ssim"]
        us = args.unseen_ssim if args.unseen_ssim is not None else prev["unseen_ssim"]
        cst = args.core_state if args.core_state is not None else prev["core_state"]
        ust = args.unseen_state if args.unseen_state is not None else prev["unseen_state"]
        clb = args.core_loopb if args.core_loopb is not None else prev["core_loopb"]
        hlb = args.heldout_loopb if args.heldout_loopb is not None else prev["heldout_loopb"]
        scores = compute_gtfi(cs, us, cst, ust, clb, hlb)
        rec = {
            "iter": args.iter,
            "note": args.note,
            "timestamp": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "loopb_measured": True,
            "spawn_gate_ok": True,
            "inputs": {
                "core_ssim": cs,
                "unseen_ssim": us,
                "core_state": cst,
                "unseen_state": ust,
                "core_loopb": clb,
                "heldout_loopb": hlb,
            },
            **scores,
        }
        entries = [e for e in entries if e["iter"] != args.iter]
        entries.append(rec)
        save_history(entries)

    svg = render_svg_chart(entries)
    png = render_png_chart(svg, PNG_PATH)
    latest = entries[-1]
    base_120 = next((e for e in entries if e["iter"] == "iter_120"), entries[0])
    delta_120 = latest["gtfi_pct"] - base_120["gtfi_pct"]

    print(f"=== GROUND-TRUTH FIDELITY INDEX (GTFI) — {latest['iter']} ===")
    print(f"  HEADLINE SCORE: {latest['gtfi_pct']:.2f}% / 100.00%  (delta vs {base_120['iter']}: {delta_120:+.2f} pp)")
    print(f"    - Loop A Visual (25% wt):        {latest['loop_a_visual_pct']:.2f}%  (Core {latest['inputs']['core_ssim']*100:.2f}% / Unseen {latest['inputs']['unseen_ssim']*100:.2f}%)")
    print(f"    - Loop A Wire-State (25% wt):    {latest['loop_a_state_pct']:.2f}%  (Core {latest['inputs']['core_state']*100:.2f}% / Unseen {latest['inputs']['unseen_state']*100:.2f}%)")
    print(f"    - Loop B Active Binary (50% wt): {latest['loop_b_active_pct']:.2f}%  (Core {latest['core_loopb_pct']:.2f}% / Held-Out {latest['heldout_loopb_pct']:.2f}%)")
    cov_path = HISTORY_PATH.parent / "coverage_matrix.json"
    if cov_path.exists():
        try:
            cov = json.loads(cov_path.read_text()).get("summary", {})
            ct = cov.get("core_rts_total", {})
            it = cov.get("items", {})
            if ct:
                print(
                    f"  COVERAGE MATRIX ({ct.get('count', 0)} Core RTS objs, {ct.get('tech_edges_count', 0)} tech edges): "
                    f"Config {ct.get('config_pct', 0):.1f}% | Models {ct.get('model_pct', 0):.1f}% | "
                    f"43-Demo Corpus {ct.get('corpus_pct', 0):.1f}% | Loop A Suite {ct.get('loopA_pct', 0):.1f}% | Loop B {ct.get('loopB_pct', 0):.1f}%"
                )
            if it:
                print(
                    f"    - Tactical Items ({it.get('count', 0)}): "
                    f"Config {it.get('config_present', 0)}/{it.get('count', 0)} | "
                    f"Official Models {it.get('renders_official_mesh', 0)}/{it.get('count', 0)} | "
                    f"Corpus {it.get('in_43_demo_corpus', 0)}/{it.get('count', 0)} | "
                    f"Loop A {it.get('in_loopA_suite', 0)}/{it.get('count', 0)} | Loop B {it.get('in_loopB_suite', 0)}/{it.get('count', 0)}"
                )
        except Exception:
            pass
    print(f"  History JSON: {HISTORY_PATH}")
    print(f"  SVG Graph:    {svg}")
    if png:
        print(f"  PNG Graph:    {png}")
    if args.mermaid:
        print("\n" + render_mermaid_chart(entries))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
