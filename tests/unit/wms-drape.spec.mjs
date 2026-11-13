/**
 * Draped WMS overlays (WmsLayer.js, WMSOverlayRenderer.js, DEMTileRenderer
 * setOverlayTexture / setGlobeOverlay; Kaveh, GeoTIFF step 6 [5/8]–[6/8] and
 * the globe-drape pass): a draped picture is drawn on the terrain's overlay
 * whole, clear around it, the terrain keeping its colours there (no tile
 * fetched); the terrain stacks the shown draped layers (C6 tsunami example,
 * phase 2): one alone paints it as before, several are drawn into one image
 * bottom to top in the Outliner (the latest made above among equals), each at
 * its opacity, on the plane and on the globe; a tile pyramid of PRISM's data
 * reads its own paths, only the tiles its index lists, up to its deepest
 * level, clear where it has none; on the globe a draped layer is one image of its whole box
 * at the terrain's globe level (a picture its own pixels), placed by the
 * globe's shader at its longitude and latitude, and has no segment of its
 * own. An undraped layer's globe segment draws its outward faces only (its
 * far half, drawn after the terrain's depth clear, showed mirrored over its
 * near half: Kaveh's visual check). The terrain is a stand-in recording what
 * it is given.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const IMPORT_MAP = JSON.stringify({ imports: { three: `${APP_BASE}/libs/three.js-master/build/three.module.min.js` } });

test.beforeEach(async ({ page }) => {
    await page.route('**/wms.example.test/**', (route) => route.abort());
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
    await page.evaluate(() => {
        /** A terrain stand-in: its DEM renderer records every overlay it is given, plane and globe */
        window.terrain = () => {
            const calls = [];
            const globeCalls = [];
            const uniforms = { overlayTexture: { value: null } };
            const globe = { overlayTexture: { value: null } };
            const dem = {
                calls,
                globeCalls,
                level: 4, // its globe level
                planeMaterial: { uniforms },
                sphereMaterial: { uniforms: globe },
                _isSettled: true,
                setOverlayTexture(tex, opacity, bounds, keepGround) {
                    uniforms.overlayTexture.value = tex;
                    calls.push({ tex, opacity, bounds, keepGround });
                },
                setGlobeOverlay(tex, opacity, bounds, keepGround) {
                    globe.overlayTexture.value = tex;
                    globeCalls.push({ tex, opacity, bounds, keepGround });
                },
                globeLevel: () => dem.level,
                setMeshGeoBounds() {},
            };
            const terrain = {
                layer: () => ({ renderer: dem, dataset: { name: 'GEBCO' } }),
                bounds: () => ({ west: -1, east: 6, south: 6, north: 12 }),
                onChange: () => () => {},
            };
            return { dem, terrain };
        };
        /** A draped picture's layer on that terrain, made as the layer list makes it */
        window.drapedPicture = async (id, terrain, colour) => {
            const { createWmsLayer } = await import('../../src/layers/WmsLayer.js');
            const pixels = new Uint8ClampedArray(4 * 2 * 4);
            for (let y = 0; y < 2; y++) {
                for (let x = 0; x < 4; x++) pixels.set(colour(x, y), (y * 4 + x) * 4);
            }
            const dataset = {
                id,
                dataMetadata: { bounds: { lon: [0, 4], lat: [8, 10] } },
                wmsMetadata: { layerName: id, drapeOnTerrain: true, tileMode: true },
                visualization: { opacity: 1 },
                _localData: {
                    picture: { width: 4, height: 2, pixels, bounds: { west: 0, east: 4, south: 8, north: 10 } },
                },
            };
            const host = { scene: { add() {}, remove() {} }, terrain, projection: () => 'planar', requestRender() {} };
            const layer = createWmsLayer(dataset, host);
            layer.setProjection('planar');
            layer.setViewport({ lonMin: -1, lonMax: 6, latMin: 6, latMax: 12, scaleX: 1, scaleZ: 1 });
            layer.setVisible(true);
            return layer;
        };
        /**
         * A draped tile layer on that terrain, its tiles one colour drawn here, every path asked
         * for recorded (layer.requested): a transparent pyramid of PRISM's data (its index at
         * data/test-pyramid/<id>/index.json), or with `wms` an opaque WMS layer
         */
        window.drapedPyramid = async (id, terrain, { maxZoom = 3, colour = [0, 200, 0, 255], wms = false } = {}) => {
            const { createWmsLayer } = await import('../../src/layers/WmsLayer.js');
            const wmsMetadata = wms
                ? {
                      serverUrl: 'https://wms.example.test/wms',
                      layerName: id,
                      drapeOnTerrain: true,
                      tileMode: true,
                      maxZoom,
                  }
                : {
                      layerName: id,
                      drapeOnTerrain: true,
                      tileMode: true,
                      transparent: true,
                      maxZoom,
                      tiles: `data/test-pyramid/${id}/{z}/{x}/{y}.png`,
                      tileIndex: `data/test-pyramid/${id}/index.json`,
                  };
            const dataset = {
                id,
                name: id,
                dataMetadata: { bounds: { lon: [-180, 180], lat: [-90, 90] } },
                wmsMetadata,
                visualization: { opacity: 1 },
            };
            const host = { scene: { add() {}, remove() {} }, terrain, projection: () => 'planar', requestRender() {} };
            const layer = createWmsLayer(dataset, host);
            layer.requested = [];
            layer.renderer._loadImage = async (url) => {
                layer.requested.push(url);
                const tile = document.createElement('canvas');
                tile.width = tile.height = 256;
                const ctx = tile.getContext('2d');
                ctx.fillStyle = `rgba(${colour[0]}, ${colour[1]}, ${colour[2]}, ${colour[3] / 255})`;
                ctx.fillRect(0, 0, 256, 256);
                return tile;
            };
            layer.setProjection('planar');
            layer.setViewport({ lonMin: -1, lonMax: 6, latMin: 6, latMax: 12, scaleX: 1, scaleZ: 1 });
            layer.setVisible(true);
            return layer;
        };
    });
});

