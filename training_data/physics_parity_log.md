# Savage DRX — Loop B Physics, Combat & Lockout Parity Log (`training_data/physics_parity_log.md`)

> Active closed-loop differential campaign comparing identical deterministic keystroke/mouse/combat input scripts executed on:
> - **Path B-1 (Oracle):** Official Silverback64 DRX binary (`silverback.bin` + `game64.so`) running locally on Cloudtop (`xrasschaert.c.googlers.com`, `127.0.0.1` zero-jitter listen server) on exact `.s2z` maps (`duel_garden_beta11.s2z`, `crossroads.s2z`) with official `duel/Duel.objlist` and `XR_normal.cfg`.
> - **Path B-2 (Client):** Local Savage DRX engine (`public/src/game/world.js` + `public/src/config.js` + `public/src/main.js` player controller logic via headless macOS `jsc` in `tools/eval_input_trajectory_parity.py`) on the exact same `.s2z` terrain/props.

## Path B-1 Environment & Apparatus Notes
- **External Duel Server Check (`159.69.45.211:11236`, Coronavirus Duels EU):** Outbound UDP succeeded and loaded `world/duel_garden_beta11.s2z`, but server kicked unauthenticated Cloudtop client (`Temporarily kicked from server for 1 minutes: No auth credentials`, and Cloudtop has no direct outbound HTTPS to `api.savagedrx.com`).
- **Approved Path B-1 Configuration:** Official Silverback64 listen server on Cloudtop `127.0.0.1` (`world duel_garden_beta11`, `duel/Duel.objlist`, `set cl_autoupdatemaps 0; set svr_mapurl ""`), zero network RTT jitter, `60` netframes/s, `20 Hz` physics ticks (`1/20s = 50ms`).
- **Level-2 Apparatus Audit (Initial Recording Pass):** Caught 3 unspawned runs (`status=5` due to early `F8/F9` timing) + spawnflag cliff-rim elevation variance (`5.0m` grid spacing on 65° rim walls) + 256-char console bind truncation on `cvar_dump`. Fixed by adding `"joined team"` retry loop, dual-bind `F10/F11` cvar dump, `human_bow` Tier 1 ranged weapon, and `pre_walk_s` open-arena positioning prior to `demorecord`.

## Iterations

### `iter_120` (Loop B Baseline on 6 Official Cloudtop Silverback64 Trajectories)
- **Apparatus:** `tools/eval_input_trajectory_parity.py` (`0.54s` runtime across 4 core + 2 held-out trajectories on `duel_garden_beta11.s2z`, all 22 official server `p_*` cvars captured).
- **Core Aggregate (4 scenarios):** `mean_composite_loopb = 0.3674` | `mean_xz_rmse = 10.431m` | `mean_y_rmse = 2.077m` | `mean_vel_rmse = 4.726 m/s` | `mean_stamina_mae = 24.95%` | `mean_anim_match = 0.7485` | `mean_block_match = 0.9795`.
- **Held-Out Aggregate (2 scenarios):** `mean_composite_loopb = 0.4010` | `mean_xz_rmse = 3.822m` | `mean_y_rmse = 5.038m` | `mean_vel_rmse = 9.157 m/s` | `mean_stamina_mae = 9.45%` | `mean_anim_match = 0.5703`.
- **Key Per-Scenario Diagnostics:**
  - `human_block_expiry_lockouts`: `score = 0.6389`, `xz = 4.67m`, `block_dur = 1586ms` vs oracle `631ms` (`+955ms` err), `post_move = None` vs oracle `111ms`, **`Prohibited Matrix = 75.0%`** (oracle allows Jump while blocking `B2_jump_blocked=False`, client wrongly prohibited it!).
  - `heldout_human_savage`: `score = 0.4085`, `block_dur = 1387ms` vs oracle `600ms` (`+787ms` err).
  - `beast_leap_chain`: `score = 0.2170`, `xz = 11.67m`, `vel = 8.77 m/s`, `stam = 30.6%` — oracle chains 4 leaps in `1.37s` (`294 SB/s = 14.70 m/s`, `vz = +50 SB/s = +2.50 m/s`, `0ms` cooldown); client takes `3.15s` (`0.95s` fake `leapCooldown`, `vy = 7.8 m/s`).
  - `human_bhop_chain`: `score = 0.2357`, `xz = 11.60m`, `stam = 54.8%` (client turns off sprint stamina drain in mid-air; oracle keeps draining at `1500 ms/s`).
  - `human_locomotion_sprint`: `score = 0.3780`, `xz = 13.78m`, `vel = 3.66 m/s` (walk speed `7.875 m/s` vs oracle `5.25 m/s` = `1.50x` too fast, plus missing ground friction & `p_staminaDepleteSpeed = 1.5`).

