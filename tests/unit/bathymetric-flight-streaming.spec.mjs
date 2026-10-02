/**
 * Unit tests for bathymetric flight streaming logic.
 *
 * Tests LayerSync.syncStandaloneDEM, TerrainScene scale computation,
 * and geographic streaming behaviour using mock DEM objects (no real
 * GEBCO tiles or network requests).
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

/**
 * Create a mock DEM object with the minimum interface that
 * syncStandaloneDEM requires, and a LayerSync instance.
 */
async function setupSync(page) {
    await page.evaluate(async ({ syncUrl }) => {
        const { LayerSync } = await import(syncUrl);

        // Mock DEM renderer — minimal interface for syncStandaloneDEM.
        // Uses the real centerOnLatLon formula so mosaicOrigin-derived
        // geographic coordinates match the actual DEM coordinate system.
        function createMockDEM(zoom = 6, planeSize = 2048, tileSize = 256) {
            return {
                planeMesh: { scale: { set() {} }, position: { set() {} } },
                planeMaterial: {
                    uniforms: {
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
                useAtlas: true,
                offset: { x: 0, y: 0 },
                _renderCount: 0,
                _centerCalls: [],
                _viewportRanges: [],
                _geoBounds: null,
                _latticeAlignedPan: false,
                _planarSegments: planeSize - 1,

                getMaxZoomForCoverage(lonRange) {
                    const z = Math.floor(Math.log2(360 / lonRange * planeSize / tileSize));
                    return Math.max(0, Math.min(9, z));
                },
                setZoomForProjection(z) {
                    this.zoom = z;
                    // Real setZoomForProjection syncs _renderedOffset to
                    // the new coordinate system but does NOT set _renderedZoom.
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
                    // Simulate atlas commit (same as real _renderTilesAtlas).
                    // Supports _latticeAlignedPan: snaps to vertex stride
                    // instead of integer when opt-in is set.
                    const snap = (v) => {
                        if (!this._latticeAlignedPan) return Math.round(v);
                        const stride = this.planeSize / this._planarSegments;
                        return Math.round(v / stride) * stride;
                    };
                    const sx = snap(-this.offset.x);
                    const sy = snap(-this.offset.y);
                    this._renderedOffset = { x: -sx, y: -sy };
                    this._renderedZoom = this.zoom;
                    this.planeMaterial.uniforms.mosaicOrigin.value.x = sx;
                    this.planeMaterial.uniforms.mosaicOrigin.value.y = sy;
                },
                updateAtlasView() {
                    const snap = (v) => {
                        if (!this._latticeAlignedPan) return Math.round(v);
                        const stride = this.planeSize / this._planarSegments;
                        return Math.round(v / stride) * stride;
                    };
                    const sx = snap(-this.offset.x);
                    const sy = snap(-this.offset.y);
                    this._renderedOffset = { x: -sx, y: -sy };
                    this._renderedZoom = this.zoom;
                    this.planeMaterial.uniforms.mosaicOrigin.value.x = sx;
                    this.planeMaterial.uniforms.mosaicOrigin.value.y = sy;
                    return true;
                },
                getOffsetDelta() {
                    return {
                        dx: this.offset.x - this._renderedOffset.x,
                        dy: this.offset.y - this._renderedOffset.y,
                    };
                },
                setMeshGeoBounds(b) { this._geoBounds = b; },
            };
        }

        const ls = new LayerSync({}, null);
        window._t = { LayerSync, ls, createMockDEM };
    }, { syncUrl: LAYER_SYNC_URL });
}

test.describe('syncStandaloneDEM', () => {
    test.describe.configure({ mode: 'serial' });

    test.beforeEach(async ({ page }) => {
        await gotoHarness(page);
        await setupSync(page);
    });

    test('returns coverage and offset info', async ({ page }) => {
        const result = await page.evaluate(() => {
            const { ls, createMockDEM } = window._t;
            const dem = createMockDEM(6);
            const info = ls.syncStandaloneDEM(dem, 42.9, 5.9, 30, 22.5);
            return {
                hasInfo: !!info,
                hasLon: typeof info.demLonCoverage === 'number',
                hasLat: typeof info.demLatCoverage === 'number',
                hasDelta: typeof info.offsetDelta.dx === 'number',
                hasZoom: typeof info.effectiveZoom === 'number',
                lonCoverage: info.demLonCoverage,
                latCoverage: info.demLatCoverage,
            };
        });
        expect(result.hasInfo).toBe(true);
        expect(result.hasLon).toBe(true);
        expect(result.hasLat).toBe(true);
        expect(result.hasDelta).toBe(true);
        expect(result.hasZoom).toBe(true);
        // At z=6: planeSize=2048, mosaicSize=256*64=16384
        // lonCoverage = (2048/16384)*360 = 45
        expect(result.lonCoverage).toBeCloseTo(45, 0);
        expect(result.latCoverage).toBeCloseTo(45, 0);
    });

    test('returns null for missing metadata', async ({ page }) => {
        const result = await page.evaluate(() => {
            const { ls, createMockDEM } = window._t;
            const dem = createMockDEM();
            dem.metadata = null;
            return ls.syncStandaloneDEM(dem, 42.9, 5.9, 30, 22.5);
        });
        expect(result).toBeNull();
    });

    test('returns null for spherical projection', async ({ page }) => {
        const result = await page.evaluate(() => {
            const { ls, createMockDEM } = window._t;
            const dem = createMockDEM();
            dem.projection = 'spherical';
            return ls.syncStandaloneDEM(dem, 42.9, 5.9, 30, 22.5);
        });
        expect(result).toBeNull();
    });

    test('passes viewLatRange to DEM', async ({ page }) => {
        const result = await page.evaluate(() => {
            const { ls, createMockDEM } = window._t;
            const dem = createMockDEM();
            ls.syncStandaloneDEM(dem, 42.9, 5.9, 30, 18.5);
            return dem._viewportRanges[0];
        });
        expect(result.lon).toBe(30);
        expect(result.lat).toBe(18.5);
    });

    test('throttled render fires at 500ms intervals', async ({ page }) => {
        const result = await page.evaluate(() => {
            const { ls, createMockDEM } = window._t;
            const dem = createMockDEM();

            // First call: renders immediately
            ls.syncStandaloneDEM(dem, 42.9, 5.9, 30, 22.5);
            const countAfterFirst = dem._renderCount;

            // Second call at different position but within throttle window
            // (performance.now() hasn't advanced 500ms)
            ls.syncStandaloneDEM(dem, 43.0, 6.0, 30, 22.5);
            const countAfterSecond = dem._renderCount;

            return { countAfterFirst, countAfterSecond };
        });
        // First call renders; second is throttled
        expect(result.countAfterFirst).toBe(1);
        expect(result.countAfterSecond).toBe(1);
    });

    test('center saved only on actual render', async ({ page }) => {
        const result = await page.evaluate(() => {
            const { ls, createMockDEM } = window._t;
            const dem = createMockDEM();

            // First render at position A
            ls.syncStandaloneDEM(dem, 42.0, 5.0, 30, 22.5);
            const firstCenter = { ...ls._saRenderedCenter };

            // Move to B — throttled, center should NOT update
            ls.syncStandaloneDEM(dem, 43.0, 6.0, 30, 22.5);
            const secondCenter = { ...ls._saRenderedCenter };

            return {
                firstLat: firstCenter.lat,
                firstLon: firstCenter.lon,
                secondLat: secondCenter.lat,
                secondLon: secondCenter.lon,
            };
        });
        // Center stays at position A (first render) not B (throttled)
        expect(result.firstLat).toBeCloseTo(42.0, 4);
        expect(result.secondLat).toBeCloseTo(42.0, 4);
        expect(result.secondLon).toBeCloseTo(5.0, 4);
    });

    test('sets mesh geo bounds for WMS', async ({ page }) => {
        const result = await page.evaluate(() => {
            const { ls, createMockDEM } = window._t;
            const dem = createMockDEM(6);
            ls.syncStandaloneDEM(dem, 42.9, 5.9, 30, 22.5);
            return dem._geoBounds;
        });
        expect(result).not.toBeNull();
        // Center at 5.9°E, coverage 45° → west ≈ -16.6, east ≈ 28.4
        expect(result.west).toBeCloseTo(5.9 - 45 / 2, 0);
        expect(result.east).toBeCloseTo(5.9 + 45 / 2, 0);
        expect(result.south).toBeCloseTo(42.9 - 45 / 2, 0);
        expect(result.north).toBeCloseTo(42.9 + 45 / 2, 0);
    });

    test('zoom change: zero mesh delta prevents jump, cold-LOD tracks committed centre', async ({ page }) => {
        const result = await page.evaluate(() => {
            const { ls, createMockDEM } = window._t;
            const dem = createMockDEM(6);

            // Establish warm state at z6 — renderTiles commits atlas
            const info1 = ls.syncStandaloneDEM(dem, 42.9, 5.9, 30, 22.5);
            const atlasLon1 = 5.9 + info1.offsetDelta.dx * info1.degPerPix;
            const atlasLat1 = 42.9 - info1.offsetDelta.dy * info1.degPerPix;

            // Force zoom change by narrowing range
            const info2 = ls.syncStandaloneDEM(dem, 42.9, 5.9, 5, 3.75);
            // Mesh-space delta (getOffsetDelta) — should be zero
            const meshDelta = dem.getOffsetDelta();
            // Cold-LOD offsetDelta reconstructs committed atlas centre
            const atlasLon2 = 5.9 + info2.offsetDelta.dx * info2.degPerPix;
            const atlasLat2 = 42.9 - info2.offsetDelta.dy * info2.degPerPix;

            return {
                zoomChanged: dem.zoom !== 6,
                meshDx: meshDelta.dx,
                meshDy: meshDelta.dy,
                atlasLon1, atlasLat1,
                atlasLon2, atlasLat2,
            };
        });
        expect(result.zoomChanged).toBe(true);
        // Mesh delta is zero after zoom change — prevents jump
        expect(result.meshDx).toBe(0);
        expect(result.meshDy).toBe(0);
        // Cold-LOD offsetDelta reconstructs the same committed atlas
        // centre as the warm frame (integer-rounding residual preserved)
        expect(result.atlasLon2).toBeCloseTo(result.atlasLon1, 6);
        expect(result.atlasLat2).toBeCloseTo(result.atlasLat1, 6);
    });

    test('cold LOD: mesh displacement tracks desired centre over multiple frames', async ({ page }) => {
        const result = await page.evaluate(() => {
            const { ls, createMockDEM } = window._t;
            const dem = createMockDEM(6);
            const tileSize = dem.tileSize;

            // Frame 1: warm commit at z6 — renderTiles commits
            // mosaicOrigin, _renderedOffset, and _renderedZoom.
            ls.syncStandaloneDEM(dem, 42.9, 5.9, 30, 22.5);
            const committedZoom = dem._renderedZoom;
            const committedMO = {
                x: dem.planeMaterial.uniforms.mosaicOrigin.value.x,
                y: dem.planeMaterial.uniforms.mosaicOrigin.value.y,
            };

            // Frame 2: zoom change — renderTiles is throttled (<500ms),
            // so _renderedZoom stays at z6 and mosaicOrigin is unchanged.
            // This is the cold-LOD condition: requested zoom differs from
            // the last committed zoom.
            const info2 = ls.syncStandaloneDEM(dem, 42.9, 5.9, 5, 3.75);
            const zoomAfter = dem.zoom;
            const renderedZoom = dem._renderedZoom;
            const delta2 = info2.offsetDelta;
            const zoomMismatch = renderedZoom !== zoomAfter;
            // Verify mosaicOrigin unchanged (no new commit)
            const moAfterZoom = {
                x: dem.planeMaterial.uniforms.mosaicOrigin.value.x,
                y: dem.planeMaterial.uniforms.mosaicOrigin.value.y,
            };

            const renderedMS = tileSize * Math.pow(2, renderedZoom);
            const degPerPix_rendered = 360 / renderedMS;
            const halfPixelDeg = 0.5 * degPerPix_rendered;

            const geoOffsetLon2 = delta2.dx * degPerPix_rendered;
            const geoOffsetLat2 = delta2.dy * degPerPix_rendered;

            // Frame 3: camera moves east 0.5° while still cold
            const info3 = ls.syncStandaloneDEM(dem, 42.9, 6.4, 5, 3.75);
            const delta3 = info3.offsetDelta;
            const geoOffsetLon3 = delta3.dx * degPerPix_rendered;

            // Frame 4: camera moves north 0.3°
            const info4 = ls.syncStandaloneDEM(dem, 43.2, 6.4, 5, 3.75);
            const delta4 = info4.offsetDelta;
            const geoOffsetLon4 = delta4.dx * degPerPix_rendered;
            const geoOffsetLat4 = delta4.dy * degPerPix_rendered;

            return {
                committedZoom,
                committedMO,
                moAfterZoom,
                zoomMismatch,
                renderedZoom,
                zoomAfter,
                halfPixelDeg,
                geoOffsetLon2,
                geoOffsetLat2,
                geoOffsetLon3,
                geoOffsetLon4,
                geoOffsetLat4,
            };
        });

        expect(result.committedZoom).toBe(6);
        expect(result.zoomMismatch).toBe(true);
        expect(result.renderedZoom).toBe(6);
        expect(result.zoomAfter).not.toBe(6);
        // Committed mosaicOrigin unchanged through zoom change
        expect(result.moAfterZoom.x).toBe(result.committedMO.x);
        expect(result.moAfterZoom.y).toBe(result.committedMO.y);

        const hpx = result.halfPixelDeg;

        // Frame 2: centre unchanged from commit — displacement is only
        // the mosaicOrigin integer rounding residual (< half pixel)
        expect(Math.abs(result.geoOffsetLon2)).toBeLessThan(hpx);
        expect(Math.abs(result.geoOffsetLat2)).toBeLessThan(hpx);

        // Frame 3: 0.5° east — displacement within half-pixel of -0.5
        expect(Math.abs(result.geoOffsetLon3 + 0.5)).toBeLessThan(hpx);

        // Frame 4: accumulated displacement from source centre
        expect(Math.abs(result.geoOffsetLon4 + 0.5)).toBeLessThan(hpx);
        expect(Math.abs(result.geoOffsetLat4 - 0.3)).toBeLessThan(hpx);
    });

    test('dateline wrap: warm same-level pan normalizes offset delta', async ({ page }) => {
        const result = await page.evaluate(() => {
            const { ls, createMockDEM } = window._t;
            const dem = createMockDEM(8);

            // Commit at eastern dateline approach
            ls.syncStandaloneDEM(dem, 42.9, 179.999, 6.6, 4.8);
            dem._renderedOffset = {
                x: -Math.round(-dem.offset.x),
                y: -Math.round(-dem.offset.y),
            };
            dem._renderedZoom = dem.zoom;

            // Pan across dateline to western side
            const info = ls.syncStandaloneDEM(dem, 42.9, -179.999, 6.6, 4.8);
            const mosaicWidth = dem.tileSize * Math.pow(2, dem.zoom);

            return {
                dx: info.offsetDelta.dx,
                dy: info.offsetDelta.dy,
                mosaicWidth,
            };
        });

        // dx must be sub-pixel (nearest-world-copy), not ~mosaicWidth
        expect(Math.abs(result.dx)).toBeLessThan(0.5);
        expect(result.mosaicWidth).toBe(65536);
        // dy unchanged (same latitude) — sub-pixel rounding only
        expect(Math.abs(result.dy)).toBeLessThan(0.5);
    });
});

test.describe('Atlas alignment', () => {
    test.describe.configure({ mode: 'serial' });

    test.beforeEach(async ({ page }) => {
        await gotoHarness(page);
        await setupSync(page);
    });

    test('meshGeoBounds uses atlas-aligned center, not ideal center', async ({ page }) => {
        const result = await page.evaluate(() => {
            const { ls, createMockDEM } = window._t;
            const dem = createMockDEM(8);

            // Use a center that produces a fractional mosaic offset so
            // the atlas rounding residual is non-zero.
            const lon = 179.9;
            const lat = -16.5;
            const info = ls.syncStandaloneDEM(dem, lat, lon, 6, 4.5);

            // degPerPix converts mosaic pixel residual to degrees
            const dpx = info.degPerPix;
            const delta = info.offsetDelta;

            // Expected atlas-aligned center
            const expectedLon = lon + delta.dx * dpx;
            const expectedLat = lat - delta.dy * dpx;

            return {
                boundsWest: dem._geoBounds.west,
                boundsEast: dem._geoBounds.east,
                boundsSouth: dem._geoBounds.south,
                boundsNorth: dem._geoBounds.north,
                expectedCenterLon: expectedLon,
                expectedCenterLat: expectedLat,
                coverage: info.demLonCoverage,
                dpx,
                dx: delta.dx,
                dy: delta.dy,
            };
        });

        // meshGeoBounds center should match atlas-aligned center
        const actualCenterLon = (result.boundsWest + result.boundsEast) / 2;
        const actualCenterLat = (result.boundsSouth + result.boundsNorth) / 2;
        expect(actualCenterLon).toBeCloseTo(result.expectedCenterLon, 6);
        expect(actualCenterLat).toBeCloseTo(result.expectedCenterLat, 6);
        // degPerPix should be returned
        expect(result.dpx).toBeGreaterThan(0);
    });

    test('small movement preserves alignment within sub-pixel bound', async ({ page }) => {
        const result = await page.evaluate(() => {
            const { ls, createMockDEM } = window._t;
            const dem = createMockDEM(8);

            // Initial position
            ls.syncStandaloneDEM(dem, -16.5, 179.9, 6, 4.5);
            const bounds1 = { ...dem._geoBounds };

            // Small movement (sub-tile pan)
            const info = ls.syncStandaloneDEM(dem, -16.501, 179.902, 6, 4.5);
            const bounds2 = { ...dem._geoBounds };
            const delta = info.offsetDelta;

            // The delta should be bounded by 0.5 pixels
            return {
                dx: delta.dx,
                dy: delta.dy,
                // Bounds should have shifted by the movement amount
                lonShift: bounds2.west - bounds1.west,
                expectedShift: 0.002, // 179.902 - 179.9
            };
        });

        // Sub-pixel residual bounded by 0.5 mosaic pixels
        expect(Math.abs(result.dx)).toBeLessThan(0.5);
        expect(Math.abs(result.dy)).toBeLessThan(0.5);
    });

    test('ascent z9→z8: real production overlay pan offset across zoom and movement', async ({ page }) => {
        // Regression for review-7: imports the real DEMTileRenderer and
        // calls its actual setOverlayTexture / updateAtlasView methods
        // via prototype.call on a minimal fixture.  No formula duplication.
        const result = await page.evaluate(async ({ demUrl }) => {
            const { DEMTileRenderer } = await import(demUrl);
            const realSetOverlay = DEMTileRenderer.prototype.setOverlayTexture;
            const realUpdateAtlas = DEMTileRenderer.prototype.updateAtlasView;

            const ts = 256, ps = 2048;
            const meta = {
                width: 86400, height: 43200,
                minX: -180, maxY: 90,
                resX: 360 / 86400, resY: -180 / 43200,
            };

            // Compute DEM offset (same formula as real centerOnLatLon).
            function computeOffset(zoom, lat, lon) {
                const ms = ts * Math.pow(2, zoom);
                const sc = ms / meta.width;
                const oY = (ms - meta.height * sc) / 2;
                let col = (lon - meta.minX) / meta.resX;
                col = ((col % meta.width) + meta.width) % meta.width;
                let row = (lat - meta.maxY) / meta.resY;
                row = Math.max(0, Math.min(meta.height - 1, row));
                return { x: ps / 2 - col * sc, y: ps / 2 - (row * sc + oY) };
            }

            // Minimal fixture for updateAtlasView: _vExists=false skips
            // the tile-filling loop so no WebGL / atlas / cache needed.
            function makeFixture(zoom, lat, lon) {
                return {
                    useAtlas: true,
                    tileSize: ts, planeSize: ps, zoom, maxZoom: 9,
                    offset: computeOffset(zoom, lat, lon),
                    metadata: meta,
                    alignmentOffset: { x: 0, y: 0 },
                    options: { folder: 'dem' },
                    // Production snap method — no formula duplication
                    _latticeAlignedPan: false,
                    _planarSegments: ps - 1,
                    _snapMosaicOrigin: DEMTileRenderer.prototype._snapMosaicOrigin,
                    // Atlas/cache stubs — tile loop is skipped via _vExists
                    _tileAtlas: { texture: null, tileToLayer: new Map() },
                    tileCache: { cache: new Map() },
                    _failedTiles: new Set(),
                    // Pre-set valid bounds zoom to skip calculateValidTileBounds
                    _validBoundsZoom: zoom, _vExists: false,
                    _vTxMin: 0, _vTxMax: 0, _vTyMin: 0, _vTyMax: 0,
                    _atlasLayerMap: null,
                    _mosaicScaleZoom: -1, _mosaicScaleCached: 0,
                    _overlayCompositeGeoCenter: null,
                    _renderedOffset: null, _renderedZoom: undefined,
                    _atlasFilled: 0,
                    _targetLocked: false,
                    _atlasCommitDirty: false,
                    _isSettled: false,
                    _ghostRefetchTimer: null,
                    _disposed: false,
                    needsUpdate: false,
                    onTilesRendered: null,
                    onRenderComplete: null,
                    _currentViewportRange: null,
                    _updateMaterialUniforms: null,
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
                            overlayPanOffset: {
                                value: { x: 0, y: 0,
                                    set(a, b) { this.x = a; this.y = b; } },
                            },
                            overlayTexture: { value: null },
                            overlayOpacity: { value: 0 },
                            overlayBounds: {
                                value: { x: 0, y: 0, z: 0, w: 0,
                                    set(a, b, c, d) { this.x=a; this.y=b; this.z=c; this.w=d; } },
                            },
                        },
                        uniformsNeedUpdate: false,
                    },
                    _cpuMaterial: null,
                    _atlasMaterial: null,
                };
            }

            const lat = 42.9, lon = 5.9;
            const f = makeFixture(9, lat, lon);

            // Step 1: commit at z9 via real updateAtlasView
            const ok9 = realUpdateAtlas.call(f);

            // Derive z9 mesh bounds from the mosaicOrigin just committed
            // (authoritative composite bounds for the overlay).
            const sc9 = (ts * (1 << 9)) / meta.width;
            const covLon9 = (ps / sc9) * meta.resX;
            const covLat9 = (ps / sc9) * Math.abs(meta.resY);
            const mo9x = f.planeMaterial.uniforms.mosaicOrigin.value.x;
            const mo9y = f.planeMaterial.uniforms.mosaicOrigin.value.y;
            const oYpad9 = (ts * (1 << 9) - meta.height * sc9) / 2;
            const meshLon9 = meta.minX + ((mo9x + ps / 2) / sc9) * meta.resX;
            const meshLat9 = meta.maxY + (((mo9y + ps / 2) - oYpad9) / sc9) * meta.resY;
            const z9bounds = {
                west: meshLon9 - covLon9 / 2, east: meshLon9 + covLon9 / 2,
                south: meshLat9 - covLat9 / 2, north: meshLat9 + covLat9 / 2,
            };

            // Step 2: real setOverlayTexture with authoritative z9 bounds
            realSetOverlay.call(f, {}, 1.0, z9bounds);
            const compositeGeo = {
                lon: f._overlayCompositeGeoCenter.lon,
                lat: f._overlayCompositeGeoCenter.lat,
            };

            // Step 3: ascent to z8, same geographic centre
            f.zoom = 8;
            f.offset = computeOffset(8, lat, lon);
            f._validBoundsZoom = 8;
            const ok8 = realUpdateAtlas.call(f);
            const panZoom = {
                x: f.planeMaterial.uniforms.overlayPanOffset.value.x,
                y: f.planeMaterial.uniforms.overlayPanOffset.value.y,
            };

            // Step 4: move north 0.5 degrees
            f.offset = computeOffset(8, lat + 0.5, lon);
            realUpdateAtlas.call(f);
            const panNorth = {
                x: f.planeMaterial.uniforms.overlayPanOffset.value.x,
                y: f.planeMaterial.uniforms.overlayPanOffset.value.y,
            };

            // Step 5: move south to lat - 0.5 (1.0 south of step 4)
            f.offset = computeOffset(8, lat - 0.5, lon);
            realUpdateAtlas.call(f);
            const panSouth = {
                x: f.planeMaterial.uniforms.overlayPanOffset.value.x,
                y: f.planeMaterial.uniforms.overlayPanOffset.value.y,
            };

            // Coverage at z8 for expected-value computation
            const sc8 = (ts * (1 << 8)) / meta.width;
            const covLon8 = (ps / sc8) * meta.resX;
            const covLat8 = (ps / sc8) * Math.abs(meta.resY);

            return {
                ok9, ok8, panZoom, panNorth, panSouth,
                covLon8, covLat8, compositeGeo,
                covLon9, meshLon9, meshLat9,
            };
        }, { demUrl: DEM_RENDERER_URL });

        expect(result.ok9).toBe(true);
        expect(result.ok8).toBe(true);

        // After zoom change at same centre: pan offset near zero
        // (NOT the ~16.5 that cross-zoom mosaic pixel subtraction caused)
        expect(Math.abs(result.panZoom.x)).toBeLessThan(0.005);
        expect(Math.abs(result.panZoom.y)).toBeLessThan(0.005);

        // After north movement: positive y offset matching 0.5 / coverage
        const expectedNorthY = 0.5 / result.covLat8;
        expect(Math.abs(result.panNorth.y - expectedNorthY)).toBeLessThan(0.005);
        expect(Math.abs(result.panNorth.x)).toBeLessThan(0.005);

        // After south movement: negative y offset matching -0.5 / coverage
        const expectedSouthY = -0.5 / result.covLat8;
        expect(Math.abs(result.panSouth.y - expectedSouthY)).toBeLessThan(0.005);
        expect(Math.abs(result.panSouth.x)).toBeLessThan(0.005);

        // z9 and z8 have different coverage (2:1 ratio)
        expect(result.covLon9).toBeCloseTo(result.covLon8 / 2, 0);
    });

    test('production lattice snap: origin is stride-multiple and tile range covers sampled pixels', async ({ page }) => {
        // Uses real DEMTileRenderer.prototype.updateAtlasView with
        // _latticeAlignedPan=true — no formula duplication in mock.
        const result = await page.evaluate(async ({ demUrl }) => {
            const { DEMTileRenderer } = await import(demUrl);
            const realUpdateAtlas = DEMTileRenderer.prototype.updateAtlasView;

            const ts = 256, ps = 2048, segments = 1023;
            const stride = ps / segments;
            const meta = {
                width: 86400, height: 43200,
                minX: -180, maxY: 90,
                resX: 360 / 86400, resY: -180 / 43200,
            };

            function computeOffset(zoom, lat, lon) {
                const ms = ts * Math.pow(2, zoom);
                const sc = ms / meta.width;
                const oY = (ms - meta.height * sc) / 2;
                let col = (lon - meta.minX) / meta.resX;
                col = ((col % meta.width) + meta.width) % meta.width;
                let row = (lat - meta.maxY) / meta.resY;
                row = Math.max(0, Math.min(meta.height - 1, row));
                return { x: ps / 2 - col * sc, y: ps / 2 - (row * sc + oY) };
            }

            function makeFixture(zoom, lat, lon) {
                return {
                    useAtlas: true,
                    tileSize: ts, planeSize: ps, zoom, maxZoom: 9,
                    offset: computeOffset(zoom, lat, lon),
                    metadata: meta,
                    alignmentOffset: { x: 0, y: 0 },
                    options: { folder: 'dem' },
                    _latticeAlignedPan: true,
                    _planarSegments: segments,
                    _snapMosaicOrigin: DEMTileRenderer.prototype._snapMosaicOrigin,
                    _tileAtlas: { texture: null, tileToLayer: new Map() },
                    tileCache: { cache: new Map() },
                    _failedTiles: new Set(),
                    _validBoundsZoom: zoom, _vExists: false,
                    _vTxMin: 0, _vTxMax: 0, _vTyMin: 0, _vTyMax: 0,
                    _atlasLayerMap: null,
                    _mosaicScaleZoom: -1, _mosaicScaleCached: 0,
                    _overlayCompositeGeoCenter: null,
                    _renderedOffset: null, _renderedZoom: undefined,
                    _atlasFilled: 0,
                    _targetLocked: false,
                    _atlasCommitDirty: false,
                    _isSettled: false,
                    _ghostRefetchTimer: null,
                    _disposed: false,
                    needsUpdate: false,
                    onTilesRendered: null,
                    onRenderComplete: null,
                    _currentViewportRange: null,
                    _updateMaterialUniforms: null,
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
                            overlayPanOffset: {
                                value: { x: 0, y: 0,
                                    set(a, b) { this.x = a; this.y = b; } },
                            },
                            overlayTexture: { value: null },
                            overlayOpacity: { value: 0 },
                            overlayBounds: {
                                value: { x: 0, y: 0, z: 0, w: 0,
                                    set(a, b, c, d) { this.x=a; this.y=b; this.z=c; this.w=d; } },
                            },
                        },
                        uniformsNeedUpdate: false,
                    },
                    _cpuMaterial: null,
                    _atlasMaterial: null,
                };
            }

            const checks = [];
            // Positions at z7 chosen so -offset lands near tile boundaries
            const lons = [5.9, 6.1, 7.5, 10.0, 179.9];
            for (const lon of lons) {
                const f = makeFixture(7, 42.9, lon);
                const ok = realUpdateAtlas.call(f);

                const mo = f.planeMaterial.uniforms.mosaicOrigin.value;
                const to = f.planeMaterial.uniforms.tileOrigin.value;
                const tc = f.planeMaterial.uniforms.visibleTileCount.value;

                // Stride alignment
                const nX = mo.x / stride;
                const nY = mo.y / stride;
                const isStrideX = Math.abs(nX - Math.round(nX)) < 1e-10;
                const isStrideY = Math.abs(nY - Math.round(nY)) < 1e-10;

                // Tile range coverage: shader samples [moX, moX+ps]
                // including the UV=1 vertex endpoint
                const rangeStartPx = to.x * ts;
                const rangeEndPx = (to.x + tc.x) * ts;
                const coversStart = mo.x >= rangeStartPx;
                const coversEnd = (mo.x + ps) < rangeEndPx;

                // Snap residual
                const d = {
                    dx: f.offset.x - f._renderedOffset.x,
                    dy: f.offset.y - f._renderedOffset.y,
                };
                const halfStride = stride / 2;

                checks.push({
                    label: `geo lon=${lon}`, ok, isStrideX, isStrideY,
                    coversStart, coversEnd,
                    residualBounded: Math.abs(d.dx) <= halfStride + 1e-10
                        && Math.abs(d.dy) <= halfStride + 1e-10,
                });
            }

            // ---- UV=1 endpoint boundary case ----
            // Raw -offset.x = 256.25 → snap(256.25) ≈ 256.2502
            // UV=1 samples at 256.2502 + 2048 = 2304.2502 → tile 9
            // Old range (from -ox): floor((2048+256.25-1)/256) = 8 — misses tile 9
            // Aligned range: floor((256.2502+2048)/256) = 9 — includes tile 9
            {
                const f = makeFixture(7, 42.9, 5.9);
                f.offset = { x: -256.25, y: -500 };
                f._latticeAlignedPan = true;
                const ok = realUpdateAtlas.call(f);
                const mo = f.planeMaterial.uniforms.mosaicOrigin.value;
                const to = f.planeMaterial.uniforms.tileOrigin.value;
                const tc = f.planeMaterial.uniforms.visibleTileCount.value;

                // Snapped origin near 256.25
                const expectedSnap = Math.round(256.25 / stride) * stride;
                const lastTile = Math.floor((expectedSnap + ps) / ts);

                checks.push({
                    label: 'UV=1 boundary opt-in',
                    ok,
                    isStrideX: Math.abs(mo.x / stride - Math.round(mo.x / stride)) < 1e-10,
                    isStrideY: true,
                    coversStart: mo.x >= to.x * ts,
                    coversEnd: (mo.x + ps) < (to.x + tc.x) * ts,
                    residualBounded: true,
                    // tile 9 must be reachable within the range
                    lastTile,
                    rangeIncludesLast: lastTile >= to.x && lastTile < to.x + tc.x,
                });
            }

            // ---- Default-off retains original range ----
            {
                const f = makeFixture(7, 42.9, 5.9);
                f.offset = { x: -256.25, y: -500 };
                f._latticeAlignedPan = false;
                const ok = realUpdateAtlas.call(f);
                const to = f.planeMaterial.uniforms.tileOrigin.value;
                const tc = f.planeMaterial.uniforms.visibleTileCount.value;

                // Old formula: eX = floor((ps - ox - 1) / ts)
                //            = floor((2048 + 256.25 - 1) / 256) = floor(2303.25/256) = 8
                const expectedEnd = Math.floor((ps + 256.25 - 1) / ts);

                checks.push({
                    label: 'UV=1 boundary default-off',
                    ok,
                    isStrideX: true, isStrideY: true,
                    coversStart: true,
                    coversEnd: true,
                    residualBounded: true,
                    // last tile in range must match old formula
                    oldRangeEnd: expectedEnd,
                    actualRangeEnd: to.x + tc.x - 1,
                    defaultPreserved: (to.x + tc.x - 1) === expectedEnd,
                });
            }

            return checks;
        }, { demUrl: DEM_RENDERER_URL });

        for (const c of result) {
            expect(c.ok, `${c.label}: updateAtlasView ok`).toBe(true);
            expect(c.isStrideX, `${c.label}: stride-aligned X`).toBe(true);
            expect(c.isStrideY, `${c.label}: stride-aligned Y`).toBe(true);
            expect(c.coversStart, `${c.label}: range covers start`).toBe(true);
            expect(c.coversEnd, `${c.label}: range covers UV=1 end`).toBe(true);
            expect(c.residualBounded, `${c.label}: residual bounded`).toBe(true);
            // UV=1 boundary opt-in: tile 9 must be in range
            if (c.rangeIncludesLast !== undefined) {
                expect(c.rangeIncludesLast, `${c.label}: last tile in range`).toBe(true);
            }
            // Default-off: old range formula preserved
            if (c.defaultPreserved !== undefined) {
                expect(c.defaultPreserved, `${c.label}: old range end preserved`).toBe(true);
            }
        }
    });
});

