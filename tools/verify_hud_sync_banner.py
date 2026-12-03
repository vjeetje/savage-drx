import sys, os, time, base64
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from tools.cdp_client import CDPClient

cdp = CDPClient()
cdp.connect()

print("1. Reloading page...")
cdp.call("Page.reload")
time.sleep(3.0)

print("2. Connecting to live DRX server 144.76.201.216:11236...")
res = cdp.eval("""(async () => {
    const g = window.__savageDrxClient || window.game;
    if (!g) return { ok: false, error: "No game object" };
    const connRes = await g.connectToDrxServer("144.76.201.216:11236", { launchRoom: true, team: 1 });
    return connRes;
})()""")
print("Connect result:", res)

# Wait 4 seconds for SNET_FRAME and sync state
time.sleep(4.0)

hud_status = cdp.eval("""(() => {
    const g = window.__savageDrxClient || window.game;
    const pill = document.getElementById("drx-connection-pill");
    const mapStatus = document.getElementById("drx-map-status");
    return {
        pillText: pill ? pill.textContent.trim() : null,
        pillClasses: pill ? Array.from(pill.classList) : null,
        pillHidden: pill ? pill.classList.contains("hidden") : null,
        mapStatusText: mapStatus ? mapStatus.textContent.trim() : null,
        unitsCount: g.world?.units.length,
        peers: (g.world?.units || []).filter(u => u.isRemotePeer).map(u => ({
            name: u.name,
            team: u.team,
            x: Math.round(u.x * 10) / 10,
            z: Math.round(u.z * 10) / 10,
            isMoving: u.isMoving
        }))
    };
})()""")
import pprint
print("\nHUD Status after fix:")
pprint.pprint(hud_status)

# Capture verification screenshot
ss = cdp.call("Page.captureScreenshot", {"format": "png"})
art_path = "/Users/xrasschaert/.gemini/antigravity/brain/7292968f-5b20-47f7-aa26-84523f091502/qa_drx_live_players_moving_synced.png"
with open(art_path, "wb") as f:
    f.write(base64.b64decode(ss["data"]))
print("Saved screenshot to qa_drx_live_players_moving_synced.png")
