# Savage DRX — macOS Standalone Client (Silverback-Style WebGL2 Source Port)

A standalone, zero-dependency **Real-Time Strategy Shooter (RTSS)** modeled after S2 Games' *Savage: The Battle for Newerth* (v2.0e), *Savage XR*, and *Savage DRX*—built natively for macOS Apple Silicon with a 4-pass **WebGL2** engine, procedural **256x256 PBR Albedo + Tangent Normal Texture Arrays**, **Client-Side Silverback `.s2z` / `SMDL` `.model` / `.tga` Asset Importer**, **2048x2048 PCF Shadows**, **HDR Bloom + ACES Tone Mapping**, **WebAudio**, and a hardened `127.0.0.1` Python launcher.

## Quick Start on macOS

### Option 1: Double-Click in Finder
Double-click `run_savage_drx.command` in Finder. It stops any stale server process, starts the local `127.0.0.1` server, and opens the game in your browser.

### Option 2: Run from Terminal
```zsh
cd /Users/xrasschaert/.gemini/antigravity/scratch/savage-drx
./run.sh
```

## Loading Official Savage / XR / DRX `.s2z` Assets (OpenMW / ioquake3 Style)

In S2 Games' Silverback Engine, 3D models (`SMDL` `.model`), animations (`.clip`), and textures (`.tga`) are stored in external `.s2z` (ZIP) archives rather than inside the compiled executable binary.
- **Out of the box**: The game runs immediately with dark-medieval Newerth HD procedural 3D rigs, 3-hit glowing melee blade trails, pine/oak forests, river ford bridges, dirt battle-roads, and flaming war braziers.
- **With local game files**: Click **"Load Official .s2z / .model"** on the Main Menu to parse `.s2z`, `.model` (`SMDL`), or `.tga` files from your own local *Savage XR* or *Savage DRX* installation directly in browser memory (zero server upload).

## Authentic Savage XR / DRX Controls & Gameplay

- **Keyboard & Mouse (QWERTY `WASD`, AZERTY `ZQSD`, & Arrow Keys)**:
  - Works seamlessly **both with Pointer Lock AND without Pointer Lock** (free mouse hover/drag aiming + viewport edge-turn + `ArrowLeft`/`ArrowRight` smooth camera turn).
- **Authentic Slot Order**:
  - **`[1]` 3rd-Person Melee (Default on Spawn!)**: Close over-the-shoulder *Savage DRX* action camera with 3-hit combo cleave and glowing 3D crescent blade trails. **`[RMB]`** holds **Legion Shield Guard Block** or triggers **Beast Pounce Leap**; **`[F]`** fires **Interrupt Strike** (stuns blockers for 1.85s!).
  - **`[2]` 1st-Person Ranged**: FPS camera with detailed 3D crossbow/gauntlet or Beast claw viewmodels and **`[RMB]`** optical scope zoom (`32°` sniper zoom on *Coilrifle*).
  - **`[3]` Build / Medkit** & **`[4]` Demo Charge (1,150 siege damage) / Relocater**.
- **Classic Savage HUD Layout**: Top-Right Radar Minimap, Top-Left Commander/Kill Feed, and a compact Gothic Dark-Iron & Bronze Bottom-Center Inventory & Vitals Bar.
- **Seamless RTS Commander (`[C]` Key)**: Harvest Gold & Redstone, construct 6 tech structures (`[1–6]`), research Tier I–III upgrades, and cast Commander Tactical Powers.

## Running Automated Security & Headless Simulation Tests
```zsh
/usr/bin/python3 tests/test_server_and_sim.py
```
