/**
 * Test: tiles eased in as they arrive (Kaveh 2026-11-23, "a cheap fade in the function that map the tiles when they
 * arrive ... A 0.5 to 1 sec ease fade"; "Relief and drape colours"; src/rendering/tileFade.js). An entry of the
 * Quadtree's page table or drape map fades for TILE_FADE_S when its read gets finer than what the last commit drew
 * there (its own entry, else the nearest entry above it); coarser, at once; a first commit or a layer new to the map
 * from nothing. Its texel carries the fade: an own read the tile before in g and b, a borrowed read packed in r
 * (-2 - (slot + 8192 × levels up)), a its start; FADE_NONE when it does not fade. The CPU readers (pageSlot) read the
 * same slots with or without fades.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const IMPORT_MAP = JSON.stringify({ imports: { three: `${APP_BASE}/libs/three.js-master/build/three.module.min.js` } });

/** GEBCO 2024's grid (data/GEBCO_2024_metadata.json): 15 arc-seconds, the world from 180°W, 90°N */
const GEBCO = {
    minX: -180,
    maxX: 180,
    minY: -90,
    maxY: 90,
    resX: 1 / 240,
    resY: -1 / 240,
    width: 86400,
    height: 43200,
};

test.beforeEach(async ({ page }) => {
    // Three.js by name, as the app's import map gives it
    await page.route('**/tests/unit/harness.html', async (route) => {
        const response = await route.fetch();
        const body = (await response.text()).replace(
            '</head>',
            `<script type="importmap">${IMPORT_MAP}</script>\n</head>`
        );
        await route.fulfill({ body, headers: response.headers() });
    });
    await page.goto(`${APP_BASE}/tests/unit/harness.html`);
});

test('an entry read finer than the last commit drew it fades from that for TILE_FADE_S; coarser or the same, at once; a fade carried, then dropped', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const f = await import('../../src/rendering/tileFade.js');
        const fades = new f.TileFades();
        const none = () => [];
        const commit = (t, reads) => {
            fades.begin(t);
            const out = reads.map(([key, level, slot]) => fades.read(key, level, slot, none));
            fades.end();
            return out;
        };
        const out = { seconds: f.TILE_FADE_S };
        // Commit at 10 s: two entries, each reading its ancestor (level 5); the first commit, nothing before
        commit(10, [
            ['a', 5, 40],
            ['b', 5, 40],
        ]);
        // At 20 s: a's own tile came (level 7), b's ancestor let go (level 4)
        out.came = commit(20, [
            ['a', 7, 41],
            ['b', 4, 39],
        ]);
        out.leftAt20 = fades.left(20);
        // Within the fade: carried as it is; past it: dropped
        out.within = commit(20 + f.TILE_FADE_S / 2, [['a', 7, 41]]);
        out.past = commit(20 + f.TILE_FADE_S, [['a', 7, 41]]);
        out.leftPast = fades.left(20 + f.TILE_FADE_S);
        // The same tile again: nothing
        out.same = commit(30, [['a', 7, 41]]);
        return out;
    });
    expect(r.seconds).toBeGreaterThanOrEqual(0.5);
    expect(r.seconds).toBeLessThanOrEqual(1);
    // Finer: from what it read before (slot 40, level 5), since the commit; coarser: at once
    expect(r.came).toEqual([{ start: 20, slot: 40, level: 5 }, null]);
    expect(r.leftAt20).toBeCloseTo(r.seconds * 1000, 6);
    expect(r.within).toEqual([{ start: 20, slot: 40, level: 5 }]);
    expect(r.past).toEqual([null]);
    expect(r.leftPast).toBe(0);
    expect(r.same).toEqual([null]);
});

