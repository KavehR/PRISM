/**
 * The Quadtree laid flat on the plane (Kaveh 2026-11-20, "Quadtree on the plane too"; design "Globe Quadtree" phase 5,
 * src/rendering/renderers/GlobeQuadtree.js): the same nodes in the plane's frame, a point's longitude and latitude to
 * the data viewport's square then the mesh's scale, its height on the shared vertical rule. Chosen from the plane's
 * camera by the distance to each node's nearest point on the flat ground (8 samples a pixel), never coarser than the
 * plane's Auto floor (L5), nothing outside the data viewport, nothing off the frustum: straight down one level for a
 * framed view, tilted fine near and coarse far. Placed exactly: each data level's pixels counted in whole numbers from
 * the view's centre (within a thousandth of a screen pixel with the camera at its closest). Hover's ground from the ray's sea-level
 * hit, then the value drawn there. A pan keeps the last splits, a zoom or a jump chooses afresh. The material compiles
 * and draws the nodes flat where the data viewport's mapping puts them, cut at its box.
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

/**
 * In the page (window.Q): the module, GEBCO's grid, his 3-D view (60°, 1,420 × 859), the plane's data viewport as the
 * layers get it (ViewportManager.getSubRectDims: its aspect kept in the grid's square of 2), a view's selection
 */
async function SETUP(gebco) {
    const THREE = await import('three');
    const m = await import('../../src/rendering/renderers/GlobeQuadtree.js');
    const grid = m.pyramidGrid(gebco, { maxZoom: 9, alignment: { x: -1, y: -1 } });
    const W = 1420;
    const H = 859;
    const camera = (position, target, up = [0, 1, 0]) => {
        const c = new THREE.PerspectiveCamera(60, W / H, 0.005, 100);
        c.position.set(...position);
        c.up.set(...up);
        c.lookAt(new THREE.Vector3(...target));
        c.updateMatrixWorld(true);
        c.updateProjectionMatrix();
        return c;
    };
    const viewOf = (lonMin, lonMax, latMin, latMax) => {
        const lr = lonMax - lonMin;
        const la = latMax - latMin;
        const scaleX = lr / la > 1 ? 2 : (2 * lr) / la;
        return { lonMin, lonMax, latMin, latMax, scaleX, scaleZ: (scaleX * la) / lr };
    };
    const boxOf = (v) => ({ west: v.lonMin, east: v.lonMax, south: v.latMin, north: v.latMax });
    /** A node's nearest point on the flat ground, from the camera (the node's box laid as the view lays it) */
    const nearest = (place, cam, l) => {
        const nb = m.nodeBox(grid, l.z, l.x, l.y);
        const x0 = (nb.w - place.lon) * place.s;
        const x1 = (nb.e - place.lon) * place.s;
        const z0 = (place.lat - nb.n) * place.s;
        const z1 = (place.lat - nb.s) * place.s;
        const c = cam.position;
        const dx = Math.max(x0 - c.x, 0, c.x - x1);
        const dz = Math.max(z0 - c.z, 0, c.z - z1);
        return Math.hypot(dx, c.y - place.y0, dz);
    };
    /** The view's selection: its leaves by level, the leaf under the middle of the screen, each leaf's distance */
    const select = (v, cam, options = {}) => {
        const place = m.planePlace(v, 0);
        const view = m.planeView(cam, H, place);
        const box = boxOf(v);
        const { leaves, split } = m.selectNodes(grid, view, {
            box,
            relief: { rMin: 0, rMax: 0 },
            floor: 5,
            ...options,
        });
        const levels = {};
        for (const l of leaves) levels[l.z] = (levels[l.z] ?? 0) + 1;
        const mid = m.planeMiddleOf(view, box);
        const leaf = m.leafAt(grid, leaves, mid.lon, mid.lat);
        return { place, view, box, leaves, split, levels, middle: leaf?.z ?? null, mid };
    };
    window.Q = { THREE, m, grid, camera, viewOf, boxOf, nearest, select, H, gebco };
}

