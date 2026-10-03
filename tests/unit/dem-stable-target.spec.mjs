/**
 * Regression tests for DEM stable-target zoom correction.
 *
 * At |lat| ~ 36.87, lodRange crosses 90 deg causing z4/z5 oscillation.
 * The fix makes dem.zoom a stable target re-evaluated only on viewScale
 * change (R/F keys), never during pan.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const HARNESS_URL      = `${APP_BASE}/tests/unit/harness.html`;
const LAYER_SYNC_URL   = `${APP_BASE}/src/app/LayerSync.js`;
const DEM_RENDERER_URL = `${APP_BASE}/src/rendering/renderers/DEMTileRenderer.js`;

const IMPORT_MAP = JSON.stringify({
    imports: {
        'three':         `${APP_BASE}/libs/three.js-master/build/three.module.min.js`,
        'three/addons/': `${APP_BASE}/libs/three.js-master/examples/jsm/`,
    },
});

async function gotoHarness(page) {
    await page.route('**/tests/unit/harness.html', async route => {
        const response = await route.fetch();
        const body = await response.text();
        const injected = body.replace('</head>',
            `<script type="importmap">${IMPORT_MAP}</script>\n</head>`);
        await route.fulfill({ body: injected, headers: response.headers() });
    });
    await page.goto(HARNESS_URL, { waitUntil: 'domcontentloaded', timeout: 15000 });
}

// ── Mock DEM + LayerSync for pan / evaluation / dirty tests ──────────

async function setupStableTarget(page) {
    await page.evaluate(async ({ syncUrl }) => {
        const { LayerSync } = await import(syncUrl);

        function createMockDEM(zoom = 4, planeSize = 2048, tileSize = 256) {
            return {
                planeMesh: { scale: { set() {} }, position: { set() {} } },
                planeMaterial: {
                    uniforms: {
                        tileAtlas: { value: null },
                        visibleTileCount: { value: { x: 0, y: 0 } },
                        tileOrigin: { value: { x: 0, y: 0 } },
                        tileLayerMap: { value: new Int32Array(256) },
                        parentLayerMap: { value: new Int32Array(256) },
                        parentZoomDiff: { value: new Int32Array(256) },
                        tileSize: { value: 0 },
                        planeSize: { value: 0 },
                        mosaicOrigin: { value: { x: 0, y: 0 } },
                    },
                    uniformsNeedUpdate: false,
                },
                metadata: {
                    width: 86400, height: 43200,
                    minX: -180, maxY: 90,
                    resX: 360 / 86400, resY: -180 / 43200,
                },
                alignmentOffset: { x: 0, y: 0 },
                planeSize,
                tileSize,
                zoom,
                _renderedZoom: zoom,
                _renderedOffset: { x: 0, y: 0 },
                _lastResolutionChangeTime: 0,
                _skipNextRender: false,
                _geoPhysSize: planeSize,
                projection: 'planar',
                offset: { x: 0, y: 0 },
                _renderCount: 0,
                _centerCalls: [],
                _viewportRanges: [],
                _geoBounds: null,
                _latticeAlignedPan: false,
                _planarSegments: planeSize - 1,

                // Stable-target properties
                useAtlas: true,
                _tileAtlas: { texture: 'mock-texture', tileToLayer: new Map() },
                _targetLocked: false,
                _atlasCommitDirty: false,
                _ghostRefetchTimer: null,
                _disposed: false,
                _isSettled: false,
                _atlasFilled: 0,
                _renderVersion: 0,

                // Tracking for assertions
                _updateAtlasViewCalls: [],
                _renderTilesCalls: 0,

                getMaxZoomForCoverage(lonRange) {
                    const z = Math.floor(Math.log2(360 / lonRange * planeSize / tileSize));
                    return Math.max(0, Math.min(9, z));
                },
                setZoomForProjection(z) {
                    this.zoom = z;
                    this._renderedOffset = { x: this.offset.x, y: this.offset.y };
                },
                setViewportRange(lon, lat) { this._viewportRanges.push({ lon, lat }); },
                centerOnLatLon(lat, lon) {
                    this._centerCalls.push({ lat, lon });
                    const ms = this.tileSize * Math.pow(2, this.zoom);
                    const scale = ms / this.metadata.width;
                    const oY = (ms - this.metadata.height * scale) / 2;
                    let col = (lon - this.metadata.minX) / this.metadata.resX;
                    col = ((col % this.metadata.width) + this.metadata.width)
                        % this.metadata.width;
                    let row = (lat - this.metadata.maxY) / this.metadata.resY;
                    row = Math.max(0, Math.min(this.metadata.height - 1, row));
                    this.offset = {
                        x: this.planeSize / 2 - col * scale,
                        y: this.planeSize / 2 - (row * scale + oY),
                    };
                },
                renderTiles() {
                    this._renderCount++;
                    this._renderTilesCalls++;
                },
                updateAtlasView(opts) {
                    if (!this.useAtlas || !this._tileAtlas || !this.metadata) return false;
                    this._updateAtlasViewCalls.push({
                        withParents: opts?.withParents === true ||
                            (this._targetLocked && this._atlasCommitDirty),
                        dirty: this._atlasCommitDirty,
                        ts: performance.now(),
                    });
                    // Production snapping identity: _renderedOffset = alignment - mosaicOrigin
                    // With zero alignment: _renderedOffset = -round(-offset)
                    const moX = Math.round(-this.offset.x);
                    const moY = Math.round(-this.offset.y);
                    this._renderedOffset = { x: -moX, y: -moY };
                    this._renderedZoom = this.zoom;
                    this.planeMaterial.uniforms.mosaicOrigin.value.x = moX;
                    this.planeMaterial.uniforms.mosaicOrigin.value.y = moY;
                    this._atlasCommitDirty = false;
                    this._isSettled = true;
                    return true;
                },
                getOffsetDelta() {
                    return {
                        dx: this.offset.x - this._renderedOffset.x,
                        dy: this.offset.y - this._renderedOffset.y,
                    };
                },
                _snapMosaicOrigin(value) {
                    if (!this._latticeAlignedPan) return Math.round(value);
                    const stride = this.planeSize / this._planarSegments;
                    return Math.round(value / stride) * stride;
                },
                setMeshGeoBounds(b) { this._geoBounds = b; },
            };
        }

        const ls = new LayerSync({}, null);
        window._st = { LayerSync, ls, createMockDEM };
    }, { syncUrl: LAYER_SYNC_URL });
}

// Diagnosis boundary coordinates
const N_A = { lat: 36.8749, lon: 13.7684 };
const N_B = { lat: 36.8590, lon: 13.7885 };
const S_A = { lat: -36.8669, lon: 94.1579 };
const S_B = { lat: -36.8862, lon: 94.1822 };

