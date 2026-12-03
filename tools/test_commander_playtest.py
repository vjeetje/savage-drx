import sys, os, time, base64, pprint
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from tools.cdp_client import CDPClient

cdp = CDPClient()
cdp.connect()

print("1. Setting 1440x900 desktop viewport for full commander RTS view...")
cdp.call("Emulation.setDeviceMetricsOverride", {
    "width": 1440,
    "height": 900,
    "deviceScaleFactor": 1,
    "mobile": False
})

print("2. Reloading http://127.0.0.1:8766/ in Chrome...")
cdp.call("Page.reload")
time.sleep(3.0)

print("3. Clicking [Play Online (DRX Servers)] tab...")
tab_res = cdp.eval("""(() => {
    const tab = document.querySelector('#menu-nav-tabs [data-menutab="online"]');
    if (!tab) return { ok: false, error: 'Online tab not found' };
    tab.click();
    return { ok: true, text: tab.textContent.trim() };
})()""")
print("Tab click result:", tab_res)
time.sleep(1.5)

print("4. Selecting Community Server 2 row and clicking CONNECT TO SERVER...")
connect_res = cdp.eval("""(() => {
    const tbody = document.getElementById('drx-server-rows');
    const rows = Array.from(tbody.querySelectorAll('tr'));
    const comm2 = rows.find(r => r.getAttribute('data-addr') === '144.76.201.216:11236' || r.textContent.includes('Community'));
    if (!comm2) return { ok: false, error: 'Community Server 2 row not found' };
    comm2.click();
    const connectBtn = document.getElementById('drx-connect-btn');
    if (!connectBtn) return { ok: false, error: 'Connect button not found' };
    connectBtn.click();
    return { ok: true, clickedAddr: comm2.getAttribute('data-addr'), serverName: comm2.cells[0]?.textContent };
})()""")
print("Connect click result:", connect_res)

# Wait 4.5 seconds for match to load and DRX sync to establish
time.sleep(4.5)

print("5. Switching to Commander Mode and positioning RTS camera...")
cmd_res = cdp.eval("""(() => {
    const g = window.__savageDrxClient || window.game;
    if (!g) return { ok: false, error: 'No game' };
    if (g.uiState.mode !== 'commander') {
        g.toggleMode();
    }
    // Center RTS camera over the combatants on the map
    const living = (g.world?.units || []).filter(u => u.isRemotePeer);
    const avgX = living.length ? (living.reduce((s, u) => s + u.x, 0) / living.length) : -50.0;
    const avgZ = living.length ? (living.reduce((s, u) => s + u.z, 0) / living.length) : -35.0;
    g.uiState.rtsCamX = Math.round(avgX);
    g.uiState.rtsCamZ = Math.round(avgZ);
    g.uiState.rtsCamY = 52.0;
    g.uiState.rtsCamPitch = -0.85;
    return {
        ok: true,
        mode: g.uiState.mode,
        rtsCam: { x: g.uiState.rtsCamX, y: g.uiState.rtsCamY, z: g.uiState.rtsCamZ, pitch: g.uiState.rtsCamPitch }
    };
})()""")
print("Commander mode result:", cmd_res)

time.sleep(2.0)

print("6. Inspecting DRX Sync Pill, Map Status, and Live Players...")
status = cdp.eval("""(() => {
    const g = window.__savageDrxClient || window.game;
    const pill = document.getElementById('drx-connection-pill');
    const mapStatus = document.getElementById('drx-map-status');
    const peers = (g.world?.units || []).filter(u => u.isRemotePeer).map(u => ({
        name: u.name,
        team: u.team,
        x: Math.round(u.x * 10) / 10,
        z: Math.round(u.z * 10) / 10,
        isMoving: u.isMoving,
        health: u.health,
        maxHp: u.maxHp
    }));
    return {
        pillText: pill ? pill.textContent.trim() : null,
        pillClasses: pill ? Array.from(pill.classList) : null,
        pillHidden: pill ? pill.classList.contains('hidden') : null,
        mode: g.uiState.mode,
        unitsCount: g.world?.units.length,
        peersCount: peers.length,
        humanPeers: peers.filter(p => p.team === 'ally').length,
        beastPeers: peers.filter(p => p.team === 'enemy').length,
        movingPeers: peers.filter(p => p.isMoving).length,
        samplePeers: peers.slice(0, 10)
    };
})()""")
print("\n=== LIVE COMMANDER STATUS ===")
pprint.pprint(status)

# Capture verification screenshot
ss = cdp.call("Page.captureScreenshot", {"format": "png"})
art_path = "/Users/xrasschaert/.gemini/antigravity/brain/7292968f-5b20-47f7-aa26-84523f091502/qa_drx_commander_mode_synced.png"
with open(art_path, "wb") as f:
    f.write(base64.b64decode(ss["data"]))
print("Saved screenshot to qa_drx_commander_mode_synced.png")
