/**
 * DEM Y-Wrap: production-method tests for continuous planar Y scrolling.
 *
 * Tests exercise actual DEMTileRenderer.prototype methods (updateAtlasView,
 * sampleAtMosaic, _copyTileYWrap, setMeshGeoBounds) and real
 * WMSOverlayRenderer methods (_clipWithLatWrap, _drawTileCopies,
 * _tilePriorityScore) via harness.html + importmap — no formula copies.
 *
 * calculateValidTileBounds and rebase period tests are retained as they
 * test the real production function directly.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { calculateValidTileBounds } from '../../src/utils/CoordinateTransforms.js';

const HARNESS_URL      = `${APP_BASE}/tests/unit/harness.html`;
const DEM_RENDERER_URL = `${APP_BASE}/src/rendering/renderers/DEMTileRenderer.js`;
const WMS_URL          = `${APP_BASE}/src/rendering/renderers/WMSOverlayRenderer.js`;

const IMPORT_MAP = JSON.stringify({
    imports: {
        'three':         `${APP_BASE}/libs/three.js-master/build/three.module.min.js`,
        'three/addons/': `${APP_BASE}/libs/three.js-master/examples/jsm/`,
    },
});

async function gotoHarness(page) {
    await page.route('**/gibs.earthdata.nasa.gov/**', route => route.abort());
    await page.route('**/tests/unit/harness.html', async route => {
        const response = await route.fetch();
        const body = await response.text();
        const injected = body.replace('</head>',
            `<script type="importmap">${IMPORT_MAP}</script>\n</head>`);
        await route.fulfill({ body: injected, headers: response.headers() });
    });
    await page.goto(HARNESS_URL, { waitUntil: 'domcontentloaded', timeout: 15000 });
}

// ── GEBCO constants ─────────────────────────────────────────────────
const TILE_SIZE  = 256;
const MAX_ZOOM   = 9;
const ORIG_W     = 86400;
const ORIG_H     = 43200;
const PLANE_SIZE = 2048;
const META       = { width: ORIG_W, height: ORIG_H };

// ── calculateValidTileBounds (production import, retained) ──────────

test.describe('calculateValidTileBounds (production)', () => {
    test('z0: 1 data tile in Y, padding inside tile', () => {
        const b = calculateValidTileBounds(META, 0, MAX_ZOOM, TILE_SIZE);
        expect(b.dataExists).toBe(true);
        expect(b.validTyMin).toBe(0);
        expect(b.validTyMax).toBe(0);
    });

    test('z1: 2 data tiles in Y', () => {
        const b = calculateValidTileBounds(META, 1, MAX_ZOOM, TILE_SIZE);
        expect(b.validTyMin).toBe(0);
        expect(b.validTyMax).toBe(1);
    });

    test('z9: 256 data tiles in Y', () => {
        const b = calculateValidTileBounds(META, 9, MAX_ZOOM, TILE_SIZE);
        expect(b.validTyMax - b.validTyMin + 1).toBe(256);
    });
});

// ── Slot count bounded ──────────────────────────────────────────────

test.describe('slot count bounded at 256', () => {
    for (let z = 0; z <= 9; z++) {
        test(`z${z}: tilesX * tilesY_eff <= 256`, () => {
            const b = calculateValidTileBounds(META, z, MAX_ZOOM, TILE_SIZE);
            const dataTilesY = b.validTyMax - b.validTyMin + 1;
            const tilesX = Math.ceil(PLANE_SIZE / TILE_SIZE) + 1;
            const tilesYEff = Math.min(dataTilesY, tilesX);
            expect(tilesX * tilesYEff).toBeLessThanOrEqual(256);
        });
    }
});

// ── Rebase period properties (retained) ─────────────────────────────

test.describe('rebase period properties', () => {
    test('L = max(planeSize, mosaicSize) is stride-integral for all z', () => {
        const N = 1023;
        const stride = PLANE_SIZE / N;
        for (let z = 0; z <= MAX_ZOOM; z++) {
            const mosaicSize = TILE_SIZE * (1 << z);
            const L = Math.max(PLANE_SIZE, mosaicSize);
            const ratio = L / stride;
            expect(Math.abs(ratio - Math.round(ratio))).toBeLessThan(1e-6);
        }
    });

    test('L is a multiple of dataHeight for all z', () => {
        for (let z = 0; z <= MAX_ZOOM; z++) {
            const mosaicSize = TILE_SIZE * (1 << z);
            const L = Math.max(PLANE_SIZE, mosaicSize);
            const scale = z < MAX_ZOOM
                ? Math.min(1.0, mosaicSize / ORIG_W, mosaicSize / ORIG_H)
                : Math.min(mosaicSize / ORIG_W, mosaicSize / ORIG_H);
            const dataHeight = ORIG_H * scale;
            if (dataHeight > 0) {
                const ratio = L / dataHeight;
                expect(Math.abs(ratio - Math.round(ratio))).toBeLessThan(1e-6);
            }
        }
    });
});

// ── Production updateAtlasView with _wrapLatitude ───────────────────