test('an entry new to a commit fades from what the nearest entry above it read, when finer; with none above, from nothing only for a first commit or a new kind; clear() starts afresh', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const f = await import('../../src/rendering/tileFade.js');
        const fades = new f.TileFades();
        const out = {};
        // A first commit (its caller tells it, as the terrain does with fades.first): from nothing
        out.firstBefore = fades.first;
        fades.begin(1);
        out.first = fades.read('5/0/0', 5, 7, () => [], fades.first);
        fades.end();
        out.firstAfter = fades.first;
        // A node split (its children's entries new): from the parent's read when finer, at once when not
        fades.begin(2);
        const asked = [];
        const above = (keys) => () => {
            asked.push(keys);
            return keys;
        };
        out.split = fades.read('6/0/0', 6, 9, above(['5/0/0', '4/0/0']));
        out.same = fades.read('6/1/0', 5, 7, above(['5/0/0', '4/0/0']));
        // Nothing above it drawn, not a first commit: at once; a new kind (a layer new to the map): from nothing
        out.nothing = fades.read('6/9/9', 6, 12, above(['5/4/4', '4/2/2']));
        out.newKind = fades.read('L2 6/9/9', 6, 13, above(['L2 5/4/4']), true);
        // An entry there before: its ancestors never asked
        out.kept = fades.read('5/0/0', 5, 7, above(['4/0/0']));
        fades.end();
        out.asked = asked;
        // Cleared (the GPU's context lost): a first commit again
        fades.clear();
        out.cleared = { first: fades.first, left: fades.left(2) };
        return out;
    });
    expect(r.firstBefore).toBe(true);
    expect(r.first).toEqual({ start: 1, slot: -1, level: -1 });
    expect(r.firstAfter).toBe(false);
    expect(r.split).toEqual({ start: 2, slot: 7, level: 5 });
    expect(r.same).toBeNull();
    expect(r.nothing).toBeNull();
    expect(r.newKind).toEqual({ start: 2, slot: -1, level: -1 });
    // The first fade carried (1 s ago is past it): none
    expect(r.kept).toBeNull();
    expect(r.asked).toEqual([['5/0/0', '4/0/0'], ['5/0/0', '4/0/0'], ['5/4/4', '4/2/2'], ['L2 5/4/4']]);
    expect(r.cleared).toEqual({ first: true, left: 0 });
});

test("the page table's fades: an own read keeps the tile before in g and b, a borrowed read packs it in r, a its start; none: FADE_NONE; pageSlot reads the same slots", async ({
    page,
}) => {
    const r = await page.evaluate(async (gebco) => {
        const m = await import('../../src/rendering/renderers/GlobeQuadtree.js');
        const f = await import('../../src/rendering/tileFade.js');
        const grid = m.pyramidGrid(gebco, { maxZoom: 9, alignment: { x: -1, y: -1 } });
        // Four L5 leaves across 180° (columns 30, 31 | 0, 1), row 10; the atlas holds one of them, an L4 parent of
        // another, a root (as tests/unit/globe-quadtree.spec.mjs's page table)
        const leaves = [30, 31, 0, 1].map((x) => ({ z: 5, x, y: 10 }));
        const held = new Map([
            ['5/31/10', 7],
            ['4/0/5', 3],
            ['3/0/2', 1],
        ]);
        const slotFor = (z, x, y) => held.get(`${z}/${x}/${y}`) ?? -1;
        const plain = m.pageTable(grid, leaves, slotFor);
        const reads = {};
        const fading = m.pageTable(grid, leaves, slotFor, {}, (D, x, y, read) => {
            reads[`${D}/${x}/${y}`] = read;
            // The own read eased in from the L4 parent a level up; the borrowed one from the root two levels up
            if (D === 5 && x === 31) return { start: 12.5, slot: 3, up: 1 };
            if (D === 5 && x === 0) return { start: 12.5, slot: 1, up: 2 };
            return null;
        });
        // Level 5's band: columns from 29, rows from 9, 6 wide; after the roots' 32 texels
        const texel = (table, x, y) => {
            const at = (32 + (y - 9) * 6 + ((((x - 29) % 32) + 32) % 32)) * 4;
            return [...table.data.subarray(at, at + 4)];
        };
        const slots = (table) => [31, 0, 2, 30].map((x) => m.pageSlot(grid, table, 5, x, 10));
        return {
            none: f.FADE_NONE,
            packed: f.packBefore(1, 2),
            own: texel(fading, 31, 10),
            borrowed: texel(fading, 0, 10),
            still: texel(fading, 2, 10),
            plainOwn: texel(plain, 31, 10),
            reads: { own: reads['5/31/10'], borrowed: reads['5/0/10'], empty: reads['5/30/10'] ?? null },
            slots: { plain: slots(plain), fading: slots(fading) },
        };
    }, GEBCO);
    expect(r.none).toBe(-1e9);
    expect(r.packed).toBe(-2 - (1 + 8192 * 2));
    // Its own slot 7, the tile before (slot 3, a level up), since 12.5 s
    expect(r.own).toEqual([7, 3, 1, 12.5]);
    // Borrowing slot 3 a level up, the tile before packed in r
    expect(r.borrowed).toEqual([r.packed, 3, 1, 12.5]);
    // Not fading: its root two levels up, no fade
    expect(r.still).toEqual([-1, 1, 2, -1e9]);
    expect(r.plainOwn).toEqual([7, -1, 0, -1e9]);
    // The fades asked with each read; none for an entry with nothing to read
    expect(r.reads).toEqual({ own: { slot: 7, up: 0 }, borrowed: { slot: 3, up: 1 }, empty: null });
    // The CPU readers' slots the same either way
    expect(r.slots.fading).toEqual(r.slots.plain);
    expect(r.slots.plain).toEqual([
        { slot: 7, up: 0 },
        { slot: 3, up: 1 },
        { slot: 1, up: 2 },
        { slot: -1, up: 0 },
    ]);
});

