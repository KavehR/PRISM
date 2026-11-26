/**
 * The globe's Quadtree, phase 4 "Speed, limits, default" (Kaveh 2026-11-21; design "Globe Quadtree";
 * src/rendering/renderers/GlobeQuadtree.js). A camera move costs one selection, cut where it cost frames: a node
 * splits exactly where the level its nearest point wants passes its own (no logarithm a node, trigonometry only off its
 * longitudes; checked against the formula before), the neighbours' walk stops at the first node split (the same
 * levels), the middle's leaf is walked to (the one leafAt scans for). The atlas's share (and the nodes' limit, which a
 * 4K screen reaches) lowers the samples a pixel by as little as fits and lets them up where they fit again, one
 * selection a move while it holds. The quadtree's nodes alone (the camera moving) reach the drape ('nodes'), not the
 * layers placed on the ground: they hear 'tiles' once the commits rest, with the camera still new heights at least
 * every second (src/layers/DemLayer.js). At rest the nodes are chosen afresh (REST_MS: the hysteresis damps flicker
 * while the camera moves, and kept the splits of the closer poses a flight passed through).
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { importsFor } from '../../tools/import-map.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__globe-quadtree-speed-harness.html`;
const IMPORTS = importsFor('../../');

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
    await page.route(HARNESS_URL, (route) =>
        route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html><meta charset="utf-8"><script type="importmap">${JSON.stringify({ imports: IMPORTS })}</script>`,
        })
    );
    await page.goto(HARNESS_URL);
    await page.evaluate(SETUP, GEBCO);
});

/** In the page (window.Q): the module, GEBCO's grid, cameras of his screen (60°, 1,450 × 859) */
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
    /** An orthographic camera facing the centre (one level for every node) */
    const ortho = (position) => {
        const c = new THREE.OrthographicCamera((-1.5 * 1450) / 859, (1.5 * 1450) / 859, 1.5, -1.5, 0.01, 100);
        c.position.copy(position);
        c.lookAt(new THREE.Vector3());
        c.updateMatrixWorld(true);
        c.updateProjectionMatrix();
        return c;
    };
    /**
     * Cameras over the views of the design and its edges: his pictures, the Alps tilted, 180°, both poles, far out,
     * orthographic
     */
    const cameras = () => [
        camera(sph(0, 0, Math.hypot(2, 1.5, 2)), new THREE.Vector3()),
        camera(at(20, 30, 7700), new THREE.Vector3()),
        camera(at(20, 12, 4000), sph(20, 36)),
        camera(at(19, 33, 1350), sph(19, 33)),
        camera(at(10, 46, 3000), sph(10, 46)),
        camera(at(10, 44, 250), sph(10, 48)),
        camera(at(179.7, 52, 1500), sph(-178, 55)),
        camera(at(0, 89.5, 2500), sph(60, 75)),
        camera(at(-120, -86, 900), sph(-120, -89)),
        camera(at(140, -20, 30000), new THREE.Vector3()),
        ortho(sph(30, 20, 3)),
    ];
    window.Q = { THREE, m, grid, sph, at, camera, cameras, DEG };
}