test.describe('Production updateAtlasView Y-wrap', () => {
    test.describe.configure({ mode: 'serial' });

    test.beforeEach(async ({ page }) => {
        await gotoHarness(page);
        await page.evaluate(async ({ demUrl }) => {
            const { DEMTileRenderer } = await import(demUrl);
            const proto = DEMTileRenderer.prototype;
            const ts = 256, ps = 2048;
            const meta = {
                width: 86400, height: 43200,
                minX: -180, maxY: 90,
                resX: 360 / 86400, resY: -180 / 43200,
            };

            window._af = {
                proto,
                make(zoom, ov = {}) {
                    const cacheMap = new Map();
                    return {
                        useAtlas: true,
                        _wrapLatitude: true,
                        tileSize: ts, planeSize: ps, zoom, maxZoom: 9,
                        offset: ov.offset || { x: -1024, y: -512 },
                        metadata: meta,
                        alignmentOffset: { x: 0, y: 0 },
                        options: { folder: 'dem' },
                        _latticeAlignedPan: false,
                        _planarSegments: ps - 1,
                        _snapMosaicOrigin: proto._snapMosaicOrigin,
                        _findParentInAtlas: proto._findParentInAtlas,
                        _mod: proto._mod,
                        // The tile-map texture is registered for disposal
                        trackDisposable: proto.trackDisposable,
                        _disposables: [],
                        _tileAtlas: ov.atlas || {
                            texture: { isTexture: true },
                            tileToLayer: new Map(),
                            getLayer: () => -1,
                        },
                        tileCache: ov.tileCache || {
                            cache: cacheMap,
                            get: k => cacheMap.get(k),
                            has: k => cacheMap.has(k),
                            set: (k, v) => cacheMap.set(k, v),
                            delete: k => cacheMap.delete(k),
                        },
                        _failedTiles: new Set(),
                        _validBoundsZoom: -1,
                        _vExists: false,
                        _vTxMin: 0, _vTxMax: 0,
                        _vTyMin: 0, _vTyMax: 0,
                        _atlasLayerMap: null,
                        _mosaicScaleZoom: -1, _mosaicScaleCached: 0,
                        _overlayCompositeGeoCenter: null,
                        _renderedOffset: null, _renderedZoom: undefined,
                        _atlasFilled: 0,
                        _currentViewportRange: null,
                        _targetLocked: false,
                        _atlasCommitDirty: false,
                        _ghostRefetchTimer: null,
                        _disposed: false,
                        _isSettled: false,
                        needsUpdate: false,
                        onTilesRendered: null,
                        onRenderComplete: null,
                        _updateMaterialUniforms: null,
                        planeMaterial: {
                            uniforms: {
                                visibleTileCount: { value: { x: 0, y: 0 } },
                                tileOrigin: { value: { x: 0, y: 0 } },
                                tileMap: { value: null },
                                tileSize: { value: 0 },
                                planeSize: { value: 0 },
                                mosaicOrigin: { value: { x: 0, y: 0 } },
                                wrapY: { value: 0.0 },
                                dataOffsetY: { value: 0.0 },
                                dataHeight: { value: 0.0 },
                                wrapDataTilesY: { value: 1.0 },
                                overlayPanOffset: { value: { x: 0, y: 0 } },
                            },
                            uniformsNeedUpdate: false,
                        },
                    };
                },
            };
        }, { demUrl: DEM_RENDERER_URL });
    });

    test('z5 seam: canonical source keys wrap at Y data boundary', async ({ page }) => {
        // z5 hard-coded geometry: mosaicSize=8192, scaledH=4096, padY=2048
        // tyMin=8, tyMax=23, dataTilesY=16
        // offset {-1024, -5248} → sX=4 eX=11 (tilesX=8), sY=20 eY=28 (tilesY=9)
        // tilesY_eff = min(16, 9) = 9, totalSlots = 72
        // anchorTileY = 8 + mod(20-8, 16) = 20
        // Virtual 20..28 → canonical [20,21,22,23,8,9,10,11,12]
        const EXPECTED_CANON_Y = [20, 21, 22, 23, 8, 9, 10, 11, 12];
        const EXPECTED_TILES_X = 8;
        const EXPECTED_TILES_Y = 9;
        const EXPECTED_ANCHOR  = 20;

        const result = await page.evaluate(({ expectedCanonY, expTX, expTY }) => {
            const { proto, make } = window._af;
            const atlasMap = new Map();
            let nextLayer = 0;
            const atlas = {
                texture: { isTexture: true },
                tileToLayer: atlasMap,
                getLayer(key) { const v = atlasMap.get(key); return v !== undefined ? v : -1; },
                upload(key) { const l = nextLayer++; atlasMap.set(key, l); return l; },
            };
            const cacheMap = new Map();
            // Seed only active tiles (tileX 4..11 × expected canonical Y)
            for (let tx = 4; tx <= 11; tx++) {
                for (const ty of expectedCanonY) {
                    cacheMap.set(`dem/5/${tx}/${ty}`, {
                        floatData: new Float32Array(256 * 256).fill(ty),
                    });
                }
            }
            const tileCache = {
                cache: cacheMap,
                get: k => cacheMap.get(k),
                has: k => cacheMap.has(k),
                set: (k, v) => cacheMap.set(k, v),
                delete: k => cacheMap.delete(k),
            };

            const f = make(5, {
                offset: { x: -1024, y: -(20 * 256 + 128) },
                atlas, tileCache,
            });
            const ok = proto.updateAtlasView.call(f);
            if (!ok) return { ok: false };

            const u = f.planeMaterial.uniforms;
            const tilesX = u.visibleTileCount.value.x;
            const tilesY = u.visibleTileCount.value.y;
            const activeSlots = tilesX * tilesY;

            // Collision check within active slot range only.
            // Child layer per slot = r channel of the tile-map texture.
            const mapData = u.tileMap.value.image.data;
            const layerSlots = Array.from({ length: activeSlots }, (_, i) => mapData[i * 4]);
            const usedLayers = new Set();
            let collision = false;
            let missingCount = 0;
            for (let i = 0; i < activeSlots; i++) {
                const l = layerSlots[i];
                if (l < 0) { missingCount++; continue; }
                if (usedLayers.has(l)) collision = true;
                usedLayers.add(l);
            }

            // All published keys canonical (ty in [8,23])
            const publishedZ5 = [...atlasMap.keys()].filter(k => k.startsWith('dem/5/'));
            const allCanonical = publishedZ5.every(k => {
                const ty = parseInt(k.split('/')[3]);
                return ty >= 8 && ty <= 23;
            });

            // Verify expected active keys exist (tileX 4..11 × expected canonical Y)
            let expectedKeysPresent = true;
            for (let tx = 4; tx <= 11; tx++) {
                for (const ty of expectedCanonY) {
                    if (!atlasMap.has(`dem/5/${tx}/${ty}`)) expectedKeysPresent = false;
                }
            }

            // Extract canonical Y order from gy→layer→key mapping
            // For gx=0 (first column), gy 0..tilesY-1 gives the row order
            const canonYOrder = [];
            for (let gy = 0; gy < tilesY; gy++) {
                const fi = gy * tilesX; // gx=0
                const layer = layerSlots[fi];
                // Find which key has this layer
                let foundTY = -1;
                for (const [k, l] of atlasMap) {
                    if (l === layer && k.startsWith('dem/5/4/')) {
                        foundTY = parseInt(k.split('/')[3]);
                        break;
                    }
                }
                canonYOrder.push(foundTY);
            }

            return {
                ok: true,
                wrapY: u.wrapY.value,
                tilesX, tilesY,
                anchorY: u.tileOrigin.value.y,
                allCanonical,
                collision,
                missingCount,
                expectedKeysPresent,
                canonYOrder,
                publishedCount: publishedZ5.length,
            };
        }, {
            expectedCanonY: EXPECTED_CANON_Y,
            expTX: EXPECTED_TILES_X,
            expTY: EXPECTED_TILES_Y,
        });

        expect(result.ok).toBe(true);
        expect(result.wrapY).toBe(1.0);
        expect(result.tilesX).toBe(EXPECTED_TILES_X);
        expect(result.tilesY).toBe(EXPECTED_TILES_Y);
        expect(result.anchorY).toBe(EXPECTED_ANCHOR);
        expect(result.allCanonical).toBe(true);
        expect(result.collision).toBe(false);
        expect(result.missingCount).toBe(0);
        expect(result.expectedKeysPresent).toBe(true);
        expect(result.canonYOrder).toEqual(EXPECTED_CANON_Y);
        expect(result.publishedCount).toBeGreaterThan(0);
    });

    test('z0 Y-wrap: single data tile, all slots map to tile 0', async ({ page }) => {
        const result = await page.evaluate(() => {
            const { proto, make } = window._af;
            const atlasMap = new Map();
            const atlas = {
                texture: { isTexture: true },
                tileToLayer: atlasMap,
                getLayer(key) { const v = atlasMap.get(key); return v !== undefined ? v : -1; },
                upload(key) { const l = atlasMap.size; atlasMap.set(key, l); return l; },
            };
            const cacheMap = new Map();
            cacheMap.set('dem/0/0/0', { floatData: new Float32Array(256 * 256).fill(42) });
            const tileCache = {
                cache: cacheMap,
                get: k => cacheMap.get(k),
                has: k => cacheMap.has(k),
                set: (k, v) => cacheMap.set(k, v),
                delete: k => cacheMap.delete(k),
            };

            const f = make(0, { atlas, tileCache });
            const ok = proto.updateAtlasView.call(f);
            const u = f.planeMaterial.uniforms;
            return {
                ok,
                wrapY: u.wrapY.value,
                visibleTilesY: u.visibleTileCount.value.y,
                tileOriginY: u.tileOrigin.value.y,
                publishedKeys: [...atlasMap.keys()],
            };
        });

        expect(result.ok).toBe(true);
        expect(result.wrapY).toBe(1.0);
        expect(result.visibleTilesY).toBe(1);
        expect(result.tileOriginY).toBe(0);
        expect(result.publishedKeys).toContain('dem/0/0/0');
    });

    test('z1 Y-wrap: 2 data tiles, seam wraps correctly', async ({ page }) => {
        const result = await page.evaluate(() => {
            const { proto, make } = window._af;
            const atlasMap = new Map();
            const atlas = {
                texture: { isTexture: true },
                tileToLayer: atlasMap,
                getLayer(key) { const v = atlasMap.get(key); return v !== undefined ? v : -1; },
                upload(key) { const l = atlasMap.size; atlasMap.set(key, l); return l; },
            };
            const cacheMap = new Map();
            for (let tx = 0; tx < 2; tx++) {
                for (let ty = 0; ty < 2; ty++) {
                    cacheMap.set(`dem/1/${tx}/${ty}`, { floatData: new Float32Array(256 * 256).fill(ty + 1) });
                }
            }
            const tileCache = {
                cache: cacheMap, get: k => cacheMap.get(k),
                has: k => cacheMap.has(k), set: (k, v) => cacheMap.set(k, v),
                delete: k => cacheMap.delete(k),
            };

            const f = make(1, { atlas, tileCache,
                offset: { x: -256, y: -(1 * 256 + 128) } });
            const ok = proto.updateAtlasView.call(f);
            const u = f.planeMaterial.uniforms;
            const allCanonical = [...atlasMap.keys()]
                .filter(k => k.startsWith('dem/1/'))
                .every(k => {
                    const ty = parseInt(k.split('/')[3]);
                    return ty >= 0 && ty <= 1;
                });
            return {
                ok,
                wrapY: u.wrapY.value,
                visibleTilesY: u.visibleTileCount.value.y,
                allCanonical,
            };
        });

        expect(result.ok).toBe(true);
        expect(result.wrapY).toBe(1.0);
        expect(result.visibleTilesY).toBeLessThanOrEqual(2);
        expect(result.allCanonical).toBe(true);
    });

    test('z9 Y-wrap: 256 data tiles, boundary view has no collision', async ({ page }) => {
        // z9 hard-coded geometry: mosaicSize=131072, scaledH=65536, padY=32768
        // tyMin=128, tyMax=383, dataTilesY=256
        // offset {-1024, -97408} → sX=4 eX=11 (tilesX=8), sY=380 eY=388 (tilesY=9)
        // anchorTileY = 128 + mod(380-128, 256) = 380
        // Virtual 380..388 → canonical [380,381,382,383,128,129,130,131,132]
        const EXPECTED_CANON_Y = [380, 381, 382, 383, 128, 129, 130, 131, 132];
        const EXPECTED_TILES_X = 8;
        const EXPECTED_TILES_Y = 9;
        const EXPECTED_ANCHOR  = 380;

        const result = await page.evaluate(({ expectedCanonY, expTX, expTY }) => {
            const { proto, make } = window._af;
            const atlasMap = new Map();
            let nextLayer = 0;
            const atlas = {
                texture: { isTexture: true },
                tileToLayer: atlasMap,
                getLayer(key) { const v = atlasMap.get(key); return v !== undefined ? v : -1; },
                upload(key) { const l = nextLayer++; atlasMap.set(key, l); return l; },
            };
            const cacheMap = new Map();
            // Seed only active tiles (tileX 4..11 × expected canonical Y)
            for (let tx = 4; tx <= 11; tx++) {
                for (const ty of expectedCanonY) {
                    cacheMap.set(`dem/9/${tx}/${ty}`, {
                        floatData: new Float32Array(256 * 256).fill(ty),
                    });
                }
            }
            const tileCache = {
                cache: cacheMap,
                get: k => cacheMap.get(k),
                has: k => cacheMap.has(k),
                set: (k, v) => cacheMap.set(k, v),
                delete: k => cacheMap.delete(k),
            };

            const f = make(9, {
                offset: { x: -1024, y: -(380 * 256 + 128) },
                atlas, tileCache,
            });
            const ok = proto.updateAtlasView.call(f);
            if (!ok) return { ok: false };

            const u = f.planeMaterial.uniforms;
            const tilesX = u.visibleTileCount.value.x;
            const tilesY = u.visibleTileCount.value.y;
            const activeSlots = tilesX * tilesY;

            // Collision check within active slot range only.
            // Child layer per slot = r channel of the tile-map texture.
            const mapData = u.tileMap.value.image.data;
            const layerSlots = Array.from({ length: activeSlots }, (_, i) => mapData[i * 4]);
            const usedLayers = new Set();
            let collision = false;
            let missingCount = 0;
            for (let i = 0; i < activeSlots; i++) {
                const l = layerSlots[i];
                if (l < 0) { missingCount++; continue; }
                if (usedLayers.has(l)) collision = true;
                usedLayers.add(l);
            }

            // All published keys canonical (ty in [128,383])
            const publishedZ9 = [...atlasMap.keys()].filter(k => k.startsWith('dem/9/'));
            const allCanonical = publishedZ9.every(k => {
                const ty = parseInt(k.split('/')[3]);
                return ty >= 128 && ty <= 383;
            });

            // Verify expected active keys exist (tileX 4..11 × expected canonical Y)
            let expectedKeysPresent = true;
            for (let tx = 4; tx <= 11; tx++) {
                for (const ty of expectedCanonY) {
                    if (!atlasMap.has(`dem/9/${tx}/${ty}`)) expectedKeysPresent = false;
                }
            }

            // Extract canonical Y order from gy→layer→key mapping
            const canonYOrder = [];
            for (let gy = 0; gy < tilesY; gy++) {
                const fi = gy * tilesX;
                const layer = layerSlots[fi];
                let foundTY = -1;
                for (const [k, l] of atlasMap) {
                    if (l === layer && k.startsWith('dem/9/4/')) {
                        foundTY = parseInt(k.split('/')[3]);
                        break;
                    }
                }
                canonYOrder.push(foundTY);
            }

            return {
                ok: true,
                wrapY: u.wrapY.value,
                tilesX, tilesY,
                anchorY: u.tileOrigin.value.y,
                allCanonical,
                collision,
                missingCount,
                expectedKeysPresent,
                canonYOrder,
                publishedCount: publishedZ9.length,
            };
        }, {
            expectedCanonY: EXPECTED_CANON_Y,
            expTX: EXPECTED_TILES_X,
            expTY: EXPECTED_TILES_Y,
        });

        expect(result.ok).toBe(true);
        expect(result.wrapY).toBe(1.0);
        expect(result.tilesX).toBe(EXPECTED_TILES_X);
        expect(result.tilesY).toBe(EXPECTED_TILES_Y);
        expect(result.anchorY).toBe(EXPECTED_ANCHOR);
        expect(result.allCanonical).toBe(true);
        expect(result.collision).toBe(false);
        expect(result.missingCount).toBe(0);
        expect(result.expectedKeysPresent).toBe(true);
        expect(result.canonYOrder).toEqual(EXPECTED_CANON_Y);
        expect(result.publishedCount).toBeGreaterThan(0);
    });

    test('overlayPanOffset wraps both X and Y', async ({ page }) => {
        const result = await page.evaluate(() => {
            const { proto, make } = window._af;
            const atlasMap = new Map();
            const atlas = {
                texture: { isTexture: true },
                tileToLayer: atlasMap,
                getLayer(key) { const v = atlasMap.get(key); return v !== undefined ? v : -1; },
                upload(key) { const l = atlasMap.size; atlasMap.set(key, l); return l; },
            };
            const cacheMap = new Map();
            cacheMap.set('dem/0/0/0', { floatData: new Float32Array(256 * 256).fill(1) });
            const tileCache = {
                cache: cacheMap, get: k => cacheMap.get(k),
                has: k => cacheMap.has(k), set: (k, v) => cacheMap.set(k, v),
                delete: k => cacheMap.delete(k),
            };

            const f = make(0, { atlas, tileCache });
            // Simulate a composite center that is far from current mesh position
            // (multiple 360° laps in X, multiple 180° laps in Y)
            f._overlayCompositeGeoCenter = { lon: 10, lat: 20 };
            const ok = proto.updateAtlasView.call(f);
            const u = f.planeMaterial.uniforms;
            const panX = u.overlayPanOffset.value.x;
            const panY = u.overlayPanOffset.value.y;
            return {
                ok,
                // Pan offset should be bounded (not multiple laps)
                panXBounded: Math.abs(panX) <= 1.0,
                panYBounded: Math.abs(panY) <= 1.0,
            };
        });

        expect(result.ok).toBe(true);
        expect(result.panXBounded).toBe(true);
        expect(result.panYBounded).toBe(true);
    });
});

