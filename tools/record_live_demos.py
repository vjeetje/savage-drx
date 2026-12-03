#!/usr/bin/env python3
"""Automated Savage DRX live spectator demo recorder for training data generation.

Connects to live external Savage DRX servers with >= --min-players active players,
stays in spectator mode (Team 0), actively follows playing warriors across both teams
via Silverback64's native `trp <clientNum>` chase command, and writes 100% native
`s2demo` v12 (`Silverback64 DRX`) `.demo` files in chunks of up to 15 minutes each.
"""

from __future__ import annotations

import argparse
import collections
import datetime
import hashlib
import json
import math
import os
import re
import signal
import struct
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

ROOT_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT_DIR))

import demo_replay  # noqa: E402
import server  # noqa: E402

DEMOS_DIR = ROOT_DIR / "demos"
MANIFEST_PATH = ROOT_DIR / "training_data" / "live_recorded_demos.json"

_STOP_REQUESTED = False


def _handle_signal(signum: int, _frame: Any) -> None:
    global _STOP_REQUESTED
    _STOP_REQUESTED = True
    print(f"\n[recorder] Signal {signum} received — closing active demo cleanly...", flush=True)


def _ts() -> str:
    return datetime.datetime.now().strftime("%H:%M:%S")


def _slug(text: str, max_len: int = 32) -> str:
    s = re.sub(r"[^A-Za-z0-9_-]+", "_", str(text or "unknown")).strip("_")
    return (s or "unknown")[:max_len]


def _pick_live_server(min_players: int, prefer_addr: str = "") -> dict[str, Any] | None:
    """Query savagedrx.com live server list and select the most populated server >= min_players."""
    res = server.get_drx_server_list()
    srvs = res.get("servers") or []
    candidates: list[dict[str, Any]] = []
    for s in srvs:
        if not isinstance(s, dict):
            continue
        p = int(s.get("playerCount") or 0)
        addr = str(s.get("addr") or "").strip()
        if not addr or p < min_players:
            continue
        candidates.append(s)
    if not candidates:
        return None
    if prefer_addr:
        for c in candidates:
            if str(c.get("addr")) == prefer_addr:
                return c
    # Prefer RTS mode & highest player count
    candidates.sort(
        key=lambda x: (
            1 if str(x.get("mode") or "").upper() == "RTS" else 0,
            int(x.get("playerCount") or 0),
        ),
        reverse=True,
    )
    return candidates[0]


def _lookup_server_players(addr: str) -> int | None:
    try:
        res = server.get_drx_server_list()
        for s in res.get("servers") or []:
            if isinstance(s, dict) and str(s.get("addr") or "").strip() == addr:
                return int(s.get("playerCount") or 0)
    except Exception:
        pass
    return None


class RecordingSilverbackSession(server.SilverbackSession):
    """SilverbackSession subclass that captures verbatim raw StateStrings (0..511) for s2demo headers."""

    def __init__(self, addr: str, hint_map: str = "") -> None:
        super().__init__(addr, hint_map=hint_map)
        self.raw_state_strings: dict[int, bytes] = {}
        self.all_clients: dict[int, dict[str, str]] = {}
        self.client_ss_base: int = 14
        self.last_follow_cid: int | None = None
        self.demo_client_num: int | None = None

    def _parse_reliable_commands(self, body: bytes) -> tuple[str, list[dict[str, str]]]:
        # Capture exact 0..127 client slot from 0x0E SNET_FINISHED_STATE_STRINGS (<u8 client_num><i32 server_time>)
        pos = 0
        n = len(body)
        while pos < n:
            op = body[pos]
            pos += 1
            if op in (0x00, 0x0D):
                continue
            if op == 0x01:
                pos += 1
                if pos < n and body[pos] == 0xFF:
                    pos += 1
                elif pos < n and body[pos] == 0x00 and pos + 1 < n and body[pos + 1] >= 0x20:
                    pos += 1
                end = body.find(b"\x00", pos)
                pos = n if end < 0 else end + 1
            elif op == 0x0A:
                if pos + 2 > n:
                    break
                pos += 2
                end = body.find(b"\x00", pos)
                pos = n if end < 0 else end + 1
            elif op == 0x0B:
                pos += 6
            elif op == 0x0C:
                if pos + 8 > n:
                    break
                _sid, _off, clen = struct.unpack_from("<HIH", body, pos)
                pos += 8 + clen
            elif op == 0x0E:
                if pos + 5 <= n:
                    cnum = int(body[pos])
                    if 0 <= cnum < 128:
                        self.demo_client_num = cnum
                    pos += 5
                else:
                    break
            elif op in (0x09, 0x03, 0x04, 0x05, 0x0F):
                end = body.find(b"\x00", pos)
                pos = n if end < 0 else end + 1
            else:
                break
        return super()._parse_reliable_commands(body)

    def resolve_demo_client_num(self) -> int:
        if self.demo_client_num is not None and 0 <= self.demo_client_num < 128:
            return self.demo_client_num
        if self.local_client_num is not None and 0 <= int(self.local_client_num) < 128:
            return int(self.local_client_num)
        pname = demo_replay.strip_sb_colors(str(self.player_name or "")).lower()
        if pname:
            for cid, ci in self.all_clients.items():
                if demo_replay.strip_sb_colors(str(ci.get("n") or "")).lower() == pname:
                    self.demo_client_num = cid
                    return cid
        return 0

    def _apply_state_string(self, sid: int, raw_txt_ss: str) -> None:
        if 0 <= sid < 512:
            raw_b = raw_txt_ss.encode("latin-1", errors="ignore")
            if raw_b:
                self.raw_state_strings[sid] = raw_b + b"\x00"
            else:
                self.raw_state_strings.pop(sid, None)

        # Auto-detect client SS base (13 or 14) and track all 128 client slots
        if 10 <= sid <= 21 and "\xffn\xfe" in raw_txt_ss and "\xfft\xfe" in raw_txt_ss:
            if sid < self.client_ss_base or not self.all_clients:
                self.client_ss_base = min(self.client_ss_base, sid)

        kv = server.SilverbackNetDecoder.parse_state_string_kv(raw_txt_ss)
        ext_base = self.client_ss_base + 230
        if self.client_ss_base <= sid < self.client_ss_base + 64:
            cid = sid - self.client_ss_base
            if kv and kv.get("n"):
                self.all_clients[cid] = dict(kv)
            else:
                self.all_clients.pop(cid, None)
        elif ext_base <= sid < ext_base + 64:
            cid = 64 + (sid - ext_base)
            if kv and kv.get("n"):
                self.all_clients[cid] = dict(kv)
            else:
                self.all_clients.pop(cid, None)

        super()._apply_state_string(sid, raw_txt_ss)


