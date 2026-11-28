/**
 * The per-tile drape (Kaveh 2026-11-14, "per-tile drape"; src/layers/DrapeTiles.js, src/rendering/DrapeAtlas.js):
 * draped layers that come in tiles are read tile by tile in the terrain's shader. The overlay grid found from
 * the terrain's mosaic pixels (the heights' own coordinate); each layer's level one finer than the terrain's,
 * lowered together until their tiles fit the atlas (the whole world at level 5); a map per layer of its tiles'
 * slots, else a parent's; a coarse level whole first when there are many tiles; the tiles kept premultiplied
 * with their mipmaps; no picture made on the plane. On the globe (Kaveh 2026-11-14, "Globe too, after the
 * plane") the same tiles, each layer's whole box at the globe's level plus one, found in the globe's shader from
 * longitude and latitude (GLSL 3), no seam at 180°, the tiles facing the camera asked for first, no globe
 * picture. The terrain is a stand-in recording what it is given.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const IMPORT_MAP = JSON.stringify({ imports: { three: `${APP_BASE}/libs/three.js-master/build/three.module.min.js` } });

/** GEBCO 2024's grid (data/GEBCO_2024_metadata.json): 15 arc-seconds, the world from 180°W, 90°N */
const GEBCO = { minX: -180, maxY: 90, resX: 1 / 240, resY: -1 / 240, width: 86400, height: 43200 };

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

test("the overlay grid from the terrain's mosaic pixels: GEBCO's own grid, its rows centred, its alignment shift", async ({
    page,
}) => {
    const r = await page.evaluate(async (gebco) => {
        const { drapeAffine } = await import('../../src/layers/DrapeTiles.js');
        const dem = { metadata: gebco, tileSize: 256, alignmentOffset: { x: -1, y: -1 } };
        // To 9 decimals: the grid's divisions by 86400 columns are not exact in binary
        const round = (v) => +v.toFixed(9);
        const at = (a, x, y) => [round(a.cx + x * a.sx), round(a.cy + y * a.sy)];
        const z5 = drapeAffine(dem, 5, 5);
        // A regional pyramid: 10°E–20°E, 45°N–50°N at 0.01°, its 1000 × 500 columns in a 1024 mosaic at zoom 2
        const regional = {
            metadata: { minX: 10, maxY: 50, resX: 0.01, resY: -0.01, width: 1000, height: 500 },
            tileSize: 256,
        };
        const reg = drapeAffine(regional, 2, 4);
        const k = 16 / 360;
        // Its source column 100, row 50 (11°E, 49.5°N) lies at mosaic pixel (102.4, 307.2): rows centred (offset 256)
        const [gx, gy] = at(reg, 102.4, 307.2);
        return {
            z5: [z5.sx, z5.sy, z5.cx, z5.cy].map(round),
            // GEBCO tile (5, 16, 12)'s middle: overlay tile (5, 16, 4), its middle (the rows offset by 2^5 / 4)
            middle: at(z5, 16.5 * 256, 12.5 * 256),
            // One level finer than the terrain: two overlay cells per GEBCO tile
            z6l7: (({ sx, cy }) => [sx, cy].map(round))(drapeAffine(dem, 6, 7)),
            // At zoom 9 the alignment of -1 source column is 2 mosaic pixels: the grid starts 2 pixels in
            z9: (({ cx, sx }) => cx / sx)(drapeAffine(dem, 9, 10)),
            regional: [Math.abs(gx - 191 * k) < 1e-9, Math.abs(gy - 40.5 * k) < 1e-9],
        };
    }, GEBCO);
    expect(r).toEqual({
        z5: [1 / 256, 1 / 256, 0, -8],
        middle: [16.5, 4.5],
        z6l7: [1 / 128, -32],
        z9: 2,
        regional: [true, true],
    });
});

test("the globe's grid from longitude and latitude: x from 180°W, y from 90°N, square cells", async ({ page }) => {
    const r = await page.evaluate(async () => {
        const { globeAffine } = await import('../../src/layers/DrapeTiles.js');
        const a = globeAffine(5);
        const at = (lon, lat) => [+(a.cx + lon * a.sx).toFixed(9), +(a.cy + lat * a.sy).toFixed(9)];
        return {
            affine: [a.cx, a.sx, a.cy, a.sy].map((v) => +v.toFixed(9)),
            corners: [at(-180, 90), at(180, -90)],
            // 0°E 0°N: the middle; 11.25°E 11.25°N: one cell east and up
            middle: at(0, 0),
            cell: at(11.25, 11.25),
        };
    });
    expect(r).toEqual({
        affine: [16, +(32 / 360).toFixed(9), 8, -(32 / 360).toFixed(9)],
        corners: [
            [0, 0],
            [32, 16],
        ],
        middle: [16, 8],
        cell: [17, 7],
    });
});

