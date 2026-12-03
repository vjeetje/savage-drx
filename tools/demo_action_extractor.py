#!/usr/bin/env python3
"""Reconstruct Savage XR / Savage DRX local client & commander inputs from decoded .demo timelines."""

from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path
from typing import Any

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

import demo_replay  # noqa: E402
import server  # noqa: E402

SB_TO_METERS = 0.05

# Silverback animation IDs (verified from silverback.bin / game64.so)
WALK_FWD_ANIMS = {18, 22, 23}
WALK_BACK_ANIMS = {19, 24, 25}
STRAFE_LEFT_ANIMS = {20}
STRAFE_RIGHT_ANIMS = {21}
SPRINT_ANIMS = {26, 27, 28, 29}
JUMP_AIR_ANIMS = set(range(30, 45))
BLOCK_ANIM = 17
MELEE_ANIMS = set(range(48, 71))
DEATH_ANIMS = {71, 72, 73, 74, 75, 116, 118}
RANGED_CHARGE_ANIMS = {83, 84, 89, 90}

# Event IDs from game64.so / world.js applyDrxEvents
EV_WOUND = 1
EV_DEFLECTED = 2
EV_PARRY = 3
EV_FALLING_DAMAGE = 4
EV_JUMP = 5
EV_STEP = 6
EV_MINE = 9
EV_BUILD = 10
EV_LEVEL_UP = 14
EV_SPAWN = 15
EV_DEATH_IDS = {16, 17, 32, 39, 40}
EV_WEAPON_FIRE = 29
EV_WEAPON_HIT = 30
EV_ATTACK_POUND = 34
EV_MINE2 = 38
EV_BEGIN_FIRE = 48
EV_WEAPON_DEFLECTED = 51

_ITEM_SLOT_HINTS = {
    "medkit": 3,
    "ammo": 3,
    "mana": 3,
    "stamina": 3,
    "regen": 3,
    "demopack": 4,
    "demo_pack": 4,
    "landmine": 4,
    "fire_trap": 4,
    "snare": 4,
    "imobilizer": 4,
    "disruptor": 4,
    "relocater": 5,
    "motion_sensor": 5,
    "camo": 5,
    "immolate": 5,
    "sacrifice": 5,
    "protect": 5,
    "tracking": 5,
    "6thsense": 5,
}


def _wrap_angle(a: float) -> float:
    return (a + math.pi) % (2.0 * math.pi) - math.pi


def _clamp(v: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, v))


def _map_bldg_type_to_def_id(type_name: str) -> str:
    tl = str(type_name or "").lower()
    if "stronghold" in tl:
        return "stronghold"
    if "sublair" in tl or "sub_lair" in tl:
        return "sublair"
    if "lair" in tl:
        return "lair"
    if "arsenal" in tl or "armory" in tl:
        return "armory"
    if "garrison" in tl:
        return "garrison"
    if "monastery" in tl:
        return "monastery"
    if "research" in tl or "lab" in tl:
        return "lab"
    if "chemical_factory" in tl:
        return "chemical_factory"
    if "electric_factory" in tl:
        return "electric_factory"
    if "magnetic_factory" in tl:
        return "magnetic_factory"
    if "siege" in tl:
        return "siege"
    if "arrow_tower" in tl or "human_tower" in tl:
        return "tower"
    if "chemical_tower" in tl:
        return "chem_tower"
    if "electric_tower" in tl:
        return "elec_tower"
    if "magnetic_tower" in tl:
        return "mag_tower"
    if "outpost" in tl:
        return "outpost"
    if "nexus" in tl:
        return "nexus"
    if "arcana" in tl:
        return "arcana"
    if "sanctuary" in tl:
        return "sanctuary"
    if "charmshrine" in tl:
        return "den"
    if "fire_shrine" in tl:
        return "fire_shrine"
    if "strata_shrine" in tl:
        return "strata_shrine"
    if "entropy_shrine" in tl:
        return "entropy_shrine"
    if "fire_spire" in tl:
        return "fire_spire"
    if "strata_spire" in tl:
        return "strata_spire"
    if "entropy_spire" in tl:
        return "entropy_spire"
    if "spire" in tl:
        return "spire"
    if "burrow" in tl:
        return "burrow"
    if "gateway" in tl:
        return "gateway"
    return tl.replace("human_", "").replace("beast_", "")