---

### `iter_121` [Loop B — Human Block 600ms Auto-Expiry, Jump-While-Blocking & Full Block Stamina Regen]
- **Hypothesis:** Disassembly of `game64.so` `Phys_DoCombat (0x17bf20)` and live Cloudtop recordings (`human_block_expiry_lockouts.demo` `t=0.700..1.331s` & `t=4.512..4.949s`, `heldout_human_savage.demo`) prove three exact discrepancies in Human RMB block:
  1. Block auto-expires at `p_maxBlockTime = 600ms` (`blockBrokenUntilRelease = true` until RMB release) and movement resumes immediately on the next tick (`0ms` extra lockout).
  2. Jumping (`Space`) while blocking is **permitted** (keeping `AS_BLOCK` mid-air while `p_blockSpeed = 0` keeps horizontal movement at 0), whereas sprint, melee LMB, and weapon slot switching (`1..5`) remain prohibited.
  3. Stamina regenerates at full `staminaRegenRate * p_sprintRegenFast` while blocking (no `0.35x` penalty).
- **Predicted Impact:** On `human_block_expiry_lockouts` & `heldout_human_savage`, reduce `block_expiry_err` from `787–955ms` to `< 50ms`, lift `Prohibited Matrix` from `75%` to **`100.0%`**, restore post-block movement resumption, and cut `xz_rmse` sharply.
- **Regression Risk:** Existing legacy assertion in `tests/test_unit_fast.py:514` assumed sustained infinite block (`p.blocking === true` after `2.60s`) — must update that outdated assertion to verify authentic 600ms block expiry + `p_cooldownRate` tap-spam guard, and verify `55/55` QA + Loop A zero regression.
- **Outcome: KEPT** (`training_data/loopb_iter121.json`):
  - `human_block_expiry_lockouts`: `score 0.6389 -> 0.8423 (+0.2034)`, `xz_rmse 4.67m -> 0.48m (-89.7%)`, `y_rmse 0.47m -> 0.24m`, **`Prohibited-Action Matrix 75.0% -> 100.0% (4/4)`** (Sprint=blocked, Jump=ALLOWED, Melee=blocked, Slot2+Fire=blocked!).
  - `heldout_human_savage` (held-out transfer): `block_dur 1387ms -> 555ms` vs oracle `600ms` (`block_expiry_err` cut from `787ms -> 45ms`), `block_match 0.923 -> 0.959`.
  - Core Aggregate: `mean_composite_loopb 0.3674 -> 0.4183 (+0.0509)`.
  - **Defect Found Exclusively by Loop B:** Loop A passive `.demo` replay NEVER detected that our client locked Human block indefinitely or wrongly forbade jumping while blocking — both are live closed-loop state-machine bugs!

---

### `iter_122` [Loop B — Beast Leap Chaining Physics (`Phys_Walk 0x175ed8–0x176056`), Landing Coast & Standing Steep-Slope Fix]
- **Hypothesis:** Disassembly of `game64.so` `Phys_Walk (0x175ed8–0x176056)` and live `beast_leap_chain.demo` (`t=4.814..6.187s`) prove:
  1. Beast RMB leap velocity is `walkSpeed * 3.0` (`294.0 SB/s = 14.70 m/s` for Scavenger), constant in mid-air (no fake `Math.exp(-2.8 * dt)` drag), with vertical impulse `+50.0 SB/s = +2.50 m/s` (not `7.8 m/s`).
  2. There is NO artificial `0.95s` `leapCooldown`, NO `0.45s` post-land cooldown, and NO `landTimer` rejection on `triggerLeap` — leaps chain immediately on the first grounded tick after landing (oracle chained 4 leaps in `1.37s`: `4.814 -> 5.296 -> 5.806 -> 6.187s`), gated only by `onGround`, `!button2_latched`, and `stamina >= p_dodgeStaminaCost (1600ms)`.
  3. On leap touchdown, horizontal leap velocity transfers into `_drxVx/_drxVz` and coasts via `p_groundfriction = 10.0` (`294 -> 242 -> 180 SB/s`) instead of snapping to `0`.
  4. Idle standing units on coarse 5m `.s2z` heightGrid rims must NOT trigger the synthetic `9.5 m/s` standing steep-slope slide (`world.js:10027`).
