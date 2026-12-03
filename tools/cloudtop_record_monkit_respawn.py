#!/usr/bin/env python3
"""Cloudtop Official Silverback64 Recorder: Early-Game Human Loadout, Monkit Spear Combat,
Death Respawn Timer, and Stronghold Respawn Scenario.

Records BOTH an authoritative `.demo` wire trace AND a synchronized 960x540 H.264 `.mp4`
plus keyframe PNGs directly from the official `silverback.bin` + `game64.so` binary on Cloudtop.

Scenarios covered in one continuous authentic early-game `eden2` session:
  1. Early-game Human loadout screen (g_allunitsavailable 0, g_allweaponsavailable 0):
     only Nomad + Bow + Hatchet unlocked before Armory/Stronghold research.
  2. Spawn as `human_nomad` at Human Stronghold, walk to the nearby Monkit camp, and engage
     a live `npc_monkit` in melee combat to capture its spear attack animation & wire events.
  3. Die on the battlefield to the Monkit and capture the official respawn countdown timer UI
     and authoritative `ps1` respawn fields.
  4. Wait for the respawn timer to expire, respawn back near the Human Stronghold (NOT the
     death site), and perform post-respawn attacks.
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

CLOUDTOP_HOST = "xrasschaert.c.googlers.com"
REMOTE_RUNNER = "/tmp/cloudtop_monkit_respawn_runner.py"
OUT_DIR_LOCAL = ROOT / "training_data" / "loopb_scenarios" / "human_early_monkit_respawn"

REMOTE_SCRIPT = r'''#!/usr/bin/env python3
import ctypes
import json
import os
import shutil
import subprocess
import sys
import time

cfg = json.loads(sys.argv[1])
disp = cfg.get("disp", ":97")
turn_dx = int(cfg.get("turn_dx", 0))
walk_s = float(cfg.get("walk_s", 5.8))
combat_s = float(cfg.get("combat_s", 14.0))
respawn_wait_s = float(cfg.get("respawn_wait_s", 11.0))
post_respawn_s = float(cfg.get("post_respawn_s", 4.0))
sv_respawn_override = cfg.get("sv_respawn_time", None)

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
Xtst.XTestFakeMotionEvent.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_ulong]
Xtst.XTestFakeRelativeMotionEvent.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_int, ctypes.c_ulong]
X11.XFlush.argtypes = [ctypes.c_void_p]
X11.XCloseDisplay.argtypes = [ctypes.c_void_p]

DIR = os.path.expanduser("~/savage-drx-render/client/savage-drx-client_2025.01.28-2")
DBGLOG = os.path.expanduser("~/.local/share/savagedrx/debug.log")
DEMO_NAME = "scen_human_early_monkit_respawn"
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

init_cfg = os.path.join(DIR, "game", "monkit_init.cfg")
with open(init_cfg, "w") as f:
    f.write("set g_allunitsavailable 0\n")
    f.write("set g_allweaponsavailable 0\n")
    f.write("set sv_respawnNPCs 1\n")
    if sv_respawn_override is not None:
        f.write(f"set sv_respawnTime {int(sv_respawn_override)}\n")
    f.write("echo SV_RESPAWN_TIME=$sv_respawnTime\n")

init_cmd = (
    "set vid_fullscreen 0; set vid_width 960; set vid_height 540; "
    "set sound_disable 1; set con_logtodisk 1; set name MonkitTester; "
    "set cl_autoupdatemaps 0; set svr_mapurl \"\"; set svr_staticurl \"\"; set cl_authserver \"\"; "
    "set svr_allowNonSEPConnect 1; set svr_allowAnonymous 1; "
    "set svr_heartbeat 0; set svr_firewalled 1; "
    "exec monkit_init.cfg; "
    f"bind f6 \"demorecord {DEMO_NAME}\"; "
    "bind f7 \"demostop; quit\"; "
    "bind f8 \"team 1; cl_showLobby 0\"; "
    "bind f9 \"unit human_nomad; spawnfrom 166\"; "
    "bind f10 \"set cl_showLobby 0; startmatch\"; "
    "world eden2"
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

def click_xy(x, y):
    Xtst.XTestFakeMotionEvent(dpy, -1, int(x), int(y), 0)
    X11.XFlush(dpy)
    time.sleep(0.08)
    Xtst.XTestFakeButtonEvent(dpy, 1, 1, 0); X11.XFlush(dpy)
    time.sleep(0.08)
    Xtst.XTestFakeButtonEvent(dpy, 1, 0, 0); X11.XFlush(dpy)

def move_mouse(dx, dy=0):
    if dx == 0 and dy == 0:
        return
    steps = max(1, min(30, abs(dx) // 12))
    rem_x = dx
    for i in range(steps):
        step_x = rem_x // (steps - i)
        rem_x -= step_x
        Xtst.XTestFakeRelativeMotionEvent(dpy, int(step_x), int(dy if i == 0 else 0), 0)
        X11.XFlush(dpy)
        time.sleep(0.015)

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
    if not os.path.exists(DBGLOG):
        return ""
    return open(DBGLOG, errors="ignore").read()

pngs = []
timeline_log = []
total_dur = 2.5 + 1.5 + walk_s + combat_s + respawn_wait_s + post_respawn_s + 2.0

try:
    t0 = time.monotonic()
    while time.monotonic() - t0 < 65.0:
        time.sleep(0.25)
        if "Client 0 set netframes" in dbg_text():
            break
    time.sleep(3.0)

    # Join Team 1 (Human), start live match (so sv_respawnTime countdown is active!), and hide lobby!
    for _ in range(6):
        tap("F8", 0.12)
        time.sleep(1.0)
        if "joined team" in dbg_text():
            break
    time.sleep(0.6)
    tap("F10", 0.12)
    # Wait for startmatch reload/reset to settle before starting demorecord
    time.sleep(3.5)
    tap("F8", 0.12)
    time.sleep(1.0)

    # Start demo recording + video capture WHILE IN EARLY-GAME LOADOUT SCREEN!
    tap("F6", 0.10)
    t_wait = time.monotonic()
    rec_t0 = t_wait
    while time.monotonic() - t_wait < 6.0:
        time.sleep(0.02)
        if "Demo recording started!" in dbg_text():
            rec_t0 = time.monotonic()
            break

    mp4_path = f"{OUT_DIR}/{DEMO_NAME}.mp4"
    ffmpeg_vid = subprocess.Popen(
        [
            "ffmpeg", "-y", "-loglevel", "error",
            "-f", "x11grab", "-video_size", "960x540", "-framerate", "20", "-i", disp,
            "-t", f"{total_dur + 1.0:.2f}",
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

    # Phase 1: Early-Game Human Loadout (only Nomad + Bow + Hatchet unlocked)
    time.sleep(1.2)
    mark("01_early_loadout")
    time.sleep(0.8)

    # Phase 2: Spawn as Nomad at Human Stronghold
    tap("F9", 0.12)
    time.sleep(1.2)
    mark("02_stronghold_spawn")

    # Walk/sprint from Stronghold spawn (81.57, 94.42, yaw=pi facing -Z) to Monkit #155 (71.00, 67.55):
    # dx=-10.57m (left 'a'), dz=-26.87m (fwd 'w'). Diagonal W+A then straight W!
    if turn_dx != 0:
        move_mouse(turn_dx, 0)
        time.sleep(0.15)
    set_k("w", True)
    time.sleep(0.06)
    set_k("a", True)
    time.sleep(0.06)
    set_k("Shift_L", True)
    time.sleep(2.10)
    set_k("a", False)
    time.sleep(max(0.5, walk_s - 2.10))
    set_k("Shift_L", False)
    set_k("w", False)
    time.sleep(0.2)
    mark("03_arrived_monkit_camp")

    # Phase 3: Engage Monkit (hatchet swing to aggro) and let Monkits spear-attack us until death!
    set_b(1, True); time.sleep(0.15); set_b(1, False)
    time.sleep(0.35)
    set_b(1, True); time.sleep(0.15); set_b(1, False)
    died_at = None
    c_start = time.monotonic()
    captured_spear = False
    while time.monotonic() - c_start < combat_s:
        txt = dbg_text()
        elapsed_c = time.monotonic() - c_start
        if not captured_spear and elapsed_c >= 2.0:
            mark("04_monkit_spear_combat")
            captured_spear = True
        if ("killed by a Monkit" in txt or "was killed by" in txt or "MonkitTester died" in txt) and died_at is None:
            died_at = time.monotonic() - rec_t0
            timeline_log.append({"t": round(died_at, 3), "event": "player_killed_by_monkit"})
            time.sleep(0.8)
            mark("05_dead_respawn_timer")
            break
        # Gently nudge forward / swing periodically if not aggroed yet
        if int(elapsed_c * 2) % 4 == 0 and elapsed_c < 5.0:
            set_b(1, True); time.sleep(0.10); set_b(1, False)
        time.sleep(0.25)

    if died_at is None:
        mark("05_after_combat_window")

    # Phase 4: Wait during respawn countdown (capture mid-timer & ready state), then respawn at Stronghold!
    time.sleep(min(3.0, respawn_wait_s * 0.4))
    mark("06_respawn_timer_mid")
    rem_wait = max(0.5, respawn_wait_s - min(3.0, respawn_wait_s * 0.4))
    time.sleep(rem_wait)
    mark("07_respawn_ready")

    # Click LMB to enter loadout/unitselect from dead state, then spawnfrom -1 (Stronghold)
    set_b(1, True); time.sleep(0.12); set_b(1, False)
    time.sleep(0.8)
    tap("F9", 0.12)
    time.sleep(1.5)
    mark("08_respawned_stronghold")

    # Verify post-respawn movement & attacks work cleanly
    set_k("w", True); time.sleep(0.8); set_k("w", False)
    set_b(1, True); time.sleep(0.15); set_b(1, False)
    time.sleep(0.4)
    set_k("2", True); time.sleep(0.10); set_k("2", False)
    time.sleep(0.4)
    set_b(1, True); time.sleep(0.15); set_b(1, False)
    time.sleep(0.5)
    mark("09_post_respawn_attack")

    tap("F7", 0.12)
    if ffmpeg_vid is not None:
        try:
            ffmpeg_vid.wait(timeout=8)
        except Exception:
            ffmpeg_vid.terminate()
            try: ffmpeg_vid.wait(timeout=3)
            except Exception: ffmpeg_vid.kill()
    time.sleep(1.0)
finally:
    if "ffmpeg_vid" in locals() and ffmpeg_vid is not None and ffmpeg_vid.poll() is None:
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
    "died_at": died_at if "died_at" in locals() else None,
    "pngs": pngs,
    "timeline_log": timeline_log,
    "debug_tail": dbg_lines[-60:],
}
with open(f"{OUT_DIR}/meta.json", "w") as f:
    json.dump(meta, f, indent=2)
print(json.dumps({"ok": meta["demo_exists"], "demo_bytes": meta["demo_bytes"], "mp4_bytes": meta["mp4_bytes"], "died_at": meta["died_at"], "pngs": len(pngs)}))
'''


def main() -> int:
    ap = argparse.ArgumentParser(description="Record official Silverback64 early-game + Monkit + respawn demo & video")
    ap.add_argument("--disp", default=":97")
    ap.add_argument("--turn-dx", type=int, default=0, help="Relative mouse X pixels to aim from Stronghold to Monkit camp")
    ap.add_argument("--walk-s", type=float, default=5.8)
    ap.add_argument("--combat-s", type=float, default=14.0)
    ap.add_argument("--respawn-wait-s", type=float, default=11.0)
    ap.add_argument("--sv-respawn-time", type=int, default=None)
    args = ap.parse_args()

    up = subprocess.run(
        ["ssh", "-o", "ConnectTimeout=10", CLOUDTOP_HOST, f"cat > {REMOTE_RUNNER}"],
        input=REMOTE_SCRIPT.encode(),
        check=False,
    )
    if up.returncode != 0:
        print("[BLOCKED] Cloudtop SSH failed.", file=sys.stderr)
        return 1

    payload = {
        "disp": args.disp,
        "turn_dx": args.turn_dx,
        "walk_s": args.walk_s,
        "combat_s": args.combat_s,
        "respawn_wait_s": args.respawn_wait_s,
        "sv_respawn_time": args.sv_respawn_time,
    }
    print(f"[Cloudtop] Recording human_early_monkit_respawn with {payload}...", flush=True)
    res = subprocess.run(
        ["ssh", CLOUDTOP_HOST, f"python3 {REMOTE_RUNNER} {json.dumps(json.dumps(payload))}"],
        capture_output=True,
        text=True,
        timeout=200,
        check=False,
    )
    print(res.stdout.strip())
    if res.returncode != 0:
        print(res.stderr.strip(), file=sys.stderr)
        return res.returncode

    OUT_DIR_LOCAL.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        ["scp", "-q", "-r", f"{CLOUDTOP_HOST}:/tmp/scen_human_early_monkit_respawn/.", str(OUT_DIR_LOCAL)],
        check=False,
    )
    demo_src = OUT_DIR_LOCAL / "scen_human_early_monkit_respawn.demo"
    if demo_src.exists():
        # Copy into demos/ as well so it is immediately replayable in Savage DRX!
        demo_dst = ROOT / "demos" / "scen_human_early_monkit_respawn.demo"
        demo_dst.write_bytes(demo_src.read_bytes())
        print(f"[OK] Demo saved to {demo_src} and {demo_dst} ({demo_src.stat().st_size} bytes)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
