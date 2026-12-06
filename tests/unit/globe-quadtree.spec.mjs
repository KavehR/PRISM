/**
 * The globe's quadtree (Kaveh 2026-11-20, "Full quadtree"; Acceleration Structure "Quadtree", design "Globe Quadtree";
 * src/rendering/renderers/GlobeQuadtree.js): nodes are GEBCO's own tiles from the 32 of level 3, each split while a
 * screen pixel at its point nearest the camera covers fewer than 8 of its samples. The views of the design's model of
 * his screen (a 60° field of view, a 1,450 × 859 3-D view) give his three pictures' levels in the middle (L7, L8, L9
 * data) and the switch's view its L7 baseline; backing away the middle steps down to L6, L5, L4, L3 where his
 * 2026-11-19 rule put them. Edges toward a coarser node are stitched (each node knows how much coarser the node across
 * each edge and at each corner is, across 180° too, none past a pole); heights come through a page table (per data
 * level a band of tiles, a tile's slot else its nearest parent's); the loader asks for the roots first, each tile's
 * ancestors four and two levels up before it, no tile twice, six at a time, a tile no longer wanted not at all. The
 * shaders compile in WebGL 2.
 *
 * Phase 2, "Use": the level drawn at a point (levelAt: its leaf's, a pick held there, a tile not in yet its nearest
 * parent's; none outside the box); a level picked in Data Resolution is the last level drawn, the mesh three past it,
 * and is held round the middle of the screen in a box of its tiles, as wide as the atlas has room for.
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
    await page.evaluate(SETUP, GEBCO);
});

/** In the page (window.Q): the module, GEBCO's grid, the design's camera (60°, 1,450 × 859), a view's selection */
async function SETUP(gebco) {
    const THREE = await import('three');
    const m = await import('../../src/rendering/renderers/GlobeQuadtree.js');
    const grid = m.pyramidGrid(gebco, { maxZoom: 9, alignment: { x: -1, y: -1 } });
    const DEG = Math.PI / 180;
    const sph = (lon, lat, r = 1) =>
        new THREE.Vector3(
            r * Math.cos(lat * DEG) * Math.sin(lon * DEG),
            r * Math.sin(lat * DEG),
            r * Math.cos(lat * DEG) * Math.cos(lon * DEG)
        );
    const at = (lon, lat, km) => sph(lon, lat, 1 + km / 6371);
    const camera = (position, target) => {
        const c = new THREE.PerspectiveCamera(60, 1450 / 859, 0.0001, 100);
        c.position.copy(position);
        if (Math.abs(target.clone().sub(position).normalize().y) > 0.999) c.up.set(0, 0, -1);
        c.lookAt(target);
        c.updateMatrixWorld(true);
        c.updateProjectionMatrix();
        return c;
    };
    /** Nodes by level, the leaf at the middle of the screen, its data level, the distinct data tiles */
    const select = (cam) => {
        const view = m.cameraView(cam, 859);
        const { leaves } = m.selectNodes(grid, view);
        const levels = {};
        for (const l of leaves) levels[l.z] = (levels[l.z] ?? 0) + 1;
        const mid = m.middleOf(view);
        const leaf = m.leafAt(
            grid,
            leaves,
            Math.atan2(mid.x, mid.z) / DEG,
            Math.asin(Math.max(-1, Math.min(1, mid.y))) / DEG
        );
        const data = new Set(leaves.map((l) => JSON.stringify(m.dataTile(grid, l))));
        return { nodes: leaves.length, levels, middle: leaf?.z ?? null, data: data.size, leaves };
    };
    window.Q = { THREE, m, grid, sph, at, camera, select, gebco };
}

