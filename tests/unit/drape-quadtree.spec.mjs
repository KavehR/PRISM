/**
 * The drape on the globe's Quadtree (Kaveh 2026-11-21, "Globe Quadtree" phase 3; src/layers/DrapeTiles.js, its quadtree
 * mode; src/rendering/renderers/GlobeQuadtree.js): each point reads each draped layer two levels coarser than the level
 * it is drawn at ("Drawn level − 2": its node's mesh level, inside a held pick's box the pick), within the layer's own
 * levels; a Data Resolution pick acts through the level drawn, never the layers' copy of it ("Through the level drawn").
 * The tiles per layer and level, a band of the map each (round the world the shortest way); one shift lowers every
 * point until they fit the atlas, the layers' own finest levels holding until it passes under them; the map: a head
 * texel per layer and level, then the bands, each cell its tile's slot, else its nearest parent's. In the app's flow
 * (a stand-in terrain and quadtree): a coarse level whole first, then from the middle of the screen out; the quadtree's
 * state handed over, no picture; the plan kept on the terrain's notices while its nodes are the same. The quadtree's
 * shader finds the tiles from each point's own longitude and latitude, its gradients before any discard: no seam at 180°.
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

test("drape levels per node: two coarser than the level drawn, within the layer's levels; a held pick's part at the pick", async ({
    page,
}) => {
    const r = await page.evaluate(async (gebco) => {
        const q = await import('../../src/rendering/renderers/GlobeQuadtree.js');
        const d = await import('../../src/layers/DrapeTiles.js');
        const grid = q.pyramidGrid(gebco, { maxZoom: 9, alignment: { x: -1, y: -1 } });
        const all = () => true;
        const blueMarble = { min: 1, max: 8, has: all };
        const depth = { min: 1, max: 9, has: all };
        /** A layer's tiles over some leaves, by level: "x/y" sorted */
        const tiles = (leaves, layer, plan = {}) => {
            const [byLevel] = d.quadtreeDrapeTiles(q.drawnParts(grid, leaves, plan), [layer]);
            const out = {};
            for (const [level, keys] of byLevel) {
                const n = 2 ** level;
                out[level] = [...keys].map((k) => `${k % n}/${Math.floor(k / n)}`).sort();
            }
            return out;
        };
        // An L6 node at 0°–5.625°E, 0°–5.625°S, a held L9 box over it exactly (8 × 8 of its tiles)
        const held = { level: 9, x0: 256, y0: 256, w: 8, h: 8, cx: 260, cy: 260, r: 4 };
        const heldLeaf = { z: 6, x: 32, y: 32 };
        const heldTiles = tiles([heldLeaf], blueMarble, { cap: 9, held });
        return {
            levels: [3, 6, 7, 9, 10, 12].map((z) => [
                d.quadtreeDrapeLevel(z, blueMarble),
                d.quadtreeDrapeLevel(z, depth),
            ]),
            shifted: d.quadtreeDrapeLevel(12, depth, 2),
            // L7 over 16.875°–19.6875°E, 64.6875°–67.5°N: its L5 cell, and the row north of it (its north edge on
            // the cell line, its points a few pixels past it)
            l7: tiles([{ z: 7, x: 70, y: 40 }], blueMarble),
            // L12 over the Alps (10°E 46°N): Blue Marble's finest, the Depth colours' finest
            l12: [tiles([{ z: 12, x: 2161, y: 1524 }], blueMarble), tiles([{ z: 12, x: 2161, y: 1524 }], depth)],
            // A root (45°W–0°, 0°–45°N): level 1, both halves (its points past 0°)
            root: tiles([{ z: 3, x: 3, y: 3 }], blueMarble),
            heldParts: q.drawnParts(grid, [heldLeaf], { cap: 9, held }).map((p) => p.level),
            held: Object.fromEntries(Object.entries(heldTiles).map(([l, k]) => [l, k.length])),
            heldCorner: heldTiles[7][0],
            // A pick under the node's level: the mesh three past it, its own level drawn (the layers' copy ignored)
            picked: tiles([{ z: 8, x: 135, y: 95 }], blueMarble, { cap: 5 }),
            // A layer without the tile there: none
            none: d.quadtreeDrapeTiles(q.drawnParts(grid, [{ z: 7, x: 70, y: 40 }]), [
                { min: 1, max: 8, has: () => false },
            ])[0].size,
        };
    }, GEBCO);
    expect(r.levels).toEqual([
        [1, 1],
        [4, 4],
        [5, 5],
        [7, 7],
        [8, 8],
        [8, 9],
    ]);
    expect(r.shifted).toBe(8);
    expect(r.l7).toEqual({ 5: ['17/1', '17/2'] });
    expect(r.l12).toEqual([{ 8: ['135/31'] }, { 9: ['270/62'] }]);
    expect(r.root).toEqual({ 1: ['0/0', '1/0'] });
    expect(r.heldParts).toEqual([6, 9]);
    // The node at L4 (its 22.5° cells round its corner: 2 × 2); its held part at L7 (2.8125° cells: 4 × 4)
    expect(r.held).toEqual({ 4: 4, 7: 16 });
    expect(r.heldCorner).toBe('63/31');
    expect(Object.keys(r.picked)).toEqual(['6']);
    expect(r.none).toBe(0);
});

