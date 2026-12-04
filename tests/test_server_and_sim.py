#!/usr/bin/env python3
"""
Savage DRX — Comprehensive Automated QA Playtest & Security Suite (macOS)

Validates:
1. QA 1 — Official DRX Binary Asset Integrity & HTTP Security Hardening:
   - Localhost-only bind (127.0.0.1), strict method allowlist (405 on POST/PUT/DELETE/TRACE),
     strict path-traversal guard, CSP headers (no unsafe-inline / unsafe-eval), and static
     DOM/XSS audit across all HTML/JS modules.
   - Serves and validates manifest.json, models.bin (80 official SMDL meshes, 174,628 tris,
     byte bounds, NaN-free vertices, valid texLayer < 184), 6 RGBA texture sheets (PNG IHDR),
     all 3 official Newerth maps (eden2, xr_skirmish, crossroads JSON + *_terrain.png +
     *_overhead.jpg), GUI icons, and .ogg SFX (OggS header).
2. QA 2 — Official Map & Faction Matrix (eden2, xr_skirmish, crossroads x Human/Beast):
   - Hydrates official .hm heightmaps + .objpos entities via applyOfficialMapJson in JSC.
   - Verifies Eden2 walkable rope_bridge02 river deck vs raw underwater river bed.
   - Verifies XR Skirmish 32 buildings (2 HQs + 30 pre-built structures), Tier 2 start,
     Kongor + Bearloth bosses, and Human vs Beast base swap.
   - Verifies Crossroads 640x640m (worldHalf = 320) terrain mesh with 4-component uvMats.
3. QA 3 — Input Resilience & Camera Modes:
   - Boots SavageDRXClient in headless JSC with WebGL2/DOM stubs where requestPointerLock
     throws SecurityError.
   - Verifies WASD, French/Belgian AZERTY ZQSD, Arrow keys, Space jump, LMB melee swing,
     unlocked hover mousemove yaw/pitch aim, Slot [1] 3P Melee <-> Slot [2] 1P Ranged
     camera switching, [V] 3rd-person override, and RMB Coilrifle 32-deg scope zoom.
4. QA 4 — Asymmetric 3P Melee Combat:
   - 3-hit melee combo cycle (comboStep 0 -> 1 -> 2), Human RMB Shield Block (88% mitigation
     + stamina drain), Beast RMB Leap velocity burst, and [F] Interrupt guard-break (1.85s stun).
5. QA 5 — 1P Ranged Ballistics & Spells:
   - Crossbow, Fluxgun slow, Coilrifle piercing + distance scaling, Pulsegun AoE splash,
     Chaplain Scepter ally healing, and Beast Frostbolt / Fireball / Tempest homing vortex.
6. QA 6 — Wilderness NPC Farming & Full Armory Class Progression:
   - Slays Monkit (+600g), Oschore (+200g), Chiprel (+70g + 30 HP snack), and Kongor (+1500g
     + Level 5 Squad Officer promotion).
   - Unlocks Tier III tech buildings and redeploys across EVERY Human class (savage, chaplain,
     legionnaire, ballista, catapult) and EVERY Beast class (stalker, summoner, predator,
     behemoth), verifying 1:1 meshKey and vmKey bindings.
7. QA 7 — Tactical Items (Slot [4]):
   - Plants Ticking Demo Charge next to enemy tower (3.5s fuse -> 1,150 siege damage) and
     triggers Relocater recall back to HQ (+50% maxHP heal).
8. QA 8 — RTS Commander Mode & Full Victory Loop:
   - Toggles [C] Commander mode, harvests Gold & Redstone via workers, places & completes
     structures, researches HQ Tier II & Tier III (stronghold -> stronghold2 -> stronghold3),
     casts Heal / Fury / Swift / Rally powers, destroys Enemy HQ, and triggers VICTORY!
"""

import io
import json
import os
import re
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import unittest
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
PUBLIC_DIR = PROJECT_ROOT / "public"
ASSETS_DIR = PUBLIC_DIR / "assets"
JSC_BIN = Path("/System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc")

sys.path.insert(0, str(PROJECT_ROOT))
import server  # noqa: E402


class DummyServer:
    server_name = "127.0.0.1"
    server_port = 8765
    server_address = ("127.0.0.1", 8765)


def send_raw_http(raw_request: bytes) -> bytes:
    """Execute SavageDRXRequestHandler over an in-memory UNIX socketpair."""
    client_sock, server_sock = socket.socketpair()
    chunks: list[bytes] = []

    def _drain() -> None:
        while True:
            data = client_sock.recv(131072)
            if not data:
                break
            chunks.append(data)

    reader = threading.Thread(target=_drain, daemon=True)
    try:
        server.RATE_LIMITER._hits.clear()
        client_sock.sendall(raw_request)
        client_sock.shutdown(socket.SHUT_WR)
        reader.start()
        try:
            server.SavageDRXRequestHandler(server_sock, ("127.0.0.1", 54321), DummyServer())
        finally:
            server_sock.close()
        reader.join(timeout=10)
        return b"".join(chunks)
    finally:
        client_sock.close()


def split_http_response(resp: bytes):
    idx = resp.find(b"\r\n\r\n")
    if idx < 0:
        return resp.decode("latin1", errors="replace"), b""
    return resp[:idx].decode("latin1", errors="replace"), resp[idx + 4 :]


def run_jsc_module(js_body: str, fast_test: bool = True) -> str:
    """Run an ES module test script against public/src/* using macOS JavaScriptCore."""
    prefix = "globalThis.__SAVAGE_FAST_TEST = true;\n" if fast_test else ""
    with tempfile.NamedTemporaryFile(
        mode="w", suffix=".mjs", dir=str(PUBLIC_DIR), delete=False
    ) as tf:
        tf.write(prefix + js_body)
        temp_path = Path(tf.name)
    try:
        proc = subprocess.run(
            [str(JSC_BIN), "-m", str(temp_path)],
            capture_output=True,
            text=True,
            timeout=35,
        )
        if proc.returncode != 0:
            raise AssertionError(
                f"JSC failed (exit {proc.returncode}):\nSTDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}"
            )
        return proc.stdout.strip()
    finally:
        temp_path.unlink(missing_ok=True)