test("his three pictures and the switch's view: L7, L8, L9 data in the middle (8 samples a pixel), as the design's model", async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { THREE, at, sph, camera, select } = window.Q;
        const strip = (s) => {
            const out = { ...s };
            delete out.leaves;
            return out;
        };
        return {
            // The Front pose: on the Z axis at the grid's level, as far as the start camera
            front: strip(select(camera(new THREE.Vector3(0, 0, Math.hypot(2, 1.5, 2)), new THREE.Vector3()))),
            // (1) 7,700 km over 20°E 30°N, the whole globe in view, a pole on screen
            one: strip(select(camera(at(20, 30, 7700), new THREE.Vector3()))),
            // (2) 4,000 km over 20°E 12°N, tilted to 20°E 36°N, the horizon in view
            two: strip(select(camera(at(20, 12, 4000), sph(20, 36)))),
            // (3) 1,350 km over 19°E 33°N, straight down
            three: strip(select(camera(at(19, 33, 1350), sph(19, 33)))),
        };
    });
    // The design's model: 764 nodes (L6 556, L7 208)
    expect(r.front.middle).toBe(7);
    expect(Object.keys(r.front.levels).sort()).toEqual(['6', '7']);
    expect(r.front.levels[7]).toBeGreaterThan(180);
    expect(r.front.levels[7]).toBeLessThan(240);
    expect(r.front.nodes).toBeGreaterThan(690);
    expect(r.front.nodes).toBeLessThan(850);
    // 2,408, every one L7
    expect(r.one.middle).toBe(7);
    expect(Object.keys(r.one.levels)).toEqual(['7']);
    expect(r.one.nodes).toBeGreaterThan(2150);
    expect(r.one.nodes).toBeLessThan(2700);
    // 2,105: L8 near (1,894), L7 towards the horizon (211)
    expect(r.two.middle).toBe(8);
    expect(Object.keys(r.two.levels).sort()).toEqual(['7', '8']);
    expect(r.two.levels[8]).toBeGreaterThan(1700);
    expect(r.two.levels[7]).toBeGreaterThan(150);
    expect(r.two.levels[7]).toBeLessThan(300);
    // 3,134: the mesh at L10 (2,713) and L9 (421), reading 1,117 L9 tiles
    expect(r.three.middle).toBe(10);
    expect(Object.keys(r.three.levels).sort()).toEqual(['10', '9']);
    expect(r.three.nodes).toBeGreaterThan(2800);
    expect(r.three.nodes).toBeLessThan(3500);
    expect(r.three.data).toBeGreaterThan(1000);
    expect(r.three.data).toBeLessThan(1300);
});

test("backing away over 20°E 30°N, the middle's level steps down where his 2026-11-19 rule put it; close up the mesh goes on past L9", async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { THREE, at, sph, camera, select } = window.Q;
        const out = {};
        for (const km of [300, 1000, 2000, 4000, 7700, 14026, 17000, 30000, 80000, 200000]) {
            const target = km > 9000 ? new THREE.Vector3() : sph(20, 30);
            const s = select(camera(at(20, 30, km), target));
            out[km] = { middle: s.middle, nodes: s.nodes };
        }
        return out;
    });
    const middle = Object.fromEntries(Object.entries(r).map(([km, s]) => [km, s.middle]));
    // Mesh levels past GEBCO's L9 read its L9 tiles: 300 km L12 (one segment a sample), 1,000 km L10
    expect(middle).toEqual({
        300: 12,
        1000: 10,
        2000: 9,
        4000: 8,
        7700: 7,
        14026: 7,
        17000: 6,
        30000: 5,
        80000: 4,
        200000: 3,
    });
    // The far ones: the design's 822, 242, 75, 23 nodes
    expect(r[17000].nodes).toBeGreaterThan(780);
    expect(r[17000].nodes).toBeLessThan(870);
    expect(r[200000].nodes).toBe(23);
});

test("the roots: level 3's 32 tiles (rows 2 to 5 of GEBCO's square mosaic), asked for before anything else", async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { at, sph, camera, select, m, grid } = window.Q;
        const root = grid.levels[grid.root];
        const s = select(camera(at(10, 46, 1000), sph(10, 46)));
        const order = m.fetchOrder(grid, s.leaves);
        return {
            root: grid.root,
            box: [root.tx0, root.tx1, root.ty0, root.ty1],
            first: order.slice(0, 32).every((t) => t.z === 3),
            after: order[32]?.z,
            meshMax: grid.meshMax,
            poles: [grid.poleNorth, grid.poleSouth],
        };
    });
    expect(r).toEqual({ root: 3, box: [0, 7, 2, 5], first: true, after: 5, meshMax: 12, poles: [true, true] });
});