test('straight down: a framed sea at one level (8 samples a pixel); the world at the Auto floor L5, L4 and L5 without it; nothing outside the data viewport', async ({
    page,
}) => {
    const r = await page.evaluate(() => {
        const { m, grid, camera, viewOf, select, nearest, H } = window.Q;
        const strip = (s) => ({ levels: s.levels, middle: s.middle, nodes: s.leaves.length });
        // 0–40°E, 15–55°N straight down, the data viewport filling the view's height
        const sea = viewOf(0, 40, 15, 55);
        const down = camera([0, 1.75, 0], [0, 0, 0], [0, 0, -1]);
        const framed = select(sea, down);
        // Each leaf at the level its nearest point wants: a pixel there covers at least 8 of its samples, fewer than 8
        // of its parent's (no hysteresis: nothing split before)
        const pixelAt = (d) => (d * 2 * Math.tan((30 * Math.PI) / 180)) / H;
        const sample = (z) => (360 * framed.place.s) / (256 * 2 ** z);
        let rule = 0;
        for (const l of framed.leaves) {
            const d = nearest(framed.place, down, l);
            const parent = nearest(framed.place, down, { z: l.z - 1, x: l.x >> 1, y: l.y >> 1 });
            if (!(pixelAt(d) / sample(l.z) >= 8 && pixelAt(parent) / sample(l.z - 1) < 8)) rule++;
        }
        // Inside the data viewport's box, every one
        const outside = framed.leaves.filter((l) => {
            const nb = m.nodeBox(grid, l.z, l.x, l.y);
            return nb.e <= 0 || nb.w >= 40 || nb.n <= 15 || nb.s >= 55;
        }).length;
        // The boot's world view from the start camera
        const world = viewOf(-180, 180, -90, 90);
        const start = camera([2, 1.5, 2], [0, 0, 0]);
        return {
            framed: { ...strip(framed), rule, outside },
            world: strip(select(world, start)),
            unfloored: strip(select(world, start, { floor: 0 })),
        };
    });
    // 870 nodes of level 8 (his 1,420 × 859 view): 8 samples a pixel at each node's nearest point
    expect(r.framed.levels).toEqual({ 8: r.framed.nodes });
    expect(r.framed.middle).toBe(8);
    expect(r.framed.nodes).toBeGreaterThan(400);
    expect(r.framed.rule).toBe(0);
    expect(r.framed.outside).toBe(0);
    // The world: level 5 whole (512 tiles), as the plane's Auto draws it (AUTO_MIN_LEVEL, Kaveh 2026-11-13)
    expect(r.world).toEqual({ levels: { 5: 512 }, middle: 5, nodes: 512 });
    // The rule alone: level 4 far off (8.8 samples a pixel), level 5 near the camera
    expect(Object.keys(r.unfloored.levels).sort()).toEqual(['4', '5']);
});

test('tilted: fine near, coarse far, each leaf at the level its nearest point wants; off the frustum, nothing', async ({
    page,
}) => {
    const r = await page.evaluate(() => {
        const { camera, viewOf, select, nearest, H, m, grid } = window.Q;
        const sea = viewOf(0, 40, 15, 55);
        // Low over the data viewport's south, looking north across it
        const tilted = camera([0, 0.35, 1.2], [0, 0, -0.3]);
        const s = select(sea, tilted);
        const pixelAt = (d) => (d * 2 * Math.tan((30 * Math.PI) / 180)) / H;
        const sample = (z) => (360 * s.place.s) / (256 * 2 ** z);
        let rule = 0;
        const byLevel = {};
        for (const l of s.leaves) {
            const d = nearest(s.place, tilted, l);
            const parent = nearest(s.place, tilted, { z: l.z - 1, x: l.x >> 1, y: l.y >> 1 });
            // Not split: its pixel covers at least 8 of its samples (or it is the last mesh level); its parent split
            // (its own nearest point nearer: fewer than 8 of its samples a pixel), unless the floor split it
            const stays = pixelAt(d) / sample(l.z) >= 8 || l.z === grid.meshMax;
            const parentSplit = l.z - 1 < 5 || pixelAt(parent) / sample(l.z - 1) < 8;
            if (!stays || !parentSplit) rule++;
            (byLevel[l.z] ??= []).push(d);
        }
        // Nearer leaves finer: each level's nearest-point distances sit below the next coarser level's
        const median = (a) => a.sort((x, y) => x - y)[a.length >> 1];
        const medians = Object.fromEntries(Object.entries(byLevel).map(([z, ds]) => [z, median(ds)]));
        // Looking away from the data viewport's west half: none of it is drawn
        const east = camera([0.6, 0.3, 0.6], [1.2, 0, -0.6]);
        const e = select(sea, east);
        const west = e.leaves.filter((l) => m.nodeBox(grid, l.z, l.x, l.y).e <= 10).length;
        return { levels: s.levels, middle: s.middle, rule, medians, east: e.leaves.length, west };
    });
    // The design's tilted view: L10 under the camera, L9 in the middle, L8 to the far edge
    expect(Object.keys(r.levels).sort()).toEqual(['10', '8', '9']);
    expect(r.middle).toBe(9);
    expect(r.rule).toBe(0);
    expect(r.medians[10]).toBeLessThan(r.medians[9]);
    expect(r.medians[9]).toBeLessThan(r.medians[8]);
    expect(r.east).toBeGreaterThan(0);
    expect(r.west).toBe(0);
});

