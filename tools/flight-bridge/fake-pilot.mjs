#!/usr/bin/env node
/**
 * fake-pilot.mjs — Synthetic headset for testing the spectator page
 * without the Quest: a slow circle over the Gulf of Lion, head panning
 * left/right, published through the relay in the FlightBridge packet
 * format (see src/spinoffs/bathymetric-flight/FlightBridge.js).
 *
 * Usage: node tools/flight-bridge/fake-pilot.mjs [relay=localhost:8765]
 *            [--select=<undersea feature index>] [--spy-full]
 * Then open .../bathymetric-flight/?bridge=spectate
 * --select opens that feature's card (and spy view) on the spectator, as a
 * VR trigger selection would; --spy-full also puts the spy full screen.
 */

const args = process.argv.slice(2);
const relay = args.find((a) => !a.startsWith('--')) || 'localhost:8765';
const selArg = args.find((a) => a.startsWith('--select='));
const selFi = selArg ? parseInt(selArg.split('=')[1], 10) : -1;
const spyFull = args.includes('--spy-full');
const PACKET_LEN = 24;
const ws = new WebSocket(`ws://${relay}/?role=pilot`);
const p = new Float64Array(PACKET_LEN);
let seq = 0;
const t0 = performance.now();

ws.onopen = () => {
    console.log(`fake pilot → ws://${relay} (Ctrl+C to stop)`);
    setInterval(() => {
        const t = (performance.now() - t0) / 1000;
        const a = t * 2 * Math.PI / 120;                  // one circle / 2 min
        const yaw = 0.6 * Math.sin(t * 2 * Math.PI / 12); // head pans ±34°
        const pitch = -0.35;                              // looking down ~20°
        // Head quaternion = yaw(Y) · pitch(X)
        const cy = Math.cos(yaw / 2), sy = Math.sin(yaw / 2);
        const cp = Math.cos(pitch / 2), sp = Math.sin(pitch / 2);
        p[0] = 2; p[1] = ++seq; p[2] = performance.now();
        p[3] = 42.2 + 0.8 * Math.sin(a); p[4] = 5.0 + 1.2 * Math.cos(a);
        p[5] = -a;                                        // heading follows the circle
        p[6] = 12; p[7] = 20;
        p[8] = 0; p[9] = 2; p[10] = 0;
        p[11] = cy * sp; p[12] = sy * cp; p[13] = -sy * sp; p[14] = cy * cp;
        p[15] = 4; p[16] = 4; p[17] = 0; p[18] = 0.1; p[19] = 0; p[20] = 1;
        p[21] = selFi >= 0 ? 1 : 0; p[22] = selFi; p[23] = spyFull ? 1 : 0;
        ws.send(p.buffer);
    }, 1000 / 60);
};
ws.onclose = () => { console.log('relay closed'); process.exit(0); };
ws.onerror = () => console.error(`cannot reach ws://${relay} — is relay.mjs running?`);
