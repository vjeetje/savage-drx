#!/usr/bin/env python3
"""Controlled Low-Confidence Mechanics Experiment Recorder on Cloudtop Silverback64.

Records deterministic `.demo` + `960x540` `.mp4` + keyframe PNGs + `.inputs.json` + `debug.log`
on `duel_garden_beta11` (`spawnfrom 130` Team 1 / `spawnfrom 131` Team 2, `status=4` verified)
into `training_data/experiments/<exp_name>/` (never touching `demos/duel_maneuvers/`).
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
OUT_BASE = ROOT / "training_data" / "experiments"
CLOUDTOP_HOST = "xrasschaert.c.googlers.com"
REMOTE_RUNNER = "/tmp/cloudtop_exp_runner.py"

EXPERIMENTS: dict[str, dict[str, Any]] = {
    "exp_human_repeater_items": {
        "map": "duel_garden_beta11",
        "team": 1,
        "unit": "human_savage",
        "spawn_id": 130,
        "post_spawn_cmds": [
            "giveitem 0 human_repeater 1 1",
            "giveitem 0 human_ammo_pack 3 2",
            "giveitem 0 human_medkit 3 3",
            "giveitem 0 human_landmine 5 4",
        ],
        "duration": 15.0,
        "events": [
            # Drain stamina via sprint + jump
            [0.50, "key", "w", 1],
            [0.60, "key", "Shift_L", 1],
            [1.60, "key", "space", 1],
            [1.72, "key", "space", 0],
            [2.40, "key", "Shift_L", 0],
            [2.60, "key", "w", 0],
            [2.80, "mark", "01_after_sprint", 0],
            # Slot 2: human_repeater spinup + sustained fire (2.2s)
            [3.00, "key", "2", 1],
            [3.10, "key", "2", 0],
            [3.40, "btn", 1, 1],
            [4.50, "mark", "02_repeater_firing", 0],
            [5.60, "btn", 1, 0],
            [5.90, "mark", "03_repeater_after", 0],
            # Slot 3: human_ammo_pack use (check ammo + stamina delta!)
            [6.20, "key", "3", 1],
            [6.30, "key", "3", 0],
            [6.60, "btn", 1, 1],
            [6.78, "btn", 1, 0],
            [7.30, "mark", "04_after_ammo_pack", 0],
            # Slot 4: human_medkit use (instant heal vs dropped entity?)
            [7.60, "key", "4", 1],
            [7.70, "key", "4", 0],
            [8.00, "btn", 1, 1],
            [8.18, "btn", 1, 0],
            [8.80, "mark", "05_after_medkit", 0],
            # Slot 5: human_landmine deploy
            [9.20, "key", "5", 1],
            [9.30, "key", "5", 0],
            [9.60, "btn", 1, 1],
            [9.78, "btn", 1, 0],
            [10.50, "mark", "06_after_landmine", 0],
            # Switch back to slot 2 to read post-ammopack ammo count
            [11.00, "key", "2", 1],
            [11.10, "key", "2", 0],
            [11.60, "mark", "07_slot2_check", 0],
        ],
    },
    "exp_beast_blaze_items": {
        "map": "duel_garden_beta11",
        "team": 2,
        "unit": "beast_predator",
        "spawn_id": 131,
        "post_spawn_cmds": [
            "giveitem 0 beast_fire2 1 1",
            "giveitem 0 beast_stamina_boost 3 2",
            "giveitem 0 beast_mana_stone 3 3",
            "giveitem 0 beast_fire_trap 5 4",
        ],
        "duration": 15.0,
        "events": [
            # Drain stamina via sprint + 2x RMB leap
            [0.50, "key", "w", 1],
            [0.60, "key", "Shift_L", 1],
            [1.00, "btn", 3, 1],
            [1.12, "btn", 3, 0],
            [1.90, "btn", 3, 1],
            [2.02, "btn", 3, 0],
            [2.70, "key", "Shift_L", 0],
            [2.90, "key", "w", 0],
            [3.10, "mark", "01_after_leaps", 0],
            # Slot 2: beast_fire2 (Blaze) sustained cast (2.0s)
            [3.30, "key", "2", 1],
            [3.40, "key", "2", 0],
            [3.70, "btn", 1, 1],
            [4.70, "mark", "02_blaze_casting", 0],
            [5.70, "btn", 1, 0],
            [6.00, "mark", "03_blaze_after", 0],
            # Slot 3: beast_stamina_boost (Frenzy)
            [6.30, "key", "3", 1],
            [6.40, "key", "3", 0],
            [6.70, "btn", 1, 1],
            [6.88, "btn", 1, 0],
            [7.50, "mark", "04_after_stamina_boost", 0],
            # Slot 4: beast_mana_stone
            [7.80, "key", "4", 1],
            [7.90, "key", "4", 0],
            [8.20, "btn", 1, 1],
            [8.38, "btn", 1, 0],
            [9.00, "mark", "05_after_mana_stone", 0],
            # Slot 5: beast_fire_trap
            [9.40, "key", "5", 1],
            [9.50, "key", "5", 0],
            [9.80, "btn", 1, 1],
            [9.98, "btn", 1, 0],
            [10.70, "mark", "06_after_fire_trap", 0],
        ],
    },
    "exp_human_bow_charge": {
        "map": "duel_garden_beta11",
        "team": 1,
        "unit": "human_nomad",
        "spawn_id": 130,
        "post_spawn_cmds": [
            "giveitem 0 human_bow 1 1",
        ],
        "duration": 13.0,
        "events": [
            # Switch to Slot 2 (human_bow)
            [0.50, "key", "2", 1],
            [0.60, "key", "2", 0],
            [0.90, "mark", "01_bow_idle", 0],
            # Quick tap shot (0.18s)
            [1.10, "btn", 1, 1],
            [1.28, "btn", 1, 0],
            [2.00, "mark", "02_after_tap_shot", 0],
            # Walk forward while charging (measures speedPenalty during draw!)
            [2.40, "key", "w", 1],
            [2.80, "btn", 1, 1],
            [3.60, "mark", "03_charging_while_walking", 0],
            [4.50, "btn", 1, 0],
            [5.00, "key", "w", 0],
            [5.30, "mark", "04_after_full_charge", 0],
            # 3 rapid shots to measure minimum refresh cadence
            [5.80, "btn", 1, 1],
            [5.95, "btn", 1, 0],
            [7.00, "btn", 1, 1],
            [7.15, "btn", 1, 0],
            [8.20, "btn", 1, 1],
            [8.35, "btn", 1, 0],
            [9.20, "mark", "05_after_rapid_shots", 0],
        ],
    },
    "exp_beast_charged_manastone_camo_protect": {
        "map": "duel_garden_beta11",
        "team": 2,
        "unit": "beast_predator",
        "spawn_id": 131,
        "post_spawn_cmds": [
            "giveitem 0 beast_fire2 1 1",
            "giveitem 0 beast_mana_stone 3 2",
            "giveitem 0 beast_camouflage 3 3",
            "giveitem 0 beast_protect 3 4",
        ],
        "duration": 15.0,
        "events": [
            # Cast beast_fire2 for 1.5s to drain mana 100 -> ~70
            [0.50, "key", "2", 1],
            [0.60, "key", "2", 0],
            [0.90, "btn", 1, 1],
            [2.40, "btn", 1, 0],
            [2.70, "mark", "01_after_blaze_drain", 0],
            # Slot 3: beast_mana_stone — hold LMB 1.0s (>800ms chargeTime!) to throw shards, then step forward to pick up
            [3.00, "key", "3", 1],
            [3.10, "key", "3", 0],
            [3.40, "btn", 1, 1],
            [4.45, "btn", 1, 0],
            [4.90, "mark", "02_after_manastone_throw", 0],
            [5.20, "key", "w", 1],
            [6.20, "key", "w", 0],
            [6.50, "mark", "03_after_shard_walk", 0],
            # Slot 4: beast_camouflage (Mist Shroud)
            [6.90, "key", "4", 1],
            [7.00, "key", "4", 0],
            [7.30, "btn", 1, 1],
            [7.48, "btn", 1, 0],
            [8.20, "mark", "04_after_camouflage", 0],
            # Slot 5: beast_protect (Storm Shield)
            [8.70, "key", "5", 1],
            [8.80, "key", "5", 0],
            [9.10, "btn", 1, 1],
            [9.28, "btn", 1, 0],
            [10.20, "mark", "05_after_protect", 0],
        ],
    },
    "exp_human_selfdmg_medkit": {
        "map": "duel_garden_beta11",
        "team": 1,
        "unit": "human_savage",
        "spawn_id": 130,
        "post_spawn_cmds": [
            "giveitem 0 human_mortar 10 1",
            "giveitem 0 human_medkit 3 2",
        ],
        "duration": 14.0,
        "events": [
            # Switch to Slot 2 (human_mortar), pitch down to aim at feet, fire for self-damage splash!
            [0.50, "key", "2", 1],
            [0.60, "key", "2", 0],
            [0.90, "mouse", 0, 320],
            [1.20, "btn", 1, 1],
            [1.38, "btn", 1, 0],
            [2.80, "mark", "01_after_mortar_selfdmg", 0],
            # Fire a second mortar just in case
            [3.20, "btn", 1, 1],
            [3.38, "btn", 1, 0],
            [4.80, "mark", "02_after_mortar2", 0],
            # Switch to Slot 3 (human_medkit) and heal while damaged!
            [5.30, "key", "3", 1],
            [5.40, "key", "3", 0],
            [5.80, "btn", 1, 1],
            [5.98, "btn", 1, 0],
            [6.60, "mark", "03_after_medkit_t1", 0],
            [9.50, "mark", "04_after_medkit_t4", 0],
        ],
    },
    "exp_human_deployables_relocater": {
        "map": "duel_garden_beta11",
        "team": 1,
        "unit": "human_savage",
        "spawn_id": 130,
        "post_spawn_cmds": [
            "giveitem 0 human_imobilizer 3 2",
            "giveitem 0 human_disruptor 3 3",
            "giveitem 0 human_relocater 3 4",
        ],
        "duration": 15.0,
        "events": [
            # Slot 3: human_imobilizer throw
            [0.50, "key", "3", 1],
            [0.60, "key", "3", 0],
            [0.90, "btn", 1, 1],
            [1.10, "btn", 1, 0],
            [1.80, "mark", "01_after_imobilizer", 0],
            # Slot 4: human_disruptor throw
            [2.30, "key", "4", 1],
            [2.40, "key", "4", 0],
            [2.70, "btn", 1, 1],
            [2.90, "btn", 1, 0],
            [3.60, "mark", "02_after_disruptor", 0],
            # Slot 5: human_relocater deploy, walk away 2.0s, then trigger teleport!
            [4.20, "key", "5", 1],
            [4.30, "key", "5", 0],
            [4.70, "btn", 1, 1],
            [4.90, "btn", 1, 0],
            [5.50, "mark", "03_after_relocater_place", 0],
            [5.80, "key", "w", 1],
            [7.80, "key", "w", 0],
            [8.20, "mark", "04_walked_away", 0],
            [8.60, "btn", 1, 1],
            [8.80, "btn", 1, 0],
            [9.80, "mark", "05_after_relocater_trigger", 0],
        ],
    },
    "exp_human_charged_grenades_demopack": {
        "map": "duel_garden_beta11",
        "team": 1,
        "unit": "human_savage",
        "spawn_id": 130,
        "post_spawn_cmds": [
            "giveitem 0 human_imobilizer 2 2",
            "giveitem 0 human_disruptor 3 3",
            "giveitem 0 human_demo_pack 1 4",
        ],
        "duration": 18.0,
        "events": [
            # Slot 3: human_imobilizer — hold LMB 1.05s (>800ms chargeTime) to throw, watch 3.0s fuse
            [0.50, "key", "3", 1],
            [0.60, "key", "3", 0],
            [0.90, "btn", 1, 1],
            [1.95, "btn", 1, 0],
            [2.40, "mark", "01_imobilizer_thrown", 0],
            [5.20, "mark", "02_imobilizer_post_fuse", 0],
            # Slot 4: human_disruptor — hold LMB 1.05s (>800ms chargeTime) to throw, watch 4.0s fuse
            [5.60, "key", "4", 1],
            [5.70, "key", "4", 0],
            [6.00, "btn", 1, 1],
            [7.05, "btn", 1, 0],
            [7.50, "mark", "03_disruptor_thrown", 0],
            [11.30, "mark", "04_disruptor_post_fuse", 0],
            # Slot 5: human_demo_pack — tap LMB (useWeaponFire 0), watch 5.0s fuse & self-damage/auto-switch
            [11.70, "key", "5", 1],
            [11.80, "key", "5", 0],
            [12.10, "btn", 1, 1],
            [12.30, "btn", 1, 0],
            [12.90, "mark", "05_demopack_placed", 0],
            [17.50, "mark", "06_demopack_post_fuse", 0],
        ],
    },
    "exp_beast_snare_immolate": {
        "map": "duel_garden_beta11",
        "team": 2,
        "unit": "beast_predator",
        "spawn_id": 131,
        "post_spawn_cmds": [
            "giveitem 0 beast_snare 3 2",
            "giveitem 0 beast_immolate 1 3",
        ],
        "duration": 14.0,
        "events": [
            # Slot 3: beast_snare — hold LMB 1.05s (>800ms chargeTime) to throw, watch 3.0s fuse
            [0.50, "key", "3", 1],
            [0.60, "key", "3", 0],
            [0.90, "btn", 1, 1],
            [1.95, "btn", 1, 0],
            [2.40, "mark", "01_snare_thrown", 0],
            [5.20, "mark", "02_snare_post_fuse", 0],
            # Slot 4: beast_immolate — tap LMB (useWeaponFire 0), watch 5.0s fuse / state / self-detonation
            [5.70, "key", "4", 1],
            [5.80, "key", "4", 0],
            [6.10, "btn", 1, 1],
            [6.30, "btn", 1, 0],
            [6.90, "mark", "03_immolate_active", 0],
            [9.00, "mark", "04_immolate_mid", 0],
            [12.20, "mark", "05_immolate_post_fuse", 0],
        ],
    },
    "exp_human_discharger_coilrifle": {
        "map": "duel_garden_beta11",
        "team": 1,
        "unit": "human_savage",
        "spawn_id": 130,
        "post_spawn_cmds": [
            "giveitem 0 human_discharger 20 1",
            "giveitem 0 human_coilrifle 13 2",
        ],
        "duration": 14.0,
        "events": [
            # Slot 2: human_discharger — quick tap, then 1.2s charged shot while walking
            [0.50, "key", "2", 1],
            [0.60, "key", "2", 0],
            [0.90, "btn", 1, 1],
            [1.08, "btn", 1, 0],
            [1.50, "mark", "01_discharger_tap", 0],
            [1.90, "key", "w", 1],
            [2.20, "btn", 1, 1],
            [3.00, "mark", "02_discharger_charging", 0],
            [3.40, "btn", 1, 0],
            [3.80, "key", "w", 0],
            [4.20, "mark", "03_discharger_released", 0],
            # Slot 3: human_coilrifle — 3 shots to measure exact refresh cadence (900ms) & ammo
            [4.80, "key", "3", 1],
            [4.90, "key", "3", 0],
            [5.30, "btn", 1, 1],
            [5.45, "btn", 1, 0],
            [5.80, "mark", "04_coilrifle_shot1", 0],
            [6.40, "btn", 1, 1],
            [6.55, "btn", 1, 0],
            [7.50, "btn", 1, 1],
            [7.65, "btn", 1, 0],
            [8.20, "mark", "05_coilrifle_after3", 0],
        ],
    },
    "exp_beast_entropy2_strata3": {
        "map": "duel_garden_beta11",
        "team": 2,
        "unit": "beast_shaman",
        "spawn_id": 131,
        "post_spawn_cmds": [
            "giveitem 0 beast_entropy2 1 1",
            "giveitem 0 beast_strata3 1 2",
        ],
        "duration": 14.0,
        "events": [
            # Slot 2: beast_entropy2 (continuous beam, 50ms refresh, 1 mana/tick = 20 mana/s)
            [0.50, "key", "2", 1],
            [0.60, "key", "2", 0],
            [0.90, "btn", 1, 1],
            [1.90, "mark", "01_entropy2_beaming", 0],
            [2.90, "btn", 1, 0],
            [3.30, "mark", "02_entropy2_after", 0],
            # Slot 3: beast_strata3 (2.666s charge, 20 manaCost)
            [4.00, "key", "3", 1],
            [4.10, "key", "3", 0],
            [4.50, "btn", 1, 1],
            [6.00, "mark", "03_strata3_charging", 0],
            [7.40, "btn", 1, 0],
            [8.00, "mark", "04_strata3_released", 0],
        ],
    },
    "exp_siege_ballista_behemoth": {
        "map": "duel_garden_beta11",
        "team": 1,
        "unit": "human_ballista",
        "spawn_id": 130,
        "post_spawn_cmds": [],
        "duration": 11.0,
        "events": [
            [0.50, "mark", "01_ballista_spawn", 0],
            [0.80, "key", "w", 1],
            [2.20, "key", "Shift_L", 1],
            [2.80, "key", "space", 1],
            [2.95, "key", "space", 0],
            [3.20, "mark", "02_ballista_move_jump", 0],
            [3.80, "key", "Shift_L", 0],
            [4.00, "key", "w", 0],
            [4.50, "btn", 1, 1],
            [4.70, "btn", 1, 0],
            [5.20, "mark", "03_ballista_shot1", 0],
            [7.50, "btn", 1, 1],
            [7.70, "btn", 1, 0],
            [8.20, "mark", "04_ballista_shot2", 0],
        ],
    },
    "exp_beast_behemoth_siege": {
        "map": "duel_garden_beta11",
        "team": 2,
        "unit": "beast_behemoth",
        "spawn_id": 131,
        "post_spawn_cmds": [],
        "duration": 11.0,
        "events": [
            [0.50, "mark", "01_behemoth_spawn", 0],
            [0.80, "key", "w", 1],
            [2.00, "key", "space", 1],
            [2.15, "key", "space", 0],
            [2.60, "mark", "02_behemoth_walk_jump", 0],
            [3.40, "key", "w", 0],
            [3.90, "btn", 1, 1],
            [4.10, "btn", 1, 0],
            [4.50, "mark", "03_behemoth_melee", 0],
            [6.20, "btn", 3, 1],
            [6.40, "btn", 3, 0],
            [6.80, "mark", "04_behemoth_rmb", 0],
        ],
    },
    "exp_states_buffs_dots": {
        "map": "duel_garden_beta11",
        "team": 1,
        "unit": "human_savage",
        "spawn_id": 130,
        "post_spawn_cmds": [],
        "extra_binds": {
            "f1": "givestate 0 adrenaline 3000",
            "f2": "givestate 0 electrify 3000",
            "f3": "givestate 0 officer 4000",
            "f4": "givestate 0 poisoned 3000",
            "f5": "givestate 0 object_fire 3000",
        },
        "duration": 21.0,
        "events": [
            # Baseline walk forward 1.2s (measure baseline walk speed & HP=470)
            [0.50, "key", "w", 1],
            [1.70, "key", "w", 0],
            [1.90, "mark", "01_baseline_walk", 0],
            # F1: adrenaline (3.0s) + walk forward 1.5s to measure live speedMult!
            [2.20, "key", "F1", 1],
            [2.32, "key", "F1", 0],
            [2.60, "key", "w", 1],
            [3.30, "mark", "02_adrenaline_active", 0],
            [4.10, "key", "w", 0],
            # Wait for adrenaline expiry, then F2: electrify (3.0s) + melee swing
            [5.60, "key", "F2", 1],
            [5.72, "key", "F2", 0],
            [6.10, "btn", 1, 1],
            [6.28, "btn", 1, 0],
            [6.50, "mark", "03_electrify_active", 0],
            # Wait for electrify expiry, then F3: officer (4.0s) to measure HP mult & regen!
            [9.10, "key", "F3", 1],
            [9.22, "key", "F3", 0],
            [9.80, "mark", "04_officer_active", 0],
            # Wait for officer expiry, then F4: poisoned (3.0s) to measure poison DoT!
            [13.60, "key", "F4", 1],
            [13.72, "key", "F4", 0],
            [14.50, "mark", "05_poisoned_active", 0],
            # Wait for poison expiry, then F5: object_fire (3.0s) to measure fire DoT!
            [17.10, "key", "F5", 1],
            [17.22, "key", "F5", 0],
            [18.20, "mark", "06_fire_active", 0],
        ],
    },
    "exp_human_pulsegun_scattergun_sniperbow": {
        "map": "duel_garden_beta11",
        "team": 1,
        "unit": "human_savage",
        "spawn_id": 130,
        "post_spawn_cmds": [
            "giveitem 0 human_pulsegun 1 1",
            "giveitem 0 human_scattergun 1 2",
            "giveitem 0 human_sniperbow 1 3",
        ],
        "duration": 16.0,
        "events": [
            # Slot 2: human_pulsegun sustained burst (2.0s)
            [0.50, "key", "2", 1],
            [0.60, "key", "2", 0],
            [0.90, "btn", 1, 1],
            [1.90, "mark", "01_pulsegun_firing", 0],
            [2.90, "btn", 1, 0],
            [3.30, "mark", "02_pulsegun_after", 0],
            # Slot 3: human_scattergun 3 shots
            [3.70, "key", "3", 1],
            [3.80, "key", "3", 0],
            [4.20, "btn", 1, 1],
            [4.38, "btn", 1, 0],
            [5.30, "btn", 1, 1],
            [5.48, "btn", 1, 0],
            [6.10, "mark", "03_scattergun_after", 0],
            # Slot 4: human_sniperbow walk + full charge (1.5s) + fire
            [6.70, "key", "4", 1],
            [6.80, "key", "4", 0],
            [7.20, "key", "w", 1],
            [7.60, "btn", 1, 1],
            [8.60, "mark", "04_sniperbow_charging", 0],
            [9.20, "btn", 1, 0],
            [9.60, "key", "w", 0],
            [10.20, "mark", "05_sniperbow_after", 0],
        ],
    },
    "exp_human_catapult_siege": {
        "map": "duel_garden_beta11",
        "team": 1,
        "unit": "human_catapult",
        "spawn_id": 130,
        "post_spawn_cmds": [],
        "duration": 13.0,
        "events": [
            [0.50, "mark", "01_catapult_spawn", 0],
            [0.90, "key", "w", 1],
            [2.10, "key", "space", 1],
            [2.25, "key", "space", 0],
            [2.70, "mark", "02_catapult_walk_jump", 0],
            [3.50, "key", "w", 0],
            # Fire boulder shot 1 & shot 2
            [4.00, "btn", 1, 1],
            [4.20, "btn", 1, 0],
            [4.90, "mark", "03_catapult_shot1", 0],
            [9.50, "btn", 1, 1],
            [9.70, "btn", 1, 0],
            [10.50, "mark", "04_catapult_shot2", 0],
        ],
    },
    "exp_beast_fire3_strata2_entropy3": {
        "map": "duel_garden_beta11",
        "team": 2,
        "unit": "beast_shaman",
        "spawn_id": 131,
        "post_spawn_cmds": [
            "giveitem 0 beast_fire3 1 1",
            "giveitem 0 beast_strata2 1 2",
            "giveitem 0 beast_entropy3 1 3",
        ],
        "duration": 16.0,
        "events": [
            # Slot 2: beast_fire3 (2 shots)
            [0.50, "key", "2", 1],
            [0.60, "key", "2", 0],
            [0.90, "btn", 1, 1],
            [1.10, "btn", 1, 0],
            [1.70, "mark", "01_fire3_shot1", 0],
            [2.80, "btn", 1, 1],
            [3.00, "btn", 1, 0],
            [3.60, "mark", "02_fire3_shot2", 0],
            # Slot 3: beast_strata2 (Rupture)
            [4.20, "key", "3", 1],
            [4.30, "key", "3", 0],
            [4.70, "btn", 1, 1],
            [5.80, "btn", 1, 0],
            [6.40, "mark", "03_strata2_cast", 0],
            # Slot 4: beast_entropy3 (Rabid / Chaos)
            [7.20, "key", "4", 1],
            [7.30, "key", "4", 0],
            [7.80, "btn", 1, 1],
            [9.20, "btn", 1, 0],
            [9.90, "mark", "04_entropy3_cast", 0],
        ],
    },
    "exp_states_slow_shields_barbequed": {
        "map": "duel_garden_beta11",
        "team": 1,
        "unit": "human_savage",
        "spawn_id": 130,
        "post_spawn_cmds": [],
        "extra_binds": {
            "f1": "givestate 0 imobilize 3000",
            "f2": "givestate 0 snare 3000",
            "f3": "givestate 0 barbequed 3000",
            "f4": "givestate 0 fire_shield 3000",
            "f5": "givestate 0 magshield 3000",
        },
        "duration": 22.0,
        "events": [
            # Walk off platform onto ground/water first so we have open flat space
            [0.40, "key", "w", 1],
            [1.60, "key", "w", 0],
            # F1: imobilize (3.0s) + walk forward + jump to measure exact speedMult & jumpMult!
            [2.00, "key", "F1", 1],
            [2.12, "key", "F1", 0],
            [2.40, "key", "w", 1],
            [3.00, "key", "space", 1],
            [3.15, "key", "space", 0],
            [3.25, "mark", "01_imobilize_active", 0],
            [4.20, "key", "w", 0],
            # Wait for imobilize expiry, then F2: snare (3.0s) + walk forward!
            [5.60, "key", "F2", 1],
            [5.72, "key", "F2", 0],
            [6.00, "key", "w", 1],
            [6.90, "mark", "02_snare_active", 0],
            [7.80, "key", "w", 0],
            # Wait for snare expiry, then F3: barbequed (3.0s) to prove live 15 DPS burn DoT!
            [9.20, "key", "F3", 1],
            [9.32, "key", "F3", 0],
            [10.50, "mark", "03_barbequed_active", 0],
            # Wait for barbequed expiry, then F4: fire_shield (3.0s) to prove live HP delta!
            [12.80, "key", "F4", 1],
            [12.92, "key", "F4", 0],
            [14.00, "mark", "04_fire_shield_active", 0],
            # Wait for fire_shield expiry, then F5: magshield (3.0s)!
            [16.40, "key", "F5", 1],
            [16.52, "key", "F5", 0],
            [17.50, "mark", "05_magshield_active", 0],
        ],
    },
    "exp_fall_damage_and_levelup": {
        "map": "duel_garden_beta11",
        "team": 1,
        "unit": "human_savage",
        "spawn_id": 130,
        "post_spawn_cmds": [],
        "extra_binds": {
            "f1": "giveexp 0 1000",
            "f2": "giveexp 0 3000",
            "f3": "givegold 0 2500",
        },
        "duration": 13.0,
        "events": [
            [0.50, "mark", "01_spawn_lvl1", 0],
            # Turn right (+140px yaw) and walk off the 12.5m platform onto solid grass!
            [0.90, "mouse", 140, 0],
            [1.20, "key", "w", 1],
            [2.60, "key", "w", 0],
            [3.20, "mark", "02_after_high_drop", 0],
            # F1: giveexp 0 1000 -> check level & maxHp/HP scaling!
            [4.00, "key", "F1", 1],
            [4.12, "key", "F1", 0],
            [4.80, "mark", "03_after_exp_1000", 0],
            # F2: giveexp 0 3000 -> check higher level scaling!
            [5.80, "key", "F2", 1],
            [5.92, "key", "F2", 0],
            [6.60, "mark", "04_after_exp_3000", 0],
            # F3: givegold 0 2500
            [7.50, "key", "F3", 1],
            [7.62, "key", "F3", 0],
            [8.40, "mark", "05_after_gold", 0],
        ],
    },
    "exp_commander_buildings_research": {
        "map": "duel_garden_beta11",
        "team": 1,
        "unit": "human_savage",
        "spawn_id": 130,
        "post_spawn_cmds": [],
        "extra_binds": {
            "f1": "spawnbuilding 1 human_armory 100 -1800 -1800 0 1 1",
            "f2": "researchobject 1 human_adrenaline 1 1 1 1",
            "f3": "researchobject 1 human_electrify 1 1 1 1",
            "f4": "researchobject 1 human_magnetic_shield 1 1 1 1",
            "f5": "givestate 0 rabid 3000",
        },
        "duration": 14.0,
        "events": [
            [0.50, "mark", "01_initial", 0],
            [1.00, "key", "F1", 1],
            [1.12, "key", "F1", 0],
            [2.00, "mark", "02_after_armory", 0],
            [2.60, "key", "F2", 1],
            [2.72, "key", "F2", 0],
            [3.20, "key", "F3", 1],
            [3.32, "key", "F3", 0],
            [3.80, "key", "F4", 1],
            [3.92, "key", "F4", 0],
            [4.80, "mark", "03_after_research", 0],
            # F5: rabid (state 18) + walk forward to verify speedMult=1.0 vs regenMult=8.0!
            [5.50, "key", "F5", 1],
            [5.62, "key", "F5", 0],
            [6.00, "key", "w", 1],
            [7.20, "mark", "04_rabid_active", 0],
            [7.60, "key", "w", 0],
        ],
    },
    "exp_c1_magshield_vs_mortar": {
        "map": "duel_garden_beta11",
        "team": 1,
        "unit": "human_savage",
        "spawn_id": 130,
        "post_spawn_cmds": [
            "giveitem 0 human_mortar 10 1",
        ],
        "extra_binds": {
            "f1": "givestate 0 magshield 5000",
        },
        "duration": 12.0,
        "events": [
            # Switch to Slot 2 (human_mortar), pitch down at feet, fire baseline self-damage shot
            [0.40, "key", "2", 1],
            [0.50, "key", "2", 0],
            [0.80, "mouse", 0, 320],
            [1.10, "btn", 1, 1],
            [1.28, "btn", 1, 0],
            [3.00, "mark", "01_baseline_mortar_dmg", 0],
            # Activate magshield (state 4, armorAdd 0.8) and fire second mortar at feet!
            [3.60, "key", "F1", 1],
            [3.72, "key", "F1", 0],
            [4.20, "btn", 1, 1],
            [4.38, "btn", 1, 0],
            [6.20, "mark", "02_magshield_mortar_dmg", 0],
        ],
    },
    "exp_c2_beast_shield_vs_mortar": {
        "map": "duel_garden_beta11",
        "team": 1,
        "unit": "human_savage",
        "spawn_id": 130,
        "post_spawn_cmds": [
            "giveitem 0 human_mortar 10 1",
        ],
        "extra_binds": {
            "f1": "givestate 0 beast_shield 5000",
            "f2": "givestate 0 beast_protect 5000",
        },
        "duration": 14.0,
        "events": [
            [0.40, "key", "2", 1],
            [0.50, "key", "2", 0],
            [0.80, "mouse", 0, 320],
            # Activate beast_shield (state 20, armorAdd 0.5) and fire mortar at feet
            [1.20, "key", "F1", 1],
            [1.32, "key", "F1", 0],
            [1.80, "btn", 1, 1],
            [1.98, "btn", 1, 0],
            [3.80, "mark", "01_beast_shield_mortar", 0],
            # Wait for expiry, activate beast_protect (state 14) and fire mortar at feet
            [6.80, "key", "F2", 1],
            [6.92, "key", "F2", 0],
            [7.40, "btn", 1, 1],
            [7.58, "btn", 1, 0],
            [9.50, "mark", "02_beast_protect_mortar", 0],
        ],
    },
    "exp_c3_healing_states": {
        "map": "duel_garden_beta11",
        "team": 1,
        "unit": "human_savage",
        "spawn_id": 130,
        "post_spawn_cmds": [
            "giveitem 0 human_mortar 10 1",
        ],
        "extra_binds": {
            "f1": "givestate 0 human_potion 4000",
            "f2": "givestate 0 infirmary_heal 4000",
            "f3": "givestate 0 guardian_health 4000",
        },
        "duration": 19.0,
        "events": [
            # Self-damage with 2 mortars so HP drops well below 470
            [0.40, "key", "2", 1],
            [0.50, "key", "2", 0],
            [0.80, "mouse", 0, 320],
            [1.10, "btn", 1, 1],
            [1.28, "btn", 1, 0],
            [2.60, "btn", 1, 1],
            [2.78, "btn", 1, 0],
            [4.50, "mark", "01_damaged_before_heal", 0],
            # F1: human_potion (state 19) for 4.0s
            [4.80, "key", "F1", 1],
            [4.92, "key", "F1", 0],
            [6.50, "mark", "02_human_potion_active", 0],
            # Wait expiry, F2: infirmary_heal (state 21) for 4.0s
            [9.30, "key", "F2", 1],
            [9.42, "key", "F2", 0],
            [11.00, "mark", "03_infirmary_heal_active", 0],
            # Wait expiry, F3: guardian_health (state 29) for 4.0s
            [13.80, "key", "F3", 1],
            [13.92, "key", "F3", 0],
            [15.50, "mark", "04_guardian_health_active", 0],
        ],
    },
    "exp_d1_fall_damage_solid": {
        "map": "duel_garden_beta11",
        "team": 1,
        "unit": "human_savage",
        "spawn_id": 130,
        "post_spawn_cmds": [
            "set p_fallingDamage 1",
            "set p_minfallDamage 25",
        ],
        "duration": 10.0,
        "events": [
            [0.40, "mark", "01_platform_start", 0],
            # Turn right +280px and sprint off the 12.5m platform onto solid grass!
            [0.80, "mouse", 280, 0],
            [1.10, "key", "w", 1],
            [1.15, "key", "Shift_L", 1],
            [3.20, "key", "Shift_L", 0],
            [3.40, "key", "w", 0],
            [4.50, "mark", "02_after_solid_drop", 0],
        ],
    },
    "exp_d2_fall_water_and_heal_rates": {
        "map": "duel_garden_beta11",
        "team": 1,
        "unit": "human_savage",
        "spawn_id": 130,
        "post_spawn_cmds": [
            "set p_fallingDamage 1",
            "set p_minfallDamage 25",
        ],
        "extra_binds": {
            "f1": "givestate 0 poisoned 6000",
            "f2": "givestate 0 infirmary_heal 4000",
        },
        "duration": 15.0,
        "events": [
            # Walk straight off 12.5m platform into water (verify water cushions fall even with p_fallingDamage 1!)
            [0.50, "key", "w", 1],
            [2.00, "key", "w", 0],
            [2.80, "mark", "01_after_water_drop", 0],
            # F1: poisoned 6.0s (-90 HP) to damage player, then F2: infirmary_heal 4.0s to measure exact HP/s heal rate!
            [3.20, "key", "F1", 1],
            [3.32, "key", "F1", 0],
            [9.50, "mark", "02_after_poison_dmg", 0],
            [9.80, "key", "F2", 1],
            [9.92, "key", "F2", 0],
            [12.00, "mark", "03_infirmary_healing", 0],
        ],
    },
    "exp_e1_beast_glider_flight": {
        "map": "duel_garden_beta11",
        "team": 2,
        "unit": "beast_glider",
        "spawn_id": 131,
        "post_spawn_cmds": [],
        "duration": 11.0,
        "events": [
            [0.40, "mark", "01_glider_spawn", 0],
            [0.80, "key", "w", 1],
            [1.10, "key", "space", 1],
            [2.40, "mark", "02_glider_airborne", 0],
            [3.20, "key", "space", 0],
            [3.60, "key", "w", 0],
            # LMB acid / weapon fire
            [4.20, "btn", 1, 1],
            [4.50, "btn", 1, 0],
            [5.20, "mark", "03_glider_lmb", 0],
            [6.20, "btn", 3, 1],
            [6.50, "btn", 3, 0],
            [7.20, "mark", "04_glider_rmb", 0],
        ],
    },
    "exp_e2_beast_summoner_spells": {
        "map": "duel_garden_beta11",
        "team": 2,
        "unit": "beast_summoner",
        "spawn_id": 131,
        "post_spawn_cmds": [],
        "duration": 12.0,
        "events": [
            [0.40, "mark", "01_summoner_spawn", 0],
            [0.80, "key", "w", 1],
            [1.60, "key", "space", 1],
            [1.75, "key", "space", 0],
            [2.40, "key", "w", 0],
            [2.80, "mark", "02_summoner_walk", 0],
            # Fire beast_summoner_weapon (LMB)
            [3.30, "btn", 1, 1],
            [3.60, "btn", 1, 0],
            [4.50, "mark", "03_summoner_fire1", 0],
            [6.50, "btn", 1, 1],
            [6.80, "btn", 1, 0],
            [7.80, "mark", "04_summoner_fire2", 0],
        ],
    },
    "exp_e3_human_medic_unit": {
        "map": "duel_garden_beta11",
        "team": 1,
        "unit": "human_medic",
        "spawn_id": 130,
        "post_spawn_cmds": [],
        "duration": 10.0,
        "events": [
            [0.40, "mark", "01_medic_spawn", 0],
            [0.80, "key", "w", 1],
            [1.80, "key", "Shift_L", 1],
            [3.00, "key", "Shift_L", 0],
            [3.20, "key", "w", 0],
            [3.60, "mark", "02_medic_sprint", 0],
            [4.20, "btn", 1, 1],
            [4.40, "btn", 1, 0],
            [5.20, "mark", "03_medic_lmb", 0],
        ],
    },
    "exp_e4_human_legionnaire_launcher": {
        "map": "duel_garden_beta11",
        "team": 1,
        "unit": "human_legionnaire",
        "spawn_id": 130,
        "post_spawn_cmds": [
            "giveitem 0 human_launcher 10 1",
        ],
        "duration": 12.0,
        "events": [
            [0.40, "mark", "01_legionnaire_spawn", 0],
            [0.80, "key", "w", 1],
            [2.00, "key", "w", 0],
            # Switch to Slot 2 (human_launcher) and fire 3 grenades
            [2.40, "key", "2", 1],
            [2.50, "key", "2", 0],
            [2.90, "btn", 1, 1],
            [3.08, "btn", 1, 0],
            [3.80, "mark", "02_launcher_shot1", 0],
            [4.50, "btn", 1, 1],
            [4.68, "btn", 1, 0],
            [6.10, "btn", 1, 1],
            [6.28, "btn", 1, 0],
            [7.00, "mark", "03_launcher_shot3", 0],
        ],
    },
    "exp_e5_beast_t1_spells": {
        "map": "duel_garden_beta11",
        "team": 2,
        "unit": "beast_shaman",
        "spawn_id": 131,
        "post_spawn_cmds": [
            "giveitem 0 beast_fire1 1 1",
            "giveitem 0 beast_strata1 1 2",
            "giveitem 0 beast_entropy1 1 3",
        ],
        "duration": 14.0,
        "events": [
            # Slot 2: beast_fire1 (2 shots)
            [0.40, "key", "2", 1],
            [0.50, "key", "2", 0],
            [0.80, "btn", 1, 1],
            [1.00, "btn", 1, 0],
            [1.80, "btn", 1, 1],
            [2.00, "btn", 1, 0],
            [2.50, "mark", "01_fire1_after", 0],
            # Slot 3: beast_strata1 (2 shots)
            [3.00, "key", "3", 1],
            [3.10, "key", "3", 0],
            [3.50, "btn", 1, 1],
            [3.70, "btn", 1, 0],
            [4.80, "btn", 1, 1],
            [5.00, "btn", 1, 0],
            [5.60, "mark", "02_strata1_after", 0],
            # Slot 4: beast_entropy1 (2 shots)
            [6.20, "key", "4", 1],
            [6.30, "key", "4", 0],
            [6.70, "btn", 1, 1],
            [6.90, "btn", 1, 0],
            [8.00, "btn", 1, 1],
            [8.20, "btn", 1, 0],
            [8.90, "mark", "03_entropy1_after", 0],
        ],
    },
    "exp_e6_human_crossbow_fluxgun": {
        "map": "duel_garden_beta11",
        "team": 1,
        "unit": "human_savage",
        "spawn_id": 130,
        "post_spawn_cmds": [
            "giveitem 0 human_crossbow 1 1",
            "giveitem 0 human_fluxgun 1 2",
            "giveitem 0 human_incinerator 1 3",
        ],
        "duration": 14.0,
        "events": [
            # Slot 2: human_crossbow (2 shots)
            [0.40, "key", "2", 1],
            [0.50, "key", "2", 0],
            [0.90, "btn", 1, 1],
            [1.10, "btn", 1, 0],
            [2.30, "btn", 1, 1],
            [2.50, "btn", 1, 0],
            [3.10, "mark", "01_crossbow_after", 0],
            # Slot 3: human_fluxgun (1.5s burst)
            [3.60, "key", "3", 1],
            [3.70, "key", "3", 0],
            [4.10, "btn", 1, 1],
            [5.60, "btn", 1, 0],
            [6.10, "mark", "02_fluxgun_after", 0],
            # Slot 4: human_incinerator (1.5s burst)
            [6.60, "key", "4", 1],
            [6.70, "key", "4", 0],
            [7.10, "btn", 1, 1],
            [8.60, "btn", 1, 0],
            [9.10, "mark", "03_incinerator_after", 0],
        ],
    },
    "exp_a1_human_worker_mechanics": {
        "map": "duel_garden_beta11",
        "team": 1,
        "unit": "human_worker",
        "spawn_id": 130,
        "post_spawn_cmds": [],
        "duration": 10.0,
        "events": [
            [0.40, "mark", "01_hworker_spawn", 0],
            [0.80, "key", "w", 1],
            [1.60, "key", "space", 1],
            [1.75, "key", "space", 0],
            [2.40, "key", "w", 0],
            [2.80, "mark", "02_hworker_walk", 0],
            # 3 mining/build swings (LMB) to measure exact worker swing cadence
            [3.30, "btn", 1, 1],
            [3.50, "btn", 1, 0],
            [4.30, "btn", 1, 1],
            [4.50, "btn", 1, 0],
            [5.30, "btn", 1, 1],
            [5.50, "btn", 1, 0],
            [6.00, "mark", "03_hworker_swings", 0],
        ],
    },
    "exp_a2_beast_worker_mechanics": {
        "map": "duel_garden_beta11",
        "team": 2,
        "unit": "beast_worker",
        "spawn_id": 131,
        "post_spawn_cmds": [],
        "duration": 10.0,
        "events": [
            [0.40, "mark", "01_bworker_spawn", 0],
            [0.80, "key", "w", 1],
            [1.60, "key", "space", 1],
            [1.75, "key", "space", 0],
            [2.40, "key", "w", 0],
            [2.80, "mark", "02_bworker_walk", 0],
            [3.30, "btn", 1, 1],
            [3.50, "btn", 1, 0],
            [4.30, "btn", 1, 1],
            [4.50, "btn", 1, 0],
            [5.40, "mark", "03_bworker_swings", 0],
        ],
    },
    "exp_b1_eden2_world_mining_npcs": {
        "map": "eden2",
        "team": 1,
        "unit": "human_savage",
        "spawn_id": 129,
        "post_spawn_cmds": [
            "spawnfrom 128",
            "spawnfrom 129",
            "spawnfrom 130",
            "spawnfrom 131",
            "giveresource stone 500 1",
        ],
        "duration": 11.0,
        "events": [
            [0.50, "mark", "01_eden2_spawn", 0],
            [1.00, "key", "w", 1],
            [3.50, "key", "w", 0],
            [4.00, "mark", "02_eden2_walk", 0],
            [4.50, "btn", 1, 1],
            [4.80, "btn", 1, 0],
            [5.80, "mark", "03_eden2_swing", 0],
        ],
    },
    "exp_f1_human_commander_drops_and_auras": {
        "map": "duel_garden_beta11",
        "team": 1,
        "unit": "human_savage",
        "spawn_id": 130,
        "post_spawn_cmds": [],
        "extra_binds": {
            "f1": "researchobject 1 human_drop_ammo 1 1 1 1",
            "f2": "researchobject 1 human_drop_health 1 1 1 1",
            "f3": "givestate 0 guardian_health_area 3000",
            "f4": "givestate 0 guardian_stamina_area 3000",
            "f5": "givestate 0 guardian_mana_area 3000",
        },
        "duration": 14.0,
        "events": [
            [0.50, "key", "F1", 1],
            [0.62, "key", "F1", 0],
            [1.20, "key", "F2", 1],
            [1.32, "key", "F2", 0],
            [2.00, "mark", "01_human_cmd_researched", 0],
            [2.60, "key", "F3", 1],
            [2.72, "key", "F3", 0],
            [3.50, "mark", "02_guardian_health_area", 0],
            [6.20, "key", "F4", 1],
            [6.32, "key", "F4", 0],
            [7.20, "mark", "03_guardian_stamina_area", 0],
            [9.80, "key", "F5", 1],
            [9.92, "key", "F5", 0],
            [10.80, "mark", "04_guardian_mana_area", 0],
        ],
    },
    "exp_f2_beast_commander_powers_and_research": {
        "map": "duel_garden_beta11",
        "team": 2,
        "unit": "beast_predator",
        "spawn_id": 131,
        "post_spawn_cmds": [],
        "extra_binds": {
            "f1": "researchobject 2 beast_fire_shield 1 1 1 1",
            "f2": "researchobject 2 beast_recharge 1 1 1 1",
            "f3": "researchobject 2 beast_guardian_health 1 1 1 1",
            "f4": "givestate 0 blessing 3000",
            "f5": "givestate 0 half_armor 3000",
        },
        "duration": 14.0,
        "events": [
            [0.50, "key", "F1", 1],
            [0.62, "key", "F1", 0],
            [1.20, "key", "F2", 1],
            [1.32, "key", "F2", 0],
            [1.90, "key", "F3", 1],
            [2.02, "key", "F3", 0],
            [2.80, "mark", "01_beast_cmd_researched", 0],
            [3.50, "key", "F4", 1],
            [3.62, "key", "F4", 0],
            [4.50, "mark", "02_blessing_active", 0],
            [7.50, "key", "F5", 1],
            [7.62, "key", "F5", 0],
            [8.50, "mark", "03_half_armor_active", 0],
        ],
    },
    "exp_t2_1_bot_melee_combat": {
        "map": "duel_garden_beta11",
        "team": 1,
        "unit": "human_savage",
        "spawn_id": 130,
        "post_spawn_cmds": [
            "botspawn 1 131",
        ],
        "duration": 11.0,
        "events": [
            [0.50, "mark", "01_bot_spawned", 0],
            [1.00, "key", "w", 1],
            [2.40, "key", "w", 0],
            # 3-hit melee combo + RMB block parry
            [2.70, "btn", 1, 1],
            [2.85, "btn", 1, 0],
            [3.20, "btn", 1, 1],
            [3.35, "btn", 1, 0],
            [3.70, "btn", 1, 1],
            [3.85, "btn", 1, 0],
            [4.20, "mark", "02_melee_combo", 0],
            [4.80, "btn", 3, 1],
            [5.60, "btn", 3, 0],
            [6.00, "mark", "03_block_parry", 0],
        ],
    },
    "exp_t2_2_building_siege_damage": {
        "map": "duel_garden_beta11",
        "team": 1,
        "unit": "human_savage",
        "spawn_id": 130,
        "post_spawn_cmds": [
            "giveitem 0 human_mortar 10 1",
            "giveitem 0 human_demo_pack 2 2",
        ],
        "extra_binds": {
            "f1": "spawnbuilding 2 beast_sublair 100 -1920 -1780 0 1 1",
        },
        "duration": 13.0,
        "events": [
            [0.50, "key", "F1", 1],
            [0.62, "key", "F1", 0],
            [1.40, "mark", "01_enemy_sublair_spawned", 0],
            [1.80, "key", "2", 1],
            [1.90, "key", "2", 0],
            [2.30, "btn", 1, 1],
            [2.48, "btn", 1, 0],
            [4.00, "mark", "02_after_mortar", 0],
            [4.60, "key", "3", 1],
            [4.70, "key", "3", 0],
            [5.10, "btn", 1, 1],
            [5.30, "btn", 1, 0],
            [6.00, "mark", "03_demopack_planted", 0],
        ],
    },
    "exp_t2_3_beast_siege_vs_building": {
        "map": "duel_garden_beta11",
        "team": 2,
        "unit": "beast_behemoth",
        "spawn_id": 131,
        "post_spawn_cmds": [],
        "extra_binds": {
            "f1": "spawnbuilding 1 human_armory 100 -2380 -1060 0 1 1",
        },
        "duration": 11.0,
        "events": [
            [0.50, "key", "F1", 1],
            [0.62, "key", "F1", 0],
            [1.40, "mark", "01_enemy_armory_spawned", 0],
            [1.80, "key", "w", 1],
            [2.80, "key", "w", 0],
            [3.20, "btn", 1, 1],
            [3.40, "btn", 1, 0],
            [4.60, "mark", "02_behemoth_swing1", 0],
            [5.40, "btn", 1, 1],
            [5.60, "btn", 1, 0],
            [6.80, "mark", "03_behemoth_swing2", 0],
        ],
    },
    "exp_t2_4_deployables_vs_building": {
        "map": "duel_garden_beta11",
        "team": 1,
        "unit": "human_savage",
        "spawn_id": 130,
        "post_spawn_cmds": [
            "giveitem 0 human_landmine 3 1",
            "giveitem 0 human_motion_sensor 3 2",
            "giveitem 0 human_imobilizer 3 3",
        ],
        "extra_binds": {
            "f1": "spawnbuilding 2 beast_spire 100 -1920 -1780 0 1 1",
        },
        "duration": 13.0,
        "events": [
            [0.50, "key", "F1", 1],
            [0.62, "key", "F1", 0],
            [1.40, "mark", "01_enemy_spire", 0],
            [1.80, "key", "2", 1],
            [1.90, "key", "2", 0],
            [2.30, "btn", 1, 1],
            [2.50, "btn", 1, 0],
            [3.30, "mark", "02_landmine_placed", 0],
            [3.80, "key", "3", 1],
            [3.90, "key", "3", 0],
            [4.30, "btn", 1, 1],
            [4.50, "btn", 1, 0],
            [5.30, "mark", "03_sensor_placed", 0],
            [5.80, "key", "4", 1],
            [5.90, "key", "4", 0],
            [6.30, "btn", 1, 1],
            [7.35, "btn", 1, 0],
            [8.20, "mark", "04_imobilizer_thrown", 0],
        ],
    },
    "exp_t2_5_ranged_pierce_vs_building": {
        "map": "duel_garden_beta11",
        "team": 1,
        "unit": "human_savage",
        "spawn_id": 130,
        "post_spawn_cmds": [
            "giveitem 0 human_coilrifle 10 1",
            "giveitem 0 human_launcher 10 2",
        ],
        "extra_binds": {
            "f1": "spawnbuilding 2 beast_sublair 100 -1920 -1780 0 1 1",
        },
        "duration": 12.0,
        "events": [
            [0.50, "key", "F1", 1],
            [0.62, "key", "F1", 0],
            [1.40, "mark", "01_sublair_ready", 0],
            [1.80, "key", "2", 1],
            [1.90, "key", "2", 0],
            [2.30, "btn", 1, 1],
            [2.48, "btn", 1, 0],
            [3.60, "btn", 1, 1],
            [3.78, "btn", 1, 0],
            [4.40, "mark", "02_after_coilrifle", 0],
            [5.00, "key", "3", 1],
            [5.10, "key", "3", 0],
            [5.50, "btn", 1, 1],
            [5.68, "btn", 1, 0],
            [7.00, "mark", "03_after_launcher", 0],
        ],
    },
    # -----------------------------------------------------------------------
    # Track 3: Live eden2 RTS Spawns (Stronghold id=166, Lair id=170)
    # -----------------------------------------------------------------------
    "exp_t3_1_eden2_human_worker_mine": {
        "map": "eden2",
        "team": 1,
        "unit": "human_worker",
        "spawn_id": 166,
        "post_spawn_cmds": [],
        "duration": 10.0,
        "events": [
            [0.50, "mark", "01_eden2_worker_spawn", 0],
            [1.00, "key", "w", 1],
            [1.10, "key", "Shift_L", 1],
            [2.60, "key", "Shift_L", 0],
            [2.80, "key", "w", 0],
            [3.20, "btn", 1, 1],
            [3.50, "btn", 1, 0],
            [4.20, "btn", 1, 1],
            [4.50, "btn", 1, 0],
            [5.00, "mark", "02_worker_mining_swing", 0],
        ],
    },
    "exp_t3_2_eden2_human_nomad_rts": {
        "map": "eden2",
        "team": 1,
        "unit": "human_nomad",
        "spawn_id": 166,
        "post_spawn_cmds": [
            "giveitem 0 human_crossbow 10 1",
            "giveitem 0 human_medkit 2 2",
        ],
        "duration": 10.0,
        "events": [
            [0.50, "mark", "01_eden2_nomad_spawn", 0],
            [1.00, "key", "2", 1],
            [1.10, "key", "2", 0],
            [1.60, "btn", 1, 1],
            [1.80, "btn", 1, 0],
            [2.50, "key", "w", 1],
            [2.60, "key", "space", 1],
            [2.80, "key", "space", 0],
            [4.20, "key", "w", 0],
            [4.80, "mark", "02_nomad_crossbow_move", 0],
        ],
    },
    "exp_t3_3_eden2_beast_worker_lair": {
        "map": "eden2",
        "team": 2,
        "unit": "beast_worker",
        "spawn_id": 170,
        "post_spawn_cmds": [],
        "duration": 10.0,
        "events": [
            [0.50, "mark", "01_eden2_beast_worker_spawn", 0],
            [1.00, "key", "w", 1],
            [1.10, "key", "Shift_L", 1],
            [2.60, "key", "Shift_L", 0],
            [2.80, "key", "w", 0],
            [3.20, "btn", 1, 1],
            [3.50, "btn", 1, 0],
            [4.40, "mark", "02_beast_worker_swing", 0],
        ],
    },
    "exp_t3_4_eden2_beast_stalker_rts": {
        "map": "eden2",
        "team": 2,
        "unit": "beast_stalker",
        "spawn_id": 170,
        "post_spawn_cmds": [
            "giveitem 0 beast_fire2 1 1",
            "giveitem 0 beast_camouflage 1 2",
        ],
        "duration": 10.0,
        "events": [
            [0.50, "mark", "01_eden2_stalker_spawn", 0],
            [1.00, "key", "w", 1],
            [1.20, "btn", 3, 1],
            [1.40, "btn", 3, 0],
            [2.50, "key", "w", 0],
            [3.00, "key", "2", 1],
            [3.10, "key", "2", 0],
            [3.50, "btn", 1, 1],
            [3.70, "btn", 1, 0],
            [4.50, "mark", "02_stalker_fire2_leap", 0],
        ],
    },
    "exp_t3_5_eden2_human_legionnaire_items": {
        "map": "eden2",
        "team": 1,
        "unit": "human_legionnaire",
        "spawn_id": 166,
        "post_spawn_cmds": [
            "giveitem 0 human_pulsegun 20 1",
            "giveitem 0 human_demo_pack 2 2",
            "giveitem 0 human_relocater 1 3",
        ],
        "duration": 12.0,
        "events": [
            [0.50, "mark", "01_eden2_legionnaire_spawn", 0],
            [1.00, "key", "3", 1],
            [1.10, "key", "3", 0],
            [1.50, "btn", 1, 1],
            [1.70, "btn", 1, 0],
            [2.40, "mark", "02_demopack_planted", 0],
            [3.00, "key", "2", 1],
            [3.10, "key", "2", 0],
            [3.50, "btn", 1, 1],
            [3.80, "btn", 1, 0],
            [5.00, "mark", "03_pulsegun_fired", 0],
        ],
    },
    # -----------------------------------------------------------------------
    # Track 4 (iter_197-198): Interactive eden2 RTS + Level-Up HP + Combat
    # -----------------------------------------------------------------------
    "exp_t4_1_eden2_human_mining": {
        "map": "eden2",
        "team": 1,
        "unit": "human_worker",
        "spawn_id": 166,
        "post_spawn_cmds": [],
        "duration": 10.0,
        "events": [
            [0.50, "mark", "01_eden2_live_3d", 0],
            [0.90, "key", "w", 1],
            [1.00, "key", "Shift_L", 1],
            [2.40, "key", "Shift_L", 0],
            [2.60, "key", "w", 0],
            [3.00, "btn", 1, 1],
            [3.35, "btn", 1, 0],
            [4.00, "btn", 1, 1],
            [4.35, "btn", 1, 0],
            [4.80, "mark", "02_eden2_worker_moved", 0],
        ],
    },
    "exp_t4_2_eden2_worker_build": {
        "map": "eden2",
        "team": 1,
        "unit": "human_worker",
        "spawn_id": 166,
        "post_spawn_cmds": [],
        "extra_binds": {
            "f1": "spawnbuilding 1 human_armory 20 1630 1850 0 1 1",
        },
        "duration": 10.0,
        "events": [
            [0.40, "key", "F1", 1],
            [0.52, "key", "F1", 0],
            [1.00, "mark", "01_armory_20pct", 0],
            [1.40, "key", "w", 1],
            [2.20, "key", "w", 0],
            [2.50, "btn", 1, 1],
            [3.20, "btn", 1, 0],
            [3.60, "btn", 1, 1],
            [4.30, "btn", 1, 0],
            [5.00, "mark", "02_after_build_swings", 0],
        ],
    },
    "exp_t4_3_eden2_npc_combat": {
        "map": "eden2",
        "team": 1,
        "unit": "human_savage",
        "spawn_id": 166,
        "post_spawn_cmds": [
            "giveitem 0 human_crossbow 15 1",
        ],
        "duration": 10.0,
        "events": [
            [0.50, "mark", "01_eden2_savage_live", 0],
            [0.90, "key", "w", 1],
            [1.00, "key", "Shift_L", 1],
            [2.20, "key", "space", 1],
            [2.32, "key", "space", 0],
            [3.20, "key", "Shift_L", 0],
            [3.40, "key", "w", 0],
            [3.80, "key", "2", 1],
            [3.90, "key", "2", 0],
            [4.30, "btn", 1, 1],
            [4.50, "btn", 1, 0],
            [5.20, "mark", "02_eden2_savage_crossbow", 0],
        ],
    },
    "exp_t4_4_eden2_beast_lair_live": {
        "map": "eden2",
        "team": 2,
        "unit": "beast_stalker",
        "spawn_id": 170,
        "post_spawn_cmds": [
            "giveitem 0 beast_fire2 1 1",
        ],
        "duration": 10.0,
        "events": [
            [0.50, "mark", "01_eden2_beast_live", 0],
            [0.90, "key", "w", 1],
            [1.10, "btn", 3, 1],
            [1.30, "btn", 3, 0],
            [2.40, "key", "w", 0],
            [3.00, "key", "2", 1],
            [3.10, "key", "2", 0],
            [3.50, "btn", 1, 1],
            [3.70, "btn", 1, 0],
            [4.60, "mark", "02_eden2_beast_fire2", 0],
        ],
    },
    "exp_t4_5_levelup_human_hp": {
        "map": "duel_garden_beta11",
        "team": 1,
        "unit": "human_savage",
        "spawn_id": 130,
        "post_spawn_cmds": [
            "set sv_xp_start 0",
        ],
        "extra_binds": {
            "f1": "givexp 0 300",
            "f2": "givexp 0 800",
            "f3": "givexp 0 1500",
        },
        "duration": 11.0,
        "events": [
            [0.50, "mark", "01_base_level", 0],
            [1.50, "key", "F1", 1],
            [1.62, "key", "F1", 0],
            [2.60, "mark", "02_after_xp300", 0],
            [3.50, "key", "F2", 1],
            [3.62, "key", "F2", 0],
            [4.60, "mark", "03_after_xp1100", 0],
            [5.50, "key", "F3", 1],
            [5.62, "key", "F3", 0],
            [6.80, "mark", "04_after_xp2600", 0],
        ],
    },
    "exp_t4_6_levelup_beast_hp": {
        "map": "duel_garden_beta11",
        "team": 2,
        "unit": "beast_stalker",
        "spawn_id": 131,
        "post_spawn_cmds": [],
        "extra_binds": {
            "f1": "givexp 0 300",
            "f2": "givexp 0 1000",
            "f3": "givexp 0 2000",
        },
        "duration": 11.0,
        "events": [
            [0.50, "mark", "01_beast_base_lv", 0],
            [1.50, "key", "F1", 1],
            [1.62, "key", "F1", 0],
            [3.50, "key", "F2", 1],
            [3.62, "key", "F2", 0],
            [5.50, "key", "F3", 1],
            [5.62, "key", "F3", 0],
            [6.80, "mark", "02_beast_high_lv", 0],
        ],
    },
    "exp_t4_7_melee_weapons_cadence": {
        "map": "duel_garden_beta11",
        "team": 1,
        "unit": "human_legionnaire",
        "spawn_id": 130,
        "post_spawn_cmds": [
            "giveitem 0 human_pulsegun 30 1",
        ],
        "duration": 10.0,
        "events": [
            [0.60, "btn", 1, 1],
            [0.75, "btn", 1, 0],
            [1.15, "btn", 1, 1],
            [1.30, "btn", 1, 0],
            [1.70, "btn", 1, 1],
            [1.85, "btn", 1, 0],
            [2.25, "btn", 1, 1],
            [2.40, "btn", 1, 0],
            [2.80, "mark", "01_after_4swing_combo", 0],
            [3.60, "key", "2", 1],
            [3.70, "key", "2", 0],
            [4.10, "btn", 1, 1],
            [5.30, "btn", 1, 0],
            [5.80, "mark", "02_after_pulsegun_burst", 0],
        ],
    },
    "exp_t4_8_beast_spells_mana_drain": {
        "map": "duel_garden_beta11",
        "team": 2,
        "unit": "beast_shaman",
        "spawn_id": 131,
        "post_spawn_cmds": [
            "giveitem 0 beast_heal 1 1",
            "giveitem 0 beast_protect 1 2",
            "giveitem 0 beast_lightning 1 3",
        ],
        "duration": 11.0,
        "events": [
            [0.50, "key", "2", 1],
            [0.60, "key", "2", 0],
            [1.00, "btn", 1, 1],
            [1.20, "btn", 1, 0],
            [2.00, "mark", "01_after_heal", 0],
            [2.40, "key", "3", 1],
            [2.50, "key", "3", 0],
            [2.90, "btn", 1, 1],
            [3.10, "btn", 1, 0],
            [4.00, "mark", "02_after_protect", 0],
            [4.50, "key", "4", 1],
            [4.60, "key", "4", 0],
            [5.00, "btn", 1, 1],
            [5.20, "btn", 1, 0],
            [6.20, "mark", "03_after_lightning", 0],
        ],
    },
    # --- Track 2 (iter_205): 10 New Siege, Tactical Items, Buffs & Duel Combat Experiments ---
    "exp_t5_1_siege_ballista": {
        "map": "duel_garden_beta11",
        "team": 1,
        "unit": "human_ballista",
        "spawn_id": 130,
        "post_spawn_cmds": [],
        "duration": 10.0,
        "events": [
            [0.50, "mark", "01_ballista_spawn", 0],
            [0.80, "key", "w", 1],
            [2.20, "key", "w", 0],
            [2.60, "btn", 1, 1],
            [2.80, "btn", 1, 0],
            [3.60, "mark", "02_ballista_shot1", 0],
            [6.00, "btn", 1, 1],
            [6.20, "btn", 1, 0],
            [7.00, "mark", "03_ballista_shot2", 0],
        ],
    },
    "exp_t5_2_siege_catapult": {
        "map": "duel_garden_beta11",
        "team": 1,
        "unit": "human_catapult",
        "spawn_id": 130,
        "post_spawn_cmds": [],
        "duration": 10.0,
        "events": [
            [0.50, "mark", "01_catapult_spawn", 0],
            [0.80, "key", "w", 1],
            [2.20, "key", "w", 0],
            [2.60, "btn", 1, 1],
            [2.80, "btn", 1, 0],
            [3.80, "mark", "02_catapult_shot1", 0],
            [6.50, "btn", 1, 1],
            [6.70, "btn", 1, 0],
            [7.60, "mark", "03_catapult_shot2", 0],
        ],
    },
    "exp_t5_3_siege_behemoth": {
        "map": "duel_garden_beta11",
        "team": 2,
        "unit": "beast_behemoth",
        "spawn_id": 131,
        "post_spawn_cmds": [],
        "duration": 10.0,
        "events": [
            [0.50, "mark", "01_behemoth_spawn", 0],
            [0.80, "key", "w", 1],
            [2.40, "key", "w", 0],
            [2.80, "btn", 1, 1],
            [3.00, "btn", 1, 0],
            [4.20, "btn", 1, 1],
            [4.40, "btn", 1, 0],
            [5.20, "mark", "02_behemoth_melee", 0],
        ],
    },
    "exp_t5_4_siege_summoner": {
        "map": "duel_garden_beta11",
        "team": 2,
        "unit": "beast_summoner",
        "spawn_id": 131,
        "post_spawn_cmds": [],
        "duration": 10.0,
        "events": [
            [0.50, "mark", "01_summoner_spawn", 0],
            [0.80, "key", "w", 1],
            [2.20, "key", "w", 0],
            [2.60, "btn", 1, 1],
            [2.80, "btn", 1, 0],
            [4.00, "mark", "02_summoner_fire1", 0],
            [5.20, "btn", 1, 1],
            [5.40, "btn", 1, 0],
            [6.60, "mark", "03_summoner_fire2", 0],
        ],
    },
    "exp_t5_5_items_medkit_ammopack": {
        "map": "duel_garden_beta11",
        "team": 1,
        "unit": "human_savage",
        "spawn_id": 130,
        "post_spawn_cmds": [
            "giveitem 0 human_crossbow 1 1",
            "giveitem 0 human_medkit 3 2",
            "giveitem 0 human_ammo_pack 1 3",
        ],
        "duration": 9.0,
        "events": [
            [0.50, "mark", "01_items_given", 0],
            [1.00, "key", "3", 1],
            [1.10, "key", "3", 0],
            [1.50, "btn", 1, 1],
            [1.70, "btn", 1, 0],
            [2.60, "mark", "02_medkit_used", 0],
            [3.20, "key", "4", 1],
            [3.30, "key", "4", 0],
            [3.70, "btn", 1, 1],
            [3.90, "btn", 1, 0],
            [4.80, "mark", "03_ammopack_used", 0],
        ],
    },
    "exp_t5_6_items_relocator_disruptor": {
        "map": "duel_garden_beta11",
        "team": 1,
        "unit": "human_legionnaire",
        "spawn_id": 130,
        "post_spawn_cmds": [
            "giveitem 0 human_relocater 1 2",
            "giveitem 0 human_disruptor 2 3",
            "giveitem 0 human_imobilizer 2 4",
        ],
        "duration": 10.0,
        "events": [
            [0.50, "key", "3", 1],
            [0.60, "key", "3", 0],
            [1.00, "btn", 1, 1],
            [1.20, "btn", 1, 0],
            [2.20, "mark", "01_relocator_placed", 0],
            [2.80, "key", "4", 1],
            [2.90, "key", "4", 0],
            [3.30, "btn", 1, 1],
            [3.50, "btn", 1, 0],
            [4.40, "mark", "02_disruptor_thrown", 0],
            [5.00, "key", "5", 1],
            [5.10, "key", "5", 0],
            [5.50, "btn", 1, 1],
            [5.70, "btn", 1, 0],
            [6.60, "mark", "03_immobilizer_thrown", 0],
        ],
    },
    "exp_t5_7_beast_items_camo_immolate": {
        "map": "duel_garden_beta11",
        "team": 2,
        "unit": "beast_stalker",
        "spawn_id": 131,
        "post_spawn_cmds": [
            "giveitem 0 beast_camouflage 1 2",
            "giveitem 0 beast_immolate 1 3",
            "giveitem 0 beast_mana_stone 1 4",
        ],
        "duration": 10.0,
        "events": [
            [0.50, "key", "3", 1],
            [0.60, "key", "3", 0],
            [1.00, "btn", 1, 1],
            [1.20, "btn", 1, 0],
            [2.20, "mark", "01_camo_active", 0],
            [2.80, "key", "4", 1],
            [2.90, "key", "4", 0],
            [3.30, "btn", 1, 1],
            [3.50, "btn", 1, 0],
            [5.00, "mark", "02_immolate_active", 0],
        ],
    },
    "exp_t5_8_beast_items_snare_firetrap": {
        "map": "duel_garden_beta11",
        "team": 2,
        "unit": "beast_predator",
        "spawn_id": 131,
        "post_spawn_cmds": [
            "giveitem 0 beast_snare 2 2",
            "giveitem 0 beast_fire_trap 2 3",
            "giveitem 0 beast_stamina_boost 2 4",
        ],
        "duration": 10.0,
        "events": [
            [0.50, "key", "3", 1],
            [0.60, "key", "3", 0],
            [1.00, "btn", 1, 1],
            [1.20, "btn", 1, 0],
            [2.20, "mark", "01_snare_placed", 0],
            [2.80, "key", "4", 1],
            [2.90, "key", "4", 0],
            [3.30, "btn", 1, 1],
            [3.50, "btn", 1, 0],
            [4.60, "mark", "02_firetrap_placed", 0],
            [5.20, "key", "5", 1],
            [5.30, "key", "5", 0],
            [5.70, "btn", 1, 1],
            [5.90, "btn", 1, 0],
            [6.80, "mark", "03_stamboost_used", 0],
        ],
    },
    "exp_t5_9_human_buffs_adrenaline_shield": {
        "map": "duel_garden_beta11",
        "team": 1,
        "unit": "human_medic",
        "spawn_id": 130,
        "post_spawn_cmds": [
            "giveitem 0 human_heal 1 1",
            "giveitem 0 human_adrenaline 1 2",
            "giveitem 0 human_magnetic_shield 1 3",
            "giveitem 0 human_electrify 1 4",
        ],
        "duration": 10.0,
        "events": [
            [0.50, "key", "3", 1],
            [0.60, "key", "3", 0],
            [1.00, "btn", 1, 1],
            [1.20, "btn", 1, 0],
            [2.00, "mark", "01_adrenaline", 0],
            [2.60, "key", "4", 1],
            [2.70, "key", "4", 0],
            [3.10, "btn", 1, 1],
            [3.30, "btn", 1, 0],
            [4.20, "mark", "02_magshield", 0],
            [4.80, "key", "5", 1],
            [4.90, "key", "5", 0],
            [5.30, "btn", 1, 1],
            [5.50, "btn", 1, 0],
            [6.40, "mark", "03_electrify", 0],
        ],
    },
    "exp_t5_10_duel_guardbreak_interrupt": {
        "map": "duel_garden_beta11",
        "team": 1,
        "unit": "human_legionnaire",
        "spawn_id": 130,
        "post_spawn_cmds": [],
        "duration": 10.0,
        "events": [
            [0.40, "key", "w", 1],
            [0.50, "key", "Shift_L", 1],
            [1.20, "key", "space", 1],
            [1.35, "key", "space", 0],
            [2.00, "btn", 3, 1],
            [2.75, "btn", 3, 0],
            [3.00, "mark", "01_after_block_expiry", 0],
            [3.30, "btn", 1, 1],
            [3.45, "btn", 1, 0],
            [3.90, "btn", 1, 1],
            [4.05, "btn", 1, 0],
            [4.50, "btn", 1, 1],
            [4.65, "btn", 1, 0],
            [5.20, "key", "Shift_L", 0],
            [5.40, "key", "w", 0],
            [5.80, "mark", "02_after_legion_combo", 0],
        ],
    },
}

REMOTE_SCRIPT = r'''#!/usr/bin/env python3
import ctypes
import json
import os
import shutil
import subprocess
import sys
import time

cfg = json.loads(sys.argv[1])
name = cfg["name"]
map_name = cfg["map"]
team = int(cfg["team"])
unit = cfg["unit"]
spawn_id = int(cfg["spawn_id"])
post_spawn_cmds = cfg.get("post_spawn_cmds", [])
extra_binds = cfg.get("extra_binds", {})
duration = float(cfg["duration"])
events = cfg["events"]
disp = cfg.get("disp", ":92")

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
DEMO_NAME = f"exp_{name}"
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

init_cfg = os.path.join(DIR, "game", "exp_init.cfg")
with open(init_cfg, "w") as icf:
    icf.write(
        "set sv_doWarmup 1\n"
        "set sv_allowWarmupAllTechs 1\n"
        "set sv_allowWarmupInfiniteGold 1\n"
        "set sv_allowWarmupAllSpawnLocs 1\n"
        "set sv_ignoreMoney 1\n"
        "set sv_useCommanders 0\n"
        "set sv_cheats 1\n"
        "set g_allunitsavailable 1\n"
        "set g_allweaponsavailable 1\n"
    )

setup_cfg = os.path.join(DIR, "game", "exp_setup.cfg")
with open(setup_cfg, "w") as scf:
    for ln in post_spawn_cmds:
        scf.write(ln.strip() + "\n")

extra_bind_str = "".join(f'bind {k} "{v}"; ' for k, v in extra_binds.items())
spawn_cmds = f"unit {unit}; spawnfrom {spawn_id}"
init_cmd = (
    "set vid_fullscreen 0; set vid_width 960; set vid_height 540; "
    "set sound_disable 1; set con_logtodisk 1; set name ExpBot; "
    "set cl_autoupdatemaps 0; set svr_mapurl \"\"; set svr_staticurl \"\"; set cl_authserver \"\"; "
    "set svr_allowNonSEPConnect 1; set svr_allowAnonymous 1; "
    "set svr_heartbeat 0; set svr_firewalled 1; "
    "exec exp_init.cfg; "
    f"bind f6 \"demorecord {DEMO_NAME}\"; "
    "bind f7 \"demostop; quit\"; "
    f"bind f8 \"team {team}; cl_showLobby 0\"; "
    f"bind f9 \"{spawn_cmds}\"; "
    "bind f10 \"exec exp_setup.cfg\"; "
    f"{extra_bind_str}"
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
        env=env, timeout=8, check=False,
    )
    return os.path.basename(out_png) if os.path.exists(out_png) else None

def dbg_text():
    return open(DBGLOG, errors="ignore").read() if os.path.exists(DBGLOG) else ""

pngs = []
executed = []
ffmpeg_vid = None

try:
    t0 = time.monotonic()
    while time.monotonic() - t0 < 90.0:
        time.sleep(0.25)
        if "Client 0 set netframes" in dbg_text():
            break
    time.sleep(3.0)

    for _ in range(8):
        tap("F8", 0.12)
        time.sleep(0.8)
        if "joined team" in dbg_text():
            break
    time.sleep(0.6)
    tap("F9", 0.12)
    time.sleep(2.0)
    if map_name != "duel_garden_beta11":
        # Dismiss RTS lobby overlay by clicking PLAY button (850, 505) on 960x540 window
        Xtst.XTestFakeMotionEvent(dpy, -1, 850, 505, 0); X11.XFlush(dpy)
        time.sleep(0.15)
        set_b(1, True); time.sleep(0.10); set_b(1, False)
        time.sleep(1.2)
    tap("F10", 0.12)
    time.sleep(1.0)

    rec_t0 = time.monotonic()
    for _ in range(6):
        tap("F6", 0.12)
        tw = time.monotonic()
        started = False
        while time.monotonic() - tw < 2.0:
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
            "-t", f"{duration + 1.0:.2f}",
            "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "ultrafast", "-crf", "23",
            "-movflags", "+faststart",
            mp4_path,
        ],
        env=env,
        stdin=subprocess.PIPE,
        stdout=subprocess.DEVNULL,
        stderr=open(f"{OUT_DIR}/ffmpeg_vid.log", "w"),
    )

    for ev in sorted(events, key=lambda e: float(e[0])):
        t_sched, kind, arg, val = float(ev[0]), ev[1], ev[2], ev[3]
        while (time.monotonic() - rec_t0) < t_sched:
            time.sleep(0.005)
        t_act = round(time.monotonic() - rec_t0, 4)
        if kind == "key":
            set_k(str(arg), bool(val))
        elif kind == "btn":
            set_b(int(arg), bool(val))
        elif kind == "mouse":
            Xtst.XTestFakeRelativeMotionEvent(dpy, int(arg), int(val), 0); X11.XFlush(dpy)
        elif kind == "mark":
            fn = grab_png(str(arg))
            if fn:
                pngs.append({"tag": str(arg), "t": t_act, "file": fn})
        executed.append({"t_sched": t_sched, "t_actual": t_act, "kind": kind, "arg": arg, "val": val})

    while (time.monotonic() - rec_t0) < duration:
        time.sleep(0.05)

    for k in ("w", "a", "s", "d", "Shift_L", "space"):
        set_k(k, False)
    set_b(1, False); set_b(3, False)
    time.sleep(0.3)
    tap("F7", 0.12)
    time.sleep(1.5)
finally:
    if ffmpeg_vid and ffmpeg_vid.poll() is None:
        try:
            ffmpeg_vid.wait(timeout=8)
        except Exception:
            ffmpeg_vid.kill()
    try:
        sb.wait(timeout=4)
    except Exception:
        sb.kill()
    X11.XCloseDisplay(dpy)
    xvfb.terminate()

if os.path.exists(DEMO_PATH):
    shutil.copy2(DEMO_PATH, f"{OUT_DIR}/{DEMO_NAME}.demo")
if os.path.exists(DBGLOG):
    shutil.copy2(DBGLOG, f"{OUT_DIR}/debug.log")

meta = {
    "name": name, "map": map_name, "team": team, "unit": unit,
    "spawn_id": spawn_id, "post_spawn_cmds": post_spawn_cmds, "duration": duration,
    "events": executed, "pngs": pngs,
}
with open(f"{OUT_DIR}/{DEMO_NAME}.inputs.json", "w") as mf:
    json.dump(meta, mf, indent=2)

demo_sz = os.path.getsize(f"{OUT_DIR}/{DEMO_NAME}.demo") if os.path.exists(f"{OUT_DIR}/{DEMO_NAME}.demo") else 0
mp4_sz = os.path.getsize(f"{OUT_DIR}/{DEMO_NAME}.mp4") if os.path.exists(f"{OUT_DIR}/{DEMO_NAME}.mp4") else 0
print(json.dumps({"ok": demo_sz > 2000 and mp4_sz > 20000, "name": name, "demo_bytes": demo_sz, "mp4_bytes": mp4_sz, "pngs": len(pngs)}))
'''


def run_one(name: str, disp: str = ":92") -> dict[str, Any]:
    cfg = dict(EXPERIMENTS[name])
    cfg["name"] = name
    cfg["disp"] = disp
    out_local = OUT_BASE / name
    out_local.mkdir(parents=True, exist_ok=True)
    for stale in out_local.glob("*"):
        if stale.is_file():
            stale.unlink()

    subprocess.run(
        ["ssh", CLOUDTOP_HOST, f"cat > {REMOTE_RUNNER}"],
        input=REMOTE_SCRIPT.encode("utf-8"),
        check=True,
    )
    res = subprocess.run(
        ["ssh", CLOUDTOP_HOST, f"python3 {REMOTE_RUNNER} {json.dumps(json.dumps(cfg))}"],
        capture_output=True, text=True, timeout=180, check=False,
    )
    info = {}
    for ln in reversed((res.stdout or "").splitlines()):
        ln = ln.strip()
        if ln.startswith("{") and ln.endswith("}"):
            info = json.loads(ln)
            break
    if not info:
        info = {"ok": False, "name": name, "stderr": (res.stderr or "")[-400:]}

    subprocess.run(
        ["scp", "-q", "-r", f"{CLOUDTOP_HOST}:/tmp/exp_{name}/.", str(out_local)],
        check=False,
    )
    return info


def main() -> int:
    ap = argparse.ArgumentParser(description="Record controlled low-confidence gameplay experiments on Cloudtop")
    ap.add_argument("--experiments", nargs="*", default=list(EXPERIMENTS.keys()))
    ap.add_argument("--disp", default=":92")
    args = ap.parse_args()
    base = int(args.disp.lstrip(":") or "92")
    results = []
    for idx, nm in enumerate(args.experiments):
        d = f":{base + (idx % 5)}"
        print(f"[Exp] Recording {nm} on {d}...", flush=True)
        info = run_one(nm, disp=d)
        if not info.get("ok"):
            d2 = f":{base + ((idx + 3) % 5)}"
            print(f"  -> retry on {d2} (first attempt: {info})", flush=True)
            info = run_one(nm, disp=d2)
        print(f"  -> {json.dumps(info)}", flush=True)
        results.append(info)
    manifest_path = OUT_BASE / "experiments_manifest.json"
    existing = {}
    if manifest_path.exists():
        try:
            for item in json.loads(manifest_path.read_text()):
                if isinstance(item, dict) and item.get("name"):
                    existing[item["name"]] = item
        except Exception:
            pass
    for r in results:
        if r.get("name"):
            existing[r["name"]] = r
    manifest_path.write_text(json.dumps(list(existing.values()), indent=2))
    return 0 if all(r.get("ok") for r in results) else 1


if __name__ == "__main__":
    raise SystemExit(main())
