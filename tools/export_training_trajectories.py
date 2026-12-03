#!/usr/bin/env python3
"""Phase 4 Training Dataset Exporter: Clean (observation, action, reward) episodes.

Reconstructs both Human/Beast Warrior POV trajectories and Commander trajectories
from the clean XR/DRX demo corpus in training_data/clean_training_manifest.json,
exporting standardized JSONL episodes + dataset statistics for Behavioral Cloning
(BC) and Offline/Online RL training in tools/savage_gym.mjs.
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path
from typing import Any

ROOT_DIR = Path(__file__).resolve().parent.parent
TOOLS_DIR = ROOT_DIR / "tools"
MANIFEST_PATH = ROOT_DIR / "training_data" / "clean_training_manifest.json"
DEFAULT_OUT_DIR = ROOT_DIR / "training_data" / "rl_trajectories"

if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

import demo_replay  # noqa: E402
import server  # noqa: E402
import demo_action_extractor as extractor  # noqa: E402

CLASS_TO_IDX = {
    "nomad": 0,
    "savage": 1,
    "chaplain": 2,
    "legionnaire": 3,
    "ballista": 4,
    "catapult": 5,
    "human_worker": 6,
    "scavenger": 7,
    "stalker": 8,
    "summoner": 9,
    "predator": 10,
    "behemoth": 11,
    "beast_worker": 12,
}

OBS_FEATURE_NAMES = [
    "x_norm",
    "y_norm",
    "z_norm",
    "vx_norm",
    "vy_norm",
    "vz_norm",
    "sin_yaw",
    "cos_yaw",
    "pitch_norm",
    "hp_norm",
    "stam_norm",
    "gold_norm",
    "active_slot_norm",
    "on_ground",
    "is_beast",
    "class_idx_norm",
    "nearest_enemy_dx",
    "nearest_enemy_dz",
    "nearest_enemy_dist",
    "nearest_enemy_hp_norm",
    "nearest_ally_dist",
    "nearest_bldg_dist",
    "team_gold_norm",
    "team_redstone_norm",
]

ACTION_FEATURE_NAMES = [
    "fwd",
    "strafe",
    "yaw_delta",
    "pitch_delta",
    "sprint",
    "jump",
    "leap",
    "block",
    "melee_swing",
    "melee_cancel",
    "ranged_charge",
    "ranged_release",
    "active_slot",
    "use_item",
]


def _clamp(v: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, v))


def _wrap_angle(a: float) -> float:
    return (a + math.pi) % (2.0 * math.pi) - math.pi


def _class_idx(type_name: str, is_beast: bool) -> int:
    low = str(type_name or "").lower()
    if "worker" in low:
        return CLASS_TO_IDX["beast_worker" if is_beast else "human_worker"]
    if "medic" in low:
        return CLASS_TO_IDX["summoner" if is_beast else "chaplain"]
    for k, idx in CLASS_TO_IDX.items():
        if k in low:
            return idx
    return CLASS_TO_IDX["scavenger" if is_beast else "nomad"]


def build_warrior_obs(
    fr: dict[str, Any],
    act: dict[str, Any],
    world_half: float,
    ally_team: int,
) -> list[float]:
    pov = fr.get("pov") or {}
    x = float(pov.get("x") or 0.0)
    y = float(pov.get("y") or 0.0)
    z = float(pov.get("z") or 0.0)
    vx = float(act.get("vx") or 0.0)
    vy = float(act.get("vy") or 0.0)
    vz = float(act.get("vz") or 0.0)
    yaw = float(act.get("yaw") or 0.0)
    pitch = float(act.get("pitch") or 0.0)
    hp = float(pov.get("hp") or 0.0)
    max_hp = max(1.0, float(pov.get("maxHp") or 250.0))
    stam = float(pov.get("stamina") or 0.0)
    max_stam = max(1000.0, float(pov.get("maxStamina") or 5000.0))
    gold = float(pov.get("gold") or 0.0)
    type_name = str(pov.get("typeName") or "")
    is_beast = type_name.lower().startswith("beast_") or ally_team == 2
    cls_i = _class_idx(type_name, is_beast)

    # Nearest enemy player & ally player
    ne_dx = 0.0
    ne_dz = 0.0
    ne_dist = 80.0
    ne_hp_norm = 0.0
    na_dist = 80.0
    for pl in fr.get("players") or ():
        px, pz = pl.get("x"), pl.get("z")
        if px is None or pz is None:
            continue
        p_team = int(pl.get("team") or 0)
        d = math.hypot(float(px) - x, float(pz) - z)
        if d < 0.05:
            continue
        if p_team != 0 and p_team != ally_team:
            if d < ne_dist:
                ne_dist = d
                ne_dx = float(px) - x
                ne_dz = float(pz) - z
                p_mhp = max(1.0, float(pl.get("full_health") or 250.0))
                ne_hp_norm = _clamp(float(pl.get("health") or 0.0) / p_mhp, 0.0, 1.0)
        elif p_team == ally_team and d < na_dist:
            na_dist = d

    nb_dist = 120.0
    for b in fr.get("buildings") or ():
        bx, bz = b.get("x"), b.get("z")
        if bx is None or bz is None:
            continue
        d = math.hypot(float(bx) - x, float(bz) - z)
        if d < nb_dist:
            nb_dist = d

    ts = (fr.get("teamStats") or {}).get(str(ally_team)) or {}
    t_gold = float(ts.get("g") or 0.0)
    t_stone = float(ts.get("s") or 0.0)
    wh = max(40.0, world_half)
    on_ground = 0.0 if int(pov.get("anim") or 0) in extractor.JUMP_AIR_ANIMS else 1.0

    return [
        round(_clamp(x / wh, -1.5, 1.5), 4),
        round(_clamp(y / 40.0, -1.0, 2.0), 4),
        round(_clamp(z / wh, -1.5, 1.5), 4),
        round(_clamp(vx / 18.0, -2.0, 2.0), 4),
        round(_clamp(vy / 18.0, -2.0, 2.0), 4),
        round(_clamp(vz / 18.0, -2.0, 2.0), 4),
        round(math.sin(yaw), 4),
        round(math.cos(yaw), 4),
        round(_clamp(pitch / 1.5, -1.0, 1.0), 4),
        round(_clamp(hp / max_hp, 0.0, 1.0), 4),
        round(_clamp(stam / max_stam, 0.0, 1.0), 4),
        round(_clamp(gold / 5000.0, 0.0, 3.0), 4),
        round(_clamp(float(act.get("activeSlot") or 1) / 5.0, 0.2, 1.0), 4),
        on_ground,
        1.0 if is_beast else 0.0,
        round(cls_i / 12.0, 4),
        round(_clamp(ne_dx / 40.0, -2.0, 2.0), 4),
        round(_clamp(ne_dz / 40.0, -2.0, 2.0), 4),
        round(_clamp(ne_dist / 80.0, 0.0, 1.0), 4),
        round(ne_hp_norm, 4),
        round(_clamp(na_dist / 80.0, 0.0, 1.0), 4),
        round(_clamp(nb_dist / 120.0, 0.0, 1.0), 4),
        round(_clamp(t_gold / 10000.0, 0.0, 3.0), 4),
        round(_clamp(t_stone / 5000.0, 0.0, 3.0), 4),
    ]


def export_demo_trajectories(
    demo_path: Path,
    sample_id: str,
    stride: int = 2,
    max_steps_per_demo: int = 1200,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Return (warrior_episodes, commander_episodes) for one decoded demo."""
    decoded = demo_replay.decode_native_demo(demo_path, server.SilverbackNetDecoder)
    extracted = extractor.extract_actions_from_decoded(decoded)
    timeline = decoded.get("timeline") or []
    actions = extracted.get("actions") or []
    world_half = float(decoded.get("worldHalf") or 160.0)
    ally_team = int(decoded.get("allyTeam") or 1)
    map_name = str(decoded.get("map") or "eden2")

    warrior_eps: list[dict[str, Any]] = []
    commander_eps: list[dict[str, Any]] = []

    cur_ep: list[dict[str, Any]] = []
    cmd_steps: list[dict[str, Any]] = []
    prev_yaw: float | None = None
    prev_pitch: float | None = None
    prev_hp: float | None = None
    prev_gold: float | None = None
    prev_t_econ: float | None = None
    total_exported = 0

    for i in range(0, min(len(timeline), len(actions)), max(1, stride)):
        if total_exported >= max_steps_per_demo:
            break
        fr = timeline[i]
        act = actions[i]
        pov = fr.get("pov")
        t_sec = float(fr.get("t") or 0.0)

        # Commander trajectory step whenever commander actions occur or POV is commander
        ts = (fr.get("teamStats") or {}).get(str(ally_team)) or {}
        t_gold = float(ts.get("g") or 0.0)
        t_stone = float(ts.get("s") or 0.0)
        cur_t_econ = t_gold + t_stone * 2.0
        econ_rew = 0.0 if prev_t_econ is None else _clamp((cur_t_econ - prev_t_econ) / 1000.0, -1.0, 2.0)
        prev_t_econ = cur_t_econ

        cmd_acts = act.get("commanderActions") or []
        if cmd_acts or (pov and pov.get("isCommander")):
            bldgs = fr.get("buildings") or []
            ally_bldgs = sum(1 for b in bldgs if int(b.get("team") or 0) == ally_team)
            enemy_bldgs = sum(1 for b in bldgs if int(b.get("team") or 0) not in (0, ally_team))
            workers = sum(
                1
                for e in (fr.get("entities") or ())
                if int(e.get("team") or 0) == ally_team and "worker" in str(e.get("typeName") or "").lower()
            )
            cmd_steps.append(
                {
                    "t": round(t_sec, 3),
                    "obs": {
                        "teamGold": t_gold,
                        "teamRedstone": t_stone,
                        "allyBuildings": ally_bldgs,
                        "enemyBuildings": enemy_bldgs,
                        "allyWorkers": workers,
                    },
                    "action": cmd_acts[0] if cmd_acts else {"type": "noop"},
                    "reward": round(econ_rew + (0.25 if cmd_acts else 0.0), 4),
                    "done": False,
                }
            )

        if not pov or pov.get("isCommander") or not act.get("hasPov"):
            if len(cur_ep) >= 12:
                cur_ep[-1]["done"] = True
                warrior_eps.append(
                    {
                        "id": f"{sample_id}_w{len(warrior_eps)}",
                        "demo": sample_id,
                        "map": map_name,
                        "role": "warrior",
                        "steps": cur_ep,
                    }
                )
            cur_ep = []
            prev_yaw = prev_pitch = prev_hp = prev_gold = None
            continue

        hp = float(pov.get("hp") or 0.0)
        max_hp = max(1.0, float(pov.get("maxHp") or 250.0))
        gold = float(pov.get("gold") or 0.0)
        yaw = float(act.get("yaw") or 0.0)
        pitch = float(act.get("pitch") or 0.0)
        dead = hp <= 0 or int(pov.get("anim") or 0) in extractor.DEATH_ANIMS

        d_yaw = 0.0 if prev_yaw is None else _wrap_angle(yaw - prev_yaw)
        d_pitch = 0.0 if prev_pitch is None else (pitch - prev_pitch)

        # Shaped step reward: personal gold gains (kills/hits/bounties), survival, combat events, penalties for HP loss/death
        rew = 0.0
        if prev_hp is not None:
            rew += _clamp((hp - prev_hp) / max_hp, -1.0, 0.5)
        if prev_gold is not None and gold > prev_gold:
            rew += _clamp((gold - prev_gold) / 250.0, 0.0, 3.0)
        evs = fr.get("events") or []
        for ev in evs:
            et = int(ev.get("type") or 0)
            if et == 30:  # EV_WEAPON_HIT
                rew += 0.15
            elif et in (2, 3, 51):  # EV_DEFLECTED / EV_PARRY
                rew += 0.10
            elif et == 14:  # EV_LEVEL_UP
                rew += 0.60
        if dead:
            rew -= 2.0

        obs_vec = build_warrior_obs(fr, act, world_half, ally_team)
        act_vec = [
            float(act.get("fwd") or 0.0),
            float(act.get("strafe") or 0.0),
            round(_clamp(d_yaw, -1.5, 1.5), 4),
            round(_clamp(d_pitch, -1.0, 1.0), 4),
            1.0 if act.get("sprint") else 0.0,
            1.0 if act.get("jump") else 0.0,
            1.0 if act.get("leap") else 0.0,
            1.0 if act.get("block") else 0.0,
            1.0 if act.get("meleeSwing") else 0.0,
            1.0 if act.get("meleeCancel") else 0.0,
            1.0 if act.get("rangedCharge") else 0.0,
            1.0 if act.get("rangedRelease") else 0.0,
            float(act.get("activeSlot") or 1),
            1.0 if act.get("useItem") else 0.0,
        ]

        cur_ep.append(
            {
                "t": round(t_sec, 3),
                "obs": obs_vec,
                "action": act_vec,
                "reward": round(rew, 4),
                "done": bool(dead),
                "info": {"class": str(pov.get("typeName") or ""), "hp": int(hp)},
            }
        )
        total_exported += 1
        prev_yaw = yaw
        prev_pitch = pitch
        prev_hp = hp
        prev_gold = gold

        if dead or len(cur_ep) >= 240:
            if len(cur_ep) >= 12:
                cur_ep[-1]["done"] = True
                warrior_eps.append(
                    {
                        "id": f"{sample_id}_w{len(warrior_eps)}",
                        "demo": sample_id,
                        "map": map_name,
                        "role": "warrior",
                        "steps": cur_ep,
                    }
                )
            cur_ep = []
            prev_yaw = prev_pitch = prev_hp = prev_gold = None

    if len(cur_ep) >= 12:
        cur_ep[-1]["done"] = True
        warrior_eps.append(
            {
                "id": f"{sample_id}_w{len(warrior_eps)}",
                "demo": sample_id,
                "map": map_name,
                "role": "warrior",
                "steps": cur_ep,
            }
        )
    if len(cmd_steps) >= 4:
        cmd_steps[-1]["done"] = True
        commander_eps.append(
            {
                "id": f"{sample_id}_cmd0",
                "demo": sample_id,
                "map": map_name,
                "role": "commander",
                "steps": cmd_steps,
            }
        )

    return warrior_eps, commander_eps