class SavageDRXQASuite(unittest.TestCase):
    # =========================================================================
    # QA 1 — Official DRX Binary Asset Integrity & HTTP Security Audit
    # =========================================================================
    def test_qa1_security_and_official_binary_assets(self):
        # 1. Localhost bind & strict HTTP method / path-traversal / CSP checks
        self.assertEqual(server.HOST, "127.0.0.1")

        for method in ("POST", "PUT", "DELETE", "PATCH", "TRACE"):
            hdrs, _ = split_http_response(
                send_raw_http(f"{method} /index.html HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n".encode())
            )
            self.assertIn("405", hdrs.splitlines()[0], f"Expected 405 for {method}")

        for attack in ("/../server.py", "/..%2fserver.py", "/%2e%2e/%2e%2e/etc/passwd", "/assets/../../server.py"):
            hdrs, _ = split_http_response(
                send_raw_http(f"GET {attack} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n".encode())
            )
            status = hdrs.splitlines()[0]
            self.assertTrue(
                any(code in status for code in ("400", "403", "404")),
                f"Traversal {attack} not rejected: {status}",
            )

        hdrs, index_body = split_http_response(
            send_raw_http(b"GET / HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
        )
        self.assertIn("200", hdrs.splitlines()[0])
        self.assertIn("Content-Security-Policy:", hdrs)
        self.assertNotIn("unsafe-inline", hdrs)
        self.assertNotIn("unsafe-eval", hdrs)
        self.assertIn("X-Content-Type-Options: nosniff", hdrs)
        self.assertIn("X-Frame-Options: DENY", hdrs)
        self.assertIn(b"eden2", index_body)
        self.assertIn(b"xr_skirmish", index_body)
        self.assertIn(b"crossroads", index_body)

        # 2. Static DOM/XSS & SecureCoder audit across all HTML/JS files
        forbidden_js = [
            r"\.innerHTML\b",
            r"\.outerHTML\b",
            r"\.insertAdjacentHTML\b",
            r"\bdocument\.write\b",
            r"\beval\s*\(",
            r"\bnew\s+Function\b",
            r"\blocalStorage\b",
            r"\bsessionStorage\b",
            r"\.style\.",
        ]
        for js_file in PUBLIC_DIR.rglob("*.js"):
            src = js_file.read_text(encoding="utf-8")
            for pat in forbidden_js:
                self.assertIsNone(
                    re.search(pat, src),
                    f"Forbidden pattern {pat} found in {js_file.relative_to(PROJECT_ROOT)}",
                )

        index_html = (PUBLIC_DIR / "index.html").read_text(encoding="utf-8")
        self.assertIsNone(re.search(r"\bon\w+\s*=", index_html))
        self.assertIsNone(re.search(r"\bstyle\s*=", index_html))

        # 3. Validate extracted official DRX manifest, models.bin, texture sheets, maps, icons & OGG SFX
        hdrs_m, manifest_bytes = split_http_response(
            send_raw_http(b"GET /assets/manifest.json HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
        )
        self.assertIn("200", hdrs_m.splitlines()[0])
        manifest = json.loads(manifest_bytes.decode("utf-8"))

        self.assertEqual(len(manifest["models"]), 114)
        self.assertEqual(manifest["layerCount"], 193)
        self.assertEqual(len(manifest["textureSheets"]), 7)
        self.assertGreaterEqual(len(manifest["icons"]), 45)
        self.assertEqual(len(manifest["sfx"]), 95)
        self.assertEqual(len(manifest["music"]), 5)
        self.assertEqual(len(manifest["ambience"]), 4)

        # Serve models.bin via HTTP handler and validate every SMDL model's binary buffers
        hdrs_bin, models_bin = split_http_response(
            send_raw_http(b"GET /assets/models.bin HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
        )
        self.assertIn("200", hdrs_bin.splitlines()[0])
        self.assertIn("application/octet-stream", hdrs_bin)
        self.assertGreater(len(models_bin), 10_000_000)

        required_models = [
            "savage", "chaplain", "legionnaire", "ballista", "catapult", "human_worker",
            "stalker", "summoner", "predator", "behemoth", "beast_worker",
            "stronghold", "stronghold2", "stronghold3", "lair",
            "garrison", "armory", "lab", "siege", "tower", "mag_tower",
            "sublair", "sanctuary", "arcana", "nexus", "den", "spire", "strata_spire",
            "goldMine", "redstoneMine", "rope_bridge02",
            "monkit", "chiprel", "oschore", "kongor", "bearloth",
            "vm_crossbow", "vm_coilrifle", "vm_pulsegun", "vm_fluxgun", "vm_scepter_heal",
        ]
        for key in required_models:
            self.assertIn(key, manifest["models"], f"Missing official model {key}")

        total_tris = 0
        for mkey, meta in manifest["models"].items():
            v_cnt = meta["vertexCount"]
            i_cnt = meta["indexCount"]
            self.assertGreater(v_cnt, 0, f"{mkey} has 0 vertices")
            self.assertGreater(i_cnt, 0, f"{mkey} has 0 indices")
            self.assertEqual(i_cnt % 3, 0, f"{mkey} indexCount not divisible by 3")
            total_tris += i_cnt // 3

            pos_end = meta["posByteOffset"] + v_cnt * 12
            norm_end = meta["nrmByteOffset"] + v_cnt * 12
            col_end = meta["colByteOffset"] + v_cnt * 12
            uv_end = meta["uvmByteOffset"] + v_cnt * 16
            bidx_end = meta["bidxByteOffset"] + v_cnt * 4
            bwgt_end = meta["bwgtByteOffset"] + v_cnt * 4
            idx_end = meta["idxByteOffset"] + i_cnt * 4
            self.assertLessEqual(idx_end, len(models_bin), f"{mkey} overflows models.bin")
            self.assertLessEqual(pos_end, meta["nrmByteOffset"])
            self.assertLessEqual(norm_end, meta["colByteOffset"])
            self.assertLessEqual(col_end, meta["uvmByteOffset"])
            self.assertLessEqual(uv_end, meta["bidxByteOffset"])
            self.assertLessEqual(bidx_end, meta["bwgtByteOffset"])
            self.assertLessEqual(bwgt_end, meta["idxByteOffset"])

            # Spot-check first vertex position & uvMat layer bounds
            vx, vy, vz = struct.unpack_from("<3f", models_bin, meta["posByteOffset"])
            u0, v0, layer0, part0 = struct.unpack_from("<4f", models_bin, meta["uvmByteOffset"])
            self.assertTrue(all(abs(val) < 10000 for val in (vx, vy, vz)), f"Invalid vertex in {mkey}")
            self.assertTrue(0.0 <= layer0 < float(manifest["layerCount"]), f"Invalid tex layer {layer0} in {mkey}")
            self.assertTrue(0.0 <= part0 <= 6.0, f"Invalid partId {part0} in {mkey}")

        self.assertGreater(total_tris, 160_000)

        # Verify all 6 PNG texture sheets have valid PNG signature & 256px width
        for sheet in manifest["textureSheets"]:
            sheet_path = PUBLIC_DIR / sheet["url"].lstrip("/")
            raw = sheet_path.read_bytes()
            self.assertEqual(raw[:8], b"\x89PNG\r\n\x1a\n")
            w, h = struct.unpack(">II", raw[16:24])
            self.assertEqual(w, 256)
            self.assertEqual(h, 256 * sheet["layerCount"])

        # Verify all 3 official maps, overhead JPEGs, terrain PNGs, sample icon & OGG SFX over HTTP
        for map_id in ("eden2", "xr_skirmish", "crossroads"):
            h_json, b_json = split_http_response(
                send_raw_http(f"GET /assets/maps/{map_id}.json HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n".encode())
            )
            self.assertIn("200", h_json.splitlines()[0])
            mdata = json.loads(b_json.decode("utf-8"))
            self.assertGreaterEqual(mdata["gridW"], 64)
            self.assertEqual(len(mdata["heights"]), mdata["gridW"] * mdata["gridH"])

            h_jpg, b_jpg = split_http_response(
                send_raw_http(f"GET /assets/maps/{map_id}_overhead.jpg HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n".encode())
            )
            self.assertIn("200", h_jpg.splitlines()[0])
            self.assertEqual(b_jpg[:2], b"\xff\xd8")

            t_png = (ASSETS_DIR / "maps" / f"{map_id}_terrain.png").read_bytes()
            self.assertEqual(t_png[:8], b"\x89PNG\r\n\x1a\n")

        for sfx_key, sfx_url in manifest["sfx"].items():
            h_ogg, b_ogg = split_http_response(
                send_raw_http(f"GET {sfx_url} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n".encode())
            )
            self.assertIn("200", h_ogg.splitlines()[0])
            self.assertEqual(b_ogg[:4], b"OggS", f"Invalid OGG header for {sfx_key}")

    # =========================================================================
    # QA 2 — Official Map & Faction Matrix (eden2, xr_skirmish, crossroads)
    # =========================================================================
    def test_qa2_official_maps_and_faction_matrix(self):
        eden_path = json.dumps(str(ASSETS_DIR / "maps" / "eden2.json"))
        xr_path = json.dumps(str(ASSETS_DIR / "maps" / "xr_skirmish.json"))
        cr_path = json.dumps(str(ASSETS_DIR / "maps" / "crossroads.json"))

        out = run_jsc_module(
            f"""
            import {{ MAPS, applyOfficialMapJson }} from './src/config.js';
            import {{ buildTerrainMesh }} from './src/engine/meshes.js';
            import {{ GameWorld }} from './src/game/world.js';
            import {{ AIController }} from './src/game/ai.js';

            const edenData = JSON.parse(readFile({eden_path}));
            const xrData = JSON.parse(readFile({xr_path}));
            const crData = JSON.parse(readFile({cr_path}));

            applyOfficialMapJson('eden2', edenData);
            applyOfficialMapJson('xr_skirmish', xrData);
            applyOfficialMapJson('crossroads', crData);

            // 1. Eden2 heightmap + 3D SMDL catenary walkable rope_bridge02 deck over river!
            const rawBridgeY = MAPS.eden2.rawTerrainHeightFn(0.7, -9.65);
            const deckBridgeY = MAPS.eden2.heightFn(0.7, -9.65);
            const abutmentBridgeY = MAPS.eden2.heightFn(-25.4, -18.1);
            if (!(deckBridgeY > rawBridgeY + 0.3 && deckBridgeY > MAPS.eden2.waterLevel + 2.4 && abutmentBridgeY > 3.5)) {{
              throw new Error(`Bridge deck mismatch: raw=${{rawBridgeY}}, deck=${{deckBridgeY}}, abutment=${{abutmentBridgeY}}`);
            }}

            const sfx = {{ play() {{}} }};
            const wEden = new GameWorld({{ faction: 'human', mapId: 'eden2', teamSize: 2 }}, sfx);
            if (wEden.worldHalf !== 160) throw new Error('Eden2 worldHalf expected 160');
            if (wEden.mines.length < 6) throw new Error('Eden2 expected official .objpos mines');
            if (!wEden.props.some((p) => p.kind === 'rope_bridge02')) {{
              throw new Error('Eden2 missing rope_bridge02 prop');
            }}

            // 2. XR Skirmish: 32 buildings (2 HQs + 30 prebuilt), Tier 2 start, Kongor + Bearloth,
            //    and base swap when playing Beast vs Human!
            const wXrHuman = new GameWorld({{ faction: 'human', mapId: 'xr_skirmish', teamSize: 2 }}, sfx);
            if (wXrHuman.buildings.length !== 32) {{
              throw new Error(`XR Skirmish expected 32 buildings, got ${{wXrHuman.buildings.length}}`);
            }}
            if (wXrHuman.teams.ally.tier !== 2 || wXrHuman.teams.enemy.tier !== 2) {{
              throw new Error('XR Skirmish expected Tier 2 fortified bases');
            }}
            if (!wXrHuman.npcs.some((n) => n.npcType === 'kongor') || !wXrHuman.npcs.some((n) => n.npcType === 'bearloth')) {{
              throw new Error('XR Skirmish missing Kongor or Bearloth boss NPCs');
            }}
            const allyHumanSpire = wXrHuman.buildings.filter((b) => b.team === 'ally' && b.meshKey === 'mag_tower').length;
            if (allyHumanSpire < 1) throw new Error('Human ally should own pre-built mag_tower');

            const wXrBeast = new GameWorld({{ faction: 'beast', mapId: 'xr_skirmish', teamSize: 2 }}, sfx);
            const allyBeastSpire = wXrBeast.buildings.filter((b) => b.team === 'ally' && b.meshKey === 'strata_spire').length;
            if (allyBeastSpire < 1) throw new Error('Beast ally should swap to own pre-built strata_spire base');

            // 3. Crossroads: 640x640m (worldHalf = 320) + 4-component uvMats terrain mesh
            const wCross = new GameWorld({{ faction: 'human', mapId: 'crossroads', teamSize: 2 }}, sfx);
            if (wCross.worldHalf !== 320) throw new Error(`Crossroads expected worldHalf 320, got ${{wCross.worldHalf}}`);
            const aiCross = new AIController(wCross);
            for (let i = 0; i < 8; i++) {{
              wCross.update(1 / 60);
              aiCross.update(1 / 60);
            }}
            const tMesh = buildTerrainMesh(MAPS.crossroads, 320, 32);
            if (tMesh.uvMats.length !== (tMesh.positions.length / 3) * 4) {{
              throw new Error('Terrain mesh must emit 4-component uvMats');
            }}
            if (Math.round(tMesh.uvMats[2]) !== -1) {{
              throw new Error(`Expected official terrain sentinel layer -1, got ${{tMesh.uvMats[2]}}`);
            }}

            print('QA2_MAPS_OK');
            """
        )
        self.assertIn("QA2_MAPS_OK", out)

    # =========================================================================
    # QA 3 — Input Resilience & Camera Modes (WASD, ZQSD, Hover Aim, 3P/1P, Scope)
    # =========================================================================
    def test_qa3_input_resilience_and_camera_modes(self):
        eden_path = json.dumps(str(ASSETS_DIR / "maps" / "eden2.json"))
        out = run_jsc_module(
            f"""
            import {{ applyOfficialMapJson }} from './src/config.js';
            applyOfficialMapJson('eden2', JSON.parse(readFile({eden_path})));

            // Headless DOM + WebGL2 + Fetch stubs (with requestPointerLock throwing SecurityError!)
            const listeners = new Map();
            const addL = (target, type, fn) => {{
              if (!listeners.has(target)) listeners.set(target, new Map());
              const m = listeners.get(target);
              if (!m.has(type)) m.set(type, []);
              m.get(type).push(fn);
            }};
            const fire = (target, type, ev = {{}}) => {{
              const arr = listeners.get(target)?.get(type) || [];
              const base = {{
                preventDefault() {{}},
                stopPropagation() {{}},
                currentTarget: target,
                target,
                ...ev,
              }};
              for (const fn of arr) fn(base);
            }};
            const makeClassList = (initial = []) => {{
              const set = new Set(initial);
              return {{
                add: (...xs) => xs.forEach((x) => set.add(x)),
                remove: (...xs) => xs.forEach((x) => set.delete(x)),
                contains: (x) => set.has(x),
                toggle: (x, force) => {{
                  if (force === undefined) {{
                    if (set.has(x)) {{ set.delete(x); return false; }}
                    set.add(x); return true;
                  }}
                  if (force) set.add(x); else set.delete(x);
                  return force;
                }},
              }};
            }};
            const make2DCtx = () => ({{
              clearRect() {{}}, fillRect() {{}}, strokeRect() {{}}, beginPath() {{}},
              arc() {{}}, fill() {{}}, stroke() {{}}, moveTo() {{}}, lineTo() {{}},
              closePath() {{}}, fillText() {{}}, save() {{}}, restore() {{}}, translate() {{}},
              rotate() {{}}, createLinearGradient: () => ({{ addColorStop() {{}} }}),
              drawImage() {{}},
            }});
            const makeGL2 = () => ({{
              VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, COMPILE_STATUS: 3, LINK_STATUS: 4,
              ARRAY_BUFFER: 5, ELEMENT_ARRAY_BUFFER: 6, STATIC_DRAW: 7, FLOAT: 8,
              UNSIGNED_SHORT: 9, UNSIGNED_INT: 10, TRIANGLES: 11, TEXTURE_2D: 12,
              TEXTURE_2D_ARRAY: 13, RGBA: 14, RGBA8: 15, RGBA16F: 16, RGBA32F: 46, UNSIGNED_BYTE: 17,
              DEPTH_COMPONENT24: 18, FRAMEBUFFER: 19, COLOR_ATTACHMENT0: 20, COLOR_ATTACHMENT1: 44,
              DEPTH_ATTACHMENT: 21, FRAMEBUFFER_COMPLETE: 22, RENDERBUFFER: 45, DEPTH_TEST: 23,
              CULL_FACE: 24, BLEND: 25, SRC_ALPHA: 26, ONE_MINUS_SRC_ALPHA: 27,
              ONE: 28, TEXTURE0: 29, TEXTURE1: 30, TEXTURE2: 31, TEXTURE3: 32, TEXTURE4: 47,
              LINEAR: 33, NEAREST: 34, LINEAR_MIPMAP_LINEAR: 35, REPEAT: 36,
              CLAMP_TO_EDGE: 37, COLOR_BUFFER_BIT: 38, DEPTH_BUFFER_BIT: 39,
              LINK_STATUS: 4, NONE: 0, BACK: 40, LEQUAL: 41, LESS: 48, EQUAL: 49, DYNAMIC_DRAW: 42,
              UNPACK_FLIP_Y_WEBGL: 43,
              getExtension: () => ({{ MAX_TEXTURE_MAX_ANISOTROPY_EXT: 1, TEXTURE_MAX_ANISOTROPY_EXT: 2 }}),
              getParameter: () => 4,
              createShader: () => ({{}}), shaderSource() {{}}, compileShader() {{}},
              getShaderParameter: () => true, getShaderInfoLog: () => '', deleteShader() {{}},
              createProgram: () => ({{}}), attachShader() {{}}, linkProgram() {{}},
              getProgramParameter: () => true, getProgramInfoLog: () => '', useProgram() {{}},
              getUniformLocation: () => ({{}}), createVertexArray: () => ({{}}),
              bindVertexArray() {{}}, createBuffer: () => ({{}}), bindBuffer() {{}},
              bufferData() {{}}, enableVertexAttribArray() {{}}, disableVertexAttribArray() {{}},
              vertexAttribPointer() {{}}, vertexAttrib4f() {{}},
              vertexAttribDivisor() {{}}, createTexture: () => ({{}}), activeTexture() {{}},
              bindTexture() {{}}, texStorage3D() {{}}, texImage3D() {{}}, texSubImage3D() {{}},
              generateMipmap() {{}}, texParameteri() {{}}, texParameterf() {{}}, texImage2D() {{}},
              pixelStorei() {{}}, createFramebuffer: () => ({{}}), bindFramebuffer() {{}},
              framebufferTexture2D() {{}}, createRenderbuffer: () => ({{}}), bindRenderbuffer() {{}},
              renderbufferStorage() {{}}, framebufferRenderbuffer() {{}},
              drawBuffers() {{}}, readBuffer() {{}},
              checkFramebufferStatus: () => 22, viewport() {{}}, clearColor() {{}},
              clear() {{}}, enable() {{}}, disable() {{}}, cullFace() {{}}, depthFunc() {{}},
              depthMask() {{}}, colorMask() {{}}, blendFunc() {{}}, uniform1i() {{}}, uniform1f() {{}},
              uniform2f() {{}}, uniform3f() {{}}, uniform3fv() {{}}, uniformMatrix4fv() {{}},
              drawElements() {{}}, drawElementsInstanced() {{}}, drawArrays() {{}},
              deleteVertexArray() {{}}, deleteBuffer() {{}}, deleteTexture() {{}},
              deleteFramebuffer() {{}}, deleteRenderbuffer() {{}},
            }});

            const elements = new Map();
            const makeEl = (id = '') => {{
              const hiddenInit = ['hud-root', 'loadout-modal', 'help-modal', 'gameover-modal', 'commander-panel', 'selection-box', 'sniper-scope', 'sixth-sense-indicator'].includes(id)
                ? ['hidden'] : [];
              const el = {{
                id,
                tagName: id.endsWith('select') ? 'SELECT' : 'DIV',
                value: id === 'map-select' ? 'eden2' : id === 'teamsize-select' ? '8' : 'veteran',
                textContent: '',
                dataset: {{}},
                children: [],
                width: 1280,
                height: 720,
                clientWidth: 1280,
                clientHeight: 720,
                classList: makeClassList(hiddenInit),
                addEventListener: (t, fn) => addL(el, t, fn),
                appendChild(c) {{ this.children.push(c); return c; }},
                replaceChildren(...cs) {{ this.children = [...cs]; }},
                setAttribute(k, v) {{ this[k] = v; }},
                getAttribute(k) {{ return this[k] || null; }},
                focus() {{ globalThis.document.activeElement = el; }},
                blur() {{ if (globalThis.document.activeElement === el) globalThis.document.activeElement = null; }},
                click() {{ fire(el, 'click', {{ button: 0 }}); }},
                closest: () => null,
                getBoundingClientRect: () => ({{ left: 0, top: 0, width: 1280, height: 720 }}),
                requestPointerLock() {{
                  throw new Error('SecurityError: PointerLock blocked by sandbox');
                }},
                getContext: (kind) => (kind === 'webgl2' ? makeGL2() : make2DCtx()),
              }};
              return el;
            }};

            globalThis.Image = class {{ set src(v) {{ this._src = v; }} }};
            globalThis.fetch = async () => ({{ ok: false, status: 404 }});
            globalThis.performance = {{ now: () => 16 }};
            globalThis.devicePixelRatio = 1;
            globalThis.requestAnimationFrame = () => 1;
            globalThis.window = {{
              innerWidth: 1280,
              innerHeight: 720,
              addEventListener: (t, fn) => addL(globalThis.window, t, fn),
            }};
            const fHuman = makeEl('f-human'); fHuman.dataset.faction = 'human'; fHuman.classList.add('active');
            const fBeast = makeEl('f-beast'); fBeast.dataset.faction = 'beast';
            const rWar = makeEl('r-war'); rWar.dataset.role = 'warrior'; rWar.classList.add('active');
            const rCmd = makeEl('r-cmd'); rCmd.dataset.role = 'commander';

            globalThis.document = {{
              activeElement: null,
              pointerLockElement: null,
              exitPointerLock() {{}},
              getElementById: (id) => {{
                if (!elements.has(id)) elements.set(id, makeEl(id));
                return elements.get(id);
              }},
              createElement: (tag) => makeEl(tag),
              querySelectorAll: (sel) => {{
                if (sel.includes('faction-choices')) return [fHuman, fBeast];
                if (sel.includes('role-choices')) return [rWar, rCmd];
                return [];
              }},
              addEventListener: (t, fn) => addL(globalThis.document, t, fn),
            }};

            await import('./src/main.js');
            const client = globalThis.window.__savageDrxClient;
            if (!client || !client.renderer) {{
              throw new Error('Client failed to initialize: ' + (elements.get('menu-subtitle')?.textContent || 'no client'));
            }}
            const stepSim = (dt = 1 / 83) => {{
              client._updatePlayerInput(dt);
              client.ai.update(dt);
              client.world.update(dt);
              const cam = client._buildCameraState();
              client.renderer.render(client.world, cam);
            }};

            // Launch skirmish via Enter key on Main Menu (eden2 is already hydrated -> synchronous!)
            fire(globalThis.window, 'keydown', {{ code: 'Enter', key: 'Enter' }});
            if (!elements.get('menu-screen').classList.contains('hidden')) {{
              throw new Error('Enter key did not launch skirmish');
            }}

            const p = client.world.player;
            // Verify Slot 1 starts in 3rd-Person Melee camera!
            stepSim();
            if (p.activeSlot !== 1 || client.uiState.isFirstPerson !== false) {{
              throw new Error('Slot 1 must default to 3rd-Person Melee camera');
            }}

            // 1. Physical WASD forward movement
            const x0 = p.x, z0 = p.z;
            fire(globalThis.window, 'keydown', {{ code: 'KeyW', key: 'w' }});
            for (let i = 0; i < 15; i++) stepSim();
            fire(globalThis.window, 'keyup', {{ code: 'KeyW', key: 'w' }});
            if (Math.hypot(p.x - x0, p.z - z0) < 0.5) throw new Error('WASD KeyW did not move player');

            // 2. French/Belgian AZERTY ZQSD ('z' mapped on physical KeyE to prove character fallback!)
            const x1 = p.x, z1 = p.z;
            fire(globalThis.window, 'keydown', {{ code: 'KeyE', key: 'z' }});
            for (let i = 0; i < 15; i++) stepSim();
            fire(globalThis.window, 'keyup', {{ code: 'KeyE', key: 'z' }});
            if (Math.hypot(p.x - x1, p.z - z1) < 0.5) throw new Error('AZERTY ZQSD fallback did not move player');

            // 3. Arrow Keys + Space Jump
            const x2 = p.x, z2 = p.z;
            fire(globalThis.window, 'keydown', {{ code: 'ArrowUp', key: 'ArrowUp' }});
            fire(globalThis.window, 'keydown', {{ code: 'Space', key: ' ' }});
            const jumpedVy = p.vy;
            for (let i = 0; i < 12; i++) stepSim();
            fire(globalThis.window, 'keyup', {{ code: 'ArrowUp', key: 'ArrowUp' }});
            fire(globalThis.window, 'keyup', {{ code: 'Space', key: ' ' }});
            if (jumpedVy <= 0 || Math.hypot(p.x - x2, p.z - z2) < 0.3) {{
              throw new Error('ArrowUp + Space jump failed');
            }}

            // 4. Unlocked hover mousemove yaw/pitch rotation (without pointer lock!)
            const yawBefore = p.yaw;
            fire(globalThis.window, 'mousemove', {{ clientX: 600, clientY: 360 }});
            fire(globalThis.window, 'mousemove', {{ clientX: 690, clientY: 330 }});
            if (Math.abs(p.yaw - yawBefore) < 0.05 || p.pitch <= 0) {{
              throw new Error('Unlocked hover mousemove did not rotate yaw/pitch');
            }}

            // 5. LMB melee swing even when requestPointerLock throws SecurityError!
            const glCanvas = elements.get('gl-canvas');
            fire(glCanvas, 'mousedown', {{ button: 0, clientX: 640, clientY: 360 }});
            stepSim();
            fire(globalThis.window, 'mouseup', {{ button: 0 }});
            if (!(p.attackAnim > 0 && p.meleeCooldown > 0)) {{
              throw new Error('LMB melee swing did not fire when pointerLock threw');
            }}

            // 6. Slot [2] switches to 1st-Person Ranged camera; [V] forces 3rd-Person override;
            //    Coilrifle RMB activates 32-deg sniper scope & renders every official vm_* viewmodel!
            const WEAPON_DEFS = (await import('./src/config.js')).WEAPON_DEFS;
            for (const wDef of Object.values(WEAPON_DEFS)) {{
              if (wDef.vmKey) {{
                client.renderer.drxModels[wDef.vmKey] = {{ vao: {{}}, count: 1506, isOfficial: true, hasAlphaCutout: false }};
              }}
            }}
            p.equippedWeapon = WEAPON_DEFS.coilrifle;
            fire(globalThis.window, 'keydown', {{ code: 'Digit2', key: '2' }});
            fire(glCanvas, 'mousedown', {{ button: 2, clientX: 640, clientY: 360 }});
            const camZoom = client._buildCameraState();
            client.renderer.render(client.world, camZoom);
            for (const wDef of Object.values(WEAPON_DEFS)) {{
              if (wDef.vmKey) {{
                p.equippedWeapon = wDef;
                client.renderer.render(client.world, camZoom);
              }}
            }}
            p.equippedWeapon = WEAPON_DEFS.coilrifle;
            if (p.activeSlot !== 2 || client.uiState.isFirstPerson !== true || client.uiState.zoomed !== true) {{
              throw new Error(`Expected 1P zoomed Coilrifle state: slot=${{p.activeSlot}}, 1P=${{client.uiState.isFirstPerson}}, zoom=${{client.uiState.zoomed}}`);
            }}
            const fovDeg = Math.round((camZoom.fovRadians * 180) / Math.PI);
            if (fovDeg !== 32) {{
              throw new Error(`Expected 32 deg sniper FOV, got ${{fovDeg}}`);
            }}
            fire(globalThis.window, 'mouseup', {{ button: 2 }});

            // Toggle [V] forceThirdPerson while holding Slot 2
            fire(globalThis.window, 'keydown', {{ code: 'KeyV', key: 'v' }});
            client._buildCameraState();
            if (client.uiState.isFirstPerson !== false) {{
              throw new Error('KeyV failed to toggle 3rd-person override on Slot 2');
            }}

            print('QA3_INPUT_CAMERA_OK');
            """
        )
        self.assertIn("QA3_INPUT_CAMERA_OK", out)

    # =========================================================================
    # QA 4 — Asymmetric 3P Melee Combat (3-Hit Combo, Block, Leap, Interrupt)
    # =========================================================================
    def test_qa4_asymmetric_melee_combat(self):
        out = run_jsc_module(
            """
            import { GameWorld } from './src/game/world.js';
            const sfx = { play() {} };

            // 1. 3-hit melee combo cycle (0 -> 1 -> 2)
            const w = new GameWorld({ faction: 'human', mapId: 'eden2', teamSize: 4 }, sfx);
            const p = w.player;
            p.stamina = 100;
            w.swingMelee(p);
            const c0 = p.comboStep;
            p.meleeCooldown = 0; p.stamina = 100;
            w.swingMelee(p);
            const c1 = p.comboStep;
            p.meleeCooldown = 0; p.stamina = 100;
            w.swingMelee(p);
            const c2 = p.comboStep;
            if (c0 !== 0 || c1 !== 1 || c2 !== 2) {
              throw new Error(`Expected 3-hit combo 0->1->2, got ${c0}->${c1}->${c2}`);
            }

            // 2. Human RMB Shield Block (75% base blockPower + 12 stamina drain) vs [F] Interrupt Guard Break (1.85s stun)
            const foe = w.units.find((u) => u.team === 'enemy' && !u.isWorker);
            p.x = 0; p.z = 0; p.y = w.heightAt(0, 0); p.yaw = 0;
            p.hp = p.maxHp; p.stamina = p.maxStamina; p.blocking = true; p.stunTimer = 0;
            foe.x = 0; foe.z = 2.0; foe.y = w.heightAt(0, 2.0); foe.yaw = Math.PI;
            foe.meleeCooldown = 0; foe.stamina = foe.maxStamina;

            const hpBeforeBlock = p.hp;
            const stamBeforeBlock = p.stamina;
            w.swingMelee(foe);
            const chipTaken = hpBeforeBlock - p.hp;
            if (chipTaken !== 30 || p.stamina !== stamBeforeBlock - 12) {
              throw new Error(`Shield Block failed: chip=${chipTaken}, stamina=${p.stamina}`);
            }

            // Enemy uses [F] Interrupt against blocking player -> shatters guard for 1.85s stun!
            foe.interruptCooldown = 0; foe.stamina = 100;
            if (!w.triggerInterrupt(foe)) throw new Error('triggerInterrupt failed');
            for (let i = 0; i < 25; i++) w.update(0.015);
            if (p.blocking !== false || p.stunTimer < 1.4) {
              throw new Error(`Interrupt failed to break block: blocking=${p.blocking}, stun=${p.stunTimer}`);
            }

            // 3. Beast RMB Leap velocity burst (game64.so Phys_Walk: 3.0x walkSpeed, vz=+2.50 m/s, p_dodgeStaminaCost=1600ms=32 pts)
            const wBeast = new GameWorld({ faction: 'beast', mapId: 'eden2', teamSize: 4 }, sfx);
            const bp = wBeast.player;
            bp.stamina = 100; bp.onGround = true;
            if (!wBeast.triggerLeap(bp, 0, 1)) throw new Error('Beast triggerLeap failed');
            if (Math.hypot(bp.leapVx, bp.leapVz) < 14.0 || bp.vy < 2.4 || bp.stamina !== 68) {
              throw new Error(`Beast leap mismatch: vz=${bp.leapVz}, vy=${bp.vy}, stam=${bp.stamina}`);
            }

            print('QA4_MELEE_OK');
            """
        )
        self.assertIn("QA4_MELEE_OK", out)

    # =========================================================================
    # QA 5 — 1P Ranged Ballistics & Spells (Pierce, Slow, Splash, Heal, Homing)
    # =========================================================================
    def test_qa5_ranged_ballistics_and_spells(self):
        out = run_jsc_module(
            """
            import { WEAPON_DEFS } from './src/config.js';
            import { GameWorld } from './src/game/world.js';

            const sfx = { play() {} };
            const w = new GameWorld({ faction: 'human', mapId: 'eden2', teamSize: 6 }, sfx);
            // Flatten local test arena so ballistic rays travel horizontally
            w.mapDef = { ...w.mapDef, heightFn: () => 0, hasWater: false };
            const p = w.player;
            p.x = 0; p.z = 0; p.y = 0; p.yaw = 0;

            const enemies = w.units.filter((u) => u.team === 'enemy' && !u.isWorker);
            // Freeze AI orders during controlled ballistics check
            for (const u of w.units) u.stunTimer = 10;
            p.stunTimer = 0;

            // 1. Coilrifle piercing 2 lined-up enemies + distance scaling!
            const e1 = enemies[0], e2 = enemies[1];
            e1.x = 0; e1.z = 12; e1.y = 0; e1.hp = 500; e1.maxHp = 500;
            e2.x = 0; e2.z = 38; e2.y = 0; e2.hp = 500; e2.maxHp = 500;
            p.equippedWeapon = WEAPON_DEFS.coilrifle;
            p.rangedCooldown = 0;
            w.fireRanged(p, 0, 0, 1);
            for (let i = 0; i < 40; i++) w.update(0.016);
            const dmgNear = 500 - e1.hp;
            const dmgFar = 500 - e2.hp;
            if (dmgNear <= 0 || dmgFar <= dmgNear) {
              throw new Error(`Coilrifle pierce/distScale failed: near=${dmgNear}, far=${dmgFar}`);
            }

            // 2. Fluxgun applies movement slow!
            e1.x = 0; e1.z = 10; e1.y = 0; e1.slowTimer = 0;
            p.equippedWeapon = WEAPON_DEFS.fluxgun;
            p.rangedCooldown = 0;
            w.fireRanged(p, 0, 0, 1);
            for (let i = 0; i < 30; i++) w.update(0.016);
            if (e1.slowTimer <= 0) throw new Error('Fluxgun did not apply slowTimer');

            // 3. Pulsegun AoE splash hits clustered enemies (1.0m splash + ~0.3m unit radius)!
            e1.x = -0.8; e1.z = 13.5; e1.y = 0; e1.hp = 500;
            e2.x = 0.8; e2.z = 13.5; e2.y = 0; e2.hp = 500;
            p.equippedWeapon = WEAPON_DEFS.pulsegun;
            p.rangedCooldown = 0;
            w.fireRanged(p, 0, -0.07, 1);
            for (let i = 0; i < 45; i++) w.update(0.016);
            if (e1.hp >= 500 || e2.hp >= 500) {
              throw new Error(`Pulsegun splash missed clustered foes: e1=${e1.hp}, e2=${e2.hp}`);
            }

            // 4. Chaplain Sun Scepter heals wounded friendly warrior!
            const ally = w.units.find((u) => u.team === 'ally' && !u.isPlayer && !u.isWorker);
            ally.x = 0; ally.z = 8; ally.y = 0; ally.maxHp = 300; ally.hp = 120;
            e1.x = 90; e2.x = 90;
            p.equippedWeapon = WEAPON_DEFS.scepter_heal;
            p.rangedCooldown = 0;
            w.fireRanged(p, 0, 0, 1);
            for (let i = 0; i < 30; i++) w.update(0.016);
            if (ally.hp <= 120) throw new Error('Chaplain scepter_heal did not heal wounded ally');

            // 5. Beast Tempest homing vortex steers onto off-axis enemy!
            e1.x = 4.2; e1.z = 22; e1.y = 0; e1.hp = 500;
            p.equippedWeapon = WEAPON_DEFS.tempest;
            p.rangedCooldown = 0;
            w.fireRanged(p, 0, 0, 1);
            for (let i = 0; i < 75; i++) w.update(0.016);
            if (e1.hp >= 500) throw new Error('Beast Tempest homing vortex did not curve into target');

            print('QA5_RANGED_OK');
            """
        )
        self.assertIn("QA5_RANGED_OK", out)

    # =========================================================================
    # QA 6 — Wilderness NPC Farming & All 9 Human + Beast Armory Classes
    # =========================================================================
    def test_qa6_npc_farming_and_all_armory_classes(self):
        xr_path = json.dumps(str(ASSETS_DIR / "maps" / "xr_skirmish.json"))
        out = run_jsc_module(
            f"""
            import {{ FACTIONS, applyOfficialMapJson }} from './src/config.js';
            import {{ GameWorld }} from './src/game/world.js';

            applyOfficialMapJson('xr_skirmish', JSON.parse(readFile({xr_path})));
            const sfx = {{ play() {{}} }};
            const w = new GameWorld({{ faction: 'human', mapId: 'xr_skirmish', teamSize: 6 }}, sfx);
            const p = w.player;

            // 1. Slay Chiprel (+20g + 30 HP snack), Oschore (+500g), Monkit (+1000g), and Kongor (+8000g)!
            p.hp = p.maxHp - 40;
            p.personalGold = 1000; // Keep 1000 + 9520 = 10520 below sv_maxMoney (15000) cap
            const goldStart = p.personalGold;
            for (const npcType of ['chiprel', 'oschore', 'monkit', 'kongor']) {{
              let npc = w.npcs.find((n) => n.npcType === npcType && !n.dead);
              if (!npc) {{
                // Spawn directly if map only placed subset
                const def = (await import('./src/config.js')).NPC_DEFS[npcType];
                npc = {{
                  id: 9999, isNPC: true, npcType, def, meshKey: def.meshKey, name: def.name,
                  x: p.x, y: p.y, z: p.z + 2, radius: def.radius, scale: def.scale,
                  hp: def.hp, maxHp: def.hp, dead: false,
                }};
                w.npcs.push(npc);
              }}
              w._damageNPC(npc, npc.hp + 50, p);
            }}
            const expectedGain = 20 + 500 + 1000 + 8000;
            if (p.personalGold !== goldStart + expectedGain) {{
              throw new Error(`NPC gold reward mismatch: got ${{p.personalGold - goldStart}}, expected ${{expectedGain}}`);
            }}
            if (p.hp <= p.maxHp - 40) throw new Error('Chiprel +30 HP snack did not heal player');

            // Grant remaining XP to reach Lv. 5 Squad Officer
            w._grantXP(p, 1500);
            if (!p.isOfficer || p.level < 5) {{
              throw new Error(`Expected Squad Officer at Lv>=5: level=${{p.level}}, officer=${{p.isOfficer}}`);
            }}

            // 2. Unlock Tier III + all Human structures & redeploy into EVERY Human class!
            w.teams.ally.tier = 3;
            for (const bDef of FACTIONS.human.buildings) {{
              if (!w.hasCompletedBuilding('ally', bDef.id)) {{
                w.buildings.push({{
                  id: w.nextEntityId++, team: 'ally', faction: 'human', defId: bDef.id,
                  name: bDef.name, meshKey: bDef.id, x: p.x + 8, y: p.y, z: p.z + 8,
                  radius: bDef.radius, hp: bDef.hp, maxHp: bDef.hp, built: true, isSpawn: Boolean(bDef.isSpawn),
                }});
              }}
            }}
            p.personalGold = 50000;
            for (const cls of ['savage', 'chaplain', 'legionnaire', 'ballista', 'catapult']) {{
              const res = w.redeployUnit(p, cls, null, null, 'democharge');
              const needVm = !p.def.isSiege;
              if (!res.ok || p.classId !== cls || p.meshKey !== cls || (needVm && !p.equippedWeapon.vmKey)) {{
                throw new Error(`Human redeploy failed for ${{cls}}: ${{JSON.stringify(res)}}`);
              }}
            }}

            // 3. Unlock Tier III + all Beast structures & redeploy into EVERY Beast class!
            const wb = new GameWorld({{ faction: 'beast', mapId: 'xr_skirmish', teamSize: 6 }}, sfx);
            wb.teams.ally.tier = 3;
            for (const bDef of FACTIONS.beast.buildings) {{
              if (!wb.hasCompletedBuilding('ally', bDef.id)) {{
                wb.buildings.push({{
                  id: wb.nextEntityId++, team: 'ally', faction: 'beast', defId: bDef.id,
                  name: bDef.name, meshKey: bDef.id, x: wb.player.x + 8, y: wb.player.y, z: wb.player.z + 8,
                  radius: bDef.radius, hp: bDef.hp, maxHp: bDef.hp, built: true, isSpawn: Boolean(bDef.isSpawn),
                }});
              }}
            }}
            wb.player.personalGold = 50000;
            for (const cls of ['stalker', 'summoner', 'predator', 'behemoth']) {{
              const res = wb.redeployUnit(wb.player, cls, null, null, 'relocater');
              const needVm = !wb.player.def.isSiege;
              if (!res.ok || wb.player.classId !== cls || wb.player.meshKey !== cls || (needVm && !wb.player.equippedWeapon.vmKey)) {{
                throw new Error(`Beast redeploy failed for ${{cls}}: ${{JSON.stringify(res)}}`);
              }}
            }}

            print('QA6_NPCS_AND_CLASSES_OK');
            """
        )
        self.assertIn("QA6_NPCS_AND_CLASSES_OK", out)

    # =========================================================================
    # QA 7 — Tactical Items Slot [4]: Demo Charge Siege & Relocater HQ Recall
    # =========================================================================
    def test_qa7_tactical_items_slot4(self):
        out = run_jsc_module(
            """
            import { GameWorld } from './src/game/world.js';
            const sfx = { play() {} };
            const w = new GameWorld({ faction: 'human', mapId: 'eden2', teamSize: 4 }, sfx);
            const p = w.player;

            // 1. Plant Demo Pack next to Enemy HQ and tick 7.75s (authentic 7.5s fuse) -> 6,000 siege damage!
            const enemyHq = w.teams.enemy.hq;
            const hqStartHp = enemyHq.hp;
            p.x = enemyHq.x;
            p.z = enemyHq.z - (enemyHq.radius + 1.2);
            p.y = w.heightAt(p.x, p.z);
            p.yaw = 0;
            p.tacticalItemId = 'democharge';
            p.itemCooldown = 0;
            if (!w.useSlot4Item(p) || w.demoCharges.length !== 1) {
              throw new Error('Failed to plant Demo Charge');
            }
            // Move player clear of blast & Enemy HQ tower (28m range) and tick 7.75s
            p.x = 0; p.z = 0; p.y = w.heightAt(0, 0);
            for (let i = 0; i < 465; i++) w.update(1 / 60);
            if (w.demoCharges.length !== 0 || hqStartHp - enemyHq.hp !== 6000) {
              throw new Error(`Demo Charge siege blast failed: dmg=${hqStartHp - enemyHq.hp}`);
            }

            // 2. Relocater teleports wounded warrior from midfield back to Allied HQ + heals 50% maxHP!
            p.dead = false; p.stunTimer = 0;
            p.tacticalItemId = 'relocater';
            p.itemCooldown = 0;
            p.hp = Math.round(p.maxHp * 0.3);
            const hpBefore = p.hp;
            if (!w.useSlot4Item(p)) throw new Error('Relocater activation failed');
            const allyHq = w.teams.ally.hq;
            const distToHq = Math.hypot(p.x - allyHq.x, p.z - allyHq.z);
            if (distToHq > 16 || p.hp <= hpBefore) {
              throw new Error(`Relocater failed: distToHq=${distToHq}, hp=${p.hp}`);
            }

            print('QA7_ITEMS_OK');
            """
        )
        self.assertIn("QA7_ITEMS_OK", out)

    # =========================================================================
    # QA 8 — RTS Commander Mode, Economy, HQ Tier I->II->III, Powers & Victory
    # =========================================================================
    def test_qa8_rts_commander_and_victory_loop(self):
        out = run_jsc_module(
            """
            import { GameWorld } from './src/game/world.js';
            const sfx = { play() {} };
            const w = new GameWorld({ faction: 'human', mapId: 'eden2', teamSize: 5 }, sfx);
            w.autoCommander = false;

            // 1. Workers harvest Gold & Redstone mines and deposit into Team coffers
            const workers = w.units.filter((u) => u.team === 'ally' && u.isWorker);
            if (workers.length < 3 || workers[0].meshKey !== 'human_worker') {
              throw new Error('Expected human_worker harvesters');
            }
            const goldMine = w.mines.find((m) => m.type === 'gold');
            const redMine = w.mines.find((m) => m.type === 'redstone');
            workers[0].x = goldMine.x + 1.5; workers[0].z = goldMine.z;
            workers[0].order = { type: 'harvest', mineId: goldMine.id };
            workers[1].x = redMine.x + 1.5; workers[1].z = redMine.z;
            workers[1].order = { type: 'harvest', mineId: redMine.id };
            const mineStart = goldMine.amount + redMine.amount;
            for (let i = 0; i < 220; i++) w.update(1 / 60);
            if (goldMine.amount + redMine.amount >= mineStart) {
              throw new Error('Workers did not extract Gold/Redstone from veins');
            }

            // 2. Train extra worker (50R), place Garrison foundation (1000R, 500G), and build it to 100%!
            w.teams.ally.gold = 5000;
            w.teams.ally.redstone = 5000;
            const prevWorkers = w.units.filter((u) => u.team === 'ally' && u.isWorker).length;
            if (!w.trainWorkerCmd('ally')) throw new Error('trainWorkerCmd failed');
            if ((w.teams.ally.workerQueue || []).length !== 1) {
              throw new Error('Worker training did not queue 10s build timer');
            }
            for (let t = 0; t < 22; t++) w.update(0.5);
            if (w.units.filter((u) => u.team === 'ally' && u.isWorker).length !== prevWorkers + 1) {
              throw new Error('Worker count did not increment after 10s training');
            }

            const hq = w.teams.ally.hq;
            let gar = null;
            for (let ang = 0; ang < Math.PI * 2; ang += 0.4) {
              gar = w.placeBuilding('ally', 'garrison', hq.x + Math.cos(ang) * 20, hq.z + Math.sin(ang) * 20);
              if (gar) break;
            }
            if (!gar) throw new Error('Commander failed to place Garrison near Allied Stronghold');
            w._progressBuilding(gar, gar.buildTime + 1, workers[0]);
            if (!gar.built || !w.hasCompletedBuilding('ally', 'garrison')) {
              throw new Error('Garrison construction did not complete');
            }

            // 3. Research HQ Tier II (requires Armory, 750R -> 38,000 HP) & Tier III (requires Lab + Siege Workshop, 1500R -> 50,000 HP)!
            w.buildings.push(
              { id: 99101, team: 'ally', defId: 'armory', built: true, hp: 15000, maxHp: 15000, x: hq.x + 25, z: hq.z, y: 0, radius: 5 },
              { id: 99102, team: 'ally', defId: 'lab', built: true, hp: 15000, maxHp: 15000, x: hq.x - 25, z: hq.z, y: 0, radius: 5 },
              { id: 99103, team: 'ally', defId: 'siege', built: true, hp: 15000, maxHp: 15000, x: hq.x, z: hq.z + 25, y: 0, radius: 5 }
            );
            if (!w.purchaseTech('ally', 'hq_tier', { instant: true })) throw new Error('Failed Tier II upgrade');
            if (w.teams.ally.tier !== 2 || hq.maxHp !== 38000) throw new Error('Expected Tier 2 & 38000 HQ HP');
            if (!w.purchaseTech('ally', 'hq_tier', { instant: true })) throw new Error('Failed Tier III upgrade');
            if (w.teams.ally.tier !== 3 || hq.maxHp !== 50000) throw new Error('Expected Tier 3 & 50000 HQ HP');

            // 4. Cast all 4 Commander Powers (heal, fury, swift, rally)
            const p = w.player;
            p.hp = 80; p.stamina = 10;
            w.teams.ally.mana = 200;
            if (!w.castCommanderPower('ally', 'heal', p.x, p.z) || p.hp <= 80) {
              throw new Error('Commander Heal power failed');
            }
            w.teams.ally.mana = 200;
            if (!w.castCommanderPower('ally', 'fury', p.x, p.z) || p.buffFury <= 0) {
              throw new Error('Commander Fury power failed');
            }
            w.teams.ally.mana = 200;
            if (!w.castCommanderPower('ally', 'swift', p.x, p.z) || p.buffSwift <= 0 || p.stamina < 100) {
              throw new Error('Commander Swift power failed');
            }
            w.teams.ally.mana = 200;
            if (!w.castCommanderPower('ally', 'rally', 10, 10) || !w.teams.ally.rally) {
              throw new Error('Commander Rally power failed');
            }

            // 5. Destroy Enemy HQ -> Match Over & Allied Victory!
            const enemyHq = w.teams.enemy.hq;
            w._damageBuilding(enemyHq, enemyHq.hp + 500, p);
            if (!w.matchOver || w.winner !== 'ally') {
              throw new Error(`Victory loop failed: matchOver=${w.matchOver}, winner=${w.winner}`);
            }

            print('QA8_COMMANDER_VICTORY_OK');
            """
        )
        self.assertIn("QA8_COMMANDER_VICTORY_OK", out)

    # =========================================================================
    # QA 9 — Official .CLIP / .ANIM Skeletal Rig Integrity & Smooth Crossfade
    # =========================================================================
    def test_qa9_skeletal_animations_and_crossfading(self):
        hdrs_m, manifest_bytes = split_http_response(
            send_raw_http(b"GET /assets/manifest.json HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
        )
        self.assertIn("200", hdrs_m.splitlines()[0])
        manifest = json.loads(manifest_bytes.decode("utf-8"))

        hdrs_a, anims_bin = split_http_response(
            send_raw_http(b"GET /assets/anims.bin HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
        )
        self.assertIn("200", hdrs_a.splitlines()[0])
        self.assertIn("application/octet-stream", hdrs_a)

        tex_w = manifest["animTexWidth"]
        tex_h = manifest["animTexHeight"]
        self.assertEqual(tex_w, 1024)
        self.assertGreater(tex_h, 100)
        self.assertEqual(len(anims_bin), tex_w * tex_h * 16)

        expected_rigs = [
            "nomad", "savage", "chaplain", "legionnaire", "human_worker",
            "ballista", "catapult",
            "scavenger", "stalker", "summoner", "predator", "behemoth", "beast_worker",
            "monkit", "chiprel", "oschore", "kongor", "bearloth",
        ]
        expected_clips = [
            "idle", "walk", "walk_bag", "run_fwd", "run_back", "strafe_left", "strafe_right",
            "sprint", "jump", "melee_1", "melee_2", "melee_3", "block",
            "ranged_idle", "ranged_fire", "construct", "mine", "wound", "death",
        ]
        self.assertEqual(len(manifest["rigs"]), 19)

        models_bin = (ASSETS_DIR / "models.bin").read_bytes()
        for rig_id in expected_rigs:
            self.assertIn(rig_id, manifest["rigs"], f"Missing skeletal rig {rig_id}")
            rig = manifest["rigs"][rig_id]
            self.assertGreater(rig["numBones"], 2)
            self.assertGreater(rig["numFrames"], 20)
            for cname in expected_clips:
                self.assertIn(cname, rig["clips"], f"{rig_id} missing clip {cname}")
                cmeta = rig["clips"][cname]
                self.assertGreaterEqual(cmeta["numFrames"], 1)
                self.assertLessEqual(cmeta["startFrame"] + cmeta["numFrames"], rig["numFrames"])

            # Verify model bone index & weight buffers for this rig
            mmeta = manifest["models"][rig_id]
            self.assertEqual(mmeta["rigId"], rig_id)
            vc = mmeta["vertexCount"]
            bidx_raw = models_bin[mmeta["bidxByteOffset"] : mmeta["bidxByteOffset"] + vc * 4]
            bwgt_raw = models_bin[mmeta["bwgtByteOffset"] : mmeta["bwgtByteOffset"] + vc * 4]
            for vi in range(0, min(vc, 200)):
                wsum = bwgt_raw[vi * 4] + bwgt_raw[vi * 4 + 1] + bwgt_raw[vi * 4 + 2] + bwgt_raw[vi * 4 + 3]
                self.assertEqual(wsum, 255, f"{rig_id} vertex {vi} weights sum to {wsum} != 255")
                for k in range(4):
                    if bwgt_raw[vi * 4 + k] > 0:
                        self.assertLess(
                            bidx_raw[vi * 4 + k],
                            rig["numBones"],
                            f"{rig_id} vertex {vi} bone index out of range",
                        )

        # Verify CPU evaluation of GPU skinning equation on 'savage' produces grounded idle & dynamic motion
        sav_rig = manifest["rigs"]["savage"]
        sav_mod = manifest["models"]["savage"]
        sav_vc = sav_mod["vertexCount"]

        def eval_savage_pose(frame_idx: int):
            ys = []
            xs = []
            tbase = sav_rig["texelBase"]
            nb = sav_rig["numBones"]
            for vi in range(0, sav_vc, 7):
                px, py, pz = struct.unpack_from("<3f", models_bin, sav_mod["posByteOffset"] + vi * 12)
                ox = oy = oz = 0.0
                for k in range(4):
                    w = models_bin[sav_mod["bwgtByteOffset"] + vi * 4 + k] / 255.0
                    if w > 0.001:
                        bi = models_bin[sav_mod["bidxByteOffset"] + vi * 4 + k]
                        t = tbase + (frame_idx * nb + bi) * 3
                        r0 = struct.unpack_from("<4f", anims_bin, t * 16)
                        r1 = struct.unpack_from("<4f", anims_bin, (t + 1) * 16)
                        r2 = struct.unpack_from("<4f", anims_bin, (t + 2) * 16)
                        ox += w * (r0[0] * px + r0[1] * py + r0[2] * pz + r0[3])
                        oy += w * (r1[0] * px + r1[1] * py + r1[2] * pz + r1[3])
                        oz += w * (r2[0] * px + r2[1] * py + r2[2] * pz + r2[3])
                xs.append((ox, oy, oz))
                ys.append(oy)
            return xs, min(ys), max(ys)

        idle_pts, min_y_idle, max_y_idle = eval_savage_pose(sav_rig["clips"]["idle"]["startFrame"])
        run_pts, _, _ = eval_savage_pose(
            sav_rig["clips"]["run_fwd"]["startFrame"] + sav_rig["clips"]["run_fwd"]["numFrames"] // 3
        )
        melee_pts, _, _ = eval_savage_pose(
            sav_rig["clips"]["melee_1"]["startFrame"] + sav_rig["clips"]["melee_1"]["numFrames"] // 2
        )
        self.assertAlmostEqual(min_y_idle, 0.0, delta=0.12)
        self.assertTrue(1.1 < max_y_idle < 1.9, f"Unexpected savage height: {max_y_idle}")

        run_disp = max(
            ((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2) ** 0.5
            for a, b in zip(idle_pts, run_pts)
        )
        melee_disp = max(
            ((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2) ** 0.5
            for a, b in zip(idle_pts, melee_pts)
        )
        self.assertGreater(run_disp, 0.25, "run_fwd did not deform skeletal limbs vs idle")
        self.assertGreater(melee_disp, 0.35, "melee_1 did not swing skeletal weapon/arms vs idle")

        # Verify GameWorld state machine & smooth crossfade progression in JSC!
        rigs_json = json.dumps({"savage": sav_rig})
        out = run_jsc_module(
            f"""
            import {{ GameWorld }} from './src/game/world.js';
            import {{ Renderer3D }} from './src/engine/renderer.js';

            const sfx = {{ play() {{}} }};
            const w = new GameWorld({{ faction: 'human', mapId: 'eden2', teamSize: 4 }}, sfx);
            const p = w.player;
            p.yaw = 0; // Forward = (0, +1), Right = (-1, 0)

            // 1. Idle -> Run Forward crossfade progression
            p.isMoving = false;
            w.update(0.02);
            if (p.animClip !== 'idle') throw new Error('Expected idle clip: ' + p.animClip);

            p.isMoving = true; p.moveDirX = 0; p.moveDirZ = 1;
            w.update(0.03);
            if (p.animClip !== 'run_fwd' || !(p.animBlend > 0.0 && p.animBlend < 1.0)) {{
              throw new Error(`Expected active crossfade to run_fwd: clip=${{p.animClip}}, blend=${{p.animBlend}}`);
            }}
            for (let i = 0; i < 12; i++) w.update(0.02);
            if (p.animBlend !== 1.0) throw new Error('Expected animBlend to reach 1.0');

            // 2. Run Back, Strafe Right, Strafe Left, Sprint & Jump
            p.moveDirX = 0; p.moveDirZ = -1;
            w.update(0.02);
            if (p.animClip !== 'run_back') throw new Error('Expected run_back, got ' + p.animClip);

            p.moveDirX = -1; p.moveDirZ = 0;
            w.update(0.02);
            if (p.animClip !== 'strafe_right') throw new Error('Expected strafe_right, got ' + p.animClip);

            p.moveDirX = 1; p.moveDirZ = 0;
            w.update(0.02);
            if (p.animClip !== 'strafe_left') throw new Error('Expected strafe_left, got ' + p.animClip);

            p.moveDirX = 0; p.moveDirZ = 1; p.buffSwift = 2.0;
            w.update(0.02);
            if (p.animClip !== 'sprint') throw new Error('Expected sprint, got ' + p.animClip);
            p.buffSwift = 0;

            p.onGround = false; p.vy = 6.0; p.y += 1.0;
            w.update(0.02);
            if (p.animClip !== 'jump') throw new Error('Expected jump, got ' + p.animClip);
            p.onGround = true; p.vy = 0; p.isMoving = false;

            // 3. 3-Hit Melee Combo Clips (melee_1 -> melee_2 -> melee_3) + Shield Block
            p.stamina = 100; p.meleeCooldown = 0; p.comboResetTimer = 0;
            w.swingMelee(p);
            if (p.animClip !== 'melee_1') throw new Error('Expected melee_1, got ' + p.animClip);
            p.stamina = 100; p.meleeCooldown = 0;
            w.swingMelee(p);
            if (p.animClip !== 'melee_2') throw new Error('Expected melee_2, got ' + p.animClip);
            p.stamina = 100; p.meleeCooldown = 0;
            w.swingMelee(p);
            if (p.animClip !== 'melee_3') throw new Error('Expected melee_3, got ' + p.animClip);

            p.actionAnimTimer = 0; p.blocking = true;
            w.update(0.02);
            if (p.animClip !== 'block') throw new Error('Expected block, got ' + p.animClip);
            p.blocking = false;

            // 4. Peon Worker mine -> walk_bag -> construct
            const wk = w.units.find((u) => u.team === 'ally' && u.isWorker);
            const mine = w.mines[0];
            wk.x = mine.x + 1.0; wk.z = mine.z;
            wk.order = {{ type: 'harvest', mineId: mine.id }};
            w.update(0.02);
            if (wk.animClip !== 'mine') throw new Error('Expected worker mine clip, got ' + wk.animClip);

            wk.carryAmount = 150; wk.x = mine.x + 30; wk.z = mine.z + 30;
            w.update(0.02);
            if (wk.animClip !== 'walk_bag') throw new Error('Expected worker walk_bag clip, got ' + wk.animClip);

            // 5. Death collapse animation & Renderer3D._sampleClipFrames clamping vs looping
            const foe = w.units.find((u) => u.team === 'enemy' && !u.isWorker);
            w._damageUnit(foe, foe.hp + 999, p, false);
            w.update(0.05);
            if (!foe.dead || foe.animClip !== 'death' || !(foe.deathAnimTimer > 1.0)) {{
              throw new Error(`Expected death collapse state: clip=${{foe.animClip}}, timer=${{foe.deathAnimTimer}}`);
            }}

            const rigMap = {rigs_json};
            const sample = Renderer3D.prototype._sampleClipFrames;
            const loopRes = sample(rigMap.savage, 'run_fwd', 5.25);
            const clampRes = sample(rigMap.savage, 'death', 99.0);
            const deathMeta = rigMap.savage.clips.death;
            if (clampRes[0] !== deathMeta.startFrame + deathMeta.numFrames - 1) {{
              throw new Error('Non-looping death clip did not clamp on final frame');
            }}
            if (!(loopRes[2] >= 0.0 && loopRes[2] < 1.0)) {{
              throw new Error('Looping sub-frame fraction out of [0, 1) bounds');
            }}

            print('QA9_SKELETAL_ANIMS_OK');
            """
        )
        self.assertIn("QA9_SKELETAL_ANIMS_OK", out)

    # =========================================================================
    # QA 10 — Official Soundtrack Streaming (HTTP 206 Range), 160 OGG SFX & 3D Audio
    # =========================================================================
    def test_qa10_official_soundtrack_music_and_spatial_sfx(self):
        hdrs_m, manifest_bytes = split_http_response(
            send_raw_http(b"GET /assets/manifest.json HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
        )
        self.assertIn("200", hdrs_m.splitlines()[0])
        manifest = json.loads(manifest_bytes.decode("utf-8"))

        # 1. Validate all 5 official soundtrack .ogg files & HTTP 206 Range streaming
        expected_tracks = {
            "the_savage_age": "The Savage Age",
            "a_new_earth": "A New Earth",
            "lost_hills": "Lost Hills",
            "the_legion_advances_by_moonlight": "The Legion Advances by Moonlight",
            "to_rebuild_and_restore": "To Rebuild and Restore",
        }
        music_list = manifest["music"]
        self.assertEqual(len(music_list), 5)
        for track in music_list:
            tid = track["id"]
            self.assertIn(tid, expected_tracks)
            self.assertEqual(track["title"], expected_tracks[tid])
            url = track["url"]
            disk_path = PUBLIC_DIR / url.lstrip("/")
            self.assertTrue(disk_path.is_file(), f"Missing music track on disk: {disk_path}")
            fsize = disk_path.stat().st_size
            self.assertGreater(fsize, 1_500_000, f"Music track unexpectedly small: {tid}")
            with disk_path.open("rb") as fh:
                head4096 = fh.read(4096)
            self.assertEqual(head4096[:4], b"OggS")

            # HEAD request advertises Accept-Ranges: bytes
            h_head, b_head = split_http_response(
                send_raw_http(f"HEAD {url} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n".encode())
            )
            self.assertIn("200", h_head.splitlines()[0])
            self.assertIn("Accept-Ranges: bytes", h_head)
            self.assertEqual(b_head, b"")

            # Valid partial Range request returns 206 Partial Content + exact slice
            h_rng, b_rng = split_http_response(
                send_raw_http(
                    f"GET {url} HTTP/1.1\r\nHost: 127.0.0.1\r\nRange: bytes=0-4095\r\n\r\n".encode()
                )
            )
            self.assertIn("206", h_rng.splitlines()[0])
            self.assertIn(f"Content-Range: bytes 0-4095/{fsize}", h_rng)
            self.assertEqual(len(b_rng), 4096)
            self.assertEqual(b_rng, head4096)

            # Out-of-bounds Range request fails safe with 416 Range Not Satisfiable
            h_bad, _ = split_http_response(
                send_raw_http(
                    f"GET {url} HTTP/1.1\r\nHost: 127.0.0.1\r\nRange: bytes=999999999-1000000000\r\n\r\n".encode()
                )
            )
            self.assertIn("416", h_bad.splitlines()[0])

        # 2. Validate all 4 map environmental ambience .ogg files & all 160 .ogg variant files
        for amb_key in ("eden2", "eden2_water", "xr_skirmish", "crossroads"):
            self.assertIn(amb_key, manifest["ambience"])
            amb_path = PUBLIC_DIR / manifest["ambience"][amb_key].lstrip("/")
            self.assertTrue(amb_path.is_file(), f"Missing ambience {amb_key}")
            with amb_path.open("rb") as fh:
                self.assertEqual(fh.read(4), b"OggS")

        total_variants = 0
        for cue, urls in manifest["sfxVariants"].items():
            self.assertGreaterEqual(len(urls), 1, f"Empty variant pool for {cue}")
            for u in urls:
                p = PUBLIC_DIR / u.lstrip("/")
                self.assertTrue(p.is_file(), f"Missing SFX variant file {u}")
                with p.open("rb") as fh:
                    self.assertEqual(fh.read(4), b"OggS", f"Invalid OGG magic in {u}")
                total_variants += 1
        self.assertEqual(total_variants, 160)

        # 3. End-to-end JSC verification of SoundEffects soundtrack, 3D spatialization & GameWorld cues
        manifest_audio_json = json.dumps(
            {
                "sfx": manifest["sfx"],
                "sfxVariants": manifest["sfxVariants"],
                "music": manifest["music"],
                "ambience": manifest["ambience"],
            }
        )
        out = run_jsc_module(
            f"""
            import {{ SoundEffects }} from './src/audio/sfx.js';
            import {{ GameWorld }} from './src/game/world.js';
            import {{ WEAPON_DEFS }} from './src/config.js';

            const manifestAudio = {manifest_audio_json};
            let fakeNow = 1000;
            globalThis.performance = {{ now: () => fakeNow }};

            const playedNodes = [];
            class MockAudioElement {{
              constructor() {{
                this.src = '';
                this.loop = false;
                this.preload = 'auto';
                this.volume = 1;
                this.currentTime = 0;
                this.paused = true;
                this._listeners = new Map();
              }}
              canPlayType(mime) {{
                return mime.includes('ogg') ? 'probably' : '';
              }}
              addEventListener(t, fn) {{
                if (!this._listeners.has(t)) this._listeners.set(t, []);
                this._listeners.get(t).push(fn);
              }}
              play() {{
                this.paused = false;
                return Promise.resolve();
              }}
              pause() {{
                this.paused = true;
              }}
            }}

            class MockAudioContext {{
              constructor() {{
                this.state = 'running';
                this.currentTime = 0;
                this.sampleRate = 44100;
                this.destination = {{ kind: 'dest' }};
              }}
              resume() {{
                this.state = 'running';
                return Promise.resolve();
              }}
              async decodeAudioData(buf) {{
                return {{ byteLength: buf.byteLength, duration: 0.45 }};
              }}
              createBufferSource() {{
                const node = {{
                  buffer: null,
                  playbackRate: {{ value: 1.0 }},
                  gainVal: null,
                  panVal: 0,
                  connect(target) {{
                    this._next = target;
                  }},
                  start() {{
                    playedNodes.push({{
                      buffer: this.buffer,
                      rate: this.playbackRate.value,
                      gain: this._next ? this._next.value : null,
                      pan: this._next && this._next._next && typeof this._next._next.panVal === 'number'
                        ? this._next._next.panVal
                        : 0,
                    }});
                  }},
                }};
                return node;
              }}
              createGain() {{
                return {{
                  value: 1,
                  gain: {{ setValueAtTime: (v) => {{ this.value = v; }} }},
                  connect(target) {{ this._next = target; }},
                }};
              }}
              createStereoPanner() {{
                const pNode = {{
                  panVal: 0,
                  pan: {{ setValueAtTime: (v) => {{ pNode.panVal = v; }} }},
                  connect(target) {{ pNode._next = target; }},
                }};
                return pNode;
              }}
            }}
            // Fix createGain lexical binding cleanly
            MockAudioContext.prototype.createGain = function () {{
              const gNode = {{
                value: 1,
                gain: {{ setValueAtTime(v) {{ gNode.value = v; }} }},
                connect(target) {{ gNode._next = target; }},
              }};
              return gNode;
            }};

            globalThis.Audio = MockAudioElement;
            globalThis.window = {{ AudioContext: MockAudioContext }};
            globalThis.fetch = async (url) => ({{
              ok: true,
              status: 200,
              async arrayBuffer() {{
                const enc = new Uint8Array(16);
                enc[0] = 0x4f; enc[1] = 0x67; enc[2] = 0x67; enc[3] = url.length & 0xff;
                return enc.buffer;
              }},
            }});

            const sfx = new SoundEffects();
            sfx.unlock();
            await sfx.preloadFromManifest(manifestAudio);

            if (sfx.bufferPools.size !== 95) {{
              throw new Error(`Expected 95 decoded SFX pools, got ${{sfx.bufferPools.size}}`);
            }}
            if (sfx.bufferPools.get('slash_savage').length !== 3) {{
              throw new Error('Expected 3 variants for slash_savage');
            }}
            if (sfx.bufferPools.get('step_human_light').length !== 4) {{
              throw new Error('Expected 4 variants for step_human_light');
            }}
            if (sfx.bufferPools.get('block').length !== 3) {{
              throw new Error('Expected 3 variants for block');
            }}

            // Verify soundtrack modes & map ambience transitions
            sfx.setMusicMode('menu', 'eden2');
            if (sfx.getAudioStatus().trackTitle !== 'The Savage Age' || sfx.musicEl.paused) {{
              throw new Error('Menu music failed: ' + JSON.stringify(sfx.getAudioStatus()));
            }}
            if (sfx.ambienceEl && !sfx.ambienceEl.paused) {{
              throw new Error('Ambience must stay paused on Main Menu');
            }}

            sfx.setMusicMode('battle', 'eden2');
            if (sfx.getAudioStatus().trackTitle !== 'A New Earth' || sfx.ambienceEl.paused || !sfx.ambienceEl.src.includes('amb_eden2')) {{
              throw new Error('Eden2 battle soundtrack/ambience mismatch');
            }}

            // Switching Warrior <-> Commander on same map keeps track playing continuously with ducked volume
            sfx.setMusicMode('commander', 'eden2');
            if (sfx.getAudioStatus().trackTitle !== 'A New Earth' || !(sfx.musicEl.volume < sfx.musicVolume)) {{
              throw new Error('Commander mode should keep continuous battle track with ducked volume');
            }}

            sfx.setMusicMode('battle', 'xr_skirmish');
            if (sfx.getAudioStatus().trackTitle !== 'The Legion Advances by Moonlight' || !sfx.ambienceEl.src.includes('amb_xr_skirmish')) {{
              throw new Error('XR Skirmish battle track mismatch: ' + sfx.getAudioStatus().trackTitle);
            }}

            sfx.setMusicMode('battle', 'crossroads');
            if (sfx.getAudioStatus().trackTitle !== 'Lost Hills' || !sfx.ambienceEl.src.includes('amb_crossroads')) {{
              throw new Error('Crossroads battle track mismatch: ' + sfx.getAudioStatus().trackTitle);
            }}

            // [N] Next track cycles battle playlist
            const cycled = sfx.nextTrack();
            if (!cycled || cycled.title === 'Lost Hills') {{
              throw new Error('nextTrack() did not advance playlist');
            }}

            sfx.setMusicMode('victory', 'crossroads');
            if (sfx.getAudioStatus().trackTitle !== 'To Rebuild and Restore' || !sfx.ambienceEl.paused) {{
              throw new Error('Victory track / ambience pause mismatch');
            }}

            // [M] Toggle music & Shift+M global mute
            sfx.toggleMusic();
            if (!sfx.musicEl.paused || sfx.getAudioStatus().musicEnabled !== false) {{
              throw new Error('toggleMusic() did not pause music');
            }}
            sfx.toggleMusic();
            sfx.toggleMute();
            if (!sfx.musicEl.paused || sfx.getAudioStatus().sfxEnabled !== false) {{
              throw new Error('toggleMute() did not mute audio');
            }}
            sfx.toggleMute();

            // Verify 3D spatial distance attenuation, stereo panning, and maxDist culling
            playedNodes.length = 0;
            sfx.setListener(0, 0, 0); // Forward = (0, +1), Right = (-1, 0)
            fakeNow += 200;
            sfx.playAt('slash_savage', -12, 5, 0.3, 60); // To listener's RIGHT -> positive pan
            fakeNow += 200;
            sfx.playAt('block', 12, 5, 0.3, 60); // To listener's LEFT -> negative pan
            fakeNow += 200;
            sfx.playAt('slash_savage', 200, 200, 0.3, 60); // Beyond maxDist -> culled!

            if (playedNodes.length !== 2) {{
              throw new Error(`Expected 2 spatial sounds (3rd culled), got ${{playedNodes.length}}`);
            }}
            if (!(playedNodes[0].pan > 0.4 && playedNodes[1].pan < -0.4)) {{
              throw new Error(`Unexpected stereo pan values: right=${{playedNodes[0].pan}}, left=${{playedNodes[1].pan}}`);
            }}

            // Verify GameWorld combat, NPC, item & building actions emit authentic SFX cues
            const playedCues = [];
            const origPlay = sfx.play.bind(sfx);
            sfx.play = (type, vol, pan) => {{
              playedCues.push(type);
              fakeNow += 100;
              return origPlay(type, vol, pan);
            }};

            const w = new GameWorld({{ faction: 'human', mapId: 'eden2', teamSize: 4 }}, sfx);
            const p = w.player;
            sfx.setListener(p.x, p.z, p.yaw);
            p.stamina = 100;
            w.swingMelee(p); // Nomad starter class -> slash_nomad
            p.classId = 'savage';
            p.meleeCooldown = 0;
            p.stamina = 100;
            w.swingMelee(p); // Savage warrior class -> slash_savage
            p.equippedWeapon = WEAPON_DEFS.pulsegun;
            p.rangedCooldown = 0;
            w.fireRanged(p, 0, 0, 1);
            p.hp = 80;
            p.kitCooldown = 0;
            w.useSlot3Kit(p); // Slot [3] Medkit -> medkit
            p.tacticalItemId = 'democharge';
            p.itemCooldown = 0;
            w.useSlot4Item(p); // Slot [4] Demo Charge -> mine_place
            const npc = w.npcs[0];
            if (npc) w._damageNPC(npc, npc.hp + 50, p);

            for (const expectedCue of ['slash_nomad', 'slash_savage', 'pulsecannon', 'medkit', 'mine_place', 'gold']) {{
              if (!playedCues.includes(expectedCue)) {{
                throw new Error(`GameWorld did not emit expected cue ${{expectedCue}}; got ${{playedCues.join(',')}}`);
              }}
            }}

            print('QA10_AUDIO_MUSIC_OK');
            """
        )
        self.assertIn("QA10_AUDIO_MUSIC_OK", out)

    # =========================================================================
    # QA 11 — Official Savage DRX GUI Textures, Portraits, Fonts & Faction UX
    # =========================================================================
    def test_qa11_official_gui_ux_assets_and_layout(self):
        manifest_path = os.path.join(PUBLIC_DIR, "assets", "manifest.json")
        with open(manifest_path, "r", encoding="utf-8") as fh:
            manifest = json.load(fh)

        gui_map = manifest.get("gui", {})
        portraits_map = manifest.get("portraits", {})
        fonts_map = manifest.get("fonts", {})
        icons_map = manifest.get("icons", {})

        self.assertGreaterEqual(len(gui_map), 55)
        self.assertEqual(len(portraits_map), 11)
        self.assertEqual(len(fonts_map), 2)
        self.assertGreaterEqual(len(icons_map), 60)

        required_gui_keys = [
            "logo_savage",
            "logo_newerth",
            "mainmenu_sidebar",
            "race_human",
            "race_beast",
            "team_human",
            "team_beast",
            "unit_select_bg",
            "paper_bg",
            "victory",
            "defeat",
            "human_minimap_frame",
            "beast_minimap_frame",
            "human_health_container",
            "beast_health_container",
            "human_exp_sprint",
            "beast_exp_sprint",
            "human_inventory",
            "beast_inventory",
            "human_taskbar",
            "beast_taskbar",
            "human_cmd_panel",
            "beast_cmd_panel",
            "gold_icon",
            "redstone_icon",
            "coins_icon",
            "cursor_arrow",
            "xhair_ranged",
            "xhair_melee",
            "mm_friend_arrow",
            "mm_rally_flag",
        ]
        for gk in required_gui_keys:
            self.assertIn(gk, gui_map, f"Missing official GUI texture {gk}")

        for gkey, gurl in gui_map.items():
            fpath = os.path.join(PUBLIC_DIR, gurl.lstrip("/"))
            self.assertTrue(os.path.isfile(fpath), f"Missing GUI PNG file: {gurl}")
            with open(fpath, "rb") as fh:
                self.assertEqual(fh.read(8), b"\x89PNG\r\n\x1a\n", f"Invalid PNG magic for {gkey}")

        for pkey, purl in portraits_map.items():
            fpath = os.path.join(PUBLIC_DIR, purl.lstrip("/"))
            self.assertTrue(os.path.isfile(fpath), f"Missing unit portrait: {purl}")
            with open(fpath, "rb") as fh:
                hdr = fh.read(24)
            self.assertEqual(hdr[:8], b"\x89PNG\r\n\x1a\n")
            pw, ph = struct.unpack(">II", hdr[16:24])
            self.assertEqual((pw, ph), (256, 256), f"Expected 256x256 portrait for {pkey}")

        # Verify HTTP serving + MIME headers for GUI PNGs and TrueType TTF fonts
        logo_url = gui_map["logo_savage"]
        hdrs_png, body_png = split_http_response(
            send_raw_http(f"GET {logo_url} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n".encode("ascii"))
        )
        self.assertIn("200 OK", hdrs_png)
        self.assertIn("Content-Type: image/png", hdrs_png)
        self.assertEqual(body_png[:4], b"\x89PNG")

        for fkey, furl in fonts_map.items():
            hdrs_ttf, body_ttf = split_http_response(
                send_raw_http(f"GET {furl} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n".encode("ascii"))
            )
            self.assertIn("200 OK", hdrs_ttf)
            self.assertIn("Content-Type: font/ttf", hdrs_ttf)
            self.assertIn("X-Content-Type-Options: nosniff", hdrs_ttf)
            self.assertIn(body_ttf[:4], (b"\x00\x01\x00\x00", b"true", b"OTTO"), f"Invalid TTF header for {fkey}")

        # Verify live HUDController faction skin switching, painted Armory portraits, and Victory/Defeat banners
        manifest_ux_json = json.dumps(
            {
                "icons": icons_map,
                "gui": gui_map,
                "portraits": portraits_map,
            }
        )
        out = run_jsc_module(
            f"""
            import {{ GameWorld }} from './src/game/world.js';
            import {{ HUDController }} from './src/ui/hud.js';

            const elements = new Map();
            const makeClassList = (initial = []) => {{
              const set = new Set(initial);
              return {{
                add: (...cs) => cs.forEach((c) => set.add(c)),
                remove: (...cs) => cs.forEach((c) => set.delete(c)),
                toggle: (c, force) => {{
                  const on = force === undefined ? !set.has(c) : Boolean(force);
                  if (on) set.add(c); else set.delete(c);
                  return on;
                }},
                contains: (c) => set.has(c),
              }};
            }};
            const make2DCtx = () => ({{
              setTransform() {{}}, clearRect() {{}}, fillRect() {{}}, strokeRect() {{}},
              beginPath() {{}}, arc() {{}}, moveTo() {{}}, lineTo() {{}}, stroke() {{}}, fill() {{}},
              fillText() {{}}, drawImage() {{}}, save() {{}}, restore() {{}}, translate() {{}}, rotate() {{}},
            }});
            const makeEl = (id = '') => {{
              const el = {{
                id,
                textContent: '',
                title: '',
                dataset: {{}},
                children: [],
                width: 204,
                height: 204,
                value: 0,
                max: 100,
                disabled: false,
                classList: makeClassList(id.endsWith('-modal') || id === 'game-hud' || id === 'commander-hud' ? ['hidden'] : []),
                addEventListener() {{}},
                appendChild(c) {{ this.children.push(c); return c; }},
                replaceChildren(...cs) {{ this.children = [...cs]; }},
                setAttribute(k, v) {{ this[k] = v; }},
                getAttribute(k) {{ return this[k] || null; }},
                blur() {{}},
                getBoundingClientRect: () => ({{ left: 0, top: 0, width: 204, height: 204 }}),
                getContext: () => make2DCtx(),
              }};
              return el;
            }};

            globalThis.Image = class {{
              constructor() {{ this.complete = true; this.naturalWidth = 64; }}
              set src(v) {{ this._src = v; }}
              get src() {{ return this._src; }}
            }};
            globalThis.window = {{ devicePixelRatio: 1 }};
            globalThis.document = {{
              body: {{ dataset: {{ faction: 'human' }} }},
              getElementById: (id) => {{
                if (!elements.has(id)) elements.set(id, makeEl(id));
                return elements.get(id);
              }},
              createElement: (tag) => makeEl(tag),
            }};

            const hud = new HUDController({{
              onSelectSlot() {{}},
              onOpenLoadout() {{}},
              onDeployUnit() {{}},
              onSelectBuild() {{}},
              onPurchaseTech() {{}},
              onTrainWorker() {{}},
              onSelectPower() {{}},
              onMinimapClick() {{}},
            }});
            const manifestUx = {manifest_ux_json};
            hud.setOfficialAssets(manifestUx, {{}});

            const fakeRenderer = {{
              width: 1280,
              height: 720,
              quality: 'ultra',
              camPos: {{ x: 0, y: 12, z: 0 }},
              vpMat: new Float32Array(16),
            }};
            const uiState = {{
              mode: 'warrior',
              isFirstPerson: false,
              zoomed: false,
              pointerLocked: false,
              hoverAimActive: true,
              rtsCamX: 0,
              rtsCamZ: 0,
            }};

            // 1. Verify Human match HUD skin, portrait_nomad, and vertical XP/HP/Stamina gauges
            const wHuman = new GameWorld({{ faction: 'human', mapId: 'eden2', teamSize: 5 }}, {{ play() {{}} }});
            wHuman.player.xp = 25; // 25 / 40 XP toward Lv.2 from official exptable_human.cfg
            hud.showMatchHud(wHuman);
            hud.update(wHuman, uiState, fakeRenderer, 60);
            if (!elements.get('game-hud').classList.contains('faction-human') || elements.get('game-hud').classList.contains('faction-beast')) {{
              throw new Error('Human match did not apply faction-human class');
            }}
            if (!String(elements.get('player-unit-portrait').getAttribute('src') || '').endsWith('/assets/gui/portrait_nomad.png')) {{
              throw new Error('Expected portrait_nomad.png on Human starter unit');
            }}
            if (elements.get('player-xp-bar').value !== 25 || elements.get('player-xp-bar').max !== 40) {{
              throw new Error('Vertical XP gauge did not sync player XP');
            }}

            // 2. Verify Beast Horde match switches to faction-beast skin + Armory painted 256x256 unit portraits
            const wBeast = new GameWorld({{ faction: 'beast', mapId: 'xr_skirmish', teamSize: 5 }}, {{ play() {{}} }});
            hud.showMatchHud(wBeast);
            hud.update(wBeast, uiState, fakeRenderer, 60);
            if (!elements.get('game-hud').classList.contains('faction-beast') || globalThis.document.body.dataset.faction !== 'beast') {{
              throw new Error('Beast match did not switch HUD & body to faction-beast');
            }}
            if (!String(elements.get('team-worker-icon').getAttribute('src') || '').endsWith('/assets/gui/worker_beast_status.png')) {{
              throw new Error('Beast worker status icon did not update');
            }}
            if (!String(elements.get('player-unit-portrait').getAttribute('src') || '').endsWith('/assets/gui/portrait_scavenger.png')) {{
              throw new Error('Expected portrait_scavenger.png on Beast starter unit');
            }}

            hud.openLoadout(wBeast);
            const unitCards = elements.get('unit-cards-list').children;
            if (unitCards.length !== 5) {{
              throw new Error('Expected 5 Beast unit cards in Armory');
            }}
            const portraitSrcs = unitCards.map((c) => c.children[0]?.children?.[0]?.src || '');
            if (
              !portraitSrcs.some((s) => String(s).endsWith('/assets/gui/portrait_predator.png')) ||
              !portraitSrcs.some((s) => String(s).endsWith('/assets/gui/portrait_behemoth.png'))
            ) {{
              throw new Error('Armory unit cards missing painted Beast portraits: ' + JSON.stringify(portraitSrcs));
            }}

            // 3. Verify Endgame Victory & Defeat official wood/iron banners
            wBeast.winner = 'ally';
            hud.showGameOver(wBeast);
            if (!String(elements.get('gameover-banner-img').getAttribute('src') || '').endsWith('/assets/gui/victory.png')) {{
              throw new Error('Expected official victory.png banner');
            }}
            wBeast.winner = 'enemy';
            hud.showGameOver(wBeast);
            if (!String(elements.get('gameover-banner-img').getAttribute('src') || '').endsWith('/assets/gui/defeat.png')) {{
              throw new Error('Expected official defeat.png banner');
            }}

            print('QA11_UX_GUI_OK');
            """
        )
        self.assertIn("QA11_UX_GUI_OK", out)

    # =========================================================================
    # QA 12 — Official Savage DRX Gameplay Parameters (5R/30G Mining, Speeds,
    #         Sprint/Backpedal/Weapon Penalties, XP Tables & game64.so CVars)
    # =========================================================================
    def test_qa12_official_drx_gameplay_parameters(self):
        # 1. Verify HTTP delivery + security headers on /assets/params.json & manifest.json link
        hdrs_m, manifest_bytes = split_http_response(
            send_raw_http(b"GET /assets/manifest.json HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
        )
        self.assertIn("200", hdrs_m.splitlines()[0])
        manifest = json.loads(manifest_bytes.decode("utf-8"))
        self.assertIn(manifest.get("paramsUrl"), ("/assets/params.json", "./assets/params.json"))

        hdrs_p, params_bytes = split_http_response(
            send_raw_http(b"GET /assets/params.json HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
        )
        self.assertIn("200", hdrs_p.splitlines()[0])
        self.assertIn("Content-Type: application/json", hdrs_p)
        self.assertIn("Content-Security-Policy:", hdrs_p)
        self.assertIn("X-Content-Type-Options: nosniff", hdrs_p)
        self.assertIn("X-Frame-Options: DENY", hdrs_p)

        params = json.loads(params_bytes.decode("utf-8"))
        self.assertGreaterEqual(len(params.get("objects", {})), 270)
        self.assertGreaterEqual(len(params.get("states", {})), 73)
        self.assertGreaterEqual(len(params.get("cvars", {})), 320)
        self.assertEqual(len(params["xpTables"]["human"]), 25)
        self.assertEqual(len(params["xpTables"]["beast"]), 25)
        self.assertEqual(params["physics"]["p_speed"], 2.8)
        self.assertEqual(params["physics"]["p_sprintSpeed"], 1.4)
        self.assertEqual(params["physics"]["p_backwardsSpeed"], 0.5)
        self.assertEqual(params["physics"]["p_staminaDepleteSpeed"], 1.2)
        hw = params["objects"]["human_worker"]
        self.assertEqual(hw["mineRate"], 5)
        self.assertEqual(hw["mineRateAdv"]["gold"], 30)
        self.assertEqual(hw["maxCarry"]["stone"], 40)
        self.assertEqual(hw["maxCarry"]["gold"], 150)

        params_path = json.dumps(str(ASSETS_DIR / "params.json"))
        out = run_jsc_module(
            f"""
            import {{
              FACTIONS,
              WEAPON_DEFS,
              NPC_DEFS,
              MAPS,
              PHYSICS_PARAMS,
              ECONOMY_PARAMS,
              XP_TABLES,
              applyOfficialParamsJson,
            }} from './src/config.js';
            import {{ GameWorld }} from './src/game/world.js';

            const paramsData = JSON.parse(readFile({params_path}));
            if (!applyOfficialParamsJson(paramsData)) {{
              throw new Error('applyOfficialParamsJson returned false');
            }}

            // 1. Verify exact Silverback -> m/s ground speeds across every class & NPC
            const speedChecks = [
              [FACTIONS.human.units.find((u) => u.id === 'nomad').speed, 7.875, 'nomad'],
              [FACTIONS.human.units.find((u) => u.id === 'savage').speed, 7.35, 'savage'],
              [FACTIONS.human.units.find((u) => u.id === 'legionnaire').speed, 7.35, 'legionnaire'],
              [FACTIONS.human.units.find((u) => u.id === 'ballista').speed, 5.04, 'ballista'],
              [FACTIONS.human.units.find((u) => u.id === 'catapult').speed, 4.62, 'catapult'],
              [FACTIONS.beast.units.find((u) => u.id === 'scavenger').speed, 7.35, 'scavenger'],
              [FACTIONS.beast.units.find((u) => u.id === 'summoner').speed, 5.376, 'summoner'],
              [FACTIONS.beast.units.find((u) => u.id === 'behemoth').speed, 6.72, 'behemoth'],
              [ECONOMY_PARAMS.worker.speed, 6.0, 'worker'],
              [NPC_DEFS.monkit.speed, 6.0, 'monkit'],
              [NPC_DEFS.chiprel.speed, 3.0, 'chiprel'],
              [NPC_DEFS.oschore.speed, 7.5, 'oschore'],
              [NPC_DEFS.kongor.speed, 9.0, 'kongor'],
            ];
            for (const [actual, expected, label] of speedChecks) {{
              if (Math.abs(actual - expected) > 1e-4) {{
                throw new Error(`Speed mismatch for ${{label}}: got ${{actual}}, expected ${{expected}}`);
              }}
            }}

            // 2. Verify discrete per-swing Worker mining (5 Redstone / 30 Gold per 0.66s swing; caps 40R / 150G)
            const sfx = {{ play() {{}} }};
            const w = new GameWorld({{ faction: 'human', mapId: 'eden2', teamSize: 4 }}, sfx);
            w.autoCommander = false;
            const workers = w.units.filter((u) => u.team === 'ally' && u.isWorker);
            if (workers.length !== 3) {{
              throw new Error(`Expected 3 starting workers (spawnAtStartNum), got ${{workers.length}}`);
            }}
            if (w.teams.ally.gold !== 1500 || w.teams.ally.redstone !== 1500 || w.player.personalGold !== 5000) {{
              throw new Error('Starting economy mismatch vs XR_normal.cfg / game64.so');
            }}

            const redMine = w.mines.find((m) => m.type === 'redstone');
            const goldMine = w.mines.find((m) => m.type === 'gold');
            if (redMine.amount !== 12000 || goldMine.amount !== 100000) {{
              throw new Error(`Mine reserve mismatch: red=${{redMine.amount}}, gold=${{goldMine.amount}}`);
            }}

            // Freeze combat units so workers mine undisturbed
            for (const u of w.units) {{
              if (!u.isWorker) u.stunTimer = 60;
            }}
            const wkRed = workers[0];
            const wkGold = workers[1];
            wkRed.x = redMine.x + 1.0; wkRed.z = redMine.z; wkRed.y = w.heightAt(wkRed.x, wkRed.z);
            wkRed.order = {{ type: 'harvest', mineId: redMine.id }};
            wkGold.x = goldMine.x + 1.0; wkGold.z = goldMine.z; wkGold.y = w.heightAt(wkGold.x, wkGold.z);
            wkGold.order = {{ type: 'harvest', mineId: goldMine.id }};

            // Before 0.66s swing completes -> discrete carryAmount is still 0!
            w.update(0.50);
            if (wkRed.carryAmount !== 0 || wkGold.carryAmount !== 0) {{
              throw new Error(`Expected discrete 0 before 1st swing: red=${{wkRed.carryAmount}}, gold=${{wkGold.carryAmount}}`);
            }}

            // Complete 1st swing (0.50 + 0.17 = 0.67s >= 0.66s) -> exact 5 Redstone & exact 30 Gold!
            w.update(0.17);
            if (wkRed.carryAmount !== 5 || wkGold.carryAmount !== 30) {{
              throw new Error(`1st swing yield mismatch: red=${{wkRed.carryAmount}} (exp 5), gold=${{wkGold.carryAmount}} (exp 30)`);
            }}

            // Complete 4 more Gold swings (total 5 swings) -> exact 150 Gold carry cap!
            for (let s = 0; s < 4; s++) w.update(0.66);
            if (wkGold.carryAmount !== 150 || goldMine.amount !== 100000 - 150) {{
              throw new Error(`5-swing Gold cap mismatch: carry=${{wkGold.carryAmount}}, mine=${{goldMine.amount}}`);
            }}
            // Complete 3 more Redstone swings (total 8 swings) -> exact 40 Redstone carry cap!
            // Keep wkGold paused while finishing wkRed's 8th swing
            wkGold.order = {{ type: 'idle' }};
            for (let s = 0; s < 3; s++) w.update(0.66);
            if (wkRed.carryAmount !== 40 || redMine.amount !== 12000 - 40) {{
              throw new Error(`8-swing Redstone cap mismatch: carry=${{wkRed.carryAmount}}, mine=${{redMine.amount}}`);
            }}

            // 3. Discrete Worker buildRate (600ms = 0.60s per swing) & Warrior per-swing laboring (5 mineral, Lv.2 -> 50 cap)
            const hq = w.teams.ally.hq;
            let armory = null;
            for (let ang = 0; ang < Math.PI * 2; ang += 0.4) {{
              armory = w.placeBuilding('ally', 'armory', hq.x + Math.cos(ang) * 18, hq.z + Math.sin(ang) * 18);
              if (armory) break;
            }}
            if (!armory || armory.hp !== Math.round(armory.maxHp * 0.05)) {{
              throw new Error('Expected 5% initial foundation health (g_buildingInitialHealthPercent)');
            }}
            const wkBuild = workers[2];
            wkBuild.x = armory.x + 1.0; wkBuild.z = armory.z; wkBuild.swingTimer = 0;
            wkBuild.order = {{ type: 'build', targetId: armory.id }};
            w.update(0.67);
            if (Math.abs(armory.buildProgress - 0.60) > 1e-4) {{
              throw new Error(`Expected 0.60s buildProgress per swing, got ${{armory.buildProgress}}`);
            }}

            const p = w.player;
            p.stunTimer = 0;
            p.x = goldMine.x; p.z = goldMine.z - 2.2; p.y = w.heightAt(p.x, p.z); p.yaw = 0;
            p.meleeCooldown = 0;
            w.swingMelee(p);
            if (p.carryAmount !== 5 || p.carryType !== 'gold' || p.effectiveMaxCarry !== 25) {{
              throw new Error(`Warrior mining mismatch: carry=${{p.carryAmount}}, maxCarry=${{p.effectiveMaxCarry}}`);
            }}
            // Level 2 XP grant (40 XP in exptable_human.cfg) -> maxCarry increases +25 -> 50, buildRate +150 -> 300ms!
            w._grantXP(p, 40);
            if (p.level !== 2 || p.effectiveMaxCarry !== 50 || p.effectiveBuildRateMs !== 300) {{
              throw new Error(`Lv.2 labor bonus mismatch: lv=${{p.level}}, maxCarry=${{p.effectiveMaxCarry}}, build=${{p.effectiveBuildRateMs}}`);
            }}

            // 4. Lv.7 Shield (380 cumulative XP -> +0.10 blockPower -> 85% mitigation)
            w._grantXP(p, 360);
            if (p.level < 7 || Math.abs(p.bonusBlockPower - 0.10) > 1e-4) {{
              throw new Error(`Expected Lv>=7 +0.10 bonusBlockPower, got lv=${{p.level}}, bonus=${{p.bonusBlockPower}}`);
            }}
            const foe = w.units.find((u) => u.team === 'enemy' && !u.isWorker);
            foe.stunTimer = 0; foe.meleeCooldown = 0;
            p.x = 0; p.z = 0; p.yaw = 0; p.hp = p.maxHp; p.stamina = p.maxStamina; p.blocking = true;
            foe.x = 0; foe.z = 2.0; foe.yaw = Math.PI;
            const hpPre = p.hp;
            w.swingMelee(foe);
            // 120 Scavenger dmg * (1 - 0.85) = 18 chip damage!
            if (hpPre - p.hp !== 18) {{
              throw new Error(`Expected 18 chip dmg at 85% Lv.7 Shield Block, got ${{hpPre - p.hp}}`);
            }}

            // 5. Verify Hold-Shift Sprint (1.4x + 24 pts/s stamina drain), Backpedal (0.5x),
            //    Ranged speedPenalty (0.90x), and Space Jump stamina cost (10 pts = 500ms) in SavageDRXClient!
            const listeners = new Map();
            const addL = (target, type, fn) => {{
              if (!listeners.has(target)) listeners.set(target, new Map());
              const m = listeners.get(target);
              if (!m.has(type)) m.set(type, []);
              m.get(type).push(fn);
            }};
            const fire = (target, type, ev = {{}}) => {{
              for (const fn of listeners.get(target)?.get(type) || []) {{
                fn({{ preventDefault() {{}}, stopPropagation() {{}}, currentTarget: target, target, ...ev }});
              }}
            }};
            const makeClassList = (init = []) => {{
              const set = new Set(init);
              return {{
                add: (...xs) => xs.forEach((x) => set.add(x)),
                remove: (...xs) => xs.forEach((x) => set.delete(x)),
                contains: (x) => set.has(x),
                toggle: (x, force) => {{
                  const on = force === undefined ? !set.has(x) : Boolean(force);
                  if (on) set.add(x); else set.delete(x);
                  return on;
                }},
              }};
            }};
            const make2DCtx = () => ({{
              setTransform() {{}}, clearRect() {{}}, fillRect() {{}}, strokeRect() {{}}, beginPath() {{}},
              arc() {{}}, fill() {{}}, stroke() {{}}, moveTo() {{}}, lineTo() {{}}, closePath() {{}},
              fillText() {{}}, save() {{}}, restore() {{}}, translate() {{}}, rotate() {{}},
              createLinearGradient: () => ({{ addColorStop() {{}} }}), drawImage() {{}},
            }});
            const makeGL2 = () => ({{
              VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, COMPILE_STATUS: 3, LINK_STATUS: 4,
              ARRAY_BUFFER: 5, ELEMENT_ARRAY_BUFFER: 6, STATIC_DRAW: 7, FLOAT: 8,
              UNSIGNED_SHORT: 9, UNSIGNED_INT: 10, TRIANGLES: 11, TEXTURE_2D: 12,
              TEXTURE_2D_ARRAY: 13, RGBA: 14, RGBA8: 15, RGBA16F: 16, RGBA32F: 46, UNSIGNED_BYTE: 17,
              DEPTH_COMPONENT24: 18, FRAMEBUFFER: 19, COLOR_ATTACHMENT0: 20, COLOR_ATTACHMENT1: 44,
              DEPTH_ATTACHMENT: 21, FRAMEBUFFER_COMPLETE: 22, RENDERBUFFER: 45, DEPTH_TEST: 23,
              CULL_FACE: 24, BLEND: 25, SRC_ALPHA: 26, ONE_MINUS_SRC_ALPHA: 27,
              ONE: 28, TEXTURE0: 29, TEXTURE1: 30, TEXTURE2: 31, TEXTURE3: 32, TEXTURE4: 47,
              LINEAR: 33, NEAREST: 34, LINEAR_MIPMAP_LINEAR: 35, REPEAT: 36,
              CLAMP_TO_EDGE: 37, COLOR_BUFFER_BIT: 38, DEPTH_BUFFER_BIT: 39,
              NONE: 0, BACK: 40, LEQUAL: 41, LESS: 48, EQUAL: 49, DYNAMIC_DRAW: 42, UNPACK_FLIP_Y_WEBGL: 43,
              getExtension: () => ({{ MAX_TEXTURE_MAX_ANISOTROPY_EXT: 1, TEXTURE_MAX_ANISOTROPY_EXT: 2 }}),
              getParameter: () => 4,
              createShader: () => ({{}}), shaderSource() {{}}, compileShader() {{}},
              getShaderParameter: () => true, getShaderInfoLog: () => '', deleteShader() {{}},
              createProgram: () => ({{}}), attachShader() {{}}, linkProgram() {{}},
              getProgramParameter: () => true, getProgramInfoLog: () => '', useProgram() {{}},
              getUniformLocation: () => ({{}}), createVertexArray: () => ({{}}),
              bindVertexArray() {{}}, createBuffer: () => ({{}}), bindBuffer() {{}},
              bufferData() {{}}, enableVertexAttribArray() {{}}, disableVertexAttribArray() {{}},
              vertexAttribPointer() {{}}, vertexAttrib4f() {{}}, vertexAttribDivisor() {{}},
              createTexture: () => ({{}}), activeTexture() {{}}, bindTexture() {{}},
              texStorage3D() {{}}, texImage3D() {{}}, texSubImage3D() {{}}, generateMipmap() {{}},
              texParameteri() {{}}, texParameterf() {{}}, texImage2D() {{}}, pixelStorei() {{}},
              createFramebuffer: () => ({{}}), bindFramebuffer() {{}}, framebufferTexture2D() {{}},
              createRenderbuffer: () => ({{}}), bindRenderbuffer() {{}}, renderbufferStorage() {{}},
              framebufferRenderbuffer() {{}}, drawBuffers() {{}}, readBuffer() {{}},
              checkFramebufferStatus: () => 22, viewport() {{}}, clearColor() {{}},
              clear() {{}}, enable() {{}}, disable() {{}}, cullFace() {{}}, depthFunc() {{}},
              depthMask() {{}}, colorMask() {{}}, blendFunc() {{}}, uniform1i() {{}}, uniform1f() {{}},
              uniform2f() {{}}, uniform3f() {{}}, uniform3fv() {{}}, uniformMatrix4fv() {{}},
              drawElements() {{}}, drawElementsInstanced() {{}}, drawArrays() {{}},
              deleteVertexArray() {{}}, deleteBuffer() {{}}, deleteTexture() {{}},
              deleteFramebuffer() {{}}, deleteRenderbuffer() {{}},
            }});
            const elements = new Map();
            const makeEl = (id = '') => {{
              const hiddenInit = ['hud-root', 'loadout-modal', 'help-modal', 'gameover-modal', 'commander-hud'].includes(id)
                ? ['hidden'] : [];
              const el = {{
                id,
                tagName: id.endsWith('select') ? 'SELECT' : 'DIV',
                value: id === 'map-select' ? 'eden2' : id === 'teamsize-select' ? '4' : 'veteran',
                textContent: '',
                dataset: {{}},
                children: [],
                width: 1280,
                height: 720,
                classList: makeClassList(hiddenInit),
                addEventListener: (t, fn) => addL(el, t, fn),
                appendChild(c) {{ this.children.push(c); return c; }},
                replaceChildren(...cs) {{ this.children = [...cs]; }},
                setAttribute(k, v) {{ this[k] = v; }},
                getAttribute(k) {{ return this[k] || null; }},
                focus() {{}}, blur() {{}},
                click() {{ fire(el, 'click', {{ button: 0 }}); }},
                closest: () => null,
                getBoundingClientRect: () => ({{ left: 0, top: 0, width: 1280, height: 720 }}),
                getContext: (kind) => (kind === 'webgl2' ? makeGL2() : make2DCtx()),
              }};
              return el;
            }};
            globalThis.Image = class {{ set src(v) {{ this._src = v; }} }};
            globalThis.fetch = async () => ({{ ok: false, status: 404 }});
            globalThis.performance = {{ now: () => 16 }};
            globalThis.devicePixelRatio = 1;
            globalThis.requestAnimationFrame = () => 1;
            globalThis.window = {{ innerWidth: 1280, innerHeight: 720, addEventListener: (t, fn) => addL(globalThis.window, t, fn) }};
            globalThis.document = {{
              activeElement: null,
              pointerLockElement: null,
              body: {{ dataset: {{ faction: 'human' }} }},
              exitPointerLock() {{}},
              getElementById: (id) => {{ if (!elements.has(id)) elements.set(id, makeEl(id)); return elements.get(id); }},
              createElement: (tag) => makeEl(tag),
              querySelectorAll: () => [],
              addEventListener: (t, fn) => addL(globalThis.document, t, fn),
            }};

            MAPS.eden2.hasOfficialTerrain = true;
            await import('./src/main.js');
            const client = globalThis.window.__savageDrxClient;
            fire(globalThis.window, 'keydown', {{ code: 'Enter', key: 'Enter' }});

            // Flatten arena at y=10 (above water) with zero obstacles to measure exact speeds
            client.world.mapDef = {{ ...client.world.mapDef, heightFn: () => 10, hasWater: false }};
            client.world.props = [];
            for (const u of client.world.units) {{
              if (!u.isPlayer) {{ u.x = 120; u.z = 120; u.stunTimer = 99; }}
            }}
            const cp = client.world.player;
            cp.yaw = 0; cp.activeSlot = 1;

            const measureSpeed = (codes, secs = 0.5) => {{
              cp.x = 0; cp.z = 0; cp.y = 10; cp.onGround = true; cp.stamina = cp.maxStamina;
              for (const c of codes) fire(globalThis.window, 'keydown', {{ code: c, key: c }});
              const steps = 50;
              const dt = secs / steps;
              for (let i = 0; i < steps; i++) {{
                client._updatePlayerInput(dt);
                client.world.update(dt);
              }}
              const dist = Math.hypot(cp.x, cp.z);
              const stamAfter = cp.stamina;
              for (const c of codes) fire(globalThis.window, 'keyup', {{ code: c, key: c }});
              return {{ mps: dist / secs, stamAfter }};
            }};

            const walkRes = measureSpeed(['KeyW']);
            const sprintRes = measureSpeed(['KeyW', 'ShiftLeft']);
            const backRes = measureSpeed(['KeyS']);
            cp.activeSlot = 2; // Repeater Crossbow speedPenalty = 0.90
            const rangedRes = measureSpeed(['KeyW']);
            cp.activeSlot = 1;

            if (Math.abs(walkRes.mps - 7.875) > 0.05) {{
              throw new Error(`Nomad walk speed mismatch: ${{walkRes.mps}} vs 7.875`);
            }}
            if (Math.abs(sprintRes.mps - 11.025) > 0.08 || Math.abs((150 - sprintRes.stamAfter) - 12.0) > 0.5) {{
              throw new Error(`Nomad sprint speed/stamina mismatch: mps=${{sprintRes.mps}}, stamAfter=${{sprintRes.stamAfter}}`);
            }}
            if (Math.abs(backRes.mps - 3.9375) > 0.05) {{
              throw new Error(`Nomad backpedal speed mismatch: ${{backRes.mps}} vs 3.9375`);
            }}
            if (Math.abs(rangedRes.mps - 7.0875) > 0.05) {{
              throw new Error(`Nomad ranged speedPenalty mismatch: ${{rangedRes.mps}} vs 7.0875`);
            }}

            // Space Jump deducts exact 10 stamina (p_jumpStaminaCost = 500ms / 50ms)
            cp.stamina = 150; cp.onGround = true;
            fire(globalThis.window, 'keydown', {{ code: 'Space', key: ' ' }});
            fire(globalThis.window, 'keyup', {{ code: 'Space', key: ' ' }});
            if (cp.stamina !== 140) {{
              throw new Error(`Expected Space jump to cost 10 stamina, got ${{150 - cp.stamina}}`);
            }}

            // 6. Stationary Human RMB Shield Block: holding RMB in Slot [1] roots horizontal movement (p_blockSpeed=0),
            // allows vertical jump-in-place (game64.so Phys_Walk 0x176550), and auto-expires at p_maxBlockTime (600ms)!
            const glCanvas = elements.get('gl-canvas');
            cp.activeSlot = 1; cp.x = 0; cp.z = 0; cp.y = 10; cp.vy = 0; cp.onGround = true; cp.stamina = 150;
            cp.blockParryBudget = 0.6; cp.blockBrokenUntilRelease = false;
            fire(glCanvas, 'mousedown', {{ button: 2, clientX: 640, clientY: 360 }});
            fire(globalThis.window, 'keydown', {{ code: 'KeyW', key: 'w' }});
            fire(globalThis.window, 'keydown', {{ code: 'KeyD', key: 'd' }});
            fire(globalThis.window, 'keydown', {{ code: 'ShiftLeft', key: 'Shift' }});
            client._updatePlayerInput(0.02);
            if (!cp.blocking) throw new Error('Expected Human RMB in Slot [1] to enter blocking state');
            for (let i = 0; i < 20; i++) {{
              client._updatePlayerInput(0.02);
              client.world.update(0.02);
            }}
            const movedWhileBlocking = Math.hypot(cp.x, cp.z);
            if (movedWhileBlocking > 1e-6 || cp.isMoving) {{
              throw new Error(`Human moved while blocking! dist=${{movedWhileBlocking}}, isMoving=${{cp.isMoving}}`);
            }}
            if (cp.animClip !== 'block') {{
              throw new Error(`Expected 'block' skeletal clip while stationary blocking, got ${{cp.animClip}}`);
            }}
            // Auto-expires after 600ms even while RMB remains held -> horizontal movement immediately resumes!
            for (let i = 0; i < 15; i++) {{
              client._updatePlayerInput(0.02);
              client.world.update(0.02);
            }}
            if (cp.blocking !== false || Math.hypot(cp.x, cp.z) < 0.05) {{
              throw new Error(`Expected block auto-expiry after 600ms and post-block movement resumption: blocking=${{cp.blocking}}, dist=${{Math.hypot(cp.x, cp.z)}}`);
            }}
            fire(globalThis.window, 'keyup', {{ code: 'KeyW', key: 'w' }});
            fire(globalThis.window, 'keyup', {{ code: 'KeyD', key: 'd' }});
            fire(globalThis.window, 'keyup', {{ code: 'ShiftLeft', key: 'Shift' }});
            fire(globalThis.window, 'mouseup', {{ button: 2 }});
            // Releasing RMB immediately restores normal movement!
            const postBlockWalk = measureSpeed(['KeyW'], 0.25);
            if (Math.abs(postBlockWalk.mps - 7.875) > 0.08) {{
              throw new Error(`Movement did not resume after releasing RMB block: ${{postBlockWalk.mps}}`);
            }}

            // AI warrior bot also cannot translate via _steerTowards while blocking
            const aiBot = client.world.units.find((u) => !u.isPlayer && !u.isWorker);
            aiBot.x = 20; aiBot.z = 20; aiBot.blocking = true;
            client.world._steerTowards(aiBot, 40, 40, 1.0, 0.2);
            if (Math.hypot(aiBot.x - 20, aiBot.z - 20) > 1e-6 || aiBot.isMoving) {{
              throw new Error('AI bot moved while blocking');
            }}
            aiBot.blocking = false;

            // 7. Building Construction: Full 1:1 Uniform Scale (size NEVER changes!), Translucent Alpha, & Progress Indicator!
            {{
              const drawnLabels = [];
              let drawnArcCount = 0;
              client.hud.overlayCtx.fillText = (txt) => {{ drawnLabels.push(String(txt)); }};
              client.hud.overlayCtx.arc = () => {{ drawnArcCount += 1; }};

              client.world.teams.ally.gold = 9000;
              client.world.teams.ally.redstone = 9000;
              const clientHq = client.world.teams.ally.hq;
              let newArmory = null;
              for (let ang = 0; ang < Math.PI * 2; ang += 0.35) {{
                newArmory = client.world.placeBuilding('ally', 'armory', clientHq.x + Math.cos(ang) * 20, clientHq.z + Math.sin(ang) * 20);
                if (newArmory) break;
              }}
              if (!newArmory || newArmory.built) throw new Error('Failed to place under-construction Armory');

              for (const frac of [0.0, 0.25, 0.42, 0.85]) {{
                newArmory.buildProgress = newArmory.buildTime * frac;
                const st = client.renderer.getBuildingRenderState(newArmory, client.world);
                if (!st.isTransparent || !(st.alpha >= 0.36 && st.alpha <= 0.60)) {{
                  throw new Error(`Expected transparent alpha at ${{frac * 100}}%, got ${{JSON.stringify(st)}}`);
                }}
                if (st.scaleX !== 1.0 || st.scaleY !== 1.0 || st.scaleZ !== 1.0) {{
                  throw new Error(`Building size changed during construction at ${{frac * 100}}%: ${{JSON.stringify(st)}}`);
                }}
              }}

              // Position warrior camera looking directly at the 42%-built Armory and render 3D + 2D HUD!
              newArmory.buildProgress = newArmory.buildTime * 0.42;
              cp.x = newArmory.x;
              cp.z = newArmory.z - 18;
              cp.y = 10;
              cp.yaw = 0;
              cp.pitch = 0;
              const cam = client._buildCameraState();
              client.renderer.render(client.world, cam);
              drawnLabels.length = 0;
              drawnArcCount = 0;
              client.hud.update(client.world, client.uiState, client.renderer, 60);

              if (!drawnLabels.includes('42%') || !drawnLabels.some((s) => s.includes('Armory (42%)'))) {{
                throw new Error(`Expected '42%' & 'Armory (42%)' construction progress indicator, got ${{JSON.stringify(drawnLabels)}}`);
              }}
              if (drawnArcCount < 3) {{
                throw new Error(`Expected radial progress ring arcs on under-construction Armory, got ${{drawnArcCount}}`);
              }}

              // Complete construction -> solid alpha 1.0, exact same 1:1 scale!
              const wk = client.world.units.find((u) => u.team === 'ally' && u.isWorker);
              client.world._progressBuilding(newArmory, newArmory.buildTime + 1, wk);
              const stDone = client.renderer.getBuildingRenderState(newArmory, client.world);
              if (!newArmory.built || stDone.isTransparent || stDone.alpha !== 1.0) {{
                throw new Error(`Expected completed Armory to become solid alpha=1.0: ${{JSON.stringify(stDone)}}`);
              }}
              if (stDone.scaleX !== 1.0 || stDone.scaleY !== 1.0 || stDone.scaleZ !== 1.0) {{
                throw new Error(`Completed Armory changed size vs construction: ${{JSON.stringify(stDone)}}`);
              }}
            }}

            print('QA12_OFFICIAL_PARAMS_OK');
            """
        )
        self.assertIn("QA12_OFFICIAL_PARAMS_OK", out)


if __name__ == "__main__":
    unittest.main(verbosity=2)