test('a draped picture is drawn on the terrain whole, clear around it; the terrain keeps its colours', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { dem, terrain } = window.terrain();
        let fetched = 0;
        const layer = await window.drapedPicture('a', terrain, (x, y) => [x * 60, y * 120, 200, 255]);
        layer.renderer._loadImage = async () => fetched++;
        const last = dem.calls.at(-1);
        // The composite: square over the terrain's width (7°), rows from the south (a draped layer's: 4096 px)
        const b = last.bounds;
        const ctx = layer.renderer._tileCanvas.getContext('2d');
        const side = ctx.canvas.width;
        const at = (lon, lat) => {
            const x = Math.floor(((lon - b.west) / (b.east - b.west)) * side);
            const y = Math.floor(((lat - b.south) / (b.north - b.south)) * side);
            return [...ctx.getImageData(x, y, 1, 1).data];
        };
        // Its pixel (2, 0) at its middle, within the canvas's smoothing (its neighbours differ by 60 and 120)
        const inside = at(2.5, 9.5);
        const out = {
            keepGround: last.keepGround,
            opacity: last.opacity,
            bounds: b,
            itsComposite: last.tex === layer.renderer._compositeTexture,
            inside: Math.max(...inside.map((v, i) => Math.abs(v - [120, 0, 200, 255][i]))) <= 12,
            outside: at(5, 11),
            paints: layer.paintsTerrain,
            fetched,
            plane: layer.root.children.includes(layer.renderer.planarMesh),
            sphere: layer.root.children.includes(layer.renderer.sphereMesh),
        };
        layer.dispose();
        out.left = dem.calls.at(-1).tex;
        return out;
    });
    expect(r).toEqual({
        keepGround: true,
        opacity: 1,
        bounds: { west: -1, east: 6, south: 5.5, north: 12.5 },
        itsComposite: true,
        // Its pixel (2, 0) where it lies, 2°E–3°E 9°N–10°N; clear outside it
        inside: true,
        outside: [0, 0, 0, 0],
        paints: true,
        fetched: 0,
        // No plane or sphere segment of its own: painted on the terrain, plane and globe
        plane: false,
        sphere: false,
        // Removed: the terrain bare
        left: null,
    });
});