def main() -> int:
    ap = argparse.ArgumentParser(description="Export Savage DRX (obs, action, reward) RL/BC trajectories")
    ap.add_argument("--manifest", default=str(MANIFEST_PATH))
    ap.add_argument("--out-dir", default=str(DEFAULT_OUT_DIR))
    ap.add_argument("--limit", type=int, default=12, help="Max clean demos to export (0 = all)")
    ap.add_argument("--stride", type=int, default=3, help="Frame subsampling stride")
    ap.add_argument("--max-steps-per-demo", type=int, default=800)
    args = ap.parse_args()

    manifest = json.loads(Path(args.manifest).read_text(encoding="utf-8"))
    samples = [s for s in manifest.get("samples", []) if s.get("demo_file") and Path(s["demo_file"]).exists()]
    # Prefer rich, diverse gameplay demos with non-trivial frame counts first
    samples.sort(key=lambda s: -(int(s.get("telemetry_frames") or 0)))
    if args.limit > 0:
        samples = samples[: args.limit]

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    warrior_path = out_dir / "warrior_episodes.jsonl"
    cmd_path = out_dir / "commander_episodes.jsonl"

    total_w_eps = 0
    total_w_steps = 0
    total_c_eps = 0
    total_c_steps = 0
    demos_processed: list[str] = []

    with warrior_path.open("w", encoding="utf-8") as wf, cmd_path.open("w", encoding="utf-8") as cf:
        for s in samples:
            sid = s["id"]
            dp = Path(s["demo_file"])
            try:
                w_eps, c_eps = export_demo_trajectories(
                    dp, sid, stride=args.stride, max_steps_per_demo=args.max_steps_per_demo
                )
            except Exception as exc:
                print(f"WARN: skipped {sid}: {exc}", file=sys.stderr)
                continue
            demos_processed.append(sid)
            for ep in w_eps:
                wf.write(json.dumps(ep, separators=(",", ":")) + "\n")
                total_w_eps += 1
                total_w_steps += len(ep["steps"])
            for ep in c_eps:
                cf.write(json.dumps(ep, separators=(",", ":")) + "\n")
                total_c_eps += 1
                total_c_steps += len(ep["steps"])

    stats = {
        "demosProcessed": len(demos_processed),
        "demoIds": demos_processed,
        "obsDim": len(OBS_FEATURE_NAMES),
        "actionDim": len(ACTION_FEATURE_NAMES),
        "obsFeatures": OBS_FEATURE_NAMES,
        "actionFeatures": ACTION_FEATURE_NAMES,
        "warriorEpisodes": total_w_eps,
        "warriorTransitions": total_w_steps,
        "commanderEpisodes": total_c_eps,
        "commanderTransitions": total_c_steps,
        "warriorFile": str(warrior_path),
        "commanderFile": str(cmd_path),
    }
    stats_path = out_dir / "dataset_stats.json"
    stats_path.write_text(json.dumps(stats, indent=2), encoding="utf-8")
    print(json.dumps(stats, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