test('the cells under a box: columns past 180° kept as they run, rows within the world', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const { gridWindow } = await import('../../src/layers/DrapeTiles.js');
        return {
            world: gridWindow(5, 0, 0, 32, 16),
            // The square plane's rows north of 90°N and south of 90°S: none
            squarePlane: gridWindow(5, 0, -8, 32, 24),
            // West of 180°W: columns -2 and -1 (the world's last two)
            pastDateLine: gridWindow(3, -1.5, 1, 2.5, 3),
            // An edge on a column line give or take the grid's rounding (2048 × 1/128 computed): no column past it
            rounded: gridWindow(4, 0, 0, 16.0000000000004, 8.0000000000002),
            // Below the world's last row
            none: gridWindow(3, 0, 5, 1, 6),
        };
    });
    expect(r).toEqual({
        world: { x0: 0, y0: 0, cols: 32, rows: 16 },
        squarePlane: { x0: 0, y0: 0, cols: 32, rows: 16 },
        pastDateLine: { x0: -2, y0: 1, cols: 5, rows: 2 },
        rounded: { x0: 0, y0: 0, cols: 16, rows: 8 },
        none: null,
    });
});

test("each layer's level: one finer than the terrain, Data Resolution's pick, its deepest; lowered together until they fit", async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { drapeLevels } = await import('../../src/layers/DrapeTiles.js');
        const room = 1536 - 16;
        // Tiles under the whole world per level: Blue Marble everywhere, the Depth colours by their indexes
        const world = (byLevel) => (level) => byLevel[level] ?? 2 ** level * 2 ** (level - 1);
        const blueMarble = { maxZoom: 8, count: world({}) };
        const recorded = { maxZoom: 9, count: world({ 6: 371, 5: 174 }) };
        const potential = { maxZoom: 9, count: world({ 6: 461, 5: 198 }) };
        // A view 180° × 90° wide: Blue Marble's 33 × 17 at level 6
        const half = { maxZoom: 8, count: (level) => (level === 6 ? 561 : 2 ** (2 * level - 3)) };
        return {
            // C6 at the whole world (terrain level 5): 2880 tiles at level 6, 884 at level 5
            c6World: drapeLevels(5, [blueMarble, recorded, potential], room),
            blueMarbleWorld: drapeLevels(5, [blueMarble], room),
            blueMarbleHalf: drapeLevels(5, [half], room),
            narrow: drapeLevels(6, [{ maxZoom: 8, count: () => 289 }], room),
            picked: drapeLevels(6, [{ maxZoom: 8, pick: 8, count: () => 1100 }], room),
            pickedPastDeepest: drapeLevels(6, [{ maxZoom: 8, pick: 10, count: () => 300 }], room),
            shallowPyramid: drapeLevels(6, [{ maxZoom: 3, count: () => 10 }], room),
            // The finest lowered first: Blue Marble from 7 to 5 (256, 64, 16 tiles) before the pyramid's 4 moves
            finestFirst: drapeLevels(
                6,
                [
                    { maxZoom: 8, count: (l) => 4 ** (l - 3) },
                    { maxZoom: 4, count: () => 30 },
                ],
                50
            ),
            neverBelowOne: drapeLevels(5, [{ maxZoom: 8, count: () => 10000 }], room),
        };
    });
    expect(r).toEqual({
        c6World: [5, 5, 5],
        blueMarbleWorld: [5],
        blueMarbleHalf: [6],
        narrow: [7],
        picked: [8],
        pickedPastDeepest: [8],
        shallowPyramid: [3],
        finestFirst: [5, 4],
        neverBelowOne: [1],
    });
});