test("placed exactly: each data pixel's centre where the data viewport's mapping puts it; the shader's single precision within a thousandth of a screen pixel, the camera at its closest", async ({
    page,
}) => {
    const r = await page.evaluate(() => {
        const { m, grid, viewOf } = window.Q;
        const f = Math.fround;
        const out = {};
        // The boot's world from the start camera (3.2 units up), a sea from 1.75, and the smallest data viewport (8
        // cells: 4° by 2°, its centre off the grid) over the Alps with the camera at its near plane (0.005 units up)
        for (const [name, v, height, levels] of [
            ['world', viewOf(-180, 180, -90, 90), 3.2, [3, 4, 5, 6]],
            ['sea', viewOf(0, 40, 15, 55), 1.75, [5, 6, 7, 8, 9]],
            ['close', viewOf(8.137, 12.137, 45.071, 47.071), 0.005, [7, 8, 9]],
        ]) {
            const place = m.planePlace(v, 0);
            const origins = m.planeOrigins(grid, place);
            let exact = 0;
            let shader = 0;
            for (const D of levels) {
                const a = grid.levels[D].affine;
                // The data level's pixel at the view's centre and some around it
                const cx = Math.floor((place.lon - a[0]) / a[1]);
                const cy = Math.floor((place.lat - a[2]) / a[3]);
                for (const [dx, dy] of [
                    [0, 0],
                    [3, -2],
                    [-5, 7],
                    [40, -30],
                ]) {
                    const qx = cx + dx;
                    const qy = cy + dy;
                    const lon = a[0] + (qx + 0.5) * a[1];
                    const lat = a[2] + (qy + 0.5) * a[3];
                    const want = { x: (lon - place.lon) * place.s, y: (lat - place.lat) * place.s };
                    // A screen pixel at the point's distance (his 859 rows, 60°)
                    const pixel = (Math.hypot(want.x, want.y, height) * 2 * Math.tan(Math.PI / 6)) / 859;
                    const twin = m.planePixel(grid, place, origins, D, qx, qy);
                    exact = Math.max(exact, Math.abs(twin.x - want.x) / pixel, Math.abs(twin.y - want.y) / pixel);
                    // The shader's arithmetic in single precision: whole pixels from the centre's, then its fraction
                    const o = origins[D];
                    const sx = f(f(f(f(qx - o[0]) + 0.5) - f(o[2])) * f(f(a[1]) * f(place.s)));
                    const sy = f(f(f(f(qy - o[1]) + 0.5) - f(o[3])) * f(f(a[3]) * f(place.s)));
                    shader = Math.max(shader, Math.abs(sx - want.x) / pixel, Math.abs(sy - want.y) / pixel);
                }
            }
            out[name] = { exact, shader };
        }
        return out;
    });
    for (const name of ['world', 'sea', 'close']) {
        // The twin is the mapping; the shader's arithmetic within a thousandth of a screen pixel
        expect(r[name].exact, name).toBeLessThan(1e-6);
        expect(r[name].shader, name).toBeLessThan(1e-3);
    }
});