test('the terrain stacks the shown draped layers: bottom to top in the Outliner, each at its opacity; one alone as before', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { dem, terrain } = window.terrain();
        const a = await window.drapedPicture('a', terrain, () => [255, 0, 0, 255]);
        const b = await window.drapedPicture('b', terrain, () => [0, 0, 255, 255]);
        // Their composites, named (a removed layer's renderer forgets its own)
        const [ta, tb] = [a.renderer._compositeTexture, b.renderer._compositeTexture];
        // Who paints, whose image the terrain shows, its pixel at 2°E 9°N (inside both), opacity, ground kept
        const seen = () => {
            const last = dem.calls.at(-1);
            const painting = [a.paintsTerrain, b.paintsTerrain];
            if (!last.tex) return [...painting, null];
            const canvas = last.tex.image;
            const bx = last.bounds;
            const x = Math.floor(((2 - bx.west) / (bx.east - bx.west)) * canvas.width);
            const y = Math.floor(((9 - bx.south) / (bx.north - bx.south)) * canvas.height);
            const who = last.tex === ta ? 'a' : last.tex === tb ? 'b' : 'stack';
            const px = [...canvas.getContext('2d').getImageData(x, y, 1, 1).data];
            return [...painting, who, px, last.opacity, last.keepGround];
        };
        const steps = { made: seen() };
        a.setRenderOrder(300); // dragged above b
        steps.raised = seen();
        a.setOpacity(0.5); // half over b
        steps.half = seen();
        a.setVisible(false);
        steps.hidden = seen();
        b.dispose();
        steps.removed = seen();
        a.setVisible(true);
        steps.shown = seen();
        a.dispose();
        return steps;
    });
    // Both shown: one image of both, b (made later) above a; the opacity is in the image
    expect(r.made).toEqual([true, true, 'stack', [0, 0, 255, 255], 1, true]);
    expect(r.raised).toEqual([true, true, 'stack', [255, 0, 0, 255], 1, true]);
    // a at half opacity over b: half red, half blue
    expect(r.half.slice(0, 3)).toEqual([true, true, 'stack']);
    r.half[3].forEach((v, i) => expect(Math.abs(v - [128, 0, 128, 255][i]), `channel ${i}`).toBeLessThanOrEqual(2));
    // One shown: its own composite, its opacity on the terrain's uniform, as before stacks
    expect(r.hidden).toEqual([false, true, 'b', [0, 0, 255, 255], 1, true]);
    // Neither shown: the terrain bare; shown again: its composite at once
    expect(r.removed).toEqual([false, false, null]);
    expect(r.shown).toEqual([true, false, 'a', [255, 0, 0, 255], 0.5, true]);
});

test("on the globe a draped picture paints the terrain's globe: its own pixels over its box, the ground kept", async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { dem, terrain } = window.terrain();
        const picture = await window.drapedPicture('a', terrain, () => [10, 20, 30, 255]);
        // Planar: the globe bare
        const planar = dem.globeCalls.at(-1).tex;
        picture.setProjection('spherical');
        const last = dem.globeCalls.at(-1);
        const out = {
            planar,
            itsPixels: last.tex.image === picture.renderer._pictureCanvas,
            size: [last.tex.image.width, last.tex.image.height],
            bounds: last.bounds,
            keepGround: last.keepGround,
            opacity: last.opacity,
            segment: picture.root.children.includes(picture.renderer.sphereMesh),
        };
        picture.setProjection('planar');
        picture.dispose();
        // Removed: the globe bare
        out.left = dem.globeCalls.at(-1).tex;
        return out;
    });
    expect(r).toEqual({
        planar: null,
        itsPixels: true,
        size: [4, 2],
        bounds: { west: 0, east: 4, south: 8, north: 10 },
        keepGround: true,
        opacity: 1,
        segment: false,
        left: null,
    });
});