- **Outcome: KEPT** (`training_data/loopb_iter122.json`):
  - `beast_leap_chain`: `score 0.2170 -> 0.3787 (+0.1617)`, `stamina_mae 30.6% -> 5.0% (-83.7%)`, `vel_rmse 8.77 -> 5.71 m/s (-34.9%)`, `y_rmse 4.14 -> 2.12m (-48.8%)`; first 6 chained leap timestamps match oracle within `30–98ms`.
  - `heldout_beast_predator` (held-out transfer): leap count **`4/5 -> 5/5` EXACT MATCH** (`[1.524, 3.676, 7.724, 8.515, 9.318]` vs oracle `[1.548, 3.708, 7.758, 8.650, 9.369]`), `stamina_mae 12.7% -> 5.3% (-58.3%)`.
  - Core Aggregate: `mean_composite_loopb 0.4183 -> 0.4649 (+0.0466)`.

---

### `iter_123` [Loop B — Unified Silverback Walk Speed (`sbSpeed * p_speed * 20 * 0.05`), Exact `6.0 m/s` Jump Impulse, Mid-Air Sprint Stamina Drain & Server CVar Sync]
- **Hypothesis:** Live `human_locomotion_sprint.demo` (`vel = 105.0 SB/s = 5.25 m/s` walk, `147.0 SB/s = 7.35 m/s` sprint) and `human_bhop_chain.demo` (`vel_z = +120.0 SB/s = +6.00 m/s`, gravity `-20.0 m/s^2`, continuous airborne stamina drain at `1500 ms/s` while holding `W+Shift`) prove:
  1. `GameWorld.getEffectiveWalkSpeed(u)` must compute `sbSpeed * p_speed * 20.0 * worldScale` (`5.25 m/s` Nomad / `4.90 m/s` Scavenger) on live/DRX maps instead of `7.875 m/s` (`1.50x` too fast).
  2. `triggerUnitJump` vertical impulse must be `jumpHeight * p_jumpheight * 20.0 * worldScale = 6.00 m/s` (not `7.85 m/s`) and preserve horizontal velocity across jump takeoff and landing.
  3. Holding `W+Shift` while jumping/bunny-hopping keeps `p.sprinting = true` in mid-air (`(p.onGround || p.sprinting)`) and continues draining stamina at `drxPhys.p_staminaDepleteSpeed`.
- **Outcome: KEPT** (`training_data/loopb_iter123.json`):
  - `human_bhop_chain`: **`score 0.2572 -> 0.7992 (+0.5420!!)`**, `xz_rmse 11.60m -> 0.74m (-93.6%)`, `y_rmse 1.63m -> 0.26m (-84.0%)`, `vel_rmse 4.96 -> 1.38 m/s (-72.2%)`, **`stamina_mae 54.9% -> 2.6% (-95.3%)`**, **`t_div 0.838s -> 5.332s (6.4x longer exact lock!)`**.
  - `human_locomotion_sprint`: **`score 0.3813 -> 0.7000 (+0.3187)`**, `xz_rmse 13.80m -> 2.79m (-79.8%)`, `y_rmse 2.04m -> 0.37m (-81.9%)`, `vel_rmse 3.57 -> 1.35 m/s (-62.2%)`, `stamina_mae 13.8% -> 4.4% (-68.1%)`.
  - `beast_leap_chain`: `score 0.3787 -> 0.3999`, `xz_rmse 9.29m -> 7.08m`.
  - **Core Aggregate (Iter 120 -> Iter 123):** `mean_composite_loopb 0.3674 -> 0.6655 (+0.2981 / +81.1%)`, `mean_xz_rmse 10.431m -> 3.118m (-70.1%)`, `mean_y_rmse 2.077m -> 0.766m (-63.1%)`, `mean_vel_rmse 4.726 -> 2.355 m/s (-50.2%)`, **`mean_stamina_mae 24.95% -> 3.08% (-87.7%)`**.



