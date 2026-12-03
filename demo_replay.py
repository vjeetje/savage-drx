#!/usr/bin/env python3
"""Native Savage XR / Savage DRX (.demo / s2demo protocol 12) parser and WebSocket replay engine."""

from __future__ import annotations

import math
import os
import re
import struct
import threading
import time
from pathlib import Path
from typing import Any

DEMOS_DIR = Path(__file__).resolve().parent / "demos"

_UNIT_TYPE_TOKENS = (
    "worker", "nomad", "savage", "legionnaire", "medic", "chaplain",
    "ballista", "catapult", "scavenger", "stalker", "predator",
    "summoner", "behemoth",
    "monkit", "kongor", "bearloth", "oschore", "chiprel", "gerkat",
)
_DEPLOYABLE_TYPE_TOKENS = (
    "landmine", "fire_trap", "snare", "motion_sensor", "relocater", "goodiebag", "ammo_box", "human_ammo_pack",
)
_PS_STATE_KEYS = tuple(f"ps1_{si}" for si in range(98, 106))
_PS_INV_KEYS = tuple((idx, f"ps1_{73 + idx}", f"ps1_{57 + idx}") for idx in range(16))
_ENT_STATE_KEYS = tuple(f"state{si}" for si in range(8))
_ENT_STATE_SET = frozenset(_ENT_STATE_KEYS)

_BUILDING_TYPE_TOKENS = (
    "stronghold", "lair", "armory", "arsenal", "garrison", "lab", "research",
    "siege", "tower", "outpost", "nexus", "arcana", "spire", "sanctuary",
    "charmshrine", "monastery", "factory", "shrine", "burrow", "gateway",
    "spawnflag",
)
_PROJ_TYPE_TOKENS = (
    "bolt", "arrow", "missile", "fireball", "rocket", "bomb", "grenade",
    "plasma", "lightning", "coil", "flux", "mortar", "boulder", "poison",
    "spore", "venom", "strata", "entropy", "tempest", "blaze", "projectile",
    "repeater", "scatter", "discharger", "sniper", "pulse", "spear",
    "bow", "crossbow", "launcher", "weapon", "rabid", "fire1", "fire2", "fire3",
)
_NON_PROJ_TOKENS = (
    "gold_mine", "redstone_mine", "_mine", "prop_", "tree", "goodie", "spawnflag", "npc_",
)

# Official Silverback64 GoalNames table (game64.so 0x2d74a0, stride 0x100)
_GOAL_NAMES: dict[int, str] = {
    1: "Mine Resources",
    2: "Drop off Resources",
    3: "Attack",
    4: "Defend",
    5: "Follow",
    6: "Travel to",
    7: "Construct",
    8: "Repair",
    9: "Run away",
    10: "Enter Building",
    11: "Enter Transport",
    13: "Enter Mine",
}


def strip_sb_colors(text: str) -> str:
    s = str(text or "")
    s = re.sub(r"\^clan\s+\d+\^", "", s, flags=re.IGNORECASE)
    s = re.sub(r"\^[0-9]{3}", "", s)
    s = re.sub(r"\^.", "", s)
    return s.strip()


def sanitize_demo_filename(name: str) -> str:
    base = os.path.basename(str(name or "").strip())
    clean = re.sub(r"[^A-Za-z0-9._()\-]", "_", base)
    if not clean.lower().endswith(".demo"):
        clean += ".demo"
    return clean[:96]


def _read_demo_header_and_ss(data: bytes) -> tuple[str, int, dict[int, str], int]:
    if len(data) < 20 or data[:6] != b"s2demo":
        raise ValueError("Not a valid s2demo binary file")
    _ver, slen = struct.unpack_from("<II", data, 6)
    if slen <= 0 or slen > 128 or 14 + slen + 4 > len(data):
        raise ValueError("Invalid s2demo engine header")
    engine = data[14 : 14 + slen].rstrip(b"\x00").decode("latin1", "replace")
    off = 14 + slen
    client_num = struct.unpack_from("<I", data, off)[0]
    off += 4
    ss: dict[int, str] = {}
    while off + 4 <= len(data):
        sid = struct.unpack_from("<i", data, off)[0]
        if sid == -1:
            off += 4
            break
        if off + 8 > len(data):
            break
        slen2 = struct.unpack_from("<I", data, off + 4)[0]
        if slen2 > len(data) - (off + 8):
            break
        ss[sid] = data[off + 8 : off + 8 + slen2].decode("latin1", "replace").rstrip("\x00")
        off += 8 + slen2
    return engine, client_num, ss, off


def _parse_kv_string(raw: str) -> dict[str, str]:
    out: dict[str, str] = {}
    for tok in raw.split("\xff"):
        if "\xfe" in tok:
            k, v = tok.split("\xfe", 1)
            out[k] = v
    return out


def list_native_demos(demos_dir: Path = DEMOS_DIR) -> list[dict[str, Any]]:
    demos_dir.mkdir(parents=True, exist_ok=True)
    items: list[dict[str, Any]] = []
    for p in sorted(demos_dir.glob("*.demo")):
        try:
            head = p.read_bytes()[:65536]
            engine, client_num, ss, _ = _read_demo_header_and_ss(head)
            s0 = _parse_kv_string(ss.get(0, ""))
            world_name = s0.get("svr_world", "eden2") or "eden2"
            server_name = strip_sb_colors(s0.get("svr_name", ""))
            items.append({
                "filename": p.name,
                "size": p.stat().st_size,
                "engine": engine,
                "map": world_name,
                "serverName": server_name,
                "clientNum": client_num,
            })
        except Exception:
            continue
    return items


def save_uploaded_demo(filename: str, raw_bytes: bytes, demos_dir: Path = DEMOS_DIR) -> dict[str, Any]:
    if not raw_bytes or len(raw_bytes) < 24 or raw_bytes[:6] != b"s2demo":
        return {"ok": False, "error": "Invalid file: must be a native Savage XR/DRX s2demo (.demo) file."}
    if len(raw_bytes) > 50 * 1024 * 1024:
        return {"ok": False, "error": "Demo file exceeds 50 MB limit."}
    demos_dir.mkdir(parents=True, exist_ok=True)
    safe_name = sanitize_demo_filename(filename)
    dest = demos_dir / safe_name
    dest.write_bytes(raw_bytes)
    engine, client_num, ss, _ = _read_demo_header_and_ss(raw_bytes[:65536])
    s0 = _parse_kv_string(ss.get(0, ""))
    return {
        "ok": True,
        "filename": safe_name,
        "size": len(raw_bytes),
        "engine": engine,
        "map": s0.get("svr_world", "eden2") or "eden2",
        "serverName": re.sub(r"\^.", "", s0.get("svr_name", "")).strip(),
        "clientNum": client_num,
    }


def _decode_sb_base255_u16_list(payload: bytes) -> list[int]:
    """Decode Silverback SV_SendCommanderTeamResources (game64.so 0x20b360) base-255 0xFF-zero-escaped u16 array."""
    vals: list[int] = []
    for i in range(0, len(payload) - 1, 2):
        lo = 0 if payload[i] == 0xFF else payload[i]
        hi = 0 if payload[i + 1] == 0xFF else payload[i + 1]
        vals.append(lo + hi * 255)
    return vals


def _parse_unreliable_cmds(pkt: bytes, start: int = 5) -> tuple[int, list[int] | None]:
    """Advance past leading 0x01 unreliable server commands (<0x01><chan><cstring>\\x00), extracting live `tr` / `tres` team resources."""
    cur = start
    n = len(pkt)
    tr_vals: list[int] | None = None
    while cur < n and pkt[cur] == 0x01:
        z = pkt.find(b"\x00", cur + 2)
        if z < 0:
            return n, tr_vals
        raw_cmd = pkt[cur + 2 : z]
        if raw_cmd.startswith((b"\xfftr ", b"tr ")):
            sep_idx = raw_cmd.find(b" ")
            if sep_idx >= 0:
                decoded = _decode_sb_base255_u16_list(raw_cmd[sep_idx + 1 :])
                if len(decoded) >= 2:
                    tr_vals = decoded
        elif raw_cmd.startswith((b"\xfftres ", b"tres ")):
            sep_idx = raw_cmd.find(b" ")
            if sep_idx >= 0:
                toks = raw_cmd[sep_idx + 1 :].decode("latin1", "replace").split()
                if len(toks) >= 2 and all(tk.lstrip("-").isdigit() for tk in toks[:2]):
                    tr_vals = [int(tk) for tk in toks if tk.lstrip("-").isdigit()]
        cur = z + 1
    return cur, tr_vals


def _skip_unreliable_cmds(pkt: bytes, start: int = 5) -> int:
    """Advance past one or more leading 0x01 unreliable server commands (<0x01><chan><cstring>\\x00) to find embedded 0x05/0x06 frames."""
    cur, _ = _parse_unreliable_cmds(pkt, start)
    return cur


def _detect_demo_schema(decoder_cls: Any, data: bytes, off0: int, engine: str) -> tuple[bool, bool, bool]:
    """Auto-detect (xr_mode, has_ps2, has_obj2) across Silverback 2e, early-2012 XR, 2012-2019 XR, and 2020+ XR/DRX."""
    if "XR" not in engine and "DRX" not in engine:
        return (True, False, False)
    best = (True, True, True)
    best_score = -999999
    for has_ps2, has_obj2 in ((True, True), (True, False), (False, False)):
        off = off0
        clean = 0
        bad_hp = 0
        seen = 0
        while off < len(data) and seen < 30:
            rt = data[off]
            off += 1
            if rt != 0 or off + 12 > len(data):
                break
            _, _, plen = struct.unpack_from("<III", data, off)
            off += 12
            if plen > len(data) - off:
                break
            pkt = data[off : off + plen]
            off += plen
            if len(pkt) < 18 or pkt[4] != 0:
                continue
            f_off = _skip_unreliable_cmds(pkt, 5)
            if f_off + 13 > len(pkt) or pkt[f_off] != 0x05:
                continue
            seen += 1
            cur = f_off + 13
            if cur < len(pkt) and pkt[cur] == 0x04:
                cur += 1
                _, cur = decoder_cls.read_struct_diff(pkt, cur, decoder_cls.PLAYER_STATE1_DESC, xr_mode=True)
                if has_ps2:
                    _, cur = decoder_cls.read_struct_diff(pkt, cur, decoder_cls.PLAYER_STATE2_DESC, xr_mode=True)
                cur = decoder_cls.skip_net_events(pkt, cur)
            if cur >= len(pkt) or pkt[cur] != 0x03:
                continue
            pos = cur + 1
            while pos + 2 <= len(pkt):
                h = struct.unpack_from("<H", pkt, pos)[0]
                pos += 2
                if h in (0x4000, 0x2000):
                    if pos == len(pkt):
                        clean += 1
                    break
                if h & 0x9000:
                    continue
                f1, p1 = decoder_cls.read_struct_diff(pkt, pos, decoder_cls.XR_BASE_OBJECT_DESC, xr_mode=True)
                if p1 <= pos:
                    break
                if has_obj2:
                    _, pos = decoder_cls.read_struct_diff(pkt, p1, decoder_cls.XR_BASE_OBJECT2_DESC, xr_mode=True)
                else:
                    pos = p1
                if h & 0x0800:
                    _, pos = decoder_cls.read_net_events(pkt, pos)
                if "health" in f1 and not (0 <= f1["health"] <= 100000):
                    bad_hp += 1
        score = clean * 10 - bad_hp * 5
        if score > best_score:
            best_score = score
            best = (True, has_ps2, has_obj2)
    return best