test("on the globe a draped WMS layer paints one image of its whole box at the terrain's globe level, from that level's tiles", async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { createWmsLayer } = await import('../../src/layers/WmsLayer.js');
        const { dem, terrain } = window.terrain();
        dem.level = 1;
        const host = { scene: { add() {}, remove() {} }, terrain, projection: () => 'planar', requestRender() {} };
        const wms = createWmsLayer(
            {
                id: 'w',
                dataMetadata: { bounds: { lon: [-180, 180], lat: [-90, 90] } },
                wmsMetadata: {
                    serverUrl: 'https://wms.example.test/wms',
                    layerName: 'x',
                    drapeOnTerrain: true,
                    tileMode: true,
                },
                visualization: { opacity: 1 },
            },
            host
        );
        // GetMap stubbed: a tile west of 0° red, one east of it blue
        const asked = [];
        wms.renderer._loadImage = async (url) => {
            const box = new URL(url).searchParams.get('BBOX').split(',').map(Number);
            asked.push(box);
            const image = document.createElement('canvas');
            image.width = 256;
            image.height = 256;
            const ctx = image.getContext('2d');
            ctx.fillStyle = box[0] < 0 ? '#ff0000' : '#0000ff';
            ctx.fillRect(0, 0, 256, 256);
            return image;
        };
        const until = async (ok) => {
            for (let i = 0; i < 200 && !ok(); i++) await new Promise((resolve) => setTimeout(resolve, 20));
            return ok();
        };
        // The image the globe was given last: its size, its colour at a point
        const image = () => dem.globeCalls.at(-1)?.tex?.image ?? null;
        const colour = (x, y) => [...image().getContext('2d').getImageData(x, y, 1, 1).data];
        const tilesOf = (span) => asked.filter((b) => b[2] - b[0] === span).length;

        wms.setViewport({ lonMin: -1, lonMax: 6, latMin: 6, latMax: 12, scaleX: 1, scaleZ: 1 });
        wms.setVisible(true);
        await until(() => asked.length > 0); // the plane's tiles
        wms.setProjection('spherical');
        // Level 1: two tiles of 180°, the image 512 × 256 once they landed
        await until(() => tilesOf(180) === 2 && colour(128, 128)[0] === 255 && colour(384, 128)[2] === 255);
        const last = dem.globeCalls.at(-1);
        const out = {
            level1: {
                size: [image().width, image().height],
                bounds: last.bounds,
                keepGround: last.keepGround,
                west: colour(128, 128),
                east: colour(384, 128),
                tiles: tilesOf(180),
            },
        };
        // The terrain's globe at Level 2 (Data Resolution): 1024 × 512, at once from the level-1 tiles, then its 8 tiles
        dem.level = 2;
        wms.renderer.setDataResolution(2);
        out.level2 = { size: [image().width, image().height], west: colour(256, 256) };
        await until(() => tilesOf(90) === 8);
        out.level2.tiles = tilesOf(90);
        out.segment = wms.root.children.includes(wms.renderer.sphereMesh);
        wms.setProjection('planar');
        out.planarAgain = wms.renderer._onGlobe();
        wms.dispose();
        return out;
    });
    expect(r).toEqual({
        level1: {
            size: [512, 256],
            bounds: { west: -180, east: 180, south: -90, north: 90 },
            keepGround: false,
            west: [255, 0, 0, 255],
            east: [0, 0, 255, 255],
            tiles: 2,
        },
        level2: { size: [1024, 512], west: [255, 0, 0, 255], tiles: 8 },
        segment: false,
        planarAgain: false,
    });
});