test('neighbour levels: across 180°, none past a pole, a corner as the coarsest node meeting there', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { m, grid } = window.Q;
        const of = (leaves) => {
            const out = m.neighbourLevels(grid, leaves);
            return leaves.map((l, i) => Array.from(out.slice(i * 8, i * 8 + 8)));
        };
        return {
            // L4 column 15 (179°E edge) beside L3 column 0 across 180° (it holds L4 columns 0 and 1, rows 6, 7)
            across: of([
                { z: 4, x: 15, y: 6 },
                { z: 3, x: 0, y: 3 },
            ]),
            // L4's first data row (row 4: its north edge on the North Pole) and last (row 11: the South Pole)
            poles: of([
                { z: 4, x: 5, y: 4 },
                { z: 4, x: 5, y: 11 },
            ]),
            // L5 (2, 10) with neighbours of its level west and north, and an L4 diagonally north-west of it only
            corner: of([
                { z: 5, x: 2, y: 10 },
                { z: 5, x: 1, y: 10 },
                { z: 5, x: 2, y: 9 },
                { z: 4, x: 0, y: 4 },
            ]),
        };
    });
    // [west, east, north, south, north-west, north-east, south-west, south-east]
    expect(r.across[0]).toEqual([0, 1, 0, 0, 0, 1, 0, 1]);
    // The coarse one: finer across its west edge (no change there)
    expect(r.across[1][0]).toBe(0);
    expect(r.poles[0][2]).toBe(0);
    expect(r.poles[1][3]).toBe(0);
    expect(r.corner[0]).toEqual([0, 0, 0, 0, 1, 0, 0, 0]);
});

test("the page table: a band per data level (across 180° the shortest way), a tile's slot, else its nearest parent's", async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { m, grid } = window.Q;
        // Four L5 leaves across 180° (columns 30, 31 | 0, 1), row 10; the atlas holds one of them, an L4
        // parent of another, a root
        const leaves = [30, 31, 0, 1].map((x) => ({ z: 5, x, y: 10 }));
        const held = new Map([
            ['5/31/10', 7],
            ['4/0/5', 3],
            ['3/0/2', 1],
        ]);
        const table = m.pageTable(grid, leaves, (z, x, y) => held.get(`${z}/${x}/${y}`) ?? -1);
        return {
            bands: Object.fromEntries(table.bands),
            total: table.total,
            own: m.pageSlot(grid, table, 5, 31, 10),
            parent: m.pageSlot(grid, table, 5, 0, 10),
            // Column 2 (around a leaf): its L4 parent (4/1/5) none, its root (3/0/2) held
            root: m.pageSlot(grid, table, 5, 2, 10),
            none: m.pageSlot(grid, table, 5, 30, 10),
        };
    });
    // Level 5: the leaves' columns and one around (29 to 2 across 180°), rows 9 to 11; the roots' level whole
    expect(r.bands).toEqual({ 3: { x0: 0, y0: 2, w: 8, h: 4 }, 5: { x0: 29, y0: 9, w: 6, h: 3 } });
    expect(r.total).toBe(32 + 18);
    expect(r.own).toEqual({ slot: 7, up: 0 });
    expect(r.parent).toEqual({ slot: 3, up: 1 });
    expect(r.root).toEqual({ slot: 1, up: 2 });
    expect(r.none).toEqual({ slot: -1, up: 0 });
});