// ── Stable pan: zoom unchanged across LOD boundary ──────────────────

test.describe('Stable-target zoom across LOD boundary', () => {
    test.describe.configure({ mode: 'serial' });

    test.beforeEach(async ({ page }) => {
        await gotoHarness(page);
        await setupStableTarget(page);
    });

    test('pan from N-A to N-B at constant viewScale: zoom stays locked', async ({ page }) => {
        const result = await page.evaluate(({ nA, nB }) => {
            const { ls, createMockDEM } = window._st;
            const dem = createMockDEM(4);
            const viewScale = 30;

            const cosLatA = Math.cos(nA.lat * Math.PI / 180);
            const lodRangeA = 72 / cosLatA;

            ls.syncStandaloneDEM(dem, nA.lat, nA.lon, lodRangeA, lodRangeA * 0.75, viewScale);
            const zoomAfterInit = dem.zoom;
            const locked = dem._targetLocked;

            const cosLatB = Math.cos(nB.lat * Math.PI / 180);
            const lodRangeB = 72 / cosLatB;

            const steps = 10;
            const zooms = [];
            for (let i = 1; i <= steps; i++) {
                const t = i / steps;
                const lat = nA.lat + (nB.lat - nA.lat) * t;
                const lon = nA.lon + (nB.lon - nA.lon) * t;
                const cosLat = Math.cos(lat * Math.PI / 180);
                const lodRange = 72 / cosLat;
                ls.syncStandaloneDEM(dem, lat, lon, lodRange, lodRange * 0.75, viewScale);
                zooms.push(dem.zoom);
            }

            return {
                zoomAfterInit, locked,
                allSameZoom: zooms.every(z => z === zoomAfterInit),
                lodRangeA: lodRangeA.toFixed(3),
                lodRangeB: lodRangeB.toFixed(3),
            };
        }, { nA: N_A, nB: N_B });

        expect(result.locked).toBe(true);
        expect(result.allSameZoom).toBe(true);
    });

    test('pan from S-A to S-B at constant viewScale: zoom stays locked', async ({ page }) => {
        const result = await page.evaluate(({ sA, sB }) => {
            const { ls, createMockDEM } = window._st;
            const dem = createMockDEM(5);
            const viewScale = 30;

            const cosLatA = Math.cos(sA.lat * Math.PI / 180);
            const lodRangeA = 72 / cosLatA;

            ls.syncStandaloneDEM(dem, sA.lat, sA.lon, lodRangeA, lodRangeA * 0.75, viewScale);
            const zoomAfterInit = dem.zoom;

            const steps = 10;
            const zooms = [];
            for (let i = 1; i <= steps; i++) {
                const t = i / steps;
                const lat = sA.lat + (sB.lat - sA.lat) * t;
                const lon = sA.lon + (sB.lon - sA.lon) * t;
                const cosLat = Math.cos(lat * Math.PI / 180);
                const lodRange = 72 / cosLat;
                ls.syncStandaloneDEM(dem, lat, lon, lodRange, lodRange * 0.75, viewScale);
                zooms.push(dem.zoom);
            }

            return { zoomAfterInit, allSameZoom: zooms.every(z => z === zoomAfterInit) };
        }, { sA: S_A, sB: S_B });

        expect(result.allSameZoom).toBe(true);
    });

    test('reverse pan N-B to N-A at constant viewScale: also stable', async ({ page }) => {
        const result = await page.evaluate(({ nA, nB }) => {
            const { ls, createMockDEM } = window._st;
            const dem = createMockDEM(5);
            const viewScale = 30;

            const cosLatB = Math.cos(nB.lat * Math.PI / 180);
            const lodRangeB = 72 / cosLatB;

            ls.syncStandaloneDEM(dem, nB.lat, nB.lon, lodRangeB, lodRangeB * 0.75, viewScale);
            const initZoom = dem.zoom;

            const steps = 10;
            const zooms = [];
            for (let i = 1; i <= steps; i++) {
                const t = i / steps;
                const lat = nB.lat + (nA.lat - nB.lat) * t;
                const lon = nB.lon + (nA.lon - nB.lon) * t;
                const cosLat = Math.cos(lat * Math.PI / 180);
                const lodRange = 72 / cosLat;
                ls.syncStandaloneDEM(dem, lat, lon, lodRange, lodRange * 0.75, viewScale);
                zooms.push(dem.zoom);
            }

            return { initZoom, allSameZoom: zooms.every(z => z === initZoom) };
        }, { nA: N_A, nB: N_B });

        expect(result.allSameZoom).toBe(true);
    });
});

// ── viewScale re-evaluation ──────────────────────────────────────────

test.describe('viewScale change triggers zoom re-evaluation', () => {
    test.describe.configure({ mode: 'serial' });

    test.beforeEach(async ({ page }) => {
        await gotoHarness(page);
        await setupStableTarget(page);
    });

    test('R key (viewScale increase) re-evaluates to coarser zoom', async ({ page }) => {
        const result = await page.evaluate(({ nA }) => {
            const { ls, createMockDEM } = window._st;
            const dem = createMockDEM(5);

            const cosLat = Math.cos(nA.lat * Math.PI / 180);
            const lodRange30 = 72 / cosLat;

            ls.syncStandaloneDEM(dem, nA.lat, nA.lon, lodRange30, lodRange30 * 0.75, 30);
            const zoom30 = dem.zoom;

            const lodRange60 = 144 / cosLat;
            ls.syncStandaloneDEM(dem, nA.lat, nA.lon, lodRange60, lodRange60 * 0.75, 60);
            const zoom60 = dem.zoom;

            return { zoom30, zoom60 };
        }, { nA: N_A });

        expect(result.zoom60).toBeLessThan(result.zoom30);
    });

    test('F key (viewScale decrease) re-evaluates to finer zoom', async ({ page }) => {
        const result = await page.evaluate(({ nA }) => {
            const { ls, createMockDEM } = window._st;
            const dem = createMockDEM(4);

            const cosLat = Math.cos(nA.lat * Math.PI / 180);
            const lodRange30 = 72 / cosLat;

            ls.syncStandaloneDEM(dem, nA.lat, nA.lon, lodRange30, lodRange30 * 0.75, 30);
            const zoom30 = dem.zoom;

            const lodRange10 = 24 / cosLat;
            ls.syncStandaloneDEM(dem, nA.lat, nA.lon, lodRange10, lodRange10 * 0.75, 10);
            const zoom10 = dem.zoom;

            return { zoom30, zoom10 };
        }, { nA: N_A });

        expect(result.zoom10).toBeGreaterThan(result.zoom30);
    });
});