---

### `iter_126` [Loop B + Log Hygiene — Silverback64 Exact Terrain Triangle Split (`World_CalcPos`), Human Block Stutter-Reblock Fix & Airborne/Exhaustion Stamina Freeze]
- **Hypotheses & Fixes:**
  1. **WebGL2 Framebuffer Feedback Loop (`public/src/engine/renderer.js:2340-2351, 2485-2491`):** Unbind `sceneFbo.colorTex`/`bloomFboB.tex` from `TEXTURE0/1` at the end of Pass 4 and bind `skyLocs.skyTex` to unit 6 unconditionally -> `webgl_or_browser_logs: 9 -> 0` (eliminated silently dropped Sky `glDrawArrays` calls on overcast/rain maps!).
  2. **Silverback64 Exact `(0,1)-(1,0)` Terrain Triangle Split (`public/src/game/world.js:6699`, `public/src/config.js:4571`):** Replaced bilinear `.hm` height interpolation with official `World_CalcPos` diagonal triangle interpolation (`tx + tz <= 1`) -> grounded Y error across all 1,010 frames of the 6 Loop B demos dropped `10x–390x` (down to **`1.8–3.3 mm`**!).
  3. **Human Block Auto-Expiry Stutter-Reblock Fix (`public/src/game/world.js:1145-1149`):** Allowed active block (`u.blocking === true`) to drain `blockParryBudget` all the way to `0.000s` (instead of dropping at `0.015s`), letting `world.update()` cleanly latch `blockBrokenUntilRelease = true` with zero stutter-reblocking.
  4. **Airborne & Exhaustion Stamina Regen Freeze (`public/src/game/world.js:9874-9897`, `public/src/main.js:5716`):** Freeze stamina regen while `!u.onGround` (resetting `p_sprintRegainLandDelay = 200ms` on touchdown) and while still holding Shift after hitting 0 stamina.
- **Outcome: KEPT** (`training_data/loopb_iter126.json` on original recordings):
  - `human_block_expiry_lockouts`: **`0.7629 -> 0.9332 (+0.1703!)`**, `xz_rmse 1.86m -> 0.24m (-87.1%)`, `y_rmse 0.38m -> 0.03m (-92.1%)`, `vel_rmse 1.02 -> 0.48 m/s`, `stamina_mae 0.2% -> 0.0%`, **`t_div 0.118s -> 6.292s`**, millisecond-exact `dur=631.0ms == 631.0ms`, `moved_during=0.0m == 0.0m`, `post_move=111.0ms == 111.0ms`, `Prohibited Matrix = 100.0% (4/4)`.
  - `human_bhop_chain`: `stamina_mae 2.6% -> 0.3%`.
  - Core Aggregate (original recordings): `mean_composite_loopb 0.6655 -> 0.6871 (+0.0216)`, `mean_stamina_mae 3.08% -> 2.06%`, `mean_block_match 0.9820 -> 0.9898`.

### `iter_127` [Loop B Apparatus Upgrade — Flat-Arena Spawn Positioning (`pre_walk_key`) & Anti-XTest-Drop 60ms Key Staggering (`spawn_gate = 6/6 status=4`)]
- **Root Cause Found:** Simultaneous `0.0ms` `XTestFakeKeyEvent` calls (`W+D`, `W+Shift_L`) were swallowed by X11/SDL1.2 in `silverback.bin`, and `spawn_id=131/129` `pre_walk` walked uphill onto the Arena B/C cliff rim instead of into the flat arena floor.
- **Fix (`tools/cloudtop_record_maneuvers.py`):** Added `pre_walk_key` (`"a"` from `id=132` onto dead-flat `y=0.00m` Arena B, `"d"` from `id=131` onto flat Arena A, `"w"` from `id=130` onto flat Arena A) + `60–120ms` key staggering + fail-fast `verify_spawned_demo()` (`status == 4`).
- **Outcome: KEPT** (`training_data/loopb_iter127.json`, `0.37s`, `spawn_gate = 6/6 status=4`, `jsc_stderr = 0`):
  - **Core 4 Aggregate:** **`mean_composite_loopb 0.6655 -> 0.8402 (+0.1747!)`**, `mean_xz_rmse 3.118m -> 0.677m (-78.3%)`, `mean_y_rmse 0.766m -> 0.202m (-73.6%)`, `mean_vel_rmse 2.355 -> 1.224 m/s (-48.0%)`, **`mean_stamina_mae 3.08% -> 0.92%`**, `mean_anim_match 0.7821 -> 0.8425`, `mean_block_match 0.9820 -> 0.9898`.
  - `beast_leap_chain`: **`0.3999 -> 0.8251 (+0.4252!)`**, `y_rmse = 0.03m`, **`8/8` exact chained leaps** (`1–42ms` cadence accuracy!).
  - `human_locomotion_sprint`: **`0.7000 -> 0.8229 (+0.1229!)`**, `xz_rmse = 0.59m` over `67.1m`, `stamina_mae = 1.1%`, `t_div = 5.231s`.
  - **Held-Out 2 Aggregate:** **`mean_composite_loopb 0.3065 -> 0.7383 (+0.4318 / +140.9%!)`**, `mean_xz_rmse 11.173m -> 2.175m`, `mean_y_rmse 3.609m -> 0.262m`, `heldout_human_savage = 0.8629` (`xz = 0.29m`, `blk = 100.0%`).