def _infer_hq_tier(type_name: str) -> int:
    tl = str(type_name or "").lower()
    if tl.endswith("3"):
        return 3
    if tl.endswith("2"):
        return 2
    return 1


def _find_pov_player(fr: dict[str, Any], client_num: int) -> dict[str, Any] | None:
    pov = fr.get("pov")
    follow_cid = pov.get("followClientNum") if isinstance(pov, dict) else None
    target_cid = follow_cid if follow_cid is not None else client_num
    for p in fr.get("players") or ():
        if p.get("client_num") == target_cid or p.get("entity_id") == target_cid:
            return p
    return None


def _classify_item_slot(item_name: str, inv_slot: int) -> int:
    low = str(item_name or "").lower()
    for tok, slot_num in _ITEM_SLOT_HINTS.items():
        if tok in low:
            return slot_num
    if inv_slot >= 2:
        return min(5, max(3, inv_slot + 1))
    return 0


def extract_actions_from_decoded(decoded: dict[str, Any]) -> dict[str, Any]:
    """Reconstruct frame-by-frame warrior, worker, and commander actions from a decoded demo."""
    timeline: list[dict[str, Any]] = decoded.get("timeline") or []
    client_num = int(decoded.get("clientNum") or 0)
    ally_team = int(decoded.get("allyTeam") or 1)

    actions: list[dict[str, Any]] = []
    commander_events: list[dict[str, Any]] = []

    prev_pov: dict[str, Any] | None = None
    prev_t: float | None = None
    prev_anim = 0
    prev_anim2 = 0
    prev_slot = 1
    prev_ammo_by_slot: dict[int, int] = {}
    prev_in_air = False
    prev_charging = False
    prev_bldg_ids: set[int] = set()
    prev_bldg_tiers: dict[int, int] = {}
    prev_worker_ids: set[int] = set()
    prev_ally_buffs: dict[int, set[int]] = {}
    prev_proj_ids: set[int] = set()
    prev_dep_ids: set[int] = set()

    for idx, fr in enumerate(timeline):
        t = float(fr.get("t") or 0.0)
        dt = max(1e-3, t - prev_t) if prev_t is not None else 0.05
        pov = fr.get("pov") if isinstance(fr.get("pov"), dict) else None
        pov_pl = _find_pov_player(fr, client_num)
        evs = fr.get("events") or []

        # Track buildings, workers, buffs, projectiles & deployables for commander + item inference
        cur_bldgs = {int(b["id"]): b for b in (fr.get("buildings") or ()) if b.get("id") is not None}
        cur_projs = {int(pr["id"]): pr for pr in (fr.get("projectiles") or ()) if pr.get("id") is not None}
        cur_deps = {int(dp["id"]): dp for dp in (fr.get("deployables") or ()) if dp.get("id") is not None}
        cur_workers = {
            int(e["id"]): e
            for e in (fr.get("entities") or ())
            if e.get("id") is not None and "worker" in str(e.get("typeName") or "").lower()
        }

        cmd_frame_actions: list[dict[str, Any]] = []
        if idx > 0:
            # 1) Commander placeBuilding detection (newly spawned buildings with hp < maxHp or fresh ID)
            for bid, b in cur_bldgs.items():
                if bid not in prev_bldg_ids:
                    b_team = int(b.get("team") or 0)
                    b_hp = int(b.get("hp") or 0)
                    b_mhp = int(b.get("maxHp") or 1)
                    b_tn = str(b.get("typeName") or "")
                    # Ignore initial full-HP AoI pop-ins unless hp < 85% maxHp (under construction) or commander POV
                    is_fresh_place = (b_mhp > 0 and b_hp < b_mhp * 0.85) or bool(pov and pov.get("isCommander"))
                    if is_fresh_place and b_tn:
                        act = {
                            "t": t,
                            "type": "placeBuilding",
                            "team": b_team,
                            "buildingId": _map_bldg_type_to_def_id(b_tn),
                            "typeName": b_tn,
                            "x": float(b.get("x") or 0.0),
                            "y": float(b.get("y") or 0.0),
                            "z": float(b.get("z") or 0.0),
                            "yaw": float(b.get("yaw") or 0.0),
                            "entityId": bid,
                        }
                        cmd_frame_actions.append(act)
                        commander_events.append(act)
                else:
                    # 2) Commander purchaseTech / HQ tier upgrade detection
                    b_tn = str(b.get("typeName") or "")
                    new_tier = _infer_hq_tier(b_tn)
                    old_tier = prev_bldg_tiers.get(bid, 1)
                    if ("stronghold" in b_tn.lower() or "lair" in b_tn.lower()) and new_tier > old_tier:
                        act = {
                            "t": t,
                            "type": "purchaseTech",
                            "techId": "hq_tier",
                            "tier": new_tier,
                            "team": int(b.get("team") or 0),
                            "entityId": bid,
                        }
                        cmd_frame_actions.append(act)
                        commander_events.append(act)

            # 3) Commander trainWorker detection
            for wid, w in cur_workers.items():
                if wid not in prev_worker_ids:
                    w_team = int(w.get("team") or 0)
                    near_hq = any(
                        int(b.get("team") or 0) == w_team
                        and any(k in str(b.get("typeName") or "").lower() for k in ("stronghold", "lair", "sublair"))
                        and math.hypot(float(w.get("x") or 0) - float(b.get("x") or 0), float(w.get("z") or 0) - float(b.get("z") or 0)) < 22.0
                        for b in cur_bldgs.values()
                    )
                    if near_hq:
                        act = {
                            "t": t,
                            "type": "trainWorker",
                            "team": w_team,
                            "x": float(w.get("x") or 0.0),
                            "z": float(w.get("z") or 0.0),
                            "entityId": wid,
                        }
                        cmd_frame_actions.append(act)
                        commander_events.append(act)

            # 4) Commander castPower detection (electrify=2, adrenaline=1/18, heal/protect states appearing)
            for pl in fr.get("players") or ():
                pid = pl.get("entity_id")
                if pid is None:
                    continue
                cur_st = set(int(s) for s in (pl.get("states") or ()) if int(s) > 0)
                old_st = prev_ally_buffs.get(int(pid), set())
                gained = cur_st - old_st
                for st_id in gained:
                    power_id = None
                    if st_id == 2:
                        power_id = "fury"
                    elif st_id in (1, 18):
                        power_id = "swift"
                    elif st_id in (4, 5):
                        power_id = "heal"
                    if power_id:
                        act = {
                            "t": t,
                            "type": "castPower",
                            "powerId": power_id,
                            "stateId": st_id,
                            "team": int(pl.get("team") or 0),
                            "x": float(pl.get("x") or 0.0),
                            "z": float(pl.get("z") or 0.0),
                            "targetId": int(pid),
                        }
                        cmd_frame_actions.append(act)
                        commander_events.append(act)
                prev_ally_buffs[int(pid)] = cur_st

        prev_bldg_ids = set(cur_bldgs.keys())
        for bid, b in cur_bldgs.items():
            prev_bldg_tiers[bid] = _infer_hq_tier(str(b.get("typeName") or ""))
        prev_worker_ids = set(cur_workers.keys())

        if pov is None:
            actions.append({
                "t": t,
                "dt": round(dt, 4),
                "hasPov": False,
                "commanderActions": cmd_frame_actions,
            })
            prev_t = t
            prev_proj_ids = set(cur_projs.keys())
            prev_dep_ids = set(cur_deps.keys())
            continue

        x = float(pov.get("x") or 0.0)
        y = float(pov.get("y") or 0.0)
        z = float(pov.get("z") or 0.0)
        yaw = _wrap_angle(float(pov.get("yaw") or 0.0))
        pitch = _clamp(float(pov.get("pitch") or 0.0), -1.48, 1.48)
        anim = int(pov.get("anim") or (pov_pl.get("anim") if pov_pl else 0) or 0)
        anim2 = int(pov.get("anim2") or (pov_pl.get("anim2") if pov_pl else 0) or 0)
        stamina_ms = int(pov.get("stamina") or 0)
        hp = int(pov.get("hp") or 0)
        type_name = str(pov.get("typeName") or (pov_pl.get("typeName") if pov_pl else "") or "")
        is_beast = type_name.lower().startswith("beast_") or int(pov.get("team") or ally_team) == 2
        is_worker = "worker" in type_name.lower()
        is_commander = bool(pov.get("isCommander"))
        first_person = bool(pov.get("firstPerson"))
        wpn_state = int(pov.get("weaponState") or 0)
        slot_raw = int(pov.get("slot") or (2 if first_person else 1))
        active_slot = 2 if first_person else (slot_raw if 1 <= slot_raw <= 5 else 1)

        # World horizontal velocity (m/s): prefer decoded ps1_7..9 velocity, fallback to finite-diff position
        raw_vx = float(pov.get("vel_x") or 0.0)
        raw_vy = float(pov.get("vel_y") or 0.0)
        raw_vz = float(pov.get("vel_z") or 0.0)
        has_ps_vel = (abs(raw_vx) + abs(raw_vy) + abs(raw_vz)) > 1e-3
        if has_ps_vel:
            vx_m = raw_vx * SB_TO_METERS
            vz_m = -raw_vy * SB_TO_METERS  # Silverback +Y maps to WebGL -Z
            vy_m = raw_vz * SB_TO_METERS
        elif prev_pov is not None and dt > 1e-3:
            vx_m = (x - float(prev_pov.get("x") or x)) / dt
            vz_m = (z - float(prev_pov.get("z") or z)) / dt
            vy_m = (y - float(prev_pov.get("y") or y)) / dt
        else:
            vx_m = vz_m = vy_m = 0.0

        # Project into local unit movement basis: fwd=(sin(yaw), cos(yaw)), right=(-cos(yaw), sin(yaw))
        sin_y = math.sin(yaw)
        cos_y = math.cos(yaw)
        fwd_mps = vx_m * sin_y + vz_m * cos_y
        strafe_mps = -vx_m * cos_y + vz_m * sin_y
        horiz_speed = math.hypot(vx_m, vz_m)

        # Quantize fwd / strafe into {-1, 0, +1} combining velocity projection & anim codes
        fwd = 0.0
        strafe = 0.0
        if not is_commander and hp > 0 and anim not in DEATH_ANIMS:
            if abs(fwd_mps) > 1.15:
                fwd = 1.0 if fwd_mps > 0 else -1.0
            elif anim in WALK_FWD_ANIMS or anim in SPRINT_ANIMS:
                fwd = 1.0
            elif anim in WALK_BACK_ANIMS:
                fwd = -1.0

            if abs(strafe_mps) > 1.15:
                strafe = 1.0 if strafe_mps > 0 else -1.0
            elif anim in STRAFE_LEFT_ANIMS:
                strafe = -1.0
            elif anim in STRAFE_RIGHT_ANIMS:
                strafe = 1.0

        # Stamina delta
        d_stam = (stamina_ms - int(prev_pov.get("stamina") or stamina_ms)) if prev_pov is not None else 0
        stam_rate = d_stam / dt if dt > 1e-3 else 0.0

        # Detect POV events on this frame
        pov_cid = pov.get("followClientNum") if pov.get("followClientNum") is not None else client_num
        pov_ev_types = {
            int(ev.get("type") or 0)
            for ev in evs
            if ev.get("fromPlayerState") or ev.get("entId") == pov_cid
        }

        # Jump & Beast Leap detection
        in_air = (anim in JUMP_AIR_ANIMS) or (vy_m > 2.8)
        jump = False
        leap = False
        if not is_commander and hp > 0:
            took_off = (in_air and not prev_in_air) or (EV_JUMP in pov_ev_types)
            if is_beast and ((d_stam <= -1100 and horiz_speed > 9.0) or (took_off and d_stam <= -1000)):
                leap = True
            elif took_off or (d_stam <= -380 and d_stam >= -800 and vy_m > 2.2):
                jump = True

        # Sprint detection (anim OR stamina drain while moving forward)
        sprint = bool(
            not is_commander
            and hp > 0
            and fwd > 0
            and not leap
            and not jump
            and (
                anim in SPRINT_ANIMS
                or (stam_rate < -850.0 and d_stam > -450 and horiz_speed > 6.5)
                or (horiz_speed > 9.2 and not in_air)
            )
        )

        # Block & melee swing / cancel detection
        block = bool(not is_commander and hp > 0 and (anim == BLOCK_ANIM or anim2 == BLOCK_ANIM))
        in_melee = (anim in MELEE_ANIMS) or (anim2 in MELEE_ANIMS)
        prev_in_melee = (prev_anim in MELEE_ANIMS) or (prev_anim2 in MELEE_ANIMS)
        melee_swing = bool(
            not is_commander
            and hp > 0
            and not first_person
            and (
                (in_melee and not prev_in_melee)
                or (in_melee and ((anim in MELEE_ANIMS and anim != prev_anim) or (anim2 in MELEE_ANIMS and anim2 != prev_anim2)))
                or (EV_ATTACK_POUND in pov_ev_types)
            )
        )
        melee_cancel = bool(prev_in_melee and (block or leap))

        # Ranged charge & release detection
        new_near_proj = False
        for pid, pr in cur_projs.items():
            if pid not in prev_proj_ids:
                if math.hypot(float(pr.get("x") or 0) - x, float(pr.get("z") or 0) - z) < 4.5:
                    new_near_proj = True
                    break
        cur_ammo = int(pov.get("ammo") if pov.get("ammo") is not None else -1)
        prev_ammo = int(prev_pov.get("ammo") if prev_pov and prev_pov.get("ammo") is not None else cur_ammo)
        ammo_spent = prev_ammo >= 0 and cur_ammo >= 0 and cur_ammo < prev_ammo and prev_slot == active_slot

        ranged_charge = bool(
            not is_commander
            and hp > 0
            and first_person
            and ((wpn_state in (2, 3)) or (anim2 in RANGED_CHARGE_ANIMS) or (EV_BEGIN_FIRE in pov_ev_types))
        )
        ranged_release = bool(
            not is_commander
            and hp > 0
            and (
                (EV_WEAPON_FIRE in pov_ev_types)
                or ammo_spent
                or (first_person and new_near_proj)
                or (prev_charging and not ranged_charge and first_person)
            )
        )

        # Item slots 3 / 4 / 5 usage detection
        item_slot = 0
        use_item = False
        inv_list = pov.get("inventory") or []
        cur_ammo_by_slot: dict[int, int] = {}
        for inv in inv_list:
            s_i = int(inv.get("slot") or 0)
            s_ammo = int(inv.get("ammo") if inv.get("ammo") is not None else -1)
            cur_ammo_by_slot[s_i] = s_ammo
            if s_i >= 2 and s_i in prev_ammo_by_slot and prev_ammo_by_slot[s_i] > s_ammo >= 0:
                item_slot = _classify_item_slot(str(inv.get("name") or ""), s_i)
                use_item = True
        if not use_item:
            for did, dp in cur_deps.items():
                if did not in prev_dep_ids:
                    if math.hypot(float(dp.get("x") or 0) - x, float(dp.get("z") or 0) - z) < 5.0:
                        item_slot = _classify_item_slot(str(dp.get("typeName") or ""), 3)
                        use_item = True
                        break
        if not use_item and active_slot in (3, 4, 5) and (EV_WEAPON_FIRE in pov_ev_types or (prev_slot != active_slot and active_slot in (3, 4, 5))):
            item_slot = active_slot
            use_item = True

        # Worker mine / build detection
        worker_mine = bool(EV_MINE in pov_ev_types or EV_MINE2 in pov_ev_types)
        worker_build = bool(EV_BUILD in pov_ev_types)
        if is_worker and not worker_mine and not worker_build and melee_swing:
            near_mine = any(
                math.hypot(float(m.get("x") or 0) - x, float(m.get("z") or 0) - z) < 4.5
                for m in (fr.get("mines") or ())
            )
            near_bld = any(
                math.hypot(float(b.get("x") or 0) - x, float(b.get("z") or 0) - z) < 8.5
                for b in cur_bldgs.values()
            )
            worker_mine = near_mine
            worker_build = (not near_mine) and near_bld

        actions.append({
            "t": t,
            "dt": round(dt, 4),
            "hasPov": True,
            "typeName": type_name,
            "team": int(pov.get("team") or ally_team),
            "isCommander": is_commander,
            "x": x,
            "y": y,
            "z": z,
            "vx": round(vx_m, 3),
            "vy": round(vy_m, 3),
            "vz": round(vz_m, 3),
            "hp": hp,
            "maxHp": int(pov.get("maxHp") or 250),
            "stamina": stamina_ms,
            "gold": int(pov.get("gold") or 0),
            "yaw": round(yaw, 4),
            "pitch": round(pitch, 4),
            "fwd": fwd,
            "strafe": strafe,
            "sprint": sprint,
            "jump": jump,
            "leap": leap,
            "block": block,
            "meleeSwing": melee_swing,
            "meleeCancel": melee_cancel,
            "rangedCharge": ranged_charge,
            "rangedRelease": ranged_release,
            "activeSlot": active_slot,
            "weaponName": str(pov.get("weaponName") or ""),
            "itemSlot": item_slot,
            "useItem": use_item,
            "workerMine": worker_mine,
            "workerBuild": worker_build,
            "commanderActions": cmd_frame_actions,
            "povEventTypes": sorted(pov_ev_types),
            "anim": anim,
            "anim2": anim2,
        })

        prev_pov = pov
        prev_t = t
        prev_anim = anim
        prev_anim2 = anim2
        prev_slot = active_slot
        prev_ammo_by_slot = cur_ammo_by_slot
        prev_in_air = in_air
        prev_charging = ranged_charge
        prev_proj_ids = set(cur_projs.keys())
        prev_dep_ids = set(cur_deps.keys())

    summary = {
        "totalFrames": len(actions),
        "povFrames": sum(1 for a in actions if a.get("hasPov")),
        "sprints": sum(1 for a in actions if a.get("sprint")),
        "jumps": sum(1 for a in actions if a.get("jump")),
        "leaps": sum(1 for a in actions if a.get("leap")),
        "blocks": sum(1 for a in actions if a.get("block")),
        "meleeSwings": sum(1 for a in actions if a.get("meleeSwing")),
        "meleeCancels": sum(1 for a in actions if a.get("meleeCancel")),
        "rangedReleases": sum(1 for a in actions if a.get("rangedRelease")),
        "itemUses": sum(1 for a in actions if a.get("useItem")),
        "workerMines": sum(1 for a in actions if a.get("workerMine")),
        "workerBuilds": sum(1 for a in actions if a.get("workerBuild")),
        "commanderActions": len(commander_events),
    }
    return {
        "filename": decoded.get("filename", ""),
        "map": decoded.get("map", "eden2"),
        "worldHalf": float(decoded.get("worldHalf") or 160.0),
        "engine": decoded.get("engine", ""),
        "clientNum": client_num,
        "allyTeam": ally_team,
        "duration": float(decoded.get("duration") or 0.0),
        "summary": summary,
        "actions": actions,
        "commanderEvents": commander_events,
    }