test("a layer's map: its tile's slot, else its nearest parent's and the levels up, none where it has no tile", async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { fillDrapeMap } = await import('../../src/layers/DrapeTiles.js');
        // Level 3: columns 6, 7, 8 (= 0), 9 (= 1); rows 1, 2
        const win = { x0: 6, y0: 1, cols: 4, rows: 2 };
        const held = new Map([
            ['3/6/1', 10],
            ['3/0/1', 11], // column 8, the world's first again
            ['1/1/0', 20], // level 1 east half: columns 4–7 at level 3, rows 0–3
            ['1/0/0', 21], // level 1 west half
            ['2/3/1', 22], // level 2: columns 6–7, rows 2–3 at level 3
        ]);
        const slotOf = (level, x, y) => held.get(`${level}/${x}/${y}`) ?? -1;
        // The layer has no tile at column 9 (= 1), row 1
        const has = (level, x, y) => !(level === 3 && x === 1 && y === 1);
        const data = new Float32Array(4 * 2 * 4);
        const used = new Set();
        fillDrapeMap(data, 4, 0, win, 3, slotOf, has, used);
        const cell = (c, r) => [...data.subarray((r * 4 + c) * 4, (r * 4 + c) * 4 + 3)];
        return {
            row1: [0, 1, 2, 3].map((c) => cell(c, 0)),
            row2: [0, 1, 2, 3].map((c) => cell(c, 1)),
            used: [...used].sort((a, b) => a - b),
        };
    });
    expect(r).toEqual({
        // Its tile; its level-1 parent two levels up; column 8 = the world's column 0, held; column 9 has no tile
        row1: [
            [10, -1, 0],
            [-1, 20, 2],
            [11, -1, 0],
            [-1, -1, 0],
        ],
        // Row 2: the level-2 parent one level up (columns 6–7); columns 0–1's level-1 parent two up
        row2: [
            [-1, 22, 1],
            [-1, 22, 1],
            [-1, 21, 2],
            [-1, 21, 2],
        ],
        used: [10, 11, 20, 21, 22],
    });
});

test('per tile, the overlay renderer makes no picture: it fetches the tiles asked for (not those cached, known empty or in flight) and hands each over', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { WMSOverlayRenderer } = await import('../../src/rendering/renderers/WMSOverlayRenderer.js');
        const scene = { add() {}, remove() {} };
        const loads = [];
        const renderer = new WMSOverlayRenderer(scene, {
            layerName: 'p',
            tileMode: true,
            transparent: true,
            tileUrl: (z, x, y) => `tiles/${z}/${x}/${y}.png`,
            tileExists: (z, x) => !(z === 4 && x === 9),
        });
        renderer.isDrapeMode = true;
        renderer._vp = { lonMin: 0, lonMax: 90, latMin: 0, latMax: 90 };
        renderer._loadImage = async (url) => {
            loads.push(url);
            const tile = document.createElement('canvas');
            tile.width = tile.height = 256;
            return tile;
        };
        renderer.perTile = true;
        const arrived = [];
        renderer.onTileArrived = (tile, image) => arrived.push(`${tile.z}/${tile.x}/${tile.y} ${image.width}`);
        // Cached already: not fetched
        renderer._tileCache.set(renderer._tileKey(4, 8, 2), document.createElement('canvas'));
        const tile = (z, x, y) => ({ z, x, y, bbox: { west: 0, east: 22.5, south: 0, north: 22.5 } });
        renderer.requestTiles([tile(3, 4, 1), tile(4, 8, 2), tile(4, 9, 2), tile(4, 10, 2)], null);
        // The same asked again while in flight: not fetched twice
        renderer.requestTiles([tile(3, 4, 1), tile(4, 8, 2), tile(4, 9, 2), tile(4, 10, 2)], null);
        await new Promise((done) => setTimeout(done, 50));
        const cachedBack = !!renderer.cachedTile(4, 8, 2);
        // The terrain committed: the drape asks, the renderer itself makes nothing
        renderer.refreshFromDEM({ west: 0, east: 90, south: 0, north: 90 }, true);
        renderer.tilesKnown();
        await new Promise((done) => setTimeout(done, 50));
        const out = {
            loads,
            arrived,
            cachedBack,
            picture: [renderer._compositeTexture, renderer._tileCanvas],
        };
        renderer.dispose();
        return out;
    });
    expect(r).toEqual({
        loads: ['tiles/3/4/1.png', 'tiles/4/10/2.png'],
        arrived: ['3/4/1 256', '4/10/2 256'],
        cachedBack: true,
        picture: [null, null],
    });
});

