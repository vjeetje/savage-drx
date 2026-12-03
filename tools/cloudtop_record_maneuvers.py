#!/usr/bin/env python3
"""Loop B Path B-1: Cloudtop Official Silverback64 Deterministic Maneuver Recorder.

Launches the official Silverback64 binary (`silverback.bin` + `game64.so`) on the
user's Cloudtop (`xrasschaert.c.googlers.com`) as a zero-jitter local listen server
(`127.0.0.1`) on the exact target `.s2z` map (`duel_garden_beta11` or `crossroads`),
drives deterministic timestamped XTest keyboard/mouse input sequences, records raw
official `.demo` wire streams + exact `.inputs.json` event logs, and pulls them
locally to `demos/duel_maneuvers/`.
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

ROOT_DIR = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT_DIR / "demos" / "duel_maneuvers"
CLOUDTOP_HOST = "xrasschaert.c.googlers.com"
REMOTE_RUNNER = "/tmp/loopb_remote_runner.py"

# Each event: [t_sec, kind, arg, value]
#   kind in {"key", "btn", "mouse_dx", "cmd_key"}
#   key: arg = X11 keysym ("w","s","a","d","Shift_L","space","1","2","3"), value = 1/0
#   btn: arg = X11 button (1=LMB, 3=RMB), value = 1/0
#   mouse_dx: arg = dx pixels, value = dy pixels
SCENARIOS: dict[str, dict[str, Any]] = {
    "human_locomotion_sprint": {
        "map": "duel_garden_beta11",
        "team": 1,
        "unit": "human_nomad",
        "extra_buy": "purchase human_bow",
        "spawn_id": 130,
        "pre_walk_s": 2.0,
        "duration": 21.0,
        "events": [
            # 0.0..0.6 idle anchor
            [0.60, "key", "w", 1],
            [2.00, "key", "w", 0],
            [2.20, "key", "s", 1],
            [3.20, "key", "s", 0],
            [3.40, "key", "a", 1],
            [4.40, "key", "a", 0],
            [4.60, "key", "d", 1],
            [5.60, "key", "d", 0],
            # diagonal W+D (staggered 60ms so X11/SDL never swallows simultaneous KeyPress)
            [5.80, "key", "w", 1],
            [5.86, "key", "d", 1],
            [6.80, "key", "d", 0],
            # continuous sprint to stamina exhaustion (9000ms / 1500ms/s = 6.0s)
            [7.00, "key", "Shift_L", 1],
            [13.60, "key", "Shift_L", 0],
            [13.66, "key", "w", 0],
            # stand still for full stamina regen (deadzone slow -> fast), then re-sprint!
            [18.80, "key", "w", 1],
            [18.92, "key", "Shift_L", 1],
            [20.20, "key", "Shift_L", 0],
            [20.26, "key", "w", 0],
        ],
    },
    "human_bhop_chain": {
        "map": "duel_garden_beta11",
        "team": 1,
        "unit": "human_nomad",
        "extra_buy": "",
        "spawn_id": 130,
        "pre_walk_s": 1.6,
        "duration": 12.0,
        "events": [
            # Standing jump
            [0.60, "key", "space", 1],
            [0.72, "key", "space", 0],
            # Walk + running jump
            [1.60, "key", "w", 1],
            [2.20, "key", "space", 1],
            [2.32, "key", "space", 0],
            # Sprint + 7 chained bunny hops with mid-air mouse yaw turns
            [3.20, "key", "Shift_L", 1],
            [3.60, "key", "space", 1], [3.70, "key", "space", 0],
            [3.85, "mouse_dx", 35, 0],
            [4.35, "key", "space", 1], [4.45, "key", "space", 0],
            [4.60, "mouse_dx", -35, 0],
            [5.10, "key", "space", 1], [5.20, "key", "space", 0],
            [5.35, "mouse_dx", 40, 0],
            [5.85, "key", "space", 1], [5.95, "key", "space", 0],
            [6.10, "mouse_dx", -40, 0],
            [6.60, "key", "space", 1], [6.70, "key", "space", 0],
            [7.35, "key", "space", 1], [7.45, "key", "space", 0],
            [8.10, "key", "space", 1], [8.20, "key", "space", 0],
            # Late jump (+1.05s)
            [9.15, "key", "space", 1], [9.25, "key", "space", 0],
            # Release and coast to stop
            [10.20, "key", "Shift_L", 0],
            [10.20, "key", "w", 0],
        ],
    },
    "human_block_expiry_lockouts": {
        "map": "duel_garden_beta11",
        "team": 1,
        "unit": "human_nomad",
        "extra_buy": "purchase human_bow",
        "spawn_id": 130,
        "pre_walk_s": 2.0,
        "duration": 14.5,
        "events": [
            # Phase A: Block expiry & post-block movement resumption latency
            # Raise RMB block at 0.60s and hold continuously until 2.20s,
            # while holding W from 0.75s..2.20s to catch exact millisecond movement resumes!
            [0.60, "btn", 3, 1],
            [0.75, "key", "w", 1],
            [2.20, "btn", 3, 0],
            [2.20, "key", "w", 0],
            # Cooldown settle 2.20..3.10
            # Phase B1: Sprint while blocking (prohibited)
            [3.10, "btn", 3, 1],
            [3.20, "key", "w", 1],
            [3.20, "key", "Shift_L", 1],
            [3.60, "key", "Shift_L", 0],
            [3.60, "key", "w", 0],
            [3.60, "btn", 3, 0],
            # Phase B2: Jump while blocking (prohibited)
            [4.40, "btn", 3, 1],
            [4.50, "key", "space", 1],
            [4.65, "key", "space", 0],
            [4.90, "btn", 3, 0],
            # Phase B3: Attack LMB while blocking (prohibited)
            [5.70, "btn", 3, 1],
            [5.80, "btn", 1, 1],
            [5.95, "btn", 1, 0],
            [6.20, "btn", 3, 0],
            # Phase B4: Weapon slot 2 switch + ranged fire while blocking
            [7.00, "btn", 3, 1],
            [7.10, "key", "2", 1],
            [7.18, "key", "2", 0],
            [7.25, "btn", 1, 1],
            [7.38, "btn", 1, 0],
            [7.50, "btn", 3, 0],
            # Return to slot 1
            [7.80, "key", "1", 1],
            [7.88, "key", "1", 0],
            # Phase C: Block recast cooldown (p_cooldownRate = 0.75)
            # Hold 0.65s -> release 0.20s -> re-press RMB 0.70s
            [8.40, "btn", 3, 1],
            [9.05, "btn", 3, 0],
            [9.25, "btn", 3, 1],
            [9.95, "btn", 3, 0],
            # Phase D: 3-hit melee combo + block-cancel
            [10.80, "btn", 1, 1], [10.92, "btn", 1, 0],
            [11.20, "btn", 1, 1], [11.32, "btn", 1, 0],
            [11.60, "btn", 1, 1], [11.72, "btn", 1, 0],
            [12.60, "btn", 1, 1], [12.70, "btn", 1, 0],
            [12.78, "btn", 3, 1], [13.20, "btn", 3, 0],
            # Switch to crossbow & fire out of block
            [13.40, "key", "2", 1], [13.48, "key", "2", 0],
            [13.70, "btn", 1, 1], [13.85, "btn", 1, 0],
        ],
    },
    "beast_leap_chain": {
        "map": "duel_garden_beta11",
        "team": 2,
        "unit": "beast_scavenger",
        "extra_buy": "",
        "spawn_id": 132,
        "pre_walk_key": "a",
        "pre_walk_s": 2.6,
        "duration": 16.5,
        "events": [
            # Single left-into-arena leap on dead-flat y=0.00m Arena B floor
            [0.60, "key", "a", 1],
            [0.80, "btn", 3, 1], [0.92, "btn", 3, 0],
            [1.60, "key", "a", 0],
            # Right leap back across arena
            [2.00, "key", "d", 1],
            [2.15, "btn", 3, 1], [2.27, "btn", 3, 0],
            [2.95, "key", "d", 0],
            # South leap
            [3.30, "key", "s", 1],
            [3.45, "btn", 3, 1], [3.57, "btn", 3, 0],
            [4.20, "key", "s", 0],
            # Chained leaps West across flat floor: hold A + RMB taps every 0.45s (tests mid-air noDoubleLeap + landDuration + stamina gating!)
            [4.60, "key", "a", 1],
            [4.70, "btn", 3, 1], [4.80, "btn", 3, 0],
            [5.15, "btn", 3, 1], [5.25, "btn", 3, 0],
            [5.60, "btn", 3, 1], [5.70, "btn", 3, 0],
            [6.05, "btn", 3, 1], [6.15, "btn", 3, 0],
            [6.50, "btn", 3, 1], [6.60, "btn", 3, 0],
            [6.95, "btn", 3, 1], [7.05, "btn", 3, 0],
            [7.40, "btn", 3, 1], [7.50, "btn", 3, 0],
            [7.85, "btn", 3, 1], [7.95, "btn", 3, 0],
            [8.30, "btn", 3, 1], [8.40, "btn", 3, 0],
            [8.90, "key", "a", 0],
            # Stamina regen rest (8.90..12.60)
            # Sprint into leap momentum test (staggered 100ms W -> Shift_L)
            [12.60, "key", "s", 1],
            [13.60, "btn", 3, 1], [13.72, "btn", 3, 0],
            [14.80, "key", "s", 0],
        ],
    },
    "heldout_human_savage": {
        "map": "duel_garden_beta11",
        "team": 1,
        "unit": "human_nomad",
        "extra_buy": "purchase human_bow",
        "spawn_id": 130,
        "pre_walk_key": "w",
        "pre_walk_s": 2.4,
        "duration": 13.5,
        "events": [
            # Compound unseen sequence on flat Arena A floor: sprint -> bhop x3 -> block past expiry -> melee combo -> slot 2 fire
            [0.60, "key", "w", 1],
            [0.72, "key", "Shift_L", 1],
            [1.30, "key", "space", 1], [1.40, "key", "space", 0],
            [2.05, "key", "space", 1], [2.15, "key", "space", 0],
            [2.80, "key", "space", 1], [2.90, "key", "space", 0],
            [3.60, "key", "Shift_L", 0],
            # Raise block while STILL holding W -> hold past 600ms expiry
            [3.80, "btn", 3, 1],
            [5.20, "btn", 3, 0],
            [5.60, "key", "w", 0],
            # Melee 3-hit combo
            [6.00, "btn", 1, 1], [6.12, "btn", 1, 0],
            [6.45, "btn", 1, 1], [6.57, "btn", 1, 0],
            [6.90, "btn", 1, 1], [7.02, "btn", 1, 0],
            # Strafe + switch to crossbow + fire 2 shots
            [7.80, "key", "2", 1], [7.88, "key", "2", 0],
            [8.20, "key", "a", 1],
            [8.40, "btn", 1, 1], [8.55, "btn", 1, 0],
            [9.60, "btn", 1, 1], [9.75, "btn", 1, 0],
            [10.20, "key", "a", 0],
            # Back to melee + sprint burst (staggered 120ms)
            [10.50, "key", "1", 1], [10.58, "key", "1", 0],
            [10.80, "key", "w", 1], [10.92, "key", "Shift_L", 1],
            [12.40, "key", "Shift_L", 0], [12.48, "key", "w", 0],
        ],
    },
    "heldout_beast_predator": {
        "map": "duel_garden_beta11",
        "team": 2,
        "unit": "beast_scavenger",
        "extra_buy": "",
        "spawn_id": 131,
        "pre_walk_key": "d",
        "pre_walk_s": 2.8,
        "duration": 13.0,
        "events": [
            # Compound unseen sequence on flat Arena A floor: sprint -> leap -> melee combo -> leap-cancel -> regen -> leap x3
            [0.60, "key", "w", 1],
            [0.72, "key", "Shift_L", 1],
            [1.40, "btn", 3, 1], [1.52, "btn", 3, 0],
            [1.65, "mouse_dx", 60, 0],
            [2.40, "key", "Shift_L", 0],
            [2.48, "key", "w", 0],
            # Melee combo + leap-cancel
            [2.80, "btn", 1, 1], [2.92, "btn", 1, 0],
            [3.25, "btn", 1, 1], [3.37, "btn", 1, 0],
            [3.50, "key", "w", 1],
            [3.58, "btn", 3, 1], [3.70, "btn", 3, 0],
            [4.50, "key", "w", 0],
            # Regen pause 4.50..7.50
            [7.50, "key", "d", 1],
            [7.62, "btn", 3, 1], [7.74, "btn", 3, 0],
            [8.40, "btn", 3, 1], [8.52, "btn", 3, 0],
            [9.20, "btn", 3, 1], [9.32, "btn", 3, 0],
            [10.50, "key", "d", 0],
        ],
    },
    "heldout_human_legionnaire": {
        "map": "duel_garden_beta11",
        "team": 1,
        "unit": "human_legionnaire",
        "extra_buy": "",
        "spawn_id": 130,
        "pre_walk_key": "w",
        "pre_walk_s": 2.2,
        "duration": 13.0,
        "events": [
            # Tier-2/3 Heavy Human Legionnaire: walk -> staggered sprint -> 3x bhop -> 600ms block expiry -> melee combo
            [0.60, "key", "w", 1],
            [1.10, "key", "Shift_L", 1],
            [1.80, "key", "space", 1], [1.90, "key", "space", 0],
            [2.65, "key", "space", 1], [2.75, "key", "space", 0],
            [3.50, "key", "space", 1], [3.60, "key", "space", 0],
            [4.30, "key", "Shift_L", 0],
            [4.50, "btn", 3, 1],
            [5.80, "btn", 3, 0],
            [6.40, "key", "w", 0],
            [6.80, "btn", 1, 1], [6.92, "btn", 1, 0],
            [7.30, "btn", 1, 1], [7.42, "btn", 1, 0],
            [8.20, "key", "a", 1], [9.20, "key", "a", 0],
            [9.50, "key", "d", 1], [10.50, "key", "d", 0],
        ],
    },
    "heldout_beast_stalker": {
        "map": "duel_garden_beta11",
        "team": 2,
        "unit": "beast_stalker",
        "extra_buy": "",
        "spawn_id": 132,
        "pre_walk_key": "a",
        "pre_walk_s": 2.6,
        "duration": 13.0,
        "events": [
            # Tier-2 Fast Beast Stalker on dead-flat y=0.00m Arena B: walk -> sprint -> 4x chained leaps -> regen -> reverse leap
            [0.60, "key", "a", 1],
            [1.10, "btn", 3, 1], [1.22, "btn", 3, 0],
            [1.65, "btn", 3, 1], [1.77, "btn", 3, 0],
            [2.20, "btn", 3, 1], [2.32, "btn", 3, 0],
            [2.75, "btn", 3, 1], [2.87, "btn", 3, 0],
            [3.60, "key", "a", 0],
            # Regen pause 3.60..6.40
            [6.40, "key", "d", 1],
            [6.55, "btn", 3, 1], [6.67, "btn", 3, 0],
            [7.30, "btn", 3, 1], [7.42, "btn", 3, 0],
            [8.30, "key", "d", 0],
            [8.80, "btn", 1, 1], [8.92, "btn", 1, 0],
            [9.30, "btn", 1, 1], [9.42, "btn", 1, 0],
            [9.80, "key", "s", 1],
            [9.95, "btn", 3, 1], [10.07, "btn", 3, 0],
            [11.00, "key", "s", 0],
        ],
    },
    "heldout_crossroads_npc": {
        "map": "crossroads",
        "team": 1,
        "unit": "human_nomad",
        "extra_buy": "purchase human_bow",
        "spawn_id": 186,
        "pre_walk_key": "w",
        "pre_walk_s": 1.4,
        "duration": 13.0,
        "events": [
            # Unseen 2nd map (crossroads.s2z, worldHalf=320m): sprint + bhop + strafe + melee + block + ranged
            [0.60, "key", "w", 1],
            [0.72, "key", "Shift_L", 1],
            [1.60, "key", "space", 1], [1.72, "key", "space", 0],
            [2.40, "key", "space", 1], [2.52, "key", "space", 0],
            [3.20, "key", "Shift_L", 0],
            [3.60, "key", "w", 0],
            # Melee 3-hit combo + shield block
            [4.00, "btn", 1, 1], [4.12, "btn", 1, 0],
            [4.45, "btn", 1, 1], [4.57, "btn", 1, 0],
            [4.90, "btn", 1, 1], [5.02, "btn", 1, 0],
            [5.50, "btn", 3, 1], [6.60, "btn", 3, 0],
            # Strafe left/right + reverse walk
            [7.00, "key", "a", 1], [8.20, "key", "a", 0],
            [8.50, "key", "d", 1], [9.70, "key", "d", 0],
            [10.00, "key", "s", 1], [11.20, "key", "s", 0],
        ],
    },
    "beast_leap_jump_leap": {
        "map": "duel_garden_beta11",
        "team": 2,
        "unit": "beast_scavenger",
        "extra_buy": "",
        "spawn_id": 132,
        "pre_walk_key": "a",
        "pre_walk_s": 2.6,
        "duration": 15.0,
        "events": [
            # On dead-flat y=0.00m Arena B floor: move Left (A) & Right (D) across wide-open flat ground!
            # Chain 1 (West/A): Leap -> immediate Jump at landing -> Leap at next landing
            [0.40, "key", "a", 1],
            [0.80, "btn", 3, 1], [0.92, "btn", 3, 0],
            [1.24, "key", "space", 1], [1.44, "key", "space", 0],
            [2.16, "btn", 3, 1], [2.28, "btn", 3, 0],
            [2.90, "key", "a", 0],
            # Chain 2 (East/D): Jump -> mid-air RMB Leap attempt -> immediate land Leap
            [3.40, "key", "d", 1],
            [3.65, "key", "space", 1], [3.78, "key", "space", 0],
            [3.98, "btn", 3, 1], [4.10, "btn", 3, 0],
            [4.62, "btn", 3, 1], [4.74, "btn", 3, 0],
            [5.40, "key", "d", 0],
            # Pause to regenerate stamina (5.40..7.20)
            # Chain 3 (West/A): Tight Leap -> Jump -> Leap -> Jump -> Leap chain
            [7.20, "key", "a", 1],
            [7.45, "btn", 3, 1], [7.57, "btn", 3, 0],
            [7.90, "key", "space", 1], [8.10, "key", "space", 0],
            [8.82, "btn", 3, 1], [8.94, "btn", 3, 0],
            [9.30, "key", "space", 1], [9.48, "key", "space", 0],
            [10.22, "btn", 3, 1], [10.34, "btn", 3, 0],
            [10.90, "key", "a", 0],
            # Chain 4 (East/D): Held Space across Leap landing -> instant bunny-jump -> Leap
            [11.30, "key", "d", 1],
            [11.55, "btn", 3, 1], [11.67, "btn", 3, 0],
            [11.82, "key", "space", 1], [12.35, "key", "space", 0],
            [12.92, "btn", 3, 1], [13.04, "btn", 3, 0],
            [13.90, "key", "d", 0],
        ],
    },
    "beast_mana_scavenger": {
        "map": "duel_garden_beta11",
        "team": 2,
        "unit": "beast_scavenger",
        "extra_buy": "",
        "post_spawn_cmds": "giveitem 0 beast_fire1 1 1",
        "spawn_id": 132,
        "pre_walk_key": "a",
        "pre_walk_s": 2.2,
        "duration": 13.0,
        "events": [
            # Switch to slot 2 (beast_fire1, manaCost=7) and cast 10 times, then observe natural mana regen (should be 0/s)
            [0.40, "key", "2", 1], [0.52, "key", "2", 0],
            [1.00, "btn", 1, 1], [1.12, "btn", 1, 0],
            [1.65, "btn", 1, 1], [1.77, "btn", 1, 0],
            [2.30, "btn", 1, 1], [2.42, "btn", 1, 0],
            [2.95, "btn", 1, 1], [3.07, "btn", 1, 0],
            [3.60, "btn", 1, 1], [3.72, "btn", 1, 0],
            [4.25, "btn", 1, 1], [4.37, "btn", 1, 0],
            [4.90, "btn", 1, 1], [5.02, "btn", 1, 0],
            [5.55, "btn", 1, 1], [5.67, "btn", 1, 0],
            [6.20, "btn", 1, 1], [6.32, "btn", 1, 0],
            [6.85, "btn", 1, 1], [6.97, "btn", 1, 0],
            # Wait 5.5s idle/walking to verify exact zero passive mana regen for non-caster Beast
            [8.00, "key", "a", 1], [9.50, "key", "a", 0],
        ],
    },
    "beast_mana_shaman": {
        "map": "duel_garden_beta11",
        "team": 2,
        "unit": "beast_medic",
        "extra_buy": "",
        "post_spawn_cmds": "giveitem 0 beast_heal 1 1",
        "spawn_id": 132,
        "pre_walk_key": "a",
        "pre_walk_s": 2.2,
        "duration": 14.0,
        "events": [
            # Switch to slot 2 (beast_heal, manaCost=20, refresh=850ms) and cast 6 times (~5.2s),
            # then observe exact 85ms (11.76/s) Shaman discrete passive mana regen curve back to 100!
            [0.40, "key", "2", 1], [0.52, "key", "2", 0],
            [1.00, "btn", 1, 1], [6.20, "btn", 1, 0],
            # Wait 7.5s to capture full discrete passive mana regen curve (+1 per 85ms) back up to 100
            [9.50, "key", "a", 1], [11.00, "key", "a", 0],
        ],
    },
    "beast_mana_stone_regen": {
        "map": "duel_garden_beta11",
        "team": 2,
        "unit": "beast_scavenger",
        "extra_buy": "",
        "post_spawn_cmds": "giveitem 0 beast_fire1 1 1; giveitem 0 beast_mana_stone 1 2; givestate 0 beast_mana_stone 60000",
        "spawn_id": 132,
        "pre_walk_key": "a",
        "pre_walk_s": 2.2,
        "duration": 14.0,
        "events": [
            # Cast beast_fire1 (manaCost=7) 6 times while wearing beast_mana_stone (via loadout `give`), then observe +1/s passive regen!
            [0.40, "key", "2", 1], [0.52, "key", "2", 0],
            [1.00, "btn", 1, 1], [1.12, "btn", 1, 0],
            [1.80, "btn", 1, 1], [1.92, "btn", 1, 0],
            [2.60, "btn", 1, 1], [2.72, "btn", 1, 0],
            [3.40, "btn", 1, 1], [3.52, "btn", 1, 0],
            [4.20, "btn", 1, 1], [4.32, "btn", 1, 0],
            [5.00, "btn", 1, 1], [5.12, "btn", 1, 0],
            # Hold idle/walk for 8.5s to measure exact passive beast_mana_stone regen (+1 mana / 1000ms)
            [8.00, "key", "a", 1], [9.50, "key", "a", 0],
        ],
    },
    "duel_water_ladder": {
        "map": "duel_garden_beta11",
        "team": 2,
        "unit": "beast_scavenger",
        "extra_buy": "",
        "spawn_id": 131,
        "pre_walk_key": "a",
        "pre_walk_s": 0.15,
        "duration": 15.0,
        "events": [
            # Spawn on elevated platform at spawnflag 131 (-121.1, ~10m, -46.8), yaw=3.14 (-Z).
            # Phase 1: Walk East (d) down ladder2 (-114.4, -46.8) into the water channel (y: +11.75 -> -1.18m)
            [0.50, "key", "d", 1],
            [2.10, "key", "d", 0],
            # Phase 2: Walk South (w, 4.9 m/s) along the water (Z=-45.79 -> -51.6, y=-1.18m)
            [2.35, "key", "w", 1],
            [3.55, "key", "w", 0],
            # Phase 3: Walk North (s, 2.45 m/s backpedal -> 2x duration!) back through water to ladder2 base (Z=-51.6 -> -45.79)
            [3.80, "key", "s", 1],
            [6.20, "key", "s", 0],
            # Phase 4: Climb West (a) straight up ladder2 (-113.1 -> -120.4, y: -1.18m -> +11.75m) back onto the elevated platform!
            [6.50, "key", "a", 1],
            [8.80, "key", "a", 0],
            # Phase 5: Walk East (d) back down ladder2 onto water, then climb West (a) up ladder2 a second time!
            [9.20, "key", "d", 1],
            [10.90, "key", "d", 0],
            [11.30, "key", "a", 1],
            [13.60, "key", "a", 0],
        ],
    },
}

# --- Diagnostic: when does the REAL game accept a jump during/after sprint start? (heldout_human_savage skipped jump #1) ---
def _diag_jump(name, sprint, jump_t, extra_buy=""):
    ev = [[0.60, "key", "w", 1]]
    if sprint:
        ev.append([0.72, "key", "Shift_L", 1])
    ev += [[jump_t, "key", "space", 1], [jump_t + 0.10, "key", "space", 0]]
    ev += [[4.00, "key", "Shift_L", 0], [4.10, "key", "w", 0]] if sprint else [[4.00, "key", "w", 0]]
    SCENARIOS[name] = {
        "map": "duel_garden_beta11", "team": 1, "unit": "human_nomad", "extra_buy": extra_buy, "spawn_id": 130,
        "pre_walk_key": "w", "pre_walk_s": 2.4, "duration": 5.5, "events": ev,
    }


_diag_jump("diag_jump_sprint_0p9", True, 0.90)   # 0.18s after Shift (earlier than failing 1.30)
_diag_jump("diag_jump_sprint_1p3", True, 1.30)   # exact replica of failing first jump
_diag_jump("diag_jump_sprint_1p8", True, 1.80)   # later, still ramp
_diag_jump("diag_jump_walk_1p3", False, 1.30)    # walking, same location/time
_diag_jump("diag_jump_sprint_1p3_bow", True, 1.30, "purchase human_bow")  # savage-scenario loadout


REMOTE_SCRIPT = r'''
import ctypes, glob, json, os, subprocess, sys, time

cfg = json.loads(sys.argv[1])
name = cfg["name"]
map_name = cfg["map"]
team = cfg["team"]
unit = cfg["unit"]
extra_buy = cfg.get("extra_buy") or ""
spawn_id = cfg["spawn_id"]
duration = float(cfg["duration"])
events = sorted(cfg["events"], key=lambda e: float(e[0]))
disp = cfg.get("disp", ":92")

X11 = ctypes.CDLL("libX11.so.6")
Xtst = ctypes.CDLL("libXtst.so.6")
X11.XOpenDisplay.argtypes = [ctypes.c_char_p]
X11.XOpenDisplay.restype = ctypes.c_void_p
X11.XStringToKeysym.argtypes = [ctypes.c_char_p]
X11.XStringToKeysym.restype = ctypes.c_ulong
X11.XKeysymToKeycode.argtypes = [ctypes.c_void_p, ctypes.c_ulong]
X11.XKeysymToKeycode.restype = ctypes.c_uint
Xtst.XTestFakeKeyEvent.argtypes = [ctypes.c_void_p, ctypes.c_uint, ctypes.c_int, ctypes.c_ulong]
Xtst.XTestFakeButtonEvent.argtypes = [ctypes.c_void_p, ctypes.c_uint, ctypes.c_int, ctypes.c_ulong]
Xtst.XTestFakeRelativeMotionEvent.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_int, ctypes.c_ulong]
X11.XFlush.argtypes = [ctypes.c_void_p]
X11.XCloseDisplay.argtypes = [ctypes.c_void_p]

DIR = os.path.expanduser("~/savage-drx-render/client/savage-drx-client_2025.01.28-2")
DBGLOG = os.path.expanduser("~/.local/share/savagedrx/debug.log")
DEMO_NAME = f"loopb_{name}"
DEMO_PATH = os.path.expanduser(f"~/.local/share/savagedrx/demos/{DEMO_NAME}.demo")
META_PATH = f"/tmp/{DEMO_NAME}.inputs.json"

if os.path.exists(DBGLOG):
    os.remove(DBGLOG)
if os.path.exists(DEMO_PATH):
    os.remove(DEMO_PATH)

xvfb = subprocess.Popen(
    ["Xvfb", disp, "-screen", "0", "960x540x24", "-ac", "+extension", "GLX", "+extension", "XTEST", "+render", "-noreset"],
    stdout=open(f"/tmp/xvfb_{name}.log", "w"),
    stderr=subprocess.STDOUT,
)
time.sleep(0.8)

env = os.environ.copy()
env["DISPLAY"] = disp
env["LD_LIBRARY_PATH"] = f"{DIR}/libs:{DIR}/libs/engines-1.1"
env["LIBGL_ALWAYS_SOFTWARE"] = "1"
env["LP_NUM_THREADS"] = "8"

spawn_cmds = f"givemoney 50000 0; unit {unit}; "
if extra_buy:
    spawn_cmds += f"{extra_buy}; "
spawn_cmds += f"spawnfrom {spawn_id}"

post_spawn_cmds = cfg.get("post_spawn_cmds") or ""
post_cfg = os.path.join(DIR, "game", "loopb_post.cfg")
with open(post_cfg, "w") as pcf:
    for ln in str(post_spawn_cmds).split(";"):
        if ln.strip():
            pcf.write(ln.strip() + "\n")

# Write server startup & cvar dump scripts to game/ so init_cmd stays well below Silverback's 1024-byte CLI buffer!
init_cfg = os.path.join(DIR, "game", "loopb_init.cfg")
with open(init_cfg, "w") as icf:
    icf.write(
        "set sv_doWarmup 1\n"
        "set sv_allowWarmupAllTechs 1\n"
        "set sv_allowWarmupInfiniteGold 1\n"
        "set sv_allowWarmupAllSpawnLocs 1\n"
        "set sv_ignoreMoney 1\n"
        "set sv_useCommanders 0\n"
        "set g_allunitsavailable 1\n"
        "set g_allweaponsavailable 1\n"
    )
cvar_cfg = os.path.join(DIR, "game", "loopb_cvars.cfg")
with open(cvar_cfg, "w") as cf:
    cf.write(
        "echo CVAR_DUMP_BEGIN\n"
        "echo p_speed #p_speed#\n"
        "echo p_sprintSpeed #p_sprintSpeed#\n"
        "echo p_backwardsSpeed #p_backwardsSpeed#\n"
        "echo p_strafeSpeed #p_strafeSpeed#\n"
        "echo p_attackingSpeed #p_attackingSpeed#\n"
        "echo p_blockSpeed #p_blockSpeed#\n"
        "echo p_gravity #p_gravity#\n"
        "echo p_jumpheight #p_jumpheight#\n"
        "echo p_groundfriction #p_groundfriction#\n"
        "echo p_aircontrol #p_aircontrol#\n"
        "echo p_landDuration #p_landDuration#\n"
        "echo p_jumpStaminaCost #p_jumpStaminaCost#\n"
        "echo p_dodgeStaminaCost #p_dodgeStaminaCost#\n"
        "echo p_staminaDepleteSpeed #p_staminaDepleteSpeed#\n"
        "echo p_sprintRegainDelay #p_sprintRegainDelay#\n"
        "echo p_sprintRegainLandDelay #p_sprintRegainLandDelay#\n"
        "echo p_sprintRegenFast #p_sprintRegenFast#\n"
        "echo p_sprintRegenSlow #p_sprintRegenSlow#\n"
        "echo p_sprintDeadZone #p_sprintDeadZone#\n"
        "echo p_maxBlockTime #p_maxBlockTime#\n"
        "echo p_cooldownRate #p_cooldownRate#\n"
        "echo p_noDoubleLeap #p_noDoubleLeap#\n"
        "echo CVAR_DUMP_END\n"
    )

init_cmd = (
    "set vid_fullscreen 0; set vid_width 960; set vid_height 540; "
    "set sound_disable 1; set con_logtodisk 1; set name LoopB_Bot; "
    "set cl_autoupdatemaps 0; set svr_mapurl \"\"; set svr_staticurl \"\"; set cl_authserver \"\"; "
    "set svr_allowNonSEPConnect 1; set svr_allowAnonymous 1; "
    "set svr_heartbeat 0; set svr_firewalled 1; "
    "exec loopb_init.cfg; "
    f"bind f6 \"demorecord {DEMO_NAME}\"; "
    "bind f7 \"demostop; quit\"; "
    f"bind f8 \"team {team}; cl_showLobby 0\"; "
    f"bind f9 \"{spawn_cmds}\"; "
    "bind f10 \"exec loopb_cvars.cfg\"; "
    "bind f11 \"echo CVAR_READY\"; "
    "bind f12 \"exec loopb_post.cfg\"; "
    f"world {map_name}"
)

sb = subprocess.Popen(
    ["./silverback.bin", init_cmd],
    cwd=DIR,
    env=env,
    stdout=open(f"/tmp/sb_{name}.out", "w"),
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

def move_mouse(dx, dy):
    Xtst.XTestFakeRelativeMotionEvent(dpy, int(dx), int(dy), 0); X11.XFlush(dpy)

executed = []
cvar_map = {}

try:
    t0 = time.monotonic()
    while time.monotonic() - t0 < 40.0:
        time.sleep(0.25)
        if os.path.exists(DBGLOG) and "Client 0 set netframes" in open(DBGLOG, errors="ignore").read():
            break
    time.sleep(3.5)
    # Reliably join team (retry F8 until debug.log confirms)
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
    tap("F10", 0.10)
    time.sleep(0.25)
    tap("F11", 0.10)
    time.sleep(0.35)
    if post_spawn_cmds:
        tap("F12", 0.12)
        time.sleep(0.6)
    pre_walk = float(cfg.get("pre_walk_s") or 0.0)
    pre_key = str(cfg.get("pre_walk_key") or "w")
    if pre_walk > 0:
        set_k(pre_key, True)
        time.sleep(pre_walk)
        set_k(pre_key, False)
        time.sleep(1.1)
    # Start demo recording and wait for exact "Demo recording started!" marker
    tap("F6", 0.10)
    t_rec_wait = time.monotonic()
    rec_started_at = t_rec_wait
    while time.monotonic() - t_rec_wait < 6.0:
        time.sleep(0.02)
        if os.path.exists(DBGLOG) and "Demo recording started!" in open(DBGLOG, errors="ignore").read():
            rec_started_at = time.monotonic()
            break

    # Execute deterministic event schedule with high-precision monotonic timing
    for ev in events:
        target_t, kind, arg, val = float(ev[0]), ev[1], ev[2], ev[3]
        while True:
            rem = target_t - (time.monotonic() - rec_started_at)
            if rem <= 0:
                break
            time.sleep(min(rem, 0.005))
        actual_t = time.monotonic() - rec_started_at
        if kind == "key":
            set_k(arg, bool(val))
        elif kind == "btn":
            set_b(arg, bool(val))
        elif kind == "mouse_dx":
            move_mouse(arg, val)
        executed.append({"t_sched": round(target_t, 4), "t_actual": round(actual_t, 4), "kind": kind, "arg": arg, "val": val})

    # Wait remaining duration
    while (time.monotonic() - rec_started_at) < duration:
        time.sleep(0.02)

    # Release any held keys/buttons safely
    for k in ("w", "s", "a", "d", "Shift_L", "space"):
        set_k(k, False)
    for b in (1, 3):
        set_b(b, False)
    time.sleep(0.1)
    tap("F7", 0.12)
    time.sleep(1.2)
finally:
    X11.XCloseDisplay(dpy)
    sb.terminate()
    try: sb.wait(timeout=3)
    except Exception: sb.kill()
    xvfb.terminate()
    try: xvfb.wait(timeout=3)
    except Exception: xvfb.kill()

# Parse echoed cvars & error/warning lines from debug.log
log_warnings = []
if os.path.exists(DBGLOG):
    lines = open(DBGLOG, errors="ignore").read().splitlines()
    in_dump = False
    for ln in lines:
        s = ln.strip()
        low = s.lower()
        if any(tok in low for tok in ("error", "warning", "failed", "cannot spawn", "invalid spawn")):
            if len(log_warnings) < 40:
                log_warnings.append(s[:220])
        if "CVAR_DUMP_BEGIN" in s:
            in_dump = True
            continue
        if "CVAR_DUMP_END" in s:
            in_dump = False
            continue
        if in_dump and s.startswith("p_"):
            parts = s.split()
            if len(parts) >= 2:
                try:
                    cvar_map[parts[0]] = float(parts[1])
                except ValueError:
                    cvar_map[parts[0]] = parts[1]

meta = {
    "name": name,
    "map": map_name,
    "team": team,
    "unit": unit,
    "spawn_id": spawn_id,
    "duration": duration,
    "demo_bytes": os.path.getsize(DEMO_PATH) if os.path.exists(DEMO_PATH) else 0,
    "cvars": cvar_map,
    "debug_log_warnings": log_warnings,
    "events": executed,
}
with open(META_PATH, "w") as f:
    json.dump(meta, f, indent=2)
print(json.dumps({"ok": os.path.exists(DEMO_PATH), "name": name, "demo_bytes": meta["demo_bytes"], "cvars_n": len(cvar_map), "events_n": len(executed), "log_warnings_n": len(log_warnings)}))
'''


def verify_spawned_demo(demo_path: Path) -> dict[str, Any]:
    """Hard pre-test spawn verification gate: fail fast unless player spawned on map (status == 4)."""
    if str(ROOT_DIR) not in sys.path:
        sys.path.insert(0, str(ROOT_DIR))
    import demo_replay
    import server

    dec = demo_replay.decode_native_demo(demo_path, server.SilverbackNetDecoder)
    tl = dec.get("timeline") or []
    if len(tl) < 5:
        raise RuntimeError(f"SPAWN GATE FAILED for {demo_path.name}: only {len(tl)} decoded frames")
    p0 = tl[0].get("pov") or {}
    init_status = int(p0.get("status") or 0)
    statuses = sorted(set(int((fr.get("pov") or {}).get("status") or 0) for fr in tl))
    x0, z0 = float(p0.get("x") or 0.0), float(p0.get("z") or 0.0)
    max_disp = max(
        ((float((fr.get("pov") or {}).get("x") or 0.0) - x0) ** 2 + (float((fr.get("pov") or {}).get("z") or 0.0) - z0) ** 2) ** 0.5
        for fr in tl
    )
    max_vel = max(
        (
            float((fr.get("pov") or {}).get("vel_x") or 0.0) ** 2
            + float((fr.get("pov") or {}).get("vel_y") or 0.0) ** 2
            + float((fr.get("pov") or {}).get("vel_z") or 0.0) ** 2
        ) ** 0.5
        for fr in tl
    )
    anims = sorted(set((int((fr.get("pov") or {}).get("anim") or 0), int((fr.get("pov") or {}).get("anim2") or 0)) for fr in tl))
    if init_status != 4:
        raise RuntimeError(
            f"PRE-TEST SPAWN GATE FAILED for {demo_path.name}: frame 0 status={init_status} "
            f"(statuses={statuses}, expected 4=STATUS_UNIT spawned on 3D map, not lobby/spawn-select UI!)"
        )
    if max_disp < 0.25 and max_vel < 10.0 and len(anims) <= 1:
        raise RuntimeError(
            f"PRE-TEST SPAWN GATE FAILED for {demo_path.name}: spawned status=4 but zero gameplay activity "
            f"(max_disp={max_disp:.2f}m, max_vel={max_vel:.1f} SB/s, anim_states={len(anims)})"
        )
    return {
        "spawn_verified": True,
        "initial_status": init_status,
        "statuses": statuses,
        "unit_type": str(p0.get("typeName") or ""),
        "frames": len(tl),
        "max_disp_m": round(max_disp, 2),
        "max_vel_sb": round(max_vel, 1),
        "distinct_anims": len(anims),
    }


def upload_runner() -> None:
    proc = subprocess.run(
        ["ssh", CLOUDTOP_HOST, f"cat > {REMOTE_RUNNER}"],
        input=REMOTE_SCRIPT.encode("utf-8"),
        check=True,
    )
    assert proc.returncode == 0


def record_one(name: str, cfg: dict[str, Any], disp: str = ":92") -> dict[str, Any]:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    payload = dict(cfg)
    payload["name"] = name
    payload["disp"] = disp
    t0 = time.time()
    out = subprocess.check_output(
        ["ssh", CLOUDTOP_HOST, f"python3 {REMOTE_RUNNER} {json.dumps(json.dumps(payload))}"],
        text=True,
    ).strip()
    info = json.loads(out.splitlines()[-1])
    demo_local = OUT_DIR / f"loopb_{name}.demo"
    meta_local = OUT_DIR / f"loopb_{name}.inputs.json"
    subprocess.run(
        ["scp", "-q", f"{CLOUDTOP_HOST}:~/.local/share/savagedrx/demos/loopb_{name}.demo", str(demo_local)],
        check=True,
    )
    subprocess.run(
        ["scp", "-q", f"{CLOUDTOP_HOST}:/tmp/loopb_{name}.inputs.json", str(meta_local)],
        check=True,
    )
    spawn_check = verify_spawned_demo(demo_local)
    info.update(spawn_check)
    info["wall_s"] = round(time.time() - t0, 2)
    info["demo_local"] = str(demo_local)
    info["meta_local"] = str(meta_local)
    return info


def main() -> int:
    ap = argparse.ArgumentParser(description="Record Loop B deterministic maneuvers on Cloudtop Silverback64")
    ap.add_argument("--scenarios", nargs="*", default=list(SCENARIOS.keys()), help="Scenario names to record")
    ap.add_argument("--disp", default=":92", help="X11 display on Cloudtop")
    args = ap.parse_args()

    upload_runner()
    results = []
    base_disp = int(str(args.disp).lstrip(":") or "92")
    for idx, nm in enumerate(args.scenarios):
        if nm not in SCENARIOS:
            print(f"Unknown scenario: {nm}", file=sys.stderr)
            return 2
        cur_disp = f":{base_disp + (idx % 6)}"
        print(f"[LoopB] Recording {nm} ({SCENARIOS[nm]['map']}, {SCENARIOS[nm]['unit']}) on {cur_disp}...", flush=True)
        res = record_one(nm, SCENARIOS[nm], disp=cur_disp)
        print(f"  -> ok={res['ok']} demo={res['demo_bytes']}B cvars={res['cvars_n']} events={res['events_n']} wall={res['wall_s']}s", flush=True)
        results.append(res)
    summary_path = OUT_DIR / "recording_manifest.json"
    summary_path.write_text(json.dumps(results, indent=2))
    print(f"[LoopB] Saved {len(results)} scenarios -> {summary_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
