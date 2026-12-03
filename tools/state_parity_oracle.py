#!/usr/bin/env python3
"""Independent Silverback64 Binary/Wire Game-State Parity Oracle.

Decodes raw `.demo` wire streams directly using Silverback64 (`silverback.bin` / `game64.so`)
protocol constants (independent of `demo_replay.py` post-processing) and diffs the authoritative
binary game state against our live WebGL2 client's internal `window.__savageDrxClient` state
captured via CDP at the exact screenshot frame.

Covers 6 equally important structural dimensions:
  1. POV Transform & Camera (`x, y, z`, `yaw, pitch`, `firstPerson`)
  2. POV Vitals, Identity & Animation (`hp, maxHp, stamina, mana, gold, level, team, type, states, anim`)
  3. POV Complete Inventory & Active Weapon (`slots 0..15`, item names, ammo counts, active slot/weapon)
  4. Other Players (`recall, precision, 3D pos MAE, Y MAE, yaw MAE, name, type, team, hp, anim`)
  5. World Buildings (`recall, precision, 3D pos MAE, type, team, hp, built`)
  6. World NPCs, Deployables & Economy (`NPC pos/dead, deployables pos/recall, team gold/stone/pools, clock`)
"""

from __future__ import annotations

import json
import math
import re
import struct
import sys
from pathlib import Path
from typing import Any

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

import demo_replay  # noqa: E402
import server  # noqa: E402

_MAPS_ASSETS_DIR = ROOT_DIR / "public" / "assets" / "maps"

_UNIT_TOKENS = (
    "worker", "nomad", "savage", "legionnaire", "medic", "chaplain",
    "ballista", "catapult", "scavenger", "stalker", "predator",
    "summoner", "behemoth",
    "monkit", "kongor", "bearloth", "oschore", "chiprel", "gerkat",
)
_NPC_TOKENS = ("monkit", "kongor", "bearloth", "oschore", "chiprel", "gerkat")
_BUILDING_TOKENS = (
    "stronghold", "lair", "armory", "arsenal", "garrison", "lab", "research",
    "siege", "tower", "outpost", "nexus", "arcana", "spire", "sanctuary",
    "charmshrine", "monastery", "factory", "shrine", "burrow", "gateway",
    "spawnflag",
)
_DEPLOYABLE_TOKENS = (
    "landmine", "fire_trap", "snare", "motion_sensor", "relocater",
    "goodiebag", "ammo_box", "human_ammo_pack",
)
_DEATH_ANIMS = frozenset((71, 72, 73, 74, 75, 116, 118))


def _strip_colors(s: str) -> str:
    txt = str(s or "")
    txt = re.sub(r"\^clan\s+\d+\^", "", txt, flags=re.IGNORECASE)
    txt = re.sub(r"\^[0-9]{3}", "", txt)
    txt = re.sub(r"\^.", "", txt)
    return txt.strip()


def _parse_kv(raw: str) -> dict[str, str]:
    out: dict[str, str] = {}
    for tok in raw.split("\xff"):
        if "\xfe" in tok:
            k, v = tok.split("\xfe", 1)
            out[k] = v
    return out


def canonical_sb_anim_family(anim1: int, anim2: int = 0, is_moving: bool = False) -> str:
    """Map raw Silverback64 (`game64.so animNames[0..142]`) anim1/anim2 IDs to canonical families."""
    lo = int(anim1 or 0)
    hi = int(anim2 or 0)
    if (71 <= lo <= 75) or lo in (116, 118):
        return "death"
    if lo == 17 or hi == 17:
        return "block"
    if (1 <= hi <= 16) or (1 <= lo <= 16):
        return "melee"
    if (83 <= hi <= 94) or hi in (104, 108) or (83 <= lo <= 94):
        return "ranged"
    if lo in (64, 117) or hi in (64, 117) or (131 <= lo <= 134) or (131 <= hi <= 134):
        return "mine"
    if lo in (65, 66, 126) or hi in (65, 66, 126) or (112 <= lo <= 115) or (112 <= hi <= 115) or (127 <= lo <= 130) or (127 <= hi <= 130):
        return "construct"
    if (67 <= lo <= 70) or (67 <= hi <= 70):
        return "wound"
    if (46 <= lo <= 57) or (46 <= hi <= 57) or (30 <= lo <= 44) or (30 <= hi <= 44):
        return "jump"
    if lo == 63 or lo == 20:
        return "walk"
    if lo == 28:
        return "sprint"
    if lo in (18, 19, 21, 22, 23, 24, 25, 26, 27, 29, 59, 60, 61, 62):
        return "run"
    if lo in (0, 45, 58) and ((77 <= hi <= 82) or hi == 102):
        return "ranged"
    if is_moving:
        return "run"
    return "idle"


def canonical_client_anim_family(anim_clip: str, anim_state: str = "", dead: bool = False, raw_anim: int | None = None) -> str:
    """Map our WebGL2 client's `animClip`/`animState` to the same canonical animation families."""
    if dead:
        return "death"
    c = str(anim_clip or "").lower()
    st = str(anim_state or "").lower()
    if "death" in c or "dead" in c or "death" in st:
        return "death"
    if "mine" in c or "mine" in st:
        return "mine"
    if "construct" in c or "repair" in c or "build" in c:
        return "construct"
    if "block" in c or "block" in st:
        return "block"
    if any(k in c for k in ("melee", "attack", "slash", "leap", "slam", "combo", "cleave", "bite")):
        return "melee"
    if any(k in c for k in ("ranged", "fire", "shoot", "cast", "reload", "bow", "crossbow")):
        return "ranged"
    if "jump" in c or "jump" in st:
        return "jump"
    if "sprint" in c or "sprint" in st:
        return "sprint"
    if "run" in c or "move" in c or "strafe" in c or "back" in c:
        return "run"
    if "walk" in c:
        return "walk"
    if "crouch" in c:
        return "crouch"
    if "wound" in c or "hurt" in c or "stun" in c:
        return "wound"
    return "idle"


def _norm_unit_type(raw: str) -> str:
    s = str(raw or "").lower().strip()
    if not s:
        return ""
    s = re.sub(r"^(human_|beast_|npc_)", "", s)
    if s == "medic":
        return "chaplain"
    if s in ("savage", "legionnaire", "nomad", "chaplain", "worker", "ballista", "catapult",
             "scavenger", "stalker", "predator", "summoner", "behemoth",
             "monkit", "kongor", "bearloth", "oschore", "chiprel", "gerkat"):
        return s
    for tok in _UNIT_TOKENS:
        if tok in s:
            return tok
    return s


def _norm_building_type(raw: str) -> str:
    s = str(raw or "").lower().strip()
    s = re.sub(r"^(human_|beast_)", "", s)
    s = re.sub(r"\d+$", "", s).strip("_")
    aliases = {
        "stronghold": "hq", "lair": "hq",
        "sub_lair": "sub_lair", "sublair": "sub_lair",
        "charmshrine": "charmshrine", "charm_shrine": "charmshrine",
        "spawnflag": "spawnflag",
        "arrow_tower": "tower", "guard_tower": "tower", "cannon_tower": "tower",
        "spire": "tower", "lightning_spire": "tower", "strata_spire": "tower",
        "outpost": "garrison",
        "siege_workshop": "siege", "siegeworkshop": "siege",
        "academy": "lab", "chemistry_lab": "lab", "electric_lab": "lab", "magnetic_lab": "lab",
    }
    for k, v in aliases.items():
        if k in s:
            return v
    return s


