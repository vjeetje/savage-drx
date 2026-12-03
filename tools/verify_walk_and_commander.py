import sys, os, time, base64
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from tools.cdp_client import CDPClient

cdp = CDPClient()
cdp.connect()

print("Step 1: Check player status and walk around...")
# Move player forward with WASD input simulation
cdp.eval("""(() => {
    const g = window.__savageDrxClient || window.game;
    const p = g.world.player;
    if (p) {
        p.keys = { forward: true, backward: false, left: false, right: false, jump: false, sprint: true };
    }
})()""")

time.sleep(2.0)

cdp.eval("""(() => {
    const g = window.__savageDrxClient || window.game;
    const p = g.world.player;
    if (p) {
        p.keys = { forward: false, backward: false, left: false, right: true, jump: false, sprint: false };
    }
})()""")

time.sleep(2.0)

# Stop keys
cdp.eval("""(() => {
    const g = window.__savageDrxClient || window.game;
    const p = g.world.player;
    if (p) {
        p.keys = { forward: false, backward: false, left: false, right: false, jump: false, sprint: false };
    }
})()""")

# Read player and unit positions
player_info = cdp.eval("""(() => {
    const g = window.__savageDrxClient || window.game;
    const w = g.world;
    const p = w.player;
    return {
        playerPos: p ? { x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10, z: Math.round(p.z * 10) / 10 } : null,
        unitsCount: w.units.length,
        peers: w.units.filter(u => u.isRemotePeer).map(u => ({
            name: u.name,
            team: u.team,
            classId: u.classId,
            x: Math.round(u.x * 10) / 10,
            z: Math.round(u.z * 10) / 10,
            isMoving: u.isMoving,
            clip: u.animClip
        }))
    };
})()""")
print("Walking state:")
import pprint
pprint.pprint(player_info)

# Capture first-person / third-person walking screenshot
ss_walk = cdp.call("Page.captureScreenshot", {"format": "png"})
art_dir = "/Users/xrasschaert/.gemini/antigravity/brain/7292968f-5b20-47f7-aa26-84523f091502"
with open(os.path.join(art_dir, "qa_drx_live_players_moving_verified.png"), "wb") as f:
    f.write(base64.b64decode(ss_walk["data"]))
print("Saved walking screenshot.")

# Step 2: Toggle Commander Mode (KeyC)
print("\nStep 2: Toggle Commander Mode (KeyC)...")
cdp.eval("""(() => {
    const g = window.__savageDrxClient || window.game;
    g.toggleMode();
})()""")
time.sleep(2.0)

cmd_status = cdp.eval("""(() => {
    const g = window.__savageDrxClient || window.game;
    const w = g.world;
    return {
        mode: g.uiState.mode,
        inCommanderSeat: Boolean(w.player?.inCommanderSeat),
        rtsCam: { x: Math.round(g.uiState.rtsCamX * 10) / 10, z: Math.round(g.uiState.rtsCamZ * 10) / 10 },
        units: w.units.map(u => ({
            name: u.name,
            team: u.team,
            isRemote: Boolean(u.isRemotePeer),
            x: Math.round(u.x * 10) / 10,
            z: Math.round(u.z * 10) / 10,
            isMoving: u.isMoving
        }))
    };
})()""")
print("Commander Mode State:")
pprint.pprint(cmd_status)

# Capture Commander mode screenshot
ss_cmd = cdp.call("Page.captureScreenshot", {"format": "png"})
with open(os.path.join(art_dir, "qa_drx_commander_mode_synced.png"), "wb") as f:
    f.write(base64.b64decode(ss_cmd["data"]))
print("Saved commander screenshot.")