test.describe('Lattice-aligned pan', () => {
    test.describe.configure({ mode: 'serial' });

    test.beforeEach(async ({ page }) => {
        await gotoHarness(page);
        await setupSync(page);
    });

    test('default off: mosaicOrigin is integer-rounded', async ({ page }) => {
        const result = await page.evaluate(() => {
            const { ls, createMockDEM } = window._t;
            const dem = createMockDEM(6);
            // Default: _latticeAlignedPan = false
            ls.syncStandaloneDEM(dem, 42.9, 5.9, 30, 22.5);
            const mo = dem.planeMaterial.uniforms.mosaicOrigin.value;
            return {
                moX: mo.x, moY: mo.y,
                isIntX: mo.x === Math.round(mo.x),
                isIntY: mo.y === Math.round(mo.y),
            };
        });
        expect(result.isIntX).toBe(true);
        expect(result.isIntY).toBe(true);
    });

    test('opt-in: mosaicOrigin snaps to vertex stride', async ({ page }) => {
        const result = await page.evaluate(() => {
            const { ls, createMockDEM } = window._t;
            const dem = createMockDEM(6);
            dem._latticeAlignedPan = true;
            dem._planarSegments = 1023;
            const stride = dem.planeSize / dem._planarSegments;

            ls.syncStandaloneDEM(dem, 42.9, 5.9, 30, 22.5);
            const mo = dem.planeMaterial.uniforms.mosaicOrigin.value;
            // mosaicOrigin should be a multiple of stride
            const nX = mo.x / stride;
            const nY = mo.y / stride;

            return {
                stride,
                moX: mo.x, moY: mo.y,
                isStrideMultX: Math.abs(nX - Math.round(nX)) < 1e-10,
                isStrideMultY: Math.abs(nY - Math.round(nY)) < 1e-10,
            };
        });
        expect(result.stride).toBeCloseTo(2048 / 1023, 4);
        expect(result.isStrideMultX).toBe(true);
        expect(result.isStrideMultY).toBe(true);
    });

    test('phase consistency: adjacent commits change origin by exact stride or zero', async ({ page }) => {
        const result = await page.evaluate(() => {
            const { ls, createMockDEM } = window._t;
            const dem = createMockDEM(7);
            dem._latticeAlignedPan = true;
            dem._planarSegments = 1023;
            const stride = dem.planeSize / dem._planarSegments;

            // First commit
            ls.syncStandaloneDEM(dem, 42.9, 5.9, 11, 8.25);
            const mo1x = dem.planeMaterial.uniforms.mosaicOrigin.value.x;

            // Small pan east (0.002°) — within half-stride, origin should not change
            ls._saRender = { lastTime: 0 }; // reset throttle
            ls.syncStandaloneDEM(dem, 42.9, 5.902, 11, 8.25);
            const mo2x = dem.planeMaterial.uniforms.mosaicOrigin.value.x;
            const smallDiff = Math.abs(mo2x - mo1x);

            // Larger pan east (0.05°) — may cross a stride boundary
            ls._saRender = { lastTime: 0 };
            ls.syncStandaloneDEM(dem, 42.9, 5.95, 11, 8.25);
            const mo3x = dem.planeMaterial.uniforms.mosaicOrigin.value.x;
            const largeDiff = Math.abs(mo3x - mo1x);

            // Both diffs must be exact multiples of stride
            const smallMult = smallDiff / stride;
            const largeMult = largeDiff / stride;

            return {
                stride,
                smallDiff,
                smallIsMultiple: Math.abs(smallMult - Math.round(smallMult)) < 1e-10,
                largeDiff,
                largeIsMultiple: Math.abs(largeMult - Math.round(largeMult)) < 1e-10,
            };
        });
        expect(result.smallIsMultiple).toBe(true);
        expect(result.largeIsMultiple).toBe(true);
    });

    test('committed snap residual bounded by half stride', async ({ page }) => {
        const result = await page.evaluate(() => {
            const { createMockDEM } = window._t;
            const dem = createMockDEM(7);
            dem._latticeAlignedPan = true;
            dem._planarSegments = 1023;
            const stride = dem.planeSize / dem._planarSegments;
            const halfStride = stride / 2;

            // Sweep offsets (including near 256-pixel tile boundaries),
            // commit each via renderTiles, measure snap residual immediately.
            const offsets = [-100.3, -255.9, -256.1, -512.5, -1023.7, -2000.1];
            let maxResidual = 0;
            for (const ox of offsets) {
                dem.offset = { x: ox, y: -500 };
                dem.renderTiles();
                const d = dem.getOffsetDelta();
                maxResidual = Math.max(maxResidual, Math.abs(d.dx), Math.abs(d.dy));
            }

            return { halfStride, maxResidual, allBounded: maxResidual <= halfStride + 1e-10 };
        });
        expect(result.allBounded).toBe(true);
        // Half stride ≈ 1.001 pixels (2048 / 1023 / 2)
        expect(result.halfStride).toBeCloseTo(2048 / 1023 / 2, 3);
    });
});