test("hover's ground from the ray's sea-level hit, then the value there: on the raised ground, its normal from the relief around", async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { THREE } = window.Q;
        const { planeSurfaceHit } = await import('../../src/app/Hover.js');
        const place = { lon: 20, lat: 35, s: 0.05, y0: 4e-8 };
        const relief = { y0: 4e-8, minZ: -11000, maxZ: 9000, up: 3.3333e-6, down: 3.3333e-6 };
        // A ray from above, slanting north-east
        const ray = new THREE.Ray(new THREE.Vector3(-0.2, 0.6, 0.3), new THREE.Vector3(0.3, -1, -0.2).normalize());
        const flat = planeSurfaceHit(ray, place, relief, () => 2000, 0.01);
        // Rising 100 m a degree to the east
        const slope = planeSurfaceHit(ray, place, relief, (lon) => 1000 + 100 * (lon - 20), 0.01);
        const onRay = (h) => {
            const t = (h.point.y - ray.origin.y) / ray.direction.y;
            return ray.at(t, new THREE.Vector3()).distanceTo(h.point);
        };
        const miss = planeSurfaceHit(ray, place, relief, () => NaN, 0.01);
        const up = planeSurfaceHit(
            new THREE.Ray(new THREE.Vector3(0, 0.5, 0), new THREE.Vector3(0, 1, 0)),
            place,
            relief,
            () => 0,
            0.01
        );
        return {
            flat: {
                y: flat.point.y,
                want: 4e-8 + 2000 * 3.3333e-6,
                lon: flat.lon,
                lonFromX: 20 + flat.point.x / 0.05,
                lat: flat.lat,
                latFromZ: 35 - flat.point.z / 0.05,
                normal: flat.normal.toArray().map((v) => +v.toFixed(9) + 0),
                onRay: onRay(flat),
            },
            slope: { value: slope.value, at: 1000 + 100 * (slope.lon - 20), normal: slope.normal.toArray() },
            miss,
            up,
        };
    });
    // Flat at 2,000 m: on the ray, at the plane's lift of 2,000 m, its longitude and latitude where X and Z put them
    expect(Math.abs(r.flat.y - r.flat.want)).toBeLessThan(1e-12);
    expect(r.flat.onRay).toBeLessThan(1e-9);
    expect(Math.abs(r.flat.lon - r.flat.lonFromX)).toBeLessThan(1e-9);
    expect(Math.abs(r.flat.lat - r.flat.latFromZ)).toBeLessThan(1e-9);
    expect(r.flat.normal).toEqual([0, 1, 0]);
    // A slope rising east: its value where it was found, its normal leaning west (−X), not north or south
    expect(Math.abs(r.slope.value - r.slope.at)).toBeLessThan(1e-6);
    expect(r.slope.normal[0]).toBeLessThan(0);
    expect(Math.abs(r.slope.normal[2])).toBeLessThan(1e-9);
    // No value, or a ray that never meets the ground: nothing
    expect(r.miss).toBeNull();
    expect(r.up).toBeNull();
});