// ── Immediate target-domain publication ──────────────────────────────

test.describe('Immediate target-domain publication', () => {
    test.describe.configure({ mode: 'serial' });

    test.beforeEach(async ({ page }) => {
        await gotoHarness(page);
        await setupStableTarget(page);
    });

    test('zoom change triggers immediate updateAtlasView with withParents', async ({ page }) => {
        const result = await page.evaluate(({ nA }) => {
            const { ls, createMockDEM } = window._st;
            const dem = createMockDEM(4);

            const cosLat = Math.cos(nA.lat * Math.PI / 180);
            const lodRange30 = 72 / cosLat;

            ls.syncStandaloneDEM(dem, nA.lat, nA.lon, lodRange30, lodRange30 * 0.75, 30);
            dem._updateAtlasViewCalls = [];

            const lodRange10 = 24 / cosLat;
            ls.syncStandaloneDEM(dem, nA.lat, nA.lon, lodRange10, lodRange10 * 0.75, 10);

            const immediateCalls = dem._updateAtlasViewCalls.filter(c => c.withParents);
            return { hasImmediateCommit: immediateCalls.length > 0 };
        }, { nA: N_A });

        expect(result.hasImmediateCommit).toBe(true);
    });

    test('immediate commit preserves snapped residual at target-domain coverage', async ({ page }) => {
        const result = await page.evaluate(({ nA }) => {
            const { ls, createMockDEM } = window._st;
            const dem = createMockDEM(4);
            const ps = 2048, ts = 256;

            const cosLat = Math.cos(nA.lat * Math.PI / 180);
            const lodRange30 = 72 / cosLat;

            // Init at viewScale 30 (z4)
            ls.syncStandaloneDEM(dem, nA.lat, nA.lon, lodRange30, lodRange30 * 0.75, 30);

            // Change viewScale -> zoom change + immediate commit
            const lodRange10 = 24 / cosLat;
            ls.syncStandaloneDEM(dem, nA.lat, nA.lon, lodRange10, lodRange10 * 0.75, 10);

            const newZoom = dem.zoom;
            const ox = dem.offset.x;
            const oy = dem.offset.y;
            const rx = dem._renderedOffset.x;
            const ry = dem._renderedOffset.y;
            const moX = dem.planeMaterial.uniforms.mosaicOrigin.value.x;
            const moY = dem.planeMaterial.uniforms.mosaicOrigin.value.y;

            // Residual (mesh displacement vector)
            const residualX = ox - rx;
            const residualY = oy - ry;

            // Snapping identity: _renderedOffset = alignment(0) - mosaicOrigin
            const identityX = Math.abs(rx - (0 - moX));
            const identityY = Math.abs(ry - (0 - moY));

            // Target-domain coverage
            const coverage = (ps / (ts * Math.pow(2, newZoom))) * 360;
            const z4Coverage = (ps / (ts * Math.pow(2, 4))) * 360;

            return {
                newZoom,
                zoomChanged: newZoom !== 4,
                renderedZoomMatch: dem._renderedZoom === newZoom,
                residualX, residualY,
                residualNonzero: Math.abs(residualX) > 1e-10 || Math.abs(residualY) > 1e-10,
                identityX, identityY,
                identityHolds: identityX < 1e-10 && identityY < 1e-10,
                renderedOffsetNotRaw: Math.abs(rx - ox) > 1e-10 || Math.abs(ry - oy) > 1e-10,
                coverage, z4Coverage,
                targetDomainSmaller: coverage < z4Coverage,
            };
        }, { nA: N_A });

        expect(result.zoomChanged).toBe(true);
        expect(result.renderedZoomMatch).toBe(true);
        // Nonzero retained residual
        expect(result.residualNonzero).toBe(true);
        // _renderedOffset = alignment(0) - mosaicOrigin
        expect(result.identityHolds).toBe(true);
        // Not raw offset (immediate commit set it, not the fallback path)
        expect(result.renderedOffsetNotRaw).toBe(true);
        // Coverage at target-domain zoom (finer than z4)
        expect(result.targetDomainSmaller).toBe(true);
    });

    test('legacy 5-arg path does NOT trigger immediate commit', async ({ page }) => {
        const result = await page.evaluate(({ nA }) => {
            const { ls, createMockDEM } = window._st;
            const dem = createMockDEM(4);

            const cosLat = Math.cos(nA.lat * Math.PI / 180);
            const lodRange30 = 72 / cosLat;

            ls.syncStandaloneDEM(dem, nA.lat, nA.lon, lodRange30, lodRange30 * 0.75);
            dem._updateAtlasViewCalls = [];

            const lodRange10 = 24 / cosLat;
            ls.syncStandaloneDEM(dem, nA.lat, nA.lon, lodRange10, lodRange10 * 0.75);

            return {
                targetLocked: dem._targetLocked,
                immediateCommits: dem._updateAtlasViewCalls.length,
            };
        }, { nA: N_A });

        expect(result.targetLocked).toBe(false);
        expect(result.immediateCommits).toBe(0);
    });
});

// ── Production updateAtlasView ──────────────────────────────────────

