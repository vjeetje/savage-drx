#!/usr/bin/env python3
"""Cloudtop Official Silverback64 Scenario Factory (Zero-Grind Items, Units, Weapons & Tech Trees).

Uses verified game64.so sandbox & bot commands:
  - g_allunitsavailable 1 / g_allweaponsavailable 1
  - giveitem <client> <objectType> <ammo> <slot>
  - researchobject <team> <object> [ignorecost] [ignoreavail] [ignoretime] [ignorebuilding]
  - spawnbuilding <team> <name> <percent> <x> <y> <angle> [ignorecost] [ignoreavail]
  - sv_botEnable 1 + botadd / botunit / botspawn / botctrl / botaxis

Captures BOTH:
  1. Authoritative .demo wire trace (exact entities, deployables, projectiles, inventory, states)
  2. Synchronized Xvfb keyframe PNGs (via ffmpeg x11grab) for visual parity inspection

Outputs to: training_data/loopb_scenarios/<scenario_name>/
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

SPECS_PATH = ROOT / "tools" / "scenario_specs.json"
OUT_ROOT = ROOT / "training_data" / "loopb_scenarios"
CLOUDTOP_HOST = "xrasschaert.c.googlers.com"
REMOTE_RUNNER = "/tmp/cloudtop_scenario_runner.py"

REMOTE_SCRIPT = r'''#!/usr/bin/env python3
import ctypes
import json
import os
import shutil
import subprocess
import sys
import time

payload = json.loads(sys.argv[1])
name = payload["name"]
spec = payload["spec"]
disp = payload.get("disp", ":94")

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
DEMO_NAME = f"scen_{name}"
DEMO_PATH = os.path.expanduser(f"~/.local/share/savagedrx/demos/{DEMO_NAME}.demo")
OUT_DIR = f"/tmp/scen_{name}"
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

init_cfg = os.path.join(DIR, "game", "scen_init.cfg")
with open(init_cfg, "w") as f:
    for line in spec.get("init_cvars", []):
        f.write(line.strip() + "\n")

setup_cfg = os.path.join(DIR, "game", "scen_setup.cfg")
with open(setup_cfg, "w") as f:
    for line in spec.get("post_spawn_cmds", []):
        f.write(line.strip() + "\n")

# Dynamic command slots bound to F11 for mid-scenario botctrl/server commands
cmd_events = [ev for ev in spec.get("events", []) if ev[1] == "cmd"]
cmd_cfg_paths = []
for idx, ev in enumerate(cmd_events):
    p = os.path.join(DIR, "game", f"scen_cmd_{idx}.cfg")
    with open(p, "w") as f:
        f.write(str(ev[2]).strip() + "\n")
    cmd_cfg_paths.append(p)

team = int(spec.get("team", 1))
unit = str(spec.get("unit", "human_nomad"))
spawn_id = int(spec.get("spawn_id", 0))
map_name = str(spec.get("map", "duel_garden_beta11"))
duration = float(spec.get("duration", 10.0))

init_cmd = (
    "set vid_fullscreen 0; set vid_width 960; set vid_height 540; "
    "set sound_disable 1; set con_logtodisk 1; set name ScenBot; "
    "set cl_autoupdatemaps 0; set svr_mapurl \"\"; set svr_staticurl \"\"; set cl_authserver \"\"; "
    "set svr_allowNonSEPConnect 1; set svr_allowAnonymous 1; "
    "set svr_heartbeat 0; set svr_firewalled 1; "
    "exec scen_init.cfg; "
    f"bind f6 \"demorecord {DEMO_NAME}\"; "
    "bind f7 \"demostop; quit\"; "
    f"bind f8 \"team {team}; cl_showLobby 0\"; "
    f"bind f9 \"givemoney 50000 0; unit {unit}; spawnfrom {spawn_id}\"; "
    "bind f10 \"exec scen_setup.cfg\"; "
    "bind f11 \"exec scen_cmd_0.cfg\"; "
    "bind f12 \"exec scen_cmd_1.cfg\"; "
    f"world {map_name}"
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
    return out_png if os.path.exists(out_png) else None

executed = []
pngs = []
try:
    t0 = time.monotonic()
    while time.monotonic() - t0 < 65.0:
        time.sleep(0.25)
        if os.path.exists(DBGLOG) and "Client 0 set netframes" in open(DBGLOG, errors="ignore").read():
            break
    time.sleep(3.5)
    for _ in range(6):
        tap("F8", 0.12)
        time.sleep(1.0)
        if os.path.exists(DBGLOG) and "joined team" in open(DBGLOG, errors="ignore").read():
            break
    time.sleep(1.0)
    tap("F9", 0.12)
    time.sleep(1.2)
    tap("F9", 0.12)
    time.sleep(1.0)
    # Run zero-grind post-spawn sandbox setup (giveitem / researchobject / botadd)
    tap("F10", 0.12)
    time.sleep(1.2)

    tap("F6", 0.10)
    t_wait = time.monotonic()
    rec_t0 = t_wait
    while time.monotonic() - t_wait < 6.0:
        time.sleep(0.02)
        if os.path.exists(DBGLOG) and "Demo recording started!" in open(DBGLOG, errors="ignore").read():
            rec_t0 = time.monotonic()
            break

    # Start synchronized 960x540 H.264 .mp4 capture of Xvfb right at demo t=0 for Loop A/visual training material
    mp4_path = f"{OUT_DIR}/{DEMO_NAME}.mp4"
    ffmpeg_vid = None
    if payload.get("record_video", True):
        ffmpeg_vid = subprocess.Popen(
            [
                "ffmpeg", "-y", "-loglevel", "error",
                "-f", "x11grab", "-video_size", "960x540", "-framerate", "20", "-i", disp,
                "-t", f"{duration + 0.6:.2f}",
                "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "ultrafast", "-crf", "23",
                "-movflags", "+faststart",
                mp4_path,
            ],
            env=env,
            stdin=subprocess.PIPE,
            stdout=subprocess.DEVNULL,
            stderr=open(f"{OUT_DIR}/ffmpeg_vid.log", "w"),
        )

    # Merge input events & PNG capture timestamps
    schedule = []
    cmd_idx = 0
    for ev in spec.get("events", []):
        t_ev, kind, arg, val = float(ev[0]), ev[1], ev[2], ev[3]
        if kind == "cmd":
            schedule.append((t_ev, "cmd_slot", cmd_idx, arg))
            cmd_idx += 1
        else:
            schedule.append((t_ev, kind, arg, val))
    for pt in spec.get("capture_png_times", []):
        schedule.append((float(pt), "png", f"{float(pt):.1f}s", 0))
    schedule.sort(key=lambda x: x[0])

    for t_ev, kind, arg, val in schedule:
        while True:
            rem = t_ev - (time.monotonic() - rec_t0)
            if rem <= 0:
                break
            time.sleep(min(rem, 0.005))
        actual_t = time.monotonic() - rec_t0
        if kind == "key":
            set_k(arg, bool(val))
        elif kind == "btn":
            set_b(arg, bool(val))
        elif kind == "cmd_slot":
            tap("F11" if arg == 0 else "F12", 0.10)
        elif kind == "png":
            p = grab_png(arg)
            if p:
                pngs.append({"t_sched": t_ev, "t_actual": round(actual_t, 3), "file": os.path.basename(p)})
        executed.append({"t_sched": t_ev, "t_actual": round(actual_t, 3), "kind": kind, "arg": arg, "val": val})

    while (time.monotonic() - rec_t0) < duration:
        time.sleep(0.02)
    for k in ("w", "s", "a", "d", "Shift_L", "space"):
        set_k(k, False)
    for b in (1, 3):
        set_b(b, False)
    time.sleep(0.1)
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

dbg_tail = open(DBGLOG, errors="ignore").read().splitlines()[-40:] if os.path.exists(DBGLOG) else []
meta = {
    "name": name,
    "spec": spec,
    "demo_exists": os.path.exists(f"{OUT_DIR}/{DEMO_NAME}.demo"),
    "demo_bytes": os.path.getsize(f"{OUT_DIR}/{DEMO_NAME}.demo") if os.path.exists(f"{OUT_DIR}/{DEMO_NAME}.demo") else 0,
    "mp4_exists": os.path.exists(f"{OUT_DIR}/{DEMO_NAME}.mp4"),
    "mp4_bytes": os.path.getsize(f"{OUT_DIR}/{DEMO_NAME}.mp4") if os.path.exists(f"{OUT_DIR}/{DEMO_NAME}.mp4") else 0,
    "pngs": pngs,
    "executed": executed,
    "debug_tail": dbg_tail,
}
with open(f"{OUT_DIR}/meta.json", "w") as f:
    json.dump(meta, f, indent=2)
print(json.dumps({"ok": meta["demo_exists"], "demo_bytes": meta["demo_bytes"], "mp4_bytes": meta["mp4_bytes"], "pngs": len(pngs), "out_dir": OUT_DIR}))
'''


def verify_captured_demo(demo_path: Path) -> dict[str, Any]:
    import demo_replay
    import server

    dec = demo_replay.decode_native_demo(demo_path, server.SilverbackNetDecoder)
    tl = dec.get("timeline") or []
    statuses = sorted({int(fr["pov"].get("status", -1)) for fr in tl if fr.get("pov")})
    inv_seen = sorted({it["name"] for fr in tl if fr.get("pov") for it in (fr["pov"].get("inventory") or []) if it.get("name")})
    deps_seen = sorted({d.get("typeName", "") for fr in tl for d in (fr.get("deployables") or []) if d.get("typeName")})
    projs_seen = sorted({p.get("typeName", "") for fr in tl for p in (fr.get("projectiles") or []) if p.get("typeName")})
    units_seen = sorted({pl.get("typeName", "") for fr in tl for pl in (fr.get("players") or []) if pl.get("typeName")})
    buildings_seen = sorted({b.get("typeName", "") for fr in tl for b in (fr.get("buildings") or []) if b.get("typeName")})
    return {
        "frames": len(tl),
        "duration": dec.get("duration", 0.0),
        "statuses": statuses,
        "spawned_ok": 4 in statuses,
        "inventory_seen": inv_seen,
        "deployables_seen": deps_seen,
        "projectiles_seen": projs_seen,
        "units_seen": units_seen,
        "buildings_seen": buildings_seen,
    }


def main() -> int:
    ap = argparse.ArgumentParser(description="Cloudtop Zero-Grind Scenario Factory")
    ap.add_argument("--scenarios", nargs="*", help="Scenario IDs to run (default: all)")
    ap.add_argument("--disp", default=":96", help="Xvfb display (uses :96-:99 to avoid user :91-:94 jobs)")
    ap.add_argument("--dry-run", action="store_true", help="Validate specs & commands locally without SSH")
    args = ap.parse_args()

    specs = json.loads(SPECS_PATH.read_text())["scenarios"]
    chosen = args.scenarios if args.scenarios else list(specs.keys())
    for nm in chosen:
        if nm not in specs:
            print(f"[ERR] Unknown scenario: {nm}. Available: {list(specs.keys())}", file=sys.stderr)
            return 2

    if args.dry_run:
        print(f"[DRY-RUN] Validated {len(chosen)} scenarios from {SPECS_PATH}:")
        for nm in chosen:
            s = specs[nm]
            print(f"  - {nm:28s} | cat={s['category']:9s} | map={s['map']:19s} | unit={s['unit']:18s} | targets={s['targets']}")
        return 0

    # Upload remote runner
    up = subprocess.run(["ssh", "-o", "ConnectTimeout=10", CLOUDTOP_HOST, f"cat > {REMOTE_RUNNER}"], input=REMOTE_SCRIPT.encode(), check=False)
    if up.returncode != 0:
        print("[BLOCKED] Cloudtop SSH failed (run `gcert` in your terminal to refresh SSH cert, then re-run).", file=sys.stderr)
        return 1

    OUT_ROOT.mkdir(parents=True, exist_ok=True)
    for idx, nm in enumerate(chosen):
        disp = f":{96 + (idx % 4)}" if args.disp == ":96" else args.disp
        payload = {"name": nm, "spec": specs[nm], "disp": disp}
        print(f"[Cloudtop] Running scenario {nm} on {disp}...", flush=True)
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
            continue
        local_dir = OUT_ROOT / nm
        local_dir.mkdir(parents=True, exist_ok=True)
        subprocess.run(["scp", "-q", "-r", f"{CLOUDTOP_HOST}:/tmp/scen_{nm}/.", str(local_dir)], check=False)
        demo_file = local_dir / f"scen_{nm}.demo"
        if demo_file.exists():
            ver = verify_captured_demo(demo_file)
            (local_dir / "verify.json").write_text(json.dumps(ver, indent=2))
            print(f"  [VERIFY] {nm}: {json.dumps(ver)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