test('a node splits exactly where the level its nearest point wants passes its own: the formula before phase 4, the point within its relief (Kaveh 2026-11-26, "To the drawn relief"), with the hysteresis', async ({
    page,
}) => {
    const r = await page.evaluate(() => {
        const { m, grid, cameras, DEG } = window.Q;
        const H = 0.15;
        const wrapLon = (lon) => ((((lon + 180) % 360) + 360) % 360) - 180;
        const relief = { rMin: 0.9985, rMax: 1.0012 };
        // The nearest distance as phase 1 computed it: the camera's latitude clamped into the box, off its longitudes
        // along the nearer meridian edge to the latitude nearest the camera (atan2), then clamped; at the radius of the
        // relief nearest the camera along that direction (its foot there, within the relief)
        const reference = (nb, view) => {
            const half = (nb.e - nb.w) / 2;
            const dl = wrapLon(view.lon - (nb.w + half));
            let cos;
            if (Math.abs(dl) <= half) {
                const lat = Math.max(nb.s, Math.min(nb.n, view.lat)) * DEG;
                cos = Math.sin(lat) * view.sinLat + Math.cos(lat) * view.cosLat;
            } else {
                const cosLon = Math.cos((dl > 0 ? dl - half : dl + half) * DEG);
                const star = Math.atan2(view.sinLat, view.cosLat * cosLon) / DEG;
                const lat = Math.max(nb.s, Math.min(nb.n, star)) * DEG;
                cos = Math.sin(lat) * view.sinLat + Math.cos(lat) * view.cosLat * cosLon;
            }
            const dc = view.distance;
            const r = Math.min(Math.max(dc * cos, relief.rMin), relief.rMax);
            return Math.sqrt(Math.max(0, dc * dc + r * r - 2 * dc * r * cos));
        };
        // A node's number (GlobeQuadtree nodeKey): level, row and column in base 2^24
        const SPAN = 16777216;
        const decode = (k) => ({ z: Math.floor(k / SPAN / SPAN), y: Math.floor(k / SPAN) % SPAN, x: k % SPAN });
        let checked = 0;
        const wrong = [];
        let was = null;
        for (const cam of cameras()) {
            const view = m.cameraView(cam, 859);
            // Each view fresh, then again with the previous view's splits (the hysteresis)
            for (const split of [null, was]) {
                const chosen = m.selectNodes(grid, view, { relief, split, hysteresis: H });
                const level = (n) => m.wantedLevel(view, reference(m.nodeBox(grid, n.z, n.x, n.y), view));
                const margin = (n) => (split?.has(m.nodeKey(n.z, n.x, n.y)) ? -H : 0);
                for (const k of chosen.split) {
                    const n = decode(k);
                    checked++;
                    if (!(level(n) > n.z + margin(n) - 1e-9)) wrong.push({ split: n, level: level(n) });
                }
                for (const n of chosen.leaves) {
                    if (n.z >= grid.meshMax || !grid.levels[n.z + 1].exists) continue;
                    checked++;
                    if (!(level(n) <= n.z + margin(n) + 1e-9)) wrong.push({ leaf: n, level: level(n) });
                }
                if (!split) was = chosen.split;
            }
        }
        return { checked, wrong: wrong.slice(0, 5) };
    });
    expect(r.checked).toBeGreaterThan(20000);
    expect(r.wrong).toEqual([]);
});

test("neighbour levels: the walk stopped at the first node split gives the walk to the roots' levels; the middle's leaf walked to is the one leafAt finds", async ({
    page,
}) => {
    const r = await page.evaluate(() => {
        const { m, grid, cameras } = window.Q;
        let leaves = 0;
        let edges = 0;
        let points = 0;
        let found = 0;
        const differ = [];
        let seed = 7;
        const random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
        for (const cam of cameras()) {
            const view = m.cameraView(cam, 859);
            const chosen = m.selectNodes(grid, view);
            leaves += chosen.leaves.length;
            const full = m.neighbourLevels(grid, chosen.leaves);
            const cut = m.neighbourLevels(grid, chosen.leaves, chosen.split);
            edges += full.length;
            for (let i = 0; i < full.length; i++)
                if (full[i] !== cut[i]) differ.push({ i, full: full[i], cut: cut[i] });
            const set = new Set(chosen.leaves.map((l) => m.nodeKey(l.z, l.x, l.y)));
            for (let i = 0; i < 150; i++) {
                const lon = -180 + 360 * random();
                const lat = -90 + 180 * random();
                const a = m.leafAt(grid, chosen.leaves, lon, lat);
                const b = m.leafUnder(grid, chosen.split, set, lon, lat);
                points++;
                if (a) found++;
                if (JSON.stringify(a && { z: a.z, x: a.x, y: a.y }) !== JSON.stringify(b))
                    differ.push({ lon, lat, a, b });
            }
        }
        return { leaves, edges, points, found, differ: differ.slice(0, 5) };
    });
    expect(r.leaves).toBeGreaterThan(20000);
    expect(r.edges).toBe(r.leaves * 8);
    expect(r.found).toBeGreaterThan(300);
    expect(r.differ).toEqual([]);
});