test('the loader: the roots, then each tile after its ancestors four and two levels up, from the middle out; six at a time, never a tile twice, a tile no longer wanted not asked for', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { m, grid, at, sph, camera, select, gebco } = window.Q;
        // The order (3): L9 tiles, their ancestors at L5 and L7 first
        const s = select(camera(at(19, 33, 1350), sph(19, 33)));
        const order = m.fetchOrder(grid, s.leaves);
        const index = new Map(order.map((t, i) => [`${t.z}/${t.x}/${t.y}`, i]));
        let ancestorsFirst = true;
        for (const [i, t] of order.entries()) {
            for (const up of [2, 4]) {
                if (t.z - up < 3 || t.z < 7) continue;
                const a = index.get(`${t.z - up}/${t.x >> up}/${t.y >> up}`);
                if (a === undefined || a > i) ancestorsFirst = false;
            }
        }
        const unique = new Set(order.map((t) => `${t.z}/${t.x}/${t.y}`)).size === order.length;
        // The pump on a stand-in renderer: what it asks for, how many at once
        const asked = [];
        let inFlight = 0;
        let most = 0;
        const cache = new Map();
        const dem = {
            metadata: gebco,
            maxZoom: 9,
            options: { folder: 'gebco' },
            _failedTiles: new Set(),
            tileCache: { peek: (k) => cache.get(k), get: (k) => cache.get(k) },
            _tileUrl: (z, x, y) => `gebco/${z}/${x}/${y}.bin`,
            async _fetchIntoCache(tiles) {
                inFlight++;
                most = Math.max(most, inFlight);
                for (const t of tiles) asked.push(t.key);
                await new Promise((done) => setTimeout(done, 5));
                for (const t of tiles) cache.set(t.key, { floatData: new Float32Array(1) });
                inFlight--;
            },
        };
        const q = new m.GlobeQuadtree(dem);
        // Its tiles under the stand-in's folder (the cache's and the atlas's keys: folder/z/x/y)
        q.grid = m.pyramidGrid(gebco, { maxZoom: 9, alignment: { x: -1, y: -1 }, folder: 'gebco' });
        q._active = true;
        q._shown = true;
        const first = order.slice(0, 40);
        q._wanted = first;
        q._pump();
        // A new selection while the first tiles are in flight: the rest of the old list never asked for
        await new Promise((done) => setTimeout(done, 12));
        const later = order.slice(200, 220);
        q._wanted = later;
        q._cursor = 0;
        q._pump();
        const t0 = performance.now();
        while ((q._inFlight > 0 || q._cursor < q._wanted.length) && performance.now() - t0 < 5000) {
            await new Promise((done) => setTimeout(done, 10));
        }
        const key = (t) => `gebco/${t.z}/${t.x}/${t.y}`;
        q._active = false;
        return {
            ancestorsFirst,
            unique,
            rootsFirst: order.slice(0, 32).every((t) => t.z === 3),
            most,
            twice: asked.length - new Set(asked).size,
            firstAsked: asked.slice(0, 6),
            firstWanted: first.slice(0, 6).map(key),
            laterAll: later.every((t) => asked.includes(key(t))),
            oldLeft: first.slice(30).filter((t) => asked.includes(key(t))).length,
        };
    });
    expect(r).toMatchObject({ ancestorsFirst: true, unique: true, rootsFirst: true, twice: 0, laterAll: true });
    expect(r.most).toBeLessThanOrEqual(6);
    expect(r.firstAsked).toEqual(r.firstWanted);
    // Only what was asked before the new selection (six at once, a few rounds) came from the old list
    expect(r.oldLeft).toBe(0);
});