test('the globe stacks them too: bottom to top in the Outliner; one alone its own image; none shown, the globe bare', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { dem, terrain } = window.terrain();
        const a = await window.drapedPicture('a', terrain, () => [255, 0, 0, 255]);
        const b = await window.drapedPicture('b', terrain, () => [0, 0, 255, 255]);
        a.setProjection('spherical');
        b.setProjection('spherical');
        // Whose image the globe shows, and its pixel at 2°E 9°N, north up (a layer's globe image is made when it first paints)
        const shown = () => {
            const last = dem.globeCalls.at(-1);
            if (!last.tex) return null;
            const own =
                last.tex === a.renderer._globeTexture ? 'a' : last.tex === b.renderer._globeTexture ? 'b' : null;
            const canvas = last.tex.image;
            const bx = last.bounds;
            const x = Math.floor(((2 - bx.west) / (bx.east - bx.west)) * canvas.width);
            const y = Math.floor(((bx.north - 9) / (bx.north - bx.south)) * canvas.height);
            return [own ?? 'stack', [...canvas.getContext('2d').getImageData(x, y, 1, 1).data]];
        };
        const steps = { made: shown() };
        a.setRenderOrder(300); // dragged above b
        steps.raised = shown();
        a.setVisible(false);
        steps.hidden = shown();
        b.setVisible(false);
        steps.none = shown();
        a.dispose();
        b.dispose();
        return steps;
    });
    expect(r).toEqual({
        made: ['stack', [0, 0, 255, 255]],
        raised: ['stack', [255, 0, 0, 255]],
        hidden: ['b', [0, 0, 255, 255]],
        none: null,
    });
});

test("a tile pyramid of PRISM's data: tiles from its own paths, only those its index lists, never past its deepest level; clear where it has none", async ({
    page,
}) => {
    await page.route('**/data/test-pyramid/p/index.json', (route) =>
        // Level 3: only tile x 4, y 1 (0°E–45°E, 0°N–45°N): id y × 2^3 + x
        route.fulfill({ json: { format: 'prism-tile-index/v1', zooms: { 3: [1 * 8 + 4] } } })
    );
    const r = await page.evaluate(async () => {
        const { dem, terrain } = window.terrain();
        const layer = await window.drapedPyramid('p', terrain, { maxZoom: 3 });
        const ready = await layer.ready;
        await new Promise((done) => setTimeout(done, 50));
        const last = () => dem.calls.at(-1);
        const at = (call, lon, lat) => {
            const canvas = call.tex.image;
            const bx = call.bounds;
            const x = Math.floor(((lon - bx.west) / (bx.east - bx.west)) * canvas.width);
            const y = Math.floor(((lat - bx.south) / (bx.north - bx.south)) * canvas.height);
            return [...canvas.getContext('2d').getImageData(x, y, 1, 1).data];
        };
        const first = last();
        const out = {
            ready,
            requested: layer.requested.map((u) => u.slice(u.indexOf('data/'))),
            keepGround: first.keepGround,
            // Its tile where it has one; clear in the tile its index lacks (1°W)
            inside: at(first, 2, 9),
            lacking: at(first, -0.5, 9),
        };
        // A view over tiles it lacks only: published clear, not the last image
        const calls = dem.calls.length;
        terrain.bounds = () => ({ west: -40, east: -33, south: 6, north: 12 });
        layer.renderer.refreshFromDEM(terrain.bounds());
        await new Promise((done) => setTimeout(done, 400));
        out.emptyView = [dem.calls.length > calls, at(last(), -36, 9)];
        out.requestedAfter = layer.requested.length;
        layer.dispose();
        return out;
    });
    expect(r).toEqual({
        ready: true,
        // Level 3, not the view's 8: its deepest; tile x 3 (45°W–0°) not asked for
        requested: ['data/test-pyramid/p/3/4/1.png'],
        keepGround: true,
        inside: [0, 200, 0, 255],
        lacking: [0, 0, 0, 0],
        emptyView: [true, [0, 0, 0, 0]],
        requestedAfter: 1,
    });
});

