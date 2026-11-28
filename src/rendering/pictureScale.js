/**
 * pictureScale.js - A picture layer's own colour scale, and the picture recoloured on another ramp (Kaveh 2026-11-28,
 * the Gradient Editor's "Color Ramp" drop-down, pass 2 "Server Bitmap"; his choices "Legend, else brightness", "Its
 * own legend", "Kept as drawn").
 *
 * A server draws its maps in its own colours and shows them, in order, along the colour bar of the legend it
 * publishes (a style's LegendURL). Read from that bar, each of its colours has a place 0..1 on the server's scale;
 * a ramp picked in the editor gives each pixel the ramp's colour at the place of its nearest bar colour. A colour far
 * from every bar colour (coastlines, labels, masks, a hillshade) keeps the server's colour. A layer whose data declares
 * its legend (PRISM's own tiles: the tsunami depth colours) reads it as a server's; one without (Blue Marble, photos)
 * goes by brightness.
 *
 * On the GPU, shared by every material that draws pictures: per recoloured layer a slot, its scale as a 64³ lookup of
 * colours (a colour's place, how near the bar it lies) in one 3-D texture (the slots 2 × 2 × 2 cubes), its ramp a row
 * of a 256 × 8 texture; the shaders look a pixel up there (PICTURE_SCALE_GLSL).
 *
 * @license MIT
 */
import * as THREE from 'three';
import { rampColour } from '../utils/gradientRamp.js';

/** Layers recoloured at once */
export const SCALE_SLOTS = 8;
/** The lookup's cells a side, each colour channel */
export const LUT_SIZE = 64;
/** A ramp's texels */
export const RAMP_WIDTH = 256;
/** The slots' cubes a side of the 3-D texture (2 × 2 × 2) */
const LUT_SIDE = LUT_SIZE * 2;

/** A colour this near a bar colour (0..255 a channel, as a distance) takes the ramp; beyond FAR it is kept as drawn */
export const NEAR = 24;
export const FAR = 48;

/** Two colours of a bar alike: one run (each channel within this) */
const SAME = 3;
/** Lines of a band alike: each channel within this, at all but LINE_MISS of their pixels */
const LINE_TOL = 8;
const LINE_MISS = 0.02;
/** A band of identical lines at least this thick holds the bar */
const MIN_THICK = 3;
/** A colour change this large (a channel) is an edge, not a ramp's step: an outline, a gap between swatches */
const JUMP = 40;
/** The fewest colours a bar shows */
const MIN_COLOURS = 2;
/** Server Bitmap's stops at most */
export const MAX_STOPS = 16;
/** A legend image read for at most this long */
const LEGEND_TIMEOUT_MS = 15000;

/** By brightness: Server Bitmap's stops, black to white every tenth (a grey's brightness is its place) */
export const BRIGHTNESS_STOPS = Object.freeze(
    Array.from({ length: 11 }, (_, i) => {
        const v = Math.round((i / 10) * 255)
            .toString(16)
            .padStart(2, '0');
        return Object.freeze({ position: i / 10, color: `#${v}${v}${v}` });
    })
);

/** Rec. 709 weights: a colour's brightness as the shader reads it (on its sRGB values) */
const LUMA = [0.2126, 0.7152, 0.0722];

const hexOf = (rgb) => '#' + rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
const rgbOf = (hex) => [1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16));

/** The largest channel difference of two pixels of an RGBA array */
function diff(a, i, b, j) {
    return Math.max(Math.abs(a[i] - b[j]), Math.abs(a[i + 1] - b[j + 1]), Math.abs(a[i + 2] - b[j + 2]));
}

/**
 * The colour bar of a legend image: of the bands of identical lines (rows of a horizontal bar, columns of a vertical
 * one) at least MIN_THICK thick, the one whose middle line shows the most colours; its colours along it from its first
 * end (left, or top) to its last. Its background (a corner's colour, or clear) trimmed at both ends; inside it, a gap
 * of background between swatches, an outline and a separator (a pixel or two set off by edges) dropped; a run of one
 * colour at its middle.
 * @param {Uint8ClampedArray|Uint8Array} rgba - width × height × 4
 * @param {number} width
 * @param {number} height
 * @returns {{rgb: number[], position: number}[]|null} Its colours at their places 0..1, first and last at 0 and 1;
 *   null when no band shows two colours
 */
