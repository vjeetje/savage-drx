#!/usr/bin/env python3
"""Build the Savage DRX Ground-Truth Coverage Matrix from official params.json (270 standard .object defs).

Audits every core playable Human & Beast Unit, Weapon, Melee, Item/Deployable, Building,
and Upgrade/Tech-Tree node against:
  1. Official .object spec (cost, builder, requirement, model/handModel/effect, gameplay params)
  2. Local client config coverage (public/src/config.js)
  3. Official 3D model extraction (public/assets/manifest.json + env_extras.json + renderer.js)
  4. Loop A passive corpus coverage (training_data/corpus_coverage_index.json + eval_visual_demo_parity.py)
  5. Loop B active Cloudtop binary coverage (training_data/loopb_trajectories/)

Writes:
  - training_data/coverage_matrix.json
  - training_data/coverage_report.md
"""

from __future__ import annotations

import json
import os
import re
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
ASSETS_DIR = ROOT / "public" / "assets"
TRAINING_DIR = ROOT / "training_data"

# Exclude non-standard / hero-only / debug / map-prop objects from core RTS parity denominator
# while still tracking them in an "extra" bucket so nothing is hidden.
HERO_OR_SPECIAL_PREFIXES = ("hero_", "sh_", "pickup_test", "human_sheep", "human_chicken", "human_ak47")
NON_PLAYABLE_WEAPONS = (
    "arrow_tower_weapon", "chem_tower_weapon", "elec_tower_weapon",
    "spire_weapon", "beast_fire_spire_weapon",
    "ballista_weapon", "catapult_weapon", "human_mech_weapon", "human_mech_wave",
    "human_chiprenator_weapon", "human_chiprenator_ram",
    "beast_glider_weapon", "beast_glider_seeder", "beast_glider_impalement",
    "beast_summoner_weapon", "beast_virus_weapon",
    "beast_entropy1b", "beast_entropy1split",
    "human_relocater_trigger", "human_ballista_deploy",
)