test('an opaque draped layer under a transparent pyramid: black under the bottom one, the pyramid over it, its clear pixels showing the layer below', async ({
    page,
}) => {
    await page.route('**/data/test-pyramid/q/index.json', (route) =>
        route.fulfill({ json: { format: 'prism-tile-index/v1', zooms: { 3: [1 * 8 + 4] } } })
    );
    const r = await page.evaluate(async () => {
        const { dem, terrain } = window.terrain();
        // Below: an opaque WMS layer, blue tiles everywhere (made first: under the pyramid)
        const base = await window.drapedPyramid('base', terrain, {
            maxZoom: 3,
            colour: [0, 0, 255, 255],
            wms: true,
        });
        const top = await window.drapedPyramid('q', terrain, { maxZoom: 3 });
        await top.ready;
        await new Promise((done) => setTimeout(done, 50));
        const last = dem.calls.at(-1);
        const canvas = last.tex.image;
        const bx = last.bounds;
        const at = (lon, lat) => {
            const x = Math.floor(((lon - bx.west) / (bx.east - bx.west)) * canvas.width);
            const y = Math.floor(((lat - bx.south) / (bx.north - bx.south)) * canvas.height);
            return [...canvas.getContext('2d').getImageData(x, y, 1, 1).data];
        };
        const out = {
            stacked: last.tex !== base.renderer._compositeTexture && last.tex !== top.renderer._compositeTexture,
            opacity: last.opacity,
            keepGround: last.keepGround,
            // The pyramid's tile over the blue; blue where the pyramid has none
            pyramid: at(2, 9),
            below: at(-0.5, 9),
        };
        base.dispose();
        top.dispose();
        return out;
    });
    expect(r).toEqual({
        stacked: true,
        opacity: 1,
        keepGround: false,
        pyramid: [0, 200, 0, 255],
        below: [0, 0, 255, 255],
    });
});

test("a globe segment's faces all face outward and only they are drawn: the globe's far side never shows", async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const THREE = await import('three');
        const { WMSOverlayRenderer } = await import('../../src/rendering/renderers/WMSOverlayRenderer.js');
        const world = new WMSOverlayRenderer(
            { add() {}, remove() {} },
            { bbox: { west: -180, east: 180, south: -90, north: 90 }, serverUrl: 'https://wms.example.test/wms' }
        );
        const { position, uv } = world.sphereGeometry.attributes;
        const index = world.sphereGeometry.index;
        const p = (k) => new THREE.Vector3().fromBufferAttribute(position, index.getX(k));
        // Each triangle's winding normal against its centre's direction (pole fans may be degenerate)
        let outward = 0;
        let inward = 0;
        for (let t = 0; t < index.count; t += 3) {
            const [a, b, c] = [p(t), p(t + 1), p(t + 2)];
            const normal = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a));
            const facing = normal.dot(a.add(b).add(c));
            if (facing > 1e-12) outward++;
            else if (facing < -1e-12) inward++;
        }
        // Its texture's middle (0°E, the equator) faces +Z, a quarter east (90°E) +X, as the coastlines
        let mid = 0;
        let east = 0;
        for (let i = 0; i < uv.count; i++) {
            if (Math.abs(uv.getX(i) - 0.5) < 1e-6 && Math.abs(uv.getY(i) - 0.5) < 1e-6) mid = i;
            if (Math.abs(uv.getX(i) - 0.75) < 1e-6 && Math.abs(uv.getY(i) - 0.5) < 1e-6) east = i;
        }
        const at = (i) =>
            [position.getX(i), position.getY(i), position.getZ(i)].map((v) => Math.round(v * 1000) / 1000);
        const out = {
            outward: outward > 0,
            inward,
            frontOnly: world.sphereMaterial.side === THREE.FrontSide,
            mid: at(mid),
            east: at(east),
        };
        world.dispose();
        return out;
    });
    expect(r).toEqual({ outward: true, inward: 0, frontOnly: true, mid: [0, 0, 1.006], east: [1.006, 0, 0] });
});