def _norm_item_name(raw: str) -> str:
    s = str(raw or "").lower().strip()
    if not s:
        return ""
    s = s.replace("wep_", "").replace("item_", "").replace(".png", "")
    # Canonical Silverback item / weapon tokens
    if s.endswith("_melee") or s in ("melee", "sword", "claw", "hatchet", "axe", "mace", "staff_melee"):
        return "melee"
    synonyms = {
        "human_bow": "bow", "hunting_bow": "bow", "bow": "bow",
        "human_crossbow": "crossbow", "crossbow": "crossbow",
        "human_repeater": "repeater", "repeater": "repeater",
        "human_fluxgun": "fluxgun", "fluxgun": "fluxgun", "flux": "fluxgun",
        "human_coilrifle": "coilrifle", "coilrifle": "coilrifle", "coil": "coilrifle",
        "human_pulsegun": "pulsegun", "pulsegun": "pulsegun", "pulsecannon": "pulsegun",
        "human_discharger": "discharger", "discharger": "discharger",
        "human_blaze": "blaze", "incinerator": "blaze", "blaze": "blaze",
        "human_scattergun": "scattergun", "scattergun": "scattergun",
        "human_launcher": "launcher", "launcher": "launcher", "mortar": "launcher",
        "human_sniper": "sniper", "sniper": "sniper",
        "human_medkit": "medkit", "medkit": "medkit",
        "human_ammo_pack": "ammo_pack", "ammo_pack": "ammo_pack", "ammopack": "ammo_pack",
        "human_landmine": "landmine", "landmine": "landmine",
        "human_motion_sensor": "sensor", "motion_sensor": "sensor", "sensor": "sensor",
        "human_relocater": "relocater", "human_relocater_trigger": "relocater", "relocater": "relocater",
        "human_adrenaline": "adrenaline", "adrenaline": "adrenaline",
        "human_electrify": "electrify", "electrify": "electrify",
        "human_magnetic_shield": "shield", "shield": "shield",
        "human_heal": "heal", "scepter_heal": "heal",
        "beast_strata": "strata", "beast_strata1": "strata", "strata": "strata",
        "beast_strata2": "strata2", "strata2": "strata2",
        "beast_strata3": "strata3", "strata3": "strata3",
        "beast_fire": "fire", "beast_fire1": "fire", "beast_fire2": "fire2", "beast_fire3": "fire3",
        "beast_entropy": "entropy", "beast_entropy1": "entropy", "beast_entropy2": "entropy2",
        "beast_tempest": "tempest", "beast_venom": "venom", "beast_rabid": "rabid",
        "beast_spore": "spore", "beast_heal": "heal", "beast_entangle": "entangle",
        "beast_camouflage": "camouflage", "beast_staminaregen": "staminaregen",
        "beast_fire_trap": "fire_trap", "beast_snare": "snare",
        "beast_portal": "portal", "beast_sacrifice": "sacrifice", "beast_summon": "summon",
        "beast_protect": "protect", "beast_sixth_sense": "sixth_sense", "beast_immolate": "immolate",
    }
    if s in synonyms:
        return synonyms[s]
    s2 = re.sub(r"^(human_|beast_)", "", s)
    return synonyms.get(s2, s2)


def _ang_diff_deg(a_rad: float, b_rad: float) -> float:
    d = (float(a_rad) - float(b_rad)) % (2.0 * math.pi)
    if d > math.pi:
        d -= 2.0 * math.pi
    return abs(math.degrees(d))


def _resolve_world_half(world_name: str, map_url: str) -> float:
    w_key = str(world_name or "").lower()
    bundled = _MAPS_ASSETS_DIR / f"{w_key}.json"
    if bundled.exists():
        try:
            j = json.loads(bundled.read_text(encoding="utf-8"))
            if j.get("worldHalf"):
                return float(j["worldHalf"])
        except Exception:
            pass
    overrides = {
        "alpinevalley": 320.0, "blood_fixed": 240.0, "chevalier1v6": 320.0,
        "crossroads": 320.0, "epoch": 240.0, "frayish": 240.0,
        "glacierpeak": 320.0, "glacierpoint": 320.0, "greenscreen_chiprels": 160.0,
        "guardian": 240.0, "savagegrounds1_fixed": 320.0, "tuskanflats": 320.0,
        "tropical": 240.0, "benchmark": 80.0, "xr_3_deadlock2": 240.0,
        "xr_3_duskhills": 160.0, "xr_transsylvania": 240.0,
    }
    if w_key in overrides:
        return overrides[w_key]
    try:
        info = server._fetch_and_parse_drx_map(world_name, map_url)
        if isinstance(info, dict) and info.get("ok") and info.get("worldHalf"):
            return float(info["worldHalf"])
    except Exception:
        pass
    return 160.0


