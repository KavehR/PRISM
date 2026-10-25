/**
 * Draped WMS overlays (WmsLayer.js, WMSOverlayRenderer.js, DEMTileRenderer
 * setOverlayTexture / setGlobeOverlay; Kaveh, GeoTIFF step 6 [5/8]–[6/8] and
 * the globe-drape pass): a draped picture is drawn on the terrain's overlay
 * whole, clear around it, the terrain keeping its colours there (no tile
 * fetched); the terrain takes one draped overlay, painted by the shown draped
 * layer highest in the Outliner (the latest made among equals), on the plane
 * and on the globe; on the globe a draped layer is one image of its whole box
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
        // No plane or sphere segment of its own: painted on the terrain, plane and globe
        plane: false,
        sphere: false,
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

test('the globe takes one draped overlay too: the shown one highest in the Outliner; none shown, the globe bare', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { dem, terrain } = window.terrain();
        const a = await window.drapedPicture('a', terrain, () => [255, 0, 0, 255]);
        const b = await window.drapedPicture('b', terrain, () => [0, 0, 255, 255]);
        a.setProjection('spherical');
        b.setProjection('spherical');
        // Whose image the globe shows (a layer's globe image is made when it first paints)
        const shown = () => {
            const tex = dem.globeCalls.at(-1).tex;
            if (!tex) return null;
            return tex === a.renderer._globeTexture ? 'a' : tex === b.renderer._globeTexture ? 'b' : 'other';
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
    expect(r).toEqual({ made: 'b', raised: 'a', hidden: 'b', none: null });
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