test("the atlas's share and the nodes' limit: the samples a pixel lowered by as little as fits, kept on a nudge, up again where they fit", async ({
    page,
}) => {
    const r = await page.evaluate(async (gebco) => {
        const { THREE, camera, sph, at } = window.Q;
        const { DEMTileRenderer } = await import('../../src/rendering/renderers/DEMTileRenderer.js');
        const { GlobeQuadtree, ATLAS_SHARE, SAMPLES_PER_PIXEL, MAX_NODES } =
            await import('../../src/rendering/renderers/GlobeQuadtree.js');
        const dem = new DEMTileRenderer(new THREE.Scene(), { globePatch: true });
        dem.metadata = gebco;
        dem.maxZoom = 9;
        dem.alignmentOffset = { x: -1, y: -1 };
        dem._createAtlasMaterial();
        // An atlas of 1,000 slots (room for 750), nothing in it (no tile asked for: the quadtree not shown); the
        // switch's view wants 868 tiles at 8 samples a pixel (7.25 fit: the steps of 0.7 before took 5.6)
        dem._tileAtlas = { capacity: 1000, tileToLayer: new Map(), pin() {}, unpin() {} };
        const q = new GlobeQuadtree(dem);
        q.setActive(true);
        const front = (lon) => camera(sph(lon, 0, Math.hypot(2, 1.5, 2)), new THREE.Vector3());
        const state = () => ({ spp: q.stats.spp, wanted: q._wanted.length, nodes: q.leaves.length });
        q.setView(front(0), 859);
        const tight = state();
        q.setView(front(0.8), 859);
        const nudged = state();
        // Room again: back to 8 samples a pixel at the next move
        dem._tileAtlas.capacity = 6656;
        q.setView(front(0), 859);
        const roomy = state();
        // Picture (3) on a 4K screen (2,160 rows, six times his pixels): past GEBCO's last level the mesh splits on
        // without a new tile (16,175 nodes before the limit); his screen keeps its 8 samples a pixel there
        const three = camera(at(19, 33, 1350), sph(19, 33));
        q.setView(three, 859);
        const his = { ...state(), middle: q.stats.middle };
        q.setView(three, 2160);
        const k4 = { ...state(), middle: q.stats.middle };
        q.setActive(false);
        return { tight, nudged, roomy, his, k4, limit: ATLAS_SHARE * 1000, full: SAMPLES_PER_PIXEL, max: MAX_NODES };
    }, GEBCO);
    // Within the room, near its aim (95 % of it), the samples a pixel down by as little as that takes
    expect(r.tight.wanted).toBeLessThanOrEqual(r.limit);
    expect(r.tight.wanted).toBeGreaterThan(0.8 * r.limit);
    expect(r.tight.spp).toBeLessThan(r.full);
    expect(r.tight.spp).toBeGreaterThan(0.6 * r.full);
    // A nudge: the same samples a pixel, within a few percent (no jump of every node)
    expect(r.nudged.wanted).toBeLessThanOrEqual(r.limit);
    expect(Math.abs(r.nudged.spp / r.tight.spp - 1)).toBeLessThan(0.1);
    expect(r.roomy.spp).toBe(r.full);
    expect(r.roomy.nodes).toBeGreaterThan(r.tight.nodes);
    // The nodes' limit: on his screen not reached; on a 4K screen the mesh as fine as it allows, the data still L9
    expect(r.his.spp).toBe(r.full);
    expect(r.his.middle).toEqual({ z: 10, data: 9 });
    expect(r.k4.nodes).toBeLessThanOrEqual(r.max);
    expect(r.k4.nodes).toBeGreaterThan(0.85 * r.max);
    expect(r.k4.spp).toBeLessThan(r.full);
    expect(r.k4.middle.data).toBe(9);
});