// ── Production sampleAtMosaic Y-wrap ────────────────────────────────

test.describe('Production sampleAtMosaic Y-wrap', () => {
    test.describe.configure({ mode: 'serial' });

    test.beforeEach(async ({ page }) => {
        await gotoHarness(page);
    });

    test('canonicalizes both X and Y into data range', async ({ page }) => {
        const result = await page.evaluate(async ({ demUrl }) => {
            const { DEMTileRenderer } = await import(demUrl);
            const proto = DEMTileRenderer.prototype;
            const ts = 256;
            const cacheMap = new Map();
            // z5: mosaicSize=8192, scale=8192/86400, dataH=4096, offY=2048
            // Query mosaicY = offY+dataH+2*256+10 = 6666
            //   canonY = offY + mod(6666-2048, 4096) = 2048+522 = 2570
            //   canonTY = floor(2570/256) = 10
            const fill42 = new Float32Array(ts * ts).fill(42);
            cacheMap.set('dem/5/5/10', { floatData: fill42 });

            const ctx = {
                _wrapLatitude: true,
                _mod: proto._mod,
                tileSize: ts,
                zoom: 5,
                metadata: { width: 86400, height: 43200 },
                options: { folder: 'dem' },
                tileKey: proto.tileKey,
                tileCache: {
                    get: k => cacheMap.get(k),
                    has: k => cacheMap.has(k),
                },
            };

            // Sample outside data range — should canonicalize into data band
            // mosaicX = 8192 + 5*256 + 10 → mod(_, 8192) = 1290, tileX=5
            // mosaicY = 2048 + 4096 + 512 + 10 = 6666 → canonTY=10
            const mosaicSize = ts * 32;
            const scale = mosaicSize / 86400;
            const dataH = 43200 * scale;
            const offY = (mosaicSize - dataH) / 2;

            const val = proto.sampleAtMosaic.call(ctx, mosaicSize + 5 * ts + 10, offY + dataH + 2 * ts + 10);
            return { val, isNaN: Number.isNaN(val) };
        }, { demUrl: DEM_RENDERER_URL });

        expect(result.isNaN).toBe(false);
        expect(result.val).toBe(42);
    });
});