test("the terrain's shader reads the draped tiles: the mosaic's grid coordinate before any branch, mipmapped, premultiplied, bottom to top", async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { DEMTileRenderer } = await import('../../src/rendering/renderers/DEMTileRenderer.js');
        const glsl = DEMTileRenderer.prototype._getAtlasFragmentShader.call({});
        const main = glsl.slice(glsl.indexOf('void main()'));
        return {
            uniforms: [
                'uniform highp sampler2DArray drapeAtlas;',
                'uniform highp sampler2D drapeMap;',
                'uniform int drapeCount;',
                'uniform vec4 drapeAffine;',
                'uniform vec4 drapeBox[4];',
                'uniform vec4 drapeLayer[4];',
                'uniform float drapeKeepsGround;',
            ].every((u) => glsl.includes(u)),
            // Gradients taken before the first discard (their mipmap level stays defined)
            gradientsFirst: main.indexOf('dFdx(drapeG)') > 0 && main.indexOf('dFdx(drapeG)') < main.indexOf('discard'),
            // The heights' own mosaic pixel
            sameMosaic: main.includes('mosaicOrigin.x + vUv.x * planeSize, mosaicOrigin.y + (1.0 - vUv.y) * planeSize'),
            mipmapped: glsl.includes('textureGrad(drapeAtlas, vec3(uv, slot), gdx * k, gdy * k)'),
            premultiplied:
                glsl.includes('float a = info.z * (info.w > 0.5 ? drapeLand : 1.0);') &&
                glsl.includes('color = color * (1.0 - c.a * a) + c.rgb * a;'),
            // Contours skip what the drape covers
            contours: main.includes('overlayColor.a <= 0.01 && drapeCover <= 0.01'),
        };
    });
    expect(r).toEqual({
        uniforms: true,
        gradientsFirst: true,
        sameMosaic: true,
        mipmapped: true,
        premultiplied: true,
        contours: true,
    });
});

test("the globe's shader reads them too: GLSL 3, by longitude and latitude, its gradients before any discard and without the jump at 180°", async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const THREE = await import('three');
        const { DEMTileRenderer } = await import('../../src/rendering/renderers/DEMTileRenderer.js');
        const { DrapeAtlas } = await import('../../src/rendering/DrapeAtlas.js');
        const { globeAffine } = await import('../../src/layers/DrapeTiles.js');
        const dem = new DEMTileRenderer(new THREE.Scene(), { folder: 'none' });
        dem._createSphericalMaterial();
        const material = dem.sphereMaterial;
        const vert = material.vertexShader;
        const frag = material.fragmentShader;
        const main = frag.slice(frag.indexOf('void main()'));
        const text = {
            glsl3: material.glslVersion === THREE.GLSL3,
            // Its own output and inputs: nothing of GLSL 1 left
            output: frag.includes('layout(location = 0) out vec4 fragColor;') && main.includes('fragColor = vec4('),
            noGlsl1: ![vert, frag].some((s) => /\bvarying\b|\btexture2D\b|gl_FragColor/.test(s)),
            uniforms: [
                'drapeAtlas',
                'drapeMap',
                'drapeCount',
                'drapeAffine',
                'drapeBox',
                'drapeLayer',
                'drapeKeepsGround',
            ].every((name) => name in material.uniforms),
            // The plane's function, the same text
            sameBlend: frag.includes('textureGrad(drapeAtlas, vec3(uv, slot), gdx * k, gdy * k)'),
            // Gradients from the longitude as it runs, before the first discard; the tile from the wrapped one
            gradients:
                main.includes('(vUv.x * 360.0 - 180.0) * drapeAffine.y') &&
                main.indexOf('dFdx(drapeRun)') > 0 &&
                main.indexOf('dFdx(drapeRun)') < main.indexOf('discard'),
            wrapped: main.includes('(fract(vUv.x) * 360.0 - 180.0) * drapeAffine.y'),
            contours: main.includes('overlayColor.a <= 0.01 && drapeCover <= 0.01'),
        };

        // Drawn: a globe without relief, unlit, level 1's two tiles each red in its west half and blue in its east
        // half (their 1 × 1 copies purple). Across 180° the pixels meet blue (179°E) to red (179°W): a gradient
        // from the wrapped longitude would jump a whole world there and draw purple (the coarsest copy)
        const u = material.uniforms;
        const flat = new THREE.DataTexture(new Float32Array(4), 2, 2, THREE.RedFormat, THREE.FloatType);
        flat.needsUpdate = true;
        u.displacementMap.value = flat;
        u.displacementMapSize.value.set(2, 2);
        const grey = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1);
        grey.needsUpdate = true;
        u.rampTexture.value = grey;
        u.shadingModel.value = 0;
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
        const map = new THREE.DataTexture(
            new Float32Array([slots[0], -1, 0, 0, slots[1], -1, 0, 0]),
            2,
            1,
            THREE.RGBAFormat,
            THREE.FloatType
        );
        map.minFilter = THREE.NearestFilter;
        map.magFilter = THREE.NearestFilter;
        map.needsUpdate = true;
        const a = globeAffine(1);
        dem.setDrapeTiles({
            globe: true,
            atlas: atlas.texture,
            map,
            affine: [a.cx, a.sx, a.cy, a.sy],
            keepsGround: false,
            layers: [{ x0: 0, y0: 0, cols: 2, rows: 1, row: 0, scale: 1, opacity: 1 }],
        });
        const size = 96;
        const target = new THREE.WebGLRenderTarget(size, size);
        const scene = new THREE.Scene();
        scene.add(new THREE.Mesh(new THREE.SphereGeometry(dem.sphereRadius, 256, 128), material));
        const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 100);
        // Facing 180° on the equator, then a little east each time: the line crosses pixel quads (a gradient is
        // taken within a quad of 2 × 2 pixels)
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
        // Every row blue then red, nothing else between
        return { text, rows: rows.every((row) => /^B+R+$/.test(row)), purple, errors };
    });
    expect(r).toEqual({
        text: {
            glsl3: true,
            output: true,
            noGlsl1: true,
            uniforms: true,
            sameBlend: true,
            gradients: true,
            wrapped: true,
            contours: true,
        },
        rows: true,
        purple: 0,
        errors: 0,
    });
});