def extract_actions_from_demo(demo_path: Path | str) -> dict[str, Any]:
    path = Path(demo_path)
    decoded = demo_replay.decode_native_demo(path, server.SilverbackNetDecoder)
    return extract_actions_from_decoded(decoded)


def slice_micro_episodes(
    decoded: dict[str, Any],
    extracted: dict[str, Any],
    window_sec: float = 4.0,
    max_per_tag: int = 3,
) -> list[dict[str, Any]]:
    """Slice a decoded demo + extracted actions into tagged micro-episodes for differential shadow replay."""
    timeline = decoded.get("timeline") or []
    actions = extracted.get("actions") or []
    if len(timeline) < 10 or len(actions) != len(timeline):
        return []

    n = len(timeline)
    episodes_by_tag: dict[str, list[dict[str, Any]]] = {
        "locomotion": [],
        "melee_duel": [],
        "ranged_items": [],
        "npcs": [],
        "economy_buildings": [],
        "commander": [],
    }
    used_ranges: dict[str, list[tuple[float, float]]] = {k: [] for k in episodes_by_tag}

    def _overlaps(tag: str, t0: float, t1: float) -> bool:
        return any(not (t1 <= a or t0 >= b) for a, b in used_ranges[tag])

    i = 0
    while i < n - 8:
        a0 = actions[i]
        if not a0.get("hasPov"):
            i += 4
            continue
        t0 = float(a0["t"])
        j = i + 1
        while j < n and float(actions[j]["t"]) - t0 < window_sec:
            j += 1
        if j - i < 8:
            i += 4
            continue
        t1 = float(actions[j - 1]["t"])
        seg_a = actions[i:j]
        seg_f = timeline[i:j]

        # Skip episodes with huge time jumps, death-respawn teleports, or empty POV
        valid_seg = True
        max_step_dist = 0.0
        moved_dist = 0.0
        for k in range(1, len(seg_a)):
            if not seg_a[k].get("hasPov") or not seg_a[k - 1].get("hasPov"):
                valid_seg = False
                break
            if seg_a[k]["dt"] > 0.6:
                valid_seg = False
                break
            sd = math.hypot(seg_a[k]["x"] - seg_a[k - 1]["x"], seg_a[k]["z"] - seg_a[k - 1]["z"])
            max_step_dist = max(max_step_dist, sd)
            moved_dist += sd
        if not valid_seg or max_step_dist > 12.0:
            i += 6
            continue

        # Score each micro-episode category
        swings = sum(1 for x in seg_a if x["meleeSwing"] or x["block"])
        ranged = sum(1 for x in seg_a if x["rangedRelease"] or x["useItem"])
        jumps_leaps = sum(1 for x in seg_a if x["jump"] or x["leap"])
        y_span = max(x["y"] for x in seg_a) - min(x["y"] for x in seg_a)
        hp_delta = abs(seg_a[-1]["hp"] - seg_a[0]["hp"])
        has_npc_near = any(
            any(
                any(tok in str(e.get("typeName") or "").lower() for tok in ("monkit", "kongor", "bearloth", "oschore", "chiprel"))
                and math.hypot(float(e.get("x") or 0) - seg_a[0]["x"], float(e.get("z") or 0) - seg_a[0]["z"]) < 24.0
                for e in (f.get("entities") or ())
            )
            for f in seg_f[::4]
        )
        has_work_or_bld = any(
            x["workerMine"] or x["workerBuild"] or len(f.get("buildings") or ()) > 0
            for x, f in zip(seg_a, seg_f)
        )
        has_cmd = any(len(x.get("commanderActions") or ()) > 0 for x in seg_a)
        has_enemy_near = any(
            any(
                int(pl.get("team") or 0) not in (0, seg_a[0]["team"])
                and pl.get("x") is not None
                and math.hypot(float(pl["x"]) - seg_a[0]["x"], float(pl["z"]) - seg_a[0]["z"]) < 14.0
                for pl in (f.get("players") or ())
            )
            for f in seg_f[::4]
        )

        tags: list[str] = []
        if not seg_a[0]["isCommander"] and moved_dist > 6.0 and (jumps_leaps > 0 or y_span > 1.2 or moved_dist > 12.0):
            tags.append("locomotion")
        if not seg_a[0]["isCommander"] and swings >= 1 and (has_enemy_near or hp_delta > 0):
            tags.append("melee_duel")
        if not seg_a[0]["isCommander"] and ranged >= 1:
            tags.append("ranged_items")
        if has_npc_near:
            tags.append("npcs")
        if has_work_or_bld and (any(x["workerMine"] or x["workerBuild"] for x in seg_a) or len(seg_f[0].get("buildings") or ()) >= 2):
            tags.append("economy_buildings")
        if has_cmd:
            tags.append("commander")

        for tag in tags:
            if len(episodes_by_tag[tag]) < max_per_tag and not _overlaps(tag, t0, t1):
                episodes_by_tag[tag].append({
                    "tag": tag,
                    "demo": decoded.get("filename", ""),
                    "map": decoded.get("map", "eden2"),
                    "worldHalf": float(decoded.get("worldHalf") or 160.0),
                    "startIdx": i,
                    "endIdx": j,
                    "tStart": round(t0, 3),
                    "tEnd": round(t1, 3),
                    "duration": round(t1 - t0, 3),
                    "typeName": seg_a[0]["typeName"],
                    "movedDist": round(moved_dist, 2),
                    "ySpan": round(y_span, 2),
                    "initialFrame": seg_f[0],
                    "frames": seg_f,
                    "actions": seg_a,
                })
                used_ranges[tag].append((t0, t1))
        i += max(6, (j - i) // 2)

    out: list[dict[str, Any]] = []
    for tag in episodes_by_tag:
        out.extend(episodes_by_tag[tag])
    return out


def main() -> int:
    ap = argparse.ArgumentParser(description="Extract reconstructed Savage XR/DRX client actions from a .demo file.")
    ap.add_argument("demo", help="Path to .demo file")
    ap.add_argument("--out", "-o", help="Optional output JSON path")
    ap.add_argument("--episodes", action="store_true", help="Also slice and report tagged micro-episodes")
    args = ap.parse_args()

    demo_path = Path(args.demo)
    decoded = demo_replay.decode_native_demo(demo_path, server.SilverbackNetDecoder)
    extracted = extract_actions_from_decoded(decoded)
    result: dict[str, Any] = {
        "filename": extracted["filename"],
        "map": extracted["map"],
        "worldHalf": extracted["worldHalf"],
        "duration": extracted["duration"],
        "summary": extracted["summary"],
    }
    if args.episodes:
        eps = slice_micro_episodes(decoded, extracted)
        result["episodeCounts"] = {}
        for ep in eps:
            result["episodeCounts"][ep["tag"]] = result["episodeCounts"].get(ep["tag"], 0) + 1
    if args.out:
        out_path = Path(args.out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(json.dumps(extracted, indent=2), encoding="utf-8")
        result["written"] = str(out_path)
    print(json.dumps(result, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