test("the quadtree on the plane: laid in the plane's axes at sea level; a pan keeps the last splits, a zoom or a jump chooses afresh; the globe's frame afresh again", async ({
    page,
}) => {
    const r = await page.evaluate(async (gebco) => {
        const THREE = await import('three');
        const { DEMTileRenderer } = await import('../../src/rendering/renderers/DEMTileRenderer.js');
        const { GlobeQuadtree, planePlace, planeOrigins } =
            await import('../../src/rendering/renderers/GlobeQuadtree.js');
        const { camera, viewOf, boxOf } = window.Q;
        const dem = new DEMTileRenderer(new THREE.Scene(), { globePatch: true });
        dem.metadata = gebco;
        dem.maxZoom = 9;
        dem.alignmentOffset = { x: -1, y: -1 };
        dem._createAtlasMaterial();
        // An atlas of 6,656 slots holding the roots alone (drawn from then; nothing asked for: the quadtree not shown)
        dem._tileAtlas = { capacity: 6656, tileToLayer: new Map(), pin() {}, unpin() {} };
        // GEBCO's values (its metadata read: the renderer's settings), the atlas material still at its defaults (no
        // commit of the plane's window yet: the quadtree made at the start, the plane's default)
        Object.assign(dem.settings, { mean: -1898, stdDev: 2652, normMin: -10984, normMax: 8849 });
        const q = new GlobeQuadtree(dem);
        q.setFrame('plane');
        q.setActive(true);
        const roots = q.grid.levels[q.grid.root];
        for (let y = roots.ty0; y <= roots.ty1; y++) {
            for (let x = roots.tx0; x <= roots.tx1; x++) {
                dem._tileAtlas.tileToLayer.set(`${q.grid.folder}/${q.grid.root}/${x}/${y}`, y * 8 + x);
            }
        }
        // Flat (the relief's bounds out of the choice, as the model's)
        q.material.uniforms.rescaleYSurface.value = 0;
        q.material.uniforms.rescaleYDepth.value = 0;
        // Each selection: whether it started from the last splits (the hysteresis) or afresh
        const starts = [];
        const update = q.update.bind(q);
        q.update = (force) => {
            starts.push(q._split ? 'kept' : 'fresh');
            update(force);
        };
        const y0 = 4.166666666666667e-8;
        const sea = viewOf(0, 40, 15, 55);
        const place = (v) => planePlace(v, y0);
        q.setPlane(place(sea), boxOf(sea), { floor: 5 });
        q.setView(camera([0, 0.35, 1.2], [0, 0, -0.3]), 859);
        const u = q.material.uniforms;
        const origins = planeOrigins(q.grid, place(sea));
        const laid = {
            frame: q.frame,
            rotation: q.group.rotation.x,
            y: q.group.position.y,
            qtPlane: u.qtPlane.value,
            uGlobe: u.uGlobe.value,
            scale: u.qtPlaneScale.value,
            at9: u.qtPlaneAt.value[9].toArray(),
            want9: origins[9],
            box: { on: u.qtBoxOn.value, box: u.qtBox.value.toArray() },
            levels: { ...q.stats.levels },
            middle: q.stats.middle,
            norm: [u.mean.value, u.stdDev.value, u.normMin.value, u.normMax.value],
            atlasNorm: [dem._atlasMaterial.uniforms.normMin.value, dem._atlasMaterial.uniforms.normMax.value],
        };
        starts.length = 0;
        // A pan: the view's centre a tenth of a degree east (the data sliding under the camera)
        const panned = viewOf(0.1, 40.1, 15, 55);
        q.setPlane(place(panned), boxOf(panned), { floor: 5 });
        const pan = starts.slice();
        starts.length = 0;
        // A zoom: the view narrower, its scale another
        const zoomed = viewOf(10, 30, 25, 45);
        q.setPlane(place(zoomed), boxOf(zoomed), { floor: 5 });
        const zoom = starts.slice();
        starts.length = 0;
        // A jump: the same size, far away
        const jumpedTo = viewOf(100, 120, 0, 20);
        q.setPlane(place(jumpedTo), boxOf(jumpedTo), { floor: 5 });
        const jump = starts.slice();
        starts.length = 0;
        // levelAt on the plane: the level drawn at a point in the box, none outside it
        const inside = q.levelAt(110, 10);
        const outside = q.levelAt(60, 10);
        // Back on the globe: afresh, the sphere's frame
        q.setFrame('globe');
        const globe = {
            frame: q.frame,
            rotation: q.group.rotation.x,
            y: q.group.position.y,
            qtPlane: u.qtPlane.value,
            uGlobe: u.uGlobe.value,
            leaves: q.leaves.length,
            place: q.place,
            box: u.qtBoxOn.value,
        };
        q.setActive(false);
        return { laid, pan, zoom, jump, inside: !!inside, outside, globe };
    }, GEBCO);
    // Laid as the plane's mesh: its east +X, north −Z, up +Y, at the DEM's sea level
    expect(r.laid.frame).toBe('plane');
    expect(r.laid.rotation).toBeCloseTo(-Math.PI / 2, 12);
    expect(r.laid.y).toBeCloseTo(4.166666666666667e-8, 20);
    expect(r.laid.qtPlane).toBe(1);
    expect(r.laid.uGlobe).toBe(0);
    expect(r.laid.scale).toBeCloseTo(0.05, 12);
    r.laid.at9.forEach((v, i) => expect(v).toBeCloseTo(r.laid.want9[i], 5));
    expect(r.laid.box).toEqual({ on: 1, box: [0, 40, 15, 55] });
    expect(Object.keys(r.laid.levels).sort()).toEqual(['10', '8', '9']);
    expect(r.laid.middle).toEqual({ z: 9, data: 9 });
    // Its values' normalisation from the renderer's settings, whatever the atlas material holds yet
    expect(r.laid.norm).toEqual([-1898, 2652, -10984, 8849]);
    expect(r.laid.atlasNorm).toEqual([0, 0]);
    // A pan keeps the splits; a zoom and a jump start afresh
    expect(r.pan).toEqual(['kept']);
    expect(r.zoom).toEqual(['fresh']);
    expect(r.jump).toEqual(['fresh']);
    expect(r.inside).toBe(true);
    expect(r.outside).toBeNull();
    expect(r.globe).toEqual({
        frame: 'globe',
        rotation: 0,
        y: 0,
        qtPlane: 0,
        uGlobe: 1,
        leaves: 0,
        place: null,
        box: 0,
    });
});

