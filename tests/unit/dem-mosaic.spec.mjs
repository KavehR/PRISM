/**
 * Test: a terrain drawn from several elevation sources as one surface (Kaveh 2026-11-24, "Multi-source Bathymetry
 * Mosaic", "One surface, finest wins": src/rendering/renderers/demMosaic.js, GlobeQuadtree.js). A mosaic tile is the
 * terrain's own tile with each source shown over it, coarsest first, blended in by its weights where it has data, the
 * source drawn per pixel noted; a tile read for a finer one is read as the shader reads a parent (between its texels'
 * centres, clamped to its own edge texels). The quadtree's grid carries data levels past the base's last where a
 * source has tiles: a leaf's data tile is the finest one there, the loader asks for no tile that does not exist, a node
 * past the base's last mesh level splits only over a source's data, node numbers stay apart past level 12.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const IMPORT_MAP = JSON.stringify({ imports: { three: `${APP_BASE}/libs/three.js-master/build/three.module.min.js` } });

/** GEBCO's grid (data/GEBCO_2026_metadata.json): 15 arc-seconds, the world from 180°W, 90°N */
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

test("a tile read from its parent as the shader reads it: its texels exactly at 0 levels up, between the parent texels' centres above, clamped to its edge texels", async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const m = await import('../../src/rendering/renderers/demMosaic.js');
        // A parent whose value is its column (rows alike)
        const parent = new Float32Array(256 * 256);
        for (let i = 0; i < 256 * 256; i++) parent[i] = i % 256;
        const same = m.readFrom(parent, 0, 5, 7);
        // Its east half's tile one level down (column 1), its west half's (column 0)
        const east = m.readFrom(parent, 1, 1, 0);
        const west = m.readFrom(parent, 1, 0, 0);
        return {
            same: same[3 * 256 + 17],
            // Pixel c's centre: the parent's (128 + (c + 0.5) / 2) in texel units, its texels' centres at j + 0.5
            east: [east[0], east[1], east[100], east[255]],
            west: [west[0], west[1]],
        };
    });
    expect(r.same).toBe(17);
    // (128 + 0.25) - 0.5 = 127.75; (128 + 0.75) - 0.5 = 128.25; (128 + 50.25) - 0.5 = 177.75; the last clamped to 255
    expect(r.east[0]).toBeCloseTo(127.75, 4);
    expect(r.east[1]).toBeCloseTo(128.25, 4);
    expect(r.east[2]).toBeCloseTo(177.75, 4);
    expect(r.east[3]).toBeCloseTo(255, 4);
    // The first pixel's centre (0.25) clamped to the first texel's (0.5)
    expect(r.west[0]).toBeCloseTo(0, 4);
    expect(r.west[1]).toBeCloseTo(0.25, 4);
});

test('read past the parent\'s edges with the tiles beside it: no step where two parents meet (Kaveh 2026-11-26, "Fix before deploying"); only the neighbours a tile\'s edges need', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const m = await import('../../src/rendering/renderers/demMosaic.js');
        // Three parents side by side, one ramp across them: each value its column in the whole row (0..767)
        const tile = (first) => {
            const t = new Float32Array(256 * 256);
            for (let i = 0; i < 256 * 256; i++) t[i] = first + (i % 256);
            return t;
        };
        const west = tile(0);
        const middle = tile(256);
        const east = tile(512);
        const around = (dx, dy) => (dy !== 0 ? null : dx < 0 ? west : dx > 0 ? east : null);
        // The middle parent's east and west halves one level down; its south-east sixteenth two levels down (nothing
        // south of it: its own edge row kept)
        const e = m.readFrom(middle, 1, 1, 0, undefined, around);
        const w = m.readFrom(middle, 1, 0, 0, undefined, around);
        const se = m.readFrom(middle, 2, 3, 3, undefined, around);
        return {
            e: [e[0], e[254], e[255]],
            w: [w[0], w[1]],
            se: [se[255], se[255 * 256 + 255]],
            pairs: [m.neighboursRead(1, 1, 0), m.neighboursRead(2, 1, 2), m.neighboursRead(0, 5, 5)],
        };
    });
    // Pixel c's centre at the parent's (offset × 256 + c + 0.5) / 2 in texel units, its texels' centres at j + 0.5:
    // 256 + 127.75, 256 + 254.75, then past the edge 256 + 255.25 (clamped it was 511)
    expect(r.e[0]).toBeCloseTo(383.75, 4);
    expect(r.e[1]).toBeCloseTo(510.75, 4);
    expect(r.e[2]).toBeCloseTo(511.25, 4);
    // West of its first texel's centre: 256 - 0.25 (clamped it was 256)
    expect(r.w[0]).toBeCloseTo(255.75, 4);
    expect(r.w[1]).toBeCloseTo(256.25, 4);
    // Two levels down at the east edge: (3 × 256 + 255.5) / 4 - 0.5 past 255, the south edge row clamped
    expect(r.se[0]).toBeCloseTo(511.375, 4);
    expect(r.se[1]).toBeCloseTo(511.375, 4);
    // Its east edge and north edge, and the corner between; a tile inside its parent needs none; nor one at 0 up
    expect(r.pairs[0]).toEqual([
        [1, 0],
        [0, -1],
        [1, -1],
    ]);
    expect(r.pairs[1]).toEqual([]);
    expect(r.pairs[2]).toEqual([]);
});