class NativeDemoWriter:
    """Writes byte-exact Silverback64 DRX s2demo v12 `.demo` files."""

    ENGINE_TAG = b"Silverback64 DRX\x00"

    def __init__(self, final_path: Path, client_num: int, raw_state_strings: dict[int, bytes]) -> None:
        self.final_path = final_path
        self.part_path = final_path.with_suffix(".demo.part")
        self.final_path.parent.mkdir(parents=True, exist_ok=True)
        self.fh = open(self.part_path, "wb")
        self.start_mono = time.monotonic()
        self.pkt_count = 0
        self.frame_count = 0
        self.bytes_written = 0
        self.closed = False

        # Exact Client_StartRecording (silverback.bin 0x74c1b..0x74e88)
        hdr = bytearray()
        hdr += b"s2demo"
        hdr += struct.pack("<II", 12, len(self.ENGINE_TAG))
        hdr += self.ENGINE_TAG
        hdr += struct.pack("<I", int(client_num) & 0xFFFFFFFF)
        for sid in sorted(raw_state_strings.keys()):
            if not (0 <= sid < 512):
                continue
            raw_b = raw_state_strings[sid]
            if not raw_b:
                continue
            if not raw_b.endswith(b"\x00"):
                raw_b = raw_b + b"\x00"
            hdr += struct.pack("<iI", int(sid), len(raw_b))
            hdr += raw_b
        hdr += struct.pack("<i", -1)
        self.fh.write(hdr)
        self.bytes_written += len(hdr)

    def write_packet(self, pkt: bytes, is_frame: bool = False) -> None:
        if self.closed or not pkt:
            return
        elapsed_ms = max(0, int(round((time.monotonic() - self.start_mono) * 1000.0)))
        demo_frame_num = max(self.pkt_count, int(elapsed_ms * 0.5))
        rec = struct.pack("<BIII", 0, demo_frame_num, elapsed_ms, len(pkt)) + pkt
        self.fh.write(rec)
        self.bytes_written += len(rec)
        self.pkt_count += 1
        if is_frame:
            self.frame_count += 1

    def elapsed_sec(self) -> float:
        return max(0.0, time.monotonic() - self.start_mono)

    def close(self, keep: bool = True) -> tuple[bool, Path | None, float, int]:
        if self.closed:
            return (False, None, 0.0, 0)
        self.closed = True
        dur = self.elapsed_sec()
        try:
            # Exact Client_StopRecording (silverback.bin 0x750b0): write 0xFF EOF byte
            self.fh.write(b"\xff")
            self.bytes_written += 1
            self.fh.flush()
            os.fsync(self.fh.fileno())
        finally:
            self.fh.close()
        if keep and self.part_path.is_file() and self.bytes_written >= 8192:
            os.replace(self.part_path, self.final_path)
            return (True, self.final_path, dur, self.bytes_written)
        try:
            self.part_path.unlink(missing_ok=True)
        except OSError:
            pass
        return (False, None, dur, self.bytes_written)


def _append_manifest_entry(entry: dict[str, Any]) -> None:
    MANIFEST_PATH.parent.mkdir(parents=True, exist_ok=True)
    doc: dict[str, Any] = {"demos": []}
    if MANIFEST_PATH.is_file():
        try:
            loaded = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
            if isinstance(loaded, dict) and isinstance(loaded.get("demos"), list):
                doc = loaded
        except Exception:
            pass
    doc["demos"].append(entry)
    doc["updatedAt"] = datetime.datetime.now(datetime.timezone.utc).isoformat()
    doc["totalDemos"] = len(doc["demos"])
    doc["totalDurationSec"] = round(sum(float(d.get("durationSec") or 0.0) for d in doc["demos"]), 1)
    tmp = MANIFEST_PATH.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(doc, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, MANIFEST_PATH)


def _verify_demo_file(path: Path) -> dict[str, Any]:
    """Quickly decode recorded .demo via demo_replay.py to verify integrity & extract summary stats."""
    try:
        dec = demo_replay.decode_native_demo(path, server.SilverbackNetDecoder)
        timeline = dec.get("timeline") or []
        follows: set[str] = set()
        teams_followed: set[int] = set()
        alive_pov_frames = 0
        for fr in timeline:
            pv = fr.get("pov") or {}
            fn = str(pv.get("followName") or "").strip()
            if fn:
                follows.add(fn)
            ft = int(pv.get("team") or 0)
            if ft in (1, 2):
                teams_followed.add(ft)
            if int(pv.get("hp") or 0) > 0:
                alive_pov_frames += 1
        return {
            "verified": len(timeline) >= 20 and float(dec.get("duration") or 0.0) >= 5.0,
            "decodedFrames": int(dec.get("totalFrames") or len(timeline)),
            "decodedDurationSec": round(float(dec.get("duration") or 0.0), 2),
            "alivePovFrames": alive_pov_frames,
            "map": str(dec.get("map") or ""),
            "serverName": str(dec.get("serverName") or ""),
            "followedPlayers": sorted(follows),
            "teamsFollowed": sorted(teams_followed),
            "chatCount": len(dec.get("chatEvents") or []),
            "killCount": len(dec.get("killEvents") or []),
            "schema": dec.get("schema") or {},
        }
    except Exception as exc:
        return {"verified": False, "error": str(exc)}