test("the drape map's fades: the same in its cells, the tiles before held against other uploads; none where the layer has no tile", async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const d = await import('../../src/layers/DrapeTiles.js');
        const f = await import('../../src/rendering/tileFade.js');
        // Layer 0 level 3, columns 7, 0, 1 of row 2 (across 180°): its own tile; a level-2 parent; no tile
        const bands = [new Map([[3, d.drapeBand(3, [2 * 8 + 7, 2 * 8 + 0, 2 * 8 + 1])]])];
        const { starts, total } = d.quadtreeDrapeLayout(bands);
        const data = new Float32Array(Math.ceil(total / 256) * 256 * 4);
        const held = new Map([
            ['3/7/2', 9],
            ['2/0/1', 11],
            ['1/0/0', 4],
        ]);
        const used = new Set();
        const asked = [];
        d.fillQuadtreeDrapeMap(
            data,
            bands,
            starts,
            (i, lv, x, y) => held.get(`${lv}/${x}/${y}`) ?? -1,
            (i, lv, x) => !(lv === 3 && x === 1),
            used,
            (i, lv, x, y, read) => {
                asked.push([i, lv, x, y, read]);
                // Both ease in from the level-1 tile (two levels up from 3)
                return { start: 3.25, slot: 4, up: 2 };
            }
        );
        const cell = (k) => [...data.subarray((starts[0].get(3) + k) * 4, (starts[0].get(3) + k) * 4 + 4)];
        return {
            cells: [cell(0), cell(1), cell(2)],
            asked,
            used: [...used].sort((a, b) => a - b),
            packed: f.packBefore(4, 2),
        };
    });
    // Its tile, the tile before in g and b; borrowing its level-2 parent, the tile before packed in r; no tile: none
    expect(r.cells).toEqual([
        [9, 4, 2, 3.25],
        [r.packed, 11, 1, 3.25],
        [-1, -1, 0, -1e9],
    ]);
    expect(r.asked).toEqual([
        [0, 3, 7, 2, { slot: 9, up: 0 }],
        [0, 3, 0, 2, { slot: 11, up: 1 }],
    ]);
    // The tile before held with the ones shown
    expect(r.used).toEqual([4, 9, 11]);
});