export function legendBar(rgba, width, height) {
    if (!(width > 0 && height > 0) || rgba.length < width * height * 4) return null;
    // The background: a corner's colour, unless clear
    const bgClear = rgba[3] < 128;
    const bg = [rgba[0], rgba[1], rgba[2]];
    let best = null;
    for (const horizontal of [true, false]) {
        const lines = horizontal ? height : width;
        const length = horizontal ? width : height;
        // The byte offset of pixel i of line j
        const at = horizontal ? (j, i) => (j * width + i) * 4 : (j, i) => (i * width + j) * 4;
        const sameLines = (j, k) => {
            let miss = 0;
            const allowed = Math.floor(length * LINE_MISS);
            for (let i = 0; i < length; i++) {
                const p = at(j, i);
                const q = at(k, i);
                const clearP = rgba[p + 3] < 128;
                const clearQ = rgba[q + 3] < 128;
                if (clearP && clearQ) continue;
                if (clearP !== clearQ || diff(rgba, p, rgba, q) > LINE_TOL) {
                    if (++miss > allowed) return false;
                }
            }
            return true;
        };
        let start = 0;
        for (let j = 1; j <= lines; j++) {
            if (j < lines && sameLines(j, j - 1)) continue;
            const thick = j - start;
            if (thick >= MIN_THICK) {
                const mid = (start + j - 1) >> 1;
                const colours = barOnLine(rgba, length, (i) => at(mid, i), bgClear, bg);
                if (colours && (!best || colours.length > best.colours.length)) best = { colours, thick };
            }
            start = j;
        }
    }
    return best?.colours ?? null;
}

/**
 * The bar's colours along one line (legendBar)
 * @param {Uint8ClampedArray|Uint8Array} rgba
 * @param {number} length - Its pixels
 * @param {(i: number) => number} at - Pixel i's byte offset
 * @param {boolean} bgClear - The background is clear
 * @param {number[]} bg - Else its colour
 */
function barOnLine(rgba, length, at, bgClear, bg) {
    const background = (p) => rgba[p + 3] < 128 || (!bgClear && diff(rgba, p, bg, 0) <= SAME);
    let first = 0;
    while (first < length && background(at(first))) first++;
    let last = length - 1;
    while (last > first && background(at(last))) last--;
    if (last <= first) return null;
    // Runs of one colour
    const runs = [];
    for (let i = first; i <= last; i++) {
        const p = at(i);
        const run = runs.at(-1);
        if (run && diff(rgba, p, rgba, run.p) <= SAME) {
            run.end = i;
            continue;
        }
        runs.push({ p, start: i, end: i, gap: background(p) });
    }
    // An edge on both sides of a run (its first and last on their one side): a gap of background between swatches,
    // an outline or a separator of a pixel or two, dropped
    const edge = (a, b) => !a || !b || diff(rgba, a.p, rgba, b.p) > JUMP;
    const kept = runs.filter((run, k) => {
        const short = run.end - run.start < 2;
        if (!run.gap && !short) return true;
        return !(edge(runs[k - 1], run) && edge(run, runs[k + 1]));
    });
    // Alike neighbours once those went (a swatch's halves round a separator): one run
    const merged = [];
    for (const run of kept) {
        const prev = merged.at(-1);
        if (prev && diff(rgba, run.p, rgba, prev.p) <= SAME) prev.end = run.end;
        else merged.push({ ...run });
    }
    if (merged.length < MIN_COLOURS) return null;
    const middle = (run) => (run.start + run.end) / 2;
    const from = middle(merged[0]);
    const span = middle(merged.at(-1)) - from;
    // Each run its middle pixel's colour (its first's where the middle is a separator dropped), at its middle
    return merged.map((run) => {
        const mid = at(Math.round(middle(run)));
        const p = diff(rgba, mid, rgba, run.p) <= SAME ? mid : run.p;
        return { rgb: [rgba[p], rgba[p + 1], rgba[p + 2]], position: (middle(run) - from) / span };
    });
}

/**
 * A legend a layer's data declares (wmsMetadata.legend: its colours in order, as a server's legend would show them;
 * the tsunami depth colours' three bands): its colours evenly along the scale
 * @param {{color: string}[]} entries
 * @returns {{rgb: number[], position: number}[]|null}
 */