# Explicit mapping from official DRX object key -> local JS key(s) & extracted mesh key(s)
MODEL_KEY_MAP: dict[str, list[str]] = {
    # Units
    "human_worker": ["human_worker"],
    "human_nomad": ["nomad"],
    "human_savage": ["savage"],
    "human_medic": ["chaplain"],
    "human_legionnaire": ["legionnaire"],
    "human_ballista": ["ballista"],
    "human_catapult": ["catapult"],
    "beast_worker": ["beast_worker"],
    "beast_scavenger": ["scavenger"],
    "beast_stalker": ["stalker"],
    "beast_medic": ["summoner"],
    "beast_summoner": ["summoner"],
    "beast_predator": ["predator"],
    "beast_behemoth": ["behemoth"],
    # Buildings
    "human_stronghold": ["stronghold"],
    "human_stronghold2": ["stronghold2"],
    "human_stronghold3": ["stronghold3"],
    "human_garrison": ["garrison"],
    "human_arsenal": ["armory"],
    "human_research_center": ["research"],
    "human_monastery": ["lab"],
    "human_siege": ["siege"],
    "human_outpost": ["outpost"],
    "human_arrow_tower": ["tower"],
    "human_electric_factory": ["electric"],
    "human_magnetic_factory": ["magnetic"],
    "human_chemical_factory": ["chemical"],
    "human_electric_tower": ["elec_tower"],
    "human_magnetic_tower": ["mag_tower"],
    "human_chemical_tower": ["chem_tower"],
    "beast_lair": ["lair"],
    "beast_lair2": ["lair"],
    "beast_lair3": ["lair"],
    "beast_sublair": ["sublair"],
    "beast_burrow": ["burrow"],
    "beast_nexus": ["nexus"],
    "beast_sanctuary": ["sanctuary"],
    "beast_arcana": ["arcana"],
    "beast_spire": ["spire"],
    "beast_fire_shrine": ["fire_shrine"],
    "beast_strata_shrine": ["strata_shrine"],
    "beast_entropy_shrine": ["entropy_shrine"],
    "beast_fire_spire": ["fire_spire"],
    "beast_strata_spire": ["strata_spire"],
    "beast_entropy_spire": ["entropy_spire"],
    # Weapons (1P viewmodels)
    "human_bow": ["vm_bow_1p", "vm_bow"],
    "human_crossbow": ["vm_crossbow_1p", "vm_crossbow"],
    "human_repeater": ["vm_repeater_1p", "vm_repeater"],
    "human_coilrifle": ["vm_coilrifle_1p", "vm_coilrifle"],
    "human_fluxgun": ["vm_fluxgun_1p", "vm_fluxgun"],
    "human_pulsegun": ["vm_pulsegun_1p", "vm_pulsegun"],
    "human_discharger": ["vm_discharger_1p", "vm_discharger"],
    "human_scattergun": ["vm_scattergun_1p"],
    "human_launcher": ["vm_launcher_1p"],
    "human_heal": ["vm_scepter_heal_1p", "vm_scepter_heal"],
    "beast_fire1": ["vm_fire_1p", "vm_fire"],
    "beast_fire2": ["vm_blaze_1p", "vm_blaze"],
    "beast_fire3": ["vm_blaze_1p", "vm_blaze"],
    "beast_strata1": ["vm_strata_1p", "vm_strata"],
    "beast_strata2": ["vm_strata2_1p"],
    "beast_strata3": ["vm_strata3_1p"],
    "beast_entropy1": ["vm_entropy_1p", "vm_entropy"],
    "beast_entropy2": ["vm_entropy_1p", "vm_entropy"],
    "beast_entropy3": ["vm_entropy_1p", "vm_entropy"],
    "beast_heal": ["vm_spore_heal_1p", "vm_spore_heal"],
    # Items (official world + 1P hand SMDL models extracted from savage0.s2z)
    "human_imobilizer": ["item_immobilizer_world", "vm_item_immobilizer_1p"],
    "human_landmine": ["item_land_mine_world", "vm_item_land_mine_1p"],
    "human_motion_sensor": ["item_electric_eye_world", "vm_item_sensor_1p"],
    "human_disruptor": ["item_disrupter_world", "vm_item_disrupter_1p"],
    "human_demo_pack": ["item_demopack_world", "vm_item_demopack_1p", "demoCharge"],
    "human_medkit": ["item_medpack_world", "vm_item_medpack_1p"],
    "human_relocater": ["item_relocator_world", "vm_item_relocator_1p", "relocator"],
    "human_ammo_pack": ["ammo_box_drx"],
    "beast_fire_trap": ["item_fireward_world", "vm_item_fireward_1p"],
    "beast_snare": ["item_snare_world_fx", "vm_item_snare_1p"],
    "beast_camouflage": ["item_mistshroud_world", "vm_item_mistshroud_1p"],
    "beast_immolate": ["item_sacrifice_world", "vm_item_sacrifice_1p"],
    "beast_protect": ["item_stormshield_world", "vm_item_stormshield_1p"],
    "beast_mana_stone": ["item_manast_world", "vm_item_manast_1p"],
    "beast_stamina_boost": ["item_frenzy_world", "vm_item_frenzy_1p"],
    "beast_tracking_sense": ["item_eyes_world"],
}

CONFIG_ALIAS_MAP: dict[str, list[str]] = {
    "human_imobilizer": ["human_imobilizer", "immobilizer"],
    "human_landmine": ["human_landmine", "landmine"],
    "human_motion_sensor": ["human_motion_sensor", "motion_sensor"],
    "human_demo_pack": ["human_demo_pack", "demo_pack", "demoPack"],
    "human_relocater": ["human_relocater", "relocater"],
    "human_disruptor": ["human_disruptor", "disruptor"],
    "human_medkit": ["human_medkit", "medkit"],
    "human_ammo_pack": ["human_ammo_pack", "ammo_pack"],
    "human_force_field": ["human_force_field", "force_field"],
    "beast_fire_trap": ["beast_fire_trap", "fire_ward", "fire_trap"],
    "beast_snare": ["beast_snare", "snare", "entropy_snare"],
    "beast_camouflage": ["beast_camouflage", "predator_shroud", "camo"],
    "beast_immolate": ["beast_immolate", "immolate"],
    "beast_protect": ["beast_protect", "protect"],
    "beast_tracking_sense": ["beast_tracking_sense", "sixth_sense"],
    "beast_mana_stone": ["beast_mana_stone", "mana_stone"],
    "beast_stamina_boost": ["beast_stamina_boost", "stamina_boost"],
    "beast_boomshroom": ["beast_boomshroom", "boomshroom"],
    "human_medic": ["human_medic", "chaplain"],
    "beast_medic": ["beast_medic", "shaman"],
}