test("the terrain's shader keeps its colours under a picture's overlay; a WMS overlay blacks them out as before", async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const THREE = await import('three');
        const { DEMTileRenderer } = await import('../../src/rendering/renderers/DEMTileRenderer.js');
        const uniforms = () => ({
            overlayTexture: { value: null },
            overlayOpacity: { value: 0 },
            overlayBounds: { value: new THREE.Vector4() },
            overlayPanOffset: { value: new THREE.Vector2() },
            overlayKeepsGround: { value: 0 },
        });
        const plane = { uniforms: uniforms() };
        const atlas = { uniforms: uniforms() };
        const globe = { uniforms: uniforms() };
        const dem = Object.assign(Object.create(DEMTileRenderer.prototype), {
            planeMaterial: plane,
            _cpuMaterial: plane,
            _atlasMaterial: atlas,
            sphereMaterial: globe,
            metadata: null,
        });
        const keeps = () => [
            plane.uniforms.overlayKeepsGround.value,
            atlas.uniforms.overlayKeepsGround.value,
            globe.uniforms.overlayKeepsGround.value,
        ];
        const set = (...args) => {
            dem.setOverlayTexture(...args);
            dem.setGlobeOverlay(...args);
        };
        const texture = {};
        const out = {};
        set(texture, 0.5, { west: 0, east: 4, south: 8, north: 10 }, true);
        out.picture = keeps();
        out.globeBounds = globe.uniforms.overlayBounds.value.toArray();
        set(texture, 0.7); // an opacity change keeps it
        out.opacity = keeps();
        // Opacity on the plane and the globe, the images kept
        dem.setOverlayOpacity(0.25);
        const drapeOf = ({ uniforms: u }) => [u.overlayTexture.value === texture, u.overlayOpacity.value];
        out.both = [plane, globe].map(drapeOf);
        set(texture, 0.7, null, false);
        out.wms = keeps();
        set(texture, 1, null, true);
        set(null);
        out.none = keeps();
        // Every fragment shader, the globe's too: black under an overlay only when it does not keep the ground
        const switched = /if \(overlayOpacity > 0\.0 && overlayKeepsGround < 0\.5\) \{\s*color\.rgb = vec3\(0\.0\);/;
        out.shaders = [
            DEMTileRenderer.prototype._getFragmentShader.call(null),
            DEMTileRenderer.prototype._getAtlasFragmentShader.call(null),
            DEMTileRenderer.prototype._getSphericalFragmentShader.call(null),
        ].map((glsl) => switched.test(glsl) && glsl.includes('uniform float overlayKeepsGround;'));
        return out;
    });
    expect(r).toEqual({
        picture: [1, 1, 1],
        globeBounds: [0, 8, 4, 10],
        opacity: [1, 1, 1],
        both: [
            [true, 0.25],
            [true, 0.25],
        ],
        wms: [0, 0, 0],
        none: [0, 0, 0],
        shaders: [true, true, true],
    });
});