test('a mosaic tile: the base under each source, coarsest first, blended by its weights where it has data; per pixel the source drawn (over half its weight)', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const m = await import('../../src/rendering/renderers/demMosaic.js');
        const N = 256 * 256;
        const base = new Float32Array(N).fill(-1000);
        // A coarse source with data on the east half, a fine one with data on the north half at half weight
        const coarse = new Float32Array(N).fill(NaN);
        const fine = new Float32Array(N).fill(NaN);
        const weights = new Float32Array(N).fill(0.5);
        for (let y = 0; y < 256; y++) {
            for (let x = 0; x < 256; x++) {
                if (x >= 128) coarse[y * 256 + x] = -500;
                if (y < 128) fine[y * 256 + x] = -100;
            }
        }
        const drawn = new Uint8Array(N);
        const out = m.composeTile(
            base,
            [
                { heights: coarse, weights: null, index: 2 },
                { heights: fine, weights, index: 1 },
            ],
            undefined,
            drawn
        );
        const at = (x, y) => [out[y * 256 + x], drawn[y * 256 + x]];
        // A weight under half leaves the source drawn below it named
        const light = new Float32Array(N).fill(0.4);
        const drawn2 = new Uint8Array(N);
        m.composeTile(base, [{ heights: fine, weights: light, index: 1 }], undefined, drawn2);
        // The base without data under a source: the source alone
        const holed = new Float32Array(N).fill(NaN);
        const alone = m.composeTile(holed, [{ heights: fine, weights, index: 1 }]);
        return {
            sw: at(10, 200),
            se: at(200, 200),
            nw: at(10, 10),
            ne: at(200, 10),
            light: drawn2[10 * 256 + 10],
            alone: alone[10 * 256 + 10],
            baseKept: base[0],
        };
    });
    // Neither: the base; the coarse alone; the fine at half over the base, then over the coarse
    expect(r.sw).toEqual([-1000, 0]);
    expect(r.se).toEqual([-500, 2]);
    expect(r.nw).toEqual([-550, 1]);
    expect(r.ne).toEqual([-300, 1]);
    expect(r.light).toBe(0);
    expect(r.alone).toBe(-100);
    // The inputs untouched
    expect(r.baseKept).toBe(-1000);
});

test("a source's index: the tiles it has per level and those with blend weights, by y × 2^z + x", async ({ page }) => {
    const r = await page.evaluate(async () => {
        const m = await import('../../src/rendering/renderers/demMosaic.js');
        const index = m.sourceIndex({
            format: 'prism-tile-index/v1',
            zooms: { 10: [300 * 1024 + 520], 11: [600 * 2048 + 1040, 601 * 2048 + 1041] },
            weights: { 11: [601 * 2048 + 1041] },
        });
        return {
            levels: index.levels,
            has: [index.has(10, 520, 300), index.has(11, 1040, 600), index.has(11, 1041, 600), index.has(9, 260, 150)],
            weighted: [index.weighted(11, 1041, 601), index.weighted(11, 1040, 600)],
        };
    });
    expect(r.levels).toEqual([10, 11]);
    expect(r.has).toEqual([true, true, false, false]);
    expect(r.weighted).toEqual([true, false]);
});

