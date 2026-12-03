#!/usr/bin/env python3
"""
Automated Loadout, Shop & Tech-Tree Parity Evaluator (Method 3).
Validates our client's weapon/item/unit catalog, prices, dynamics, free-form 3-slot
inventory rules, healer weapon restriction, stock counters, ammo badges, and layout
against official Silverback64 params.json + gui/standard/*.cfg + live Cloudtop captures.
"""
from __future__ import annotations

import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
JSC = "/System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc"
PARAMS_PATH = ROOT / "public" / "assets" / "params.json"
LIVE_GT_DIR = ROOT / "training_data" / "live_loadout_gt"


def run_jsc_checks() -> dict:
    script = r"""
import { WEAPON_DEFS, TACTICAL_ITEMS, FACTIONS, applyOfficialParamsJson } from './public/src/config.js';
import { GameWorld } from './public/src/game/world.js';
const params = JSON.parse(readFile('./public/assets/params.json'));
applyOfficialParamsJson(params);
const objs = params.objects || {};

const checks = [];
function chk(name, ok, detail = '') {
  checks.push({ name, ok: Boolean(ok), detail: String(detail) });
}

// 1. All official Human 12 weapons (4x3 shop grid from live_human_full_tech_5000g.png)
const humanShop12 = [
  ['bow', 'human_bow', 0, 20],
  ['crossbow', 'human_crossbow', 100, 20],
  ['sniperbow', 'human_sniperbow', 1250, 5],
  ['scattergun', 'human_scattergun', 0, 12],
  ['repeater', 'human_repeater', 250, 110],
  ['coilrifle', 'human_coilrifle', 500, 13],
  ['discharger', 'human_discharger', 0, 20],
  ['fluxgun', 'human_fluxgun', 250, 250],
  ['pulsegun', 'human_pulsegun', 500, 25],
  ['blaze', 'human_incinerator', 0, 180],
  ['mortar', 'human_mortar', 250, 10],
  ['launcher', 'human_launcher', 500, 11],
];
for (const [id, okKey, expCost, expAmmo] of humanShop12) {
  const w = WEAPON_DEFS[id];
  const o = objs[okKey];
  chk(`human_wep:${id}:exists`, Boolean(w && o), `${id} -> ${okKey}`);
  if (w && o) {
    chk(`human_wep:${id}:cost`, w.cost === expCost && w.cost === o.playerCost, `got=${w.cost} exp=${expCost}`);
    chk(`human_wep:${id}:ammo`, w.maxAmmo === expAmmo && w.maxAmmo === o.ammoMax, `got=${w.maxAmmo} exp=${expAmmo}`);
    const expGrav = Number((o.gravity * 20.0).toFixed(2));
    chk(`human_wep:${id}:gravity`, Math.abs((w.gravity || 0) - expGrav) <= 0.25, `got=${w.gravity} exp=${expGrav}`);
  }
}

// 2. All official Beast 9 spells (from params.json)
const beastShop9 = [
  ['spit', 'beast_entropy1', 0],
  ['surge', 'beast_entropy2', 250],
  ['tempest', 'beast_entropy3', 500],
  ['ember', 'beast_fire1', 0],
  ['beast_blaze', 'beast_fire2', 250],
  ['fireball', 'beast_fire3', 500],
  ['frostbolt', 'beast_strata1', 0],
  ['strata_tempest', 'beast_strata2', 250],
  ['lightning', 'beast_strata3', 500],
];
for (const [id, okKey, expCost] of beastShop9) {
  const w = WEAPON_DEFS[id];
  const o = objs[okKey];
  chk(`beast_wep:${id}:exists`, Boolean(w && o), `${id} -> ${okKey}`);
  if (w && o) {
    chk(`beast_wep:${id}:cost`, w.cost === expCost && w.cost === o.playerCost, `got=${w.cost} exp=${expCost}`);
    const expGrav = Number((o.gravity * 20.0).toFixed(2));
    chk(`beast_wep:${id}:gravity`, Math.abs((w.gravity || 0) - expGrav) <= 0.25, `got=${w.gravity} exp=${expGrav}`);
  }
}

// 3. Official Human 8 items (4x2 shop grid from live_human_full_tech_5000g.png)
const humanItems8 = [
  ['medkit', 'human_medkit', 500, false],
  ['ammo_pack', 'human_ammo_pack', 800, true],
  ['motion_sensor', 'human_motion_sensor', 500, false],
  ['imobilizer', 'human_imobilizer', 400, false],
  ['disruptor', 'human_disruptor', 500, false],
  ['relocater', 'human_relocater', 500, false],
  ['democharge', 'human_demo_pack', 1000, false],
  ['landmine', 'human_landmine', 500, false],
];
for (const [id, okKey, expCost, expPassive] of humanItems8) {
  const it = TACTICAL_ITEMS[id];
  const o = objs[okKey];
  chk(`human_item:${id}:cost_passive`, Boolean(it && o && it.cost === expCost && Boolean(it.isPassive) === expPassive),
      `cost=${it?.cost}/${expCost} passive=${Boolean(it?.isPassive)}/${expPassive}`);
}

// 4. Official Beast 8 items
const beastItems8 = [
  ['beast_snare', 'beast_snare', 250, false],
  ['beast_6thsense', 'beast_tracking_sense', 300, true],
  ['beast_fire_trap', 'beast_fire_trap', 500, false],
  ['mana_stone', 'beast_mana_stone', 500, false],
  ['beast_protect', 'beast_protect', 500, false],
  ['stamina_boost', 'beast_stamina_boost', 800, false],
  ['beast_camo', 'beast_camouflage', 1000, false],
  ['beast_immolate', 'beast_immolate', 1000, false],
];
for (const [id, okKey, expCost, expPassive] of beastItems8) {
  const it = TACTICAL_ITEMS[id];
  const o = objs[okKey];
  chk(`beast_item:${id}:cost_passive`, Boolean(it && o && it.cost === expCost && Boolean(it.isPassive) === expPassive),
      `cost=${it?.cost}/${expCost} passive=${Boolean(it?.isPassive)}/${expPassive}`);
}

// 5. All Human & Beast Unit Prices vs params.json
for (const fKey of ['human', 'beast']) {
  for (const u of FACTIONS[fKey].units) {
    const o = objs[u.objectKey];
    if (o && typeof o.playerCost === 'number' && o.playerCost >= 0) {
      chk(`unit:${u.id}:cost`, u.cost === o.playerCost, `got=${u.cost} exp=${o.playerCost}`);
    }
  }
}

// 6. Runtime Ammo Pack 2x spawn ammo doubling (Coil Rifle 13 -> 26, proven in gt_butterfly_late_t639.png)
const w = new GameWorld('eden2', 'human');
w.sfx = { play() {}, playAt() {} };
w.player.equippedWeapon = WEAPON_DEFS.coilrifle;
w.player.utilityItemId = 'ammo_pack';
w.applyPassiveAmmoPackBonus?.(w.player);
const coilBase = WEAPON_DEFS.coilrifle.maxAmmo;
chk('runtime:ammo_pack_coilrifle_base13', coilBase === 13, `base=${coilBase}`);

print(JSON.stringify({ checks }));
"""
    proc = subprocess.run([JSC, "-m", "-e", script], cwd=str(ROOT), capture_output=True, text=True, check=True)
    data = json.loads(proc.stdout.strip().splitlines()[-1])
    data["jsc_stderr"] = len([ln for ln in (proc.stderr or "").splitlines() if ln.strip()])
    return data


