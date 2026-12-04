/**
 * currents.js - C2's currents on the website's background globe (main.js): what lies under the pin and where the
 * camera has come, at each moment of a round, as pure functions of the time.
 *   Kaveh 2026-12-03: "For C2, I want you to Play with MEDSEA Currents High-Res (Feb 15 2025). use this picture setting
 *   for the card's image. As for the globe, try to put the Med a bit on the west, so the card itself does not hide the
 *   Med, put the currents live, and try to zoom in and out of those currents."
 * The pin: a point of the screen west of the card (main.js chooses it). At rest the Mediterranean's middle lies under
 * it, the sea whole beside the card. A round, looping while C2 is hovered: three dives into the currents, each the
 * camera coming down towards what lies under the pin (as PRISM's wheel goes towards the pointer: it stays under the
 * pin), swinging over it as it comes (the sea seen less aslant) while the globe brings the dive's first place under
 * the pin, then gliding to its last place (the camera breathing back a little), then going back up, the sea whole
 * again.
 *
 * @license MIT
 */

const ease = (t) => t * t * (3 - 2 * t);
const lerp = (a, b, t) => a + (b - a) * t;
const between = (a, b, t) => ({ lon: lerp(a.lon, b.lon, t), lat: lerp(a.lat, b.lat, t) });

/** Under the pin at rest: the middle of the sea */
export const MED = Object.freeze({ lon: 17, lat: 37.5 });
/** The dives, each from place to place over the currents, in the open sea (its coasts round the frame) */
const DIVES = Object.freeze([
    // Up the Algerian Current's eddies, the Atlantic water's way in, to the Alboran Sea's two gyres
    { from: { lon: 6.0, lat: 38.0 }, to: { lon: -3.2, lat: 36.0 } },
    // Across the Ionian to the Sicily Channel
    { from: { lon: 19.0, lat: 35.6 }, to: { lon: 12.6, lat: 37.0 } },
    // The Levantine's eddies, from south of Cyprus to Ierapetra's, south-east of Crete
    { from: { lon: 31.5, lat: 33.9 }, to: { lon: 26.5, lat: 34.2 } },
]);
// Nearest, the camera this many times nearer the ground under the pin than at rest
const MAGNIFY = 12;
// Nearest, the camera this share of its way over to straight above what lies under the pin (0: along its line from
// rest, aslant; 1: looking straight down)
const OVERHEAD = 0.65;
// Gliding, the camera breathes back this share of the zoom (in its logarithm: 0.15 of 12x leaves 8.3x)
const BREATH = 0.15;
const REST_MS = 1200; // the sea whole beside the card
const IN_MS = 3200;
const GLIDE_MS = 5600;
const OUT_MS = 3000;

/**
 * A dive's parts: their length (ms) and their moment at f (0..1 of the part): what lies under the pin and the zoom
 * @type {{ms: number, at: (f: number, d: typeof DIVES[number]) => {spot: {lon: number, lat: number}, zoom: number}}[]}
 */
const PARTS = [
    { ms: REST_MS, at: () => ({ spot: MED, zoom: 0 }) },
    { ms: IN_MS, at: (f, d) => ({ spot: between(MED, d.from, ease(f)), zoom: ease(f) }) },
    {
        ms: GLIDE_MS,
        at: (f, d) => ({ spot: between(d.from, d.to, ease(f)), zoom: 1 - BREATH * Math.sin(Math.PI * f) }),
    },
    { ms: OUT_MS, at: (f, d) => ({ spot: between(d.to, MED, ease(f)), zoom: 1 - ease(f) }) },
];
const DIVE_MS = PARTS.reduce((sum, p) => sum + p.ms, 0);

/** A round's length (ms) */
export const ROUND_MS = DIVE_MS * DIVES.length;

/**
 * The moment `t` ms into a round
 * @returns {{spot: {lon: number, lat: number}, near: number, overhead: number, zoom: number}} What lies under the pin
 *   (degrees); how near the camera is (the share of its way from rest to the ground under the pin), how far over it
 *   (the share of its way to straight above it), the zoom (0 at rest, 1 nearest)
 */
export function currentsAt(t) {
    const dive = DIVES[Math.min(DIVES.length - 1, Math.floor(t / DIVE_MS))];
    let start = Math.floor(t / DIVE_MS) * DIVE_MS;
    for (const part of PARTS) {
        if (t < start + part.ms) {
            const { spot, zoom } = part.at((t - start) / part.ms, dive);
            return { spot, near: 1 - MAGNIFY ** -zoom, overhead: OVERHEAD * zoom, zoom };
        }
        start += part.ms;
    }
    return { spot: MED, near: 0, overhead: 0, zoom: 0 };
}