export function declaredBar(entries) {
    const colours = (entries ?? []).map((e) => e?.color).filter((c) => /^#[0-9a-f]{6}$/i.test(c ?? ''));
    if (colours.length < MIN_COLOURS) return null;
    return colours.map((c, i) => ({ rgb: rgbOf(c.toLowerCase()), position: i / (colours.length - 1) }));
}

/**
 * Server Bitmap's stops: the bar's colours, as few as draw it within a few levels (each channel) blended between
 * them, at most MAX_STOPS (a looser fit until they fit); every colour of a bar of a few
 * @param {{rgb: number[], position: number}[]} bar
 * @returns {{position: number, color: string}[]}
 */
export function barStops(bar, max = MAX_STOPS) {
    if (bar.length <= max) return bar.map((s) => ({ position: s.position, color: hexOf(s.rgb) }));
    // Ramer-Douglas-Peucker on the colours over their places: a bar colour off the blend of the stops round it by more
    // than tol (a channel) splits the span there
    const fit = (tol) => {
        const keep = new Set([0, bar.length - 1]);
        const split = (a, b) => {
            let worst = -1;
            let at = -1;
            const pa = bar[a].position;
            const span = bar[b].position - pa;
            for (let k = a + 1; k < b; k++) {
                const f = span > 0 ? (bar[k].position - pa) / span : 0;
                let off = 0;
                for (let c = 0; c < 3; c++) {
                    const blend = bar[a].rgb[c] + (bar[b].rgb[c] - bar[a].rgb[c]) * f;
                    off = Math.max(off, Math.abs(bar[k].rgb[c] - blend));
                }
                if (off > worst) {
                    worst = off;
                    at = k;
                }
            }
            if (worst > tol) {
                keep.add(at);
                split(a, at);
                split(at, b);
            }
        };
        split(0, bar.length - 1);
        return [...keep].sort((x, y) => x - y);
    };
    let tol = 4;
    let kept = fit(tol);
    while (kept.length > max) kept = fit((tol *= 1.5));
    return kept.map((k) => ({ position: bar[k].position, color: hexOf(bar[k].rgb) }));
}

/**
 * The scale's lookup: per cell of a LUT_SIZE³ cube of colours (r fastest, then g, then b), its nearest bar colour's
 * place (byte 0: 0..255) and how near it lies (byte 1: 255 within NEAR, 0 past FAR, linear between). Built in slices
 * of the main thread (a few hundred ms for a bar of 250 colours).
 * @param {{rgb: number[], position: number}[]} bar
 * @param {{signal?: AbortSignal}} [options]
 * @returns {Promise<Uint8Array>} LUT_SIZE³ × 2 bytes
 */
export async function scaleLut(bar, { signal } = {}) {
    // Colours alike (a few levels) are one: their places averaged
    const colours = [];
    for (const s of bar) {
        const same = colours.find((c) => Math.max(...c.rgb.map((v, k) => Math.abs(v - s.rgb[k]))) <= 1);
        if (same) {
            same.sum += s.position;
            same.n++;
        } else colours.push({ rgb: s.rgb, sum: s.position, n: 1 });
    }
    const n = colours.length;
    const cr = new Float32Array(n);
    const cg = new Float32Array(n);
    const cb = new Float32Array(n);
    const place = new Uint8Array(n);
    colours.forEach((c, k) => {
        [cr[k], cg[k], cb[k]] = c.rgb;
        place[k] = Math.round((c.sum / c.n) * 255);
    });
    const out = new Uint8Array(LUT_SIZE ** 3 * 2);
    const step = 255 / (LUT_SIZE - 1);
    const near2 = NEAR * NEAR;
    let sliceStart = performance.now();
    for (let b = 0; b < LUT_SIZE; b++) {
        const vb = b * step;
        for (let g = 0; g < LUT_SIZE; g++) {
            const vg = g * step;
            let o = (b * LUT_SIZE + g) * LUT_SIZE * 2;
            for (let r = 0; r < LUT_SIZE; r++, o += 2) {
                const vr = r * step;
                let bestD = Infinity;
                let bestK = 0;
                for (let k = 0; k < n; k++) {
                    const dr = vr - cr[k];
                    const dg = vg - cg[k];
                    const db = vb - cb[k];
                    const d = dr * dr + dg * dg + db * db;
                    if (d < bestD) {
                        bestD = d;
                        bestK = k;
                    }
                }
                out[o] = place[bestK];
                out[o + 1] =
                    bestD <= near2 ? 255 : Math.round(255 * Math.max(0, (FAR - Math.sqrt(bestD)) / (FAR - NEAR)));
            }
        }
        // A slice of the main thread at most every 8 ms
        if (performance.now() - sliceStart > 8) {
            await new Promise((resolve) => setTimeout(resolve, 0));
            if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
            sliceStart = performance.now();
        }
    }
    return out;
}

/** @returns {number} A colour's brightness 0..1 (its place by brightness), as the shader reads it */
export function brightnessOf(rgb) {
    return (LUMA[0] * rgb[0] + LUMA[1] * rgb[1] + LUMA[2] * rgb[2]) / 255;
}

/**
 * The pixels of a legend image (its LegendURL): read through a canvas, the server's leave given (CORS); on a page
 * served over https, an http address is asked over https first (a browser blocks the other).
 * @param {string} url
 * @returns {Promise<{rgba: Uint8ClampedArray, width: number, height: number}>}
 */
export async function readLegendImage(url) {
    const tries = [url];
    if (typeof location !== 'undefined' && location.protocol === 'https:' && /^http:\/\//i.test(url)) {
        tries.unshift(url.replace(/^http:/i, 'https:'));
    }
    let lastError = null;
    for (const href of tries) {
        try {
            const img = await loadImage(href);
            const width = img.naturalWidth || img.width;
            const height = img.naturalHeight || img.height;
            if (!width || !height) throw new Error('empty image');
            const canvas = document.createElement('canvas');
            canvas.width = width;
            canvas.height = height;
            const ctx = canvas.getContext('2d', { willReadFrequently: true });
            ctx.drawImage(img, 0, 0);
            return { rgba: ctx.getImageData(0, 0, width, height).data, width, height };
        } catch (err) {
            lastError = err;
        }
    }
    throw lastError ?? new Error('legend not read');
}

function loadImage(href) {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.decoding = 'async';
        const timer = setTimeout(() => {
            img.src = '';
            reject(new Error('legend timed out'));
        }, LEGEND_TIMEOUT_MS);
        img.onload = () => {
            clearTimeout(timer);
            resolve(img);
        };
        img.onerror = () => {
            clearTimeout(timer);
            reject(new Error('legend not loaded'));
        };
        img.src = href;
    });
}