def extract_binary_ground_truth(
    demo_path: Path,
    demo_t: float,
    world_half: float | None = None,
) -> dict[str, Any]:
    """Independent wire-level Silverback64 binary state extraction at `demo_t`."""
    data = demo_path.read_bytes()
    dec_cls = server.SilverbackNetDecoder
    engine, client_num, ss, off = demo_replay._read_demo_header_and_ss(data)
    xr_mode, has_ps2, has_obj2 = demo_replay._detect_demo_schema(dec_cls, data, off, engine)

    s0 = _parse_kv(ss.get(0, ""))
    s1 = _parse_kv(ss.get(1, ""))
    world_name = s0.get("svr_world", "eden2") or "eden2"
    map_url = s0.get("svr_mapurl", "https://sav1maps.savagedrx.com")
    wh = float(world_half) if world_half is not None else _resolve_world_half(world_name, map_url)
    world_scale = 0.05

    obj_types: dict[int, str] = {}
    for k, v in _parse_kv(ss.get(3, "")).items():
        if k.isdigit():
            obj_types[int(k)] = v

    # Verified game64.so CL_StateStringModified (0x12a708): ST_CLIENT_INFO = ST_TIME_OF_DAY + 1
    if "\xffstart\xfe" in ss.get(13, "") or "\xffstatus\xfe" in ss.get(12, ""):
        client_ss_base = 14
    elif "\xffstart\xfe" in ss.get(12, "") or "\xffstatus\xfe" in ss.get(11, ""):
        client_ss_base = 13
    else:
        client_ss_base = 14
    ext_ss_base = client_ss_base + 230
    is_128 = bool(
        s1.get("svr_128playerSupport") == "1"
        or client_num >= 64
        or any(ext_ss_base <= sid < ext_ss_base + 64 and "\xffn\xfe" in rv for sid, rv in ss.items())
    )
    max_clients = 128 if is_128 else 64

    clients: dict[int, dict[str, str]] = {}
    for cid in range(64):
        raw = ss.get(client_ss_base + cid, "")
        if raw:
            d = _parse_kv(raw)
            if d.get("n"):
                clients[cid] = d
    if is_128:
        for cid in range(64, 128):
            raw = ss.get(ext_ss_base + (cid - 64), "")
            if raw:
                d = _parse_kv(raw)
                if d.get("n"):
                    clients[cid] = d

    team_commanders: dict[int, int] = {1: -1, 2: -1}
    team_stats: dict[int, dict[str, int]] = {1: {"g": 0, "s": 0}, 2: {"g": 0, "s": 0}}
    for tsid, raw_ts in ss.items():
        if "\xffr\xfe" in raw_ts and "\xffc\xfe" in raw_ts:
            tkv = _parse_kv(raw_ts)
            try:
                tr, tc = int(tkv.get("r", -1)), int(tkv.get("c", -1))
                if tr in (1, 2):
                    team_commanders[tr] = tc
            except ValueError:
                pass
        elif tsid in (437, 438) and ("\xffg\xfe" in raw_ts or "\xffs\xfe" in raw_ts):
            tidx = 1 if tsid == 437 else 2
            for k, v in _parse_kv(raw_ts).items():
                if k in ("g", "s") and str(v).lstrip("-").isdigit():
                    team_stats[tidx][k] = int(v)

    frames_ring: dict[int, dict[int, dict[str, Any]]] = {}
    frame_id_at_slot: dict[int, int] = {}
    entities: dict[int, dict[str, Any]] = {}
    pending_frame = 0
    pending_chunk = 0
    pending_ents: dict[int, dict[str, Any]] | None = None
    cur_ps: dict[str, Any] = {}
    cur_ps2: dict[str, Any] = {}
    first_t_ms: int | None = None
    cur_svt_ms: int | None = None
    last_rel_s = 0.0
    last_tr_raw: list[int] | None = None

    pos = off
    while pos < len(data):
        rt = data[pos]
        pos += 1
        if rt == 255 or rt != 0 or pos + 12 > len(data):
            break
        _t1, t2_ms, plen = struct.unpack_from("<III", data, pos)
        pos += 12
        if plen > len(data) - pos:
            break
        pkt = data[pos : pos + plen]
        pos += plen
        if len(pkt) < 6:
            continue
        if pkt[4] != 0:
            rb = pkt[5:]
            bp = 0
            nb = len(rb)
            while bp + 4 <= nb:
                if rb[bp] == 0x0A and rb[bp + 3] == 0xFF:
                    sid = struct.unpack_from("<H", rb, bp + 1)[0]
                    ez = rb.find(0, bp + 3)
                    if ez < 0:
                        ez = nb
                    sstr = rb[bp + 3 : ez].decode("latin1", "replace")
                    kv = _parse_kv(sstr)
                    if sid == 3:
                        for ok_k, ok_v in kv.items():
                            if ok_k.isdigit() and ok_v:
                                obj_types[int(ok_k)] = ok_v
                    elif kv.get("n") and "t" in kv:
                        if client_ss_base <= sid < client_ss_base + 64:
                            clients[sid - client_ss_base] = kv
                        elif is_128 and ext_ss_base <= sid < ext_ss_base + 64:
                            clients[64 + (sid - ext_ss_base)] = kv
                    elif "r" in kv and "c" in kv:
                        try:
                            tr, tc = int(kv["r"]), int(kv["c"])
                            if tr in (1, 2):
                                team_commanders[tr] = tc
                        except ValueError:
                            pass
                    bp = ez + 1
                else:
                    bp += 1
            continue

        f_off, tr_vals = demo_replay._parse_unreliable_cmds(pkt, 5)
        if tr_vals is not None:
            last_tr_raw = tr_vals
            rec_t = int(clients.get(client_num, {}).get("t") or 0)
            ps_t = int(cur_ps.get("ps1_97") or 0)
            tt = ps_t if ps_t in (1, 2) else rec_t
            if tt in (1, 2):
                team_stats[tt]["s"] = int(tr_vals[0])
                team_stats[tt]["g"] = int(tr_vals[1])
                team_stats[tt]["p0"] = int(tr_vals[2]) if len(tr_vals) > 2 else 0
                team_stats[tt]["p1"] = int(tr_vals[3]) if len(tr_vals) > 3 else 0
                team_stats[tt]["p2"] = int(tr_vals[4]) if len(tr_vals) > 4 else 0

        if f_off >= len(pkt):
            continue
        op = pkt[f_off]
        epos = 0
        cur_frame = 0
        fragmented = False
        active_ents: dict[int, dict[str, Any]] | None = None

        if op == 0x05 and f_off + 13 <= len(pkt):
            _svt, d_frame, cur_frame = struct.unpack_from("<iii", pkt, f_off + 1)
            if _svt > 0:
                cur_svt_ms = _svt
            if d_frame > 0 and frame_id_at_slot.get(d_frame & 0x1FF) == d_frame:
                active_ents = {k: dict(v) for k, v in frames_ring[d_frame & 0x1FF].items()}
            elif d_frame == 0:
                active_ents = {}
            else:
                active_ents = {k: dict(v) for k, v in entities.items()}
            cur = f_off + 13
            if cur < len(pkt) and pkt[cur] == 0x04:
                cur += 1
                ps1_d, cur = dec_cls.read_struct_diff(pkt, cur, dec_cls.PLAYER_STATE1_DESC, xr_mode=xr_mode)
                if ps1_d:
                    cur_ps.update(ps1_d)
                if has_ps2:
                    ps2_d, cur = dec_cls.read_struct_diff(pkt, cur, dec_cls.PLAYER_STATE2_DESC, xr_mode=True)
                    if ps2_d:
                        cur_ps2.update(ps2_d)
                _, cur = dec_cls.read_net_events(pkt, cur)
            if cur < len(pkt) and pkt[cur] == 0x03:
                epos = cur + 1
        elif op == 0x06 and f_off + 7 <= len(pkt):
            cf = struct.unpack_from("<i", pkt, f_off + 1)[0]
            ci = pkt[f_off + 5]
            if cf == pending_frame and ci == pending_chunk and pkt[f_off + 6] == 0x03:
                cur_frame = cf
                active_ents = pending_ents
                pending_chunk = ci + 1
                epos = f_off + 7

        if active_ents is not None and epos > 0:
            while epos + 2 <= len(pkt):
                h = struct.unpack_from("<H", pkt, epos)[0]
                epos += 2
                if h == 0x4000:
                    fragmented = True
                    break
                if h == 0x2000:
                    break
                oid = h & 0x03FF
                has_ev = bool(h & 0x0800)
                if h & 0x9000:
                    active_ents.pop(oid, None)
                    continue
                f1, p1 = dec_cls.read_struct_diff(pkt, epos, dec_cls.XR_BASE_OBJECT_DESC, xr_mode=xr_mode)
                if p1 <= epos:
                    break
                if has_obj2:
                    f2, epos = dec_cls.read_struct_diff(pkt, p1, dec_cls.XR_BASE_OBJECT2_DESC, xr_mode=True)
                else:
                    f2 = {}
                    epos = p1
                if has_ev:
                    _, epos = dec_cls.read_net_events(pkt, epos)
                ent = active_ents.get(oid)
                if ent is None:
                    ent = {"id": oid}
                    active_ents[oid] = ent
                if f1:
                    ent.update(f1)
                if f2:
                    ent.update(f2)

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
                    entities = active_ents
                    if first_t_ms is None:
                        first_t_ms = t2_ms
                    last_rel_s = max(0.0, (t2_ms - first_t_ms) / 1000.0)
                    if last_rel_s >= demo_t - 0.02:
                        break

    # Build authoritative binary POV state
    pvx = float(cur_ps.get("ps1_1", 0.0)) * world_scale - wh
    pvz = wh - float(cur_ps.get("ps1_2", 0.0)) * world_scale
    pvy = float(cur_ps.get("ps1_3", 0.0)) * world_scale
    raw_pitch = float(cur_ps.get("ps1_4", 0.0))
    if raw_pitch > 180.0:
        raw_pitch -= 360.0
    raw_yaw = float(cur_ps.get("ps1_6", 0.0))
    ps_flags = int(cur_ps.get("ps1_17") or 0)
    ps_status = int(cur_ps.get("ps1_96") or 0)
    ps_team = int(cur_ps.get("ps1_97") or 0)
    rec_team = int(clients.get(client_num, {}).get("t") or 0)
    pov_team = ps_team if ps_team in (1, 2) else rec_team
    ps_wpn_state = int(cur_ps.get("ps1_28") or 0)
    ps_anim = int(cur_ps.get("ps1_11") or 0)
    ps_anim2 = int(cur_ps.get("ps1_12") or 0)
    ps_type_name = obj_types.get(int(cur_ps.get("ps1_89") or 0), "")
    ps_hp = int(cur_ps.get("ps1_16") or 0)
    ps_max_hp = int(cur_ps.get("ps1_90") or max(250, ps_hp))
    ps_stam = int(cur_ps.get("ps1_14") or 0)
    ps_max_stam = int(cur_ps.get("ps1_91") or 0)
    ps_mana = int(cur_ps.get("ps1_40") or 0)
    ps_gold = int(cur_ps.get("ps1_37") or 0)
    ps_level = int(cur_ps.get("ps1_36") or 1)
    ps_states = sorted(int(cur_ps.get(f"ps1_{si}") or 0) for si in range(98, 106) if int(cur_ps.get(f"ps1_{si}") or 0) > 0)

    inventory: list[dict[str, Any]] = []
    for idx in range(16):
        tid = int(cur_ps.get(f"ps1_{73 + idx}") or 0)
        if tid > 0:
            iname = obj_types.get(tid, "")
            ammo_raw = cur_ps.get(f"ps1_{57 + idx}")
            inventory.append({
                "slot": idx,
                "id": tid,
                "name": iname,
                "norm": _norm_item_name(iname),
                "ammo": int(ammo_raw) if ammo_raw is not None else -1,
            })

    active_inv = next((it for it in inventory if it["slot"] == ps_wpn_state), None)
    active_wep = active_inv["name"] if active_inv else obj_types.get(int(cur_ps.get("ps1_74") or cur_ps.get("ps1_73") or 0), "")
    active_ammo = active_inv["ammo"] if active_inv else int(cur_ps.get("ps1_58") or -1)

    is_spec = bool((ps_flags & 0x20) or rec_team == 0 or ps_status == 5)
    chase_cid = int(cur_ps.get("ps1_92") or -1) if is_spec else -1
    if not (0 <= chase_cid < max_clients and chase_cid != client_num and chase_cid in entities):
        chase_cid = -1
    follow_name = _strip_colors(clients.get(chase_cid, {}).get("n", "")) if chase_cid >= 0 else ""

    # Determine 1P mode per Silverback64 rules
    is_beast_3p_spell = (
        ps_type_name.startswith("beast_")
        and ps_wpn_state != 1
        and any(tok in active_wep.lower() for tok in ("heal", "entangle", "_melee"))
    )
    first_person = (not is_beast_3p_spell) and (
        ps_wpn_state == 1 or bool((ps_flags & 0x2000) and ps_wpn_state != 0)
    )
    if rec_team == 0 and chase_cid < 0:
        first_person = False

    pov_vel_mag = math.hypot(float(cur_ps.get("ps1_7") or 0.0), float(cur_ps.get("ps1_8") or 0.0))
    pov_gt = {
        "x": round(pvx, 3),
        "y": round(pvy, 3),
        "z": round(pvz, 3),
        "yaw": round(math.radians(raw_yaw) + math.pi, 4),
        "pitch": round(math.radians(raw_pitch), 4),
        "hp": ps_hp,
        "maxHp": ps_max_hp,
        "staminaMs": ps_stam,
        "maxStaminaMs": ps_max_stam,
        "mana": ps_mana,
        "gold": ps_gold,
        "level": ps_level,
        "team": pov_team,
        "typeName": ps_type_name,
        "typeNorm": _norm_unit_type(ps_type_name),
        "firstPerson": first_person,
        "status": ps_status,
        "flags": ps_flags,
        "weaponState": ps_wpn_state,
        "slot": ps_wpn_state + 1,
        "weaponName": active_wep,
        "weaponNorm": _norm_item_name(active_wep),
        "ammo": active_ammo,
        "anim": ps_anim,
        "anim2": ps_anim2,
        "animFamily": canonical_sb_anim_family(ps_anim, ps_anim2, pov_vel_mag > 4.0),
        "states": ps_states,
        "inventory": inventory,
        "clientNum": client_num,
        "followClientNum": chase_cid if chase_cid >= 0 else None,
        "followName": follow_name,
        "isSpectating": is_spec,
        "matchTime": round(cur_svt_ms / 1000.0, 2) if cur_svt_ms else round(last_rel_s, 2),
    }

    players_gt: list[dict[str, Any]] = []
    buildings_gt: list[dict[str, Any]] = []
    npcs_gt: list[dict[str, Any]] = []
    deployables_gt: list[dict[str, Any]] = []

    for oid, ent in sorted(entities.items()):
        if "pos_x" not in ent or "pos_y" not in ent:
            continue
        wx = float(ent["pos_x"]) * world_scale - wh
        wz = wh - float(ent["pos_y"]) * world_scale
        wy = float(ent.get("pos_z", 0.0)) * world_scale
        if abs(wx) > wh or abs(wz) > wh:
            continue
        tid = int(ent.get("type") or 0)
        tname = obj_types.get(tid, "")
        tlow = tname.lower()
        if not tlow:
            continue
        yaw = math.radians(float(ent.get("ang_z") or 0.0)) + math.pi
        a1 = int(ent.get("anim") or 0)
        a2 = int(ent.get("anim2") or 0)
        hp = 0 if a1 in _DEATH_ANIMS else max(0, int(ent.get("health") or 0))
        max_hp = int(ent.get("full_health") or max(250, hp))
        if max_hp <= 0 or max_hp > 100000:
            max_hp = max(250, hp)
        team = int(ent.get("team") or 0)
        exflags = int(ent.get("exflags") or 0)
        is_wep_proj = tlow.endswith("_weapon") or tlow.endswith("_proj")
        if is_wep_proj:
            continue

        if (oid < max_clients and (oid in clients or any(tok in tlow for tok in _UNIT_TOKENS))) or ("worker" in tlow):
            cname = _strip_colors(clients.get(oid, {}).get("n", "")) if oid < max_clients else ""
            vel_m = math.hypot(float(ent.get("vel_x") or 0.0), float(ent.get("vel_y") or 0.0))
            if team == 0 and oid < max_clients and oid in clients and str(clients[oid].get("t", "")).isdigit():
                team = int(clients[oid]["t"])
            players_gt.append({
                "id": oid,
                "name": cname,
                "team": team,
                "typeName": tname,
                "typeNorm": _norm_unit_type(tname),
                "x": round(wx, 3),
                "y": round(wy, 3),
                "z": round(wz, 3),
                "yaw": round(yaw, 4),
                "hp": hp,
                "maxHp": max_hp,
                "dead": hp <= 0 or a1 in _DEATH_ANIMS,
                "anim": a1,
                "anim2": a2,
                "animFamily": canonical_sb_anim_family(a1, a2, vel_m > 4.0),
                "weaponName": obj_types.get(int(ent.get("weapon") or 0), ""),
            })
        elif any(nt in tlow for nt in _NPC_TOKENS):
            vel_m = math.hypot(float(ent.get("vel_x") or 0.0), float(ent.get("vel_y") or 0.0))
            npcs_gt.append({
                "id": oid,
                "typeName": tname,
                "typeNorm": _norm_unit_type(tname),
                "x": round(wx, 3),
                "y": round(wy, 3),
                "z": round(wz, 3),
                "hp": hp,
                "dead": hp <= 0 or a1 in _DEATH_ANIMS,
                "animFamily": canonical_sb_anim_family(a1, a2, vel_m > 4.0),
            })
        elif tlow == "spawnflag" or (tlow.startswith(("human_", "beast_")) and any(bt in tlow for bt in _BUILDING_TOKENS)):
            objflags = int(ent.get("objflags") or 0)
            buildings_gt.append({
                "id": oid,
                "typeName": tname,
                "typeNorm": _norm_building_type(tname),
                "team": team,
                "x": round(wx, 3),
                "y": round(wy, 3),
                "z": round(wz, 3),
                "yaw": round(yaw, 4),
                "hp": hp,
                "maxHp": max_hp,
                "built": not bool(objflags & 0x04),
            })
        elif any(dt in tlow for dt in _DEPLOYABLE_TOKENS) and not (exflags & 0x200):
            deployables_gt.append({
                "id": oid,
                "typeName": tname,
                "team": team,
                "x": round(wx, 3),
                "y": round(wy, 3),
                "z": round(wz, 3),
            })

    econ_team = pov_team if pov_team in (1, 2) else 1
    econ_gt = dict(team_stats.get(econ_team, {"g": 0, "s": 0}))
    if is_spec and follow_name:
        # Spectators do not display team resources in official Silverback64 HUD
        econ_gt = {"g": 0, "s": 0, "spectatorMasked": True}

    return {
        "demo": demo_path.name,
        "map": world_name,
        "worldHalf": wh,
        "demo_t": round(last_rel_s, 3),
        "pov": pov_gt,
        "players": players_gt,
        "buildings": buildings_gt,
        "npcs": npcs_gt,
        "deployables": deployables_gt,
        "economy": econ_gt,
    }


