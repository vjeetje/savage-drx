"""
Parallel Gap Hunter Workflow for Savage DRX (run via Antigravity `run_workflow`).
Fans out 5 specialized read-only auditors concurrently, then aggregates a deduplicated,
severity-ranked backlog to `training_data/gap_backlog.json` for `/goal` or `/boost`.
"""
import json
from pathlib import Path

ROOT = "/Users/xrasschaert/.gemini/antigravity/scratch/savage-drx"

GAP_SCHEMA = {
    "type": "object",
    "properties": {
        "domain": {"type": "string"},
        "gaps": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "id": {"type": "string"},
                    "severity": {"type": "string", "enum": ["P0", "P1", "P2"]},
                    "title": {"type": "string"},
                    "evidence": {"type": "string"},
                    "files": {"type": "array", "items": {"type": "string"}},
                    "suggested_fix": {"type": "string"},
                },
                "required": ["id", "severity", "title", "evidence", "files", "suggested_fix"],
            },
        },
    },
    "required": ["domain", "gaps"],
}

AUDITS = [
    (
        "Weapons & Audio Auditor",
        "weapons_audio",
        f"Audit all 21 core weapons in {ROOT}/public/src/config.js, {ROOT}/public/src/game/world.js, and {ROOT}/public/src/audio/sfx.js against {ROOT}/public/assets/params.json. Look for remaining gameplay/feel/audio gaps: continuous beam drain, spinup/overheat, pellet spread, splash radius, fuse/bounce, damageFlags, speedPenalty, and weapon sound distinctiveness. Return the top 3-5 concrete, verifiable gaps.",
    ),
    (
        "Items & Deployables Auditor",
        "items_deployables",
        f"Audit all 16 tactical items in {ROOT}/public/src/config.js and {ROOT}/public/src/game/world.js against {ROOT}/public/assets/params.json. Check maxDeployment caps, deployable HP, passive vs active behavior, thrown physics, buff/debuff durations, and mana_stone/stamina_boost/disruptor/imobilizer/snare/fire_trap runtime effects. Return the top 3-5 concrete, verifiable gaps.",
    ),
    (
        "Loadout, Shop & HUD Auditor",
        "loadout_hud_ui",
        f"Audit {ROOT}/public/src/ui/hud.js, {ROOT}/public/styles.css, and {ROOT}/public/index.html against {ROOT}/training_data/official_scripts/gui/standard/ui_player_unitselect.cfg, ui_show_weapon_panel.cfg, and ui_show_item_panel.cfg. Check 4x3 weapon grid, 4x2 item grid, stock counters, Request overlay when gold < cost, 5-slot inventory badges, and live HUD parity. Return the top 3-5 concrete, verifiable gaps.",
    ),
    (
        "External Server Sync Auditor",
        "external_server_sync",
        f"Audit {ROOT}/tools/audit_external_servers.py, {ROOT}/training_data/external_servers_audit_latest.json, {ROOT}/server.py, and {ROOT}/public/src/game/world.js reconciliation logic. Identify the top 3-5 remaining live-match prediction, reconciliation, inventory sync, or entity-mapping gaps on RTS (eden2) and Duel (duel_garden_beta11) servers.",
    ),
    (
        "RTS Economy & Commander Auditor",
        "rts_economy_commander",
        f"Audit worker mining/building/repair, tech-tree prerequisites, commander powers/requests, and neutral NPC combat in {ROOT}/public/src/game/world.js and {ROOT}/public/src/config.js against {ROOT}/public/assets/params.json. Return the top 3-5 concrete, verifiable gaps.",
    ),
]

phase("Parallel 5-Domain REA & Parity Audit")
log("Launching 5 parallel read-only auditors across Savage DRX...")

results = await parallel(
    AUDITS,
    lambda item: agent(
        prompt=item[2],
        schema=GAP_SCHEMA,
        role=item[0],
        type_name="research",
        model="flash",
    ),
)

phase("Aggregate Ranked Gap Backlog")
all_gaps = []
sev_rank = {"P0": 0, "P1": 1, "P2": 2}
for res in results:
    dom = res.get("domain", "unknown")
    for g in res.get("gaps", []):
        all_gaps.append({"domain": dom, **g})

all_gaps.sort(key=lambda g: (sev_rank.get(g.get("severity", "P2"), 2), g.get("domain", ""), g.get("id", "")))

out_path = Path(ROOT) / "training_data" / "gap_backlog.json"
out_path.write_text(json.dumps({"total_gaps": len(all_gaps), "gaps": all_gaps}, indent=2) + "\n")
log(f"Wrote {len(all_gaps)} ranked gaps to {out_path}")
for g in all_gaps[:10]:
    log(f"  [{g['severity']}] ({g['domain']}) {g['title']}")
print(json.dumps({"total_gaps": len(all_gaps), "backlog_path": str(out_path)}, indent=2))