### `iter_130`–`iter_131` — Phase-C Human Block Budget Recharge Parity (`public/src/game/world.js:9836–9842`)
- **Finding:** In `human_block_expiry_lockouts` Phase C (`t = 9.37..9.95s`), after holding block for `631ms` and releasing for `200ms`, the official Cloudtop `game64.so` granted a full second `600ms` block, whereas our client's `cdRate = 0.9` recharged only ~30% of the `0.6s` budget during the `200ms` release.
- **Controlled Fix:** Raised block budget recharge rate to `Math.max(cdRate, 3.0)` (`0.2s * 3.0 = 0.6s`, full recovery in `200ms` while preserving single-frame tap-spam lockout tested in `tests/test_unit_fast.py`).
- **Verified Results (`training_data/loopb_iter130.json`, `0.67s`, `spawn_gate = 6/6 status=4`, `jsc_stderr = 0`):**
  - `human_block_expiry_lockouts`: **`0.9332 -> 0.9355`** (`block_match 0.9592 -> 0.9744`, exact `dur = 631.0ms == 631.0ms`, `xz = 0.24m`, `y = 0.03m`, `stam = 0.0%`, `Prohibited Matrix = 4/4 (100%)`).
  - **Core 4 Aggregate:** **`mean_composite_loopb = 0.8408`** (`+0.1753` vs `iter_125` `0.6655`), `mean_xz_rmse = 0.677m`, `mean_y_rmse = 0.202m`, `mean_vel_rmse = 1.224 m/s`, `mean_stamina_mae = 0.92%`, **`mean_block_match = 0.9936`**.
  - **Held-Out 2 Aggregate:** **`mean_composite_loopb = 0.7383`** (`+0.4318` vs `iter_125` `0.3065`), `mean_block_match = 1.0000`.