// ── On the GPU: the slots' lookups and ramps, shared by every material that draws pictures ──

/**
 * The textures every material that recolours pictures reads, as shared uniform objects (made on first use: until
 * then, three binds its empty textures)
 */
export const PICTURE_SCALE_UNIFORMS = Object.freeze({
    scaleLuts: { value: null },
    scaleRamps: { value: null },
});

/** A material's uniforms for the shared textures (the same objects: one change reaches every material) */
export function pictureScaleUniforms() {
    return { scaleLuts: PICTURE_SCALE_UNIFORMS.scaleLuts, scaleRamps: PICTURE_SCALE_UNIFORMS.scaleRamps };
}

const slotOwners = new Array(SCALE_SLOTS).fill(null);

function textures() {
    if (!PICTURE_SCALE_UNIFORMS.scaleLuts.value) {
        const luts = new THREE.Data3DTexture(new Uint8Array(LUT_SIDE ** 3 * 2), LUT_SIDE, LUT_SIDE, LUT_SIDE);
        luts.format = THREE.RGFormat;
        luts.type = THREE.UnsignedByteType;
        luts.minFilter = THREE.LinearFilter;
        luts.magFilter = THREE.LinearFilter;
        luts.wrapS = luts.wrapT = luts.wrapR = THREE.ClampToEdgeWrapping;
        luts.unpackAlignment = 1;
        luts.generateMipmaps = false;
        luts.needsUpdate = true;
        const ramps = new THREE.DataTexture(
            new Uint8Array(RAMP_WIDTH * SCALE_SLOTS * 4),
            RAMP_WIDTH,
            SCALE_SLOTS,
            THREE.RGBAFormat
        );
        ramps.minFilter = THREE.LinearFilter;
        ramps.magFilter = THREE.LinearFilter;
        ramps.wrapS = ramps.wrapT = THREE.ClampToEdgeWrapping;
        ramps.generateMipmaps = false;
        ramps.needsUpdate = true;
        PICTURE_SCALE_UNIFORMS.scaleLuts.value = luts;
        PICTURE_SCALE_UNIFORMS.scaleRamps.value = ramps;
    }
    return { luts: PICTURE_SCALE_UNIFORMS.scaleLuts.value, ramps: PICTURE_SCALE_UNIFORMS.scaleRamps.value };
}

/**
 * A slot for a layer recoloured (its own if it holds one)
 * @param {Object} owner
 * @returns {number} The slot, -1 when all are taken
 */