test.describe('Production updateAtlasView', () => {
    test.describe.configure({ mode: 'serial' });

    test.beforeEach(async ({ page }) => {
        await gotoHarness(page);
        // Set up shared fixture factory on window._af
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
                /** Consolidated atlas fixture. Override fields via `ov`. */
                make(zoom, ov = {}) {
                    const cacheMap = new Map();
                    const tex = { isTexture: true };
                    return {
                        useAtlas: true,
                        tileSize: ts, planeSize: ps, zoom, maxZoom: 9,
                        offset: ov.offset || { x: -1024, y: -512 },
                        metadata: meta,
                        alignmentOffset: { x: 0, y: 0 },
                        options: { folder: 'dem' },
                        _latticeAlignedPan: false,
                        _planarSegments: ps - 1,
                        _snapMosaicOrigin: proto._snapMosaicOrigin,
                        _findParentInAtlas: proto._findParentInAtlas,
                        // The tile-map texture is registered for disposal
                        trackDisposable: proto.trackDisposable,
                        _disposables: [],
                        _tileAtlas: ov.atlas || {
                            texture: tex,
                            textures: [tex],
                            layersPerTexture: 2048,
                            packSide: 1,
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
                        // Default: no valid tiles (tile loop skips, commit proceeds)
                        _validBoundsZoom: zoom,
                        _vExists: ov._vExists ?? false,
                        _vTxMin: ov.txMin ?? 0, _vTxMax: ov.txMax ?? 0,
                        _vTyMin: ov.tyMin ?? 0, _vTyMax: ov.tyMax ?? 0,
                        _atlasLayerMap: null,
                        _mosaicScaleZoom: -1, _mosaicScaleCached: 0,
                        _overlayCompositeGeoCenter: null,
                        _renderedOffset: null, _renderedZoom: undefined,
                        _atlasFilled: 0,
                        _currentViewportRange: null,
                        _targetLocked: ov._targetLocked ?? false,
                        _atlasCommitDirty: ov._atlasCommitDirty ?? false,
                        _ghostRefetchTimer: null,
                        _disposed: false,
                        _isSettled: false,
                        needsUpdate: false,
                        onTilesRendered: ov.onTilesRendered ?? null,
                        onRenderComplete: ov.onRenderComplete ?? null,
                        _updateMaterialUniforms: null,
                        planeMaterial: {
                            // Same atlas uniforms as _createAtlasMaterial
                            uniforms: {
                                tileAtlas0: { value: null },
                                tileAtlas1: { value: null },
                                tileAtlas2: { value: null },
                                tileAtlas3: { value: null },
                                tileAtlas4: { value: null },
                                tileAtlas5: { value: null },
                                atlasLayersPerTex: { value: 1.0 },
                                atlasPackSide: { value: 1.0 },
                                visibleTileCount: { value: { x: 0, y: 0 } },
                                tileOrigin: { value: { x: 0, y: 0 } },
                                tileMap: { value: null },
                                tileSize: { value: 0 },
                                planeSize: { value: 0 },
                                mosaicOrigin: { value: { x: 0, y: 0 } },
                            },
                            uniformsNeedUpdate: false,
                        },
                    };
                },
            };
        }, { demUrl: DEM_RENDERER_URL });
    });

    test('useAtlas guard returns false for CPU material', async ({ page }) => {
        const result = await page.evaluate(() => {
            const { proto } = window._af;
            return { ok: proto.updateAtlasView.call({
                useAtlas: false, _tileAtlas: {}, metadata: {},
            }) };
        });
        expect(result.ok).toBe(false);
    });

    test('null _tileAtlas returns false', async ({ page }) => {
        const result = await page.evaluate(() => {
            const { proto } = window._af;
            return { ok: proto.updateAtlasView.call({
                useAtlas: true, _tileAtlas: null, metadata: {},
            }) };
        });
        expect(result.ok).toBe(false);
    });

    test('tileAtlas binding and residual identity on commit', async ({ page }) => {
        const result = await page.evaluate(() => {
            const { proto, make } = window._af;
            const mockTex = { isTexture: true };
            const f = make(4, {
                atlas: {
                    texture: mockTex, textures: [mockTex],
                    layersPerTexture: 2048, packSide: 1,
                    tileToLayer: new Map(), getLayer: () => -1,
                },
            });

            const ok = proto.updateAtlasView.call(f);

            const u = f.planeMaterial.uniforms;
            const moX = u.mosaicOrigin.value.x;
            const moY = u.mosaicOrigin.value.y;
            // Identity: _renderedOffset = alignment(0) - mosaicOrigin
            const rx = f._renderedOffset.x;
            const ry = f._renderedOffset.y;
            const map = u.tileMap.value;

            return {
                ok,
                // One atlas slice: every sampler slot falls back to it
                texBound: [0, 1, 2, 3, 4, 5].every(i => u['tileAtlas' + i].value === mockTex),
                layersPerTex: u.atlasLayersPerTex.value,
                // Indirection map published as a texture sized to the tile grid
                mapBound: map === f._tileMapTex && map !== null,
                mapSize: map ? [map.image.width, map.image.height] : null,
                tileCount: [u.visibleTileCount.value.x, u.visibleTileCount.value.y],
                mapTracked: f._disposables.includes(map),
                uniformsNeedUpdate: f.planeMaterial.uniformsNeedUpdate,
                identityX: Math.abs(rx - (0 - moX)) < 1e-10,
                identityY: Math.abs(ry - (0 - moY)) < 1e-10,
                renderedZoom: f._renderedZoom,
            };
        });

        expect(result.ok).toBe(true);
        expect(result.texBound).toBe(true);
        expect(result.layersPerTex).toBe(2048);
        expect(result.mapBound).toBe(true);
        expect(result.mapSize).toEqual(result.tileCount);
        expect(result.mapTracked).toBe(true);
        expect(result.uniformsNeedUpdate).toBe(true);
        expect(result.identityX).toBe(true);
        expect(result.identityY).toBe(true);
        expect(result.renderedZoom).toBe(4);
    });

    test('child-first with parent fallback, then child promotion', async ({ page }) => {
        const result = await page.evaluate(() => {
            const { proto, make } = window._af;

            // Atlas: child dem/4/8/6 present (layer 0),
            //        parent dem/3/4/3 present (layer 5 — parent of child 4/9/6),
            //        parent dem/3/5/3 NOT in atlas (in cache — parent of 4/10/6)
            const atlasMap = new Map();
            atlasMap.set('dem/4/8/6', 0);
            atlasMap.set('dem/3/4/3', 5);
            let nextLayer = 10;
            const atlasTex = { isTexture: true };
            const atlas = {
                texture: atlasTex,
                textures: [atlasTex],
                layersPerTexture: 2048,
                packSide: 1,
                tileToLayer: atlasMap,
                getLayer(key) { const v = atlasMap.get(key); return v !== undefined ? v : -1; },
                upload(key, data) {
                    const l = nextLayer++;
                    atlasMap.set(key, l);
                    return l;
                },
            };

            // Cache: parent dem/3/5/3 has floatData (uploadable)
            const cacheMap = new Map();
            cacheMap.set('dem/3/5/3', { floatData: new Float32Array(256 * 256) });
            const tileCache = {
                cache: cacheMap,
                get: k => cacheMap.get(k),
                has: k => cacheMap.has(k),
                set: (k, v) => cacheMap.set(k, v),
                delete: k => cacheMap.delete(k),
            };

            // Fixture: z4, offset places tiles (8,6)-(10,6) in view
            // Valid bounds restrict to exactly these 3 tiles
            const f = make(4, {
                offset: { x: -2048, y: -1536 },
                atlas, tileCache,
                _vExists: true,
                txMin: 8, txMax: 10,
                tyMin: 6, tyMax: 6,
            });

            // Pass 1: child-first with parent fallback
            const ok1 = proto.updateAtlasView.call(f, { withParents: true });

            // Tile range: sX=8, eX=15, tilesX=8
            // fi(8,6)=0, fi(9,6)=1, fi(10,6)=2
            // Tile map texel fi: r = child layer, g = parent layer, b = zoom diff
            const u = f.planeMaterial.uniforms;
            const texel = (fi, ch) => u.tileMap.value.image.data[fi * 4 + ch];
            const pass1 = {
                ok: ok1,
                // fi=0: child dem/4/8/6 present → layer 0
                childLayer0: texel(0, 0),
                // fi=1: missing child, parent 3/4/3 in atlas → layer 5, diff 1
                childLayer1: texel(1, 0),
                parentLayer1: texel(1, 1),
                parentZDiff1: texel(1, 2),
                // fi=2: missing child, parent 3/5/3 uploaded from cache → layer 10, diff 1
                childLayer2: texel(2, 0),
                parentLayer2: texel(2, 1),
                parentZDiff2: texel(2, 2),
                // Upload registered parent in atlas
                parentUploaded: atlasMap.has('dem/3/5/3'),
            };

            // Pass 2: child dem/4/9/6 arrives → promoted to direct layer
            atlasMap.set('dem/4/9/6', 7);
            const ok2 = proto.updateAtlasView.call(f, { withParents: true });

            const pass2 = {
                ok: ok2,
                childLayer1: texel(1, 0),   // promoted
                parentLayer1: texel(1, 1),  // cleared
            };

            return { pass1, pass2 };
        });

        // Pass 1
        expect(result.pass1.ok).toBe(true);
        expect(result.pass1.childLayer0).toBe(0);          // direct child
        expect(result.pass1.childLayer1).toBe(-1);          // missing → parent
        expect(result.pass1.parentLayer1).toBe(5);          // atlas parent
        expect(result.pass1.parentZDiff1).toBe(1);          // 1 zoom level
        expect(result.pass1.childLayer2).toBe(-1);          // missing → parent
        expect(result.pass1.parentLayer2).toBe(10);         // uploaded from cache
        expect(result.pass1.parentZDiff2).toBe(1);
        expect(result.pass1.parentUploaded).toBe(true);

        // Pass 2: child arrival promotes
        expect(result.pass2.ok).toBe(true);
        expect(result.pass2.childLayer1).toBe(7);           // promoted child
        expect(result.pass2.parentLayer1).toBe(-1);         // parent cleared
    });
});

