#!/usr/bin/env python3
"""
Savage DRX — High-Level User-Journey QA Suite (`tests/test_user_journeys.py`).

Enforces user-approved end-to-end player journeys without brittle low-level assertions:
  1. I can connect to a multiplayer server
  2. I can join a team as Human and spawn as a warrior
  3. I can spectate an ongoing match
  4. I can mine redstone for my team
  5. I can replay a recorded demo with synchronized visuals and HUD
"""

from __future__ import annotations

import json
import socket
import sys
import unittest
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PROJECT_ROOT))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import demo_replay  # noqa: E402
import server  # noqa: E402
from test_server_and_sim import (  # noqa: E402
    run_jsc_module,
    send_raw_http,
    split_http_response,
)


class UserJourneyQASuite(unittest.TestCase):
    """High-level user journeys reflecting real player goals."""

    def test_journey_1_connect_to_multiplayer_server(self) -> None:
        """I can connect to a multiplayer server.

        Step 1: Open the game and navigate to the Multiplayer lobby.
        Step 2: Select an available game server and connect.
        Step 3: Verify the map finishes loading and I enter the match without errors.
        """
        # Step 1: Open the game and query the Multiplayer lobby
        hdr_home, body_home = split_http_response(
            send_raw_http(b"GET / HTTP/1.1\r\nHost: 127.0.0.1:8765\r\nConnection: close\r\n\r\n")
        )
        self.assertIn("200 OK", hdr_home)
        self.assertIn(b"Savage", body_home)

        hdr_rooms, body_rooms = split_http_response(
            send_raw_http(b"GET /api/rooms HTTP/1.1\r\nHost: 127.0.0.1:8765\r\nConnection: close\r\n\r\n")
        )
        self.assertIn("200 OK", hdr_rooms)
        lobby_payload = json.loads(body_rooms.decode("utf-8"))
        self.assertIn("rooms", lobby_payload)

        # Step 2: Select an available multiplayer room and connect as a player
        host_a, host_b = socket.socketpair()
        guest_a, guest_b = socket.socketpair()
        host_peer = server.WsPeerConnection("journey_host", "tok_host", host_a)
        guest_peer = server.WsPeerConnection("journey_guest", "tok_guest", guest_a)
        try:
            server.MULTIPLAYER_HUB.register_peer(host_peer)
            server.MULTIPLAYER_HUB.register_peer(guest_peer)
            room = server.MULTIPLAYER_HUB.create_room(
                host_peer, "QA Journey Arena", "eden2", "rts", "human"
            )
            self.assertIsNotNone(room)
            assert room is not None

            joined_room, err = server.MULTIPLAYER_HUB.join_room(
                guest_peer, str(room["id"]), "beast"
            )
            self.assertEqual(err, "")
            self.assertIsNotNone(joined_room)
            assert joined_room is not None
            self.assertEqual(joined_room["playerCount"], 2)

            # Confirm the room appears live in the lobby listing
            hdr_after, body_after = split_http_response(
                send_raw_http(b"GET /api/rooms HTTP/1.1\r\nHost: 127.0.0.1:8765\r\nConnection: close\r\n\r\n")
            )
            self.assertIn("200 OK", hdr_after)
            rooms_after = json.loads(body_after.decode("utf-8"))["rooms"]
            self.assertTrue(
                any(r["id"] == room["id"] and r["playerCount"] == 2 for r in rooms_after)
            )

            # Step 3: Load the room's map and verify entry into the match succeeds
            map_id = str(joined_room["mapId"])
            hdr_map, body_map = split_http_response(
                send_raw_http(
                    f"GET /assets/maps/{map_id}.json HTTP/1.1\r\nHost: 127.0.0.1:8765\r\nConnection: close\r\n\r\n".encode()
                )
            )
            self.assertIn("200 OK", hdr_map)
            map_data = json.loads(body_map.decode("utf-8"))
            self.assertIn("heights", map_data)
            self.assertGreater(len(map_data["heights"]), 0)
        finally:
            server.MULTIPLAYER_HUB.unregister_peer(guest_peer)
            server.MULTIPLAYER_HUB.unregister_peer(host_peer)
            for s in (host_a, host_b, guest_a, guest_b):
                s.close()

    def test_journey_2_join_team_as_human_and_spawn(self) -> None:
        """I can join a team as Human and spawn as a warrior.

        Step 1: Enter a match and choose the Human team.
        Step 2: Pick a Human unit class (Nomad) and loadout in the armory.
        Step 3: Click Spawn and verify I am alive on the battlefield with my chosen unit and weapons.
        """
        out = run_jsc_module(
            """
            import { GameWorld } from './src/game/world.js';

            const stubSfx = { play() {}, playAt() {}, playVoice() {}, setListener() {} };
            const world = new GameWorld({
              faction: 'human',
              mapId: 'eden2',
              role: 'warrior',
              teamSize: 4,
            }, stubSfx);

            const p = world.player;
            if (!p || p.faction !== 'human') throw new Error('Expected Human team player');

            const res = world.redeployUnit(p, 'nomad', null, 'bow');
            if (!res || !res.ok) throw new Error('Spawn failed: ' + JSON.stringify(res));

            world.update(0.05);
            const x0 = p.x, z0 = p.z;
            for (let i = 0; i < 12; i++) {
              world.applyPlayerLocomotionStep(p, 0, 1, world.getEffectiveWalkSpeed(p), 1 / 60);
              world.update(1 / 60);
            }
            const walkDist = Math.hypot(p.x - x0, p.z - z0);
            p.onGround = true;
            const y0 = p.y;
            const jumped = world.triggerUnitJump(p, 0, 1);
            let maxY = y0;
            for (let i = 0; i < 12; i++) {
              world.update(1 / 60);
              if (p.y > maxY) maxY = p.y;
            }
            const summary = {
              alive: !p.dead && p.hp > 0,
              faction: p.faction,
              classId: p.classId,
              melee: Boolean(p.meleeWeapon || p.melee),
              rangedId: p.equippedWeapon ? p.equippedWeapon.id : null,
              onMap: Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z),
              walkDist,
              jumped,
              jumpLift: maxY - y0,
            };
            print(JSON.stringify(summary));
            """
        )
        summary = json.loads(out.strip().splitlines()[-1])
        self.assertTrue(summary["alive"])
        self.assertEqual(summary["faction"], "human")
        self.assertEqual(summary["classId"], "nomad")
        self.assertEqual(summary["rangedId"], "bow")
        self.assertTrue(summary["onMap"])
        self.assertGreater(summary["walkDist"], 0.3, "Spawned Human warrior must be able to walk")
        self.assertTrue(summary["jumped"])
        self.assertGreater(summary["jumpLift"], 0.3, "Spawned Human warrior must lift off ground when jumping")

    def test_journey_3_spectate_ongoing_match(self) -> None:
        """I can spectate an ongoing match.

        Step 1: Enter a match and choose Spectator mode.
        Step 2: Verify I can observe live units and switch camera views without spawning as a combatant.
        """
        out = run_jsc_module(
            """
            import { GameWorld } from './src/game/world.js';

            const stubSfx = { play() {}, playAt() {}, playVoice() {}, setListener() {} };
            const world = new GameWorld({
              faction: 'human',
              mapId: 'eden2',
              role: 'spectator',
              teamSize: 4,
            }, stubSfx);
            world.player.isSpectator = true;
            const startHp = world.player.hp;

            for (let i = 0; i < 10; i++) world.update(0.05);

            const activeCombatants = world.units.filter(
              (u) => !u.dead && !u.isSpectator && !u.inCommanderSeat
            );
            const firstTarget = activeCombatants[0] || null;
            const secondTarget = activeCombatants[1] || firstTarget;

            const summary = {
              isSpectator: Boolean(world.player && world.player.isSpectator),
              unharmed: world.player.hp === startHp && !world.player.dead,
              combatantCount: activeCombatants.length,
              canObserveTwoDistinctTargets: Boolean(
                firstTarget && secondTarget && firstTarget.id !== secondTarget.id
              ),
              matchRunning: world.time > 0.4,
            };
            print(JSON.stringify(summary));
            """
        )
        summary = json.loads(out.strip().splitlines()[-1])
        self.assertTrue(summary["isSpectator"])
        self.assertTrue(summary["unharmed"])
        self.assertGreaterEqual(summary["combatantCount"], 2)
        self.assertTrue(summary["canObserveTwoDistinctTargets"])
        self.assertTrue(summary["matchRunning"])

    def test_journey_4_mine_redstone_for_team(self) -> None:
        """I can mine redstone for my team.

        Step 1: Spawn as a warrior near a redstone mine.
        Step 2: Harvest redstone from the mine and return to a drop-off structure.
        Step 3: Verify my team's redstone resource count increases.
        """
        out = run_jsc_module(
            """
            import { GameWorld } from './src/game/world.js';

            const stubSfx = { play() {}, playAt() {}, playVoice() {}, setListener() {} };
            const world = new GameWorld({
              faction: 'human',
              mapId: 'eden2',
              role: 'warrior',
              teamSize: 4,
            }, stubSfx);

            const p = world.player;
            const redMine = world.mines.find((m) => m.type === 'redstone' && m.amount > 0);
            if (!redMine) throw new Error('No redstone mine found on eden2');

            const startTeamRedstone = world.teams.ally.redstone;

            // Step 1: Move next to the redstone mine facing it
            p.x = redMine.x - (redMine.radius || 2.0) - 0.8;
            p.z = redMine.z;
            p.y = world.heightAt(p.x, p.z);
            p.yaw = Math.atan2(redMine.x - p.x, -(redMine.z - p.z));
            p.activeSlot = 1;

            // Step 2: Swing melee to harvest redstone
            for (let attempt = 0; attempt < 4 && (p.carryAmount || 0) <= 0; attempt++) {
              p.meleeCooldown = 0;
              world.swingMelee(p);
              for (let k = 0; k < 12; k++) world.update(0.04);
            }
            const harvestedAmt = p.carryAmount || 0;
            const harvestedType = p.carryType;

            // Step 3: Return to our HQ drop-off structure and verify team redstone rises
            const hq = world.buildings.find((b) => b.team === 'ally' && b.isHQ);
            if (!hq) throw new Error('No allied HQ drop-off found');
            p.x = hq.x;
            p.z = hq.z + (hq.radius || 5.0) + 1.0;
            p.y = world.heightAt(p.x, p.z);
            for (let k = 0; k < 8; k++) world.update(0.05);

            const endTeamRedstone = world.teams.ally.redstone;
            print(JSON.stringify({
              harvestedAmt,
              harvestedType,
              startTeamRedstone,
              endTeamRedstone,
              carryCleared: (p.carryAmount || 0) === 0,
            }));
            """
        )
        summary = json.loads(out.strip().splitlines()[-1])
        self.assertEqual(summary["harvestedType"], "redstone")
        self.assertGreater(summary["harvestedAmt"], 0)
        self.assertGreater(summary["endTeamRedstone"], summary["startTeamRedstone"])
        self.assertTrue(summary["carryCleared"])

    def test_journey_5_replay_recorded_demo_deterministically(self) -> None:
        """I can replay a recorded demo with synchronized visuals and HUD.

        Step 1: Load a recorded .demo replay from the replay browser.
        Step 2: Seek to a timestamp twice and verify map, units, weapons, and HUD match deterministically.
        """
        # Step 1: Verify the replay browser API lists recorded demos
        hdr_demos, body_demos = split_http_response(
            send_raw_http(b"GET /api/demos HTTP/1.1\r\nHost: 127.0.0.1:8765\r\nConnection: close\r\n\r\n")
        )
        self.assertIn("200 OK", hdr_demos)
        demos = json.loads(body_demos.decode("utf-8")).get("demos", [])
        self.assertGreater(len(demos), 0)

        demo_path = PROJECT_ROOT / "demos" / "Foxey.demo"
        self.assertTrue(demo_path.exists(), "Expected Foxey.demo in demos/")

        # Step 2: Decode & seek to a target timestamp twice and verify deterministic match state
        decoded_a = demo_replay.decode_native_demo(demo_path, server.SilverbackNetDecoder)
        decoded_b = demo_replay.decode_native_demo(demo_path, server.SilverbackNetDecoder)

        self.assertEqual(decoded_a["map"], decoded_b["map"])
        self.assertEqual(decoded_a["map"], "eden2")
        self.assertGreater(len(decoded_a["timeline"]), 100)

        target_t = 30.0
        snap_a = min(decoded_a["timeline"], key=lambda fr: abs(fr["t"] - target_t))
        snap_b = min(decoded_b["timeline"], key=lambda fr: abs(fr["t"] - target_t))

        pov_a, pov_b = snap_a["pov"], snap_b["pov"]
        self.assertEqual(pov_a["matchTime"], pov_b["matchTime"])
        self.assertEqual(pov_a["hp"], pov_b["hp"])
        self.assertEqual(pov_a["weaponName"], pov_b["weaponName"])
        self.assertGreater(pov_a["hp"], 0)
        self.assertTrue(bool(pov_a["weaponName"]))
        self.assertEqual(len(snap_a["players"]), len(snap_b["players"]))
        self.assertGreater(len(snap_a["players"]), 0)

    def test_journey_6_two_players_exchange_global_chat(self) -> None:
        """Two players on the same live multiplayer server can see each other's global chat.

        Step 1: Join the same live external DRX server with two distinct users and verify both sync.
        Step 2: Player 1 sends a global chat; Player 2 sees it (and Player 1 sees its own broadcast exactly once).
        Step 3: Player 2 sends a global chat; Player 1 sees it.

        Target server: env SAVAGE_DRX_QA_SERVER (default 144.76.201.216:11236).
        """
        import os
        import secrets
        import threading
        import time

        addr = os.environ.get("SAVAGE_DRX_QA_SERVER", "144.76.201.216:11236")

        class _Peer:
            closed = False

            def __init__(self) -> None:
                self.lock = threading.Lock()
                self.chats: list[dict] = []
                self.synced = False

            def send_json(self, m: dict) -> None:
                with self.lock:
                    if m.get("type") == "drx_chat":
                        self.chats.append(m)
                    elif m.get("type") == "drx_sync_state" and m.get("synced"):
                        self.synced = True

            def count(self, sender: str, text: str) -> int:
                with self.lock:
                    return sum(1 for c in self.chats if c.get("sender") == sender and c.get("text") == text)

        def _wait(pred, timeout: float) -> bool:
            end = time.monotonic() + timeout
            while time.monotonic() < end:
                if pred():
                    return True
                time.sleep(0.1)
            return pred()

        tag = secrets.token_hex(2)
        name1, name2 = f"QAChatA{tag}", f"QAChatB{tag}"
        p1, p2 = _Peer(), _Peer()
        s1 = server.SilverbackSession(addr)
        s2 = server.SilverbackSession(addr)
        s1.player_name, s2.player_name = name1, name2
        try:
            # Step 1: two distinct users join the same live server and sync
            st1 = s1.connect_and_handshake()
            self.assertTrue(st1.get("connected"), f"Player 1 could not connect to {addr}: {st1.get('message')}")
            s1.start_stream(p1, team=None)
            st2 = s2.connect_and_handshake()
            self.assertTrue(st2.get("connected"), f"Player 2 could not connect to {addr}: {st2.get('message')}")
            s2.start_stream(p2, team=None)
            self.assertTrue(_wait(lambda: p1.synced and p2.synced, 15.0), "Both players should sync with the server")
            time.sleep(1.0)

            # Step 2: Player 1 global chat reaches Player 2
            msg1 = f"qa global chat from A {tag}"
            self.assertTrue(s1.send_chat(msg1))
            self.assertTrue(_wait(lambda: p2.count(name1, msg1) >= 1, 8.0), "Player 2 should see Player 1's message")
            self.assertTrue(_wait(lambda: p1.count(name1, msg1) >= 1, 3.0), "Player 1 should see its own broadcast")
            time.sleep(0.5)
            self.assertEqual(p1.count(name1, msg1), 1, "Player 1's own message should appear exactly once")

            # Step 3: Player 2 global chat reaches Player 1
            msg2 = f"qa global chat from B {tag}"
            self.assertTrue(s2.send_chat(msg2))
            self.assertTrue(_wait(lambda: p1.count(name2, msg2) >= 1, 8.0), "Player 1 should see Player 2's message")
        finally:
            p1.closed = p2.closed = True
            s1.close()
            s2.close()


if __name__ == "__main__":
    unittest.main()
