/**
 * Draped WMS overlays (WmsLayer.js, WMSOverlayRenderer.js, DEMTileRenderer
 * setOverlayTexture; Kaveh, GeoTIFF step 6 [5/8]–[7/8]): a draped picture is
 * drawn on the terrain's overlay whole, clear around it, the terrain keeping
 * its colours there (no tile fetched); the terrain takes one draped overlay,
 * painted by the shown draped layer highest in the Outliner (the latest made
 * among equals); on the globe a draped layer shows on its own sphere segment,
 * whose outward faces only are drawn (its far half, drawn after the terrain's
 * depth clear, showed mirrored over its near half: Kaveh's visual check).
 * The terrain is a stand-in recording what it is given.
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
        /** A terrain stand-in: its DEM renderer records every overlay it is given */
        window.terrain = () => {
            const calls = [];
            const uniforms = { overlayTexture: { value: null } };
            const dem = {
                calls,
                planeMaterial: { uniforms },
                _isSettled: true,
                setOverlayTexture(tex, opacity, bounds, keepGround) {
                    uniforms.overlayTexture.value = tex;
                    calls.push({ tex, opacity, bounds, keepGround });
                },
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
        // The composite: square over the terrain's width (7°), rows from the south
        const b = last.bounds;
        const ctx = layer.renderer._tileCanvas.getContext('2d');
        const at = (lon, lat) => {
            const x = Math.floor(((lon - b.west) / (b.east - b.west)) * 2048);
            const y = Math.floor(((lat - b.south) / (b.north - b.south)) * 2048);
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
        // Planar: no plane of its own; its sphere segment kept for the globe
        plane: false,
        sphere: true,
        // Removed: the terrain bare
        left: null,
    });
});

test('the terrain takes one draped overlay: the shown one highest in the Outliner, the latest among equals', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { dem, terrain } = window.terrain();
        const a = await window.drapedPicture('a', terrain, () => [255, 0, 0, 255]);
        const b = await window.drapedPicture('b', terrain, () => [0, 0, 255, 255]);
        const state = () => [a.paintsTerrain, b.paintsTerrain, dem.calls.at(-1).tex];
        const steps = {};
        // Their composites, named (a removed layer's renderer forgets its own)
        const [ta, tb] = [a.renderer._compositeTexture, b.renderer._compositeTexture];
        const named = ([pa, pb, tex]) => [pa, pb, tex === ta ? 'a' : tex === tb ? 'b' : tex];
        steps.made = named(state());
        a.setRenderOrder(300); // dragged above b
        steps.raised = named(state());
        a.setVisible(false);
        steps.hidden = named(state());
        b.dispose();
        steps.removed = named([a.paintsTerrain, false, dem.calls.at(-1).tex]);
        a.setVisible(true);
        steps.shown = named([a.paintsTerrain, false, dem.calls.at(-1).tex]);
        a.dispose();
        return steps;
    });
    expect(r).toEqual({
        made: [false, true, 'b'],
        raised: [true, false, 'a'],
        hidden: [false, true, 'b'],
        // Neither shown: the terrain bare; shown again: its composite at once
        removed: [false, false, null],
        shown: [true, false, 'a'],
    });
});

test('on the globe a draped layer shows on its own sphere segment: a picture its own, a WMS its image', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { createWmsLayer } = await import('../../src/layers/WmsLayer.js');
        const { dem, terrain } = window.terrain();
        const picture = await window.drapedPicture('a', terrain, () => [10, 20, 30, 255]);
        picture.setProjection('spherical');
        const pictureGlobe = [picture.renderer.sphereMesh.visible, picture.renderer.sphereMaterial.map.image.width];
        picture.setProjection('planar');
        const back = picture.renderer.sphereMesh.visible;
        picture.dispose();

        // A WMS layer draped: on the globe, its server's image of its box (GetMap stubbed)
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
        const asked = [];
        wms.renderer._loadImage = async (url) => {
            asked.push(new URL(url).searchParams.get('WIDTH'));
            const image = document.createElement('canvas');
            image.width = 8;
            image.height = 4;
            return image;
        };
        wms.setViewport({ lonMin: -1, lonMax: 6, latMin: 6, latMax: 12, scaleX: 1, scaleZ: 1 });
        wms.setVisible(true);
        const keepGround = dem.calls.at(-1).keepGround;
        wms.setProjection('spherical');
        await new Promise((resolve) => setTimeout(resolve, 50));
        const out = {
            pictureGlobe,
            back,
            keepGround,
            wmsGlobe: [wms.renderer.sphereMesh.visible, wms.renderer.sphereMaterial.map.image.width],
            // Its box at 512 pixels wide: one GetMap
            getMap: asked.includes('512'),
        };
        wms.dispose();
        return out;
    });
    expect(r).toEqual({ pictureGlobe: [true, 4], back: false, keepGround: false, wmsGlobe: [true, 8], getMap: true });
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
        const dem = { planeMaterial: plane, _cpuMaterial: plane, _atlasMaterial: atlas, metadata: null };
        const set = (...args) => DEMTileRenderer.prototype.setOverlayTexture.call(dem, ...args);
        const keeps = () => [plane.uniforms.overlayKeepsGround.value, atlas.uniforms.overlayKeepsGround.value];
        const texture = {};
        const out = {};
        set(texture, 0.5, { west: 0, east: 4, south: 8, north: 10 }, true);
        out.picture = keeps();
        set(texture, 0.7); // an opacity change keeps it
        out.opacity = keeps();
        set(texture, 0.7, null, false);
        out.wms = keeps();
        set(texture, 1, null, true);
        set(null);
        out.none = keeps();
        // Both fragment shaders: black under an overlay only when it does not keep the ground
        const switched = /if \(overlayOpacity > 0\.0 && overlayKeepsGround < 0\.5\) \{\s*color\.rgb = vec3\(0\.0\);/;
        out.shaders = [
            DEMTileRenderer.prototype._getFragmentShader.call(null),
            DEMTileRenderer.prototype._getAtlasFragmentShader.call(null),
        ].map((glsl) => switched.test(glsl) && glsl.includes('uniform float overlayKeepsGround;'));
        return out;
    });
    expect(r).toEqual({
        picture: [1, 1],
        opacity: [1, 1],
        wms: [0, 0],
        none: [0, 0],
        shaders: [true, true],
    });
});