test("the quadtree's grid past the base's last level: a source's tiles only, a leaf's data tile the finest there, no tile asked that does not exist, node numbers apart past level 12", async ({
    page,
}) => {
    const r = await page.evaluate(async (gebco) => {
        const q = await import('../../src/rendering/renderers/GlobeQuadtree.js');
        // A source with data in one level-9 tile's area at levels 10 and 11 (its west half at 11)
        const tiles = new Set(['10/520/300', '10/521/300', '11/1040/600', '11/1040/601']);
        const source = {
            id: 's',
            folder: 'src',
            minZoom: 10,
            maxZoom: 11,
            has: (z, x, y) => tiles.has(`${z}/${x}/${y}`),
        };
        const base = q.pyramidGrid(gebco, { maxZoom: 9 });
        const grid = q.pyramidGrid(gebco, { maxZoom: 11, baseMax: 9, sources: [source] });
        const level = (g, z) => [g.levels[z].tx0, g.levels[z].tx1, g.levels[z].ty0, g.levels[z].ty1];
        // Leaves at level 13 over the source's level-11 tile, its level-10-only part, and elsewhere
        const leaf = (z, x, y) => q.dataTile(grid, { z, x, y });
        const order = q.fetchOrder(grid, [
            { z: 13, x: 1040 * 4, y: 600 * 4 },
            { z: 13, x: 1042 * 4, y: 600 * 4 },
            { z: 13, x: 4000, y: 2000 },
        ]);
        return {
            meshMax: [base.meshMax, grid.meshMax, grid.baseMesh],
            bounds: [level(base, 9), level(grid, 9), level(grid, 11)],
            data: [leaf(13, 1040 * 4, 600 * 4), leaf(13, 1042 * 4, 600 * 4), leaf(13, 4000, 2000), leaf(9, 260, 150)],
            covering: [
                q.covering(grid, 11, 1040, 600).length,
                q.covering(grid, 12, 2080, 1200).length,
                q.covering(grid, 11, 1042, 600).length,
                q.covering(grid, 9, 260, 150).length,
            ],
            asked: order.filter((t) => t.z > 9).map((t) => `${t.z}/${t.x}/${t.y}`),
            keys: new Set([q.nodeKey(14, 4096, 0), q.nodeKey(14, 0, 1), q.nodeKey(13, 8191, 4095)]).size,
        };
    }, GEBCO);
    // Mesh levels three past the data's; past the base's last level (12) only over a source
    expect(r.meshMax).toEqual([12, 14, 12]);
    // Level 9's tiles the base's; level 11's the base's subdivided
    expect(r.bounds[1]).toEqual(r.bounds[0]);
    expect(r.bounds[2]).toEqual([0, 2047, 512, 1535]);
    // Over the level-11 tile: it; over its level-10-only part: the level-10 tile; elsewhere the base's level 9
    expect(r.data).toEqual([
        { D: 11, x: 1040, y: 600 },
        { D: 10, x: 521, y: 300 },
        { D: 9, x: 4000 >> 4, y: 2000 >> 4 },
        { D: 9, x: 260, y: 150 },
    ]);
    // A finer tile past the source's last level reads its level-11 ancestor; none where the source has nothing
    expect(r.covering).toEqual([1, 1, 0, 0]);
    // Only the source's own tiles asked past level 9
    expect(r.asked.every((k) => ['10/520/300', '10/521/300', '11/1040/600', '11/1040/601'].includes(k))).toBe(true);
    expect(r.asked).toContain('11/1040/600');
    expect(r.asked).toContain('10/521/300');
    // Distinct numbers where level-12 numbering ran out (x 4096 = the next row)
    expect(r.keys).toBe(3);
});