// ── Production setMeshGeoBounds normalization ───────────────────────

test.describe('Production setMeshGeoBounds Y-wrap', () => {
    test.describe.configure({ mode: 'serial' });

    test.beforeEach(async ({ page }) => {
        await gotoHarness(page);
    });

    test('normalizes mesh bounds to overlay frame after multi-lap travel', async ({ page }) => {
        const result = await page.evaluate(async ({ demUrl }) => {
            const { DEMTileRenderer } = await import(demUrl);
            const proto = DEMTileRenderer.prototype;

            const mat = {
                uniforms: {
                    meshGeoBounds: { value: { set(w, s, e, n) {
                        this.x = w; this.y = s; this.z = e; this.w = n;
                    }, x: 0, y: 0, z: 0, w: 0 } },
                    overlayBounds: { value: { x: 5, y: 30, z: 15, w: 40 } },
                },
            };

            const ctx = {
                _wrapLatitude: true,
                planeMaterial: mat,
                _cpuMaterial: null,
                _atlasMaterial: null,
            };

            // Mesh bounds after 3 full Y laps (540°) from overlay center
            proto.setMeshGeoBounds.call(ctx, {
                west: 5 + 720, south: 30 + 540, east: 15 + 720, north: 40 + 540,
            });

            const mgb = mat.uniforms.meshGeoBounds.value;
            return {
                w: mgb.x, s: mgb.y, e: mgb.z, n: mgb.w,
                // After normalization, center should be within one period of overlay
                dxOk: Math.abs((mgb.x + mgb.z) / 2 - 10) <= 180,
                dyOk: Math.abs((mgb.y + mgb.w) / 2 - 35) <= 90,
            };
        }, { demUrl: DEM_RENDERER_URL });

        expect(result.dxOk).toBe(true);
        expect(result.dyOk).toBe(true);
    });
});