export function acquireScaleSlot(owner) {
    const held = slotOwners.indexOf(owner);
    if (held >= 0) return held;
    const free = slotOwners.indexOf(null);
    if (free < 0) return -1;
    slotOwners[free] = owner;
    textures();
    return free;
}

/** The layer's slot given back */
export function releaseScaleSlot(owner) {
    const held = slotOwners.indexOf(owner);
    if (held >= 0) slotOwners[held] = null;
}

/**
 * A slot's lookup (scaleLut) into the shared 3-D texture: its cube of the 2 × 2 × 2
 * @param {number} slot
 * @param {Uint8Array} lut
 */
export function writeScaleLut(slot, lut) {
    if (!(slot >= 0 && slot < SCALE_SLOTS) || lut?.length !== LUT_SIZE ** 3 * 2) return;
    const { luts } = textures();
    const data = luts.image.data;
    const ox = (slot & 1) * LUT_SIZE;
    const oy = ((slot >> 1) & 1) * LUT_SIZE;
    const oz = ((slot >> 2) & 1) * LUT_SIZE;
    for (let b = 0; b < LUT_SIZE; b++) {
        for (let g = 0; g < LUT_SIZE; g++) {
            const from = (b * LUT_SIZE + g) * LUT_SIZE * 2;
            const to = (((oz + b) * LUT_SIDE + (oy + g)) * LUT_SIDE + ox) * 2;
            data.set(lut.subarray(from, from + LUT_SIZE * 2), to);
        }
    }
    luts.needsUpdate = true;
}

/**
 * A slot's ramp: its row of the shared ramps texture, the stops blended as the editor draws them
 * @param {number} slot
 * @param {{position: number, color: string}[]} stops
 */
export function writeScaleRamp(slot, stops) {
    if (!(slot >= 0 && slot < SCALE_SLOTS) || !stops?.length) return;
    const { ramps } = textures();
    const data = ramps.image.data;
    const sorted = [...stops].sort((a, b) => a.position - b.position);
    for (let i = 0; i < RAMP_WIDTH; i++) {
        const [r, g, b] = rampColour(sorted, i / (RAMP_WIDTH - 1));
        data.set([r, g, b, 255], (slot * RAMP_WIDTH + i) * 4);
    }
    ramps.needsUpdate = true;
}

/** A ramp's texels: RAMP_WIDTH × 4 bytes (a picture recoloured in a stack: pictureRecolourer.js) */
export function rampBytes(stops) {
    const out = new Uint8Array(RAMP_WIDTH * 4);
    const sorted = [...stops].sort((a, b) => a.position - b.position);
    for (let i = 0; i < RAMP_WIDTH; i++) out.set([...rampColour(sorted, i / (RAMP_WIDTH - 1)), 255], i * 4);
    return out;
}

/**
 * The recolouring rule in GLSL, one copy for every shader that recolours a picture: pictureRecolour(rgb, rc), rc x
 * its scale (0 none: as drawn; 1 its legend's lookup; 2 its brightness), y its slot. A colour's place on its scale
 * (its legend's, else its brightness), the ramp's colour there; a colour far from every colour of the legend kept.
 * @param {string} lookup - GLSL of the scale's (place, near) at the colour `c` (0..1) of slot `slot`
 * @param {string} rampAt - GLSL of the ramp's colour at `place` of slot `slot`
 */
export function recolourGlsl(lookup, rampAt) {
    return `
            // A picture's colour as drawn (straight alpha, sRGB values) on its layer's ramp (pictureScale.js)
            vec3 pictureRecolour(vec3 rgb, vec2 rc) {
                if (rc.x < 0.5) return rgb;
                int slot = int(rc.y + 0.5);
                vec3 c = clamp(rgb, 0.0, 1.0);
                float place = dot(c, vec3(${LUMA.join(', ')}));
                float near = 1.0;
                if (rc.x < 1.5) {
                    vec2 pn = ${lookup};
                    place = pn.x;
                    near = pn.y;
                }
                return mix(rgb, ${rampAt}, near);
            }
`;
}

/** The ramp's texel of a place: its texel centres from the first to the last */
const RAMP_U = `(place * ${RAMP_WIDTH - 1}.0 + 0.5) / ${RAMP_WIDTH}.0`;

/**
 * The terrain's and the WMS meshes' recolouring: the shared textures (each slot its cube of the lookups, its row of
 * the ramps) and pictureRecolour, pictureRecolourPremultiplied.
 */
