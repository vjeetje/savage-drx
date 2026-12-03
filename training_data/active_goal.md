# Savage DRX — Living Dual-Loop Scientific Goal (`training_data/active_goal.md`)

> Refined after battle-tested dual-loop `/boost` campaign (**`iter_132`–`iter_141`**) combining **Loop B** (Active Closed-Loop Cloudtop Official Silverback64 Input-Replay Physics/Combat Parity — 70% effort) and **Loop A** (Passive Dual-Oracle Visual `.mp4` + Wire `.demo` State across 16+ official maps — 30% effort), with **Pre-Test Spawn Verification (`8/8 status === 4`)**, **Multi-Biome Invariance**, and **Full-Stack Log Error/Warning Auditing (`0/0/0/0/0/0`)**.

## Verified Dual-Loop Champion State (`iter_142`, `determinism = 1.0000`, `log_audit = 0`, `spawn_gate = 8/8 + 14/14 status=4`, QA `55/55` in `23.63s`)

### Single Headline Score — Ground-Truth Fidelity Index (`GTFI`, `tools/ground_truth_score.py`)
- **Current Verified Score (`iter_142`):** **`86.14% / 100.00%`** (**`+28.29 pp`** vs `iter_120` `57.85%` | **`+30.77 pp`** vs `iter_108` `55.37%`)
- **New All-Time Records:** Unseen 6-Map `expanded_143 = 0.7275` (`ssim 0.4601`, `vp3d 0.4754`, `state 0.9948`), Temporal Burst `burst_142 = 0.8271` (`ssim 0.6600`, `vp3d 0.6988`), `--suite items_tech` `pov_inventory = 1.0000` (up from `0.8000`), and **14-Scenario Loop B Item/Deployable/Tech Parity (`tools/eval_scenario_parity.py`) = `1.0000` (`100.0%`)**!
- **Exact Reproducible Formula:**
  $$\text{GTFI} = 100 \times \bigl(0.25 \cdot \text{LoopA\_Visual} + 0.25 \cdot \text{LoopA\_WireState} + 0.50 \cdot \text{LoopB\_ActiveBinary}\bigr)$$
  - `LoopA_Visual` (`57.66%`) = `0.70 × core_full_ssim (62.67%) + 0.30 × unseen_full_ssim (45.98%)`
  - `LoopA_WireState` (`99.07%`) = `0.70 × core_state_parity (98.90%) + 0.30 × unseen_state_parity (99.48%)`
  - `LoopB_ActiveBinary` (`93.95%`) = `0.75 × core_loopb (95.09%) + 0.25 × heldout_loopb (90.52%)` (`spawn_gate = 8/8 status=4`)
- **Longitudinal Tracking & Labeled Graphs:** Recorded via `/usr/bin/python3 tools/ground_truth_score.py --record --iter <id> ...`, auto-updating `training_data/ground_truth_fidelity_history.json`, `training_data/gtfi_progress.svg`, and `training_data/gtfi_progress.png`.

### Loop B — Active Closed-Loop Input-Replay Parity (`tools/eval_input_trajectory_parity.py`, `0.85s`, `spawn_gate = 8/8 status=4`, `jsc_stderr = 0`)
- **Core 4-Scenario Anchor (`duel_garden_beta11.s2z`, official Cloudtop `silverback.bin` + `game64.so` listen server, 22 server cvars):**
  - **`mean_composite_loopb`: `0.8408 -> 0.9509` (`+0.1101` vs `iter_131`, `+0.5835` vs `iter_120`!)**
  - **`mean_xz_rmse`: `0.677m -> 0.220m` (`-67.5%`!)**, **`mean_y_rmse`: `0.202m -> 0.019m` (`1.9 cm`!)**, **`mean_vel_rmse`: `1.224 -> 0.356 m/s` (`-70.9%`!)**, **`mean_stamina_mae`: `0.78%`**, **`mean_anim_match = 0.9506`**, **`mean_block_match = 0.9936`**, **`Prohibited-Action Matrix = 100.0% (4/4)`**.
  - `human_locomotion_sprint`: **`0.9745`** (`xz 0.12m` over `67.1m`, `y 0.01m`, `vel 0.13 m/s`, `anim 97.1%`, **`t_div = None` — zero divergences over 21s!**).
  - `human_block_expiry_lockouts`: **`0.9587`** (`xz 0.06m`, `y 0.01m`, `stam 0.0%`, `blk 97.4%`, exact `631==631ms`).
  - `beast_leap_chain`: **`0.9460`** (`xz 0.43m`, `y 0.01m`, `vel 0.24 m/s`, `anim 98.7%`, `8/8` leaps, `t_div 5.76s`).
  - `human_bhop_chain`: **`0.9244`** (`xz 0.28m`, `y 0.04m`, `vel 0.62 m/s`, `stam 0.5%`, `anim 90.6%`, `t_div 10.14s`).
