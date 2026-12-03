#!/usr/bin/env python3
"""Cloudtop Official Silverback64 Recorder:
1) `beast_early`: Early-game Beast Loadout (Team 2, g_allunitsavailable 0, g_allweaponsavailable 0),
   Scavenger spawn at Beast Lair, RMB leap, Spit ranged shot, and melee combo.
2) `human_tech_items`: Human Tech-Tree Progression & Slot 3-5 Tactical Items
   (T0 early loadout -> researchobject Armory/Crossbow/Medkit/Savage/DemoPack -> purchase -> spawn & use).

Records BOTH an authoritative `.demo` wire trace AND a synchronized 960x540 H.264 `.mp4`
plus keyframe PNGs directly from `silverback.bin` + `game64.so` on Cloudtop.
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CLOUDTOP_HOST = "xrasschaert.c.googlers.com"
REMOTE_RUNNER = "/tmp/cloudtop_beast_tech_runner.py"

REMOTE_SCRIPT = r'''#!/usr/bin/env python3
import ctypes
import json
import os
import shutil
import subprocess
import sys
import time

cfg = json.loads(sys.argv[1])
scenario = cfg["scenario"]
disp = cfg.get("disp", ":96")

X11 = ctypes.cdll.LoadLibrary("libX11.so.6")
Xtst = ctypes.cdll.LoadLibrary("libXtst.so.6")
X11.XOpenDisplay.argtypes = [ctypes.c_char_p]
X11.XOpenDisplay.restype = ctypes.c_void_p
X11.XStringToKeysym.argtypes = [ctypes.c_char_p]
X11.XStringToKeysym.restype = ctypes.c_ulong
X11.XKeysymToKeycode.argtypes = [ctypes.c_void_p, ctypes.c_ulong]
X11.XKeysymToKeycode.restype = ctypes.c_uint
Xtst.XTestFakeKeyEvent.argtypes = [ctypes.c_void_p, ctypes.c_uint, ctypes.c_int, ctypes.c_ulong]
Xtst.XTestFakeButtonEvent.argtypes = [ctypes.c_void_p, ctypes.c_uint, ctypes.c_int, ctypes.c_ulong]
X11.XFlush.argtypes = [ctypes.c_void_p]
X11.XCloseDisplay.argtypes = [ctypes.c_void_p]

DIR = os.path.expanduser("~/savage-drx-render/client/savage-drx-client_2025.01.28-2")
DBGLOG = os.path.expanduser("~/.local/share/savagedrx/debug.log")
DEMO_NAME = f"scen_{scenario}"
DEMO_PATH = os.path.expanduser(f"~/.local/share/savagedrx/demos/{DEMO_NAME}.demo")
OUT_DIR = f"/tmp/{DEMO_NAME}"
if os.path.exists(OUT_DIR):
    shutil.rmtree(OUT_DIR)
os.makedirs(OUT_DIR, exist_ok=True)
if os.path.exists(DBGLOG):
    os.remove(DBGLOG)
if os.path.exists(DEMO_PATH):
    os.remove(DEMO_PATH)

xvfb = subprocess.Popen(
    ["Xvfb", disp, "-screen", "0", "960x540x24", "-ac", "+extension", "GLX", "+extension", "XTEST", "+render", "-noreset"],
    stdout=open(f"{OUT_DIR}/xvfb.log", "w"),
    stderr=subprocess.STDOUT,
)
time.sleep(0.8)

env = os.environ.copy()
env["DISPLAY"] = disp
env["LD_LIBRARY_PATH"] = f"{DIR}/libs:{DIR}/libs/engines-1.1"
env["LIBGL_ALWAYS_SOFTWARE"] = "1"
env["LP_NUM_THREADS"] = "8"

init_cfg = os.path.join(DIR, "game", "scen_bt_init.cfg")
with open(init_cfg, "w") as f:
    f.write("set g_allunitsavailable 0\n")
    f.write("set g_allweaponsavailable 0\n")
    f.write("set sv_respawnNPCs 1\n")
    f.write("set sv_cheats 1\n")

if scenario == "beast_early_loadout_npc":
    binds = (
        f"bind f6 \"demorecord {DEMO_NAME}\"; "
        "bind f7 \"demostop; quit\"; "
        "bind f8 \"team 2; cl_showLobby 0\"; "
        "bind f9 \"unit beast_scavenger; spawnfrom -1\"; "
        "bind f10 \"set cl_showLobby 0; startmatch\"; "
    )
    total_dur = 18.0
elif scenario == "commander_build_tech":
    # Real-binary building + research stream: cheat `spawnbuilding <team> <name> <percent> <x> <y> <angle>` (SB coords near
    # the Stronghold at DRX (85.5,110.3)) + researchobject unlocks, viewed from a spawned Savage. (`request_commander` /
    # `spawn_bld` are NOT console verbs: probe showed "Unknown command"; election is `callvote elect <name>`.)
    binds = (
        f"bind f6 \"demorecord {DEMO_NAME}\"; "
        "bind f7 \"demostop; quit\"; "
        "bind f8 \"team 1; cl_showLobby 0\"; "
        "bind f9 \"unit human_savage; spawnfrom -1\"; "
        "bind f10 \"set cl_showLobby 0; startmatch\"; "
        "bind f11 \"spawnbuilding 1 human_armory 100 5331 1311 0; spawnbuilding 1 human_armory 100 4331 1311 0; spawnbuilding 1 human_garrison 40 4831 1811 0; spawnbuilding 1 human_garrison 40 4831 811 0\"; "
        "bind f12 \"researchobject human_armory 1; researchobject human_garrison 1; researchobject human_crossbow 1; givegold 0 10000\"; "
    )
    total_dur = 20.0
else:
    # human_tech_tree_items: start T0, then unlock Armory + Crossbow + Medkit + Savage + Demo Pack via researchobject
    binds = (
        f"bind f6 \"demorecord {DEMO_NAME}\"; "
        "bind f7 \"demostop; quit\"; "
        "bind f8 \"team 1; cl_showLobby 0\"; "
        "bind f9 \"researchobject human_armory 1; researchobject human_garrison 1; researchobject human_crossbow 1; researchobject human_medkit 1; researchobject human_ammopack 1; researchobject human_savage 1; givegold 10000; givemoney 10000\"; "
        "bind f10 \"set cl_showLobby 0; startmatch\"; "
        "bind f11 \"unit human_savage; give human_crossbow; give human_medkit; spawnfrom -1\"; "
    )
    total_dur = 20.0

init_cmd = (
    "set vid_fullscreen 0; set vid_width 960; set vid_height 540; "
    "set sound_disable 1; set con_logtodisk 1; set name ScenarioBot; "
    "set cl_autoupdatemaps 0; set svr_mapurl \"\"; set svr_staticurl \"\"; set cl_authserver \"\"; "
    "set svr_allowNonSEPConnect 1; set svr_allowAnonymous 1; "
    "set svr_heartbeat 0; set svr_firewalled 1; "
    "exec scen_bt_init.cfg; "
    + binds
    + "world eden2"
)

sb = subprocess.Popen(
    ["./silverback.bin", init_cmd],
    cwd=DIR,
    env=env,
    stdout=open(f"{OUT_DIR}/sb.out", "w"),
    stderr=subprocess.STDOUT,
)

dpy = X11.XOpenDisplay(disp.encode())
assert dpy, "Failed to open Xvfb display"

def tap(key, dur=0.10):
    kc = X11.XKeysymToKeycode(dpy, X11.XStringToKeysym(key.encode()))
    Xtst.XTestFakeKeyEvent(dpy, kc, 1, 0); X11.XFlush(dpy)
    time.sleep(dur)
    Xtst.XTestFakeKeyEvent(dpy, kc, 0, 0); X11.XFlush(dpy)

def set_k(key, down):
    kc = X11.XKeysymToKeycode(dpy, X11.XStringToKeysym(key.encode()))
    Xtst.XTestFakeKeyEvent(dpy, kc, 1 if down else 0, 0); X11.XFlush(dpy)

def set_b(btn, down):
    Xtst.XTestFakeButtonEvent(dpy, int(btn), 1 if down else 0, 0); X11.XFlush(dpy)

def grab_png(tag):
    out_png = f"{OUT_DIR}/frame_{tag}.png"
    subprocess.run(
        ["ffmpeg", "-y", "-loglevel", "error", "-f", "x11grab", "-video_size", "960x540", "-i", disp, "-vframes", "1", out_png],
        env=env,
        timeout=8,
        check=False,
    )
    return os.path.basename(out_png) if os.path.exists(out_png) else None

def dbg_text():
    return open(DBGLOG, errors="ignore").read() if os.path.exists(DBGLOG) else ""

pngs = []
timeline_log = []
ffmpeg_vid = None

try:
    t0 = time.monotonic()
    while time.monotonic() - t0 < 105.0:
        time.sleep(0.25)
        if "Client 0 set netframes" in dbg_text():
            break
    time.sleep(3.5)

    for _ in range(8):
        tap("F8", 0.12)
        time.sleep(1.0)
        if "joined team" in dbg_text():
            break
    time.sleep(0.6)
    tap("F10", 0.12)
    time.sleep(4.2)
    tap("F8", 0.12)
    time.sleep(1.2)

    rec_t0 = time.monotonic()
    for _ in range(6):
        tap("F6", 0.12)
        t_wait = time.monotonic()
        started = False
        while time.monotonic() - t_wait < 2.2:
            time.sleep(0.05)
            if "Demo recording started!" in dbg_text():
                rec_t0 = time.monotonic()
                started = True
                break
        if started:
            break

    mp4_path = f"{OUT_DIR}/{DEMO_NAME}.mp4"
    ffmpeg_vid = subprocess.Popen(
        [
            "ffmpeg", "-y", "-loglevel", "error",
            "-f", "x11grab", "-video_size", "960x540", "-framerate", "20", "-i", disp,
            "-t", f"{total_dur + 1.5:.2f}",
            "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "ultrafast", "-crf", "23",
            "-movflags", "+faststart",
            mp4_path,
        ],
        env=env,
        stdin=subprocess.PIPE,
        stdout=subprocess.DEVNULL,
        stderr=open(f"{OUT_DIR}/ffmpeg_vid.log", "w"),
    )

    def mark(tag):
        f = grab_png(tag)
        if f:
            pngs.append({"tag": tag, "t": round(time.monotonic() - rec_t0, 3), "file": f})
        timeline_log.append({"t": round(time.monotonic() - rec_t0, 3), "event": tag})

    if scenario == "beast_early_loadout_npc":
        time.sleep(1.4)
        mark("01_beast_early_loadout")
        time.sleep(0.6)
        tap("F9", 0.12)
        time.sleep(1.5)
        mark("02_scavenger_lair_spawn")
        # Sprint + RMB leap + melee combo + Spit slot 2
        set_k("w", True)
        set_k("Shift_L", True)
        time.sleep(1.2)
        set_b(3, True); time.sleep(0.12); set_b(3, False)
        time.sleep(0.6)
        mark("03_scavenger_leap")
        time.sleep(0.8)
        set_k("Shift_L", False)
        set_k("w", False)
        # 3-hit melee combo
        for _ in range(3):
            set_b(1, True); time.sleep(0.10); set_b(1, False)
            time.sleep(0.32)
        mark("04_scavenger_melee")
        # Switch to Slot 2 (Spit) and fire
        tap("2", 0.10)
        time.sleep(0.45)
        set_b(1, True); time.sleep(0.15); set_b(1, False)
        time.sleep(0.6)
        mark("05_scavenger_spit")
        time.sleep(1.0)
    elif scenario == "commander_build_tech":
        time.sleep(1.2)
        mark("01_pre_spawn")
        tap("F9", 0.12)
        time.sleep(2.0)
        mark("02_savage_spawned")
        tap("F11", 0.12)
        time.sleep(2.5)
        mark("03_buildings_spawned")
        tap("F12", 0.12)
        time.sleep(2.0)
        mark("04_research_unlocked")
        set_k("w", True); time.sleep(1.2); set_k("w", False)
        mark("05_walk_to_buildings")
        time.sleep(2.0)
    else:
        # Phase 1: T0 early-game Human loadout
        time.sleep(1.4)
        mark("01_human_t0_loadout")
        # Phase 2: Unlock Armory, Garrison, Crossbow, Medkit, Ammo Pack, Savage via researchobject
        tap("F9", 0.12)
        time.sleep(2.0)
        mark("02_human_t2_unlocked_loadout")
        # Phase 3: Spawn as Savage with Crossbow + Medkit
        tap("F11", 0.12)
        time.sleep(1.6)
        mark("03_savage_spawned")
        # Switch to Slot 2 (Crossbow) and fire
        tap("2", 0.10)
        time.sleep(0.6)
        mark("04_crossbow_1p")
        set_b(1, True); time.sleep(0.12); set_b(1, False)
        time.sleep(0.7)
        # Walk forward and switch to Slot 3 (Medkit) and use
        set_k("w", True); time.sleep(1.0); set_k("w", False)
        tap("3", 0.10)
        time.sleep(0.5)
        mark("05_medkit_slot3")
        set_b(1, True); time.sleep(0.15); set_b(1, False)
        time.sleep(0.8)
        # Back to Slot 1 melee swing
        tap("1", 0.10)
        time.sleep(0.4)
        set_b(1, True); time.sleep(0.12); set_b(1, False)
        time.sleep(0.6)
        mark("06_savage_melee")

    tap("F7", 0.12)
    if ffmpeg_vid is not None:
        try:
            ffmpeg_vid.wait(timeout=8)
        except Exception:
            ffmpeg_vid.terminate()
            try: ffmpeg_vid.wait(timeout=3)
            except Exception: ffmpeg_vid.kill()
    time.sleep(0.8)
finally:
    if ffmpeg_vid is not None and ffmpeg_vid.poll() is None:
        ffmpeg_vid.terminate()
        try: ffmpeg_vid.wait(timeout=3)
        except Exception: ffmpeg_vid.kill()
    X11.XCloseDisplay(dpy)
    sb.terminate()
    try: sb.wait(timeout=3)
    except Exception: sb.kill()
    xvfb.terminate()
    try: xvfb.wait(timeout=3)
    except Exception: xvfb.kill()

if os.path.exists(DEMO_PATH):
    shutil.copy2(DEMO_PATH, f"{OUT_DIR}/{DEMO_NAME}.demo")
if os.path.exists(DBGLOG):
    shutil.copy2(DBGLOG, f"{OUT_DIR}/debug.log")

dbg_lines = open(DBGLOG, errors="ignore").read().splitlines() if os.path.exists(DBGLOG) else []
meta = {
    "cfg": cfg,
    "demo_exists": os.path.exists(f"{OUT_DIR}/{DEMO_NAME}.demo"),
    "demo_bytes": os.path.getsize(f"{OUT_DIR}/{DEMO_NAME}.demo") if os.path.exists(f"{OUT_DIR}/{DEMO_NAME}.demo") else 0,
    "mp4_exists": os.path.exists(f"{OUT_DIR}/{DEMO_NAME}.mp4"),
    "mp4_bytes": os.path.getsize(f"{OUT_DIR}/{DEMO_NAME}.mp4") if os.path.exists(f"{OUT_DIR}/{DEMO_NAME}.mp4") else 0,
    "pngs": pngs,
    "timeline_log": timeline_log,
    "debug_tail": dbg_lines[-60:],
    "cmd_lines": [ln for ln in dbg_lines if any(k in ln.lower() for k in ("commander", "spawn_bld", "spawnbuilding", "unknown command", "not a valid command", "researchobject", "cannot", "you are not", "syntax", "failed"))][-80:],
}
with open(f"{OUT_DIR}/meta.json", "w") as f:
    json.dump(meta, f, indent=2)
print(json.dumps({"ok": meta["demo_exists"], "scenario": scenario, "demo_bytes": meta["demo_bytes"], "mp4_bytes": meta["mp4_bytes"], "pngs": len(pngs)}))
'''


def run_one(scenario: str, disp: str) -> int:
    up = subprocess.run(
        ["ssh", "-o", "ConnectTimeout=10", CLOUDTOP_HOST, f"cat > {REMOTE_RUNNER}"],
        input=REMOTE_SCRIPT.encode(),
        check=False,
    )
    if up.returncode != 0:
        print(f"[BLOCKED] Cloudtop SSH failed for {scenario}", file=sys.stderr)
        return 1
    payload = {"scenario": scenario, "disp": disp}
    print(f"[Cloudtop] Recording {scenario} on {disp}...", flush=True)
    res = subprocess.run(
        ["ssh", CLOUDTOP_HOST, f"python3 {REMOTE_RUNNER} {json.dumps(json.dumps(payload))}"],
        capture_output=True,
        text=True,
        timeout=180,
        check=False,
    )
    print(res.stdout.strip())
    if res.returncode != 0:
        print(res.stderr.strip(), file=sys.stderr)
        return res.returncode

    out_local = ROOT / "training_data" / "loopb_scenarios" / scenario
    out_local.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        ["scp", "-q", "-r", f"{CLOUDTOP_HOST}:/tmp/scen_{scenario}/.", str(out_local)],
        check=False,
    )
    demo_src = out_local / f"scen_{scenario}.demo"
    if demo_src.exists():
        demo_dst = ROOT / "demos" / f"scen_{scenario}.demo"
        demo_dst.write_bytes(demo_src.read_bytes())
        print(f"[OK] Saved {demo_src} ({demo_src.stat().st_size} bytes) + {demo_dst}")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description="Record Beast Early-Game & Human Tech-Tree/Items demos + videos on Cloudtop")
    ap.add_argument("--scenario", choices=["beast_early_loadout_npc", "human_tech_tree_items", "commander_build_tech", "both"], default="both")
    ap.add_argument("--disp", default=":96")
    args = ap.parse_args()
    targets = ["beast_early_loadout_npc", "human_tech_tree_items"] if args.scenario == "both" else [args.scenario]
    rc = 0
    for idx, sc in enumerate(targets):
        d = args.disp if idx == 0 else ":95"
        rc = run_one(sc, d) or rc
    return rc


if __name__ == "__main__":
    raise SystemExit(main())