test('levelAt: the level drawn at a point, its leaf found from its root; a tile not in yet, its nearest parent; nothing outside the box', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { m, grid, at, sph, camera, gebco } = window.Q;
        // (3): 1,350 km straight down over 19°E 33°N, the data viewport box 15°E to 23°E, 29°N to 37°N
        const view = m.cameraView(camera(at(19, 33, 1350), sph(19, 33)), 859);
        const box = { west: 15, east: 23, south: 29, north: 37 };
        const chosen = m.selectNodes(grid, view, { box });
        const leaves = new Set(chosen.leaves.map((l) => m.nodeKey(l.z, l.x, l.y)));
        // The L9 tile under the middle not in the atlas yet: its L7 parent is
        const middle = m.tileAt(grid, 9, 19, 33);
        const slotFor = (z, x, y) => (z === 9 && x === middle.x && y === middle.y ? -1 : z <= 7 || z === 9 ? 1 : -1);
        const table = m.pageTable(grid, chosen.leaves, slotFor);
        const drawn = { split: chosen.split, leaves, cap: 9, held: null, table };
        const all = { ...drawn, table: m.pageTable(grid, chosen.leaves, () => 1) };
        // A point in the middle's L9 tile, one in its neighbour's, one outside the box
        const a = m.levelAffine(gebco, 9);
        const lonOf = (x) => a[0] + (x * 256 + 128) * a[1];
        const latOf = (y) => a[2] + (y * 256 + 128) * a[3];
        // The leaf found by the walk is the one leafAt finds by scanning
        const scanned = m.leafAt(grid, chosen.leaves, 19.3, 33.2);
        return {
            middle: m.drawnLevelAt(grid, all, lonOf(middle.x), latOf(middle.y)),
            parent: m.drawnLevelAt(grid, drawn, lonOf(middle.x), latOf(middle.y)),
            neighbour: m.drawnLevelAt(grid, drawn, lonOf(middle.x + 1), latOf(middle.y)),
            walked: m.drawnLevelAt(grid, all, 19.3, 33.2)?.z,
            scanned: scanned?.z,
            outside: m.drawnLevelAt(grid, all, 25, 33),
            behind: m.drawnLevelAt(grid, all, -150, 0),
        };
    });
    // The middle's mesh at L10 reads L9 (design: (3) "L9 (its mesh at L10)")
    expect(r.middle).toEqual({ level: 9, data: 9, z: 10 });
    expect(r.parent).toEqual({ level: 7, data: 9, z: 10 });
    expect(r.neighbour.level).toBe(9);
    expect(r.walked).toBe(r.scanned);
    expect(r.outside).toBeNull();
    expect(r.behind).toBeNull();
});

test('a picked level: the last level drawn, the mesh three past it; held round the middle in a box as wide as the room allows', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { THREE, m, grid, at, sph, camera } = window.Q;
        const out = {
            levels: [null, 9, 4, 1].map((pick) => m.meshLevels(grid, pick)),
        };
        // (3) with level 4 picked: no node past L7, no tile past L4
        const close = m.cameraView(camera(at(19, 33, 1350), sph(19, 33)), 859);
        const four = m.selectNodes(grid, close, { meshMax: 7 });
        const order = m.fetchOrder(grid, four.leaves, null, { cap: 4 });
        out.four = {
            mesh: Math.max(...four.leaves.map((l) => l.z)),
            tiles: Math.max(...order.map((t) => t.z)),
        };
        // The switch's view with level 9 picked: its L6 and L7 nodes read it in a box round the middle's tile
        const front = m.cameraView(camera(new THREE.Vector3(0, 0, Math.hypot(2, 1.5, 2)), new THREE.Vector3()), 859);
        const { leaves } = m.selectNodes(grid, front);
        const base = m.fetchOrder(grid, leaves, null, { cap: 9 });
        const centre = m.tileAt(grid, 9, 0, 0);
        const boxes = [100, 1000, 3000].map((room) => {
            const held = m.heldBox(grid, leaves, 9, centre, room);
            const order = m.fetchOrder(grid, leaves, null, { cap: 9, held });
            return {
                room,
                cost: m.heldCost(grid, leaves, held),
                side: held.w,
                rows: held.h,
                holdsMiddle:
                    held.y0 <= centre.y &&
                    centre.y < held.y0 + held.h &&
                    (((centre.x - held.x0) % 512) + 512) % 512 < held.w,
                added: order.length - base.length,
                nineFirst: order.findIndex((t) => t.z === 9),
            };
        });
        const held = m.heldBox(grid, leaves, 9, centre, 3000);
        const plan = { cap: 9, held };
        const leafOf = (lon, lat) => m.leafAt(grid, leaves, lon, lat);
        // The middle reads the pick; towards the limb, past the box, its own level
        out.data = {
            middle: m.pointData(grid, leafOf(0, 0), 0, 0, plan),
            limb: m.pointData(grid, leafOf(60, 0), 60, 0, plan),
        };
        // The page table names the box's tiles and one around (normals read a pixel past them)
        const bands = m.pageBands(grid, leaves, plan).bands;
        out.band = { box: [held.x0, held.y0, held.w, held.h], band: bands.get(9) };
        // No room, or no node coarser than the pick: no box
        out.none = {
            room: m.heldBox(grid, leaves, 9, centre, 0),
            fine: m.heldBox(grid, leaves, 6, m.tileAt(grid, 6, 0, 0), 3000),
        };
        out.boxes = boxes;
        return out;
    });
    expect(r.levels).toEqual([
        { cap: 9, meshMax: 12 },
        { cap: 9, meshMax: 12 },
        { cap: 4, meshMax: 7 },
        { cap: 1, meshMax: 4 },
    ]);
    expect(r.four).toEqual({ mesh: 7, tiles: 4 });
    for (const b of r.boxes) {
        // Within the room it was given, the middle in it, square (away from the poles)
        expect(b.cost, `room ${b.room}`).toBeLessThanOrEqual(b.room);
        expect(b.holdsMiddle).toBe(true);
        expect(b.side).toBe(b.rows);
        // Its tiles and their ancestors: what the room estimated, give or take the ones its nodes held already
        expect(b.added).toBeLessThanOrEqual(b.room * 1.1);
        expect(b.nineFirst).toBeGreaterThan(32);
    }
    // A wider room, a wider box
    expect(r.boxes[0].side).toBeLessThan(r.boxes[1].side);
    expect(r.boxes[1].side).toBeLessThan(r.boxes[2].side);
    expect(r.data).toEqual({ middle: 9, limb: 6 });
    const [x0, y0, w, h] = r.band.box;
    expect(r.band.band).toMatchObject({ x0: (x0 - 1 + 512) % 512, y0: y0 - 1, w: w + 2, h: h + 2 });
    expect(r.none).toEqual({ room: null, fine: null });
});