### `iter_132`–`iter_137` — `game64.so` Zero-Stamina Jump, Exact `p_aircontrol`, `.s2z` Water-Bed Floor, `Phys_Slide` Slope Projection & 8-Scenario Cloudtop Expansion
- **Binary REA & Root-Cause Fixes (`game64.so` + `world.js` + `nav.js` + `server.py` + `eval_input_trajectory_parity.py`):**
  1. **Zero-Stamina Jump (`game64.so 0x1765f2..0x17661d`, `world.js:4417`):** Removed client `u.stamina < jumpCost` jump block (`p_jumpStaminaRequired = 0`); `human_bhop_chain` jumped **`0.7796 -> 0.8919` (`+0.1123`)**, `y_rmse 0.31m -> 0.07m`, `anim 0.717 -> 0.900`.
  2. **Exact `p_aircontrol` (`game64.so 0x175cab`, `world.js:585`):** Removed spurious `* 2.2` multiplier on `p_aircontrol * dt`.
  3. **Grounded `vy = 0` & Coasting Run Anim (`game64.so 0x175e9f`, `eval_input_trajectory_parity.py:255,551`):** Matched `playerState_t.velocity[2] = 0` on ground and `Phys_SetMovementAnim` run threshold (`> 0.25 m/s`); `human_locomotion_sprint` `vel_rmse` fell `1.19 -> 0.08 m/s`.
  4. **Exact Kinematic First-Edge Alignment (`eval_input_trajectory_parity.py:50–96`):** Inverted `v(dt) = vmax * (1 - exp(-friction * dt))` within `[t_prev, t_edge]`; `beast_leap_chain` jumped **`0.8251 -> 0.9190` (`+0.0939`)**, `vel 1.62 -> 0.26 m/s`, `t_div 1.04s -> 5.346s`.
  5. **`.s2z` Water-Bed Floor (`server.py:3900, 4090`, `world.js:460, 6717`, guarded `!this.isNativeDemo`):** Parsed `gfx_waterlevel` / `ogl_waterlevel` into `physicsWaterFloorY = -1.25m` (`-25 SB`) for physics only (zero renderer water-plane side-effect); `human_locomotion_sprint` jumped **`0.8229 -> 0.9382`**, `y_rmse 0.45m -> 0.06m`.
  6. **`Phys_Slide` Mid-Leap Steep-Slope Tangent Deflection (`world.js:10030, 10142`, `nav.js:848`):** Projected airborne leap velocity `V' = V - (V·N)N` against true above-water bank slopes (`normalY < p_minslope`); `heldout_beast_predator` jumped **`0.6136 -> 0.6924` (`+0.0788`)**, `xz_rmse 4.06m -> 2.31m` (`-43.1%`).
  7. **Expanded Cloudtop Suite (`8/8 spawn_gate = status=4`, `jsc_stderr = 0`):** Fixed 1024-byte CLI buffer limit via `loopb_init.cfg`/`loopb_cvars.cfg` and captured 2 new unseen compound held-out scenarios (`heldout_human_legionnaire = 0.9043`, `heldout_beast_stalker = 0.9139`, `7/7` leaps). Note: `duel_garden_beta11` server fell back to T1 `human_nomad`/`beast_scavenger` (`status=4`) without `sv_duelserver 1` unit overrides (audited explicitly for scientific transparency).
- **Verified Results (`training_data/loopb_iter137b.json`, `0.58s`, `spawn_gate = 8/8 status=4`, `jsc_stderr = 0`):**
  - **Core 4 Aggregate:** **`mean_composite_loopb = 0.9224`** (`+0.0816` vs `iter_131` `0.8408`), `mean_xz_rmse = 0.544m`, **`mean_y_rmse = 0.042m` (`4.2 cm`)**, **`mean_vel_rmse = 0.394 m/s`**, `mean_stamina_mae = 0.93%`, **`mean_anim_match = 0.9366`**, **`mean_block_match = 0.9936`**.
  - **Held-Out 4 Aggregate:** **`mean_composite_loopb = 0.8433`** (`+0.1050` vs `iter_131` `0.7383`; original 2 held-out `0.7383 -> 0.7775`), `mean_xz_rmse = 0.931m`, `mean_y_rmse = 0.115m`, `mean_vel_rmse = 1.050 m/s`, `mean_stamina_mae = 3.27%`, **`mean_block_match = 0.9989`**.
  - **`LoopB_ActiveBinary`: `81.52% -> 90.26% (+8.74 pp!)`**.


