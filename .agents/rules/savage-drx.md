---
trigger: always_on
---

# Savage DRX Engineering Guardrails & Environment Rules

## 1. Runtime & Tooling Constraints (macOS)
- **Python:** Always use `/usr/bin/python3` (Python 3.9). **Never** put backslashes inside f-string expressions (`{...}`) — Python 3.9 rejects them with `SyntaxError`.
- **JavaScript:** Always use `/System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc` (`jsc -m`). Never assume `node` is installed.
- **Local Server:** Start via `/usr/bin/python3 server.py --port <PORT>` (no `--host` flag; it binds strictly to `127.0.0.1`).
- **CSP Strictness:** Keep **0 violations** for `\.style\.|innerHTML|outerHTML|eval\(|localStorage` under `public/src/`.
- **Git Safety:** Commit or stash cleanly before edits; revert immediately (`git checkout -- <file>`) if any edit regresses QA, Shop Parity, Mechanics Parity, Loop A Visual, or Loop B Physics.

## 2. Cloudtop & External-Server Rules
- **Cloudtop Loopback Captures (`127.0.0.1`):** Runs 100% offline inside Xvfb (`960x540`) from `~/savage-drx-render/client/savage-drx-client_2025.01.28-2` with `svr_heartbeat 0`, `cl_authserver ""`, `cl_autoupdatemaps 0`. Never require outbound internet from Cloudtop.
- **External Servers (Run from Mac only):** `144.76.201.216:11236` (`eden2` RTS) and `144.76.201.216:11238` (`duel_garden_beta11` Duel) via `tools/audit_external_servers.py` or local `/api/drx_servers` (underscore, not hyphen).
- **Demo Playback Limitation:** Silverback64 `.demo` playback strips live `isResearched`/`isAvailable` tech-tree state strings; use live loopback Cloudtop captures (`tools/cloudtop_capture_live_loadout.py`) for populated shop/tech-tree ground truth.

## 3. Evaluation Integrity & Known Dead-Ends (Do NOT Retry)
- **Never** modify or overfit `tools/eval_input_trajectory_parity.py` or `tools/eval_visual_demo_parity.py` to inflate scores.
- **Previously reverted dead-ends:**
  - Widening `.team-status-dock` CSS (regressed `hud_top_right` SSIM).
  - Global terrain `cmLin`/`fogFactor` lift or `liveTodSky` zenith override (regressed Core & Unseen visual parity).
  - Changing demo replay FOV away from `73.74°` (exact Silverback 4:3 Hor+ peak).
  - Applying landing-tick leap friction (`world.js:10901`) or removing `wasSlidingSteep` in steep-slope `Phys_ClipVelocity` or 2-plane wall-slope crease damping in `nav.js` (all regressed `heldout_beast_predator` / `heldout_beast_stalker`).
  - Changing `beast_summoner.maxStaminaMs` away from `0` (locked by `test_unit_35` and `test_unit_74`).
  - Changing `coilrifle` RMB zoom FOV away from `32°` (locked by existing sniper FOV test).
  - Changing `body.demo-replay-mode` `#loadout-modal` styling without scoping live-play overrides (regresses `foxey_loadout`).