test("a page whose globe never rests (its engine's chooseEveryMs): nodes chosen at most that often, the last view's at the end; a forced choice at once", async ({
    page,
}) => {
    const r = await page.evaluate(async (gebco) => {
        const THREE = await import('three');
        const { DEMTileRenderer } = await import('../../src/rendering/renderers/DEMTileRenderer.js');
        const { GlobeQuadtree } = await import('../../src/rendering/renderers/GlobeQuadtree.js');
        const { camera, sph } = window.Q;
        const dem = new DEMTileRenderer(new THREE.Scene(), { globePatch: true });
        dem.metadata = gebco;
        dem.maxZoom = 9;
        dem.alignmentOffset = { x: -1, y: -1 };
        dem._createAtlasMaterial();
        dem._tileAtlas = { capacity: 2000, tileToLayer: new Map(), pin() {}, unpin() {} };
        // The website's globe (programs/web-globe): its engine lets its quadtrees choose 4 times a second
        dem._engine = { chooseEveryMs: 250 };
        const q = new GlobeQuadtree(dem);
        q.setActive(true);
        const nodes = () => q.leaves.map((l) => `${l.z}/${l.x}/${l.y}`).join(' ');
        const front = (lon) => camera(sph(lon, 0, Math.hypot(2, 1.5, 2)), new THREE.Vector3());
        q.setView(front(0), 859);
        const first = nodes();
        // Turned at once: the nodes of before still
        q.setView(front(25), 859);
        const soon = nodes();
        // The interval over: the last view's nodes
        await new Promise((done) => setTimeout(done, 400));
        const later = nodes();
        q.setView(front(50), 859);
        const held = nodes();
        // Forced (a new box, the relief changed): at once
        q.update(true);
        const forced = nodes();
        q.setActive(false);
        return { first, soon, later, held, forced };
    }, GEBCO);
    expect(r.first.length).toBeGreaterThan(0);
    expect(r.soon).toBe(r.first);
    expect(r.later).not.toBe(r.first);
    expect(r.held).toBe(r.later);
    expect(r.forced).not.toBe(r.later);
});