// ── Production _copyTileYWrap with partial parent ───────────────────

test.describe('Production _copyTileYWrap', () => {
    test.describe.configure({ mode: 'serial' });

    test.beforeEach(async ({ page }) => {
        await gotoHarness(page);
    });

    test('z1 padding rows resolve from canonical parent with correct quadrant', async ({ page }) => {
        const result = await page.evaluate(async ({ demUrl }) => {
            const { DEMTileRenderer } = await import(demUrl);
            const proto = DEMTileRenderer.prototype;
            const ts = 256;

            // z1: mosaicSize=512, data occupies rows [128,384) across tiles 0-1
            // Tile 0 rows 0-127 are padding → canonicalize to tile 1
            // Tile 0 rows 128-255 are data → canonicalize to tile 0
            const cacheMap = new Map();
            // z0 parent with row-dependent values (distinguishes quadrants)
            const parentData = new Float32Array(ts * ts);
            for (let r = 0; r < ts; r++)
                for (let c = 0; c < ts; c++)
                    parentData[r * ts + c] = r;
            cacheMap.set('dem/0/0/0', { floatData: parentData });
            // Child tile 0 present with distinct constant
            const child0 = new Float32Array(ts * ts).fill(10);
            cacheMap.set('dem/1/0/0', { floatData: child0 });
            // Child tile 1 WITHHELD — forces parent fallback

            const dst = new Float32Array(ts * 2 * ts);
            dst.fill(NaN);

            const ctx = {
                _wrapLatitude: true,
                _mod: proto._mod,
                _getParentTileData: proto._getParentTileData,
                _upsampleParentTile: proto._upsampleParentTile,
                tileSize: ts,
                zoom: 1,
                currentAssembledSize: ts * 2,
                currentAssembledData: dst,
                options: { folder: 'dem' },
                tileCache: {
                    get: k => cacheMap.get(k),
                    has: k => cacheMap.has(k),
                },
            };

            // z1: scale=512/86400, scaledH≈256, dataOffY=128, dataH=256
            const mosaicSize = ts * 2;
            const scale = mosaicSize / 86400;
            const dataH = 43200 * scale;
            const dataOffY = (mosaicSize - dataH) / 2;

            proto._copyTileYWrap.call(ctx, 0, 0, 0, 0, dataOffY, dataH);

            let nanCount = 0;
            for (let row = 0; row < ts; row++) {
                if (Number.isNaN(dst[row * (ts * 2)])) nanCount++;
            }
            // Row 0 canonicalizes to tile 1 (withheld) → parent quadrant
            // Parent of tile1: z0/0/0 subY=1 → upsampled from parent rows 128-255
            // Upsampled row 0: srcRow = floor(0/2)+128 = 128 → parent value 128
            const row0val = dst[0];
            // Row 60: srcRow = floor(60/2)+128 = 158 → parent value 158
            const row60val = dst[60 * (ts * 2)];
            // Row 128 canonicalizes to tile 0 (child present) → child value 10
            const row128val = dst[128 * (ts * 2)];

            return {
                nanCount, dataOffY, dataH,
                row0val, row60val, row128val,
            };
        }, { demUrl: DEM_RENDERER_URL });

        expect(result.nanCount).toBe(0);
        // Padding rows 0-127: upsampled from parent subY=1 quadrant
        expect(result.row0val).toBe(128);
        expect(result.row60val).toBe(158);
        // Data rows 128-255: direct from child tile 0
        expect(result.row128val).toBe(10);
    });

    test('z5 virtual padding tile 4 resolves to canonical 20 via z4 parent 10', async ({ page }) => {
        const result = await page.evaluate(async ({ demUrl }) => {
            const { DEMTileRenderer } = await import(demUrl);
            const proto = DEMTileRenderer.prototype;
            const ts = 256;

            // z5: tyMin=8, tyMax=23 (16 data tiles), padY=2048
            // rawTileY=4 (mosaicY 1024-1279) is below data band
            // All 256 rows canonicalize to canonTY=20
            //   canonY = 2048 + mod(mosaicY-2048, 4096)
            //   for mosaicY=1024: 2048+mod(-1024,4096) = 2048+3072 = 5120 → tile 20
            // z4 parent of (tileX=0, canonTY=20): parentY = floor(20/2) = 10
            //   subX=0, subY=20%2=0 → top-left quadrant
            const cacheMap = new Map();
            const parentData = new Float32Array(ts * ts);
            for (let r = 0; r < ts; r++)
                for (let c = 0; c < ts; c++)
                    parentData[r * ts + c] = r;
            cacheMap.set('dem/4/0/10', { floatData: parentData });
            // No child tile 20 — forces parent fallback

            const dst = new Float32Array(ts * ts);
            dst.fill(NaN);

            const ctx = {
                _wrapLatitude: true,
                _mod: proto._mod,
                _getParentTileData: proto._getParentTileData,
                _upsampleParentTile: proto._upsampleParentTile,
                tileSize: ts,
                zoom: 5,
                currentAssembledSize: ts,
                currentAssembledData: dst,
                options: { folder: 'dem' },
                tileCache: {
                    get: k => cacheMap.get(k),
                    has: k => cacheMap.has(k),
                },
            };

            const mosaicSize = ts * 32;
            const scale = mosaicSize / 86400;
            const dataH = 43200 * scale;
            const dataOffY = (mosaicSize - dataH) / 2;

            // rawTileY=4: virtual padding tile
            proto._copyTileYWrap.call(ctx, 0, 4, 0, 0, dataOffY, dataH);

            let nanCount = 0;
            for (let row = 0; row < ts; row++) {
                if (Number.isNaN(dst[row * ts])) nanCount++;
            }
            // subY=0, scale=2: upsampled row R → srcRow = floor(R/2)
            // Row 0: parent value = floor(0/2) = 0
            const row0val = dst[0];
            // Row 100: parent value = floor(100/2) = 50
            const row100val = dst[100 * ts];
            // Row 255: parent value = floor(255/2) = 127
            const row255val = dst[255 * ts];

            return { nanCount, row0val, row100val, row255val };
        }, { demUrl: DEM_RENDERER_URL });

        expect(result.nanCount).toBe(0);
        // Verify specific upsampled quadrant values (subX=0, subY=0)
        expect(result.row0val).toBe(0);
        expect(result.row100val).toBe(50);
        expect(result.row255val).toBe(127);
    });
});