export const PICTURE_SCALE_GLSL = `
            // Pictures recoloured on another ramp (pictureScale.js): per slot its scale's lookup (a colour's place on
            // it, r; how near its legend's bar it lies, g) and its ramp (a row)
            uniform highp sampler3D scaleLuts;
            uniform highp sampler2D scaleRamps;
${recolourGlsl(
    `texture(scaleLuts, (vec3(float(slot & 1), float((slot >> 1) & 1), float((slot >> 2) & 1)) * ${LUT_SIZE}.0 + 0.5 + c * ${LUT_SIZE - 1}.0) / ${LUT_SIDE}.0).rg`,
    `texture(scaleRamps, vec2(${RAMP_U}, (float(slot) + 0.5) / ${SCALE_SLOTS}.0)).rgb`
)}
            // The same for a premultiplied colour (the drape atlas's texels)
            vec4 pictureRecolourPremultiplied(vec4 c, vec2 rc) {
                if (rc.x < 0.5 || c.a < 0.004) return c;
                return vec4(pictureRecolour(c.rgb / c.a, rc) * c.a, c.a);
            }
`;

/** A lone picture's recolouring (pictureRecolourer.js): its own lookup (a LUT_SIZE³ cube) and ramp (one row) */
export const LONE_PICTURE_GLSL = `
            uniform highp sampler3D lut;
            uniform highp sampler2D ramp;
${recolourGlsl(
    `texture(lut, (0.5 + c * ${LUT_SIZE - 1}.0) / ${LUT_SIZE}.0).rg`,
    `texture(ramp, vec2(${RAMP_U}, 0.5)).rgb`
)}`;

/** three's map_fragment with its map's colour recoloured (on its sRGB values: a map decoded to linear converted) */
const MAP_FRAGMENT_RECOLOURED = `
#ifdef USE_MAP
	vec4 sampledDiffuseColor = texture2D( map, vMapUv );
	#ifdef DECODE_VIDEO_TEXTURE
		sampledDiffuseColor = sRGBTransferEOTF( sampledDiffuseColor );
	#endif
	// Recoloured on its layer's ramp (pictureScale.js)
	if ( pictureRc.x > 0.5 ) {
		vec3 drawn = pictureLinear > 0.5 ? sRGBTransferOETF( vec4( sampledDiffuseColor.rgb, 1.0 ) ).rgb : sampledDiffuseColor.rgb;
		vec3 recoloured = pictureRecolour( drawn, pictureRc );
		sampledDiffuseColor.rgb = pictureLinear > 0.5 ? sRGBTransferEOTF( vec4( recoloured, 1.0 ) ).rgb : recoloured;
	}
	diffuseColor *= sampledDiffuseColor;
#endif
`;

/**
 * A built-in material drawing a picture (its map: a WMS layer's own plane or sphere segment) recoloured on its
 * layer's ramp (onBeforeCompile, wrapping one the material has: patch after setting it)
 * @param {THREE.Material} material
 * @returns {{pictureRc: {value: THREE.Vector2}, pictureLinear: {value: number}}} Its uniforms: rc (as the terrain's),
 *   and 1 while its map is decoded to linear (an sRGB texture), 0 for a map taken as drawn
 */
export function patchPictureMaterial(material) {
    const uniforms = { pictureRc: { value: new THREE.Vector2() }, pictureLinear: { value: 0 } };
    const shared = pictureScaleUniforms();
    const before = material.onBeforeCompile;
    const keyBefore = material.customProgramCacheKey;
    // three's own key is the onBeforeCompile's source: the one replaced here
    const ownKey = keyBefore === THREE.Material.prototype.customProgramCacheKey ? before.toString() : null;
    material.onBeforeCompile = function (shader, renderer) {
        before.call(this, shader, renderer);
        Object.assign(shader.uniforms, uniforms, shared);
        shader.fragmentShader = shader.fragmentShader
            .replace(
                'void main() {',
                `uniform vec2 pictureRc;\nuniform float pictureLinear;\n${PICTURE_SCALE_GLSL}\nvoid main() {`
            )
            .replace('#include <map_fragment>', MAP_FRAGMENT_RECOLOURED);
    };
    material.customProgramCacheKey = function () {
        return `${ownKey ?? keyBefore.call(this)}|pictureScale`;
    };
    material.needsUpdate = true;
    return uniforms;
}