// ── Dirty consumption cadence ────────────────────────────────────────

test.describe('Dirty consumption cadence', () => {
    test.describe.configure({ mode: 'serial' });

    test.beforeEach(async ({ page }) => {
        await gotoHarness(page);
        await setupStableTarget(page);
    });

    test('dirty flag consumed with 100ms cadence gate', async ({ page }) => {
        const result = await page.evaluate(({ nA }) => {
            const { ls, createMockDEM } = window._st;
            const dem = createMockDEM(5);
            const viewScale = 30;

            const cosLat = Math.cos(nA.lat * Math.PI / 180);
            const lodRange = 72 / cosLat;

            ls.syncStandaloneDEM(dem, nA.lat, nA.lon, lodRange, lodRange * 0.75, viewScale);
            dem._updateAtlasViewCalls = [];

            // Tile arrival: mark dirty
            dem._atlasCommitDirty = true;
            ls.syncStandaloneDEM(dem, nA.lat, nA.lon, lodRange, lodRange * 0.75, viewScale);
            const firstConsume = dem._updateAtlasViewCalls.length;
            const dirtyAfter = dem._atlasCommitDirty;

            // Another dirty immediately — within 100ms cadence
            dem._atlasCommitDirty = true;
            dem._updateAtlasViewCalls = [];
            ls.syncStandaloneDEM(dem, nA.lat, nA.lon, lodRange, lodRange * 0.75, viewScale);
            const withinCadence = dem._updateAtlasViewCalls.length;

            return {
                firstConsume,
                dirtyAfter,
                withinCadence,
                dirtyStillSet: dem._atlasCommitDirty,
            };
        }, { nA: N_A });

        expect(result.firstConsume).toBe(1);
        expect(result.dirtyAfter).toBe(false);
        expect(result.withinCadence).toBe(0);
        expect(result.dirtyStillSet).toBe(true);
    });

    test('dirty not consumed when _targetLocked is false', async ({ page }) => {
        const result = await page.evaluate(({ nA }) => {
            const { ls, createMockDEM } = window._st;
            const dem = createMockDEM(5);

            const cosLat = Math.cos(nA.lat * Math.PI / 180);
            const lodRange = 72 / cosLat;

            // Legacy path — no viewScale
            ls.syncStandaloneDEM(dem, nA.lat, nA.lon, lodRange, lodRange * 0.75);
            dem._updateAtlasViewCalls = [];

            dem._atlasCommitDirty = true;
            ls.syncStandaloneDEM(dem, nA.lat, nA.lon, lodRange, lodRange * 0.75);

            return {
                targetLocked: dem._targetLocked,
                consumed: dem._updateAtlasViewCalls.length,
                dirtyStillSet: dem._atlasCommitDirty,
            };
        }, { nA: N_A });

        expect(result.targetLocked).toBe(false);
        expect(result.consumed).toBe(0);
        expect(result.dirtyStillSet).toBe(true);
    });
});

// ── Stale render version guard ──────────────────────────────────────