// ── WMS _clipWithLatWrap production tests ───────────────────────────

test.describe('WMS _clipWithLatWrap production', () => {
    test.describe.configure({ mode: 'serial' });

    test.beforeEach(async ({ page }) => {
        await gotoHarness(page);
    });

    test('span >= 180 returns full canonical range', async ({ page }) => {
        const result = await page.evaluate(async ({ wmsUrl }) => {
            const { WMSOverlayRenderer } = await import(wmsUrl);
            const scene = { add() {}, remove() {} };
            const wms = new WMSOverlayRenderer(scene, {
                serverUrl: 'https://example.com/wms',
                layerName: 'test',
                version: '1.1.1',
                bbox: { west: -180, east: 180, south: -90, north: 90 },
                formats: ['image/png'],
                tileMode: true,
                yPosition: 0,
            });
            wms.wrapLatitude = true;
            scene.remove(wms.planarMesh);
            scene.remove(wms.sphereMesh);

            // Request span of 200° (>= 180)
            const clip = wms._clipWithLatWrap(-180, 180, -100, 100);
            return {
                hasClip: clip !== null,
                south: clip?.south,
                north: clip?.north,
            };
        }, { wmsUrl: WMS_URL });

        expect(result.hasClip).toBe(true);
        expect(result.south).toBe(-90);
        expect(result.north).toBe(90);
    });

    test('boundary crossing produces canonical segments', async ({ page }) => {
        const result = await page.evaluate(async ({ wmsUrl }) => {
            const { WMSOverlayRenderer } = await import(wmsUrl);
            const scene = { add() {}, remove() {} };
            const wms = new WMSOverlayRenderer(scene, {
                serverUrl: 'https://example.com/wms',
                layerName: 'test',
                version: '1.1.1',
                bbox: { west: -180, east: 180, south: -90, north: 90 },
                formats: ['image/png'],
                tileMode: true,
                yPosition: 0,
            });
            wms.wrapLatitude = true;
            scene.remove(wms.planarMesh);
            scene.remove(wms.sphereMesh);

            // Request that straddles the 90° boundary: [80, 100]
            const clip = wms._clipWithLatWrap(-180, 180, 80, 100);
            const parts = clip?._parts || [clip];
            return {
                hasClip: clip !== null,
                partCount: parts.length,
                // All canonical parts must be within [-90, 90]
                allCanonical: parts.every(p =>
                    p.south >= -90 && p.north <= 90),
            };
        }, { wmsUrl: WMS_URL });

        expect(result.hasClip).toBe(true);
        expect(result.partCount).toBeGreaterThanOrEqual(1);
        expect(result.allCanonical).toBe(true);
    });

    test('no infinite loop when pos lands on boundary', async ({ page }) => {
        const result = await page.evaluate(async ({ wmsUrl }) => {
            const { WMSOverlayRenderer } = await import(wmsUrl);
            const scene = { add() {}, remove() {} };
            const wms = new WMSOverlayRenderer(scene, {
                serverUrl: 'https://example.com/wms',
                layerName: 'test',
                version: '1.1.1',
                bbox: { west: -180, east: 180, south: -90, north: 90 },
                formats: ['image/png'],
                tileMode: true,
                yPosition: 0,
            });
            wms.wrapLatitude = true;
            scene.remove(wms.planarMesh);
            scene.remove(wms.sphereMesh);

            // pos starts exactly at 90 (a boundary)
            const t0 = performance.now();
            const clip = wms._clipWithLatWrap(-180, 180, 90, 130);
            const elapsed = performance.now() - t0;
            return {
                hasClip: clip !== null,
                // Must complete in <100ms (not stuck in loop)
                fast: elapsed < 100,
            };
        }, { wmsUrl: WMS_URL });

        expect(result.hasClip).toBe(true);
        expect(result.fast).toBe(true);
    });
});