def _extract_frame_delta_and_num(pkt: bytes) -> tuple[bool, int, int, int, int]:
    """Return (is_frame, op, srv_time_ms, delta_frame, srv_frame) for an unreliable packet."""
    if len(pkt) < 18 or pkt[4] != 0x00:
        return (False, 0, 0, -1, 0)
    f_off = demo_replay._skip_unreliable_cmds(pkt, 5)
    if f_off >= len(pkt):
        return (False, 0, 0, -1, 0)
    op = pkt[f_off]
    if op == 0x05 and f_off + 13 <= len(pkt):
        srv_time_ms, d_frame, srv_frame = struct.unpack_from("<iii", pkt, f_off + 1)
        return (True, op, srv_time_ms, d_frame, srv_frame)
    if op == 0x06 and f_off + 15 <= len(pkt):
        chunk_idx = pkt[f_off + 1]
        if chunk_idx == 1:
            srv_time_ms, d_frame, srv_frame = struct.unpack_from("<iii", pkt, f_off + 3)
            return (True, op, srv_time_ms, d_frame, srv_frame)
        return (True, op, 0, -1, 0)
    return (False, op, 0, -1, 0)


def _decode_ps_and_active_players(
    pkt: bytes,
    cur_ps: dict[str, Any],
    entities_by_id: dict[int, dict[str, Any]],
    frames_ring: dict[int, dict[int, dict[str, Any]]],
    xr_mode: bool = True,
) -> tuple[int, int]:
    """Lightweight decode of SNET_FRAME (0x05) to track chase target (ps1_92), alive players, and movement."""
    if len(pkt) < 18 or pkt[4] != 0x00:
        return (0, -1)
    f_off = demo_replay._skip_unreliable_cmds(pkt, 5)
    if f_off + 13 > len(pkt) or pkt[f_off] != 0x05:
        return (0, -1)
    _srv_time_ms, d_frame, srv_frame = struct.unpack_from("<iii", pkt, f_off + 1)
    pos = f_off + 13
    dec = server.SilverbackNetDecoder
    if pos < len(pkt) and pkt[pos] == 0x04:
        pos += 1
        f_ps1, pos = dec.read_struct_diff(pkt, pos, dec.PLAYER_STATE1_DESC, xr_mode=xr_mode)
        if f_ps1:
            cur_ps.update(f_ps1)
        _, pos = dec.read_struct_diff(pkt, pos, dec.PLAYER_STATE2_DESC, xr_mode=xr_mode)
        pos = dec.skip_net_events(pkt, pos)
    if pos < len(pkt) and pkt[pos] == 0x03:
        pos += 1
        base_snap = frames_ring.get(d_frame) if d_frame > 0 else None
        if base_snap is not None:
            active_ents = {k: dict(v) for k, v in base_snap.items()}
        elif d_frame == 0:
            active_ents = {}
        else:
            active_ents = {k: dict(v) for k, v in entities_by_id.items()}
        while pos + 2 <= len(pkt):
            hdr = struct.unpack_from("<H", pkt, pos)[0]
            pos += 2
            if hdr in (0x4000, 0x2000):
                break
            eid = hdr & 0x03FF
            if hdr & 0x8000:
                active_ents.pop(eid, None)
                continue
            if hdr & 0x1000:
                continue
            f1, p1 = dec.read_struct_diff(pkt, pos, dec.XR_BASE_OBJECT_DESC, xr_mode=xr_mode)
            if p1 <= pos:
                break
            _, pos = dec.read_struct_diff(pkt, p1, dec.XR_BASE_OBJECT2_DESC, xr_mode=xr_mode)
            if hdr & 0x0800:
                _, pos = dec.read_net_events(pkt, pos)
            ent = active_ents.get(eid)
            if ent is None:
                ent = {"id": eid}
                active_ents[eid] = ent
            ent.update(f1)
        entities_by_id.clear()
        entities_by_id.update(active_ents)
        frames_ring[srv_frame] = active_ents
        if len(frames_ring) > 64:
            oldest = sorted(frames_ring.keys())[:-48]
            for old_k in oldest:
                frames_ring.pop(old_k, None)
    return (srv_frame, d_frame)


def _is_alive_player_unit(sess: RecordingSilverbackSession, eid: int, ent: dict[str, Any]) -> bool:
    if not (0 <= eid < 128) or eid not in sess.all_clients:
        return False
    if int(ent.get("health") or 0) <= 0:
        return False
    t_id = int(ent.get("type") or 0)
    t_name = str(sess.object_types.get(t_id) or "").lower()
    if t_name:
        if any(tok in t_name for tok in demo_replay._BUILDING_TYPE_TOKENS):
            return False
        if any(tok in t_name for tok in demo_replay._NON_PROJ_TOKENS):
            return False
    return True