test('the drape atlas keeps tiles premultiplied with their mipmaps; room is made from the least recently used tile no map shows', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const THREE = await import('three');
        const { DrapeAtlas } = await import('../../src/rendering/DrapeAtlas.js');
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 8;
        const renderer = new THREE.WebGLRenderer({ canvas });
        const gl = renderer.getContext();
        const atlas = new DrapeAtlas(renderer, 4);
        /** A tile: its left half one colour (r, g, b, a 0–255), its right half clear */
        const tile = (rgba) => {
            const t = document.createElement('canvas');
            t.width = t.height = 256;
            const ctx = t.getContext('2d');
            ctx.fillStyle = `rgba(${rgba[0]}, ${rgba[1]}, ${rgba[2]}, ${rgba[3] / 255})`;
            ctx.fillRect(0, 0, 128, 256);
            return t;
        };
        /** A texel of a slot at a mip level, read back */
        const read = (slot, level, x, y) => {
            const fb = gl.createFramebuffer();
            gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
            const tex = renderer.properties.get(atlas.texture).__webglTexture;
            gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, tex, level, slot);
            const px = new Uint8Array(4);
            gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            gl.deleteFramebuffer(fb);
            return [...px];
        };
        const slots = ['a', 'b', 'c', 'd'].map((k) => atlas.upload(k, tile([200, 100, 50, 255])));
        const half = atlas.upload('a', tile([200, 100, 50, 128])); // replaced in place
        const out = {
            capacity: atlas.capacity,
            slots,
            replaced: half === slots[0],
            // Premultiplied: the colour times its alpha
            base: read(slots[0], 0, 10, 10),
            clear: read(slots[0], 0, 200, 10),
            // The 1 × 1 copy: half the tile coloured, half clear, averaged premultiplied
            smallest: read(slots[0], 8, 0, 0),
            errors: gl.getError(),
        };
        // A map shows a and b (b the oldest of all); d used again: room comes from c, the oldest no map shows
        atlas.pin('map', [slots[0], slots[1]]);
        atlas.slot('d');
        const e = atlas.upload('e', tile([0, 0, 255, 255]));
        out.evicted = {
            e,
            cGone: !atlas.has('c'),
            aKept: atlas.has('a'),
            bKept: atlas.has('b'),
            dKept: atlas.has('d'),
        };
        // Every slot shown: no room
        atlas.pin('map', [0, 1, 2, 3]);
        out.full = atlas.upload('f', tile([0, 255, 0, 255]));
        atlas.dispose();
        renderer.dispose();
        return out;
    });
    expect(r.capacity).toBe(4);
    expect(new Set(r.slots).size).toBe(4);
    expect(r.replaced).toBe(true);
    // 200 × 128/255, 100 × 128/255, 50 × 128/255, within a level of rounding
    [100, 50, 25, 128].forEach((v, i) => expect(Math.abs(r.base[i] - v), `base ${i}`).toBeLessThanOrEqual(2));
    expect(r.clear).toEqual([0, 0, 0, 0]);
    [50, 25, 13, 64].forEach((v, i) => expect(Math.abs(r.smallest[i] - v), `smallest ${i}`).toBeLessThanOrEqual(3));
    expect(r.errors).toBe(0);
    expect(r.evicted).toEqual({ e: r.slots[2], cGone: true, aKept: true, bKept: true, dKept: true });
    expect(r.full).toBe(-1);
});