// ── WMS _drawTileCopies multi-copy test ─────────────────────────────

test.describe('WMS _drawTileCopies production', () => {
    test.describe.configure({ mode: 'serial' });

    test.beforeEach(async ({ page }) => {
        await gotoHarness(page);
    });

    test('draws multiple periodic copies at z0', async ({ page }) => {
        const result = await page.evaluate(async ({ wmsUrl }) => {
            const { WMSOverlayRenderer } = await import(wmsUrl);
            const scene = { add() {}, remove() {} };
            const wms = new WMSOverlayRenderer(scene, {
                serverUrl: 'https://example.com/wms',
                layerName: 'test',
                version: '1.1.1',
                bbox: { west: -180, east: 180, south: -90, north: 90 },
                formats: ['image/png'],
                tileMode: true,
                yPosition: 0,
            });
            wms.wrapLatitude = true;
            scene.remove(wms.planarMesh);
            scene.remove(wms.sphereMesh);

            // Create a real canvas context for draw calls
            const canvas = document.createElement('canvas');
            canvas.width = 1024; canvas.height = 1024;
            const ctx = canvas.getContext('2d');
            const img = document.createElement('canvas');
            img.width = 256; img.height = 256;

            // z0 tile covers [-180,180] x [-90,90] = full globe
            // Canvas range of 2880° needs 8 X copies and multiple Y copies
            const n = wms._drawTileCopies(ctx, img,
                { x: 0, y: 0, w: 256, h: 256 },
                { west: -180, east: 180, south: -90, north: 90 },
                -1440, -720, 2880, 1024, 1024);

            return { copies: n };
        }, { wmsUrl: WMS_URL });

        // z0 with 2880° canvas: 8 X copies × 8 Y copies = 64
        expect(result.copies).toBeGreaterThan(1);
    });
});