CLIENT_STATE_EXTRACTOR_JS = r"""(() => {
  const c = window.__savageDrxClient;
  if (!c || !c.world) return null;
  const w = c.world;
  const allyTeamNum = w.allyFaction === 'beast' ? 2 : 1;
  const teamToNum = (t, fac) => {
    if (t === 'ally') return allyTeamNum;
    if (t === 'enemy') return allyTeamNum === 1 ? 2 : 1;
    if (t === 1 || t === 2) return t;
    if (fac === 'beast') return 2;
    if (fac === 'human') return 1;
    return 0;
  };
  const tu = c.uiState?.specTargetUnit || null;
  const actor = (tu && (!tu.dead || c._nativeDemoState)) ? tu : w.player;
  let cam = null;
  try {
    if (typeof c._buildCameraState === 'function') cam = c._buildCameraState(0, 1.0);
  } catch (_) {}

  // Extract live HUD inventory slots (what the player actually sees & has equipped)
  const hudSlots = [];
  for (let i = 1; i <= 5; i++) {
    const btn = document.getElementById(`slot-${i}-btn`);
    const img = document.getElementById(`slot-${i}-icon`);
    const cnt = document.getElementById(`slot-${i}-count`);
    const nm = document.getElementById(`slot-${i}-name`);
    const hidden = !btn || btn.classList.contains('hidden') || btn.classList.contains('empty');
    if (!hidden) {
      const src = img ? String(img.getAttribute('src') || '') : '';
      const stem = src.split('/').pop() || '';
      const countTxt = cnt && !cnt.classList.contains('hidden') ? String(cnt.textContent || '').trim() : '';
      const ammoVal = /^-?\d+$/.test(countTxt) ? Number(countTxt) : -1;
      hudSlots.push({
        slot: i - 1,
        active: Boolean(btn.classList.contains('active')),
        iconStem: stem,
        label: nm ? String(nm.textContent || '').trim() : '',
        ammo: ammoVal,
      });
    }
  }

  const povInv = Array.isArray(w.drxPov?.inventory)
    ? w.drxPov.inventory.map((it) => ({
        slot: Number(it.slot),
        name: String(it.name || ''),
        ammo: it.ammo !== undefined && it.ammo !== null ? Number(it.ammo) : -1,
      }))
    : [];

  const p = actor || {};
  const isFp = Boolean(cam ? cam.isFirstPerson : (c.cameraMode === 'firstperson' || w.drxPov?.firstPerson));
  const camYaw = cam && Number.isFinite(cam.targetX - cam.eyeX)
    ? Math.atan2(cam.targetX - cam.eyeX, cam.targetZ - cam.eyeZ)
    : Number(p.yaw || 0);
  const camHoriz = cam ? Math.hypot(cam.targetX - cam.eyeX, cam.targetZ - cam.eyeZ) : 10;
  const camPitch = cam && camHoriz > 1e-4
    ? Math.atan2(cam.targetY - cam.eyeY, camHoriz)
    : Number(p.pitch || 0);

  const activeSlot = Number(p.activeSlot || w.player?.activeSlot || 1);
  const eqWep = p.equippedWeapon || w.player?.equippedWeapon || null;
  const activeWepLive = activeSlot === 1 ? 'melee' : String(w.drxPov?.weaponName || eqWep?.id || '');
  const livePov = {
    x: Number(isFp && cam && Number.isFinite(cam.eyeX) ? cam.eyeX : (p.x ?? 0)),
    y: Number(p.y ?? 0),
    z: Number(isFp && cam && Number.isFinite(cam.eyeZ) ? cam.eyeZ : (p.z ?? 0)),
    actorX: Number(p.x ?? 0),
    actorY: Number(p.y ?? 0),
    actorZ: Number(p.z ?? 0),
    yaw: Number(camYaw),
    pitch: Number(isFp ? camPitch : (Number.isFinite(Number(w.drxPov?.pitch)) ? Number(w.drxPov.pitch) : camPitch)),
    hp: Number(p.hp ?? w.drxPov?.hp ?? 0),
    maxHp: Number(p.maxHp ?? w.drxPov?.maxHp ?? 250),
    stamina: Number(p.stamina ?? 0),
    maxStamina: Number(p.maxStamina ?? 100),
    mana: Number(w.drxPov?.mana ?? p.mana ?? 0),
    gold: Number(w.player?.gold ?? w.drxPov?.gold ?? 0),
    level: Number(p.level ?? w.player?.level ?? 1),
    team: teamToNum(p.team, p.faction),
    typeName: `${p.faction || ''}_${p.classId || ''}`.replace(/^_|_$/g, ''),
    dead: Boolean(p.dead),
    firstPerson: isFp,
    slot: activeSlot,
    weaponName: activeWepLive,
    ammo: Number(p.ammo ?? w.drxPov?.ammo ?? -1),
    animClip: String(p.animClip || 'idle'),
    animState: String(p.animState || 'idle'),
    drxRawAnim: p.drxRawAnim !== undefined ? Number(p.drxRawAnim) : null,
    states: Array.isArray(w.drxPov?.states) ? w.drxPov.states.map(Number) : [],
    inventory: povInv,
    hudSlots,
    followName: String(w.drxPov?.followName || ''),
    matchTime: Number(w.drxPov?.matchTime ?? w.time ?? 0),
  };

  const units = [];
  for (const u of w.units || []) {
    if (!u || u.isNPC) continue;
    units.push({
      drxEntId: u.drxEntId !== undefined && u.drxEntId !== null ? Number(u.drxEntId) : null,
      drxClientNum: u.drxClientNum !== undefined && u.drxClientNum !== null ? Number(u.drxClientNum) : null,
      name: String(u.name || ''),
      team: teamToNum(u.team, u.faction),
      typeName: `${u.faction || ''}_${u.classId || ''}`.replace(/^_|_$/g, ''),
      x: Number(u.x || 0),
      y: Number(u.y || 0),
      z: Number(u.z || 0),
      yaw: Number(u.yaw || 0),
      hp: Number(u.hp || 0),
      maxHp: Number(u.maxHp || 250),
      dead: Boolean(u.dead),
      animClip: String(u.animClip || 'idle'),
      animState: String(u.animState || 'idle'),
      drxRawAnim: u.drxRawAnim !== undefined ? Number(u.drxRawAnim) : null,
      isPlayer: Boolean(u.isPlayer),
    });
  }

  const buildings = [];
  for (const b of w.buildings || []) {
    if (!b) continue;
    buildings.push({
      drxEntId: b.drxEntId !== undefined && b.drxEntId !== null ? Number(b.drxEntId) : null,
      typeName: String(b.drxTypeName || b.defId || b.def?.id || b.type || b.name || ''),
      team: teamToNum(b.team, b.faction),
      x: Number(b.x || 0),
      y: Number(b.y || 0),
      z: Number(b.z || 0),
      yaw: Number(b.yaw || 0),
      hp: Number(b.hp || 0),
      maxHp: Number(b.maxHp || 2000),
      built: Boolean(b.built),
      isHQ: Boolean(b.isHQ),
    });
  }
  for (const pr of w.props || []) {
    if (pr && pr.kind === 'spawnflag' && pr.drxEntId != null) {
      buildings.push({
        drxEntId: Number(pr.drxEntId),
        typeName: 'spawnflag',
        team: pr.team === 'neutral' ? 0 : teamToNum(pr.team, ''),
        x: Number(pr.x || 0),
        y: Number(pr.y || 0),
        z: Number(pr.z || 0),
        yaw: Number(pr.yaw || 0),
        hp: 1000,
        maxHp: 1000,
        built: true,
        isHQ: false,
      });
    }
  }

  const npcs = [];
  for (const n of w.npcs || []) {
    if (!n) continue;
    npcs.push({
      drxEntId: n.drxEntId !== undefined && n.drxEntId !== null ? Number(n.drxEntId) : null,
      typeName: String(n.type || n.classId || n.npcType || ''),
      x: Number(n.x || 0),
      y: Number(n.y || 0),
      z: Number(n.z || 0),
      hp: Number(n.hp || 0),
      dead: Boolean(n.dead),
      animClip: String(n.animClip || 'idle'),
    });
  }

  const deployables = [];
  for (const gb of w.goodieBags || []) {
    if (!gb || gb.collected) continue;
    deployables.push({
      drxEntId: gb.drxEntId != null ? Number(gb.drxEntId) : null,
      typeName: String(gb.kind || 'goodiebag'),
      x: Number(gb.x || 0),
      y: Number(gb.y || 0),
      z: Number(gb.z || 0),
    });
  }
  for (const d of w.deployables || []) {
    if (!d || d.dead) continue;
    deployables.push({
      drxEntId: d.drxEntId != null ? Number(d.drxEntId) : null,
      typeName: String(d.kind || d.type || ''),
      x: Number(d.x || 0),
      y: Number(d.y || 0),
      z: Number(d.z || 0),
    });
  }

  const ally = w.teams?.ally || {};
  const economy = {
    g: Math.floor(Number(ally.gold || 0)),
    s: Math.floor(Number(ally.redstone || 0)),
    pools: Array.isArray(ally.resourcePools) ? ally.resourcePools.map((v) => Math.floor(Number(v || 0))) : null,
  };

  return {
    map: String(w.mapId || ''),
    demoTime: Number.isFinite(Number(c._nativeDemoState?.currentTime)) ? Number(c._nativeDemoState.currentTime) : null,
    pov: livePov,
    players: units,
    buildings,
    npcs,
    deployables,
    economy,
  };
})()"""