def _choose_next_follow_target(
    sess: RecordingSilverbackSession,
    entities_by_id: dict[int, dict[str, Any]],
    last_positions: dict[int, tuple[float, float, float]],
    recent_targets: collections.deque[int],
    preferred_team: int,
    current_target: int | None,
) -> tuple[int | None, str, int]:
    """Pick the most active alive player to follow in spectator mode, alternating teams for diverse training data."""
    my_cid = sess.resolve_demo_client_num()
    # Gather candidate client IDs from StateStrings (all_clients), excluding commanders & spectators
    cmdr_ids: set[int] = set()
    for tinfo in sess._team_state_strings.values():
        c_raw = str(tinfo.get("c") or "").strip()
        if c_raw.lstrip("-").isdigit():
            c_val = int(c_raw)
            if c_val >= 0:
                cmdr_ids.add(c_val)

    team_by_cid: dict[int, int] = {}
    name_by_cid: dict[int, str] = {}
    for cid, cinfo in sess.all_clients.items():
        if cid == my_cid:
            continue
        t_raw = str(cinfo.get("t") or "0").strip()
        t_val = int(t_raw) if t_raw.isdigit() else 0
        if t_val in (1, 2):
            team_by_cid[cid] = t_val
            name_by_cid[cid] = demo_replay.strip_sb_colors(str(cinfo.get("n") or f"Player{cid}"))

    # Check live spawned warrior entity state for each playing client
    alive_coords: dict[int, tuple[float, float, int]] = {}
    for eid, ent in entities_by_id.items():
        if eid == my_cid or not _is_alive_player_unit(sess, eid, ent):
            continue
        et = int(ent.get("team") or team_by_cid.get(eid, 0) or 0)
        if et in (1, 2):
            px = float(ent.get("pos_x") or 0.0)
            py = float(ent.get("pos_y") or 0.0)
            alive_coords[eid] = (px, py, et)
            if eid not in team_by_cid:
                team_by_cid[eid] = et
                name_by_cid[eid] = f"Client{eid}"

    if not team_by_cid:
        return (None, "", 0)

    # Prefer strictly alive warriors on the battlefield; avoid repeating current_target if others exist
    other_alive = [cid for cid in alive_coords if cid != current_target]
    non_cmdr_all = [cid for cid in team_by_cid if cid not in cmdr_ids and cid != current_target]
    candidate_pool = (
        other_alive
        if other_alive
        else (list(alive_coords.keys()) if alive_coords else (non_cmdr_all or [c for c in team_by_cid if c != current_target] or list(team_by_cid.keys())))
    )

    scored: list[tuple[float, int, str, int]] = []
    for cid in candidate_pool:
        cteam = team_by_cid.get(cid, 0)
        score = 0.0
        if cid in cmdr_ids:
            score -= 40.0
        if cid in alive_coords:
            score += 60.0
            px, py, _ = alive_coords[cid]
            if cid in last_positions:
                lpx, lpy, _ = last_positions[cid]
                dist_moved = math.hypot(px - lpx, py - lpy)
                score += min(30.0, dist_moved * 0.30)
            min_enemy_d = 999999.0
            for oeid, (ox, oy, ot) in alive_coords.items():
                if ot != cteam:
                    d = math.hypot(px - ox, py - oy)
                    if d < min_enemy_d:
                        min_enemy_d = d
            if min_enemy_d < 600.0:
                score += 40.0
            elif min_enemy_d < 1500.0:
                score += 20.0
        if cteam == preferred_team:
            score += 16.0
        if cid == current_target:
            score -= 60.0
        elif cid in recent_targets:
            score -= 14.0 * (list(recent_targets).count(cid))
        scored.append((score, cid, name_by_cid.get(cid, f"Client{cid}"), cteam))

    scored.sort(key=lambda x: -x[0])
    _, best_cid, best_name, best_team = scored[0]
    return (best_cid, best_name, best_team)