test('the material draws the nodes laid flat where the data viewport puts them, cut at its box, beside the atlas material it shares its shading with', async ({
    page,
}) => {
    const r = await page.evaluate(async (gebco) => {
        const THREE = await import('three');
        const { DEMTileRenderer } = await import('../../src/rendering/renderers/DEMTileRenderer.js');
        const m = await import('../../src/rendering/renderers/GlobeQuadtree.js');
        const errors = [];
        const original = console.error;
        console.error = (...args) => {
            errors.push(args.map(String).join(' ').slice(0, 300));
            original.apply(console, args);
        };
        try {
            const size = 200;
            const canvas = document.createElement('canvas');
            canvas.width = canvas.height = size;
            const renderer = new THREE.WebGLRenderer({ canvas });
            const dem = new DEMTileRenderer(new THREE.Scene(), { globePatch: true });
            dem.metadata = gebco;
            dem.maxZoom = 9;
            dem.alignmentOffset = { x: -1, y: -1 };
            dem._createAtlasMaterial();
            const q = new m.GlobeQuadtree(dem);
            q.setFrame('plane');
            q._build();
            // The data viewport 0–90°E, 0–45°N (2 × 1 world units): its two level-3 tiles and one past its east edge
            // (90–135°E: cut by the box)
            const view = { lonMin: 0, lonMax: 90, latMin: 0, latMax: 45, scaleX: 2, scaleZ: 1 };
            const place = m.planePlace(view, 0);
            q._place = place;
            q._box = { west: 0, east: 90, south: 0, north: 45 };
            q._placeGroup();
            q._planeUniforms(q.material.uniforms);
            q._cutAt(q.material.uniforms.qtBox, q.material.uniforms.qtBoxOn, q._box);
            // Level 3's tiles are 45° square, row 3 from 45°N to the equator, column 4 from 0°E
            const leaves = [];
            for (const x of [4, 5, 6]) leaves.push({ z: 3, x, y: 3 });
            q.leaves = leaves;
            q._edges = m.neighbourLevels(q.grid, leaves);
            q._writeInstances();
            q.group.visible = true;
            const u = q.material.uniforms;
            u.rescaleYSurface.value = 0;
            u.rescaleYDepth.value = 0;
            u.shadingModel.value = 0;
            u.opacity.value = 1;
            const white = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
            white.needsUpdate = true;
            u.rampTexture.value = white;
            const scene = new THREE.Scene();
            scene.background = new THREE.Color(0, 0, 0);
            scene.add(q.group);
            // The atlas material it shares its shading with, compiled beside it (off the camera's view)
            const atlas = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), dem._atlasMaterial);
            atlas.position.set(50, 0, 50);
            scene.add(atlas);
            // From above, north up: a 2.5 × 2.5 square of the plane on 200 pixels
            const cam = new THREE.OrthographicCamera(-1.25, 1.25, 1.25, -1.25, 0.01, 10);
            cam.position.set(0, 5, 0);
            cam.up.set(0, 0, -1);
            cam.lookAt(0, 0, 0);
            cam.updateMatrixWorld(true);
            renderer.compile(scene, cam);
            renderer.render(scene, cam);
            const gl = renderer.getContext();
            const px = new Uint8Array(size * size * 4);
            gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, px);
            // The drawn pixels' columns and rows (rows from the top)
            let x0 = size;
            let x1 = -1;
            let y0 = size;
            let y1 = -1;
            for (let row = 0; row < size; row++) {
                for (let x = 0; x < size; x++) {
                    if (px[(row * size + x) * 4] < 128) continue;
                    const top = size - 1 - row;
                    x0 = Math.min(x0, x);
                    x1 = Math.max(x1, x);
                    y0 = Math.min(y0, top);
                    y1 = Math.max(y1, top);
                }
            }
            const programs = renderer.info.programs.map((p) => p.diagnostics?.runnable ?? true);
            renderer.dispose();
            return { box: { x0, x1, y0, y1 }, programs, errors };
        } finally {
            console.error = original;
        }
    }, GEBCO);
    expect(r.errors).toEqual([]);
    expect(r.programs.length).toBeGreaterThanOrEqual(2);
    expect(r.programs.every(Boolean)).toBe(true);
    // The data viewport's 2 × 1 units, centred: columns 20 to 179, rows 60 to 139 of 200 (±1, its edges' pixels)
    expect(Math.abs(r.box.x0 - 20)).toBeLessThanOrEqual(1);
    expect(Math.abs(r.box.x1 - 179)).toBeLessThanOrEqual(1);
    expect(Math.abs(r.box.y0 - 60)).toBeLessThanOrEqual(1);
    expect(Math.abs(r.box.y1 - 139)).toBeLessThanOrEqual(1);
});
