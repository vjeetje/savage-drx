#!/usr/bin/env python3
"""
Capture LIVE populated Silverback64 Loadout Screen screenshots on Cloudtop (100% loopback, 0 internet).
Avoids .demo playback's stripped tech-tree state by photographing a live self-hosted server+client.
"""
from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT_LOCAL = ROOT / "training_data" / "live_loadout_gt"
REMOTE_HOST = "xrasschaert.c.googlers.com"
REMOTE_DIR = "~/savage-drx-render/client/savage-drx-client_2025.01.28-2"
REMOTE_OUT = "/tmp/savage_live_loadout_gt"

REMOTE_PY = r'''
import ctypes, os, shutil, subprocess, time

DIR = os.path.expanduser("~/savage-drx-render/client/savage-drx-client_2025.01.28-2")
OUT_DIR = "/tmp/savage_live_loadout_gt"
DBGLOG = os.path.join(DIR, "debug.log")
DISP = ":95"

if os.path.exists(OUT_DIR):
    shutil.rmtree(OUT_DIR)
os.makedirs(OUT_DIR, exist_ok=True)
if os.path.exists(DBGLOG):
    os.remove(DBGLOG)

X11 = ctypes.cdll.LoadLibrary("libX11.so.6")
Xtst = ctypes.cdll.LoadLibrary("libXtst.so.6")
X11.XOpenDisplay.restype = ctypes.c_void_p
X11.XStringToKeysym.argtypes = [ctypes.c_char_p]
X11.XStringToKeysym.restype = ctypes.c_ulong
X11.XKeysymToKeycode.argtypes = [ctypes.c_void_p, ctypes.c_ulong]
X11.XKeysymToKeycode.restype = ctypes.c_ubyte
Xtst.XTestFakeKeyEvent.argtypes = [ctypes.c_void_p, ctypes.c_uint, ctypes.c_int, ctypes.c_ulong]
Xtst.XTestFakeMotionEvent.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_ulong]

xvfb = subprocess.Popen(
    ["Xvfb", DISP, "-screen", "0", "960x540x24", "-ac", "+extension", "GLX", "+extension", "XTEST", "+render", "-noreset"],
    stdout=open(f"{OUT_DIR}/xvfb.log", "w"),
    stderr=subprocess.STDOUT,
)
time.sleep(0.8)

env = os.environ.copy()
env["DISPLAY"] = DISP
env["LD_LIBRARY_PATH"] = f"{DIR}/libs:{DIR}/libs/engines-1.1"
env["LIBGL_ALWAYS_SOFTWARE"] = "1"
env["LP_NUM_THREADS"] = "8"

init_cfg = os.path.join(DIR, "game", "loadout_gt_init.cfg")
with open(init_cfg, "w") as f:
    f.write(
        "set sv_doWarmup 1\n"
        "set sv_allowWarmupAllTechs 1\n"
        "set sv_allowWarmupInfiniteGold 0\n"
        "set sv_allowWarmupAllSpawnLocs 1\n"
        "set sv_ignoreMoney 0\n"
        "set sv_useCommanders 0\n"
        "set sv_cheats 1\n"
        "set g_allunitsavailable 1\n"
        "set g_allweaponsavailable 1\n"
    )

# Keybinds for each controlled live loadout state (staying in UNITSELECT without spawning!)
init_cmd = (
    "set vid_fullscreen 0; set vid_width 960; set vid_height 540; "
    "set sound_disable 1; set con_logtodisk 1; set name LoadoutGT; "
    "set cl_autoupdatemaps 0; set svr_mapurl \"\"; set svr_staticurl \"\"; set cl_authserver \"\"; "
    "set svr_allowNonSEPConnect 1; set svr_allowAnonymous 1; "
    "set svr_heartbeat 0; set svr_firewalled 1; "
    "exec loadout_gt_init.cfg; "
    "bind f1 \"team 1; cl_showLobby 0; givegold 5000\"; "
    "bind f2 \"giveback 1; giveback 2; giveback 3; giveback 4; unit human_legionnaire; give human_coilrifle; give human_medkit; give human_ammo_pack; give human_relocater\"; "
    "bind f3 \"unit human_medic\"; "
    "bind f4 \"unit human_nomad; set sv_allowWarmupInfiniteGold 0; set sv_ignoreMoney 0; givegold -50000; givegold 100\"; "
    "bind f5 \"team 2; cl_showLobby 0; givegold 5000\"; "
    "bind f6 \"unit beast_stalker; give beast_strata3; give beast_stamina_boost; give beast_mana_stone; give beast_protect\"; "
    "bind f7 \"quit\"; "
    "world eden2"
)

sb = subprocess.Popen(
    ["./silverback.bin", init_cmd],
    cwd=DIR,
    env=env,
    stdout=open(f"{OUT_DIR}/sb.out", "w"),
    stderr=subprocess.STDOUT,
)

dpy = X11.XOpenDisplay(DISP.encode())
assert dpy, "Failed to open Xvfb display"

def tap(key, dur=0.12):
    kc = X11.XKeysymToKeycode(dpy, X11.XStringToKeysym(key.encode()))
    Xtst.XTestFakeKeyEvent(dpy, kc, 1, 0); X11.XFlush(dpy)
    time.sleep(dur)
    Xtst.XTestFakeKeyEvent(dpy, kc, 0, 0); X11.XFlush(dpy)

def move_mouse(x, y):
    Xtst.XTestFakeMotionEvent(dpy, -1, int(x), int(y), 0); X11.XFlush(dpy)

def grab(name):
    out_png = f"{OUT_DIR}/{name}.png"
    subprocess.run(
        ["ffmpeg", "-y", "-loglevel", "error", "-f", "x11grab", "-video_size", "960x540", "-i", DISP, "-vframes", "1", out_png],
        env=env, timeout=10, check=False,
    )
    ok = os.path.exists(out_png) and os.path.getsize(out_png) > 5000
    print(f"SNAP {name}: ok={ok} bytes={os.path.getsize(out_png) if os.path.exists(out_png) else 0}", flush=True)

def dbg_text():
    return open(DBGLOG, errors="ignore").read() if os.path.exists(DBGLOG) else ""

try:
    t0 = time.monotonic()
    while time.monotonic() - t0 < 90.0:
        time.sleep(0.25)
        if "Client 0 set netframes" in dbg_text():
            break
    time.sleep(3.5)

    # 1. Human Full-Tech Loadout Book (5000g)
    for _ in range(5):
        tap("F1")
        time.sleep(0.8)
        if "joined team" in dbg_text():
            break
    move_mouse(480, 270)
    time.sleep(1.5)
    grab("live_human_full_tech_5000g")

    # 2. Human Hover Tooltip (hover over top-left weapon tile ~(110, 62) in 960x540)
    move_mouse(110, 62)
    time.sleep(0.8)
    grab("live_human_hover_tooltip")
    move_mouse(480, 270)

    # 3. Human Legionnaire + Coil Rifle (26 ammo via Ammo Pack) + Medkit + Ammo Pack + Relocater
    tap("F2")
    time.sleep(1.5)
    grab("live_human_legionnaire_5slots")

    # 4. Human Chaplain (human_medic) — verifies healers cannot purchase weapons
    tap("F3")
    time.sleep(1.2)
    grab("live_human_chaplain_medic")

    # 5. Human Low Gold (100g) — verifies REQUEST button overlay
    tap("F4")
    time.sleep(1.2)
    grab("live_human_lowgold_request")

    # 6. Beast Full-Tech Loadout Book (5000g)
    tap("F5")
    time.sleep(1.8)
    grab("live_beast_full_tech_5000g")

    # 7. Beast Stalker + Lightning + Frenzy + Mana Crystal + Storm Shield
    tap("F6")
    time.sleep(1.5)
    grab("live_beast_stalker_5slots")

    tap("F7")
    time.sleep(1.0)
finally:
    for proc in (sb, xvfb):
        try:
            proc.terminate()
            proc.wait(timeout=5)
        except Exception:
            try: proc.kill()
            except Exception: pass
'''

def main() -> int:
    OUT_LOCAL.mkdir(parents=True, exist_ok=True)
    remote_script = "/tmp/run_live_loadout_gt.py"
    p_put = subprocess.run(
        ["ssh", "-o", "BatchMode=yes", REMOTE_HOST, f"cat > {remote_script}"],
        input=REMOTE_PY, text=True, check=True,
    )
    proc = subprocess.run(
        ["ssh", "-o", "BatchMode=yes", REMOTE_HOST, f"python3 {remote_script}"],
        capture_output=True, text=True, timeout=180,
    )
    print(proc.stdout)
    if proc.stderr:
        print(proc.stderr, file=sys.stderr)
    subprocess.run(
        ["scp", "-o", "BatchMode=yes", f"{REMOTE_HOST}:{REMOTE_OUT}/*.png", str(OUT_LOCAL) + "/"],
        check=True,
    )
    pngs = sorted(OUT_LOCAL.glob("*.png"))
    print(f"Downloaded {len(pngs)} live loadout GT PNGs to {OUT_LOCAL}")
    for p in pngs:
        print(f"  {p.name} ({p.stat().st_size:,} bytes)")
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