test("per tile on the terrain: a coarse level whole first, then the view's from its centre; the terrain given each layer's map, no picture", async ({
    page,
}) => {
    await page.route('**/data/test-pyramid/t/index.json', (route) => {
        // Every tile of levels 1–6
        const zooms = {};
        for (let z = 1; z <= 6; z++) zooms[z] = Array.from({ length: 2 ** z * 2 ** (z - 1) }, (_, i) => i);
        return route.fulfill({ json: { format: 'prism-tile-index/v1', zooms } });
    });
    const r = await page.evaluate(async (gebco) => {
        const THREE = await import('three');
        const { drapeAtlasFor } = await import('../../src/rendering/DrapeAtlas.js');
        const { createWmsLayer } = await import('../../src/layers/WmsLayer.js');
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 8;
        const webgl = new THREE.WebGLRenderer({ canvas });
        // A small atlas for the test (the app's holds 1536)
        const atlas = drapeAtlasFor(webgl, 200);
        // The terrain: its plane read from its GPU atlas, the whole world at zoom 3 (2048 mosaic, rows from 512)
        const calls = [];
        const material = { uniforms: {} };
        const dem = {
            _webgl: webgl,
            _atlasMaterial: material,
            planeMaterial: material,
            metadata: gebco,
            tileSize: 256,
            alignmentOffset: { x: 0, y: 0 },
            projection: 'planar',
            drapeFrame: () => ({ zoom: 3, x: 0, y: 0, size: 2048 }),
            setDrapeTiles: (state) => calls.push(state),
            overlay: [],
            setOverlayTexture(tex) {
                dem.overlay.push(tex);
            },
            setGlobeOverlay() {},
            setOverlayOpacity() {},
            globeLevel: () => 3,
            setMeshGeoBounds() {},
        };
        let notify = null;
        const terrain = {
            layer: () => ({ renderer: dem }),
            bounds: () => ({ west: -180, east: 180, south: -180, north: 180 }),
            onChange: (fn) => ((notify = fn), () => {}),
        };
        const requested = [];
        const host = { scene: { add() {}, remove() {} }, terrain, projection: () => 'planar', requestRender() {} };
        const layer = createWmsLayer(
            {
                id: 't',
                name: 't',
                dataMetadata: { bounds: { lon: [-180, 180], lat: [-90, 90] } },
                wmsMetadata: {
                    layerName: 't',
                    drapeOnTerrain: true,
                    tileMode: true,
                    transparent: true,
                    maxZoom: 6,
                    tiles: 'data/test-pyramid/t/{z}/{x}/{y}.png',
                    tileIndex: 'data/test-pyramid/t/index.json',
                },
                visualization: { opacity: 0.8 },
            },
            host
        );
        // Asked tiles recorded in order; each one colour
        const asked = layer.renderer.requestTiles.bind(layer.renderer);
        layer.renderer.requestTiles = (tiles, bounds) => {
            requested.push(tiles.map((t) => `${t.z}/${t.x}/${t.y}`));
            asked(tiles, bounds);
        };
        layer.renderer._loadImage = async () => {
            const tile = document.createElement('canvas');
            tile.width = tile.height = 256;
            tile.getContext('2d').fillRect(0, 0, 256, 256);
            return tile;
        };
        layer.setProjection('planar');
        layer.setViewport({ lonMin: -180, lonMax: 180, latMin: -90, latMax: 90, scaleX: 1, scaleZ: 1 });
        layer.setVisible(true);
        await layer.ready;
        // The terrain committed
        notify('tiles');
        for (let i = 0; i < 100 && (atlas.size < 160 || layer.renderer._tilePending.size); i++) {
            await new Promise((done) => setTimeout(done, 50));
        }
        await new Promise((done) => setTimeout(done, 300));
        const last = calls.at(-1);
        // The first plan with tiles to ask for (later ones leave out what has arrived since)
        const order = requested.find((tiles) => tiles.length > 0) ?? [];
        const map = last?.map.image;
        let shown = 0;
        for (let i = 0; i < (map?.data.length ?? 0); i += 4) if (map.data[i] >= 0) shown++;
        const out = {
            perTile: layer.renderer.perTile,
            paints: layer.paintsTerrain,
            // Level 4 (the terrain's 3 + 1): 16 × 8 tiles, 128 > 64, so level 3's 32 first
            order: [order.length, order.slice(0, 32).every((k) => k.startsWith('3/')), order[32]?.split('/')[0]],
            // The first of level 4 nearest the view's centre (0°, 0°): columns 7–8, rows 3–4
            nearest: order[32],
            uploaded: atlas.size,
            layer: last && {
                ...last.layers[0],
                affine: last.affine.map((v) => +v.toFixed(9)),
                keepsGround: last.keepsGround,
                atlas: last.atlas === atlas.texture,
            },
            shown,
            picture: [layer.renderer._tileCanvas, dem.overlay.filter((t) => t).length],
        };
        // Hidden: the terrain's tiles off
        layer.setVisible(false);
        out.hidden = calls.at(-1);
        layer.dispose();
        return out;
    }, GEBCO);
    expect(r.perTile).toBe(true);
    expect(r.paints).toBe(true);
    expect(r.order).toEqual([160, true, '4']);
    expect(['4/7/3', '4/8/3', '4/7/4', '4/8/4']).toContain(r.nearest);
    expect(r.uploaded).toBe(160);
    expect(r.layer).toEqual({
        x0: 0,
        y0: 0,
        cols: 16,
        rows: 8,
        row: 0,
        scale: 1,
        opacity: 0.8,
        landOnly: false,
        // Its colours as drawn (no ramp picked: Server Bitmap)
        recolour: [0, 0],
        // Level 4 over the zoom-3 mosaic (2048 px, its rows from 512): two cells per terrain tile
        affine: [0, 1 / 128, -4, 1 / 128],
        keepsGround: true,
        atlas: true,
    });
    // Every cell of the 16 × 8 map shows its own tile
    expect(r.shown).toBe(128);
    expect(r.picture).toEqual([null, 0]);
    expect(r.hidden).toBe(null);
});