def compare_game_states(gt: dict[str, Any], cl: dict[str, Any] | None) -> dict[str, Any]:
    """Compare authoritative Silverback64 binary state (`gt`) vs live WebGL2 client state (`cl`)."""
    if not cl or not cl.get("pov"):
        return {
            "state_parity": 0.0,
            "dimensions": {},
            "metrics": {"error": "Missing live client state"},
            "top_mismatches": ["No client state captured"],
        }

    mismatches: list[str] = []
    gp = gt["pov"]
    cp = cl["pov"]

    # --- D1: POV Transform & Camera (20%) ---
    # When spectating another unit in 3P, compare against actor pos or camera pos depending on 1P
    pos_dx = float(cp["x"]) - float(gp["x"])
    pos_dz = float(cp["z"]) - float(gp["z"])
    pos_dy = float(cp["y"]) - float(gp["y"])
    pov_xz_err = math.hypot(pos_dx, pos_dz)
    pov_y_err = abs(pos_dy)
    pov_pos_err = math.sqrt(pos_dx * pos_dx + pos_dy * pos_dy + pos_dz * pos_dz)
    # In 3P spectator chasecam, ps1_1..3 can be the chasecam offset (~2-3m) while actor is at target entity;
    # if spectating a known followClientNum, also check against followed GT player entity!
    if gp.get("isSpectating") and gp.get("followClientNum") is not None:
        f_gt = next((u for u in gt["players"] if u["id"] == gp["followClientNum"]), None)
        if f_gt:
            adx = float(cp.get("actorX", cp["x"])) - float(f_gt["x"])
            adz = float(cp.get("actorZ", cp["z"])) - float(f_gt["z"])
            ady = float(cp.get("actorY", cp["y"])) - float(f_gt["y"])
            alt_pos = math.sqrt(adx * adx + ady * ady + adz * adz)
            if alt_pos < pov_pos_err:
                pov_pos_err = alt_pos
                pov_xz_err = math.hypot(adx, adz)
                pov_y_err = abs(ady)

    pov_yaw_err = _ang_diff_deg(cp["yaw"], gp["yaw"])
    pov_pitch_err = abs(math.degrees(float(cp["pitch"]) - float(gp["pitch"])))
    fp_match = 1.0 if bool(cp["firstPerson"]) == bool(gp["firstPerson"]) else 0.0

    pos_score = math.exp(-pov_pos_err / 2.0)
    y_score = math.exp(-pov_y_err / 1.0)
    yaw_score = math.exp(-pov_yaw_err / 20.0)
    pitch_score = math.exp(-pov_pitch_err / 15.0)
    d1_score = 0.35 * pos_score + 0.20 * y_score + 0.20 * yaw_score + 0.10 * pitch_score + 0.15 * fp_match

    if pov_pos_err > 0.5:
        mismatches.append(f"POV pos err={pov_pos_err:.2f}m (xz={pov_xz_err:.2f}m, y={pov_y_err:.2f}m: gt_y={gp['y']:.2f} vs cl_y={cp['y']:.2f})")
    if pov_yaw_err > 8.0:
        mismatches.append(f"POV yaw err={pov_yaw_err:.1f}deg")
    if fp_match < 0.5:
        mismatches.append(f"POV camera mode mismatch: gt_1P={gp['firstPerson']} vs cl_1P={cp['firstPerson']}")

    # --- D2: POV Vitals, Identity & Animation (15%) ---
    hp_err = abs(float(cp["hp"]) - float(gp["hp"]))
    hp_score = math.exp(-hp_err / max(25.0, 0.15 * max(1.0, float(gp["maxHp"]))))
    team_match = 1.0 if int(cp["team"]) == int(gp["team"]) or gp["team"] == 0 else 0.0
    type_match = 1.0 if (not gp["typeNorm"]) or (_norm_unit_type(cp["typeName"]) == gp["typeNorm"]) else 0.0
    level_match = 1.0 if int(cp["level"]) == int(gp["level"]) else 0.0
    gold_err = abs(float(cp["gold"]) - float(gp["gold"]))
    gold_score = 1.0 if gold_err <= 5 else math.exp(-gold_err / max(200.0, 0.2 * max(1.0, float(gp["gold"]))))
    gt_states = set(gp.get("states") or [])
    cl_states = set(cp.get("states") or [])
    states_jacc = 1.0 if (not gt_states and not cl_states) else (len(gt_states & cl_states) / max(1, len(gt_states | cl_states)))

    gt_anim_fam = gp["animFamily"]
    cl_anim_fam = canonical_client_anim_family(cp.get("animClip", ""), cp.get("animState", ""), bool(cp.get("dead")), cp.get("drxRawAnim"))
    # Allow run/walk/sprint close match (0.75) vs exact (1.0)
    if cl_anim_fam == gt_anim_fam:
        pov_anim_acc = 1.0
    elif {cl_anim_fam, gt_anim_fam} <= {"walk", "run", "sprint"}:
        pov_anim_acc = 0.75
    else:
        pov_anim_acc = 0.0
        mismatches.append(f"POV anim mismatch: gt={gt_anim_fam}(a1={gp['anim']},a2={gp['anim2']}) vs cl={cl_anim_fam}(clip={cp.get('animClip')})")
    if type_match < 0.5:
        mismatches.append(f"POV type mismatch: gt={gp['typeName']} vs cl={cp['typeName']}")
    if hp_err > 5:
        mismatches.append(f"POV HP mismatch: gt={gp['hp']} vs cl={cp['hp']}")

    d2_score = (
        0.22 * hp_score
        + 0.15 * team_match
        + 0.18 * type_match
        + 0.08 * level_match
        + 0.07 * gold_score
        + 0.10 * states_jacc
        + 0.20 * pov_anim_acc
    )

    # --- D3: POV Complete Inventory & Active Weapon (15%) ---
    gt_inv = {int(it["slot"]): it for it in (gp.get("inventory") or [])}
    cl_inv = {int(it["slot"]): it for it in (cp.get("inventory") or [])}
    cl_hud_slots = {int(it["slot"]): it for it in (cp.get("hudSlots") or [])}
    all_slots = sorted(set(gt_inv.keys()) | set(cl_inv.keys()))
    if all_slots:
        slot_hits = 0.0
        for sl in all_slots:
            gi = gt_inv.get(sl)
            ci = cl_inv.get(sl)
            if gi and ci:
                nm_ok = 1.0 if _norm_item_name(ci["name"]) == gi["norm"] else 0.0
                am_ok = 1.0 if (gi["ammo"] < 0 or ci["ammo"] == gi["ammo"]) else 0.5
                # Also verify visible HUD slot 0..4 rendered if slot < 5
                hud_ok = 1.0 if (sl >= 5 or sl in cl_hud_slots) else 0.6
                slot_hits += (0.55 * nm_ok + 0.25 * am_ok + 0.20 * hud_ok)
                if nm_ok < 0.5 or hud_ok < 0.9:
                    mismatches.append(f"Inv slot {sl}: gt={gi['name']}({gi['ammo']}) vs cl={ci['name']}({ci['ammo']}) hud={sl in cl_hud_slots}")
            else:
                mismatches.append(f"Inv slot {sl} missing: gt={gi['name'] if gi else None} vs cl={ci['name'] if ci else None}")
        inv_slots_acc = slot_hits / len(all_slots)
    else:
        inv_slots_acc = 1.0

    slot_match = 1.0 if int(cp["slot"]) == int(gp["slot"]) else 0.0
    wep_match = 1.0 if (not gp["weaponNorm"]) or (_norm_item_name(cp["weaponName"]) == gp["weaponNorm"]) else 0.0
    if wep_match < 0.5:
        mismatches.append(f"Active weapon mismatch: gt={gp['weaponName']}({gp['weaponNorm']}) vs cl={cp['weaponName']}({_norm_item_name(cp['weaponName'])})")
    d3_score = 0.60 * inv_slots_acc + 0.20 * slot_match + 0.20 * wep_match

    # --- D4: Other Players (20%) ---
    gt_players = gt.get("players") or []
    cl_players = cl.get("players") or []
    cl_by_id: dict[int, dict[str, Any]] = {}
    for u in cl_players:
        eid = u.get("drxClientNum") if u.get("drxClientNum") is not None else u.get("drxEntId")
        if eid is not None:
            cl_by_id[int(eid)] = u

    matched_p = 0
    used_cl_idx: set[int] = set()
    p_pos_errs: list[float] = []
    p_y_errs: list[float] = []
    p_yaw_errs: list[float] = []
    p_name_hits = 0.0
    p_type_hits = 0.0
    p_hp_errs: list[float] = []
    p_anim_hits = 0.0

    for gu in gt_players:
        gid = int(gu["id"])
        cu = cl_by_id.get(gid)
        if cu is None:
            # Fallback nearest same-type player within 4m
            best_i, best_d = -1, 4.0
            for idx, cand in enumerate(cl_players):
                if idx in used_cl_idx:
                    continue
                d = math.hypot(float(cand["x"]) - float(gu["x"]), float(cand["z"]) - float(gu["z"]))
                if d < best_d:
                    best_d = d
                    best_i = idx
            if best_i >= 0:
                cu = cl_players[best_i]
                used_cl_idx.add(best_i)
        if cu is None:
            if len(mismatches) < 18:
                mismatches.append(f"Missing player id={gid} ({gu['name']} {gu['typeName']}) at ({gu['x']:.1f},{gu['y']:.1f},{gu['z']:.1f})")
            continue
        matched_p += 1
        dx = float(cu["x"]) - float(gu["x"])
        dy = float(cu["y"]) - float(gu["y"])
        dz = float(cu["z"]) - float(gu["z"])
        d3d = math.sqrt(dx * dx + dy * dy + dz * dz)
        p_pos_errs.append(d3d)
        p_y_errs.append(abs(dy))
        p_yaw_errs.append(_ang_diff_deg(cu["yaw"], gu["yaw"]))
        p_hp_errs.append(abs(float(cu["hp"]) - float(gu["hp"])))
        if (not gu["name"]) or (_strip_colors(cu.get("name", "")).lower() == gu["name"].lower()):
            p_name_hits += 1.0
        elif len(mismatches) < 18:
            mismatches.append(f"Player id={gid} name mismatch: gt={gu['name']!r} vs cl={cu.get('name')!r}")
        if _norm_unit_type(cu.get("typeName", "")) == gu["typeNorm"]:
            p_type_hits += 1.0
        cl_af = canonical_client_anim_family(cu.get("animClip", ""), cu.get("animState", ""), bool(cu.get("dead")), cu.get("drxRawAnim"))
        gt_af = gu["animFamily"]
        if cl_af == gt_af:
            p_anim_hits += 1.0
        elif {cl_af, gt_af} <= {"walk", "run", "sprint"}:
            p_anim_hits += 0.75
        elif len(mismatches) < 18:
            mismatches.append(f"Player id={gid}({gu['name']}) anim: gt={gt_af}(a1={gu['anim']},a2={gu['anim2']}) vs cl={cl_af}({cu.get('animClip')})")
        if d3d > 1.0 and len(mismatches) < 18:
            mismatches.append(f"Player id={gid}({gu['name']}) pos err={d3d:.2f}m (y: gt={gu['y']:.2f} vs cl={cu['y']:.2f})")

    n_gp = len(gt_players)
    n_cp = len(cl_players)
    players_recall = (matched_p / n_gp) if n_gp > 0 else 1.0
    players_prec = min(1.0, (matched_p / n_cp)) if n_cp > 0 else (1.0 if n_gp == 0 else 0.0)
    players_pos_mae = (sum(p_pos_errs) / len(p_pos_errs)) if p_pos_errs else 0.0
    players_y_mae = (sum(p_y_errs) / len(p_y_errs)) if p_y_errs else 0.0
    players_yaw_mae = (sum(p_yaw_errs) / len(p_yaw_errs)) if p_yaw_errs else 0.0
    players_hp_mae = (sum(p_hp_errs) / len(p_hp_errs)) if p_hp_errs else 0.0
    players_name_acc = (p_name_hits / matched_p) if matched_p > 0 else (1.0 if n_gp == 0 else 0.0)
    players_type_acc = (p_type_hits / matched_p) if matched_p > 0 else (1.0 if n_gp == 0 else 0.0)
    players_anim_acc = (p_anim_hits / matched_p) if matched_p > 0 else (1.0 if n_gp == 0 else 0.0)

    d4_score = (
        0.22 * players_recall
        + 0.08 * players_prec
        + 0.22 * math.exp(-players_pos_mae / 2.0)
        + 0.12 * math.exp(-players_y_mae / 1.0)
        + 0.08 * math.exp(-players_yaw_mae / 25.0)
        + 0.10 * players_name_acc
        + 0.08 * players_type_acc
        + 0.10 * players_anim_acc
    )

    # --- D5: World Buildings (15%) ---
    gt_bldgs = gt.get("buildings") or []
    cl_bldgs = cl.get("buildings") or []
    cl_b_by_id = {int(b["drxEntId"]): b for b in cl_bldgs if b.get("drxEntId") is not None}
    matched_b = 0
    used_b: set[int] = set()
    b_pos_errs: list[float] = []
    b_type_hits = 0.0
    b_team_hits = 0.0
    b_hp_errs: list[float] = []

    for gb in gt_bldgs:
        gid = int(gb["id"])
        cb = cl_b_by_id.get(gid)
        if cb is None:
            best_i, best_d = -1, 6.0
            for idx, cand in enumerate(cl_bldgs):
                if idx in used_b:
                    continue
                d = math.hypot(float(cand["x"]) - float(gb["x"]), float(cand["z"]) - float(gb["z"]))
                if d < best_d:
                    best_d = d
                    best_i = idx
            if best_i >= 0:
                cb = cl_bldgs[best_i]
                used_b.add(best_i)
        if cb is None:
            if len(mismatches) < 22:
                mismatches.append(f"Missing building id={gid} ({gb['typeName']} t={gb['team']}) at ({gb['x']:.1f},{gb['z']:.1f})")
            continue
        matched_b += 1
        dx = float(cb["x"]) - float(gb["x"])
        dy = float(cb["y"]) - float(gb["y"])
        dz = float(cb["z"]) - float(gb["z"])
        b_pos_errs.append(math.sqrt(dx * dx + dy * dy + dz * dz))
        b_hp_errs.append(abs(float(cb["hp"]) - float(gb["hp"])))
        if _norm_building_type(cb.get("typeName", "")) == gb["typeNorm"]:
            b_type_hits += 1.0
        if int(cb["team"]) == int(gb["team"]) or gb["team"] == 0:
            b_team_hits += 1.0

    n_gb = len(gt_bldgs)
    buildings_recall = (matched_b / n_gb) if n_gb > 0 else 1.0
    buildings_pos_mae = (sum(b_pos_errs) / len(b_pos_errs)) if b_pos_errs else 0.0
    buildings_type_acc = (b_type_hits / matched_b) if matched_b > 0 else (1.0 if n_gb == 0 else 0.0)
    buildings_team_acc = (b_team_hits / matched_b) if matched_b > 0 else (1.0 if n_gb == 0 else 0.0)
    buildings_hp_mae = (sum(b_hp_errs) / len(b_hp_errs)) if b_hp_errs else 0.0
    d5_score = (
        0.35 * buildings_recall
        + 0.25 * math.exp(-buildings_pos_mae / 2.5)
        + 0.15 * buildings_type_acc
        + 0.15 * buildings_team_acc
        + 0.10 * math.exp(-buildings_hp_mae / 300.0)
    )

    # --- D6: World NPCs, Deployables & Economy (15%) ---
    gt_npcs = gt.get("npcs") or []
    cl_npcs = cl.get("npcs") or []
    cl_n_by_id = {int(n["drxEntId"]): n for n in cl_npcs if n.get("drxEntId") is not None}
    n_match = 0
    n_dead_hits = 0.0
    n_pos_errs: list[float] = []
    for gn in gt_npcs:
        cn = cl_n_by_id.get(int(gn["id"]))
        if cn is None:
            continue
        n_match += 1
        n_pos_errs.append(math.sqrt(
            (float(cn["x"]) - float(gn["x"])) ** 2
            + (float(cn["y"]) - float(gn["y"])) ** 2
            + (float(cn["z"]) - float(gn["z"])) ** 2
        ))
        if bool(cn["dead"]) == bool(gn["dead"]):
            n_dead_hits += 1.0
    npc_recall = (n_match / len(gt_npcs)) if gt_npcs else 1.0
    npc_dead_acc = (n_dead_hits / n_match) if n_match > 0 else (1.0 if not gt_npcs else 0.0)
    npc_pos_mae = (sum(n_pos_errs) / len(n_pos_errs)) if n_pos_errs else 0.0
    npc_score = 0.45 * npc_recall + 0.30 * npc_dead_acc + 0.25 * math.exp(-npc_pos_mae / 2.0)

    gt_deps = gt.get("deployables") or []
    cl_deps = cl.get("deployables") or []
    cl_d_by_id = {int(d["drxEntId"]): d for d in cl_deps if d.get("drxEntId") is not None}
    d_match = 0
    for gd in gt_deps:
        if int(gd["id"]) in cl_d_by_id:
            d_match += 1
    dep_score = (d_match / len(gt_deps)) if gt_deps else 1.0

    ge = gt.get("economy") or {}
    ce = cl.get("economy") or {}
    g_err = abs(float(ce.get("g", 0)) - float(ge.get("g", 0)))
    s_err = abs(float(ce.get("s", 0)) - float(ge.get("s", 0)))
    g_sc = 1.0 if g_err <= 25 else math.exp(-g_err / max(500.0, 0.25 * max(1.0, float(ge.get("g", 0)))))
    s_sc = 1.0 if s_err <= 25 else math.exp(-s_err / max(300.0, 0.25 * max(1.0, float(ge.get("s", 0)))))
    if g_err > 100 or s_err > 100:
        mismatches.append(f"Team econ mismatch: gt=(g={ge.get('g',0)},s={ge.get('s',0)}) vs cl=(g={ce.get('g',0)},s={ce.get('s',0)})")
    clock_err = abs(float(cp.get("matchTime", 0)) - float(gp.get("matchTime", 0)))
    clock_sc = math.exp(-clock_err / 5.0)
    econ_score = 0.40 * g_sc + 0.40 * s_sc + 0.20 * clock_sc

    d6_score = 0.35 * npc_score + 0.25 * dep_score + 0.40 * econ_score

    state_parity = (
        0.20 * d1_score
        + 0.15 * d2_score
        + 0.15 * d3_score
        + 0.20 * d4_score
        + 0.15 * d5_score
        + 0.15 * d6_score
    )

    return {
        "state_parity": round(state_parity, 4),
        "dimensions": {
            "pov_transform": round(d1_score, 4),
            "pov_vitals_anim": round(d2_score, 4),
            "pov_inventory": round(d3_score, 4),
            "other_players": round(d4_score, 4),
            "buildings": round(d5_score, 4),
            "world_npcs_econ": round(d6_score, 4),
        },
        "metrics": {
            "pov_pos_err_m": round(pov_pos_err, 3),
            "pov_xz_err_m": round(pov_xz_err, 3),
            "pov_y_err_m": round(pov_y_err, 3),
            "pov_yaw_err_deg": round(pov_yaw_err, 2),
            "pov_pitch_err_deg": round(pov_pitch_err, 2),
            "pov_fp_match": fp_match,
            "pov_anim_acc": pov_anim_acc,
            "inventory_acc": round(inv_slots_acc, 4),
            "players_gt": n_gp,
            "players_cl": n_cp,
            "players_recall": round(players_recall, 4),
            "players_pos_mae_m": round(players_pos_mae, 3),
            "players_y_mae_m": round(players_y_mae, 3),
            "players_yaw_mae_deg": round(players_yaw_mae, 2),
            "players_name_acc": round(players_name_acc, 4),
            "players_anim_acc": round(players_anim_acc, 4),
            "buildings_gt": n_gb,
            "buildings_cl": len(cl_bldgs),
            "buildings_recall": round(buildings_recall, 4),
            "buildings_pos_mae_m": round(buildings_pos_mae, 3),
            "npc_recall": round(npc_recall, 4),
            "deployables_recall": round(dep_score, 4),
            "world_econ_acc": round(econ_score, 4),
        },
        "top_mismatches": mismatches[:20],
    }