test('the bands round the world the shortest way; the fit lowers every point together, the finest first; the map', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const d = await import('../../src/layers/DrapeTiles.js');
        const q = await import('../../src/rendering/renderers/GlobeQuadtree.js');
        const all = () => true;
        const world = [{ level: 9, w: -180, e: 180, s: -90, n: 90 }];
        const fit = (layers, room) => {
            const f = d.quadtreeDrapeFit(world, layers, room);
            return {
                shift: f.shift,
                total: f.total,
                levels: f.tiles.map((byLevel) => [...byLevel.keys()]),
            };
        };
        // Level 3's columns 7, 0, 1 (across 180°) and 2, 3; one column
        const across = d.drapeBand(3, [2 * 8 + 7, 2 * 8 + 0, 2 * 8 + 1]);
        const plain = d.drapeBand(3, [1 * 8 + 2, 3 * 8 + 3]);
        const one = d.drapeBand(4, [5 * 16 + 9]);
        // The map: layer 0 level 1 (both halves), layer 1 level 3 (columns 7, 0, 1 of row 2)
        const bands = [new Map([[1, { x0: 0, y0: 0, w: 2, h: 1 }]]), new Map([[3, across]])];
        const { starts, total } = d.quadtreeDrapeLayout(bands);
        const data = new Float32Array(Math.ceil(total / 256) * 256 * 4).fill(7);
        const held = new Map([
            ['0 1/0/0', 5],
            ['1 3/7/2', 9],
            ['1 2/0/1', 11],
        ]);
        const used = new Set();
        d.fillQuadtreeDrapeMap(
            data,
            bands,
            starts,
            (i, lv, x, y) => held.get(`${i} ${lv}/${x}/${y}`) ?? -1,
            (i, lv, x) => !(i === 1 && lv === 3 && x === 1),
            used
        );
        const texel = (t) => [...data.subarray(t * 4, t * 4 + 4)];
        return {
            across,
            plain,
            one,
            // The whole world drawn at L9: L7 is 8,192 tiles, L6 2,048, L5 512
            single: fit([{ min: 1, max: 8, has: all }], 1520),
            // A layer whose finest is 4 keeps it while Blue Marble goes down to 5
            finestFirst: fit(
                [
                    { min: 1, max: 8, has: all },
                    { min: 1, max: 4, has: all },
                ],
                1520
            ),
            neverBelowOne: fit([{ min: 1, max: 8, has: all }], 0),
            layout: { starts: starts.map((s) => [...s]), total, head: q.DRAPE_LEVELS * 4 },
            heads: [texel(0), texel(1), texel(q.DRAPE_LEVELS + 3)],
            cells: [52, 53, 54, 55, 56].map(texel),
            used: [...used].sort((a, b) => a - b),
        };
    });
    expect(r.across).toEqual({ x0: 7, y0: 2, w: 3, h: 1 });
    expect(r.plain).toEqual({ x0: 2, y0: 1, w: 2, h: 3 });
    expect(r.one).toEqual({ x0: 9, y0: 5, w: 1, h: 1 });
    expect(r.single).toEqual({ shift: 2, total: 512, levels: [[5]] });
    expect(r.finestFirst).toEqual({ shift: 2, total: 640, levels: [[5], [4]] });
    expect(r.neverBelowOne).toEqual({ shift: 6, total: 2, levels: [[1]] });
    // Four layers' heads of 13 levels first, then the bands
    expect(r.layout).toEqual({
        starts: [[[1, 52]], [[3, 54]]],
        total: 57,
        head: 52,
    });
    // No band: zeros; layer 0 level 1: first column + first row × 4096, columns, rows, first texel
    expect(r.heads).toEqual([
        [0, 0, 0, 0],
        [0, 2, 1, 52],
        [7 + 2 * 4096, 3, 1, 54],
    ]);
    // Its tile; none held, no parent under level 1; its tile; its level-2 parent a level up; no tile there. Each
    // cell's fade's start last: none (Kaveh 2026-11-23, "a cheap fade": tileFade.js FADE_NONE)
    expect(r.cells).toEqual([
        [5, -1, 0, -1e9],
        [-1, -1, 0, -1e9],
        [9, -1, 0, -1e9],
        [-1, 11, 1, -1e9],
        [-1, -1, 0, -1e9],
    ]);
    expect(r.used).toEqual([5, 9, 11]);
});

