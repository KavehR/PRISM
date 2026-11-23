/**
 * tileFade.js - Tiles eased in as they arrive (Kaveh 2026-11-23, "a cheap fade in the function that map the tiles when
 * they arrive ... A 0.5 to 1 sec ease fade"; "Relief and drape colours"). The Quadtree's page table (GlobeQuadtree
 * pageTable) and its drape map (DrapeTiles fillQuadtreeDrapeMap) name, per tile, the tile it reads now: its own, else
 * its nearest ancestor's. When that read gets finer than what was drawn there (its tile arrived; a node split, the
 * nearest entry above it the one drawn before) the entry carries, for TILE_FADE_S, the time it changed and the tile
 * drawn before, and the shaders blend the two (smoothstep): every reader of an entry the same blend, so no crack
 * where nodes meet. A read that gets coarser (a tile let go, nodes merged) changes at once; a table's or a layer's
 * first entries come in from nothing. Only the entries fading pay a second read.
 *
 * An entry's texel: r its own slot (-1: none), g its nearest ancestor's (when r is none), b the levels up to it, a its
 * fade's start (seconds of performance.now(); 0 or less, FADE_NONE: none). While it fades, an own read keeps the tile
 * before it in g and b (g -1: none, the mean or nothing), a borrowed read in r as -2 - (slot + 8192 × levels up): r
 * stays below 0, no own tile, for every reader (the shaders, GlobeQuadtree pageUp).
 *
 * @license MIT
 */

/** How long a tile takes to ease in (seconds): Kaveh's 0.5 to 1 s */
export const TILE_FADE_S = 0.6;

/** An entry's fade start when it does not fade */
export const FADE_NONE = -1e9;

/** A borrowed read's tile before it, packed into r: slot + PACK × levels up */
const PACK = 8192;

/**
 * r for a borrowed read fading from a tile
 * @param {number} slot - The tile before's slot
 * @param {number} up - Its levels up from the entry's level
 * @returns {number} -2 or less
 */
export function packBefore(slot, up) {
    return -2 - (slot + PACK * up);
}

/**
 * The shaders' side, in both stages (uniform qtNow: seconds of performance.now()): the tile an entry read before
 * (x -1: none) and how far its fade has come (1: done or none)
 */
export const TILE_FADE_GLSL = /* glsl */ `
            uniform float qtNow;

            // The tile an entry read before it (Kaveh 2026-11-23, "a cheap fade"; tileFade.js): an own read's g and b,
            // a borrowed read's packed in r (-2 - (slot + 8192 x levels up)); x -1: none
            ivec2 tileFadeBefore(vec4 entry) {
                if (entry.r >= 0.0) return entry.g >= 0.0 ? ivec2(int(entry.g), int(entry.b)) : ivec2(-1, 0);
                if (entry.r <= -2.0) {
                    int p = int(-2.0 - entry.r + 0.5);
                    return ivec2(p - (p / ${PACK}) * ${PACK}, p / ${PACK});
                }
                return ivec2(-1, 0);
            }

            // How far an entry's fade has come, eased: 1 once done, or none (a start of 0 or less: FADE_NONE, a map
            // made without fades)
            float tileFadeAt(float start) {
                if (start <= 0.0) return 1.0;
                return smoothstep(0.0, 1.0, clamp((qtNow - start) / ${TILE_FADE_S.toFixed(3)}, 0.0, 1.0));
            }
`;

/**
 * One table's fades across its commits: per entry (a key) the read it showed and its fade.
 */
export class TileFades {
    /** @param {number} [seconds] - A fade's length */
    constructor(seconds = TILE_FADE_S) {
        this.seconds = seconds;
        this._was = new Map();
        this._now = new Map();
        /** When the last fade ends (seconds) */
        this.until = 0;
        this._t = 0;
    }

    /**
     * A commit begins
     * @param {number} [t] - Its time, seconds of performance.now()
     */
    begin(t = performance.now() / 1000) {
        this._t = t;
        this._now = new Map();
    }

    /** @returns {boolean} Whether its last commit drew nothing (the first, or since clear) */
    get first() {
        return this._was.size === 0;
    }

    /**
     * An entry's read this commit, and its fade. An entry there before: from its last read, when this one is finer. One
     * new: from what the nearest entry above it read last (a node split, a tile where a coarser one was drawn), when
     * finer; with none above, from nothing where nothing of its kind was drawn (`fromNothing`), else at once.
     * @param {number|string} key - The entry (its table's tile)
     * @param {number} level - The level of the tile it reads
     * @param {number} slot - Its slot
     * @param {() => Iterable<number|string>} ancestors - The keys of the entries above it, nearest first: asked only
     *   for an entry new this commit
     * @param {boolean} [fromNothing] - Nothing of its kind drawn before (a first commit, a layer new to the map)
     * @returns {{start: number, slot: number, level: number}|null} Its fade: since when, from which tile (slot -1:
     *   none)
     */
    read(key, level, slot, ancestors, fromNothing = false) {
        const was = this._was.get(key);
        let fade = null;
        if (was) {
            if (was.slot === slot && was.level === level) fade = was.fade;
            else if (level > was.level) fade = { start: this._t, slot: was.slot, level: was.level };
        } else {
            let above = null;
            for (const k of ancestors()) {
                above = this._was.get(k);
                if (above) break;
            }
            if (above) {
                if (level > above.level) fade = { start: this._t, slot: above.slot, level: above.level };
            } else if (fromNothing) {
                fade = { start: this._t, slot: -1, level: -1 };
            }
        }
        if (fade && this._t - fade.start >= this.seconds) fade = null;
        this._now.set(key, { level, slot, fade });
        if (fade) this.until = Math.max(this.until, fade.start + this.seconds);
        return fade;
    }

    /** The commit ends: its reads are the next one's before */
    end() {
        this._was = this._now;
    }

    /** Every read forgotten (its GPU's context lost: what comes next is new) */
    clear() {
        this._was = new Map();
        this._now = new Map();
        this.until = 0;
    }

    /**
     * @param {number} [t] - Seconds of performance.now()
     * @returns {number} How long the fades still run (ms; 0: none)
     */
    left(t = performance.now() / 1000) {
        return Math.max(0, (this.until - t) * 1000);
    }
}