test.describe('Stale render version guard', () => {
    test.describe.configure({ mode: 'serial' });

    test.beforeEach(async ({ page }) => {
        await gotoHarness(page);
    });

    test('stale version rejects commit after awaited tile fetch', async ({ page }) => {
        const result = await page.evaluate(async ({ demUrl }) => {
            const { DEMTileRenderer } = await import(demUrl);

            const dem = new DEMTileRenderer({ folder: 'dem' });
            dem.projection = 'planar';
            dem.useAtlas = true;
            dem.planeSize = 2048;
            dem.tileSize = 256;
            dem.maxZoom = 9;
            dem.zoom = 4;
            dem.offset = { x: -1024, y: -512 };
            dem.alignmentOffset = { x: 0, y: 0 };
            dem._latticeAlignedPan = false;
            dem.metadata = {
                width: 86400, height: 43200,
                minX: -180, maxY: 90,
                resX: 360 / 86400, resY: -180 / 43200,
            };
            dem._tileAtlas = {
                texture: { isTexture: true },
                tileToLayer: new Map(),
                getLayer: () => -1,
            };
            dem._fetchAbort = new AbortController();

            // Stub material + size (no WebGL context)
            dem._ensurePlanarMaterial = () => {};
            dem._computeOptimalSnapshotSize = () => dem.planeSize;

            // Track whether updateAtlasView is reached (= commit)
            let commitReached = false;
            let callbackCount = 0;
            dem.updateAtlasView = function() { commitReached = true; return false; };
            dem.onTilesRendered = () => callbackCount++;
            dem.onRenderComplete = () => callbackCount++;

            // Controlled deferred fetch: signals start, waits for release
            let signalFetchStart;
            let releaseFetch;
            const fetchStartedP = new Promise(r => { signalFetchStart = r; });
            const fetchGateP = new Promise(r => { releaseFetch = r; });

            dem._fetchTilesRaw = async (tiles, signal) => {
                signalFetchStart(tiles.length);
                await fetchGateP;
                return {};
            };

            // Call _renderTilesAtlas directly (returns real Promise)
            const renderP = dem._renderTilesAtlas();

            // Wait for fetch to start (async path entered)
            const tileCount = await fetchStartedP;

            // Bump version while fetch is suspended (simulates concurrent request)
            dem._renderVersion++;

            // Release the fetch — version check after await should bail
            releaseFetch();

            // Await the actual render completion
            await renderP;

            return { tileCount, commitReached, callbackCount };
        }, { demUrl: DEM_RENDERER_URL });

        // Async fetch path was exercised with real tiles
        expect(result.tileCount).toBeGreaterThan(0);
        // Version check bailed — no commit, no callbacks
        expect(result.commitReached).toBe(false);
        expect(result.callbackCount).toBe(0);
    });

    test('renderTiles clears pending timers and dirty flag', async ({ page }) => {
        const result = await page.evaluate(async ({ demUrl }) => {
            const { DEMTileRenderer } = await import(demUrl);

            const dem = new DEMTileRenderer({ folder: 'dem' });
            dem.projection = 'planar';

            const v0 = dem._renderVersion;
            dem._postRenderFillTimer = setTimeout(() => {}, 99999);
            dem._ghostRefetchTimer = setTimeout(() => {}, 99999);
            dem._atlasCommitDirty = true;

            dem.renderTiles();

            return {
                versionAdvanced: dem._renderVersion > v0,
                ghostTimerCleared: dem._ghostRefetchTimer === null,
                dirtyCleared: dem._atlasCommitDirty === false,
            };
        }, { demUrl: DEM_RENDERER_URL });

        expect(result.versionAdvanced).toBe(true);
        expect(result.ghostTimerCleared).toBe(true);
        expect(result.dirtyCleared).toBe(true);
    });
});

// ── GPU-not-ready active dirty marking ──────────────────────────────

test.describe('GPU-not-ready active dirty marking', () => {
    test.describe.configure({ mode: 'serial' });

    test.beforeEach(async ({ page }) => {
        await gotoHarness(page);
        await page.evaluate(async ({ demUrl }) => {
            const { DEMTileRenderer } = await import(demUrl);
            window._af = window._af || {};
            window._af.proto = DEMTileRenderer.prototype;
        }, { demUrl: DEM_RENDERER_URL });
    });

    test('upload returning -1 actively sets _atlasCommitDirty', async ({ page }) => {
        const result = await page.evaluate(async ({ demUrl }) => {
            const { DEMTileRenderer } = await import(demUrl);
            const proto = DEMTileRenderer.prototype;
            const ts = 256, ps = 2048;
            const meta = {
                width: 86400, height: 43200,
                minX: -180, maxY: 90,
                resX: 360 / 86400, resY: -180 / 43200,
            };

            // Atlas where upload always returns -1 (GL not ready)
            const atlasMap = new Map();
            const atlas = {
                texture: { isTexture: true },
                tileToLayer: atlasMap,
                getLayer(key) { const v = atlasMap.get(key); return v !== undefined ? v : -1; },
                upload() { return -1; },
            };

            // Cache with one tile that has floatData
            const cacheMap = new Map();
            cacheMap.set('dem/4/8/6', { floatData: new Float32Array(ts * ts) });

            const f = {
                useAtlas: true,
                tileSize: ts, planeSize: ps, zoom: 4, maxZoom: 9,
                offset: { x: -2048, y: -1536 },
                metadata: meta,
                alignmentOffset: { x: 0, y: 0 },
                options: { folder: 'dem' },
                _latticeAlignedPan: false,
                _planarSegments: ps - 1,
                _snapMosaicOrigin: proto._snapMosaicOrigin,
                _findParentInAtlas: proto._findParentInAtlas,
                trackDisposable: proto.trackDisposable,
                _disposables: [],
                _tileAtlas: atlas,
                tileCache: {
                    cache: cacheMap,
                    get: k => cacheMap.get(k),
                    has: k => cacheMap.has(k),
                    set: (k, v) => cacheMap.set(k, v),
                    delete: k => cacheMap.delete(k),
                },
                _failedTiles: new Set(),
                _validBoundsZoom: 4,
                _vExists: true,
                _vTxMin: 8, _vTxMax: 8,
                _vTyMin: 6, _vTyMax: 6,
                _atlasLayerMap: null,
                _mosaicScaleZoom: -1, _mosaicScaleCached: 0,
                _overlayCompositeGeoCenter: null,
                _renderedOffset: null, _renderedZoom: undefined,
                _atlasFilled: 0,
                _currentViewportRange: null,
                _targetLocked: true,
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
                    },
                    uniformsNeedUpdate: false,
                },
            };

            const ok = proto.updateAtlasView.call(f, { withParents: true });
            return { ok, dirtyAfterGLNotReady: f._atlasCommitDirty };
        }, { demUrl: DEM_RENDERER_URL });

        expect(result.ok).toBe(true);
        expect(result.dirtyAfterGLNotReady).toBe(true);
    });
});

// ── Held-response: stale async must not overwrite CPU publication ──