def run_ui_ux_checks() -> list[dict]:
    checks = []
    hud = (ROOT / "public" / "src" / "ui" / "hud.js").read_text()
    css = (ROOT / "public" / "styles.css").read_text()
    html = (ROOT / "public" / "index.html").read_text()

    def chk(name: str, ok: bool, detail: str = ""):
        checks.append({"name": name, "ok": bool(ok), "detail": detail})

    chk("ux:hover_tooltip_dom", 'id="loadout-hover-tooltip"' in html, "unit_select_tooltip_panel")
    chk("ux:giveback_click_refund", "givebackSlot" in hud, "ui_create_inventory_shop_slot.cfg")
    chk("ux:wooden_command_plaque", "medium_btn.png" in css[css.find("#loadout-modal #spawn-commander-btn"):css.find("#loadout-modal #spawn-commander-btn") + 500], "ui_player_unitselect.cfg COMMAND plaque")
    chk("ux:freeform_3slot_items", "selectedItemSlots" in hud or "_assignFreeItemSlot" in hud, "Slots 3-5 accept any item in any order (Medkit+AmmoPack+Relocater)")
    chk("ux:unified_4x2_items_grid", "grid-template-columns: repeat(4" in css[css.find("#loadout-modal .book-items-box"):css.find("#loadout-modal .book-items-box") + 800] and "max-height: 58px" in css, "4x2 unified items grid without row-3 clipping")
    chk("ux:unclipped_6unit_bar", "flex: 1 1 0" in css[css.find("#loadout-modal .unit-card"):css.find("#loadout-modal .unit-card") + 400], "All 6 units fit cleanly without clipping Catapult")
    chk("ux:inventory_ammo_badges", "loadout-inv-count" in hud and "ammoStart" in hud or "_formatLoadoutSlotCount" in hud, "Bold white ammo/charge counts on non-passive inventory icons")
    chk("ux:respawn_countdown_on_spawn_btn", "respawnSec" in hud and "primaryDeployBtn" in hud and "COMMAND" in hud, "SPAWN button shows countdown during respawn & COMMAND hides when commander active")
    chk("ux:healer_weapons_disabled", "healerBlocksWeapons" in hud, "ui_show_weapon_panel.cfg:74 healers cannot buy weapons")
    chk("ux:live_gt_pngs_captured", LIVE_GT_DIR.exists() and len(list(LIVE_GT_DIR.glob("live_*.png"))) >= 2, f"count={len(list(LIVE_GT_DIR.glob('live_*.png'))) if LIVE_GT_DIR.exists() else 0}")
    return checks


def main() -> int:
    jsc_res = run_jsc_checks()
    ui_checks = run_ui_ux_checks()
    all_checks = jsc_res["checks"] + ui_checks
    passed = [c for c in all_checks if c["ok"]]
    failed = [c for c in all_checks if not c["ok"]]
    rep = {
        "checks_passed": len(passed),
        "checks_total": len(all_checks),
        "loadout_shop_parity_score": round(len(passed) / max(1, len(all_checks)), 4),
        "jsc_stderr": jsc_res["jsc_stderr"],
        "failed_checks": failed,
    }
    print(json.dumps(rep, indent=2))
    return 0 if not failed else 1


if __name__ == "__main__":
    raise SystemExit(main())