_NATIVE_DEMO_DECODE_CACHE: dict[tuple[Any, ...], dict[str, Any]] = {}


def decode_native_demo(
    path: Path,
    decoder_cls: Any,
    world_scale: float = 0.05,
    world_half: float | None = None,
    map_fetcher: Any = None,
) -> dict[str, Any]:
    """Decode an entire native .demo file into indexed timestamped snapshots for smooth playback & scrubbing."""
    cache_key: tuple[Any, ...] | None = None
    if map_fetcher is None:
        try:
            st = path.stat()
            cache_key = (str(path.resolve()), st.st_mtime_ns, st.st_size, world_scale, world_half, getattr(decoder_cls, "__name__", ""))
            cached = _NATIVE_DEMO_DECODE_CACHE.get(cache_key)
            if cached is not None:
                return cached
        except OSError:
            cache_key = None
    data = path.read_bytes()
    engine, client_num, ss, off = _read_demo_header_and_ss(data)
    xr_mode, has_ps2, has_obj2 = _detect_demo_schema(decoder_cls, data, off, engine)

    s0 = _parse_kv_string(ss.get(0, ""))
    world_name = s0.get("svr_world", "eden2") or "eden2"
    server_name = re.sub(r"\^.", "", s0.get("svr_name", "")).strip()
    map_url = s0.get("svr_mapurl", "https://sav1maps.savagedrx.com")

    if world_half is None:
        _map_half_overrides = {
            "alpinevalley": 320.0,
            "blood_fixed": 240.0,
            "chevalier1v6": 320.0,
            "crossroads": 320.0,
            "epoch": 240.0,
            "frayish": 240.0,
            "glacierpeak": 320.0,
            "glacierpoint": 320.0,
            "greenscreen_chiprels": 160.0,
            "guardian": 240.0,
            "savagegrounds1_fixed": 320.0,
            "tuskanflats": 320.0,
            "tropical": 240.0,
            "benchmark": 80.0,
            "xr_3_deadlock2": 240.0,
            "xr_3_duskhills": 160.0,
            "xr_transsylvania": 240.0,
        }
        w_key = str(world_name or "").lower()
        world_half = _map_half_overrides.get(w_key, 160.0)
        map_fetched_ok = False
        if map_fetcher is not None:
            try:
                m_info = map_fetcher(world_name, map_url)
                if isinstance(m_info, dict) and m_info.get("ok") and m_info.get("worldHalf"):
                    world_half = float(m_info["worldHalf"])
                    map_fetched_ok = True
            except Exception:
                pass
        if (not map_fetched_ok) and (w_key not in _map_half_overrides):
            # Auto-infer Silverback map grid half-width when .s2z is unhosted by scanning ps1_1/ps1_2
            probe_ps: dict[str, Any] = {}
            max_m = 0.0
            p_pos = off
            p_cnt = 0
            while p_pos < len(data) and p_cnt < 180:
                prt = data[p_pos]
                p_pos += 1
                if prt != 0 or p_pos + 12 > len(data):
                    break
                _, _, pplen = struct.unpack_from("<III", data, p_pos)
                p_pos += 12
                if pplen > len(data) - p_pos:
                    break
                ppkt = data[p_pos : p_pos + pplen]
                p_pos += pplen
                if len(ppkt) < 18 or ppkt[4] != 0:
                    continue
                pf_off = _skip_unreliable_cmds(ppkt, 5)
                if pf_off + 13 > len(ppkt) or ppkt[pf_off] != 0x05:
                    continue
                p_cnt += 1
                pcur = pf_off + 13
                if pcur < len(ppkt) and ppkt[pcur] == 0x04:
                    pcur += 1
                    pd, _ = decoder_cls.read_struct_diff(ppkt, pcur, decoder_cls.PLAYER_STATE1_DESC, xr_mode=xr_mode)
                    probe_ps.update(pd)
                    for pk in ("ps1_1", "ps1_2"):
                        pv = probe_ps.get(pk)
                        if pv is not None and 0.0 < float(pv) * world_scale < 1200.0:
                            max_m = max(max_m, float(pv) * world_scale)
            for cand_wh in (160.0, 240.0, 320.0, 400.0, 480.0):
                if max_m <= cand_wh * 2.0 + 1.0:
                    world_half = cand_wh
                    break

    obj_types: dict[int, str] = {}
    for k, v in _parse_kv_string(ss.get(3, "")).items():
        if k.isdigit():
            obj_types[int(k)] = v

    # Deterministic client state string base: ST_CLIENT_INFO = ST_TIME_OF_DAY + 1
    # (14 on 2020+ XR/DRX matching game64.so CL_StateStringModified 0x12a708, 13 on 2005-2019 XR/2.00e).
    # Anchoring on ST_TIME_OF_DAY/ST_GAME_STATE prevents -1/-2 slot shifts when client 0 is empty at demo start.
    ss11 = ss.get(11, "")
    ss12 = ss.get(12, "")
    ss13 = ss.get(13, "")
    if "\xffstart\xfe" in ss13 or "\xffstatus\xfe" in ss12:
        client_ss_base = 14
    elif "\xffstart\xfe" in ss12 or "\xffstatus\xfe" in ss11:
        client_ss_base = 13
    else:
        client_ss_base = 14
        for probe_sid in range(10, 22):
            raw_p = ss.get(probe_sid, "")
            if "\xffn\xfe" in raw_p and "\xfft\xfe" in raw_p:
                client_ss_base = probe_sid
                break

    s1_kv = _parse_kv_string(ss.get(1, ""))
    s_all_lower = {k.lower(): v for d_kv in (s0, s1_kv) for k, v in d_kv.items()}
    try:
        sep_version = int(float(s_all_lower.get("sv_sepversion", "0") or 0))
    except Exception:
        sep_version = 0
    enable_squads = str(s_all_lower.get("sv_enablesquads", "0") or "0").strip() in ("1", "true", "yes")
    ext_ss_base = client_ss_base + 230
    is_128_players = bool(
        s1_kv.get("svr_128playerSupport") == "1"
        or client_num >= 64
        or any(ext_ss_base <= sid < ext_ss_base + 64 and "\xffn\xfe" in raw_s for sid, raw_s in ss.items())
    )
    max_clients = 128 if is_128_players else 64

    clients: dict[int, dict[str, str]] = {}
    for cid in range(64):
        raw = ss.get(client_ss_base + cid, "")
        if raw:
            d = _parse_kv_string(raw)
            if d.get("n"):
                clients[cid] = d
    if is_128_players:
        for cid in range(64, 128):
            raw = ss.get(ext_ss_base + (cid - 64), "")
            if raw:
                d = _parse_kv_string(raw)
                if d.get("n"):
                    clients[cid] = d

    team_commanders: dict[int, int] = {1: -1, 2: -1}
    team_stats: dict[int, dict[str, int]] = {1: {"g": 0, "s": 0}, 2: {"g": 0, "s": 0}}
    has_live_tr: dict[int, bool] = {1: False, 2: False}
    for _tsid, raw_ts in ss.items():
        if "\xffr\xfe" in raw_ts and "\xffc\xfe" in raw_ts:
            tkv = _parse_kv_string(raw_ts)
            try:
                tr = int(tkv.get("r", -1))
                tc = int(tkv.get("c", -1))
                if tr in (1, 2):
                    team_commanders[tr] = tc
            except ValueError:
                pass
        elif _tsid in (437, 438) and ("\xffg\xfe" in raw_ts or "\xffs\xfe" in raw_ts):
            tkv = _parse_kv_string(raw_ts)
            tidx = 1 if _tsid == 437 else 2
            team_stats[tidx].update({
                k: int(v) for k, v in tkv.items()
                if k in ("g", "s", "k", "d", "b", "o", "t", "a") and str(v).lstrip("-").isdigit()
            })

    big_str_bufs: dict[int, bytearray] = {}
    big_str_expected: dict[int, int] = {}

    def _apply_state_string(cand_sid: int, ss_str: str) -> None:
        if not ss_str:
            return
        kv = _parse_kv_string(ss_str)
        if not kv:
            return
        if cand_sid == 3:
            for ok_k, ok_v in kv.items():
                if ok_k.isdigit() and ok_v:
                    obj_types[int(ok_k)] = ok_v
            type_class_cache.clear()
        elif kv.get("n") and "t" in kv:
            if client_ss_base <= cand_sid < client_ss_base + 64:
                clients[cand_sid - client_ss_base] = kv
                clients_dirty[0] = True
            elif is_128_players and ext_ss_base <= cand_sid < ext_ss_base + 64:
                clients[64 + (cand_sid - ext_ss_base)] = kv
                clients_dirty[0] = True
        elif "r" in kv and "c" in kv:
            try:
                tr = int(kv["r"])
                tc = int(kv["c"])
                if tr in (1, 2):
                    team_commanders[tr] = tc
            except ValueError:
                pass
        elif cand_sid in (437, 438) and ("g" in kv or "s" in kv or "k" in kv):
            tidx = 1 if cand_sid == 437 else 2
            # ss[437/438] (ST_TEAM_STATS) stores cumulative mined gold/stone; never clobber live spendable `tr` resources!
            allowed_keys = ("k", "d", "b", "o", "t", "a") if has_live_tr.get(tidx) else ("g", "s", "k", "d", "b", "o", "t", "a")
            team_stats[tidx].update({
                k: int(v) for k, v in kv.items()
                if k in allowed_keys and str(v).lstrip("-").isdigit()
            })

    clients_dirty = [True]
    sorted_clients: list[tuple[int, str, int, dict[str, str]]] = []
    frames_ring: dict[int, dict[int, dict[str, Any]]] = {}
    frame_id_at_slot: dict[int, int] = {}
    entities: dict[int, dict[str, Any]] = {}
    pending_frame = 0
    pending_chunk = 0
    pending_ents: dict[int, dict[str, Any]] | None = None

    timeline: list[dict[str, Any]] = []
    death_timestamps: list[dict[str, Any]] = []
    pending_chats: list[dict[str, str]] = []
    chat_events: list[dict[str, Any]] = []
    kill_events: list[dict[str, Any]] = []
    cmd_waypoints: dict[int, dict[str, Any]] = {}
    off_waypoints: dict[int, dict[str, Any]] = {}
    first_t_ms: int | None = None
    cur_svt_ms: int | None = None
    last_svt_t2_ms: int | None = None
    last_emit_ms = -1000

    type_class_cache: dict[tuple[bool, int], tuple[str, bool, bool, bool, bool]] = {}

    def _classify_type(is_client_slot: bool, t_id: int) -> tuple[str, bool, bool, bool, bool]:
        key = (is_client_slot, t_id)
        cached = type_class_cache.get(key)
        if cached is not None:
            return cached
        t_name = "" if t_id == 0 else obj_types.get(t_id, "")
        t_low = t_name.lower()
        is_wep_proj = t_low.endswith("_weapon") or t_low.endswith("_proj")
        is_unit = bool(t_name) and (not is_wep_proj) and (is_client_slot or any(tok in t_low for tok in _UNIT_TYPE_TOKENS))
        is_bldg = (not is_unit) and (not is_wep_proj) and (
            t_low == "spawnflag"
            or (t_low.startswith(("human_", "beast_")) and any(tok in t_low for tok in _BUILDING_TYPE_TOKENS))
        )
        is_dep = (not is_unit) and (not is_bldg) and (not is_wep_proj) and bool(t_low) and any(tok in t_low for tok in _DEPLOYABLE_TYPE_TOKENS)
        is_proj = (
            (not is_unit)
            and (not is_bldg)
            and (not is_dep)
            and bool(t_low)
            and (not any(nt in t_low for nt in _NON_PROJ_TOKENS))
            and (is_wep_proj or any(tok in t_low for tok in _PROJ_TYPE_TOKENS))
        )
        res = (t_name, is_unit, is_bldg, is_dep, is_proj)
        type_class_cache[key] = res
        return res

    def _compact(e: dict[str, Any]) -> dict[str, Any]:
        c = e.get("_c")
        if c is not None:
            return c
        c = {
            "id": e.get("id"),
            "x": e.get("x"),
            "y": e.get("y", 0.0),
            "z": e.get("z"),
            "yaw": e.get("yaw", round(math.pi, 4)),
            "pitch": e.get("pitch", 0.0),
            "typeName": e.get("typeName", ""),
            "weapon": int(e.get("weapon") or 0),
            "weaponName": str(e.get("weaponName") or ""),
            "team": int(e.get("team") or 1),
            "hp": int(e.get("hp", 250)),
            "maxHp": int(e.get("maxHp", 250)),
            "isMoving": bool(e.get("isMoving")),
            "vel_x": float(e.get("vel_x") or 0.0),
            "vel_y": float(e.get("vel_y") or 0.0),
            "vel_z": float(e.get("vel_z") or 0.0),
            "anim": int(e.get("anim") or 0),
            "anim2": int(e.get("anim2") or 0),
            "flags": int(e.get("objflags") or 0),
            "exflags": int(e.get("exflags") or 0),
        }
        if "bmin_x" in e or "bmin_y" in e or "bmin_z" in e:
            c["bmin"] = [
                round(float(e.get("bmin_x") or 0.0), 2),
                round(float(e.get("bmin_y") or 0.0), 2),
                round(float(e.get("bmin_z") or 0.0), 2),
            ]
        if "scale" in e and float(e.get("scale") or 0.0) > 0.0:
            c["scale"] = round(float(e["scale"]), 3)
        if has_obj2:
            o2_compact = {
                k: v for k, v in e.items()
                if k.startswith("o2_") and v not in (0, 0.0, None)
            }
            if o2_compact:
                c["obj2"] = o2_compact
        e["_c"] = c
        return c

    cur_ps: dict[str, Any] = {}
    cur_ps2: dict[str, Any] = {}
    last_complete_frame = -1
    non_client_dirty = True
    prev_unit_ents: list[dict[str, Any]] = []
    prev_bldg_ents: list[dict[str, Any]] = []
    prev_dep_ents: list[dict[str, Any]] = []
    prev_proj_ents: list[dict[str, Any]] = []
    prev_mine_ents: list[dict[str, Any]] = []
    prev_unnamed_players: list[dict[str, Any]] = []

    while off < len(data):
        rt = data[off]
        off += 1
        if rt == 255 or rt != 0 or off + 12 > len(data):
            break
        _t1, t2_ms, plen = struct.unpack_from("<III", data, off)
        off += 12
        if plen > len(data) - off:
            break
        pkt = data[off : off + plen]
        off += plen
        if len(pkt) < 6:
            continue
        if pkt[4] != 0:
            raw_body = pkt[5:]
            # Parse reliable 0x0A small state strings and reassemble 0x0B/0x0C big state strings
            bpos = 0
            n_body = len(raw_body)
            while bpos < n_body:
                bop = raw_body[bpos]
                if bop == 0x0A and bpos + 4 <= n_body:
                    cand_sid = struct.unpack_from("<H", raw_body, bpos + 1)[0]
                    if raw_body[bpos + 3] == 0xFF:
                        end_z = raw_body.find(0, bpos + 3)
                        if end_z == -1:
                            end_z = n_body
                        ss_str = raw_body[bpos + 3 : end_z].decode("latin1", "replace")
                        _apply_state_string(cand_sid, ss_str)
                        bpos = end_z + 1
                        continue
                elif bop == 0x0B and bpos + 7 <= n_body:
                    cand_sid, total_len = struct.unpack_from("<HI", raw_body, bpos + 1)
                    if total_len <= 262144:
                        buf = big_str_bufs.get(cand_sid)
                        if buf is not None and len(buf) >= max(1, total_len - 1):
                            raw_s = bytes(buf[:total_len]).rstrip(b"\x00").decode("latin1", "replace")
                            _apply_state_string(cand_sid, raw_s)
                            big_str_bufs.pop(cand_sid, None)
                            big_str_expected.pop(cand_sid, None)
                        else:
                            big_str_expected[cand_sid] = total_len
                            if buf is None:
                                big_str_bufs[cand_sid] = bytearray()
                        bpos += 7
                        continue
                elif bop == 0x0C and bpos + 9 <= n_body:
                    cand_sid, chunk_off, chunk_len = struct.unpack_from("<HIH", raw_body, bpos + 1)
                    if chunk_off <= 262144 and bpos + 9 + chunk_len <= n_body:
                        chunk_bytes = raw_body[bpos + 9 : bpos + 9 + chunk_len]
                        buf = big_str_bufs.setdefault(cand_sid, bytearray())
                        end_off = chunk_off + chunk_len
                        if end_off > len(buf):
                            buf.extend(b"\x00" * (end_off - len(buf)))
                        buf[chunk_off:end_off] = chunk_bytes
                        exp_len = big_str_expected.get(cand_sid)
                        if exp_len is not None and len(buf) >= max(1, exp_len - 1):
                            raw_s = bytes(buf[:exp_len]).rstrip(b"\x00").decode("latin1", "replace")
                            _apply_state_string(cand_sid, raw_s)
                            big_str_bufs.pop(cand_sid, None)
                            big_str_expected.pop(cand_sid, None)
                        bpos += 9 + chunk_len
                        continue
                elif bop == 0x01 and bpos + 4 <= n_body:
                    # Reliable server message: 0x01 <chan> <sender_cid> <cstring>\x00
                    w_end = raw_body.find(0, bpos + 3)
                    if w_end == -1:
                        w_end = n_body
                    w_sender = raw_body[bpos + 2]
                    w_msg = raw_body[bpos + 3 : w_end].decode("latin1", "replace").strip()
                    if w_msg.startswith(("wayobj ", "waypos ", "waydone", "waycancel")):
                        w_parts = w_msg.split()
                        w_cmd = w_parts[0]
                        if len(w_parts) >= 2 and w_parts[1].lstrip("-").isdigit():
                            w_tgt = int(w_parts[1])
                            w_t_team = 0
                            try:
                                w_t_team = int(clients.get(w_tgt, {}).get("t") or 0)
                            except (ValueError, TypeError):
                                w_t_team = 0
                            is_cmd_wp = (w_sender > 127) or (w_t_team in (1, 2) and w_sender == team_commanders.get(w_t_team))
                            wp_store = cmd_waypoints if is_cmd_wp else off_waypoints
                            if w_cmd in ("waydone", "waycancel"):
                                wp_store.pop(w_tgt, None)
                            elif w_cmd == "wayobj" and len(w_parts) >= 5:
                                try:
                                    w_oid = int(w_parts[2])
                                    w_gid = int(w_parts[4])
                                    if w_gid > 0:
                                        wp_store[w_tgt] = {
                                            "goalId": w_gid,
                                            "goal": _GOAL_NAMES.get(w_gid, ""),
                                            "objId": w_oid,
                                            "x": None,
                                            "z": None,
                                        }
                                except ValueError:
                                    pass
                            elif w_cmd == "waypos" and len(w_parts) >= 5:
                                try:
                                    w_sx = float(w_parts[2]) * world_scale - world_half
                                    w_sz = world_half - float(w_parts[3]) * world_scale
                                    w_gid = int(w_parts[4])
                                    if w_gid > 0:
                                        wp_store[w_tgt] = {
                                            "goalId": w_gid,
                                            "goal": _GOAL_NAMES.get(w_gid, ""),
                                            "objId": -1,
                                            "x": round(w_sx, 2),
                                            "z": round(w_sz, 2),
                                        }
                                except ValueError:
                                    pass
                bpos += 1
            body_txt = raw_body.decode("latin1", "replace")
            for seg in body_txt.split("\x00"):
                s = seg.strip()
                if not s:
                    continue
                if "\xffn\xfe" in s and "\xfft\xfe" in s:
                    kv = _parse_kv_string(s)
                    if kv.get("n"):
                        clean_n = strip_sb_colors(kv["n"])
                        for ecid, ecinfo in clients.items():
                            if strip_sb_colors(ecinfo.get("n", "")) == clean_n:
                                clients[ecid].update(kv)
                                clients_dirty[0] = True
                                break
                elif "chat " in s or "tchat " in s or "chat_team " in s or "chat_squad " in s:
                    m = re.search(r"(?:^|[\x00-\x1f\xff])(t?chat(?:_team|_squad)?)\s+(.+)", s)
                    if m:
                        c_cmd = m.group(1)
                        clean_msg = strip_sb_colors(m.group(2))
                        if clean_msg:
                            c_sec = round(max(0.0, (t2_ms - (first_t_ms if first_t_ms is not None else t2_ms)) / 1000.0), 2)
                            c_match_sec = (
                                round(max(0.0, (cur_svt_ms + (t2_ms - last_svt_t2_ms)) / 1000.0), 2)
                                if (cur_svt_ms is not None and last_svt_t2_ms is not None)
                                else c_sec
                            )
                            c_mm = int(c_match_sec // 60)
                            c_ss = int(c_match_sec % 60)
                            is_team_chat = c_cmd in ("tchat", "chat_team")
                            is_sq_chat = c_cmd == "chat_squad"
                            pfx = f"[{c_mm:02d}:{c_ss:02d}]" + ("[team]" if is_team_chat else "[S]" if is_sq_chat else "")
                            if ">" in clean_msg:
                                snd, txt = clean_msg.split(">", 1)
                                fmt_line = f"{pfx}< {snd.strip()[:28]}> {txt.strip()[:140]}"
                                if len(pending_chats) < 16:
                                    pending_chats.append({"sender": snd.strip()[:32], "text": txt.strip()[:160]})
                            else:
                                fmt_line = f"{pfx} {clean_msg[:150]}"
                                if len(pending_chats) < 16:
                                    pending_chats.append({"sender": "Chat", "text": clean_msg[:160]})
                            chat_events.append({
                                "t": c_sec,
                                "kind": "team" if is_team_chat else "squad" if is_sq_chat else "all",
                                "text": fmt_line,
                            })
                elif "notice " in s:
                    m = re.search(r"notice\s+(\d+)\s+\d+(?:\s+\d+\s+\d+)?\s+(.+)", s)
                    if m:
                        n_code = int(m.group(1))
                        n_txt = strip_sb_colors(m.group(2))
                        if n_code in (8, 19, 31) and n_txt and len(n_txt) > 3 and not n_txt.isdigit():
                            c_sec = round(max(0.0, (t2_ms - (first_t_ms if first_t_ms is not None else t2_ms)) / 1000.0), 2)
                            if len(pending_chats) < 16:
                                pending_chats.append({"sender": "Server", "text": n_txt[:160]})
                            if n_code in (8, 19):
                                killer_team = 0
                                k_part = n_txt.split(" killed ", 1)[0].strip() if " killed " in n_txt else ""
                                if k_part:
                                    for _cd in clients.values():
                                        if strip_sb_colors(str(_cd.get("n") or "")).strip() == k_part:
                                            try:
                                                killer_team = int(_cd.get("t") or 0)
                                            except (ValueError, TypeError):
                                                killer_team = 0
                                            break
                                kill_events.append({
                                    "t": c_sec,
                                    "text": n_txt[:110],
                                    "killerTeam": killer_team,
                                    "isKill": n_code == 19 and (" killed " in n_txt),
                                })
                            else:
                                chat_events.append({"t": c_sec, "kind": "sys", "text": n_txt[:150]})
            continue
        f_off, tr_vals = _parse_unreliable_cmds(pkt, 5)
        if tr_vals is not None and client_num is not None:
            rec_info = clients.get(client_num, {})
            try:
                rec_team_tr = int(rec_info.get("t", 0) or 0)
            except (ValueError, TypeError):
                rec_team_tr = 0
            ps_team_tr = int(cur_ps.get("ps1_97") or 0)
            tr_team = ps_team_tr if ps_team_tr in (1, 2) else rec_team_tr
            # Verified in game64.so SV_SendCommanderTeamResources (0x20b68d) & CL_ServerMessage (0x12bbfa):
            # Silverback sends & decodes `tr` for all clients on team 1/2 regardless of referee flag or status.
            if tr_team in (1, 2):
                has_live_tr[tr_team] = True
                team_stats[tr_team]["s"] = int(tr_vals[0])
                team_stats[tr_team]["g"] = int(tr_vals[1])
                team_stats[tr_team]["p0"] = int(tr_vals[2]) if len(tr_vals) > 2 else 0
                team_stats[tr_team]["p1"] = int(tr_vals[3]) if len(tr_vals) > 3 else 0
                team_stats[tr_team]["p2"] = int(tr_vals[4]) if len(tr_vals) > 4 else 0
        if f_off >= len(pkt):
            continue
        op = pkt[f_off]
        pos = 0
        cur_frame = 0
        fragmented = False
        active_ents: dict[int, dict[str, Any]] | None = None
        frame_events: list[dict[str, Any]] = []
        ps_evs: list[tuple[int, int, int]] = []

        if op == 0x05 and f_off + 13 <= len(pkt):
            _svt, d_frame, cur_frame = struct.unpack_from("<iii", pkt, f_off + 1)
            if _svt > 0:
                cur_svt_ms = _svt
                last_svt_t2_ms = t2_ms
            if d_frame != last_complete_frame:
                non_client_dirty = True
            if d_frame > 0 and frame_id_at_slot.get(d_frame & 0x1FF) == d_frame:
                active_ents = dict(frames_ring[d_frame & 0x1FF])
            elif d_frame == 0:
                active_ents = {}
            else:
                active_ents = dict(entities)
            cur = f_off + 13
            if cur < len(pkt) and pkt[cur] == 0x04:
                cur += 1
                ps1_diff, cur = decoder_cls.read_struct_diff(pkt, cur, decoder_cls.PLAYER_STATE1_DESC, xr_mode=xr_mode)
                if ps1_diff:
                    cur_ps.update(ps1_diff)
                if has_ps2:
                    ps2_diff, cur = decoder_cls.read_struct_diff(pkt, cur, decoder_cls.PLAYER_STATE2_DESC, xr_mode=True)
                    if ps2_diff:
                        cur_ps2.update(ps2_diff)
                ps_evs, cur = decoder_cls.read_net_events(pkt, cur)
            if cur < len(pkt) and pkt[cur] == 0x03:
                pos = cur + 1
        elif op == 0x06 and f_off + 7 <= len(pkt):
            cf = struct.unpack_from("<i", pkt, f_off + 1)[0]
            ci = pkt[f_off + 5]
            if cf == pending_frame and ci == pending_chunk and pkt[f_off + 6] == 0x03:
                cur_frame = cf
                active_ents = pending_ents
                pending_chunk = ci + 1
                pos = f_off + 7

        if active_ents is not None and pos > 0:
            while pos + 2 <= len(pkt):
                h = struct.unpack_from("<H", pkt, pos)[0]
                pos += 2
                if h == 0x4000:
                    fragmented = True
                    break
                if h == 0x2000:
                    break
                oid = h & 0x03FF
                has_ev = bool(h & 0x0800)
                if h & 0x9000:
                    active_ents.pop(oid, None)
                    if oid >= max_clients or oid not in clients:
                        non_client_dirty = True
                    continue
                f1, p1 = decoder_cls.read_struct_diff(pkt, pos, decoder_cls.XR_BASE_OBJECT_DESC, xr_mode=xr_mode)
                if p1 <= pos:
                    break
                if has_obj2:
                    f2, pos = decoder_cls.read_struct_diff(pkt, p1, decoder_cls.XR_BASE_OBJECT2_DESC, xr_mode=True)
                else:
                    f2 = {}
                    pos = p1
                evs: list[tuple[int, int, int]] = []
                if has_ev:
                    evs, pos = decoder_cls.read_net_events(pkt, pos)
                ent = active_ents.get(oid)
                if ent is None:
                    ent = {"id": oid, "_k": 0}
                    active_ents[oid] = ent
                elif not f1 and not f2 and not evs and "_k" in ent:
                    if ent.get("isMoving") and (abs(float(ent.get("vel_x") or 0.0)) + abs(float(ent.get("vel_y") or 0.0)) <= 4.0):
                        ent = dict(ent)
                        ent["isMoving"] = False
                        ent.pop("_c", None)
                        ent.pop("_p", None)
                        active_ents[oid] = ent
                    continue
                else:
                    # Copy-on-write so mutating this frame's entity never corrupts earlier frames_ring delta bases
                    ent = dict(ent)
                    active_ents[oid] = ent
                if f1 or f2 or "_c" not in ent:
                    ent.pop("_c", None)
                    ent.pop("_p", None)
                    if oid >= max_clients or oid not in clients:
                        non_client_dirty = True
                prev_x, prev_z = ent.get("x"), ent.get("z")
                prev_hp = ent.get("health")
                if f1:
                    ent.update(f1)
                    if not _ENT_STATE_SET.isdisjoint(f1):
                        ent["_states"] = [int(sv) for sk in _ENT_STATE_KEYS if (sv := ent.get(sk)) and int(sv) > 0]
                    if "bmin_x" in f1 or "bmin_y" in f1 or "bmin_z" in f1:
                        ent["_bmin"] = [
                            round(float(ent.get("bmin_x") or 0.0), 2),
                            round(float(ent.get("bmin_y") or 0.0), 2),
                            round(float(ent.get("bmin_z") or 0.0), 2),
                        ]
                if f2:
                    ent.update(f2)

                if "pos_x" in f1 or "pos_y" in f1 or "pos_z" in f1:
                    if "pos_x" in ent and "pos_y" in ent:
                        wx = (float(ent["pos_x"]) * world_scale) - world_half
                        wz = world_half - (float(ent["pos_y"]) * world_scale)
                        wy = float(ent.get("pos_z", 0.0)) * world_scale
                        if -world_half <= wx <= world_half and -world_half <= wz <= world_half:
                            ent["x"] = round(wx, 2)
                            ent["z"] = round(wz, 2)
                            ent["y"] = round(wy, 2)
                if "ang_x" in f1:
                    raw_ax = float(ent["ang_x"])
                    if raw_ax > 180.0:
                        raw_ax -= 360.0
                    ent["pitch"] = round(raw_ax * (math.pi / 180.0), 3)
                if "type" in f1 or "isUnit" not in ent:
                    prev_t_name = str(ent.get("typeName") or "")
                    t_id = ent.get("type")
                    if t_id is not None:
                        t_name, is_unit, is_bldg, is_dep, is_proj = _classify_type(oid < max_clients, int(t_id))
                        if int(t_id) == 0 or t_name:
                            ent["typeName"] = t_name
                        if prev_t_name and t_name and prev_t_name != t_name and "full_health" not in f1:
                            ent.pop("maxHp", None)
                            ent.pop("full_health", None)
                    else:
                        t_name = prev_t_name
                        is_unit = is_bldg = is_dep = is_proj = False
                    ent["isUnit"] = is_unit
                    ent["isBuilding"] = is_bldg
                    ent["isDeployable"] = is_dep
                    ent["isProjectile"] = is_proj
                    if is_unit:
                        ent["_k"] = 1
                    elif is_bldg:
                        ent["_k"] = 2
                    elif is_dep:
                        ent["_k"] = 3
                    elif is_proj:
                        ent["_k"] = 4
                    else:
                        tl = t_name.lower()
                        if tl.endswith("_mine") and "land" not in tl:
                            ent["_k"] = 5 if "gold" in tl else 6
                        else:
                            ent["_k"] = 0
                else:
                    t_name = str(ent.get("typeName") or "")
                if "ang_z" in f1:
                    # silverback.bin _Z18Geom_FixModelCoordPf applies _ZL6yaw180 (+pi) to all SMDL models.
                    ent["yaw"] = round((float(ent["ang_z"]) * (math.pi / 180.0)) + math.pi, 3)
                if "weapon" in f1:
                    w_id = int(ent["weapon"] or 0)
                    if w_id > 0:
                        ent["weaponName"] = obj_types.get(w_id, "")
                vx = float(ent.get("vel_x") or 0.0)
                vy = float(ent.get("vel_y") or 0.0)
                moved_pos = (
                    prev_x is not None and prev_z is not None and "x" in ent and "z" in ent
                    and (abs(ent["x"] - prev_x) > 0.02 or abs(ent["z"] - prev_z) > 0.02)
                )
                ent["isMoving"] = (abs(vx) + abs(vy) > 4.0) or moved_pos
                if "health" in f1 or "anim" in f1:
                    if int(ent.get("anim") or 0) in (71, 72, 73, 74, 75, 116, 118):
                        # Any entity/player playing death animation is dead even if health delta was dropped
                        ent["hp"] = 0
                    elif "health" in ent:
                        ent["hp"] = max(0, int(ent["health"]))
                elif int(ent.get("anim") or 0) in (71, 72, 73, 74, 75, 116, 118):
                    ent["hp"] = 0
                if "full_health" in f1:
                    raw_fh = int(ent["full_health"])
                    if 0 < raw_fh <= 100000:
                        ent["maxHp"] = raw_fh
                    else:
                        ent["maxHp"] = max(250, ent.get("hp", 250))
                elif "hp" in ent and "maxHp" not in ent:
                    ent["maxHp"] = max(250, ent["hp"])
                active_ents[oid] = ent

                if evs:
                    for ev_t, ev_p1, ev_p2 in evs:
                        if ev_t in (1, 2, 3, 4, 5, 6, 9, 10, 14, 15, 16, 17, 29, 30, 31, 32, 34, 35, 37, 38, 39, 40, 48, 50, 51) and len(frame_events) < 48:
                            frame_events.append({
                                "entId": oid,
                                "type": ev_t,
                                "p1": ev_p1,
                                "p2": ev_p2,
                                "x": ent.get("x"),
                                "y": ent.get("y", 0.0),
                                "z": ent.get("z"),
                            })
                if oid < max_clients and prev_hp and prev_hp > 0 and "health" in f1 and int(f1["health"]) <= 0:
                    if first_t_ms is not None:
                        rel_s = round((t2_ms - first_t_ms) / 1000.0, 2)
                        cname = re.sub(r"\^.", "", clients.get(oid, {}).get("n", f"Player{oid}")).strip()
                        death_timestamps.append({
                            "time": rel_s,
                            "victim": cname,
                            "typeName": t_name,
                            "x": ent.get("x", 0.0),
                            "z": ent.get("z", 0.0),
                        })

            if cur_frame > 0:
                if fragmented:
                    if op == 0x05:
                        pending_frame = cur_frame
                        pending_chunk = 1
                        pending_ents = active_ents
                else:
                    slot = cur_frame & 0x1FF
                    frames_ring[slot] = active_ents
                    frame_id_at_slot[slot] = cur_frame
                    last_complete_frame = cur_frame
                    entities = active_ents
                    if first_t_ms is None:
                        first_t_ms = t2_ms
                    rel_ms = max(0, t2_ms - first_t_ms)
                    # Sample timeline at ~20Hz (50ms) or whenever combat events, playerState events, or chat occur
                    if rel_ms - last_emit_ms >= 50 or frame_events or ps_evs or pending_chats:
                        last_emit_ms = rel_ms
                        frame_chats = pending_chats[:]
                        pending_chats.clear()
                        if clients_dirty[0]:
                            sorted_clients = []
                            for sc_id, sc_info in sorted(clients.items()):
                                sc_name = str(sc_info.get("n") or "").strip()
                                if sc_name:
                                    sc_t = int(sc_info["t"]) if str(sc_info.get("t", "")).isdigit() else 0
                                    sorted_clients.append((sc_id, sc_name, sc_t, sc_info))
                            clients_dirty[0] = False
                            non_client_dirty = True
                        pov_state: dict[str, Any] | None = None
                        if "ps1_1" in cur_ps and "ps1_2" in cur_ps:
                            pvx = (float(cur_ps["ps1_1"]) * world_scale) - world_half
                            pvz = world_half - (float(cur_ps["ps1_2"]) * world_scale)
                            pvy = float(cur_ps.get("ps1_3", 0.0)) * world_scale
                            if -world_half <= pvx <= world_half and -world_half <= pvz <= world_half:
                                raw_pitch = float(cur_ps.get("ps1_4", 0.0))
                                if raw_pitch > 180.0:
                                    raw_pitch -= 360.0
                                raw_roll = float(cur_ps.get("ps1_5", 0.0))
                                if raw_roll > 180.0:
                                    raw_roll -= 360.0
                                raw_yaw = float(cur_ps.get("ps1_6", 0.0))
                                ps_vel_x = round(float(cur_ps.get("ps1_7") or 0.0), 3)
                                ps_vel_y = round(float(cur_ps.get("ps1_8") or 0.0), 3)
                                ps_vel_z = round(float(cur_ps.get("ps1_9") or 0.0), 3)
                                ps_slot_34 = int(cur_ps.get("ps1_34") or 0)
                                ps_slot_38 = int(cur_ps.get("ps1_38") or 0)
                                ps_slot = ps_slot_34 if "ps1_34" in cur_ps else ps_slot_38
                                ps_ammo = int(cur_ps["ps1_58"]) if "ps1_58" in cur_ps and cur_ps["ps1_58"] is not None else -1
                                ps_flags = int(cur_ps.get("ps1_17") or 0)
                                ps_wpn_state = int(cur_ps.get("ps1_28") or 0)
                                ps_wep_anim = int(cur_ps.get("ps1_12") or 0)
                                ps_anim3 = int(cur_ps.get("ps1_13") or 0)
                                ps_phys_mode = int(cur_ps.get("ps1_15") or 0)
                                ps_status = int(cur_ps.get("ps1_96") or 0)
                                ps_team = int(cur_ps.get("ps1_97") or 0)
                                ps_max_stam = int(cur_ps.get("ps1_91") or 0)
                                is_2e_eng = "2e" in str(engine).lower() or "2.00e" in str(engine).lower()
                                has_ranged_item = bool(cur_ps.get("ps1_74"))
                                rec_team_raw = int(clients.get(client_num, {}).get("t") or 0) if client_num is not None else 0
                                ps_hp = max(0, int(cur_ps["ps1_16"])) if "ps1_16" in cur_ps else (
                                    250 if (int(cur_ps.get("ps1_14") or 0) > 0 or int(cur_ps.get("ps1_11") or 0) > 0) else 0
                                )
                                ps_type_id = int(cur_ps.get("ps1_89") or 0)
                                ps_type_name = obj_types.get(ps_type_id, "")
                                ps_stam = int(cur_ps.get("ps1_14") or 0)
                                ps_anim = int(cur_ps.get("ps1_11") or 0)
                                is_seat_idle = (not ps_type_name) or (ps_hp == 0) or (ps_stam == 0 and ps_anim == 0 and abs(raw_pitch) < 0.02)
                                is_commander_seat = bool(
                                    (ps_status == 3 and is_seat_idle)
                                    or (
                                        client_num is not None
                                        and client_num in (team_commanders.get(1), team_commanders.get(2))
                                        and is_seat_idle
                                    )
                                )
                                raw_wep_name = obj_types.get(int(cur_ps.get("ps1_74") or cur_ps.get("ps1_73") or 0), "")
                                # ps1_28 (ps_wpn_state) is the 0-indexed active inventory slot (0=Melee, 1=Ranged/Spell, 2..4=Items).
                                is_beast_3p_spell = (
                                    ps_type_name.startswith("beast_")
                                    and ps_wpn_state != 1
                                    and (
                                        "heal" in raw_wep_name
                                        or "entangle" in raw_wep_name
                                        or raw_wep_name.endswith("_melee")
                                    )
                                )
                                if is_commander_seat or is_beast_3p_spell:
                                    ps_fp = False
                                elif is_2e_eng and ps_slot_34 == 2 and not ps_wpn_state:
                                    # Savage 2.00e free 1P camera flag (ps1_34==2, e.g. How_to_PowerMine)
                                    ps_fp = True
                                elif ps_wpn_state == 1 or ((ps_flags & 0x2000) and ps_wpn_state != 0) or (ps_wep_anim in (84, 90) and has_ranged_item and ps_wpn_state != 0):
                                    ps_fp = True
                                else:
                                    ps_fp = False
                                ps_max_hp = int(cur_ps.get("ps1_90") or 0)
                                # playerState1 indices 98..105 hold active states[0..7] (96=status, 97=team)
                                ps_states = [
                                    int(sv)
                                    for sk in _PS_STATE_KEYS
                                    if (sv := cur_ps.get(sk)) and int(sv) > 0
                                ]
                                ps_inventory: list[dict[str, Any]] = []
                                for inv_idx, tid_k, ammo_k in _PS_INV_KEYS:
                                    inv_tid = cur_ps.get(tid_k)
                                    if inv_tid and inv_tid > 0:
                                        inv_tid_i = int(inv_tid)
                                        inv_ammo_raw = cur_ps.get(ammo_k)
                                        ps_inventory.append({
                                            "slot": inv_idx,
                                            "id": inv_tid_i,
                                            "name": obj_types.get(inv_tid_i, ""),
                                            "ammo": int(inv_ammo_raw) if inv_ammo_raw is not None else -1,
                                        })
                                active_inv_entry = next((it for it in ps_inventory if it["slot"] == ps_wpn_state), None)
                                if active_inv_entry and active_inv_entry.get("id"):
                                    ps_wep_id = int(active_inv_entry["id"])
                                else:
                                    ps_wep_id = int(cur_ps.get("ps1_74") or cur_ps.get("ps1_73") or 0) if ps_fp else int(cur_ps.get("ps1_73") or 0)
                                ps_wep_name = obj_types.get(ps_wep_id, "")
                                if ps_fp and not ps_wep_name:
                                    ps_wep_name = "beast_strata2" if rec_team_raw == 2 else "human_bow"
                                raw_chase_cid = cur_ps.get("ps1_92")
                                # Verified in game64.so (0x20b693 & 0x12bc23): ps.flags bit 0x20 is PS_SPECTATING.
                                # Gating chase lookup prevents Savage 2.00e default ps1_92=0 from latching onto slot 0 while alive.
                                is_spec_state = bool((ps_flags & 0x20) or rec_team_raw == 0 or ps_status == 5)
                                matched_ent_id: int | None = None
                                if is_spec_state and raw_chase_cid is not None:
                                    c_int = int(raw_chase_cid)
                                    if 0 <= c_int < max_clients and c_int != client_num and c_int in entities:
                                        matched_ent_id = c_int
                                best_match_d = 999.0
                                if is_spec_state and matched_ent_id is None:
                                    for eid, _, _, _ in sorted_clients:
                                        if eid == client_num:
                                            continue
                                        e = entities.get(eid)
                                        if e is None or e.get("_k") != 1 or "x" not in e or "z" not in e:
                                            continue
                                        dx = abs(e["x"] - pvx)
                                        dz = abs(e["z"] - pvz)
                                        if dx < 0.85 and dz < 0.85:
                                            d2 = dx + dz
                                            if d2 < best_match_d:
                                                best_match_d = d2
                                                matched_ent_id = eid
                                if is_spec_state and matched_ent_id is None and ps_hp > 0:
                                    for eid, e in entities.items():
                                        if eid >= max_clients or eid == client_num or e.get("_k") != 1 or "x" not in e or "z" not in e:
                                            continue
                                        dx = abs(e["x"] - pvx)
                                        dz = abs(e["z"] - pvz)
                                        dy = abs(float(e.get("y", pvy)) - pvy)
                                        if dx < 0.85 and dz < 0.85 and dy < 3.5:
                                            d2 = dx + dz + dy * 0.5
                                            if d2 < best_match_d:
                                                best_match_d = d2
                                                matched_ent_id = eid
                                if (is_spec_state or (is_2e_eng and (client_num is None or client_num not in entities))) and matched_ent_id is None and ps_hp > 0:
                                    # 3P spectator chasecam offsets camera ~2.2-3.5m behind tracked player while matching HP
                                    best_score = 999.0
                                    for eid, e in entities.items():
                                        if eid >= max_clients or eid == client_num or e.get("_k") != 1 or "x" not in e or "z" not in e:
                                            continue
                                        ehp = int(e.get("hp") or 0)
                                        if abs(ehp - ps_hp) > 10:
                                            continue
                                        if (not is_spec_state) and ps_type_name and e.get("typeName") != ps_type_name:
                                            continue
                                        d2 = math.hypot(e["x"] - pvx, e["z"] - pvz)
                                        if d2 < 4.2 and d2 < best_score:
                                            best_score = d2
                                            matched_ent_id = eid
                                follow_cid = matched_ent_id if matched_ent_id is not None else (
                                    client_num if (client_num is not None and client_num in entities and entities[client_num].get("isUnit")) else None
                                )
                                is_freecam_spec = False
                                if is_commander_seat:
                                    is_freecam_spec = False
                                elif rec_team_raw == 0:
                                    # Spectators follow target in its 1P/3P mode; clear phantom 1P only in freecam (no target)
                                    matched_spec = follow_cid is not None
                                    if not matched_spec:
                                        ps_fp = False
                                        is_freecam_spec = True
                                cmd_team = 1 if team_commanders.get(1) == client_num else (2 if team_commanders.get(2) == client_num else (rec_team_raw if is_commander_seat else 0))
                                pov_team_now = ps_team if ps_team > 0 else rec_team_raw
                                idle_w_cnt = 0
                                if pov_team_now in (1, 2):
                                    for _we in entities.values():
                                        if _we.get("_k") == 1 and int(_we.get("team") or 0) == pov_team_now:
                                            _wtn = str(_we.get("typeName") or "").lower()
                                            if "worker" in _wtn:
                                                _wa = int(_we.get("anim") or 0)
                                                if _wa == 0 and int(_we.get("hp", 1)) > 0:
                                                    idle_w_cnt += 1
                                wp_cid = follow_cid if follow_cid is not None else client_num
                                raw_cmd_wp = cmd_waypoints.get(wp_cid) if (wp_cid is not None and not is_commander_seat and not is_freecam_spec) else None
                                raw_off_wp = off_waypoints.get(wp_cid) if (wp_cid is not None and not is_commander_seat and not is_freecam_spec) else None
                                def _resolve_wp(wp_d: dict[str, Any] | None) -> dict[str, Any] | None:
                                    if not wp_d:
                                        return None
                                    wx, wz = wp_d.get("x"), wp_d.get("z")
                                    woid = wp_d.get("objId", -1)
                                    if (wx is None or wz is None) and woid is not None and woid >= 0:
                                        te = entities.get(woid)
                                        if te and "x" in te and "z" in te:
                                            wx = round(float(te["x"]), 2)
                                            wz = round(float(te["z"]), 2)
                                    return {
                                        "goalId": wp_d["goalId"],
                                        "goal": wp_d["goal"],
                                        "x": wx,
                                        "z": wz,
                                    }
                                pov_state = {
                                    "matchTime": round(cur_svt_ms / 1000.0, 3) if cur_svt_ms is not None else round(rel_ms / 1000.0, 3),
                                    "x": round(pvx, 2),
                                    "y": round(pvy, 2),
                                    "z": round(pvz, 2),
                                    "vel_x": ps_vel_x,
                                    "vel_y": ps_vel_y,
                                    "vel_z": ps_vel_z,
                                    "pitch": round(math.radians(raw_pitch), 4),
                                    "roll": round(math.radians(raw_roll), 4),
                                    "yaw": round(math.radians(raw_yaw) + math.pi, 4),
                                    "anim": ps_anim,
                                    "anim2": ps_wep_anim,
                                    "anim3": ps_anim3,
                                    "flags": ps_flags,
                                    "weaponState": ps_wpn_state,
                                    "physMode": ps_phys_mode,
                                    "status": ps_status,
                                    "respawnTimeMs": int(cur_ps.get("ps1_30") or 0),
                                    "respawnFlag": int(cur_ps.get("ps1_97") or 0),
                                    "respawnRemainingSec": (
                                        round(max(0.0, (int(cur_ps.get("ps1_30") or 0) - int(cur_svt_ms or 0)) / 1000.0), 3)
                                        if cur_svt_ms is not None and int(cur_ps.get("ps1_30") or 0) > int(cur_svt_ms)
                                        else 0.0
                                    ),
                                    "team": pov_team_now,
                                    "idleWorkers": idle_w_cnt,
                                    "cmdTask": _resolve_wp(raw_cmd_wp),
                                    "offTask": _resolve_wp(raw_off_wp),
                                    "slot": (ps_wpn_state + 1) if (0 <= ps_wpn_state <= 4) else (2 if ps_fp else 1),
                                    "firstPerson": ps_fp,
                                    "isFreecam": is_freecam_spec,
                                    "isCommander": is_commander_seat,
                                    "commanderTeam": cmd_team,
                                    "followClientNum": follow_cid,
                                    "followName": (
                                        strip_sb_colors(str(clients.get(follow_cid, {}).get("n") or "")).strip()
                                        if (follow_cid is not None and follow_cid != client_num)
                                        else ""
                                    ),
                                    "ammo": ps_ammo,
                                    "stamina": ps_stam,
                                    "maxStamina": ps_max_stam,
                                    "hp": ps_hp,
                                    "maxHp": ps_max_hp if ps_max_hp > 0 else max(250, ps_hp),
                                    "typeName": ps_type_name,
                                    "level": int(cur_ps.get("ps1_36") or 1),
                                    "xp": round(float(cur_ps.get("ps1_35") or 0.0), 2),
                                    "mana": int(cur_ps.get("ps1_40") or 0),
                                    "gold": int(cur_ps.get("ps1_37") or 0),
                                    "weapon": ps_wep_id,
                                    "weaponName": ps_wep_name,
                                    "inventory": ps_inventory,
                                    "states": ps_states,
                                    "sepVersion": sep_version,
                                    "enableSquads": enable_squads,
                                }
                                if has_ps2 and cur_ps2:
                                    ps2_compact = {
                                        k: v for k, v in cur_ps2.items()
                                        if v not in (0, 0.0, None)
                                    }
                                    if ps2_compact:
                                        pov_state["ps2"] = ps2_compact
                        if ps_evs:
                            ps_ev_eid = (
                                pov_state.get("followClientNum")
                                if pov_state and pov_state.get("followClientNum") is not None
                                else client_num
                            )
                            existing_ev_keys = {(ev.get("entId"), ev.get("type")) for ev in frame_events}
                            for ev_t, ev_p1, ev_p2 in ps_evs:
                                if (ps_ev_eid, ev_t) in existing_ev_keys:
                                    continue
                                if len(frame_events) < 64:
                                    frame_events.append({
                                        "entId": ps_ev_eid,
                                        "type": ev_t,
                                        "p1": ev_p1,
                                        "p2": ev_p2,
                                        "x": pov_state["x"] if pov_state else None,
                                        "y": pov_state["y"] if pov_state else 0.0,
                                        "z": pov_state["z"] if pov_state else None,
                                        "fromPlayerState": True,
                                    })
                                    existing_ev_keys.add((ps_ev_eid, ev_t))
                        synced_players: list[dict[str, Any]] = []
                        seen_cids: set[int] = set()
                        for cid, cname, raw_t, cinfo in sorted_clients:
                            seen_cids.add(cid)
                            p_rec: dict[str, Any] = {"name": cname, "score": 0, "client_num": cid}
                            me = entities.get(cid)
                            pov_match = bool(
                                pov_state and cid in (client_num, pov_state.get("followClientNum"))
                            )
                            if me and me.get("_k") == 1 and me.get("typeName") and "x" in me and "z" in me:
                                base_p = me.get("_p")
                                if base_p is None or base_p["name"] != cname:
                                    base_p = {
                                        "name": cname,
                                        "score": 0,
                                        "client_num": cid,
                                        "x": me["x"],
                                        "y": me.get("y", 0.0),
                                        "z": me["z"],
                                        "yaw": me.get("yaw", 0.0),
                                        "pitch": me.get("pitch", 0.0),
                                        "vel_x": float(me.get("vel_x") or 0.0),
                                        "vel_y": float(me.get("vel_y") or 0.0),
                                        "vel_z": float(me.get("vel_z") or 0.0),
                                        "isMoving": bool(me.get("isMoving")),
                                        "typeName": me.get("typeName", ""),
                                        "anim": int(me.get("anim") or 0),
                                        "anim2": int(me.get("anim2") or 0),
                                        "weapon": int(me.get("weapon") or 0),
                                        "weaponName": str(me.get("weaponName") or ""),
                                        "flags": int(me.get("objflags") or 0),
                                        "exflags": int(me.get("exflags") or 0),
                                        "states": me.get("_states") or [],
                                        "health": int(me.get("hp", 250)),
                                        "full_health": int(me.get("maxHp", 250)),
                                        "team": int(me.get("team") or (int(cinfo["t"]) if str(cinfo.get("t", "")).isdigit() else 1)),
                                        "entity_id": cid,
                                    }
                                    bmin_c = me.get("_bmin")
                                    if bmin_c is not None:
                                        base_p["bmin"] = bmin_c
                                    me["_p"] = base_p
                                if pov_match and pov_state:
                                    p_rec = dict(base_p)
                                    p_rec["stamina"] = int(pov_state.get("stamina") or 0)
                                    p_rec["level"] = int(pov_state.get("level") or 1)
                                else:
                                    p_rec = base_p
                            elif cid == client_num and pov_state and pov_state["hp"] > 0 and pov_state.get("followClientNum") in (None, cid):
                                raw_t = int(cinfo["t"]) if str(cinfo.get("t", "")).isdigit() else 0
                                if raw_t in (1, 2):
                                    # Active player recorder omitted from entities: synthesize with true ps1_89 type, ps1_7..9 vel & ps1_90 maxHp
                                    synth_type = pov_state.get("typeName") or ("beast_scavenger" if raw_t == 2 else "human_nomad")
                                    synth_max_hp = int(pov_state.get("maxHp") or max(250, pov_state["hp"]))
                                    pv_vx = float(pov_state.get("vel_x") or 0.0)
                                    pv_vy = float(pov_state.get("vel_y") or 0.0)
                                    pv_vz = float(pov_state.get("vel_z") or 0.0)
                                    p_rec.update({
                                        "x": pov_state["x"],
                                        "y": pov_state["y"],
                                        "z": pov_state["z"],
                                        "yaw": pov_state["yaw"],
                                        "pitch": pov_state["pitch"],
                                        "vel_x": pv_vx,
                                        "vel_y": pv_vy,
                                        "vel_z": pv_vz,
                                        "isMoving": (abs(pv_vx) + abs(pv_vy) > 4.0) or (pov_state["anim"] in (18, 19, 20, 21, 22, 23, 26, 27, 28, 29)),
                                        "typeName": synth_type,
                                        "anim": pov_state["anim"],
                                        "anim2": int(pov_state.get("anim2") or 0),
                                        "weapon": int(pov_state.get("weapon") or 0),
                                        "weaponName": str(pov_state.get("weaponName") or ""),
                                        "flags": int(pov_state.get("flags") or 0),
                                        "exflags": 0,
                                        "states": list(pov_state.get("states") or []),
                                        "health": pov_state["hp"],
                                        "full_health": max(pov_state["hp"], synth_max_hp),
                                        "stamina": int(pov_state.get("stamina") or 0),
                                        "level": int(pov_state.get("level") or 1),
                                        "team": raw_t,
                                        "entity_id": cid,
                                    })
                            # Decoded team commander seat (SV_SendCommanderTeamResources `c` = client number, -1 = none)
                            p_rec["isCommander"] = bool(cid >= 0 and cid in (team_commanders.get(1), team_commanders.get(2)))
                            synced_players.append(p_rec)
                        if non_client_dirty:
                            unit_ents: list[dict[str, Any]] = []
                            bldg_ents: list[dict[str, Any]] = []
                            dep_ents: list[dict[str, Any]] = []
                            proj_ents: list[dict[str, Any]] = []
                            mine_ents: list[dict[str, Any]] = []
                            unnamed_players: list[dict[str, Any]] = []
                            for oid, e in entities.items():
                                k = e.get("_k", 0)
                                if not k or "x" not in e or "z" not in e:
                                    continue
                                if k == 2:
                                    bldg_ents.append(e["_c"] if "_c" in e else _compact(e))
                                elif k == 1:
                                    if oid < max_clients:
                                        if oid not in seen_cids and e.get("typeName"):
                                            unnamed_players.append({
                                                "name": f"Player{oid}",
                                                "score": 0,
                                                "client_num": oid,
                                                "x": e["x"],
                                                "y": e.get("y", 0.0),
                                                "z": e["z"],
                                                "yaw": e.get("yaw", round(math.pi, 4)),
                                                "pitch": e.get("pitch", 0.0),
                                                "vel_x": float(e.get("vel_x") or 0.0),
                                                "vel_y": float(e.get("vel_y") or 0.0),
                                                "vel_z": float(e.get("vel_z") or 0.0),
                                                "isMoving": bool(e.get("isMoving")),
                                                "typeName": e.get("typeName", ""),
                                                "anim": int(e.get("anim") or 0),
                                                "anim2": int(e.get("anim2") or 0),
                                                "weapon": int(e.get("weapon") or 0),
                                                "weaponName": str(e.get("weaponName") or ""),
                                                "flags": int(e.get("objflags") or 0),
                                                "exflags": int(e.get("exflags") or 0),
                                                "health": int(e.get("hp", 250)),
                                                "full_health": int(e.get("maxHp", 250)),
                                                "team": int(e.get("team") or 1),
                                                "entity_id": oid,
                                            })
                                    else:
                                        unit_ents.append(e["_c"] if "_c" in e else _compact(e))
                                elif k == 3:
                                    dep_ents.append(e["_c"] if "_c" in e else _compact(e))
                                elif k == 4:
                                    proj_ents.append(e["_c"] if "_c" in e else _compact(e))
                                else:
                                    mc = e.get("_c")
                                    if mc is None:
                                        mc = {
                                            "id": oid,
                                            "type": "gold" if k == 5 else "redstone",
                                            "x": e["x"],
                                            "z": e["z"],
                                            "hp": int(e.get("hp", 0) or 0),
                                        }
                                        e["_c"] = mc
                                    mine_ents.append(mc)
                            prev_unit_ents = unit_ents
                            prev_bldg_ents = bldg_ents
                            prev_dep_ents = dep_ents
                            prev_proj_ents = proj_ents
                            prev_mine_ents = mine_ents
                            prev_unnamed_players = unnamed_players
                            non_client_dirty = False
                        else:
                            unit_ents = prev_unit_ents
                            bldg_ents = prev_bldg_ents
                            dep_ents = prev_dep_ents
                            proj_ents = prev_proj_ents
                            mine_ents = prev_mine_ents
                            unnamed_players = prev_unnamed_players
                        if unnamed_players:
                            synced_players.extend(unnamed_players)
                        timeline.append({
                            "t": round(rel_ms / 1000.0, 3),
                            "pov": pov_state,
                            "teamStats": {"1": {**team_stats[1], "c": team_commanders[1]}, "2": {**team_stats[2], "c": team_commanders[2]}},
                            "players": synced_players,
                            "entities": unit_ents,
                            "buildings": bldg_ents,
                            "deployables": dep_ents,
                            "projectiles": proj_ents,
                            "mines": mine_ents,
                            "events": frame_events,
                            "chats": frame_chats,
                        })

    # Authentic Silverback Cam_DetermineViewpoint (game64.so 0xf3226) cl_cameraPosLerp = 6.0 causal pivot smoothing
    cam_px = cam_py = cam_pz = None
    cam_prev_t = None
    cam_prev_follow = None
    for fr in timeline:
        ft = float(fr.get("t", 0.0))
        pv = fr.get("pov")
        if not pv or "x" not in pv or "z" not in pv:
            cam_px = None
            cam_prev_t = ft
            continue
        px_v, py_v, pz_v = float(pv["x"]), float(pv.get("y", 0.0)), float(pv["z"])
        f_id = pv.get("followClientNum")
        is_spec_chase = bool(f_id is not None and f_id != client_num)
        is_fp_v = bool(pv.get("firstPerson") or pv.get("fp"))
        if (
            cam_px is None
            or cam_prev_t is None
            or is_fp_v
            or is_spec_chase
            or f_id != cam_prev_follow
            or ft <= cam_prev_t
            or (ft - cam_prev_t) > 0.5
            or math.hypot(px_v - cam_px, pz_v - cam_pz) > 6.0
        ):
            cam_px, cam_py, cam_pz = px_v, py_v, pz_v
        else:
            dt_c = ft - cam_prev_t
            substeps = max(1, int(round(dt_c * 30.0)))
            sdt = dt_c / substeps
            lerp_a = min(1.0, sdt * 6.0)
            for _ in range(substeps):
                cam_px += (px_v - cam_px) * lerp_a
                cam_py += (py_v - cam_py) * lerp_a
                cam_pz += (pz_v - cam_pz) * lerp_a
        cam_prev_t = ft
        cam_prev_follow = f_id
        pv["camX"] = round(cam_px, 3)
        pv["camY"] = round(cam_py, 3)
        pv["camZ"] = round(cam_pz, 3)

    # Spectators (t=0) in Savage XR/2e view Team 2 (Beast) as Ally and Team 1 (Human) as Enemy
    ally_team = 2 if str(clients.get(client_num, {}).get("t", "1")) in ("0", "2") else 1
    duration = timeline[-1]["t"] if timeline else 0.0
    # Commander seat flickers to -1 for a few seconds while commanders resign/re-elect or the team string is re-sent;
    # the official HUD ("No commander!") does not flash for such short vacancies (valhalla ref frame inside a 1s -1 window).
    _CMDR_VACANCY_DEBOUNCE_S = 15.0
    for _tk in ("1", "2"):
        _i = 0
        while _i < len(timeline):
            _ts = timeline[_i].get("teamStats") or {}
            if int((_ts.get(_tk) or {}).get("c", -1)) < 0:
                _j = _i
                while _j < len(timeline) and int(((timeline[_j].get("teamStats") or {}).get(_tk) or {}).get("c", -1)) < 0:
                    _j += 1
                if _i > 0 and _j < len(timeline):
                    _before = int(((timeline[_i - 1].get("teamStats") or {}).get(_tk) or {}).get("c", -1))
                    _after = int(((timeline[_j].get("teamStats") or {}).get(_tk) or {}).get("c", -1))
                    _span = float(timeline[_j]["t"]) - float(timeline[_i]["t"])
                    if _before >= 0 and _before == _after and _span < _CMDR_VACANCY_DEBOUNCE_S:
                        for _k in range(_i, _j):
                            timeline[_k]["teamStats"][_tk]["c"] = _before
                _i = _j
            else:
                _i += 1
    result = {
        "filename": path.name,
        "engine": engine,
        "map": world_name,
        "worldHalf": world_half,
        "mapUrl": map_url,
        "serverName": server_name,
        "clientNum": client_num,
        "allyTeam": ally_team,
        "schema": {"xrMode": xr_mode, "hasPs2": has_ps2, "hasObj2": has_obj2},
        "duration": round(duration, 2),
        "totalFrames": len(timeline),
        "deathTimestamps": death_timestamps,
        "timeline": timeline,
        "chatEvents": chat_events,
        "killEvents": kill_events,
    }
    if cache_key is not None:
        if len(_NATIVE_DEMO_DECODE_CACHE) >= 16:
            _NATIVE_DEMO_DECODE_CACHE.clear()
        _NATIVE_DEMO_DECODE_CACHE[cache_key] = result
    return result


class NativeDemoReplaySession:
    """Streams a decoded native .demo file over WebSocket with pause, speed, and instant seeking."""

    def __init__(self, decoded: dict[str, Any], peer: Any, map_fetcher: Any) -> None:
        self.decoded = decoded
        self.peer = peer
        self.map_fetcher = map_fetcher
        self._lock = threading.Lock()
        self._running = False
        self.paused = False
        self.speed = 1.0
        self.frame_idx = 0
        self.timeline: list[dict[str, Any]] = decoded.get("timeline") or []
        self.duration: float = float(decoded.get("duration") or 0.0)
        self._thread: threading.Thread | None = None

    def start(self) -> None:
        if self._running:
            return
        self._running = True
        self._thread = threading.Thread(target=self._run, daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._running = False

    def set_paused(self, paused: bool) -> None:
        with self._lock:
            self.paused = bool(paused)
        self._emit_state()

    def set_speed(self, speed: float) -> None:
        with self._lock:
            self.speed = max(0.25, min(4.0, float(speed or 1.0)))
        self._emit_state()

    def seek(self, time_sec: float) -> None:
        target = max(0.0, min(self.duration, float(time_sec or 0.0)))
        lo, hi = 0, max(0, len(self.timeline) - 1)
        while lo < hi:
            mid = (lo + hi) // 2
            if self.timeline[mid]["t"] < target:
                lo = mid + 1
            else:
                hi = mid
        with self._lock:
            self.frame_idx = lo
        if self.timeline:
            self._emit_frame(self.timeline[lo], seeked=True)
        self._emit_state()

    def _emit_state(self) -> None:
        if self.peer.closed:
            return
        with self._lock:
            idx = min(self.frame_idx, max(0, len(self.timeline) - 1))
            cur_t = self.timeline[idx]["t"] if self.timeline else 0.0
            st = {
                "type": "demo_state",
                "playing": self._running,
                "paused": self.paused,
                "speed": self.speed,
                "currentTime": round(cur_t, 2),
                "duration": self.duration,
                "frameIndex": idx,
                "totalFrames": len(self.timeline),
                "filename": self.decoded.get("filename", ""),
                "clientNum": int(self.decoded.get("clientNum", 0)),
                "allyTeam": int(self.decoded.get("allyTeam", 1)),
                "map": self.decoded.get("map", "eden2"),
                "engine": self.decoded.get("engine", "Silverback XR"),
                "serverName": self.decoded.get("serverName", ""),
                "deathTimestamps": self.decoded.get("deathTimestamps", [])[:60],
            }
        self.peer.send_json(st)

    def _emit_frame(self, fr: dict[str, Any], seeked: bool = False) -> None:
        if self.peer.closed:
            return
        for ch in fr.get("chats") or ():
            self.peer.send_json({
                "type": "drx_chat",
                "sender": ch.get("sender", "Server"),
                "text": ch.get("text", ""),
            })
        players_out = fr["players"]
        entities_out = fr["entities"]
        if seeked and self.timeline:
            cur_t = float(fr["t"])
            with self._lock:
                cur_idx = self.frame_idx
            min_j = max(0, cur_idx - 45)
            min_j_death = max(0, cur_idx - 120)
            enriched = []
            for p in players_out:
                pid = p.get("entity_id")
                a2 = int(p.get("anim2") or 0)
                a1 = int(p.get("anim") or 0)
                is_death = (71 <= a1 <= 75) or a1 in (116, 118) or int(p.get("health", 1)) <= 0
                t_start = cur_t
                hit_window_start = False
                if pid is not None and (a2 > 0 or a1 > 0 or is_death):
                    j_lo = min_j_death if is_death else min_j
                    for j in range(cur_idx - 1, j_lo - 1, -1):
                        prev_fr = self.timeline[j]
                        match = next((pp for pp in prev_fr["players"] if pp.get("entity_id") == pid), None)
                        if not match:
                            break
                        if a2 > 0:
                            if int(match.get("anim2") or 0) != a2:
                                break
                        elif int(match.get("anim") or 0) != a1:
                            break
                        t_start = float(prev_fr["t"])
                        if j == j_lo:
                            hit_window_start = True
                p_copy = dict(p)
                age = max(0.0, cur_t - t_start)
                if is_death and hit_window_start:
                    age = max(age, 5.0)
                p_copy["animAge"] = round(age, 3)
                enriched.append(p_copy)
            players_out = enriched
            enriched_ents = []
            for e in entities_out:
                eid = e.get("id")
                a2 = int(e.get("anim2") or 0)
                a1 = int(e.get("anim") or 0)
                is_death = (71 <= a1 <= 75) or a1 in (116, 118) or (e.get("hp") is not None and int(e.get("hp")) <= 0)
                t_start = cur_t
                hit_window_start = False
                if eid is not None and (a2 > 0 or a1 > 0 or is_death):
                    j_lo = min_j_death if is_death else min_j
                    for j in range(cur_idx - 1, j_lo - 1, -1):
                        prev_fr = self.timeline[j]
                        match = next((ee for ee in prev_fr["entities"] if ee.get("id") == eid), None)
                        if not match:
                            break
                        if a2 > 0:
                            if int(match.get("anim2") or 0) != a2:
                                break
                        elif int(match.get("anim") or 0) != a1:
                            break
                        t_start = float(prev_fr["t"])
                        if j == j_lo:
                            hit_window_start = True
                e_copy = dict(e)
                age = max(0.0, cur_t - t_start)
                if is_death and hit_window_start:
                    age = max(age, 5.0)
                e_copy["animAge"] = round(age, 3)
                enriched_ents.append(e_copy)
            entities_out = enriched_ents
        cur_t_now = float(fr.get("t", 0.0))
        all_chats = self.decoded.get("chatEvents") or ()
        recent_chats = [c for c in all_chats if c["t"] <= cur_t_now + 0.05][-5:]
        all_kills = self.decoded.get("killEvents") or ()
        recent_kills = [k for k in all_kills if cur_t_now - 10.0 <= k["t"] <= cur_t_now + 0.05][-6:]
        self.peer.send_json({
            "type": "drx_snapshot",
            "addr": f"demo:{self.decoded.get('filename', '')}",
            "seeked": bool(seeked),
            "pov": fr.get("pov"),
            "teamStats": fr.get("teamStats"),
            "players": players_out,
            "entities": entities_out,
            "buildings": fr["buildings"],
            "mines": fr.get("mines", []),
            "deployables": fr.get("deployables", []),
            "projectiles": fr["projectiles"],
            "events": fr["events"],
            "chatLog": recent_chats,
            "killFeed": recent_kills,
            "serverTime": fr["t"],
        })

    def _build_demo_fallback_map(self, map_name: str) -> dict[str, Any]:
        """Synthesize a clean IDW hillside heightGrid from decoded entity ground Ys when .s2z is unhosted."""
        wh = float(self.decoded.get("worldHalf") or 160.0)
        samples: dict[tuple[int, int], tuple[float, float, float]] = {}
        step = max(1, len(self.timeline) // 24)
        for fr in self.timeline[::step]:
            for grp in ("buildings", "players", "entities"):
                for e in fr.get(grp) or ():
                    ex, ey, ez = e.get("x"), e.get("y"), e.get("z")
                    if ex is not None and ey is not None and ez is not None and -12.0 <= float(ey) <= 65.0:
                        key = (int(round(float(ex) / 6.0)), int(round(float(ez) / 6.0)))
                        samples[key] = (float(ex), float(ey), float(ez))
        pts = list(samples.values())
        gw = gh = 33
        grid: list[float] = []
        if pts:
            for j in range(gh):
                wz = wh - (j / (gh - 1)) * (2.0 * wh)
                for i in range(gw):
                    wx = -wh + (i / (gw - 1)) * (2.0 * wh)
                    num = 0.0
                    den = 0.0
                    for px, py, pz in pts:
                        d2 = (wx - px) ** 2 + (wz - pz) ** 2
                        if d2 < 1.0:
                            num = py
                            den = 1.0
                            break
                        w = 1.0 / (d2 + 36.0)
                        num += w * py
                        den += w
                    grid.append(round(num / den, 2) if den > 0 else 0.0)
        else:
            grid = [0.0] * (gw * gh)
        mines = []
        for fr in self.timeline[:8]:
            if fr.get("mines"):
                mines = [{"type": m.get("type", "redstone"), "x": m["x"], "z": m["z"]} for m in fr["mines"]]
                break
        hq_human, hq_beast = None, None
        for fr in self.timeline[::max(1, len(self.timeline) // 16)]:
            for b in fr.get("buildings") or ():
                bt = str(b.get("typeName") or "").lower()
                if "sublair" in bt or "sub_lair" in bt:
                    continue
                if "stronghold" in bt and hq_human is None:
                    hq_human = {"x": b["x"], "z": b["z"], "yaw": float(b.get("yaw") or 0.0)}
                elif "lair" in bt and hq_beast is None:
                    hq_beast = {"x": b["x"], "z": b["z"], "yaw": float(b.get("yaw") or 0.0)}
            if hq_human and hq_beast:
                break
        cmd_centers = [hq_human, hq_beast] if (hq_human and hq_beast) else []
        m_low = str(map_name or "").lower()
        is_greenscreen = "greenscreen" in m_low
        is_blood = "blood" in m_low
        is_duskhills = "duskhill" in m_low
        if is_greenscreen:
            terr_tex = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNg+M8AAAICAQB7CYF4AAAAAElFTkSuQmCC"
            fog_c, sky_h, sky_z, sun_c = [0.0, 1.0, 0.0], [0.0, 1.0, 0.0], [0.0, 1.0, 0.0], [1.0, 1.0, 1.0]
            fog_n, fog_f = 95.0, 280.0
        elif is_blood:
            terr_tex = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR42mMoSskAAAKKAT+O/XAuAAAAAElFTkSuQmCC"
            fog_c, sky_h, sky_z, sun_c = [0.22, 0.20, 0.24], [0.24, 0.20, 0.26], [0.06, 0.06, 0.10], [0.76, 0.72, 0.78]
            fog_n, fog_f = 42.0, 145.0
        elif is_duskhills:
            terr_tex = None
            fog_c, sky_h, sky_z, sun_c = [0.80, 0.72, 0.74], [0.88, 0.80, 0.82], [0.56, 0.58, 0.68], [0.96, 0.88, 0.84]
            fog_n, fog_f = 32.0, 150.0
        else:
            terr_tex = None
            fog_c, sky_h, sky_z, sun_c = [0.58, 0.60, 0.64], [0.68, 0.70, 0.74], [0.36, 0.42, 0.52], [0.88, 0.90, 0.92]
            fog_n, fog_f = 55.0, 210.0
        return {
            "ok": True,
            "map": map_name,
            "gw": gw,
            "gh": gh,
            "worldHalf": wh,
            "heightGrid": [0.0] * (gw * gh) if is_greenscreen else grid,
            "terrainTex": terr_tex,
            "commandCenters": cmd_centers,
            "mines": [] if is_greenscreen else mines,
            "props": [],
            "npcs": [],
            "fogColor": fog_c,
            "skyHorizon": sky_h,
            "skyZenith": sky_z,
            "sunColor": sun_c,
            "fogScale": 0.9,
            "fogNear": fog_n,
            "fogFar": fog_f,
        }

    def _run(self) -> None:
        # 1) Fetch and send the matching .s2z map first (or synthesized fallback if unhosted)
        map_name = str(self.decoded.get("map") or "eden2")
        try:
            mp = self.map_fetcher(map_name, "https://sav1maps.savagedrx.com")
            if (not mp or not mp.get("ok")) and map_name:
                mp = self._build_demo_fallback_map(map_name)
            if mp and mp.get("ok") and not self.peer.closed:
                self.peer.send_json({"type": "drx_map", "addr": f"demo:{self.decoded.get('filename', '')}", **mp})
        except Exception:
            pass

        self._emit_state()
        last_state_emit = time.monotonic()
        next_emit_at = time.monotonic()
        last_idx = -1

        while self._running and not self.peer.closed:
            with self._lock:
                paused = self.paused
                speed = self.speed
                idx = self.frame_idx
            if not self.timeline:
                time.sleep(0.1)
                next_emit_at = time.monotonic()
                continue
            if paused:
                time.sleep(0.05)
                next_emit_at = time.monotonic()
                continue
            if idx >= len(self.timeline):
                with self._lock:
                    self.paused = True
                    self.frame_idx = len(self.timeline) - 1
                self._emit_state()
                next_emit_at = time.monotonic()
                continue
            if last_idx >= 0 and idx != last_idx + 1:
                next_emit_at = time.monotonic()
            last_idx = idx

            fr = self.timeline[idx]
            self._emit_frame(fr)

            next_idx = idx + 1
            if next_idx < len(self.timeline):
                dt = max(0.015, min(0.25, (self.timeline[next_idx]["t"] - fr["t"]) / max(0.25, speed)))
            else:
                dt = 0.05

            with self._lock:
                if self.frame_idx == idx:
                    self.frame_idx = next_idx

            now = time.monotonic()
            if now - last_state_emit >= 0.2:
                last_state_emit = now
                self._emit_state()
            # Monotonic deadline pacing eliminates _emit_frame() CPU jitter so 15Hz snapshots arrive smoothly
            next_emit_at += dt
            rem = next_emit_at - time.monotonic()
            if rem > 0.0:
                time.sleep(rem)
            elif rem < -0.25:
                next_emit_at = time.monotonic()