test("on the Quadtree in the app's flow: a coarse level first, then from the middle out; its map handed over, no picture; kept on the terrain's notices, a pick ignored", async ({
    page,
}) => {
    await page.route('**/data/test-pyramid/qt/index.json', (route) => {
        // Every tile of levels 1–6
        const zooms = {};
        for (let z = 1; z <= 6; z++) zooms[z] = Array.from({ length: 2 ** z * 2 ** (z - 1) }, (_, i) => i);
        return route.fulfill({ json: { format: 'prism-tile-index/v1', zooms } });
    });
    const r = await page.evaluate(async (gebco) => {
        const THREE = await import('three');
        const m = await import('../../src/rendering/renderers/GlobeQuadtree.js');
        const { drapeAtlasFor } = await import('../../src/rendering/DrapeAtlas.js');
        const { createWmsLayer } = await import('../../src/layers/WmsLayer.js');
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 8;
        const webgl = new THREE.WebGLRenderer({ canvas });
        const atlas = drapeAtlasFor(webgl, 400);
        // The switch's view of the design's model (60°, 1,450 × 859): L6 nodes to the limb, L7 in the middle
        const grid = m.pyramidGrid(gebco, { maxZoom: 9, alignment: { x: -1, y: -1 } });
        const cam = new THREE.PerspectiveCamera(60, 1450 / 859, 0.0001, 100);
        cam.position.set(0, 0, Math.hypot(2, 1.5, 2));
        cam.lookAt(0, 0, 0);
        cam.updateMatrixWorld(true);
        const { leaves } = m.selectNodes(grid, m.cameraView(cam, 859));
        let nodes = { grid, leaves, plan: { cap: 9, held: null }, middle: { lon: 0, lat: 0 } };
        const calls = [];
        const dem = {
            _webgl: webgl,
            _atlasMaterial: { uniforms: {} },
            planeMaterial: null,
            sphereMaterial: { uniforms: { drapeCount: { value: 0 } } },
            metadata: gebco,
            tileSize: 256,
            alignmentOffset: { x: -1, y: -1 },
            projection: 'spherical',
            _patch: false,
            _quadtree: true,
            _globeQuadtree: { drapeNodes: () => nodes },
            drawsQuadtree: () => true,
            drawsPatch: () => false,
            globeLevel: () => 4,
            setDrapeTiles: (state) => calls.push(state),
            globeOverlay: [],
            setOverlayTexture() {},
            setGlobeOverlay(tex) {
                dem.globeOverlay.push(tex);
            },
            setOverlayOpacity() {},
            setMeshGeoBounds() {},
        };
        let notify = null;
        const terrain = {
            layer: () => ({ renderer: dem }),
            bounds: () => null,
            onChange: (fn) => ((notify = fn), () => {}),
        };
        const host = {
            scene: { add() {}, remove() {} },
            terrain,
            projection: () => 'spherical',
            requestRender() {},
            camera: () => ({ position: { x: 0, y: 0, z: 3 } }),
        };
        const layer = createWmsLayer(
            {
                id: 'qt',
                name: 'qt',
                dataMetadata: { bounds: { lon: [-180, 180], lat: [-90, 90] } },
                wmsMetadata: {
                    layerName: 'qt',
                    drapeOnTerrain: true,
                    tileMode: true,
                    transparent: true,
                    maxZoom: 6,
                    tiles: 'data/test-pyramid/qt/{z}/{x}/{y}.png',
                    tileIndex: 'data/test-pyramid/qt/index.json',
                },
                visualization: { opacity: 0.8 },
            },
            host
        );
        const requested = [];
        const asked = layer.renderer.requestTiles.bind(layer.renderer);
        layer.renderer.requestTiles = (tiles, bounds) => {
            requested.push(tiles.map((t) => `${t.z}/${t.x}/${t.y}`));
            asked(tiles, bounds);
        };
        let loads = 0;
        layer.renderer._loadImage = async () => {
            loads++;
            const tile = document.createElement('canvas');
            tile.width = tile.height = 256;
            tile.getContext('2d').fillRect(0, 0, 256, 256);
            return tile;
        };
        layer.setProjection('spherical');
        layer.setViewport({ lonMin: -180, lonMax: 180, latMin: -90, latMax: 90, scaleX: 1, scaleZ: 1 });
        layer.setVisible(true);
        await layer.ready;
        const tiles = layer.drapeTiles;
        const wanted = () => {
            let n = 0;
            for (const p of tiles._plan.layers) for (const keys of p.tiles.values()) n += keys.size;
            return n;
        };
        for (let i = 0; i < 200 && (!tiles?._plan || atlas.size < wanted() || layer.renderer._tilePending.size); i++) {
            await new Promise((done) => setTimeout(done, 50));
        }
        await new Promise((done) => setTimeout(done, 300));
        const plan = tiles._plan;
        const order = requested.find((t) => t.length > 0) ?? [];
        const coarse = order.findIndex((k) => !k.startsWith('3/'));
        const last = calls.at(-1);
        const map = last.map.image.data;
        const texel = (t) => [...map.subarray(t * 4, t * 4 + 4)];
        // Every cell of a band shows its own tile once all are in
        let cells = 0;
        let own = 0;
        for (let l = 0; l < m.DRAPE_LEVELS; l++) {
            const [, w, h, start] = texel(l);
            for (let t = start; t < start + w * h; t++) {
                cells++;
                if (map[t * 4] >= 0) own++;
            }
        }
        const out = {
            perTile: layer.renderer.perTile,
            mode: plan.mode,
            byLevel: Object.fromEntries([...plan.layers[0].tiles].map(([l, k]) => [l, k.size])),
            levels: tiles.levels,
            // Level 3 whole first (fewer than 64), then the nearest the middle (0°, 0°): an L5 tile there
            coarse: [coarse, order.slice(0, coarse).every((k) => k.startsWith('3/'))],
            nearest: order[coarse],
            state: {
                quadtree: last.quadtree,
                width: last.width,
                shift: last.shift,
                layers: last.layers,
                keepsGround: last.keepsGround,
                atlas: last.atlas === atlas.texture,
            },
            heads: [3, 4, 5].map((l) => texel(l)[1] > 0),
            cells: [cells, own, wanted()],
            picture: [layer.renderer._globeTexture, dem.globeOverlay.filter((t) => t).length],
        };
        // The terrain's notice of new height tiles, the same nodes: the plan kept, nothing asked again
        const before = { plan: tiles._plan, asks: requested.length, loads };
        notify('tiles');
        await new Promise((done) => setTimeout(done, 100));
        out.kept = [tiles._plan === before.plan, requested.length === before.asks, loads === before.loads];
        // A pick on the layer (the Data Resolution row sets every overlay's): planned again, the levels as drawn
        layer.renderer.setDataResolution(6);
        await new Promise((done) => setTimeout(done, 100));
        out.picked = [tiles._plan !== before.plan, Object.keys(Object.fromEntries(tiles._plan.layers[0].tiles))];
        // New nodes (the camera closer): planned again
        cam.position.set(0, 0, 2);
        cam.updateMatrixWorld(true);
        nodes = { ...nodes, leaves: m.selectNodes(grid, m.cameraView(cam, 859)).leaves };
        notify('tiles');
        await new Promise((done) => setTimeout(done, 100));
        out.moved = Math.max(...tiles._plan.layers[0].tiles.keys());
        // Hidden: the terrain reads none
        layer.setVisible(false);
        out.hidden = calls.at(-1);
        layer.dispose();
        webgl.dispose();
        return out;
    }, GEBCO);
    expect(r.perTile).toBe(true);
    expect(r.mode).toBe('quadtree');
    // L6 nodes to the limb read L4, L7 in the middle L5
    expect(Object.keys(r.byLevel)).toEqual(['4', '5']);
    expect(r.levels).toEqual([5]);
    expect(r.coarse[0]).toBeGreaterThan(0);
    expect(r.coarse[0]).toBeLessThanOrEqual(64);
    expect(r.coarse[1]).toBe(true);
    expect(['5/15/7', '5/16/7', '5/15/8', '5/16/8']).toContain(r.nearest);
    expect(r.state).toEqual({
        quadtree: true,
        width: 256,
        shift: 0,
        // Its colours as drawn (no ramp picked: Server Bitmap)
        layers: [{ min: 1, max: 6, opacity: 0.8, landOnly: false, recolour: [0, 0] }],
        keepsGround: true,
        atlas: true,
    });
    // Bands at levels 4 and 5, none at the coarse level 3 (asked for, read only as a parent)
    expect(r.heads).toEqual([false, true, true]);
    // Every wanted tile shows itself (the bands' other cells may show a parent)
    expect(r.cells[1]).toBeGreaterThanOrEqual(r.cells[2]);
    expect(r.cells[0]).toBeGreaterThanOrEqual(r.cells[1]);
    expect(r.picture).toEqual([null, 0]);
    expect(r.kept).toEqual([true, true, true]);
    expect(r.picked).toEqual([true, ['4', '5']]);
    expect(r.moved).toBeGreaterThan(5);
    expect(r.hidden).toBe(null);
});