test.describe('Held-response: stale async vs CPU publication', () => {
    test.describe.configure({ mode: 'serial' });

    test('publishCachedCPUView at B survives stale _renderTilesInternal from A', async ({ page }) => {
        await gotoHarness(page);

        const result = await page.evaluate(async ({ demUrl }) => {
            const { DEMTileRenderer } = await import(demUrl);

            const ts = 256, ps = 512, zoom = 4;
            const meta = {
                width: 86400, height: 43200,
                minX: -180, maxY: 90,
                resX: 360 / 86400, resY: -180 / 43200,
            };

            const dem = new DEMTileRenderer({ folder: 'dem' });
            dem.projection = 'planar';
            dem.useAtlas = false; // CPU mode
            dem.planeSize = ps;
            dem.tileSize = ts;
            dem.maxZoom = 9;
            dem.zoom = zoom;
            dem.alignmentOffset = { x: 0, y: 0 };
            dem._latticeAlignedPan = false;
            dem._wrapLatitude = false;
            dem.metadata = meta;
            dem._fetchAbort = new AbortController();
            dem.workerPool = true; // truthy stub — _fetchTilesRaw override avoids real use

            // Stubs — avoid WebGL/geometry side effects
            dem._computeOptimalSnapshotSize = () => ps;
            dem._updateDisplacementTexture = () => {};
            dem._updateMaterialUniforms = () => {};
            dem.planeMaterial = { uniformsNeedUpdate: false };

            // Allocate snapshot buffer (normally done during init/metadata load)
            dem.snapshotRawData = new Float32Array(ps * ps);

            // ── Distinguishable tile heights ──
            // Position A tiles: value 100.0
            // Position B tiles: value 200.0
            // Parent tiles:     value  50.0

            const makeTile = (val) => {
                const d = new Float32Array(ts * ts);
                d.fill(val);
                return { floatData: d };
            };

            // Position A: offset { x: -1024, y: -1536 }
            // Tiles at z4: (4,6), (4,7), (5,6), (5,7)
            // Position B: offset { x: -1280, y: -1536 }
            // Tiles at z4: (5,6), (5,7), (6,6), (6,7)

            // Pre-cache B's exclusive tiles with 200.0
            dem.tileCache.set('dem/4/6/6', makeTile(200));
            dem.tileCache.set('dem/4/6/7', makeTile(200));
            // Shared tiles (5,6) and (5,7) — pre-cache with B's value
            dem.tileCache.set('dem/4/5/6', makeTile(200));
            dem.tileCache.set('dem/4/5/7', makeTile(200));

            // Parent tile for A's exclusive tiles (z3: tile 2/3 covers z4 tiles 4-5/6-7)
            dem.tileCache.set('dem/3/2/3', makeTile(50));

            // Set offset to A
            dem.offset = { x: -1024, y: -1536 };

            // ── Controlled fetch gate ──
            let signalFetchStart, releaseFetch;
            const fetchStartedP = new Promise(r => { signalFetchStart = r; });
            const fetchGateP = new Promise(r => { releaseFetch = r; });

            dem._fetchTilesRaw = async (tiles, signal) => {
                signalFetchStart(tiles.map(t => t.key));
                await fetchGateP;
                // Return tiles with A's value (100.0) — these go into cache
                const result = {};
                for (const t of tiles) {
                    const buf = new ArrayBuffer(ts * ts * 4);
                    new Float32Array(buf).fill(100);
                    result[t.key] = buf;
                }
                return result;
            };

            // Stub prefetch to avoid timer side effects
            dem._schedulePrefetch = () => {};
            dem._prefetchBorderTiles = () => [];
            dem._prefetchParentTiles = () => [];

            // ── Start async render at A ──
            const renderP = dem._renderTilesInternal();

            // Wait for fetch to start (A's async path entered)
            const fetchedKeys = await fetchStartedP;

            // ── While A is suspended: move to B + CPU publish ──
            dem.offset = { x: -1280, y: -1536 };
            const cpuOk = dem.publishCachedCPUView();

            // Capture B's committed state BEFORE releasing A
            const snapCenterB = dem.snapshotRawData[Math.floor(ps / 2) * ps + Math.floor(ps / 2)];
            const renderedOffsetB = { ...dem._renderedOffset };
            const versionAfterB = dem._renderVersion;

            // ── Release A's fetch ──
            releaseFetch();
            await renderP;

            // ── Post-completion assertions ──
            const snapCenterAfter = dem.snapshotRawData[Math.floor(ps / 2) * ps + Math.floor(ps / 2)];
            const renderedOffsetAfter = { ...dem._renderedOffset };

            // A's tiles should be in cache (fetched data retained)
            const aCached = fetchedKeys.every(k => dem.tileCache.has(k));

            // Stale bail should have set dirty
            const dirtyAfter = dem._atlasCommitDirty;

            return {
                cpuOk,
                fetchedKeys,
                // B's snapshot should survive
                snapCenterB,
                snapCenterAfter,
                bSurvived: snapCenterAfter === snapCenterB,
                // B's offset should survive
                renderedOffsetB,
                renderedOffsetAfter,
                offsetSurvived: renderedOffsetAfter.x === renderedOffsetB.x &&
                                renderedOffsetAfter.y === renderedOffsetB.y,
                // A's cached tiles retained
                aCached,
                // Stale bail marked dirty for convergence
                dirtyAfter,
            };
        }, { demUrl: DEM_RENDERER_URL });

        // publishCachedCPUView succeeded
        expect(result.cpuOk).toBe(true);
        // A's fetch did request tiles
        expect(result.fetchedKeys.length).toBeGreaterThan(0);
        // B's snapshot values survived A's stale completion
        expect(result.snapCenterB).toBe(200);
        expect(result.bSurvived).toBe(true);
        // B's _renderedOffset survived
        expect(result.offsetSurvived).toBe(true);
        // A's fetched tiles are in cache (not lost)
        expect(result.aCached).toBe(true);
        // Stale bail set _atlasCommitDirty for future convergence
        expect(result.dirtyAfter).toBe(true);
    });
});

// ── Stationary dirty-convergence: parent→target via cadence ────────