test('at rest the nodes are chosen afresh: the closer poses a flight passes through leave no split behind (the switch to the globe left 656 L7 nodes where its pose draws 208)', async ({
    page,
}) => {
    const r = await page.evaluate(async (gebco) => {
        const { THREE, camera } = window.Q;
        const { DEMTileRenderer } = await import('../../src/rendering/renderers/DEMTileRenderer.js');
        const { GlobeQuadtree, REST_MS } = await import('../../src/rendering/renderers/GlobeQuadtree.js');
        const dem = new DEMTileRenderer(new THREE.Scene(), { globePatch: true });
        dem.metadata = gebco;
        dem.maxZoom = 9;
        dem.alignmentOffset = { x: -1, y: -1 };
        dem._createAtlasMaterial();
        dem._tileAtlas = { capacity: 6656, tileToLayer: new Map(), pin() {}, unpin() {} };
        const q = new GlobeQuadtree(dem);
        q.setActive(true);
        const centre = new THREE.Vector3();
        const l7 = () => q.stats.levels[7] ?? 0;
        // The Front pose (on the Z axis, as far as the start camera), chosen afresh
        const end = new THREE.Vector3(0, 0, Math.hypot(2, 1.5, 2));
        q.setView(camera(end, centre), 859);
        const fresh = l7();
        // The switch's flight: from the plane's start pose along the straight line to the Front pose (closer than
        // either end on the way), a pose a frame
        const start = new THREE.Vector3(2, 1.5, 2);
        for (let i = 1; i <= 24; i++) {
            const t = i / 24;
            const ease = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
            q.setView(camera(start.clone().lerp(end, ease), centre), 859);
        }
        const kept = l7();
        // Resting
        await new Promise((done) => setTimeout(done, REST_MS + 200));
        const rested = l7();
        q.setActive(false);
        return { fresh, kept, rested, rest: REST_MS };
    }, GEBCO);
    expect(r.rest).toBe(300);
    // The flight's end pose kept the splits of the closer ones (the hysteresis)
    expect(r.kept).toBeGreaterThan(r.fresh + 50);
    // At rest: the pose's own nodes
    expect(r.rested).toBe(r.fresh);
});

test("the quadtree's nodes alone reach the drape, not the layers placed on the ground: they hear 'tiles' once its commits rest, with the camera still new heights at least every second", async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { quadtreeGroundWait, QUADTREE_REST_MS, QUADTREE_TILES_MS } =
            await import('../../src/layers/DemLayer.js');
        const { Terrain } = await import('../../src/layers/Terrain.js');
        const { followTerrain } = await import('../../src/layers/common.js');
        const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
        // The wait from a commit: moving, until the commits rest; still, new heights waiting 900 ms: 100 ms more
        const now = 10000;
        const waits = {
            moving: quadtreeGroundWait(now, now - 50, now - 5000),
            still: quadtreeGroundWait(now, now - 2000, null),
            waited900: quadtreeGroundWait(now, now - 2000, now - 900),
            waited1500: quadtreeGroundWait(now, now - 2000, now - 1500),
        };
        // A terrain held by one elevation DEM; a listener, a layer placed on the ground
        const holder = { isElevation: true, dataset: { id: 'gebco' } };
        const terrain = new Terrain(new Map([['gebco', holder]]));
        terrain.update();
        const heard = [];
        terrain.onChange((what) => heard.push(what));
        let placed = 0;
        const follow = followTerrain(
            terrain,
            () => {
                placed++;
                follow.placed();
            },
            () => true,
            50
        );
        for (let i = 0; i < 5; i++) terrain.rendered(holder, 'nodes');
        await sleep(150);
        const afterNodes = placed;
        terrain.rendered(holder);
        await sleep(150);
        follow.dispose();
        return { waits, rest: QUADTREE_REST_MS, every: QUADTREE_TILES_MS, heard, afterNodes, placed };
    });
    expect(r.waits).toEqual({ moving: r.rest, still: r.rest, waited900: r.every - 900, waited1500: 0 });
    expect(r.heard).toEqual(['nodes', 'nodes', 'nodes', 'nodes', 'nodes', 'tiles']);
    expect(r.afterNodes).toBe(0);
    expect(r.placed).toBe(1);
});