def compute_tech_tier(name: str, objects: dict[str, dict[str, Any]], _seen: set[str] | None = None) -> int:
    seen = set() if _seen is None else set(_seen)
    if name in seen or name not in objects:
        return 1
    seen.add(name)
    obj = objects[name]
    reqs = [obj.get("requirement1"), obj.get("requirement2"), obj.get("builder1")]
    reqs = [r for r in reqs if isinstance(r, str) and r and r in objects]
    if not reqs:
        return 1
    best = 1
    for r in reqs:
        low = r.lower()
        if any(t3 in low for t3 in ("stronghold3", "lair3", "nexus", "siege", "arcana", "magnetic", "chemical", "electric", "entropy_shrine", "fire_shrine", "strata_shrine")):
            best = max(best, 3)
        elif any(t2 in low for t2 in ("stronghold2", "lair2", "research", "sanctuary", "monastery", "sublair", "arsenal")):
            best = max(best, 2)
        else:
            best = max(best, compute_tech_tier(r, objects, seen))
    return min(3, best)


def main() -> int:
    params = json.loads((ASSETS_DIR / "params.json").read_text())
    manifest = json.loads((ASSETS_DIR / "manifest.json").read_text())
    env_extras = json.loads((ASSETS_DIR / "env_extras.json").read_text())
    config_src = (ROOT / "public" / "src" / "config.js").read_text()
    renderer_src = (ROOT / "public" / "src" / "engine" / "renderer.js").read_text()

    extracted_models = set(manifest.get("models", {}).keys()) | set(env_extras.get("models", {}).keys())
    objects: dict[str, dict[str, Any]] = params.get("objects", {})

    # Optional mined corpus index & Loop B scenarios if already generated
    corpus_idx_path = TRAINING_DIR / "corpus_coverage_index.json"
    corpus_idx: dict[str, Any] = json.loads(corpus_idx_path.read_text()) if corpus_idx_path.exists() else {}
    corpus_objects = corpus_idx.get("objects", {})

    loopb_dir = ROOT / "demos" / "duel_maneuvers"
    loopb_captured: set[str] = set()
    if loopb_dir.exists():
        for jp in loopb_dir.glob("*.inputs.json"):
            try:
                jd = json.loads(jp.read_text())
                u = jd.get("unit") or jd.get("cfg", {}).get("unit")
                if u:
                    loopb_captured.add(str(u))
                eb = str(jd.get("extra_buy") or jd.get("cfg", {}).get("extra_buy") or "")
                for tok in re.findall(r"[a-zA-Z0-9_]+", eb):
                    if tok.startswith(("human_", "beast_")):
                        loopb_captured.add(tok)
            except Exception:
                pass
    loopb_scen_dir = TRAINING_DIR / "loopb_scenarios"
    if loopb_scen_dir.exists():
        for vp in loopb_scen_dir.glob("*/verify.json"):
            try:
                v = json.loads(vp.read_text())
                if v.get("spawned_ok"):
                    for k in ("inventory_seen", "deployables_seen", "projectiles_seen", "units_seen", "buildings_seen"):
                        loopb_captured.update(v.get(k) or [])
            except Exception:
                pass
    loopb_text = " ".join(sorted(loopb_captured)).lower()

    items_tech_path = TRAINING_DIR / "items_tech_checkpoints.json"
    items_tech_targets: set[str] = set()
    if items_tech_path.exists():
        try:
            items_tech_targets = {str(c.get("target_object", "")) for c in json.loads(items_tech_path.read_text()).get("checkpoints", [])}
        except Exception:
            pass

    eval_src = (ROOT / "tools" / "eval_visual_demo_parity.py").read_text()

    categories: dict[str, list[dict[str, Any]]] = {
        "units": [],
        "weapons": [],
        "melee": [],
        "items": [],
        "buildings": [],
        "upgrades": [],
        "npcs": [],
        "special_or_hero": [],
    }
    tech_edges: list[dict[str, str]] = []

    for name in sorted(objects.keys()):
        obj = objects[name]
        objclass = str(obj.get("objclass", "unknown")).lower()
        race = str(obj.get("race", "race0")).lower()
        if objclass not in ("unit", "weapon", "melee", "item", "building", "upgrade"):
            continue
        if race not in ("human", "beast") and not (objclass == "unit" and race == "race0"):
            continue

        is_special = name.startswith(HERO_OR_SPECIAL_PREFIXES) or name in NON_PLAYABLE_WEAPONS
        if race == "race0":
            cat = "npcs"
        elif is_special:
            cat = "special_or_hero"
        elif objclass == "unit":
            cat = "units"
        elif objclass == "weapon":
            cat = "weapons"
        elif objclass == "melee":
            cat = "melee"
        elif objclass == "item":
            cat = "items"
        elif objclass == "building":
            cat = "buildings"
        elif objclass == "upgrade":
            cat = "upgrades"
        else:
            continue

        # Tech tree edges
        for fk in ("builder1", "builder2", "requirement1", "requirement2"):
            req = obj.get(fk)
            if isinstance(req, str) and req:
                tech_edges.append({"object": name, "relation": fk, "target": req, "race": race})

        # Config presence check
        aliases = CONFIG_ALIAS_MAP.get(name, [name, name.replace("human_", "").replace("beast_", "")])
        in_config = any(re.search(rf"\b{re.escape(a)}\b", config_src) for a in aliases)

        # Official model extraction check
        official_model = str(obj.get("model") or "")
        official_hand = str(obj.get("handModel") or "")
        official_proj = str(obj.get("projectileModel") or "")
        mapped_keys = MODEL_KEY_MAP.get(name, [])
        has_extracted_model = any(k in extracted_models for k in mapped_keys)
        if not has_extracted_model and objclass in ("melee", "upgrade"):
            # Melee & commander upgrades don't necessarily have standalone world models
            has_extracted_model = not bool(official_model or official_hand)

        # Renderer deployable/item mesh gap check
        renders_official_mesh = has_extracted_model
        if cat == "items" and name in ("human_landmine", "human_motion_sensor", "human_imobilizer", "beast_fire_trap", "beast_snare", "human_disruptor"):
            # Verify whether renderer actually draws an official model key (not demoCharge placeholder)
            renders_official_mesh = any(k in extracted_models and k in renderer_src for k in mapped_keys if k != "demoCharge")

        # Corpus & Loop A/B coverage
        c_info = corpus_objects.get(name, {})
        in_corpus = bool(c_info.get("total_hits", 0) > 0)
        in_loopa_suite = (
            (name in items_tech_targets)
            or bool(re.search(rf"\b{re.escape(name)}\b", eval_src))
            or any(re.search(rf"\b{re.escape(a)}\b", eval_src) for a in aliases if len(a) >= 5)
        )
        in_loopb = (name in loopb_captured) or any(a.lower() in loopb_text for a in aliases if len(a) >= 4)

        entry = {
            "id": name,
            "description": obj.get("description", name),
            "objclass": objclass,
            "race": race,
            "tech_tier": compute_tech_tier(name, objects),
            "cost": obj.get("cost"),
            "builder1": obj.get("builder1", ""),
            "requirement1": obj.get("requirement1", ""),
            "requirement2": obj.get("requirement2", ""),
            "researchTime": obj.get("researchTime"),
            "maxDeployment": obj.get("maxDeployment"),
            "ammoStart": obj.get("ammoStart"),
            "ammoMax": obj.get("ammoMax"),
            "model": official_model,
            "handModel": official_hand,
            "projectileModel": official_proj,
            "effect": obj.get("effect", ""),
            "scale": obj.get("scale"),
            "coverage": {
                "config_present": in_config,
                "official_model_extracted": has_extracted_model,
                "renders_official_mesh": renders_official_mesh,
                "in_43_demo_corpus": in_corpus,
                "corpus_hits": int(c_info.get("total_hits", 0)),
                "corpus_demos": int(c_info.get("demo_count", 0)),
                "in_loopA_suite": in_loopa_suite,
                "in_loopB_suite": in_loopb,
            },
        }
        categories[cat].append(entry)

    # Compute summary stats across core RTS categories
    core_cats = ("units", "weapons", "items", "buildings", "upgrades")
    summary: dict[str, Any] = {}
    tot = {k: 0 for k in ("count", "config", "model", "render", "corpus", "loopA", "loopB")}
    for cat in (*core_cats, "melee", "npcs", "special_or_hero"):
        rows = categories[cat]
        n = len(rows)
        s = {
            "count": n,
            "config_present": sum(1 for r in rows if r["coverage"]["config_present"]),
            "official_model_extracted": sum(1 for r in rows if r["coverage"]["official_model_extracted"]),
            "renders_official_mesh": sum(1 for r in rows if r["coverage"]["renders_official_mesh"]),
            "in_43_demo_corpus": sum(1 for r in rows if r["coverage"]["in_43_demo_corpus"]),
            "in_loopA_suite": sum(1 for r in rows if r["coverage"]["in_loopA_suite"]),
            "in_loopB_suite": sum(1 for r in rows if r["coverage"]["in_loopB_suite"]),
        }
        summary[cat] = s
        if cat in core_cats:
            tot["count"] += n
            tot["config"] += s["config_present"]
            tot["model"] += s["official_model_extracted"]
            tot["render"] += s["renders_official_mesh"]
            tot["corpus"] += s["in_43_demo_corpus"]
            tot["loopA"] += s["in_loopA_suite"]
            tot["loopB"] += s["in_loopB_suite"]

    summary["core_rts_total"] = {
        "count": tot["count"],
        "config_pct": round(100.0 * tot["config"] / max(1, tot["count"]), 1),
        "model_pct": round(100.0 * tot["model"] / max(1, tot["count"]), 1),
        "render_pct": round(100.0 * tot["render"] / max(1, tot["count"]), 1),
        "corpus_pct": round(100.0 * tot["corpus"] / max(1, tot["count"]), 1),
        "loopA_pct": round(100.0 * tot["loopA"] / max(1, tot["count"]), 1),
        "loopB_pct": round(100.0 * tot["loopB"] / max(1, tot["count"]), 1),
        "tech_edges_count": len(tech_edges),
    }

    out = {
        "schema_version": 1,
        "summary": summary,
        "tech_edges": tech_edges,
        "categories": categories,
    }
    out_json = TRAINING_DIR / "coverage_matrix.json"
    out_json.write_text(json.dumps(out, indent=2))

    # Render concise Markdown report
    lines = [
        "# Savage DRX Ground-Truth Coverage Matrix",
        "",
        "Auto-generated from all `270` official `script/standard/objects/*.object` definitions in `savage0.s2z` (`public/assets/params.json`).",
        "",
        "## Summary (Core Playable RTS Objects)",
        "",
        "| Category | Total | In `config.js` | Official Model Extracted | Renders Official Mesh | Seen in 43 Demos | In Loop A Suite | In Loop B Suite |",
        "| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ]
    for cat in core_cats:
        s = summary[cat]
        n = max(1, s["count"])
        lines.append(
            f"| **{cat.title()}** | {s['count']} | {s['config_present']}/{s['count']} ({100*s['config_present']/n:.0f}%) "
            f"| {s['official_model_extracted']}/{s['count']} ({100*s['official_model_extracted']/n:.0f}%) "
            f"| {s['renders_official_mesh']}/{s['count']} ({100*s['renders_official_mesh']/n:.0f}%) "
            f"| {s['in_43_demo_corpus']}/{s['count']} ({100*s['in_43_demo_corpus']/n:.0f}%) "
            f"| {s['in_loopA_suite']}/{s['count']} ({100*s['in_loopA_suite']/n:.0f}%) "
            f"| {s['in_loopB_suite']}/{s['count']} ({100*s['in_loopB_suite']/n:.0f}%) |"
        )
    ct = summary["core_rts_total"]
    lines.append(
        f"| **CORE TOTAL** | **{ct['count']}** | **{ct['config_pct']}%** | **{ct['model_pct']}%** "
        f"| **{ct['render_pct']}%** | **{ct['corpus_pct']}%** | **{ct['loopA_pct']}%** | **{ct['loopB_pct']}%** |"
    )
    lines += ["", f"Tech-tree dependency edges tracked: **{len(tech_edges)}**.", "", "## Tactical Items & Deployables Detail", ""]
    lines.append("| Object | Race | Tier | Prereq | Official Model | Config | Model Extracted | Loop A | Loop B | Corpus Hits |")
    lines.append("| :--- | :--- | :---: | :--- | :--- | :---: | :---: | :---: | :---: | ---: |")
    for r in categories["items"]:
        c = r["coverage"]
        req = r["requirement1"] or r["builder1"] or "—"
        mdl = (r["model"] or r["handModel"] or "—").split("/")[-1]
        lines.append(
            f"| `{r['id']}` | {r['race']} | T{r['tech_tier']} | `{req}` | `{mdl}` "
            f"| {'Y' if c['config_present'] else 'N'} | {'Y' if c['renders_official_mesh'] else 'N'} "
            f"| {'Y' if c['in_loopA_suite'] else 'N'} | {'Y' if c['in_loopB_suite'] else 'N'} | {c['corpus_hits']} |"
        )

    out_md = TRAINING_DIR / "coverage_report.md"
    out_md.write_text("\n".join(lines) + "\n")
    print(f"Wrote {out_json} and {out_md}")
    print(json.dumps(summary, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