test("the Quadtree's shader reads them from each point's own longitude and latitude, its gradients before any discard: no seam at 180°", async ({
    page,
}) => {
    const r = await page.evaluate(async (gebco) => {
        const THREE = await import('three');
        const { DEMTileRenderer } = await import('../../src/rendering/renderers/DEMTileRenderer.js');
        const m = await import('../../src/rendering/renderers/GlobeQuadtree.js');
        const { DrapeAtlas } = await import('../../src/rendering/DrapeAtlas.js');
        const dem = new DEMTileRenderer(new THREE.Scene(), { globePatch: true });
        dem.metadata = gebco;
        dem.maxZoom = 9;
        dem.alignmentOffset = { x: -1, y: -1 };
        dem._createAtlasMaterial();
        const q = new m.GlobeQuadtree(dem);
        q._build();
        const frag = q.material.fragmentShader;
        const main = frag.slice(frag.indexOf('void main()'));
        const text = {
            gradients: main.indexOf('dFdx(vGeo)') > 0 && main.indexOf('dFdx(vGeo)') < main.indexOf('discard;'),
            blend: frag.includes('textureGrad(drapeAtlas, vec3(uv, slot), gdx * kk, gdy * kk)'),
            premultiplied:
                frag.includes('float a = info.z * (info.w > 0.5 ? drapeLand : 1.0);') &&
                frag.includes('color = color * (1.0 - c.a * a) + c.rgb * a;'),
            drawn: main.includes('qtDrawnLevel(int(vQtLevel + 0.5), vGeo)'),
            picture: main.includes('(vec2(lon, vGeo.y) - overlayBounds.xy)'),
            contours: main.includes('overlayColor.a <= 0.01 && drapeCover <= 0.01'),
        };

        // Drawn: the roots around 180° (level 3: their drape at level 1), flat, unlit; level 1's two tiles each red in
        // its west half and blue in its east half (their 1 × 1 copies purple). Across 180° the pixels meet blue (179°E)
        // to red (179°W): a gradient from a wrapped longitude would jump a whole world there and draw purple
        const leaves = [];
        for (const x of [6, 7, 0, 1]) for (let y = 2; y <= 5; y++) leaves.push({ z: 3, x, y });
        q.leaves = leaves;
        q._edges = m.neighbourLevels(q.grid, leaves);
        q._writeInstances();
        q.group.visible = true;
        const u = q.material.uniforms;
        u.globeRadius.value = 1;
        u.globeRescaleSurface.value = 0;
        u.globeRescaleDepth.value = 0;
        u.shadingModel.value = 0;
        u.opacity.value = 1;
        const grey = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1);
        grey.needsUpdate = true;
        u.rampTexture.value = grey;
        const webgl = new THREE.WebGLRenderer();
        const atlas = new DrapeAtlas(webgl, 4);
        const tile = () => {
            const t = document.createElement('canvas');
            t.width = t.height = 256;
            const ctx = t.getContext('2d');
            ctx.fillStyle = '#ff0000';
            ctx.fillRect(0, 0, 128, 256);
            ctx.fillStyle = '#0000ff';
            ctx.fillRect(128, 0, 128, 256);
            return t;
        };
        const slots = [atlas.upload('w', tile()), atlas.upload('e', tile())];
        // Its head at layer 0, level 1 (texel 1); its band from texel 52: the two halves
        const data = new Float32Array(256 * 4).fill(0);
        data.set([0, 2, 1, 52], 4);
        data.set([slots[0], -1, 0, 0, slots[1], -1, 0, 0], 52 * 4);
        const map = new THREE.DataTexture(data, 256, 1, THREE.RGBAFormat, THREE.FloatType);
        map.minFilter = THREE.NearestFilter;
        map.magFilter = THREE.NearestFilter;
        map.needsUpdate = true;
        q.setDrape({
            atlas: atlas.texture,
            map,
            width: 256,
            shift: 0,
            keepsGround: false,
            layers: [{ min: 1, max: 8, opacity: 1 }],
        });
        const size = 96;
        const target = new THREE.WebGLRenderTarget(size, size);
        const scene = new THREE.Scene();
        scene.add(q.group);
        const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 100);
        const rows = [];
        let purple = 0;
        for (const step of [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5]) {
            const lon = Math.PI + (step * Math.PI) / 180;
            camera.position.set(5 * Math.sin(lon), 0, 5 * Math.cos(lon));
            camera.lookAt(0, 0, 0);
            camera.updateMatrixWorld();
            webgl.setRenderTarget(target);
            webgl.render(scene, camera);
            const px = new Uint8Array(size * size * 4);
            webgl.readRenderTargetPixels(target, 0, 0, size, size, px);
            for (const y of [44, 48, 52]) {
                let row = '';
                for (let x = 30; x < 66; x++) {
                    const i = (y * size + x) * 4;
                    const [red, blue] = [px[i], px[i + 2]];
                    row += red > 200 && blue < 40 ? 'R' : blue > 200 && red < 40 ? 'B' : '?';
                    if (red > 50 && blue > 50) purple++;
                }
                rows.push(row);
            }
        }
        const errors = webgl.getContext().getError();
        webgl.dispose();
        return { text, rows: rows.every((row) => /^B+R+$/.test(row)), sample: rows[0], purple, errors };
    }, GEBCO);
    expect(r.text).toEqual({
        gradients: true,
        blend: true,
        premultiplied: true,
        drawn: true,
        picture: true,
        contours: true,
    });
    expect(r.rows, r.sample).toBe(true);
    expect(r.purple).toBe(0);
    expect(r.errors).toBe(0);
});