- **Held-Out 4-Scenario Validation (`duel_garden_beta11.s2z`, expanded from 2 -> 4):**
  - **`mean_composite_loopb`: `0.7383 -> 0.9052` (`+0.1669` vs `iter_131`!)**, `mean_xz_rmse = 0.352m`, `mean_y_rmse = 0.066m`, `mean_vel_rmse = 0.735 m/s`, `mean_stamina_mae = 1.65%`, **`mean_block_match = 0.9989`**.
  - `heldout_beast_stalker = 0.9486` (`7/7` leaps, `xz 0.35m`, `y 0.01m`, `stam 0.8%`), `heldout_human_legionnaire = 0.9325` (`xz 0.27m`, `y 0.04m`, `stam 0.4%`, `blk 100%`), `heldout_human_savage = 0.8956` (`xz 0.27m`, `blk 99.6%`), `heldout_beast_predator = 0.8439` (`+0.2303` vs `iter_131`!, `xz 4.06m -> 0.51m`, `4/4` exact leaps!).
  - **Empirical Cloudtop Finding (`crossroads.s2z` & `sv_duelserver`):** Single-client listen server keeps RTS `crossroads.s2z` in `PREMATCH/FROZEN` (`disp=0.00m, max_npcs=0`; requires 2nd client on Team 2 to transition out of setup), and `sv_duelserver 1` requires duel waypoints/dedicated server config (SIGSEGV on listen server). Pre-Test Spawn Verification Gate properly blocked frozen captures and kept corpus `8/8 status=4`.

### Loop A — Passive Visual + Wire-State Parity (`tools/eval_visual_demo_parity.py`, `determinism = 1.0000`, `log_audit = 0/0/0/0/0/0`)
- **Core 10-Checkpoint (`iter_141` — ALL-TIME COMPOSITE, SSIM, VIEWPORT, EDGE, MAE, PSNR & STATE RECORDS):**
  - **`composite_parity = 0.8078`**, **`mean_full_ssim = 0.6267`**, **`viewport_3d = 0.6166`**, **`hud_bottom_inventory = 0.5455`**, **`mean_edge_corr = 0.4508`**, **`mean_mae_rgb = 18.96`**, **`mean_psnr = 17.77 dB`**, **`mean_state_parity = 0.9890`** (`10/10` zero mismatches).
  - `bfly_1p_fluxgun_moss`: `full_ssim 0.5946 -> 0.5988 (+0.0042)`, `viewport_3d = 0.6071` (first `> 0.60`!).
  - `behes_crossroads_3p`: `MAE 23.20 -> 21.95 (-1.25 RGB)`, `PSNR 18.07 -> 18.32 dB`.
- **Unseen 6-Map (`expanded_141` — ALL-TIME COMPOSITE, SSIM, VIEWPORT, MAE & STATE RECORDS):**
  - **`composite_parity = 0.7273`**, **`mean_full_ssim = 0.4598`**, **`viewport_3d = 0.4745`**, **`mean_mae_rgb = 30.45`**, **`mean_psnr = 15.05 dB`**, **`mean_state_parity = 0.9948`** (`6/6` zero mismatches).
  - `dryhills_1p_bow` (`bow.clip` GPU skinning): `SSIM 0.4660 -> 0.4728 (+0.0068)`, `vp3d 0.4330 -> 0.4447 (+0.0117)`, `hud_bottom_inventory 0.3551 -> 0.4032 (+0.0481)`.
  - `crossriver_3p_scavenger` (`!isDemoPov` building spring-arm): `vp3d 0.3081 -> 0.3241 (+0.0160)`.