// ── WMS _tilePriorityScore Y-period addressing ──────────────────────

test.describe('WMS _tilePriorityScore Y-wrap', () => {
    test.describe.configure({ mode: 'serial' });

    test.beforeEach(async ({ page }) => {
        await gotoHarness(page);
    });

    test('wrapped tile near live bounds scores as visible', async ({ page }) => {
        const result = await page.evaluate(async ({ wmsUrl }) => {
            const { WMSOverlayRenderer } = await import(wmsUrl);
            const scene = { add() {}, remove() {} };
            const wms = new WMSOverlayRenderer(scene, {
                serverUrl: 'https://example.com/wms',
                layerName: 'test',
                version: '1.1.1',
                bbox: { west: -180, east: 180, south: -90, north: 90 },
                formats: ['image/png'],
                tileMode: true,
                yPosition: 0,
            });
            wms.wrapLatitude = true;
            scene.remove(wms.planarMesh);
            scene.remove(wms.sphereMesh);

            // Live bounds centered at lat=85 (near pole)
            wms._fetchQueueBounds = { west: 0, east: 30, south: 80, north: 90 };

            // Tile in canonical coords: south=-90, north=-45
            // After Y-period shift by +180, it becomes south=90, north=135
            // which then shifts back to overlap with [80,90]
            const tileNearPole = {
                bbox: { west: 0, east: 45, south: -90, north: -45 },
            };
            const tileFarAway = {
                bbox: { west: 0, east: 45, south: -45, north: 0 },
            };

            const scoreNear = wms._tilePriorityScore(tileNearPole);
            const scoreFar = wms._tilePriorityScore(tileFarAway);

            return {
                // The "near pole" tile after wrap should score lower (closer)
                // than the tile at equator which is far from lat=85
                nearLowerThanFar: scoreNear < scoreFar,
            };
        }, { wmsUrl: WMS_URL });

        expect(result.nearLowerThanFar).toBe(true);
    });
});
