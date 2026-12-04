/**
 * melon.js - C1's watermelon on the website's background globe (main.js): what the Geographic Clipping keeps of the
 * globe and where the globe faces, at each moment of a round, as pure functions of the time.
 *   Kaveh 2026-12-02: "For the C1 card, you could, while hovering it, play with the geographic clipping animations, and
 *   cut our "watermelon" on various axis (lat/long) to either show isolated areas, hence also revealing UU-P07, hidden
 *   beneath GEBCO and NASA blue Marble"; then "make the clipping animate in a fancier manner. For example, make the
 *   lat/long non-clipped area fully rotate around the whole globe, giving the mental image that all other areas are
 *   also full of data. Do the same for your isolated region, as well as making the ROI scale also in an animated way.
 *   Be more playful !"
 *   Kaveh 2026-12-03: "Finally, keep the cross-section angles always in the camera's view and follow this sequence:
 *   - Reduce both latitudes sliders by traveling first from west to east (as you did) and finally isolating Med & Black
 *   Seas on latitude. - Then reduce both longitudes by traveling first from north to south poles (as you did) and
 *   finally isolating Med & Black Seas on longitude. - Finally, move the reduced area a bit everywhere on the side of
 *   earth facing the camera, while scaling it back and forward." (his "(as you did)" names the motions: the slice that
 *   went west to east is the West / East cut, the ring that went north and south the South / North cut)
 * A round, looping while C1 is hovered:
 *   Act 1: a slice taken out in front of the camera travels east round the globe, the globe turning along (its two
 *   faces always towards the camera), then both its sides close in on the seas' longitudes: a lune, its western face
 *   in view.
 *   Act 2: the lune shrinks to its northern tip, which slides down to the south pole, the camera tilting along, then
 *   up to the seas' latitudes: their block.
 *   Act 3: the globe still, the block wanders round the side in view, never across its middle (a face always
 *   shown), growing and shrinking, then home; the globe whole again, and round again.
 *
 * @license MIT
 */

const TAU = 2 * Math.PI;
const DEG = Math.PI / 180;
const ease = (t) => t * t * (3 - 2 * t);
const lerp = (a, b, t) => a + (b - a) * t;
const mod = (a, n) => ((a % n) + n) % n;
const clampLat = (lat) => Math.max(-90, Math.min(90, lat));
const wrapLon = (lon) => mod(lon + 180, 360) - 180;

/** The Mediterranean and the Black Sea with the Sea of Azov, 6°W-42.5°E, 30-47.5°N: middle and size (degrees) */
export const SEAS = Object.freeze({ lon: 18.25, w: 48.5, lat: 38.75, h: 17.5 });
const SLICE = 50; // act 1: the slice taken out (degrees of longitude), breathing ±12 on its way
const SLICE_LAT = 20; // act 1: the camera's latitude, a little above the slice's middle (bobbing ±8 on its way)
const FACE = 40; // act 1's end, act 2: the camera this far west of the lune's western face (degrees of longitude)
const CAP = 30; // act 2: the band of latitude kept (degrees), breathing ±8 on its way from pole to pole
const TILT = 0.6; // act 2: the camera's latitude, of the band's middle
/** Act 3: where the globe faces, the seas to its north-west */
export const STAGE = Object.freeze({ lon: 40, lat: 0 });
const GAP = { mid: 18, amp: 6 }; // act 3: the block's nearest side this far from the middle (degrees), wobbling

/** Distance and bearing (degrees, the bearing from north towards east) from one place to another */
function course(from, to) {
    const p1 = from.lat * DEG;
    const p2 = to.lat * DEG;
    const d = (to.lon - from.lon) * DEG;
    const cos = Math.sin(p1) * Math.sin(p2) + Math.cos(p1) * Math.cos(p2) * Math.cos(d);
    return {
        dist: Math.acos(Math.max(-1, Math.min(1, cos))) / DEG,
        bearing:
            Math.atan2(
                Math.sin(d) * Math.cos(p2),
                Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(d)
            ) / DEG,
    };
}

/** The place `dist` degrees from `from` along `bearing` */
function destination(from, dist, bearing) {
    const p1 = from.lat * DEG;
    const r = dist * DEG;
    const b = bearing * DEG;
    const p2 = Math.asin(Math.sin(p1) * Math.cos(r) + Math.cos(p1) * Math.sin(r) * Math.cos(b));
    const l = Math.atan2(Math.sin(b) * Math.sin(r) * Math.cos(p1), Math.cos(r) - Math.sin(p1) * Math.sin(p2));
    return { lon: from.lon + l / DEG, lat: p2 / DEG };
}

// Where the seas lie from the stage
const HOME = course(STAGE, SEAS);

/**
 * A state: the kept longitudes' middle and width (360: all), the kept latitudes, where the globe faces (degrees;
 * longitudes unwrapped, as they travel)
 * @typedef {{lon: number, w: number, south: number, north: number, view: {lon: number, lat: number}}} MelonState
 */

/** Everything but a slice `gap` degrees wide round `gapLon` */
const slice = (gapLon, gap, view) => ({ lon: gapLon + 180, w: 360 - gap, south: -90, north: 90, view });
/** The seas' longitudes between two latitudes */
const band = (run, south, north, view) => ({
    lon: run.seas,
    w: SEAS.w,
    south: clampLat(south),
    north: clampLat(north),
    view,
});