test('the held pick in the quadtree: its tiles and ancestors within three quarters of the atlas, kept while the middle stays in it', async ({
    page,
}) => {
    const r = await page.evaluate(async (gebco) => {
        const THREE = await import('three');
        const { DEMTileRenderer } = await import('../../src/rendering/renderers/DEMTileRenderer.js');
        const { GlobeQuadtree, ATLAS_SHARE } = await import('../../src/rendering/renderers/GlobeQuadtree.js');
        const { camera, sph } = window.Q;
        const dem = new DEMTileRenderer(new THREE.Scene(), { globePatch: true });
        dem.metadata = gebco;
        dem.maxZoom = 9;
        dem.alignmentOffset = { x: -1, y: -1 };
        dem._createAtlasMaterial();
        // An atlas of 2,000 slots, nothing in it (no tile asked for: the quadtree not shown)
        dem._tileAtlas = { capacity: 2000, tileToLayer: new Map(), pin() {}, unpin() {} };
        const q = new GlobeQuadtree(dem);
        q.setActive(true);
        const front = (lon) => camera(sph(lon, 0, Math.hypot(2, 1.5, 2)), new THREE.Vector3());
        q.setView(front(0), 859);
        const auto = { held: q.stats.held, middle: q.stats.middle, data: q.stats.data, wanted: q._wanted.length };
        dem._userZoom = 9;
        q.update(true);
        const picked = {
            held: q.stats.held,
            middle: q.stats.middle,
            data: q.stats.data,
            wanted: q._wanted.length,
            limit: ATLAS_SHARE * 2000,
        };
        // A nudge (the middle a tile over): the same box; far over: a new one round the new middle
        q.setView(front(0.8), 859);
        const nudged = q.stats.held;
        q.setView(front(25), 859);
        const moved = q.stats.held;
        q.setActive(false);
        return { auto, picked, nudged, moved };
    }, GEBCO);
    expect(r.auto.held).toBeNull();
    expect(r.auto.middle).toEqual({ z: 7, data: 7 });
    expect(r.auto.data).toEqual({ min: 6, max: 7 });
    expect(r.picked.held.level).toBe(9);
    expect(r.picked.middle).toEqual({ z: 7, data: 9 });
    expect(r.picked.data).toEqual({ min: 6, max: 9 });
    expect(r.picked.wanted).toBeLessThanOrEqual(r.picked.limit);
    expect(r.picked.wanted).toBeGreaterThan(r.auto.wanted);
    expect(r.nudged).toEqual(r.picked.held);
    expect(r.moved).not.toEqual(r.picked.held);
});

test('the quadtree material compiles in WebGL 2 beside the atlas material it shares its shading with', async ({
    page,
}) => {
    const r = await page.evaluate(async (gebco) => {
        const THREE = await import('three');
        const { DEMTileRenderer } = await import('../../src/rendering/renderers/DEMTileRenderer.js');
        const { GlobeQuadtree } = await import('../../src/rendering/renderers/GlobeQuadtree.js');
        const errors = [];
        const original = console.error;
        console.error = (...args) => {
            errors.push(args.map(String).join(' ').slice(0, 300));
            original.apply(console, args);
        };
        try {
            const canvas = document.createElement('canvas');
            canvas.width = canvas.height = 64;
            const renderer = new THREE.WebGLRenderer({ canvas });
            const dem = new DEMTileRenderer(new THREE.Scene(), { globePatch: true });
            dem.metadata = gebco;
            dem.maxZoom = 9;
            dem.alignmentOffset = { x: -1, y: -1 };
            dem._createAtlasMaterial();
            const q = new GlobeQuadtree(dem);
            q._build();
            const mesh = q._batch(0);
            const scene = new THREE.Scene();
            scene.add(q.group);
            scene.add(new THREE.Mesh(new THREE.PlaneGeometry(1, 1), dem._atlasMaterial));
            const camera = new THREE.PerspectiveCamera(60, 1, 0.01, 10);
            camera.position.set(0, 0, 3);
            renderer.compile(scene, camera);
            mesh.geometry.instanceCount = 1;
            renderer.render(scene, camera);
            const programs = renderer.info.programs.map((p) => p.diagnostics?.runnable ?? true);
            renderer.dispose();
            return { webgl2: renderer.capabilities.isWebGL2 !== false, programs, errors };
        } finally {
            console.error = original;
        }
    }, GEBCO);
    expect(r.errors).toEqual([]);
    expect(r.programs.length).toBeGreaterThanOrEqual(2);
    expect(r.programs.every(Boolean)).toBe(true);
});
