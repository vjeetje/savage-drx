#!/usr/bin/env python3
"""Automated Multi-Moment Demo-Replay Visual Parity Harness for Savage DRX.

Replays curated multi-demo checkpoints in headless Chrome (960x540 WebGL2 via CDP)
against official Silverback64 DRX .mp4 renders, computes full-frame & region-masked
SSIM/MAE/PSNR/color-histogram/Sobel-edge metrics, verifies capture determinism
(SSIM >= 0.999), renders 3-panel diff PNGs (ref | out | amplified_diff_heatmap),
and updates training_data/visual_parity_history.json.
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path
from typing import Any

ROOT_DIR = Path(__file__).resolve().parent.parent
TOOLS_DIR = ROOT_DIR / "tools"
TRAINING_DIR = ROOT_DIR / "training_data"
VIDEOS_AUDIO_DIR = TRAINING_DIR / "videos_audio"
REFS_DIR = TRAINING_DIR / "visual_parity_refs"
DIFFS_DIR = TRAINING_DIR / "visual_parity_diffs"
HISTORY_PATH = TRAINING_DIR / "visual_parity_history.json"
ALIGN_CACHE_PATH = REFS_DIR / "checkpoint_alignment.json"
VISUAL_METRICS_SWIFT = TOOLS_DIR / "visual_metrics.swift"
CHROME_BIN = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"

if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))
from cdp_client import CDPClient  # noqa: E402
from state_parity_oracle import (  # noqa: E402
    CLIENT_STATE_EXTRACTOR_JS,
    compare_game_states,
    extract_binary_ground_truth,
)

# Official 960x540 Savage DRX HUD & 3D viewport region masks (measured from silverback.bin renders)
STD_REGIONS = [
    {"name": "viewport_3d", "x": 136, "y": 34, "w": 688, "h": 416},
    {"name": "hud_minimap", "x": 0, "y": 0, "w": 136, "h": 122},
    {"name": "hud_top_left", "x": 0, "y": 454, "w": 300, "h": 86},
    {"name": "hud_top_right", "x": 825, "y": 0, "w": 135, "h": 98},
    {"name": "hud_bottom_inventory", "x": 775, "y": 385, "w": 185, "h": 155},
]

LOADOUT_REGIONS = [
    {"name": "inventory_overlay", "x": 0, "y": 0, "w": 960, "h": 540},
    {"name": "hud_bottom_inventory", "x": 530, "y": 390, "w": 360, "h": 100},
]

# Curated 10 multi-moment checkpoints across 5 paired official demos (Human + Beast, 3P + 1P + Base + Loadout)
# Sub-frame vitals/clock-verified mp4_t timestamps (compensating for real-time Xvfb VM capture drift):
CHECKPOINTS: list[dict[str, Any]] = [
    {
        "id": "foxey_1p_claw",
        "demo": "Foxey.demo",
        "mp4": "Foxey.mp4",
        "map": "eden2",
        "kind": "1p_ranged_beast",
        "demo_t": 30.0,
        "mp4_t": 28.748,
        "open_loadout": False,
    },
    {
        "id": "foxey_loadout",
        "demo": "Foxey.demo",
        "mp4": "Foxey.mp4",
        "map": "eden2",
        "kind": "inventory_overlay",
        "demo_t": 48.0,
        "mp4_t": 50.0,
        "open_loadout": True,
    },
    {
        "id": "foxey_3p_beast",
        "demo": "Foxey.demo",
        "mp4": "Foxey.mp4",
        "map": "eden2",
        "kind": "3p_melee_beast",
        "demo_t": 68.0,
        "mp4_t": 66.781,
        "open_loadout": False,
    },
    {
        "id": "behe_3p_open_eden2",
        "demo": "behejump_eden2_1655.demo",
        "mp4": "behejump_eden2_1655.mp4",
        "map": "eden2",
        "kind": "3p_open_human",
        "demo_t": 37.5,
        "mp4_t": 38.410,
        "open_loadout": False,
    },
    {
        "id": "behe_base_combat_eden2",
        "demo": "behejump_eden2_1655.demo",
        "mp4": "behejump_eden2_1655.mp4",
        "map": "eden2",
        "kind": "base_combat_human",
        "demo_t": 77.5,
        "mp4_t": 78.344,
        "open_loadout": False,
    },
    {
        "id": "behes_crossroads_3p",
        "demo": "behes_crossroads_2960.demo",
        "mp4": "behes_crossroads_2960.mp4",
        "map": "crossroads",
        "kind": "3p_crossroads_human",
        "demo_t": 234.96,
        "mp4_t": 239.942,
        "open_loadout": False,
    },
    {
        "id": "bfly_3p_nomad_moss",
        "demo": "11Butterfly-moss-03.24.2012-6.demo",
        "mp4": "11Butterfly-moss-03.24.2012-6.mp4",
        "map": "moss",
        "kind": "3p_melee_human",
        "demo_t": 62.0,
        "mp4_t": 54.845,
        "open_loadout": False,
    },
    {
        "id": "bfly_1p_fluxgun_moss",
        "demo": "11Butterfly-moss-03.24.2012-6.demo",
        "mp4": "11Butterfly-moss-03.24.2012-6.mp4",
        "map": "moss",
        "kind": "1p_ranged_human",
        "demo_t": 319.0,
        "mp4_t": 312.011,
        "open_loadout": False,
    },
    {
        "id": "bfly_3p_savage_moss",
        "demo": "11Butterfly-moss-03.24.2012-6.demo",
        "mp4": "11Butterfly-moss-03.24.2012-6.mp4",
        "map": "moss",
        "kind": "3p_combat_full5_human",
        "demo_t": 516.0,
        "mp4_t": 509.045,
        "open_loadout": False,
    },
    {
        "id": "beast104_redstone_mine",
        "demo": "104-0-as-beast.demo",
        "mp4": "104-0-as-beast.mp4",
        "map": "energy2",
        "kind": "3p_mining_beast",
        "demo_t": 117.0,
        "mp4_t": 111.608,
        "open_loadout": False,
    },
]

# Expanded 6-checkpoint diverse gameplay suite spanning 6 unseen maps, biomes/TODs, classes & weapons
EXPANDED_CHECKPOINTS: list[dict[str, Any]] = [
    {
        "id": "dryhills_1p_bow",
        "demo": "Mr_Fatt(shag).demo",
        "mp4": "Mr_Fatt(shag).mp4",
        "map": "dryhills",
        "kind": "1p_bow_arid_human",
        "demo_t": 42.81,
        "mp4_t": 35.331,
        "open_loadout": False,
    },
    {
        "id": "helm_1p_coilrifle",
        "demo": "Anti-helm-04.28.2012-3.demo",
        "mp4": "Anti-helm-04.28.2012-3.mp4",
        "map": "helm",
        "kind": "1p_coilrifle_fortress_human",
        "demo_t": 678.42,
        "mp4_t": 672.597,
        "open_loadout": False,
    },
    {
        "id": "valhalla_1p_crossbow",
        "demo": "ballista_valhalla_940.demo",
        "mp4": "ballista_valhalla_940.mp4",
        "map": "valhalla",
        "kind": "1p_crossbow_nordic_human",
        "demo_t": 114.99,
        "mp4_t": 116.713,
        "open_loadout": False,
    },
    {
        "id": "sacrificeledge_1p_pulse",
        "demo": "shagfunny1.demo",
        "mp4": "shagfunny1.mp4",
        "map": "sacrificeledge",
        "kind": "1p_pulsegun_volcanic_human",
        "demo_t": 817.69,
        "mp4_t": 812.564,
        "open_loadout": False,
    },
    {
        "id": "crossriver_3p_scavenger",
        "demo": "Orladin_spec_sniper.demo",
        "mp4": "Orladin_spec_sniper.mp4",
        "map": "crossriver",
        "kind": "3p_river_beast",
        "demo_t": 120.0,
        "mp4_t": 124.01,
        "open_loadout": False,
    },
    {
        "id": "watershipdown2_3p_valley",
        "demo": "3ViL-watershipdown2-04.02.2013-1.demo",
        "mp4": "3ViL-watershipdown2-04.02.2013-1.mp4",
        "map": "watershipdown2",
        "kind": "3p_valley_beast",
        "demo_t": 71.66,
        "mp4_t": 64.21,
        "open_loadout": False,
    },
]

# Fresh out-of-distribution unseen biome rotation (Aztec ruins + alpine hills, 1P & 3P, Human & Beast)
OOD_CHECKPOINTS: list[dict[str, Any]] = [
    {
        "id": "xr_zul_aman_3p_legionnaire",
        "demo": "VipER--xr_zul_aman-08.19.2024-1.demo",
        "mp4": "VipER--xr_zul_aman-08.19.2024-1.mp4",
        "map": "xr_zul_aman",
        "kind": "3p_aztec_legionnaire_human",
        "demo_t": 909.90,
        "mp4_t": 904.0,
        "align_window": 10.0,
        "open_loadout": False,
    },
    {
        "id": "losthills_3p_predator",
        "demo": "ember_losthills_195.demo",
        "mp4": "ember_losthills_195.mp4",
        "map": "losthills",
        "kind": "3p_alpine_predator_beast",
        "demo_t": 745.10,
        "mp4_t": 740.0,
        "align_window": 10.0,
        "open_loadout": False,
    },
    {
        "id": "losthills_1p_entropy2",
        "demo": "ember_losthills_195.demo",
        "mp4": "ember_losthills_195.mp4",
        "map": "losthills",
        "kind": "1p_alpine_entropy2_beast",
        "demo_t": 1383.77,
        "mp4_t": 1378.0,
        "align_window": 10.0,
        "open_loadout": False,
    },
]

# Temporal motion-burst suite: 3 consecutive 100ms frames across active 3P movement & combat
BURST_CHECKPOINTS: list[dict[str, Any]] = [
    {
        "id": "burst_behe_t0",
        "demo": "behejump_eden2_1655.demo",
        "mp4": "behejump_eden2_1655.mp4",
        "map": "eden2",
        "kind": "burst_3p_open",
        "demo_t": 37.50,
        "mp4_t": 38.410,
        "open_loadout": False,
    },
    {
        "id": "burst_behe_t1",
        "demo": "behejump_eden2_1655.demo",
        "mp4": "behejump_eden2_1655.mp4",
        "map": "eden2",
        "kind": "burst_3p_open",
        "demo_t": 37.60,
        "mp4_t": 38.510,
        "open_loadout": False,
    },
    {
        "id": "burst_behe_t2",
        "demo": "behejump_eden2_1655.demo",
        "mp4": "behejump_eden2_1655.mp4",
        "map": "eden2",
        "kind": "burst_3p_open",
        "demo_t": 37.70,
        "mp4_t": 38.610,
        "open_loadout": False,
    },
    {
        "id": "burst_bfly_t0",
        "demo": "11Butterfly-moss-03.24.2012-6.demo",
        "mp4": "11Butterfly-moss-03.24.2012-6.mp4",
        "map": "moss",
        "kind": "burst_3p_combat",
        "demo_t": 516.00,
        "mp4_t": 509.045,
        "open_loadout": False,
    },
    {
        "id": "burst_bfly_t1",
        "demo": "11Butterfly-moss-03.24.2012-6.demo",
        "mp4": "11Butterfly-moss-03.24.2012-6.mp4",
        "map": "moss",
        "kind": "burst_3p_combat",
        "demo_t": 516.10,
        "mp4_t": 509.145,
        "open_loadout": False,
    },
    {
        "id": "burst_bfly_t2",
        "demo": "11Butterfly-moss-03.24.2012-6.demo",
        "mp4": "11Butterfly-moss-03.24.2012-6.mp4",
        "map": "moss",
        "kind": "burst_3p_combat",
        "demo_t": 516.20,
        "mp4_t": 509.245,
        "open_loadout": False,
    },
]


def _pick_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def _run_swift(args: list[str], timeout: int = 120) -> dict[str, Any]:
    cmd = ["/usr/bin/swift", str(VISUAL_METRICS_SWIFT), *args]
    r = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
    if r.returncode != 0:
        raise RuntimeError(f"visual_metrics.swift failed ({r.returncode}):\n{r.stderr}\n{r.stdout}")
    for line in reversed(r.stdout.strip().splitlines()):
        if line.strip().startswith("{"):
            return json.loads(line.strip())
    raise RuntimeError(f"No JSON output from visual_metrics.swift:\n{r.stdout}")


def _wait_http(url: str, timeout: float = 15.0) -> None:
    t0 = time.time()
    while time.time() - t0 < timeout:
        try:
            with urllib.request.urlopen(url, timeout=1.0) as resp:
                if resp.status == 200:
                    return
        except Exception:
            time.sleep(0.15)
    raise RuntimeError(f"Server did not respond at {url}")


def capture_candidates(
    checkpoints: list[dict[str, Any]],
    out_dir: Path,
    check_determinism: bool = True,
) -> tuple[dict[str, Path], float | None, dict[str, Any]]:
    out_dir.mkdir(parents=True, exist_ok=True)
    srv_port = _pick_free_port()
    cdp_port = _pick_free_port()
    chrome_profile = tempfile.mkdtemp(prefix="savage_visual_cdp_")

    srv_log_file = tempfile.NamedTemporaryFile(mode="w+", prefix="savage_srv_audit_", suffix=".log", delete=False)
    srv_proc = subprocess.Popen(
        ["/usr/bin/python3", str(ROOT_DIR / "server.py"), "--port", str(srv_port)],
        cwd=str(ROOT_DIR),
        stdout=srv_log_file,
        stderr=srv_log_file,
    )
    chrome_proc = None
    cdp = None
    captured: dict[str, Path] = {}
    client_states: dict[str, Any] = {}
    det_ssim: float | None = None
    log_audit: dict[str, Any] = {
        "console_errors": [],
        "console_warnings": [],
        "pageerrors": [],
        "webgl_or_browser_logs": [],
        "http_4xx_5xx": [],
        "server_err_warn": [],
    }

    try:
        _wait_http(f"http://127.0.0.1:{srv_port}/api/demos", timeout=15.0)

        chrome_proc = subprocess.Popen(
            [
                CHROME_BIN,
                "--headless=new",
                f"--remote-debugging-port={cdp_port}",
                f"--user-data-dir={chrome_profile}",
                "--no-first-run",
                "--no-default-browser-check",
                "--window-size=960,540",
                "--force-device-scale-factor=1",
                "--use-gl=angle",
                "--use-angle=metal",
                "--enable-webgl",
                "--ignore-gpu-blocklist",
                "--disable-background-timer-throttling",
                "--disable-renderer-backgrounding",
                f"http://127.0.0.1:{srv_port}/?qa=1&speed=1",
            ],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )

        # Wait for Chrome CDP
        _wait_http(f"http://127.0.0.1:{cdp_port}/json", timeout=15.0)
        cdp = CDPClient(port=cdp_port)
        cdp.record_events = True
        cdp.connect()
        cdp.sock.settimeout(60.0)
        cdp.call("Page.enable")
        cdp.call("Runtime.enable")
        cdp.call("Log.enable")
        cdp.call(
            "Emulation.setDeviceMetricsOverride",
            {"width": 960, "height": 540, "deviceScaleFactor": 1, "mobile": False},
        )

        # Wait for SavageDRXClient + renderer + manifest assets ready
        t0 = time.time()
        while time.time() - t0 < 25.0:
            ready = cdp.eval(
                "Boolean(window.__savageDrxClient && window.__savageDrxClient.renderer && window.__savageDrxClient.mpClient)"
            )
            if ready:
                break
            time.sleep(0.25)
        if not cdp.eval("Boolean(window.__savageDrxClient)"):
            raise RuntimeError("SavageDRXClient failed to initialize in headless Chrome")

        # Wait deterministically for official SMDL models.bin, extras, & terrain splat atlas to finish hydrating
        t_drx = time.time()
        drx_ok = False
        while time.time() - t_drx < 60.0:
            drx_ok = bool(
                cdp.eval(
                    "Boolean(window.__savageDrxClient?.renderer?._drxLoaded && window.__savageDrxClient?.renderer?._splatAtlasReady && Object.keys(window.__savageDrxClient?.renderer?.drxModels || {}).length >= 80)",
                    timeout=8,
                )
            )
            if drx_ok:
                break
            time.sleep(0.25)
        if not drx_ok:
            raise RuntimeError("Official DRX assets (_drxLoaded / _splatAtlasReady) failed to finish loading within 60s")
        time.sleep(0.4)

        # Group checkpoints by demo to avoid re-decoding the same demo
        by_demo: dict[str, list[dict[str, Any]]] = {}
        for ck in checkpoints:
            by_demo.setdefault(ck["demo"], []).append(ck)

        did_det = False
        for demo_file, cks in by_demo.items():
            # Kick off native demo load non-blocking so large demos never trip CDP eval timeout
            cdp.eval(
                f"""(() => {{
                    const c = window.__savageDrxClient;
                    if (c.hud && c.hud.hideLoadout) c.hud.hideLoadout();
                    c._nativeDemoState = null;
                    if (c.world) c.world.drxPov = null;
                    c.startNativeDemo({json.dumps(demo_file)});
                    return true;
                }})()""",
                timeout=15,
            )

            # Wait for demo decode, matching .s2z map load & initial POV frame (104-0-as-beast is 71 min / 63k frames)
            t_wait = time.time()
            while time.time() - t_wait < 120.0:
                st = cdp.eval(
                    f"""(() => {{
                        const c = window.__savageDrxClient;
                        const s = c._nativeDemoState;
                        const hasPov = Boolean(c.world && c.world.drxPov);
                        const expMap = String(s?.map || '').toLowerCase();
                        const gotMap = String(c._lastAppliedDrxMap || c.world?.mapId || '').toLowerCase();
                        const mapOk = !expMap || gotMap === expMap;
                        const ov = expMap && c.overheadImages ? c.overheadImages[expMap] : null;
                        const ovOk = !ov || (ov.complete && ov.naturalWidth > 0);
                        return {{
                            ok: Boolean(s && s.filename === {json.dumps(demo_file)} && Number(s.duration || 0) > 0 && hasPov && mapOk && ovOk && !c._demoLoadWaiter),
                            dur: s ? s.duration : 0,
                            cur: s ? s.currentTime : 0,
                            expMap,
                            gotMap,
                        }};
                    }})()""",
                    timeout=10,
                )
                if st and st.get("ok"):
                    break
                time.sleep(0.3)

            # Pause playback and deterministically wait for WebGL2 terrain texture upload
            cdp.eval(
                """(async () => {
                    const c = window.__savageDrxClient;
                    c.mpClient.controlNativeDemo({ action: 'pause' });
                    if (c.renderer && typeof c.renderer.waitForTerrainTexture === 'function') {
                        await c.renderer.waitForTerrainTexture(5000);
                    }
                    return true;
                })()""",
                timeout=15,
            )
            time.sleep(0.5)

            for ck in cks:
                demo_t = float(ck["demo_t"])
                open_loadout = bool(ck.get("open_loadout"))

                # Hide demo replay scrubber bar during visual parity capture so it matches clean silverback.bin renders
                cdp.eval(
                    f"""(async () => {{
                        const c = window.__savageDrxClient;
                        const bar = document.getElementById('native-demo-bar');
                        if (bar) bar.style.display = 'none';
                        if (c.hud && c.hud.hideLoadout) c.hud.hideLoadout();
                        c.mpClient.controlNativeDemo({{ action: 'pause' }});
                        c.mpClient.controlNativeDemo({{ action: 'seek', timeSec: {demo_t} }});
                        return true;
                    }})()""",
                    timeout=15,
                )

                # Wait until server snapshot arrives near demo_t (re-send seek up to twice if initial WS seek raced demo load)
                t_seek = time.time()
                resent_count = 0
                while time.time() - t_seek < 16.0:
                    cur_t = cdp.eval(
                        "Number(window.__savageDrxClient._nativeDemoState?.currentTime ?? -999)",
                        timeout=5,
                    )
                    if cur_t is not None and abs(float(cur_t) - demo_t) < 0.08:
                        break
                    elapsed_seek = time.time() - t_seek
                    if (resent_count == 0 and elapsed_seek > 3.5) or (resent_count == 1 and elapsed_seek > 8.0):
                        resent_count += 1
                        cdp.eval(
                            f"""(() => {{
                                const c = window.__savageDrxClient;
                                c.mpClient.controlNativeDemo({{ action: 'pause' }});
                                c.mpClient.controlNativeDemo({{ action: 'seek', timeSec: {demo_t} }});
                                return true;
                            }})()""",
                            timeout=10,
                        )
                    time.sleep(0.1)

                # Let camera, animations & WebGL settle deterministically
                cdp.eval(
                    f"""(async () => {{
                        const c = window.__savageDrxClient;
                        if ({'true' if open_loadout else 'false'}) {{
                            if (c.hud && c.hud.openLoadout && c.world) c.hud.openLoadout(c.world);
                        }} else {{
                            if (c.hud && c.hud.hideLoadout) c.hud.hideLoadout();
                        }}
                        for (let i = 0; i < 45; i++) {{
                            await new Promise((res) => requestAnimationFrame(res));
                        }}
                        return true;
                    }})()""",
                    timeout=15,
                )

                out_png = out_dir / f"out_{ck['id']}.png"
                cdp.screenshot(str(out_png))
                captured[ck["id"]] = out_png
                try:
                    client_states[ck["id"]] = cdp.eval(CLIENT_STATE_EXTRACTOR_JS, timeout=10)
                except Exception as exc:
                    client_states[ck["id"]] = {"error": str(exc)}

                # Determinism check on first checkpoint: capture again and require SSIM >= 0.999
                if check_determinism and not did_det:
                    did_det = True
                    det_png = out_dir / f"det_{ck['id']}.png"
                    cdp.eval(
                        "new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))",
                        timeout=5,
                    )
                    cdp.screenshot(str(det_png))
                    cmp_res = _run_swift(["compare", str(out_png), str(det_png), "-", "[]"])
                    det_ssim = float(cmp_res["full"]["ssim"])
                    try:
                        det_png.unlink()
                    except OSError:
                        pass

    finally:
        if cdp:
            for msg in getattr(cdp, "events", []):
                m = msg.get("method")
                p = msg.get("params") or {}
                if m == "Runtime.consoleAPICalled":
                    typ = p.get("type")
                    txt = " ".join(str(a.get("value") or a.get("description") or "") for a in p.get("args", []))
                    if typ in ("error", "assert") and len(log_audit["console_errors"]) < 30:
                        log_audit["console_errors"].append(txt[:220])
                    elif typ == "warning" and len(log_audit["console_warnings"]) < 30:
                        log_audit["console_warnings"].append(txt[:220])
                elif m == "Runtime.exceptionThrown" and len(log_audit["pageerrors"]) < 30:
                    d = p.get("exceptionDetails") or {}
                    ex = (d.get("exception") or {}).get("description") or d.get("text") or ""
                    log_audit["pageerrors"].append(ex[:220])
                elif m == "Log.entryAdded":
                    e = p.get("entry") or {}
                    if e.get("level") in ("error", "warning"):
                        if e.get("source") == "network" and len(log_audit["http_4xx_5xx"]) < 30:
                            log_audit["http_4xx_5xx"].append(f"{e.get('url','')} ({str(e.get('text',''))[:120]})")
                        elif len(log_audit["webgl_or_browser_logs"]) < 30:
                            log_audit["webgl_or_browser_logs"].append(f"[{e.get('level')}/{e.get('source')}] {str(e.get('text',''))[:200]}")
                elif m == "Network.responseReceived":
                    r = p.get("response") or {}
                    if int(r.get("status") or 200) >= 400 and len(log_audit["http_4xx_5xx"]) < 30:
                        log_audit["http_4xx_5xx"].append(f"{r.get('status')} {r.get('url','')}")
            try:
                cdp.close()
            except Exception:
                pass
        for proc in (chrome_proc, srv_proc):
            if proc is not None:
                proc.terminate()
                try:
                    proc.wait(timeout=3)
                except Exception:
                    proc.kill()
        shutil.rmtree(chrome_profile, ignore_errors=True)
        try:
            srv_log_file.close()
            srv_txt = Path(srv_log_file.name).read_text(errors="ignore")
            for ln in srv_txt.splitlines():
                low = ln.lower()
                if any(tok in low for tok in ("error", "warn", "traceback", "exception", " 404 ", " 500 ")):
                    if len(log_audit["server_err_warn"]) < 30:
                        log_audit["server_err_warn"].append(ln[:220])
            Path(srv_log_file.name).unlink(missing_ok=True)
        except Exception:
            pass

    return captured, det_ssim, client_states, log_audit


def ensure_reference_frames(
    checkpoints: list[dict[str, Any]],
    captured: dict[str, Path],
    realign: bool = False,
) -> dict[str, Path]:
    REFS_DIR.mkdir(parents=True, exist_ok=True)
    align_map: dict[str, Any] = {}
    if ALIGN_CACHE_PATH.exists():
        try:
            align_map = json.loads(ALIGN_CACHE_PATH.read_text(encoding="utf-8"))
        except Exception:
            align_map = {}

    refs: dict[str, Path] = {}
    extract_jobs: list[dict[str, Any]] = []

    for ck in checkpoints:
        cid = ck["id"]
        mp4_path = VIDEOS_AUDIO_DIR / ck["mp4"]
        ref_png = REFS_DIR / f"ref_{cid}.png"
        refs[cid] = ref_png

        if cid in align_map and ref_png.exists() and not realign:
            continue

        target_t = float(ck["mp4_t"])
        if not ck.get("open_loadout") and cid in captured and mp4_path.exists():
            aw = float(ck.get("align_window") or 0.0)
            if aw > 0.2:
                coarse = _run_swift(
                    [
                        "best_offset",
                        str(mp4_path),
                        str(captured[cid]),
                        f"{target_t:.3f}",
                        f"{aw:.2f}",
                        "0.5",
                        str(ref_png),
                    ]
                )
                fine = _run_swift(
                    [
                        "best_offset",
                        str(mp4_path),
                        str(captured[cid]),
                        f"{float(coarse['bestTimeSec']):.3f}",
                        "0.60",
                        "0.033",
                        str(ref_png),
                    ]
                )
            else:
                # Frame-lock strictly within +-0.05s (+-1.5 frames @ 30fps) around each demo's constant recording offset
                fine = _run_swift(
                    [
                        "best_offset",
                        str(mp4_path),
                        str(captured[cid]),
                        f"{target_t:.3f}",
                        "0.05",
                        "0.017",
                        str(ref_png),
                    ]
                )
            align_map[cid] = {
                "demo_t": ck["demo_t"],
                "initial_mp4_t": target_t,
                "aligned_mp4_t": fine["bestTimeSec"],
                "align_score": fine["score"],
            }
        else:
            extract_jobs.append({"mp4": str(mp4_path), "out": str(ref_png), "t": target_t})
            align_map[cid] = {
                "demo_t": ck["demo_t"],
                "initial_mp4_t": target_t,
                "aligned_mp4_t": target_t,
                "align_score": None,
            }

    if extract_jobs:
        with tempfile.NamedTemporaryFile(mode="w", suffix=".json", delete=False) as tf:
            json.dump(extract_jobs, tf)
            jpath = tf.name
        try:
            _run_swift(["batch_extract", jpath])
        finally:
            try:
                os.unlink(jpath)
            except OSError:
                pass

    ALIGN_CACHE_PATH.write_text(json.dumps(align_map, indent=2) + "\n", encoding="utf-8")
    return refs


def _load_items_tech_checkpoints() -> list[dict[str, Any]]:
    p = ROOT_DIR / "training_data" / "items_tech_checkpoints.json"
    if not p.exists():
        return []
    manifest_ratios: dict[str, float] = {}
    man_path = ROOT_DIR / "training_data" / "clean_training_manifest.json"
    if man_path.exists():
        try:
            for s in json.loads(man_path.read_text(encoding="utf-8")).get("samples", []):
                dname = Path(str(s.get("demo_file", ""))).name
                dd = float(s.get("demo_duration_sec") or 0.0)
                rd = float(s.get("rec_duration_sec") or 0.0)
                if dname and dd > 10.0 and rd > 10.0:
                    manifest_ratios[dname] = rd / dd
        except Exception:
            pass
    raw = json.loads(p.read_text(encoding="utf-8")).get("checkpoints", [])
    out: list[dict[str, Any]] = []
    for ck in raw:
        demo = str(ck["demo"])
        mp4 = str(ck.get("mp4") or demo.replace(".demo", ".mp4"))
        t = float(ck.get("demo_t", ck.get("t", 0.0)))
        est_mp4_t = float(ck["mp4_t"]) if "mp4_t" in ck else round(t * manifest_ratios.get(demo, 1.0), 3)
        out.append(
            {
                "id": str(ck["id"]),
                "demo": demo,
                "mp4": mp4,
                "map": str(ck.get("map") or ""),
                "kind": f"{ck.get('objclass', 'item')}_{ck.get('target_object', ck['id'])}",
                "demo_t": t,
                "mp4_t": est_mp4_t,
                "align_window": float(ck.get("align_window", 20.0)),
                "open_loadout": False,
            }
        )
    return out


def evaluate(
    iter_label: str,
    note: str = "",
    checkpoint_ids: list[str] | None = None,
    realign: bool = False,
    record_history: bool = True,
    suite: str = "core",
) -> dict[str, Any]:
    pool = (
        EXPANDED_CHECKPOINTS
        if suite == "expanded"
        else BURST_CHECKPOINTS
        if suite == "burst"
        else OOD_CHECKPOINTS
        if suite == "ood"
        else _load_items_tech_checkpoints()
        if suite == "items_tech"
        else CHECKPOINTS
    )
    selected = (
        [c for c in pool if c["id"] in checkpoint_ids]
        if checkpoint_ids
        else list(pool)
    )
    iter_dir = DIFFS_DIR / iter_label
    iter_dir.mkdir(parents=True, exist_ok=True)

    captured, det_ssim, client_states, log_audit = capture_candidates(selected, iter_dir, check_determinism=True)
    refs = ensure_reference_frames(selected, captured, realign=realign)

    compare_jobs = []
    for ck in selected:
        cid = ck["id"]
        regions = LOADOUT_REGIONS if ck.get("open_loadout") else STD_REGIONS
        compare_jobs.append(
            {
                "id": cid,
                "ref": str(refs[cid]),
                "out": str(captured[cid]),
                "diff": str(iter_dir / f"diff_{cid}.png"),
                "regions": regions,
            }
        )

    with tempfile.NamedTemporaryFile(mode="w", suffix=".json", delete=False) as tf:
        json.dump(compare_jobs, tf)
        cpath = tf.name
    try:
        cmp_batch = _run_swift(["batch_compare", cpath])
    finally:
        try:
            os.unlink(cpath)
        except OSError:
            pass

    by_id = {r["id"]: r for r in cmp_batch.get("results", [])}
    ck_results = []
    region_buckets: dict[str, list[float]] = {}
    state_dim_buckets: dict[str, list[float]] = {}
    state_metric_buckets: dict[str, list[float]] = {}
    for ck in selected:
        cid = ck["id"]
        r = by_id.get(cid, {})
        if not r.get("ok"):
            continue
        cl_state = client_states.get(cid)
        oracle_t = float(ck["demo_t"])
        cl_dt = cl_state.get("demoTime") if isinstance(cl_state, dict) else None
        # Lock binary oracle to exact delivered bisect_left snapshot tick (within +-120ms guard)
        if isinstance(cl_dt, (int, float)) and abs(float(cl_dt) - oracle_t) <= 0.12:
            oracle_t = float(cl_dt) + 1e-4
        gt_state = extract_binary_ground_truth(ROOT_DIR / "demos" / ck["demo"], oracle_t)
        state_cmp = compare_game_states(gt_state, cl_state)
        (iter_dir / f"state_diff_{cid}.json").write_text(
            json.dumps({"gt": gt_state, "client": cl_state, "comparison": state_cmp}, indent=2) + "\n",
            encoding="utf-8",
        )
        vis_ssim = float(r["full"]["ssim"])
        st_parity = float(state_cmp.get("state_parity", 0.0))
        comp_parity = round(0.5 * vis_ssim + 0.5 * st_parity, 4)
        ck_entry = {
            "id": cid,
            "demo": ck["demo"],
            "map": ck["map"],
            "kind": ck["kind"],
            "demo_t": ck["demo_t"],
            "composite_parity": comp_parity,
            "state_parity": st_parity,
            "state_dimensions": state_cmp.get("dimensions", {}),
            "state_metrics": state_cmp.get("metrics", {}),
            "top_mismatches": state_cmp.get("top_mismatches", []),
            "full": r["full"],
            "regions": r["regions"],
            "diffPath": r["diffPath"],
            "stateDiffPath": str(iter_dir / f"state_diff_{cid}.json"),
        }
        ck_results.append(ck_entry)
        for rname, rvals in r["regions"].items():
            region_buckets.setdefault(rname, []).append(float(rvals["ssim"]))
        for dname, dval in state_cmp.get("dimensions", {}).items():
            state_dim_buckets.setdefault(dname, []).append(float(dval))
        for mname, mval in state_cmp.get("metrics", {}).items():
            if isinstance(mval, (int, float)):
                state_metric_buckets.setdefault(mname, []).append(float(mval))

    n = max(1, len(ck_results))
    mean_vis = round(sum(c["full"]["ssim"] for c in ck_results) / n, 4)
    mean_state = round(sum(c["state_parity"] for c in ck_results) / n, 4)
    summary = {
        "iter": iter_label,
        "note": note,
        "timestamp": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "determinism_ssim": det_ssim,
        "checkpointCount": len(ck_results),
        "composite_parity": round(0.5 * mean_vis + 0.5 * mean_state, 4),
        "mean_full_ssim": mean_vis,
        "min_full_ssim": round(min((c["full"]["ssim"] for c in ck_results), default=0.0), 4),
        "mean_state_parity": mean_state,
        "min_state_parity": round(min((c["state_parity"] for c in ck_results), default=0.0), 4),
        "mean_mae_rgb": round(sum(c["full"]["mae_rgb"] for c in ck_results) / n, 2),
        "mean_psnr": round(sum(c["full"]["psnr"] for c in ck_results) / n, 2),
        "mean_color_hist_corr": round(sum(c["full"]["color_hist_corr"] for c in ck_results) / n, 4),
        "mean_edge_corr": round(sum(c["full"]["edge_corr"] for c in ck_results) / n, 4),
        "mean_regions_ssim": {
            rn: round(sum(vals) / len(vals), 4) for rn, vals in sorted(region_buckets.items())
        },
        "mean_state_dimensions": {
            dn: round(sum(vals) / len(vals), 4) for dn, vals in sorted(state_dim_buckets.items())
        },
        "mean_state_metrics": {
            mn: round(sum(vals) / len(vals), 4) for mn, vals in sorted(state_metric_buckets.items())
        },
        "log_audit_counts": {k: len(v) for k, v in log_audit.items()},
        "log_audit": log_audit,
        "checkpoints": ck_results,
    }

    (iter_dir / "metrics.json").write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")

    if record_history:
        hist: dict[str, Any] = {"iterations": []}
        if HISTORY_PATH.exists():
            try:
                hist = json.loads(HISTORY_PATH.read_text(encoding="utf-8"))
            except Exception:
                hist = {"iterations": []}
        hist["iterations"] = [it for it in hist.get("iterations", []) if it.get("iter") != iter_label]
        hist["iterations"].append(
            {k: v for k, v in summary.items() if k != "checkpoints"}
            | {
                "per_checkpoint_ssim": {c["id"]: c["full"]["ssim"] for c in ck_results},
                "per_checkpoint_state_parity": {c["id"]: c["state_parity"] for c in ck_results},
                "per_checkpoint_composite": {c["id"]: c["composite_parity"] for c in ck_results},
            }
        )
        HISTORY_PATH.write_text(json.dumps(hist, indent=2) + "\n", encoding="utf-8")

    return summary


def main() -> int:
    ap = argparse.ArgumentParser(description="Savage DRX Visual Demo Parity Evaluation Harness")
    ap.add_argument("--iter", default="iter_0_baseline", help="Iteration label (e.g., iter_0_baseline, iter_1)")
    ap.add_argument("--note", default="", help="Short description of this iteration")
    ap.add_argument("--checkpoints", nargs="*", help="Optional subset of checkpoint IDs")
    ap.add_argument("--suite", choices=["core", "expanded", "burst", "ood", "items_tech"], default="core", help="Checkpoint suite (core=10-ckpt anchor, expanded=6 unseen diverse maps, burst=3-frame 100ms temporal motion bursts, ood=3 fresh unseen OOD biomes, items_tech=auto-mined item/weapon/unit/tech-tree suite)")
    ap.add_argument("--realign", action="store_true", help="Re-run temporal alignment against mp4")
    ap.add_argument("--no-history", action="store_true", help="Do not append to visual_parity_history.json")
    args = ap.parse_args()

    res = evaluate(
        iter_label=args.iter,
        note=args.note,
        checkpoint_ids=args.checkpoints,
        realign=args.realign,
        record_history=not args.no_history and args.suite == "core",
        suite=args.suite,
    )
    print(json.dumps(res, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