test.describe('Stationary dirty-convergence: parent → target via CPU dirty cadence', () => {
    test.describe.configure({ mode: 'serial' });

    test('dirty cadence promotes parent snapshot to target snapshot', async ({ page }) => {
        await gotoHarness(page);

        const result = await page.evaluate(async ({ demUrl, syncUrl }) => {
            const { DEMTileRenderer } = await import(demUrl);
            const { LayerSync } = await import(syncUrl);

            const ts = 256, ps = 512, zoom = 5;
            const meta = {
                width: 86400, height: 43200,
                minX: -180, maxY: 90,
                resX: 360 / 86400, resY: -180 / 43200,
            };

            const dem = new DEMTileRenderer({ folder: 'dem' });
            dem.projection = 'planar';
            dem.useAtlas = false; // CPU mode
            dem.planeSize = ps;
            dem.tileSize = ts;
            dem.maxZoom = 9;
            dem.zoom = zoom;
            dem.alignmentOffset = { x: 0, y: 0 };
            dem._latticeAlignedPan = false;
            dem._wrapLatitude = false;
            dem.metadata = meta;
            dem._targetLocked = true; // flight opt-in
            dem._fetchAbort = new AbortController();
            dem.workerPool = true;

            // Stubs — avoid WebGL/geometry/timer side effects
            dem._computeOptimalSnapshotSize = () => ps;
            dem._updateDisplacementTexture = () => {};
            dem._updateMaterialUniforms = () => {};
            dem.renderTiles = () => {}; // prevent timer leaks from _scheduleRender
            // Stub centerOnLatLon: syncStandaloneDEM calls this before the
            // dirty cadence block, which would change the offset and shift
            // the visible tile range away from our pre-cached tiles.
            // Stubbing preserves the deterministic offset for tile addressing.
            dem.centerOnLatLon = () => {};
            dem.planeMaterial = { uniformsNeedUpdate: false };
            dem.planeMesh = { scale: { set() {} }, position: { set() {} } };
            dem.snapshotRawData = new Float32Array(ps * ps);

            // Position: offset { x: -2048, y: -3072 }
            // At z5: mosaicSize = 256 * 32 = 8192
            // startX = floor(2048/256) = 8
            // endX = floor((512+2048-1)/256) = floor(2559/256) = 9
            // startY = floor(3072/256) = 12
            // endY = floor((512+3072-1)/256) = floor(3583/256) = 13
            // Target tiles: (8,12), (8,13), (9,12), (9,13)
            dem.offset = { x: -2048, y: -3072 };

            const makeTile = (val) => {
                const d = new Float32Array(ts * ts);
                d.fill(val);
                return { floatData: d };
            };

            // Every production tile insert bumps _tileEpoch, which keys the
            // reusable CPU assembly; a bare tileCache.set() would be ignored.
            const arrive = (key, val) => {
                dem.tileCache.set(key, makeTile(val));
                dem._tileEpoch++;
            };

            // ── Phase 1: only parent tiles available ──
            // Parent at z4: tile (4,6) covers z5 tiles (8-9, 12-13)
            arrive('dem/4/4/6', 50);

            // Initial CPU publication — should use parent fallback (value ~50)
            dem._renderedOffset = { x: dem.offset.x, y: dem.offset.y };
            dem._renderedZoom = zoom;
            const ok1 = dem.publishCachedCPUView();

            // Sample center of snapshot
            const centerIdx = Math.floor(ps / 2) * ps + Math.floor(ps / 2);
            const snapAfterParent = dem.snapshotRawData[centerIdx];

            // ── Phase 2: target tiles arrive, dirty flag set ──
            arrive('dem/5/8/12', 200);
            arrive('dem/5/8/13', 200);
            arrive('dem/5/9/12', 200);
            arrive('dem/5/9/13', 200);
            dem._atlasCommitDirty = true;

            // ── Phase 3: LayerSync dirty cadence ──
            const ls = new LayerSync({}, null);
            // Pre-seed viewScale so first sync doesn't re-evaluate zoom
            ls._saLastViewScale = 15;
            // Bypass cadence gate (ensure enough time has passed)
            ls._saDirtyConsumeTime = 0;

            // viewLonRange ≤ 22.5° maps to z5 (512/8192*360=22.5)
            // so zoom stays locked at 5
            ls.syncStandaloneDEM(dem, 42.9, 13.7, 20, 15, 15);

            const snapAfterTarget = dem.snapshotRawData[centerIdx];
            const dirtyAfterConverge = dem._atlasCommitDirty;
            const renderedOffset = { ...dem._renderedOffset };
            const renderedZoom = dem._renderedZoom;

            // ── Phase 4: prove it would fail without CPU dirty dispatch ──
            // Re-seed: parent-only + dirty, but with useAtlas=true and
            // no atlas — updateAtlasView bails, CPU path unreachable.
            // Remove target tiles
            dem.tileCache.delete('dem/5/8/12');
            dem.tileCache.delete('dem/5/8/13');
            dem.tileCache.delete('dem/5/9/12');
            dem.tileCache.delete('dem/5/9/13');
            // Re-publish from parent.  An eviction leaves a built assembly
            // valid (it already holds the data), so this test-only re-seed
            // must drop the reusable assembly to force a parent-only rebuild.
            dem._assemblyKey = null;
            dem.publishCachedCPUView();
            const snapReParent = dem.snapshotRawData[centerIdx];
            // Add target tiles back, set dirty
            arrive('dem/5/8/12', 300);
            arrive('dem/5/8/13', 300);
            arrive('dem/5/9/12', 300);
            arrive('dem/5/9/13', 300);
            dem._atlasCommitDirty = true;
            // Switch to useAtlas=true with null atlas: atlas path's
            // updateAtlasView returns false (no atlas), CPU dispatch
            // branch is not entered → dirty unconsumed
            const savedUseAtlas = dem.useAtlas;
            dem.useAtlas = true;
            dem._tileAtlas = null; // atlas guard returns false
            ls._saDirtyConsumeTime = 0;
            ls.syncStandaloneDEM(dem, 42.9, 13.7, 20, 15, 15);
            const snapStillParent = dem.snapshotRawData[centerIdx];
            const dirtyStillSet = dem._atlasCommitDirty;
            dem.useAtlas = savedUseAtlas;

            return {
                ok1,
                snapAfterParent,
                snapAfterTarget,
                promoted: snapAfterTarget === 200,
                dirtyAfterConverge,
                renderedZoom,
                // Failure mode proof
                snapReParent,
                snapStillParent,
                dirtyStillSet,
                failureProved: snapStillParent === snapReParent && dirtyStillSet,
            };
        }, { demUrl: DEM_RENDERER_URL, syncUrl: LAYER_SYNC_URL });

        // Phase 1: parent fallback assembled → snapshot has parent value
        expect(result.ok1).toBe(true);
        expect(result.snapAfterParent).toBe(50);
        // Phase 3: dirty cadence promoted to target → snapshot has target value
        expect(result.snapAfterTarget).toBe(200);
        expect(result.promoted).toBe(true);
        // Dirty consumed after convergence
        expect(result.dirtyAfterConverge).toBe(false);
        // Zoom unchanged
        expect(result.renderedZoom).toBe(5);
        // Phase 4: without CPU dirty dispatch, dirty stays set, snapshot unchanged
        expect(result.snapReParent).toBe(50);
        expect(result.failureProved).toBe(true);
        expect(result.dirtyStillSet).toBe(true);
    });
});

// ── Disposal ────────────────────────────────────────────────────────

test.describe('Disposal cleans timers', () => {
    test.describe.configure({ mode: 'serial' });

    test('dispose clears ghost refetch timer', async ({ page }) => {
        await gotoHarness(page);
        const result = await page.evaluate(async ({ demUrl }) => {
            const { DEMTileRenderer } = await import(demUrl);

            const dem = new DEMTileRenderer({ folder: 'dem' });
            dem._ghostRefetchTimer = setTimeout(() => {}, 99999);
            dem._postRenderFillTimer = setTimeout(() => {}, 99999);
            const hadTimer = dem._ghostRefetchTimer !== null;

            dem.dispose();

            return {
                hadTimer,
                ghostAfterDispose: dem._ghostRefetchTimer,
                disposed: dem._disposed,
            };
        }, { demUrl: DEM_RENDERER_URL });

        expect(result.hadTimer).toBe(true);
        expect(result.ghostAfterDispose).toBe(null);
        expect(result.disposed).toBe(true);
    });
});