/** Act 3: the block round the stage's middle and home, growing and shrinking, a little squashed and stretched */
function wander(f, run) {
    const size = 1 + 0.4 * Math.sin(2 * TAU * f);
    const stretch = 1 + 0.2 * Math.sin(3 * TAU * f);
    // Half its size on the ground (degrees): the seas' at home
    const halfW = (SEAS.w * Math.cos(SEAS.lat * DEG) * size * stretch) / 2;
    const halfH = (SEAS.h * size) / stretch / 2;
    // Once round, against the clock on screen (west, south, east, north, home), its nearest side GAP from the middle:
    // never across it, a face always towards the camera
    const bearing = HOME.bearing - 360 * ease(f);
    const b = bearing * DEG;
    const gap = GAP.mid + GAP.amp * Math.sin(3 * TAU * f);
    const reach = gap + halfW * Math.abs(Math.sin(b)) + halfH * Math.abs(Math.cos(b));
    const c = destination(STAGE, lerp(HOME.dist, reach, Math.sin(Math.PI * f)), bearing);
    return {
        lon: c.lon,
        // As wide on the ground (more longitudes towards the poles)
        w: (2 * halfW) / Math.cos(c.lat * DEG),
        south: clampLat(c.lat - halfH),
        north: clampLat(c.lat + halfH),
        view: { lon: run.stage, lat: STAGE.lat },
    };
}

/** A round's parts, one after the other: their length (ms) and their state at f (0..1 of the part) */
const PARTS = [
    // Act 1: the slice taken out in front of the camera
    { ms: 1200, at: (f, r) => slice(r.l0, SLICE * ease(f), { lon: r.l0, lat: SLICE_LAT }) },
    // ... sent east round the globe and on to the seas' far side, the globe turning along, its width breathing
    {
        ms: 8000,
        at(f, r) {
            const lon = r.l0 + r.travel * ease(f);
            return slice(lon, SLICE + 12 * Math.sin(2 * TAU * f), { lon, lat: SLICE_LAT + 8 * Math.sin(TAU * f) });
        },
    },
    // ... both its sides closing in on the seas' longitudes, the camera going round with the western one
    {
        ms: 2800,
        at(f, r) {
            const e = ease(f);
            const gap = lerp(SLICE, 360 - SEAS.w, e);
            return slice(r.l1, gap, { lon: r.l1 + e * (gap / 2 - FACE), lat: SLICE_LAT });
        },
    },
    // Act 2: the lune shrinking to its northern tip, the camera looking up at it
    {
        ms: 1600,
        at(f, r) {
            const e = ease(f);
            return band(r, lerp(-90, 90 - CAP, e), 90, { lon: r.v1, lat: lerp(SLICE_LAT, TILT * (90 - CAP / 2), e) });
        },
    },
    // ... which slides down to the south pole, the camera tilting along, its height breathing
    {
        ms: 4400,
        at(f, r) {
            const mid = lerp(90 - CAP / 2, CAP / 2 - 90, ease(f));
            const h = CAP + 8 * Math.sin(2 * TAU * f);
            return band(r, mid - h / 2, mid + h / 2, { lon: r.v1, lat: TILT * mid });
        },
    },
    // ... then up to the seas' latitudes, the camera rising behind it west of the lune (its western face in view), then
    // round to the stage once the band is north of it (its southern face in view)
    {
        ms: 3600,
        at(f, r) {
            const e = ease(f);
            const mid = lerp(CAP / 2 - 90, SEAS.lat, e);
            const h = lerp(CAP, SEAS.h, e);
            return band(r, mid - h / 2, mid + h / 2, {
                lon: lerp(r.v1, r.stage, ease(Math.max(0, (f - 0.5) / 0.5))),
                lat: lerp(TILT * (CAP / 2 - 90), STAGE.lat, e),
            });
        },
    },
    // Act 3
    { ms: 10000, at: wander },
    // The globe whole again
    {
        ms: 1600,
        at: (f, r) => toWhole({ ...wander(1, r), lon: r.seas }, ease(f)),
    },
    // ... for a moment
    { ms: 600, at: (f, r) => toWhole({ ...wander(1, r), lon: r.seas }, 1) },
];

/** A round's length (ms) */
export const ROUND_MS = PARTS.reduce((sum, p) => sum + p.ms, 0);
/** The slice's opening (ms): the globe eases from where it faced into the round meanwhile */
export const OPENING_MS = PARTS[0].ms;

/**
 * A round's own figures, from where the globe faces at its start
 * @param {number} lon - The middle's longitude (degrees)
 */
export function startRun(lon) {
    const l0 = lon;
    // A full turn east, and on to the seas' far side (the slice's middle opposite theirs)
    const travel = 360 + mod(SEAS.lon + 180 - l0, 360);
    const l1 = l0 + travel;
    // The camera west of the lune's western face
    const v1 = l1 + (360 - SEAS.w) / 2 - FACE;
    return { l0, travel, l1, v1, seas: l1 + 180, stage: v1 + mod(STAGE.lon - v1, 360) };
}

/**
 * The state `t` ms into a round
 * @returns {MelonState}
 */
export function melonAt(t, run) {
    let start = 0;
    for (const part of PARTS) {
        if (t < start + part.ms) return part.at((t - start) / part.ms, run);
        start += part.ms;
    }
    return PARTS[PARTS.length - 1].at(1, run);
}

/** A state `e` (0..1) of the way to the whole globe (C1 left, a round's end) */
export function toWhole(s, e) {
    return {
        lon: s.lon,
        w: lerp(s.w, 360, e),
        south: lerp(s.south, -90, e),
        north: lerp(s.north, 90, e),
        view: s.view,
    };
}

/** A state's kept box (degrees, west past east across 180°) */
export function keptBox({ lon, w, south, north }) {
    const all = w >= 359.99;
    return { west: all ? -180 : wrapLon(lon - w / 2), east: all ? 180 : wrapLon(lon + w / 2), south, north };
}
