import sys, os
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from tools.cdp_client import CDPClient
import time
import pprint

cdp = CDPClient()
cdp.connect()

print("1. Reloading page...")
cdp.call("Page.reload")
time.sleep(3.0)

print("2. Connecting to live DRX server 144.76.201.216:11236...")
res = cdp.eval("""(async () => {
    const g = window.__savageDrxClient || window.game;
    if (!g) return { ok: false, error: "No game object" };
    // Connect as Warrior (team 1 = ally)
    const connRes = await g.connectToDrxServer("144.76.201.216:11236", 1);
    return connRes;
})()""")
print("Connect result:", res)

# Wait for map load and snapshots
time.sleep(5.0)

# Check units in world
status = cdp.eval("""(() => {
    const g = window.__savageDrxClient || window.game;
    const w = g.world;
    return {
        drxRemoteActive: w.drxRemoteActive,
        totalUnits: w.units.length,
        remotePeersCount: w.remotePeers.size,
        units: w.units.map(u => ({
            name: u.name,
            team: u.team,
            classId: u.classId,
            isRemotePeer: Boolean(u.isRemotePeer),
            isPlayer: Boolean(u.isPlayer),
            x: Math.round(u.x * 10) / 10,
            z: Math.round(u.z * 10) / 10,
            isMoving: Boolean(u.isMoving)
        }))
    };
})()""")
print("Initial Units:")
pprint.pprint(status)

# Now sample positions over 4 seconds to observe real movement
print("\nSampling unit movement over 4 seconds...")
pos_samples = []
for tick in range(4):
    time.sleep(1.0)
    sample = cdp.eval("""(() => {
        const g = window.__savageDrxClient || window.game;
        const w = g.world;
        return w.units.filter(u => u.isRemotePeer).map(u => ({
            name: u.name,
            x: Math.round(u.x * 100) / 100,
            z: Math.round(u.z * 100) / 100,
            isMoving: u.isMoving,
            clip: u.animClip
        }));
    })()""")
    pos_samples.append(sample)

print("\nSample 0 vs Sample 3 comparison:")
if pos_samples and len(pos_samples) >= 4:
    s0 = {u["name"]: u for u in pos_samples[0]}
    s3 = {u["name"]: u for u in pos_samples[3]}
    for name in s0:
        if name in s3:
            u0, u3 = s0[name], s3[name]
            dx = u3["x"] - u0["x"]
            dz = u3["z"] - u0["z"]
            dist = (dx * dx + dz * dz) ** 0.5
            p0 = f"({u0['x']}, {u0['z']})"
            p3 = f"({u3['x']}, {u3['z']})"
            print(f"  {name:18s}: t0={p0} -> t3={p3} | moved={dist:.2f}m | isMoving={u3['isMoving']} | clip={u3['clip']}")