def record_session_on_server(
    srv_info: dict[str, Any],
    min_players: int,
    chunk_sec: int,
    switch_sec: int,
    max_chunks: int,
    out_dir: Path,
    min_keep_sec: float = 15.0,
) -> int:
    """Connect as spectator to one live server and record <= chunk_sec chunks while players >= min_players."""
    addr = str(srv_info["addr"])
    hint_map = str(srv_info.get("map") or srv_info.get("svr_world") or "")
    srv_name = demo_replay.strip_sb_colors(str(srv_info.get("name") or addr))
    print(
        f"[{_ts()}] Connecting as spectator to {srv_name} ({addr}, map={hint_map}, players={srv_info.get('playerCount')})...",
        flush=True,
    )

    server.drx_refresh_auth_if_needed(force=False)
    sess = RecordingSilverbackSession(addr, hint_map=hint_map)
    hs = sess.connect_and_handshake(timeout=3.0)
    if not hs.get("connected") or sess.sock is None:
        print(f"[{_ts()}] Handshake failed for {addr}: {hs.get('message')}", flush=True)
        sess.close()
        return 0

    sock = sess.sock
    sock.settimeout(0.08)
    world_name = str(sess.state_strings.get("svr_world") or hint_map or "unknown").strip()
    map_url = str(sess.state_strings.get("svr_mapurl") or "https://sav1maps.savagedrx.com")
    print(f"[{_ts()}] Connected! client_id={sess.client_id} map={world_name} ss={len(sess.raw_state_strings)}", flush=True)

    def _compute_world_sha1(wname: str, murl: str) -> bytes:
        try:
            m_info = server.fetch_and_parse_drx_map(wname, murl)
            if m_info.get("ok") and m_info.get("sha1Hex"):
                return bytes.fromhex(str(m_info["sha1Hex"]))
        except Exception as exc:
            print(f"[{_ts()}] Map hash fetch warning for {wname}: {exc}", flush=True)
        # Fallback for special-char map names (e.g. 'snowsura!') not accepted by SAFE_ID_RE
        try:
            cache_dir = ROOT_DIR / "public" / "assets" / "maps" / "_s2z_cache"
            cache_dir.mkdir(parents=True, exist_ok=True)
            safe_fn = re.sub(r"[^A-Za-z0-9._!+-]", "_", wname) + ".s2z"
            local_s2z = cache_dir / safe_fn
            if not local_s2z.is_file() or local_s2z.stat().st_size < 1024:
                base_u = (murl or "https://savagedrx.com/public/world").rstrip("/")
                url = f"{base_u}/{urllib.parse.quote(wname)}.s2z"
                req = urllib.request.Request(url, headers={"User-Agent": "Silverback64-DRX"})
                with urllib.request.urlopen(req, timeout=20.0) as resp:
                    data = resp.read()
                if len(data) >= 1024:
                    local_s2z.write_bytes(data)
            if local_s2z.is_file() and local_s2z.stat().st_size >= 1024:
                return hashlib.sha1(local_s2z.read_bytes()).digest()
        except Exception as exc2:
            print(f"[{_ts()}] Direct .s2z sha1 fallback failed for {wname}: {exc2}", flush=True)
        return b"\x00" * 20

    world_sha1 = _compute_world_sha1(world_name, map_url)

    def _send_cnet_ok(sha1_bytes: bytes) -> bytes:
        sess.seq_out += 1
        ok_pkt = (
            struct.pack("<IBh", sess.seq_out, 1, sess.client_id)
            + b"\x07"
            + struct.pack("<h", len(sha1_bytes))
            + sha1_bytes
            + b"\x00"
        )
        sock.sendto(ok_pkt, (sess.host, sess.port))
        return ok_pkt

    ok_pkt = _send_cnet_ok(world_sha1)
    ok_sent_at = time.monotonic()

    chunks_saved = 0
    chunk_idx = 0
    writer: NativeDemoWriter | None = None
    waiting_keyframe = True
    keyframe_requested_at = time.monotonic()
    keyframe_wait_started_at = time.monotonic()

    synced = False
    svu_sent = False
    cur_ps: dict[str, Any] = {}
    entities_by_id: dict[int, dict[str, Any]] = {}
    frames_ring: dict[int, dict[int, dict[str, Any]]] = {}
    last_positions: dict[int, tuple[float, float, float]] = {}
    last_pos_sample_at = 0.0

    current_target: int | None = None
    current_target_name = ""
    current_target_team = 0
    target_selected_at = 0.0
    target_idle_since = 0.0
    preferred_team = 1
    recent_targets: collections.deque[int] = collections.deque(maxlen=8)
    followed_in_chunk: set[str] = set()
    chunk_players_peak = int(srv_info.get("playerCount") or 0)

    last_keepalive = 0.0
    last_ok_retry = 0.0
    last_player_check = time.monotonic()
    last_status_log = time.monotonic()
    low_players_since = 0.0
    last_pkt_at = time.monotonic()

    def _finish_chunk(reason: str) -> None:
        nonlocal writer, chunks_saved, waiting_keyframe, keyframe_requested_at, keyframe_wait_started_at, chunk_players_peak
        if writer is None:
            return
        dur = writer.elapsed_sec()
        keep = dur >= min_keep_sec and writer.frame_count >= 40
        saved, final_path, final_dur, nbytes = writer.close(keep=keep)
        writer = None
        waiting_keyframe = True
        keyframe_requested_at = time.monotonic()
        keyframe_wait_started_at = time.monotonic()
        sess.last_srv_frame = 0
        if saved and final_path is not None:
            ver = _verify_demo_file(final_path)
            dec_dur = float(ver.get("decodedDurationSec") or 0.0)
            followed_list = list(ver.get("followedPlayers") or [])
            time_ratio = dec_dur / max(1.0, final_dur)
            quality_ok = (
                bool(ver.get("verified"))
                and len(followed_list) >= 1
                and dec_dur >= max(20.0, min_keep_sec * 0.70)
                and time_ratio >= 0.45
            )
            if not quality_ok:
                try:
                    final_path.unlink(missing_ok=True)
                except OSError:
                    pass
                print(
                    f"[{_ts()}] REJECTED low-quality chunk {final_path.name} "
                    f"(verified={ver.get('verified')}, dec_dur={dec_dur:.1f}s/{final_dur:.1f}s ratio={time_ratio:.2f}, "
                    f"followed={len(followed_list)}, reason={reason})",
                    flush=True,
                )
            else:
                chunks_saved += 1
                print(
                    f"[{_ts()}] SAVED {final_path.name} ({final_dur:.1f}s, {nbytes/1048576:.2f} MB, "
                    f"verified={ver.get('verified')}, frames={ver.get('decodedFrames')}, "
                    f"followed={followed_list}, reason={reason})",
                    flush=True,
                )
                _append_manifest_entry({
                    "filename": final_path.name,
                    "path": str(final_path),
                    "recordedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
                    "serverAddr": addr,
                    "serverName": srv_name,
                    "map": world_name,
                    "durationSec": round(final_dur, 2),
                    "sizeBytes": nbytes,
                    "peakPlayers": chunk_players_peak,
                    "followedPlayers": sorted(followed_in_chunk),
                    "stopReason": reason,
                    **ver,
                })
        else:
            print(
                f"[{_ts()}] Discarded short/empty chunk ({final_dur:.1f}s, {nbytes} bytes, reason={reason})",
                flush=True,
            )
        followed_in_chunk.clear()
        chunk_players_peak = len(sess.all_clients)

    try:
        while not _STOP_REQUESTED:
            if max_chunks > 0 and chunks_saved >= max_chunks:
                break
            now = time.monotonic()

            # Timeout guard if server goes silent
            if now - last_pkt_at > 15.0:
                print(f"[{_ts()}] Server {addr} silent for 15s — disconnecting.", flush=True)
                _finish_chunk("server_timeout")
                break

            # Detect map rotation cleanly
            latest_world = str(sess.state_strings.get("svr_world") or "").strip()
            if latest_world and latest_world != world_name:
                print(f"[{_ts()}] Map changed: {world_name} -> {latest_world}", flush=True)
                _finish_chunk("map_change")
                world_name = latest_world
                map_url = str(sess.state_strings.get("svr_mapurl") or map_url)
                world_sha1 = _compute_world_sha1(world_name, map_url)
                synced = False
                sess.last_srv_frame = 0
                waiting_keyframe = True
                keyframe_requested_at = now
                keyframe_wait_started_at = now
                entities_by_id.clear()
                frames_ring.clear()
                cur_ps.clear()
                current_target = None
                ok_pkt = _send_cnet_ok(world_sha1)
                ok_sent_at = now

            # Retry CNET_OK before initial sync
            if not synced and now - last_ok_retry >= 1.2 and now - ok_sent_at >= 1.2:
                last_ok_retry = now
                try:
                    sock.sendto(ok_pkt, (sess.host, sess.port))
                except OSError:
                    pass
                if now - ok_sent_at > 12.0:
                    print(f"[{_ts()}] Never received SNET_FRAME from {addr} — aborting.", flush=True)
                    break

            # Send 20 Hz CNET_INPUT keepalives (ack_frame = 0 while waiting for chunk keyframe!)
            if now - last_keepalive >= 0.05:
                last_keepalive = now
                saved_frame = sess.last_srv_frame
                if waiting_keyframe:
                    sess.last_srv_frame = 0
                sess.send_input({"yaw": 0.0, "pitch": 0.0, "buttons": 0}, from_user=False)
                if waiting_keyframe:
                    sess.last_srv_frame = saved_frame

            # Flush any auto-commands (auth/anti-cheat responses: svu, sda, tsm, ca)
            if sess._auto_cmds:
                while sess._auto_cmds:
                    cmd = sess._auto_cmds.pop(0)
                    sess.send_reliable_cmd(cmd)

            # Periodic live player-count check (strict >= min_players enforcement!)
            if now - last_player_check >= 30.0:
                last_player_check = now
                ss_players = len(sess.all_clients)
                api_players = _lookup_server_players(addr)
                # Exclude ourselves from player count if listed, or trust max(api, ss_playing)
                my_slot = sess.resolve_demo_client_num()
                playing_cnt = sum(
                    1 for cid, ci in sess.all_clients.items()
                    if cid != my_slot and str(ci.get("t") or "0").strip() in ("1", "2")
                )
                effective_players = max(
                    api_players if api_players is not None else 0,
                    ss_players - (1 if my_slot in sess.all_clients else 0),
                )
                chunk_players_peak = max(chunk_players_peak, effective_players)
                if effective_players < min_players:
                    if low_players_since == 0.0:
                        low_players_since = now
                        print(
                            f"[{_ts()}] Players dropped to {effective_players} (playing={playing_cnt}, api={api_players}) < {min_players}; grace period 30s...",
                            flush=True,
                        )
                    elif now - low_players_since >= 30.0:
                        print(f"[{_ts()}] Players stayed below {min_players} — stopping recording on {addr}.", flush=True)
                        _finish_chunk("players_below_min")
                        break
                else:
                    low_players_since = 0.0

            # Sample entity positions every 2s for movement/AFK detection
            if synced and now - last_pos_sample_at >= 2.0:
                last_pos_sample_at = now
                for eid, ent in entities_by_id.items():
                    if 0 <= eid < 128 and int(ent.get("health") or 0) > 0:
                        px = float(ent.get("pos_x") or 0.0)
                        py = float(ent.get("pos_y") or 0.0)
                        prev = last_positions.get(eid)
                        if eid == current_target and prev is not None:
                            if math.hypot(px - prev[0], py - prev[1]) < 4.0:
                                if target_idle_since == 0.0:
                                    target_idle_since = now
                            else:
                                target_idle_since = 0.0
                        last_positions[eid] = (px, py, now)

            # Spectator player-following controller (`trp <clientNum>`)
            if synced and svu_sent:
                my_slot = sess.resolve_demo_client_num()
                actual_chase = cur_ps.get("ps1_92")
                actual_chase_int = int(actual_chase) if actual_chase is not None else -1
                if 0 <= actual_chase_int < 128 and actual_chase_int != my_slot:
                    cname = demo_replay.strip_sb_colors(
                        str(sess.all_clients.get(actual_chase_int, {}).get("n") or f"Client{actual_chase_int}")
                    )
                    if cname:
                        followed_in_chunk.add(cname)

                cur_ent = entities_by_id.get(current_target) if current_target is not None else None
                cur_dead = bool(
                    current_target is not None
                    and (
                        (cur_ent is not None and int(cur_ent.get("health") or 0) <= 0)
                        or (cur_ps.get("ps1_2") is not None and int(cur_ps.get("ps1_2") or 0) <= 0 and now - target_selected_at > 4.0)
                    )
                )
                cur_idle_too_long = target_idle_since > 0.0 and (now - target_idle_since >= 12.0)
                need_switch = (
                    current_target is None
                    or (now - target_selected_at >= switch_sec)
                    or (cur_dead and now - target_selected_at >= 5.0)
                    or (cur_idle_too_long and now - target_selected_at >= 15.0)
                    or (actual_chase_int != current_target and now - target_selected_at >= 6.0)
                )
                if need_switch and now - target_selected_at >= 3.0:
                    next_cid, next_name, next_team = _choose_next_follow_target(
                        sess, entities_by_id, last_positions, recent_targets, preferred_team, current_target
                    )
                    if next_cid is not None:
                        current_target = next_cid
                        current_target_name = next_name
                        current_target_team = next_team
                        target_selected_at = now
                        target_idle_since = 0.0
                        recent_targets.append(next_cid)
                        preferred_team = 2 if next_team == 1 else 1
                        # Native Silverback64 spectator chase command (`game64.so` CL_ChaseTarget_Cmd -> "trp %i")
                        sess.send_reliable_cmd(f"trp {next_cid}")
                        print(
                            f"[{_ts()}] Following [{next_cid}] {next_name} (team={next_team}, chase_ps92={actual_chase_int})",
                            flush=True,
                        )
                    else:
                        # Fallback: click IN_ATTACK to ask server for SV_ChaseNextPlayer
                        target_selected_at = now
                        sess.send_input({"yaw": 0.0, "pitch": 0.0, "buttons": 1, "deltaMs": 48}, from_user=True)
                        sess.send_input({"yaw": 0.0, "pitch": 0.0, "buttons": 0, "deltaMs": 48}, from_user=True)

            # Split chunk cleanly at chunk_sec (<= 15 min)
            if writer is not None and writer.elapsed_sec() >= chunk_sec:
                _finish_chunk("chunk_duration_reached")
                if max_chunks > 0 and chunks_saved >= max_chunks:
                    break

            # Periodic status heartbeat every 30s
            if now - last_status_log >= 30.0:
                last_status_log = now
                w_info = (
                    f"{writer.final_path.name} {writer.elapsed_sec():.0f}s/{chunk_sec}s "
                    f"({writer.bytes_written/1048576:.2f} MB, {writer.frame_count} frames)"
                    if writer is not None
                    else "waiting_keyframe"
                )
                print(
                    f"[{_ts()}] STATUS map={world_name} clients={len(sess.all_clients)} "
                    f"ents={len(entities_by_id)} chase={cur_ps.get('ps1_92')} ({current_target_name}) "
                    f"pov_hp={cur_ps.get('ps1_2')} | {w_info}",
                    flush=True,
                )

            # Receive next UDP packet
            try:
                pkt, _ = sock.recvfrom(8192)
            except OSError:
                continue

            if not pkt:
                continue
            last_pkt_at = now

            # Ignore out-of-band A2S packets (never written to .demo)
            if len(pkt) >= 5 and pkt[:4] == b"\xff\xff\xff\xff":
                continue

            # Reliable server packet (0x01)
            if len(pkt) > 5 and pkt[4] == 0x01:
                rseq = struct.unpack_from("<I", pkt, 0)[0]
                sess._send_ack(rseq)
                if rseq in sess.seen_reliable_seqs:
                    continue
                sess.seen_reliable_seqs.add(rseq)
                disc_reason, _chats = sess._parse_reliable_commands(pkt[5:])
                if writer is not None:
                    writer.write_packet(pkt, is_frame=False)
                if disc_reason:
                    print(f"[{_ts()}] Server disconnected us: {disc_reason}", flush=True)
                    _finish_chunk(f"disconnect:{disc_reason[:40]}")
                    break
                continue

            # Unreliable server packet (0x00)
            if len(pkt) > 7 and pkt[4] == 0x00:
                is_frame, op, srv_time_ms, d_frame, srv_frame = _extract_frame_delta_and_num(pkt)
                if srv_time_ms > 0:
                    sess._last_srv_time_ms = int(srv_time_ms)
                    sess._last_srv_time_recv_at = now
                if srv_frame > 0:
                    if not synced:
                        synced = True
                        print(f"[{_ts()}] Synced live SNET_FRAME stream (frame #{srv_frame})!", flush=True)
                    if not svu_sent:
                        svu_sent = True
                        uid = int(server._DRX_AUTH.get("uid") or 0)
                        proof = str(server._DRX_AUTH.get("proof") or "")
                        if uid > 0 and proof:
                            sess.send_reliable_cmd(f"svu 10130 {uid} 1 0 0 0 {proof}")
                        else:
                            sess.send_reliable_cmd("svu 10130 0 1")
                        if sess._pending_sdq is not None:
                            ans = (int(sess._pending_sdq) // 10) * 4
                            sess.send_reliable_cmd(f"sda {ans}")

                # Decode lightweight POV/entity state on 0x05 frames for active-player targeting
                if op == 0x05:
                    _decode_ps_and_active_players(pkt, cur_ps, entities_by_id, frames_ring, xr_mode=True)

                # Check whether active gameplay is underway (SS[12] status == 3 GAME_STATUS_NORMAL or >=2 alive player warriors)
                ss12_raw = sess.raw_state_strings.get(12, b"").rstrip(b"\x00").decode("latin-1", errors="ignore")
                ss12_kv = server.SilverbackNetDecoder.parse_state_string_kv(ss12_raw)
                game_status = int(ss12_kv.get("status") or 0) if str(ss12_kv.get("status") or "").isdigit() else 0
                alive_players_now = sum(
                    1 for eid, ent in entities_by_id.items()
                    if _is_alive_player_unit(sess, eid, ent)
                )
                match_active = (game_status == 3) or (alive_players_now >= 2)

                # Start chunk writer ONLY when active match is running AND a clean full keyframe (delta_frame == 0) arrives!
                if writer is None and waiting_keyframe and synced:
                    if not match_active:
                        keyframe_wait_started_at = now
                        # Stay synced & keep requesting keyframes periodically while waiting for lobby/warmup to start
                        if now - keyframe_requested_at >= 10.0:
                            keyframe_requested_at = now
                            print(
                                f"[{_ts()}] Waiting for active match on {world_name} (status={game_status}, alive={alive_players_now}, clients={len(sess.all_clients)})...",
                                flush=True,
                            )
                    elif is_frame and d_frame == 0:
                        chunk_idx += 1
                        ts_tag = datetime.datetime.now().strftime("%Y%m%d_%H%M%S")
                        p_cnt = max(len(sess.all_clients), int(srv_info.get("playerCount") or 0))
                        fname = f"live_{ts_tag}_{_slug(world_name, 24)}_p{p_cnt}_c{chunk_idx:02d}.demo"
                        demo_cnum = sess.resolve_demo_client_num()
                        writer = NativeDemoWriter(out_dir / fname, demo_cnum, sess.raw_state_strings)
                        waiting_keyframe = False
                        chunk_players_peak = p_cnt
                        print(
                            f"[{_ts()}] RECORDING START -> {fname} (keyframe #{srv_frame}, cnum={demo_cnum}, status={game_status}, alive={alive_players_now}, ss={len(sess.raw_state_strings)})",
                            flush=True,
                        )
                    elif now - keyframe_wait_started_at >= 12.0:
                        # Server only streaming delta frames after map rotation/chunk split: reconnect cleanly to force a full keyframe!
                        print(
                            f"[{_ts()}] No full keyframe received within 12s on {world_name} — reconnecting to force clean keyframe...",
                            flush=True,
                        )
                        break
                    elif now - keyframe_requested_at >= 4.0:
                        keyframe_requested_at = now
                        sess.last_srv_frame = 0

                if writer is not None:
                    writer.write_packet(pkt, is_frame=is_frame)

                if not waiting_keyframe and srv_frame > 0:
                    sess.last_srv_frame = srv_frame
    finally:
        _finish_chunk("session_end")
        try:
            # Clean CNET_DISCONNECT
            if sess.sock is not None:
                sess.seq_out += 1
                sess.sock.sendto(
                    struct.pack("<IBh", sess.seq_out, 1, sess.client_id) + b"\x04",
                    (sess.host, sess.port),
                )
        except OSError:
            pass
        sess.close()

    return chunks_saved


def main() -> int:
    parser = argparse.ArgumentParser(description="Continuous Savage DRX live spectator demo recorder")
    parser.add_argument("--min-players", type=int, default=10, help="Only record servers with at least N players (default: 10)")
    parser.add_argument("--chunk-sec", type=int, default=900, help="Max duration per .demo chunk in seconds, <=900 (default: 900 = 15m)")
    parser.add_argument("--switch-sec", type=int, default=55, help="Seconds between rotating followed player (default: 55)")
    parser.add_argument("--max-chunks", type=int, default=0, help="Stop after N newly saved chunks in this run (0 = unlimited)")
    parser.add_argument("--max-total", type=int, default=0, help="Stop once total live_*.demo files in --out-dir reaches N (0 = unlimited)")
    parser.add_argument("--min-keep-sec", type=float, default=15.0, help="Minimum chunk duration in seconds to keep")
    parser.add_argument("--poll-sec", type=int, default=30, help="Seconds between server-list polls when idle (default: 30)")
    parser.add_argument("--prefer-addr", type=str, default="", help="Optional preferred server ip:port")
    parser.add_argument("--out-dir", type=str, default=str(DEMOS_DIR), help="Directory for saved .demo files")
    args = parser.parse_args()

    chunk_sec = max(15, min(900, int(args.chunk_sec)))
    min_players = max(1, int(args.min_players))
    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    signal.signal(signal.SIGINT, _handle_signal)
    signal.signal(signal.SIGTERM, _handle_signal)

    def _existing_live_count() -> int:
        return len(list(out_dir.glob("live_*.demo")))

    print(
        f"[{_ts()}] Savage DRX Live Spectator Recorder starting: "
        f"min_players={min_players}, chunk_sec={chunk_sec}s (<=15m), switch_sec={args.switch_sec}s, "
        f"max_chunks={args.max_chunks or 'unlimited'}, max_total={args.max_total or 'unlimited'} "
        f"(existing={_existing_live_count()}), out_dir={out_dir}",
        flush=True,
    )

    total_saved = 0
    while not _STOP_REQUESTED:
        if args.max_chunks > 0 and total_saved >= args.max_chunks:
            break
        existing_now = _existing_live_count()
        if args.max_total > 0 and existing_now >= args.max_total:
            print(f"[{_ts()}] Reached target of {args.max_total} live demo files ({existing_now} present). Stopping.", flush=True)
            break
        srv = _pick_live_server(min_players=min_players, prefer_addr=args.prefer_addr)
        if srv is None:
            print(f"[{_ts()}] No DRX server with >= {min_players} players right now — sleeping {args.poll_sec}s...", flush=True)
            for _ in range(args.poll_sec):
                if _STOP_REQUESTED:
                    break
                time.sleep(1.0)
            continue

        rem_limits: list[int] = []
        if args.max_chunks > 0:
            rem_limits.append(max(0, args.max_chunks - total_saved))
        if args.max_total > 0:
            rem_limits.append(max(0, args.max_total - existing_now))
        remaining = min(rem_limits) if rem_limits else 0
        if rem_limits and remaining <= 0:
            break
        saved = record_session_on_server(
            srv_info=srv,
            min_players=min_players,
            chunk_sec=chunk_sec,
            switch_sec=max(10, int(args.switch_sec)),
            max_chunks=remaining,
            out_dir=out_dir,
            min_keep_sec=float(args.min_keep_sec),
        )
        total_saved += saved
        if not _STOP_REQUESTED:
            if (args.max_chunks > 0 and total_saved >= args.max_chunks) or (
                args.max_total > 0 and _existing_live_count() >= args.max_total
            ):
                break
            time.sleep(5.0)

    print(
        f"[{_ts()}] Recorder exited cleanly. Saved this run: {total_saved}, total live demos: {_existing_live_count()}",
        flush=True,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