test("per tile on the globe: its whole box at the globe's level plus one, a coarse level whole first, then from the point facing the camera; no globe picture; back on the plane the same tiles", async ({
    page,
}) => {
    await page.route('**/data/test-pyramid/g/index.json', (route) => {
        // Every tile of levels 1–6
        const zooms = {};
        for (let z = 1; z <= 6; z++) zooms[z] = Array.from({ length: 2 ** z * 2 ** (z - 1) }, (_, i) => i);
        return route.fulfill({ json: { format: 'prism-tile-index/v1', zooms } });
    });
    const r = await page.evaluate(async (gebco) => {
        const THREE = await import('three');
        const { drapeAtlasFor } = await import('../../src/rendering/DrapeAtlas.js');
        const { createWmsLayer } = await import('../../src/layers/WmsLayer.js');
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 8;
        const webgl = new THREE.WebGLRenderer({ canvas });
        const atlas = drapeAtlasFor(webgl, 200);
        // The terrain on the globe at level 3 (its plane, later: the whole world at zoom 3, a 2048 mosaic)
        const calls = [];
        const plane = { uniforms: {} };
        const dem = {
            _webgl: webgl,
            _atlasMaterial: plane,
            planeMaterial: plane,
            sphereMaterial: { uniforms: { drapeCount: { value: 0 } } },
            metadata: gebco,
            tileSize: 256,
            alignmentOffset: { x: 0, y: 0 },
            projection: 'spherical',
            globeLevel: () => 3,
            drapeFrame: () => ({ zoom: 3, x: 0, y: 0, size: 2048 }),
            setDrapeTiles: (state) => calls.push(state),
            globeOverlay: [],
            setOverlayTexture() {},
            setGlobeOverlay(tex) {
                dem.globeOverlay.push(tex);
            },
            setOverlayOpacity() {},
            setMeshGeoBounds() {},
        };
        const terrain = {
            layer: () => ({ renderer: dem }),
            bounds: () => ({ west: -180, east: 180, south: -180, north: 180 }),
            onChange: () => () => {},
        };
        // The camera over 180°, 0° (the globe at the origin, 0°E towards +Z)
        const host = {
            scene: { add() {}, remove() {} },
            terrain,
            projection: () => 'spherical',
            requestRender() {},
            camera: () => ({ position: { x: 0, y: 0, z: -3 } }),
        };
        const layer = createWmsLayer(
            {
                id: 'g',
                name: 'g',
                dataMetadata: { bounds: { lon: [-180, 180], lat: [-90, 90] } },
                wmsMetadata: {
                    layerName: 'g',
                    drapeOnTerrain: true,
                    tileMode: true,
                    transparent: true,
                    maxZoom: 6,
                    tiles: 'data/test-pyramid/g/{z}/{x}/{y}.png',
                    tileIndex: 'data/test-pyramid/g/index.json',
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
        // Its index read: the drape asks for its tiles
        await layer.ready;
        for (let i = 0; i < 100 && (atlas.size < 160 || layer.renderer._tilePending.size); i++) {
            await new Promise((done) => setTimeout(done, 50));
        }
        await new Promise((done) => setTimeout(done, 300));
        const last = calls.at(-1);
        const order = requested.find((tiles) => tiles.length > 0) ?? [];
        const shownIn = (state) => {
            const map = state?.map.image;
            let n = 0;
            for (let i = 0; i < (map?.data.length ?? 0); i += 4) if (map.data[i] >= 0) n++;
            return n;
        };
        const round = (a) => a.map((v) => +v.toFixed(9));
        const out = {
            perTile: layer.renderer.perTile,
            levels: layer.drapeTiles?.levels,
            // Level 4 (the globe's 3 + 1): 16 × 8 tiles, 128 > 64, so level 3's 32 first
            order: [order.length, order.slice(0, 32).every((k) => k.startsWith('3/')), order[32]?.split('/')[0]],
            // The first of level 4 nearest the point facing the camera (180°, 0°): columns 15 and 0, rows 3 and 4
            nearest: order[32],
            uploaded: atlas.size,
            globe: last && {
                globe: last.globe,
                ...last.layers[0],
                affine: round(last.affine),
                keepsGround: last.keepsGround,
                atlas: last.atlas === atlas.texture,
            },
            shown: shownIn(last),
            // No globe picture made or given
            picture: [layer.renderer._globeTexture, dem.globeOverlay.filter((t) => t).length],
        };
        // Back on the plane (the whole world at zoom 3): its own map of the same tiles, none fetched again
        const loadsBefore = loads;
        dem.projection = 'planar';
        layer.setProjection('planar');
        await new Promise((done) => setTimeout(done, 300));
        const flat = calls.at(-1);
        out.plane = {
            globe: flat.globe,
            ...flat.layers[0],
            affine: round(flat.affine),
            shown: shownIn(flat),
            fetched: loads - loadsBefore,
        };
        layer.dispose();
        return out;
    }, GEBCO);
    expect(r.perTile).toBe(true);
    expect(r.levels).toEqual([4]);
    expect(r.order).toEqual([160, true, '4']);
    expect(['4/15/3', '4/0/3', '4/15/4', '4/0/4']).toContain(r.nearest);
    expect(r.uploaded).toBe(160);
    expect(r.globe).toEqual({
        globe: true,
        x0: 0,
        y0: 0,
        cols: 16,
        rows: 8,
        row: 0,
        scale: 1,
        opacity: 0.8,
        landOnly: false,
        recolour: [0, 0],
        // Level 4 from longitude and latitude: 16 / 360 a degree, from 180°W and 90°N
        affine: [8, +(16 / 360).toFixed(9), 4, -(16 / 360).toFixed(9)],
        keepsGround: true,
        atlas: true,
    });
    expect(r.shown).toBe(128);
    expect(r.picture).toEqual([null, 0]);
    expect(r.plane).toEqual({
        globe: false,
        x0: 0,
        y0: 0,
        cols: 16,
        rows: 8,
        row: 0,
        scale: 1,
        opacity: 0.8,
        landOnly: false,
        recolour: [0, 0],
        affine: [0, 1 / 128, -4, 1 / 128],
        shown: 128,
        fetched: 0,
    });
});