test("the globe's shader places a draped image by longitude and latitude: 0°E faces +Z, 90°E +X, north up", async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const THREE = await import('three');
        const { DEMTileRenderer } = await import('../../src/rendering/renderers/DEMTileRenderer.js');
        const { lonLatToSphere } = await import('../../src/utils/CoordinateTransforms.js');
        // The terrain's globe material on a globe without relief, unlit, its ramp grey
        const dem = new DEMTileRenderer(new THREE.Scene(), { folder: 'none' });
        dem._createSphericalMaterial();
        const u = dem.sphereMaterial.uniforms;
        const flat = new THREE.DataTexture(new Float32Array(4), 2, 2, THREE.RedFormat, THREE.FloatType);
        flat.needsUpdate = true;
        u.displacementMap.value = flat;
        u.displacementMapSize.value.set(2, 2);
        const grey = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1);
        grey.needsUpdate = true;
        u.rampTexture.value = grey;
        /** A north-up image of colour rows, as the globe image is drawn */
        const image = (rows) => {
            const canvas = document.createElement('canvas');
            canvas.width = rows[0].length;
            canvas.height = rows.length;
            const ctx = canvas.getContext('2d');
            rows.forEach((row, y) =>
                row.forEach((c, x) => {
                    ctx.fillStyle = c;
                    ctx.fillRect(x, y, 1, 1);
                })
            );
            const texture = new THREE.CanvasTexture(canvas);
            texture.minFilter = THREE.NearestFilter;
            texture.magFilter = THREE.NearestFilter;
            texture.generateMipmaps = false;
            texture.colorSpace = THREE.NoColorSpace;
            return texture;
        };
        const size = 96;
        const webgl = new THREE.WebGLRenderer();
        const target = new THREE.WebGLRenderTarget(size, size);
        const scene = new THREE.Scene();
        scene.add(new THREE.Mesh(new THREE.SphereGeometry(dem.sphereRadius, 128, 64), dem.sphereMaterial));
        const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 100);
        const look = (x, y, z) => {
            camera.position.set(x, y, z);
            camera.lookAt(0, 0, 0);
            camera.updateMatrixWorld();
            webgl.setRenderTarget(target);
            webgl.render(scene, camera);
        };
        // The colour drawn where a longitude / latitude on the globe lands on the screen
        const at = (lon, lat) => {
            const p = new THREE.Vector3(...lonLatToSphere(lon, lat, dem.sphereRadius)).project(camera);
            const px = new Uint8Array(4);
            const x = Math.round(((p.x + 1) / 2) * size);
            const y = Math.round(((p.y + 1) / 2) * size);
            webgl.readRenderTargetPixels(target, x, y, 1, 1, px);
            return '#' + [...px.slice(0, 3)].map((v) => v.toString(16).padStart(2, '0')).join('');
        };
        // The world in quarters of longitude from 180°W, a north row and a south row
        const world = image([
            ['#ff0000', '#00ff00', '#0000ff', '#ffff00'],
            ['#ff00ff', '#00ffff', '#ffffff', '#ff8000'],
        ]);
        dem.setGlobeOverlay(world, 1, { west: -180, south: -90, east: 180, north: 90 }, false);
        const out = {};
        look(0, 0, 5); // facing 0°E on the equator
        out.from0E = [at(-45, 30), at(45, 30), at(-45, -30), at(45, -30)];
        look(5, 0, 0); // facing 90°E
        out.from90E = [at(45, 30), at(135, 30), at(135, -30)];
        look(-5, 0, 0); // facing 90°W
        out.from90W = [at(-135, 30), at(-45, -30)];
        // An image over 0°–90°E, 0°–90°N: a picture keeps the ground's grey around it, a WMS image blacks it
        const box = { west: 0, south: 0, east: 90, north: 90 };
        dem.setGlobeOverlay(image([['#ff8000']]), 1, box, true);
        look(0, 0, 5);
        out.picture = [at(45, 30), at(-45, 30), at(45, -30)];
        dem.setGlobeOverlay(image([['#ff8000']]), 1, box, false);
        look(0, 0, 5);
        out.wms = [at(45, 30), at(-45, 30), at(45, -30)];
        webgl.dispose();
        return out;
    });
    expect(r).toEqual({
        from0E: ['#00ff00', '#0000ff', '#00ffff', '#ffffff'],
        from90E: ['#0000ff', '#ffff00', '#ff8000'],
        from90W: ['#ff0000', '#00ffff'],
        picture: ['#ff8000', '#808080', '#808080'],
        wms: ['#ff8000', '#000000', '#000000'],
    });
});

test("the terrain's globe level is its Data Resolution level, at most its best whole-world one; a globe of another level goes", async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const THREE = await import('three');
        const { DEMTileRenderer } = await import('../../src/rendering/renderers/DEMTileRenderer.js');
        // 256-pixel tiles, levels 0–9, textures of 4096 at most: Level 4 holds the whole world
        const dem = new DEMTileRenderer(new THREE.Scene(), { folder: 'none' });
        const levelAt = (zoom) => {
            dem._userZoom = zoom;
            return dem.globeLevel();
        };
        const out = { best: dem.getBestGlobeZoom(), levels: [null, 2, 4, 7].map(levelAt) };
        // A globe texture loaded at Auto (no level asked: the best)
        let disposed = 0;
        const loaded = () => ({ dispose: () => disposed++ });
        dem._globeDisplacementTexture = loaded();
        dem._globeZoom = null;
        dem._userZoom = null;
        dem._globeAtLevel();
        out.autoKept = [!!dem._globeDisplacementTexture, dem._globeZoom, disposed];
        // Level 2 picked: that globe goes, the next load at 2
        dem._userZoom = 2;
        dem._globeAtLevel();
        out.level2 = [!!dem._globeDisplacementTexture, dem._globeZoom, disposed];
        dem._globeDisplacementTexture = loaded();
        dem._globeAtLevel();
        out.level2Kept = [!!dem._globeDisplacementTexture, dem._globeZoom, disposed];
        return out;
    });
    expect(r).toEqual({
        best: 4,
        levels: [4, 2, 4, 4],
        autoKept: [true, 4, 0],
        level2: [false, 2, 1],
        level2Kept: [true, 2, 1],
    });
});