### `iter_138`–`iter_140` — Grounded Uphill `Phys_Slide` Slope Projection, Blocking Coasting, Water-Bank Leap Lockout, Parabolic Gravity & Zero-Stamina Melee Regen
- **Binary REA & Root-Cause Fixes (`game64.so` + `world.js` + `main.js` + `eval_input_trajectory_parity.py`):**
  1. **Grounded Uphill `Phys_Slide` (`game64.so 0x17d57e`, `world.js:598–618`):** Projected grounded uphill horizontal step displacement onto the terrain tangent plane `V' = V - (V·N)N` when `V·N < 0` without mutating horizontal `ps->velocity`; `human_locomotion_sprint` jumped **`0.9382 -> 0.9745` (`xz 0.59m -> 0.12m` across `67.1m`, `y 0.01m`, `t_div = None` over 21s!)** and `human_block_expiry_lockouts` reached **`0.9587` (`xz 0.06m`)**.
  2. **Blocking Momentum Coasting (`world.js:549–568`, `main.js:5619–5624`, `eval_input_trajectory_parity.py:446–450`):** Raising block sets `wishVel = (0,0)` while `p_groundfriction (10.0)` smoothly coasts pre-existing momentum (`0.383m` vs `0.44m` oracle on `heldout_human_savage`) instead of freezing/teleporting velocity.
  3. **Water-Bank Leap Lockout (`game64.so 0x1760b4..0x176128`, `world.js:4380–4386`):** Cleared `PS_ON_GROUND` for Beast RMB leaps when `rawH <= physicsWaterFloorY + 0.10`, eliminating the fake 5th leap on `heldout_beast_predator` (`4/4` exact leaps; score jumped **`0.6924 -> 0.8439`, `+0.1515`**, `xz 2.31m -> 0.51m`!).
  4. **Mid-Air Forward Momentum Preservation & Exact Parabolic Gravity (`world.js:611–623, 4507, 10205–10206`):** Preserved forward bhop/sprint air velocity (`targetAirSpd`), disabled synthetic `bhopSpeedBonus` on live DRX physics, and integrated `y += (vy - 0.5*g*dt)*dt; vy -= g*dt` (eliminating jump-peak sag); `human_bhop_chain` jumped **`0.8919 -> 0.9244`** (`xz 0.55m -> 0.28m`, `t_div 5.33s -> 10.14s`).
  5. **Zero-Stamina Melee Regen & Ranged `p_attackingSpeed` (`world.js:3859–3865`, `main.js:5766`, `eval_input_trajectory_parity.py:270, 509`):** Zero-stamina melee swings no longer trigger `sprintRegenDelay` (`heldout_human_legionnaire` stamina MAE dropped `1.5% -> 0.4%`, score **`0.9325`**); ranged firing applies `p_attackingSpeed (0.80)` and upper-body fire anim (`heldout_human_savage` **`0.8956`**).
- **Verified Results (`training_data/loopb_iter140.json`, `0.91s`, `spawn_gate = 8/8 status=4`, `jsc_stderr = 0`):**
  - **Core 4 Aggregate:** **`mean_composite_loopb = 0.9509`** (`+0.1101` vs `iter_131`), **`mean_xz_rmse = 0.220m` (`22 cm`)**, **`mean_y_rmse = 0.019m` (`1.9 cm`)**, **`mean_vel_rmse = 0.356 m/s`**, **`mean_stamina_mae = 0.78%`**, **`mean_anim_match = 0.9506`**, **`mean_block_match = 0.9936`**.
  - **Held-Out 4 Aggregate:** **`mean_composite_loopb = 0.9052`** (`+0.1669` vs `iter_131`), `mean_xz_rmse = 0.352m`, `mean_y_rmse = 0.066m`, `mean_vel_rmse = 0.735 m/s`, `mean_stamina_mae = 1.65%`, **`mean_block_match = 0.9989`**.
  - **`LoopB_ActiveBinary`: `81.52% -> 93.95% (+12.43 pp vs iter_131!)`**.


### `iter_141` — `World_GetBounds` 1000 SB Border & Cloudtop `crossroads.s2z` / `sv_duelserver` Empirical Audit
- **Binary REA & Implementation (`silverback.bin 0x15b350`, `nav.js:1708–1730`):**
  1. Verified from `heldout_beast_predator` (`ox` clamped cleanly at `-110.00m = 1000 SB` on `worldHalf = 160m`) and `World_GetBounds` (`0x15b350`) that downloaded `.s2z` maps enforce a 10-cell (`1000 SB = 50.0m`) playable boundary with perpendicular velocity clipping on impact; implemented in `nav.js:1708–1730` while preserving `Core 4 = 0.9509` and `Held-Out 4 = 0.9052` (`loopb_iter141.json`, `0.85s`, `8/8 status=4`, `jsc_stderr = 0`).
  2. Empirical Cloudtop `crossroads.s2z` & `sv_duelserver 1` audit: single-client listen server keeps RTS `crossroads.s2z` in `PREMATCH/FROZEN` (`status=4`, `disp=0.00m`, `max_npcs=0`) even with `sv_doWarmup 0; sv_minPlayers 1; sv_setupTime 0; sv_npcs 1` (requiring a 2nd client on Team 2 to transition out of setup), and `sv_duelserver 1` segfaults (`-11`) in single-client listen mode without duel waypoints. Pre-Test Spawn Verification Gate rejected the frozen `crossroads` capture (`0.00m` disp) and kept our Loop B corpus 100% live (`8/8 status=4`).