- **100ms Temporal Burst (`burst_141`):**
  - **`composite_parity = 0.8268`**, **`mean_full_ssim = 0.6595`**, **`viewport_3d = 0.6984`**, **`mean_mae_rgb = 17.53`**, **`mean_psnr = 17.65 dB`**, **`mean_state_parity = 0.9942`** (`6/6` zero mismatches).

## Coverage Matrix (`tools/build_coverage_matrix.py`, `270` official `.object` defs / `127` Core RTS + `218` Tech Edges)
- **Overall Core RTS Coverage (`iter_142`):** `Config 66.1%` | **`Official Models 77.2%` (up from `66.9%`)** | `43-Demo Corpus 66.9%` (`118` unique objects mined) | `Loop A Suite 26.0%` (`33` `--suite items_tech` checkpoints) | **`Loop B 18.9%` (up from `3.1%` — 6×!)**.
- **Tactical Items (`25`):** `Config 16/25` | **`Official Models 16/25 (64%, up from 3/25 = 12%!)`** (`49` official 1P hand + world SMDL meshes & `_fx` sub-meshes extracted & rendered) | `Corpus 16/25` | `Loop A 15/25` | **`Loop B 10/25 (40%, up from 0/25!)`**.
- **Weapons (`27`):** **`Loop B 9/27 (33%, up from 0/27!)`**.
- **Zero-Grind Cloudtop Scenario Factory (`tools/cloudtop_record_scenarios.py` + `tools/scenario_specs.json` + `tools/eval_scenario_parity.py`):** **`14/14` verified `status=4` live captures** scoring **`1.0000` (`100.0%`)** across `spec_parity`, `wire_active_item_parity`, `wire_deployable_parity`, and `live_use_mechanics_parity` (`jsc_stderr = 0`).

## Ranked Next-Frontier Structural Roadmap (Target: `GTFI 86.16% -> 90%+` & Tactical Items Coverage `12% -> 65%+`)
1. **#1 Highest ROI — Tactical Items Visual, Active-Slot & Gamestate Parity (`Immobilizer`, `Landmine`, `Motion Sensor`, `Fire Ward`, `Snare`, `Disruptor`, `Relocater`, `Demo Pack`, `Medkit`):**
   - Fix active-item-to-melee fallback bug (`cov_human_imobilizer` / `cov_beast_fire_trap`: `pov_inventory 0.60 -> 1.00`), extract & render official 1P hand + world `.model`/`.effect` assets (replacing `demoCharge` placeholders in `renderer.js:3080-3096`), sync `config.js` & `world.js` item stats/tech prereqs against `params.json` + Cloudtop `.demo`s (`500` Landmine/Fire Ward dmg, ammo/charge counts, throw arc, trigger radius, immobilize/reveal timers), and add a Loop B item/deployable/tech-tree scorer to `tools/eval_input_trajectory_parity.py`.
2. **#2 High ROI — Expand Zero-Grind Cloudtop Scenario Matrix & `crossroads` Live Bot/NPC Combat:**
   - Capture remaining items (`beast_fire_trap` standalone, `beast_snare`, `human_disruptor`, `human_relocater`, `human_demo_pack`, `human_medkit`), T2/T3 units & weapons (`human_catapult`, `human_ballista`, `beast_behemoth`, `human_launcher`, `human_scattergun`, `beast_entropy2`, `beast_strata3`), and `crossroads.s2z` NPC/combat scenarios using `sv_botEnable 1` + `giveitem` + `researchobject`.
3. **#3 High ROI — Loop A Visual Parity (`57.66% -> 64%+`) & Late-Game `items_tech` MP4 Clock Sync:**
   - Add linear `rec_duration/demo_duration` + HUD clock alignment for late-game `--suite items_tech` checkpoints, calibrate exact camera-space 1P viewmodel scale (`Rend_RenderFPSWeapon`), extract `valhalla` autumn oak skins, and fix `crossriver_3p_scavenger` interior building culling.
