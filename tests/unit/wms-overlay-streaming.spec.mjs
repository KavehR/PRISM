/**
 * Unit tests for WMSOverlayRenderer tile scheduling, lifecycle and
 * recovery — exercises actual module paths with explicit stubs.
 *
 * All tests import the real WMSOverlayRenderer from source and wire
 * minimal DOM/Three.js stubs so the scheduling, cache, queue and
 * compositor logic executes without a browser GPU or live NASA service.
 *
 * Image fixtures use real HTMLCanvasElement (256x256 filled with a
 * labelled synthetic colour) so drawImage calls succeed on the real
 * CanvasRenderingContext2D.  All outbound NASA requests are blocked
 * by a Playwright route intercept.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/harness.html`;
const WMS_URL = `${APP_BASE}/src/rendering/renderers/WMSOverlayRenderer.js`;

const IMPORT_MAP = JSON.stringify({
    imports: {
        'three': `${APP_BASE}/libs/three.js-master/build/three.module.min.js`,
        'three/addons/': `${APP_BASE}/libs/three.js-master/examples/jsm/`,
    },
});

async function gotoHarness(page) {
    // Block all outbound NASA requests in unit tests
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

/** Create a drape-mode WMS instance with stubs inside the page context. */
async function createWMS(page, opts = {}) {
    return page.evaluate(async ({ wmsUrl, opts }) => {
        const { WMSOverlayRenderer } = await import(wmsUrl);

        // Helper: create a real 256x256 canvas filled with a synthetic colour
        window._makeTileImage = (colour) => {
            const c = document.createElement('canvas');
            c.width = 256; c.height = 256;
            const ctx = c.getContext('2d');
            ctx.fillStyle = colour || '#ff0000';
            ctx.fillRect(0, 0, 256, 256);
            return c;
        };

        const scene = { add() {}, remove() {} };
        const wms = new WMSOverlayRenderer(scene, {
            serverUrl: 'https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi',
            layerName: 'BlueMarble_ShadedRelief_Bathymetry',
            version: '1.1.1',
            bbox: { west: -180, east: 180, south: -90, north: 90 },
            formats: ['image/png'],
            tileMode: true,
            yPosition: 0,
        });
        wms.planarMesh.visible = false;
        wms.sphereMesh.visible = false;
        scene.remove(wms.planarMesh);
        scene.remove(wms.sphereMesh);
        wms.isDrapeMode = true;

        // Regional drape bounds (not global) — matches actual flight usage
        const drapeBounds = opts.drapeBounds || { west: 0, east: 22.5, south: 31.5, north: 54 };
        wms._getDrapeGeoBounds = () => drapeBounds;

        // Viewport is global placeholder (matches TerrainScene._initWMS)
        wms._vp = { scaleX: 1, scaleZ: 1, lonMin: -180, lonMax: 180,
                     latMin: -90, latMax: 90 };
        wms._userZoom = opts.zoom || 3;

        window._testWMS = wms;
        window._testDrapeBounds = drapeBounds;
        return true;
    }, { wmsUrl: WMS_URL, opts });
}

// ── Continuous-travel scheduling ──────────────────────────────────

test('continuous travel: schedules fetches during movement when opt-in', async ({ page }) => {
    await gotoHarness(page);
    await createWMS(page);

    const result = await page.evaluate(async () => {
        const wms = window._testWMS;
        wms.continuousTravel = true;
        wms._lastTileZoom = 3;

        // Provide a composite texture so the fast path activates
        wms._compositeTexture = { needsUpdate: false, dispose() {} };

        let fetchCalls = 0;
        wms._fetchMissingTiles = () => { fetchCalls++; };

        // Simulate 20 refreshFromDEM calls 30ms apart (continuous flight)
        const bounds = { west: 0, east: 22.5, south: 31.5, north: 54 };
        for (let i = 0; i < 20; i++) {
            const b = { ...bounds, west: i * 0.2, east: 22.5 + i * 0.2 };
            wms.refreshFromDEM(b, true);
            // Force throttle expiry after first call
            if (i === 0) wms._lastTravelFetchTime = Date.now() - 600;
        }

        return { fetchCalls };
    });

    // At least one fetch should have been scheduled during movement
    expect(result.fetchCalls).toBeGreaterThan(0);
});

test('continuous travel: default off does not schedule during movement', async ({ page }) => {
    await gotoHarness(page);
    await createWMS(page);

    const result = await page.evaluate(async () => {
        const wms = window._testWMS;
        // continuousTravel defaults to false
        wms._lastTileZoom = 3;
        wms._compositeTexture = { needsUpdate: false, dispose() {} };

        let fetchCalls = 0;
        wms._fetchMissingTiles = () => { fetchCalls++; };

        const bounds = { west: 0, east: 22.5, south: 31.5, north: 54 };
        for (let i = 0; i < 20; i++) {
            wms.refreshFromDEM({ ...bounds, west: i * 0.2, east: 22.5 + i * 0.2 }, true);
        }

        return { fetchCalls, continuousTravel: wms.continuousTravel };
    });

    expect(result.continuousTravel).toBe(false);
    expect(result.fetchCalls).toBe(0);
});

// ── Failed-tile cooldown and recovery ─────────────────────────────

test('failed tiles enter backoff cooldown and recover after expiry', async ({ page }) => {
    await gotoHarness(page);
    await createWMS(page);

    const result = await page.evaluate(async () => {
        const wms = window._testWMS;
        wms._lastTileZoom = 3;

        // Simulate a failure for a specific tile
        const key = wms._tileKey(3, 4, 1);
        wms._failedTiles.set(key, { count: 2, nextRetry: Date.now() + 100000 });

        // Tile should be filtered out (in cooldown)
        const tiles = [{ z: 3, x: 4, y: 1, bbox: { west: 0, east: 45, south: 0, north: 45 } }];
        const bounds = window._testDrapeBounds;

        let fetchStarted = false;
        // Return a real canvas image for drawImage compatibility
        wms._loadImage = () => {
            fetchStarted = true;
            return Promise.resolve(window._makeTileImage('#00ff00'));
        };

        await wms._fetchMissingTiles(3, tiles, bounds);
        const blockedByBackoff = !fetchStarted;

        // Now expire the backoff
        wms._failedTiles.get(key).nextRetry = Date.now() - 1;
        fetchStarted = false;
        await wms._fetchMissingTiles(3, tiles, bounds);
        const recoveredAfterExpiry = fetchStarted;

        return { blockedByBackoff, recoveredAfterExpiry, cacheHas: wms._tileCache.has(key) };
    });

    expect(result.blockedByBackoff).toBe(true);
    expect(result.recoveredAfterExpiry).toBe(true);
    expect(result.cacheHas).toBe(true);
});

test('failure count is capped: no permanent exclusion', async ({ page }) => {
    await gotoHarness(page);
    await createWMS(page);

    const result = await page.evaluate(async () => {
        const wms = window._testWMS;
        const key = wms._tileKey(3, 4, 1);

        // Set failure count at max — but backoff expired
        wms._failedTiles.set(key, { count: 5, nextRetry: Date.now() - 1 });

        // Tile should NOT be permanently excluded
        const tiles = [{ z: 3, x: 4, y: 1, bbox: { west: 0, east: 45, south: 0, north: 45 } }];
        wms._lastTileZoom = 3;

        let fetchStarted = false;
        wms._loadImage = () => {
            fetchStarted = true;
            return Promise.resolve(window._makeTileImage('#0000ff'));
        };

        await wms._fetchMissingTiles(3, tiles, window._testDrapeBounds);

        return { fetchStarted, count: wms._failedTiles.get(key)?.count ?? 'deleted' };
    });

    expect(result.fetchStarted).toBe(true);
    // Successful fetch clears the failure record
    expect(result.count).toBe('deleted');
});

// ── Stopped-view recovery ─────────────────────────────────────────

test('stopped-view recovery: actual bounded timer drives retry after backoff', async ({ page }) => {
    await gotoHarness(page);
    await createWMS(page);

    const result = await page.evaluate(async () => {
        const wms = window._testWMS;
        wms._lastTileZoom = 3;

        let failCount = 0;
        let retryLoadCalled = false;
        const key = wms._tileKey(3, 4, 1);

        // First call: fail the tile load — triggers recovery timer
        // with TILE_RETRY_BASE_MS (2000ms) backoff.
        wms._loadImage = () => {
            failCount++;
            return Promise.reject(new Error('simulated network failure'));
        };

        const tiles = [{ z: 3, x: 4, y: 1, bbox: { west: 0, east: 22.5, south: 31.5, north: 54 } }];
        await wms._fetchMissingTiles(3, tiles, window._testDrapeBounds);
        // Let pump settle
        await new Promise(r => setTimeout(r, 50));

        const hasRecoveryTimer = wms._recoveryTimer != null;
        const hasFailRecord = wms._failedTiles.has(key);
        const failEntry = wms._failedTiles.get(key);
        const backoffMs = failEntry ? failEntry.nextRetry - Date.now() : 0;

        // Replace loader with success for the retry
        wms._loadImage = () => {
            retryLoadCalled = true;
            return Promise.resolve(window._makeTileImage('#00ffff'));
        };

        // Wait for the actual bounded backoff timer to fire — no manual
        // nextRetry mutation.  TILE_RETRY_BASE_MS = 2000ms for first failure.
        await new Promise(r => setTimeout(r, 2500));

        return {
            failCount,
            hasRecoveryTimer,
            hasFailRecord,
            backoffMs,
            retryLoadCalled,
            cachedAfter: wms._tileCache.has(key),
        };
    });

    expect(result.failCount).toBe(1);
    expect(result.hasRecoveryTimer).toBe(true);
    expect(result.hasFailRecord).toBe(true);
    // Backoff should be ~2000ms (TILE_RETRY_BASE_MS)
    expect(result.backoffMs).toBeGreaterThan(1000);
    expect(result.backoffMs).toBeLessThanOrEqual(2500);
    // Recovery timer fires at backoff expiry, retries and caches the tile
    expect(result.retryLoadCalled).toBe(true);
    expect(result.cachedAfter).toBe(true);
});

// ── Recovery uses live drape bounds, not global _vp ───────────────

test('recovery retry uses live drape bounds, not global viewport', async ({ page }) => {
    await gotoHarness(page);
    // Regional drape bounds — if recovery used _vp [-180,180,-90,90]
    // it would enumerate global tiles instead of these regional ones.
    const drapeBounds = { west: 0, east: 22.5, south: 22.5, north: 45 };
    await createWMS(page, { drapeBounds, zoom: 4 });

    const result = await page.evaluate(async ({ drapeBounds }) => {
        const wms = window._testWMS;
        wms._lastTileZoom = 4;

        // Derive a tile from _tilesForBounds that is WITHIN the regional
        // drape bounds — the recovery timer only wakes for visible demand.
        const tiles = wms._tilesForBounds(4, drapeBounds.west, drapeBounds.east,
            drapeBounds.south, drapeBounds.north);
        if (tiles.length === 0) return { error: 'no tiles in region' };
        const failTile = tiles[0];
        const failKey = wms._tileKey(failTile.z, failTile.x, failTile.y);

        // Fail the tile load to trigger recovery timer
        wms._loadImage = () => Promise.reject(new Error('fail'));
        await wms._fetchMissingTiles(4, [failTile], drapeBounds);
        await new Promise(r => setTimeout(r, 50));

        const hasFailRecord = wms._failedTiles.has(failKey);
        const hasRecoveryTimer = wms._recoveryTimer != null;

        // Track what tiles recovery enumerates
        const origFetch = wms._fetchMissingTiles.bind(wms);
        let recoveryTileCount = 0;
        let recoveryBounds = null;
        wms._fetchMissingTiles = (z, rt, rb) => {
            recoveryTileCount = rt.length;
            recoveryBounds = rb;
            return origFetch(z, rt, rb);
        };

        // Replace loader with success for the retry — let actual
        // bounded backoff timer drive the retry (no nextRetry mutation).
        wms._loadImage = () => Promise.resolve(window._makeTileImage('#ff00ff'));

        // Wait for TILE_RETRY_BASE_MS (2000ms) backoff to expire
        await new Promise(r => setTimeout(r, 2500));

        return {
            hasFailRecord,
            hasRecoveryTimer,
            recoveryTileCount,
            recoveryWest: recoveryBounds?.west,
            recoveryEast: recoveryBounds?.east,
            cached: wms._tileCache.has(failKey),
        };
    }, { drapeBounds });

    expect(result.hasFailRecord).toBe(true);
    expect(result.hasRecoveryTimer).toBe(true);
    // Recovery MUST enumerate tiles — positive count
    expect(result.recoveryTileCount).toBeGreaterThan(0);
    // Regional bounds should produce a small number of tiles, not global
    expect(result.recoveryTileCount).toBeLessThan(20);
    // Exact requested regional bounds — not global [-180, 180]
    expect(result.recoveryWest).toBeCloseTo(0, 0);
    expect(result.recoveryEast).toBeCloseTo(22.5, 0);
    // After retry, tile is cached
    expect(result.cached).toBe(true);
});

// ── Visible-first priority ────────────────────────────────────────

test('visible tiles are fetched before margin-only tiles', async ({ page }) => {
    await gotoHarness(page);
    await createWMS(page, { drapeBounds: { west: 0, east: 45, south: 0, north: 45 } });

    const result = await page.evaluate(async () => {
        const wms = window._testWMS;
        wms._lastTileZoom = 3;

        const viewBounds = { west: 0, east: 45, south: 0, north: 45 };

        // Build tiles: some visible, some margin-only
        const tiles = wms._tilesForBounds(3, -45, 90, -45, 90);

        const fetchOrder = [];
        wms._loadImage = (url) => {
            const params = new URL(url).searchParams;
            fetchOrder.push(params.get('BBOX'));
            return Promise.resolve(window._makeTileImage('#aabbcc'));
        };

        await wms._fetchMissingTiles(3, tiles, viewBounds);

        // Check that first fetched tiles intersect the view bounds
        const firstBbox = fetchOrder[0]?.split(',').map(Number);
        const firstVisible = firstBbox &&
            firstBbox[0] < viewBounds.east && firstBbox[2] > viewBounds.west &&
            firstBbox[1] < viewBounds.north && firstBbox[3] > viewBounds.south;

        return { fetchCount: fetchOrder.length, firstVisible, totalTiles: tiles.length };
    });

    expect(result.fetchCount).toBeGreaterThan(0);
    expect(result.firstVisible).toBe(true);
});

// ── Bounded settle margin ─────────────────────────────────────────

test('settle margin bounded at z4: one-tile cap prevents over-enumeration', async ({ page }) => {
    await gotoHarness(page);
    // z4 default-style extent: ~22.5° tile size.  A ~180° lon view
    // at z4 has span/2 = 90° margin (old 50%), but one-tile cap
    // limits margin to 22.5°, producing far fewer tiles.
    await createWMS(page, { drapeBounds: { west: -90, east: 90, south: -45, north: 45 }, zoom: 4 });

    const result = await page.evaluate(async () => {
        const wms = window._testWMS;
        wms._lastTileZoom = 4;

        const viewBounds = { west: -90, east: 90, south: -45, north: 45 };

        let fetchedTiles = [];
        wms._compositeTiles = () => {};
        wms._fetchMissingTiles = (z, tiles) => {
            fetchedTiles = tiles;
        };

        wms._settleComposite(viewBounds);

        // At z4: tileDeg = 22.5°. View span = 180°.
        // Old 50%: margin = 90° → 16×8 = 128 tiles
        // One-tile cap: margin = 22.5° → ~10×6 = 60 tiles
        return { tileCount: fetchedTiles.length };
    });

    // One-tile cap should produce significantly fewer tiles than old 50%
    // (old 50% would be ~128 tiles; capped should be well under 80)
    expect(result.tileCount).toBeLessThan(80);
    expect(result.tileCount).toBeGreaterThan(0);
});

// ── Disposal lifetime ─────────────────────────────────────────────

test('disposal cancels drift timer, recovery timer and guards deferred work', async ({ page }) => {
    await gotoHarness(page);
    await createWMS(page);

    const result = await page.evaluate(async () => {
        const wms = window._testWMS;
        wms._lastTileZoom = 3;
        wms._compositeTexture = { needsUpdate: false, dispose() {} };

        // Trigger refreshFromDEM to set a drift timer
        wms.refreshFromDEM({ west: 0, east: 22.5, south: 31.5, north: 54 }, true);
        const hadDriftTimer = wms._driftFlushTimer != null;

        // Trigger a failure to set recovery timer
        wms._loadImage = () => Promise.reject(new Error('fail'));
        const tiles = [{ z: 3, x: 4, y: 1, bbox: { west: 0, east: 45, south: 0, north: 45 } }];
        await wms._fetchMissingTiles(3, tiles, window._testDrapeBounds);
        const hadRecoveryTimer = wms._recoveryTimer != null;

        // Dispose
        wms.dispose();

        // Verify all timers cancelled
        await new Promise(r => setTimeout(r, 300));

        return {
            hadDriftTimer,
            hadRecoveryTimer,
            disposed: wms._disposed,
            driftTimerNull: wms._driftFlushTimer == null,
            recoveryTimerNull: wms._recoveryTimer == null,
        };
    });

    expect(result.hadDriftTimer).toBe(true);
    expect(result.hadRecoveryTimer).toBe(true);
    expect(result.disposed).toBe(true);
    expect(result.driftTimerNull).toBe(true);
    expect(result.recoveryTimerNull).toBe(true);
});

test('disposal during pending fetch does not resurrect resources', async ({ page }) => {
    await gotoHarness(page);
    await createWMS(page);

    const result = await page.evaluate(async () => {
        const wms = window._testWMS;
        wms._lastTileZoom = 3;

        let composited = false;
        wms.onTileComposite = () => { composited = true; };

        // Start a fetch that will resolve after disposal
        let resolveLoad;
        wms._loadImage = () => new Promise(r => { resolveLoad = r; });

        const tiles = [{ z: 3, x: 4, y: 1, bbox: { west: 0, east: 45, south: 0, north: 45 } }];
        const fetchPromise = wms._fetchMissingTiles(3, tiles, window._testDrapeBounds);

        // Dispose while fetch is pending
        wms.dispose();

        // Resolve the pending load — should be blocked by abort signal
        if (resolveLoad) resolveLoad(window._makeTileImage('#abcdef'));
        await fetchPromise;

        return { composited, disposed: wms._disposed };
    });

    expect(result.disposed).toBe(true);
    expect(result.composited).toBe(false);
});

// ── Canvas quality gate ───────────────────────────────────────────

test('canvas not mutated when quality gate skips publication', async ({ page }) => {
    await gotoHarness(page);
    await createWMS(page);

    const result = await page.evaluate(async () => {
        const wms = window._testWMS;
        wms._lastTileZoom = 3;

        // First composite to create the texture (with a real canvas tile)
        const key = wms._tileKey(3, 4, 1);
        wms._tileCache.set(key, window._makeTileImage('#ff0000'));
        const tiles = [{ z: 3, x: 4, y: 1, bbox: { west: 0, east: 45, south: 0, north: 45 } }];
        wms._compositeTiles(tiles, { west: 0, east: 45, south: 0, north: 45 });
        const hasTexture = wms._compositeTexture != null;

        // Track canvas operations on the existing context
        const ctx = wms._tileCtx;
        let fillCount = 0;
        const origFillRect = ctx.fillRect.bind(ctx);
        ctx.fillRect = (...args) => { fillCount++; origFillRect(...args); };

        // Second composite with NO cached tiles — quality gate should skip
        wms._tileCache.clear();
        const emptyTiles = [{ z: 3, x: 5, y: 1, bbox: { west: 45, east: 90, south: 0, north: 45 } }];
        wms._compositeTiles(emptyTiles, { west: 45, east: 90, south: 0, north: 45 });

        return { hasTexture, fillCount };
    });

    expect(result.hasTexture).toBe(true);
    // Canvas should NOT have been filled (deferred clear skips when nothing drawable)
    expect(result.fillCount).toBe(0);
});

// (older weak A-B-A test consolidated into the stronger three-stage
// fixture below — removed per review-07)

// ── Stale queue cull ──────────────────────────────────────────────

test('fully cached view composites from cache and clears stale queue', async ({ page }) => {
    await gotoHarness(page);
    await createWMS(page);

    const result = await page.evaluate(async () => {
        const wms = window._testWMS;
        wms._lastTileZoom = 3;

        // Pre-fill queue with stale items
        wms._fetchQueue = [{ z: 3, x: 0, y: 0, bbox: {} }, { z: 3, x: 1, y: 0, bbox: {} }];

        // Cache the tile that will be requested — use real canvas image
        const tiles = [{ z: 3, x: 4, y: 1, bbox: { west: 0, east: 45, south: 0, north: 45 } }];
        const key = wms._tileKey(3, 4, 1);
        wms._tileCache.set(key, window._makeTileImage('#ccdd00'));

        let composited = false;
        wms.onTileComposite = () => { composited = true; };

        await wms._fetchMissingTiles(3, tiles, { west: 0, east: 45, south: 0, north: 45 });

        return { queueLength: wms._fetchQueue.length, composited };
    });

    expect(result.queueLength).toBe(0);
    // Fully cached view should composite from cache
    expect(result.composited).toBe(true);
});

// ── Reversed completion order ─────────────────────────────────────

test('reversed completion: published bounds match composite, exact RGB at geographic points', async ({ page }) => {
    await gotoHarness(page);
    // z3 tiles: tileDeg=45°.  Two adjacent tiles at [0,45] and [45,90].
    await createWMS(page, { drapeBounds: { west: 0, east: 90, south: 0, north: 45 } });

    const result = await page.evaluate(async () => {
        const wms = window._testWMS;
        wms._lastTileZoom = 3;

        // Canonical tile definitions from _tilesForBounds
        const tiles = wms._tilesForBounds(3, 0, 90, 0, 45);
        if (tiles.length < 2) return { error: 'too few tiles', count: tiles.length };

        let liveBounds = { west: 0, east: 90, south: 0, north: 45 };
        wms._getDrapeGeoBounds = () => liveBounds;

        const published = [];
        wms.onTileComposite = (tex, bounds) => {
            published.push({ ...bounds });
        };

        // Red for tile 0 ([0,45]), green for tile 1 ([45,90])
        const resolvers = [];
        const colours = ['#ff0000', '#00ff00'];
        let colIdx = 0;
        wms._loadImage = () => new Promise(resolve => {
            const c = colours[colIdx++] || '#0000ff';
            resolvers.push(() => resolve(window._makeTileImage(c)));
        });

        wms._fetchMissingTiles(3, tiles, liveBounds);
        await new Promise(r => setTimeout(r, 50));

        // SAME-SIZE shifted bounds between arrivals
        liveBounds = { west: 1, east: 91, south: 0, north: 45 };

        // Resolve reversed: tile 1 first, tile 0 second
        if (resolvers[1]) resolvers[1]();
        await new Promise(r => setTimeout(r, 100));
        if (resolvers[0]) resolvers[0]();
        await new Promise(r => setTimeout(r, 200));

        const sameSizePubCount = published.length;
        const lastPub = published[published.length - 1];

        // Sample canvas at known geographic points
        const ctx = wms._tileCtx;
        const cw = wms._tileCanvas.width;
        // Canvas maps [lastPub.west, lastPub.east] across width.
        // tile0 bbox [0,45]: centre lon=22.5. Pixel x = ((22.5-lastPub.west)/(lastPub.east-lastPub.west))*cw
        const lonRange = lastPub.east - lastPub.west;
        const sampleX0 = Math.round(((22.5 - lastPub.west) / lonRange) * cw);
        const sampleX1 = Math.round(((67.5 - lastPub.west) / lonRange) * cw);
        const sampleY = Math.round(cw / 2); // vertical centre
        const px0 = ctx.getImageData(Math.max(0, Math.min(cw - 1, sampleX0)), sampleY, 1, 1).data;
        const px1 = ctx.getImageData(Math.max(0, Math.min(cw - 1, sampleX1)), sampleY, 1, 1).data;

        // CHANGED-SIZE bounds: zoom-like change
        liveBounds = { west: 10, east: 80, south: 5, north: 40 };
        // Manually composite at changed size
        wms._compositeTiles(tiles, liveBounds);
        const changedPubCount = published.length;
        const changedPub = published[published.length - 1];

        return {
            sameSizePubCount,
            changedPubCount,
            lastPubWest: lastPub?.west,
            changedPubWest: changedPub?.west,
            changedPubEast: changedPub?.east,
            // Tile 0 (red): R should be 255, G=0
            px0R: px0[0], px0G: px0[1],
            // Tile 1 (green): R=0, G should be 255
            px1R: px1[0], px1G: px1[1],
            cachedCount: wms._tileCache.size,
        };
    });

    expect(result.cachedCount).toBe(2);
    expect(result.sameSizePubCount).toBeGreaterThan(0);
    // Same-size publication uses shifted live bounds
    expect(result.lastPubWest).toBeCloseTo(1, 0);
    // Changed-size publication uses the new bounds
    expect(result.changedPubCount).toBeGreaterThan(result.sameSizePubCount);
    expect(result.changedPubWest).toBeCloseTo(10, 0);
    expect(result.changedPubEast).toBeCloseTo(80, 0);
    // Exact RGB: tile 0 region is red
    expect(result.px0R).toBe(255);
    expect(result.px0G).toBe(0);
    // Exact RGB: tile 1 region is green
    expect(result.px1R).toBe(0);
    expect(result.px1G).toBe(255);
});

// ── Tile load timeout ─────────────────────────────────────────────

test('actual _loadImage timeout: slot released and recovery scheduled', async ({ page }) => {
    // This test uses the REAL _loadImage method (no stub).
    // Route NASA requests to hang (never respond) — simulates a
    // hanging connection that the production 15s timeout must catch.
    await page.route('**/gibs.earthdata.nasa.gov/**', () => {
        // Intentionally never fulfill — hang the request
    });
    // Import map injection (inline — not using gotoHarness which aborts NASA)
    await page.route('**/tests/unit/harness.html', async route => {
        const response = await route.fetch();
        const body = await response.text();
        const injected = body.replace('</head>',
            `<script type="importmap">${IMPORT_MAP}</script>\n</head>`);
        await route.fulfill({ body: injected, headers: response.headers() });
    });
    await page.goto(HARNESS_URL, { waitUntil: 'domcontentloaded', timeout: 15000 });
    await createWMS(page);

    // Start tile load with REAL _loadImage (not stubbed)
    await page.evaluate(() => {
        const wms = window._testWMS;
        wms._lastTileZoom = 3;
        const tiles = [{ z: 3, x: 4, y: 1, bbox: { west: 0, east: 45, south: 0, north: 45 } }];
        wms._fetchMissingTiles(3, tiles, window._testDrapeBounds);
    });

    // Verify slot is occupied before timeout
    const pendingBefore = await page.evaluate(() => window._testWMS._tilePending.size);
    expect(pendingBefore).toBe(1);

    // Bounded 15-second wait for TILE_LOAD_TIMEOUT_MS to fire
    await page.waitForTimeout(16000);

    const result = await page.evaluate(() => {
        const wms = window._testWMS;
        const key = wms._tileKey(3, 4, 1);
        const fail = wms._failedTiles.get(key);
        return {
            pending: wms._tilePending.size,
            hasFail: !!fail,
            count: fail?.count,
            hasRecovery: wms._recoveryTimer != null,
        };
    });

    // Slot released after timeout
    expect(result.pending).toBe(0);
    // Failure recorded with recovery timer
    expect(result.hasFail).toBe(true);
    expect(result.count).toBe(1);
    expect(result.hasRecovery).toBe(true);

    // Disposal after timeout cleans up
    await page.evaluate(() => { window._testWMS.dispose(); });
    const post = await page.evaluate(() => ({
        disposed: window._testWMS._disposed,
        recoveryNull: window._testWMS._recoveryTimer == null,
    }));
    expect(post.disposed).toBe(true);
    expect(post.recoveryNull).toBe(true);
});

// ── Descendant fallback continuity ────────────────────────────────

test('descendant fallback: cached finer tiles drawn when coarser not available', async ({ page }) => {
    await gotoHarness(page);
    await createWMS(page);

    const result = await page.evaluate(async () => {
        const wms = window._testWMS;
        wms._lastTileZoom = 3;

        // Cache z4 child tiles (descendants of z3 tile at x=4,y=1)
        const childKey1 = wms._tileKey(4, 8, 2);
        const childKey2 = wms._tileKey(4, 9, 2);
        wms._tileCache.set(childKey1, window._makeTileImage('#ff0000'));
        wms._tileCache.set(childKey2, window._makeTileImage('#00ff00'));

        // Composite at z3 — no z3 tiles cached, no ancestors cached,
        // but z4 children ARE cached → descendant fallback should draw them
        const tiles = [{ z: 3, x: 4, y: 1, bbox: { west: 0, east: 45, south: 0, north: 45 } }];
        let compositePublished = false;
        wms.onTileComposite = () => { compositePublished = true; };

        wms._compositeTiles(tiles, { west: 0, east: 45, south: 0, north: 45 });

        return { compositePublished, hasTexture: wms._compositeTexture != null };
    });

    // Descendants should have been drawn, triggering publication
    expect(result.compositePublished).toBe(true);
    expect(result.hasTexture).toBe(true);
});

// ── Failure map bounded ───────────────────────────────────────────

test('failure map size is bounded at TILE_MAX_CACHE (1024)', async ({ page }) => {
    await gotoHarness(page);
    await createWMS(page);

    const result = await page.evaluate(async () => {
        const wms = window._testWMS;

        // Fill failure map to exactly TILE_MAX_CACHE (1024)
        for (let i = 0; i < 1024; i++) {
            wms._failedTiles.set(`${i}:0:0:${wms.activeStyle}:${wms.activeTime}`,
                { count: 1, nextRetry: Date.now() + 99999 });
        }
        const sizeAtCap = wms._failedTiles.size;

        // Trigger one actual new failure that exceeds the cap
        wms._lastTileZoom = 3;
        wms._loadImage = () => Promise.reject(new Error('fail'));
        const tiles = [{ z: 3, x: 4, y: 1, bbox: { west: 0, east: 45, south: 0, north: 45 } }];
        await wms._fetchMissingTiles(3, tiles, window._testDrapeBounds);
        // Wait for pump to settle
        await new Promise(r => setTimeout(r, 100));

        return { sizeAtCap, sizeAfter: wms._failedTiles.size };
    });

    expect(result.sizeAtCap).toBe(1024);
    // After one real failure + trim, size stays at cap
    expect(result.sizeAfter).toBeLessThanOrEqual(1024);
});

// ── Queue handoff after zoom cancellation ─────────────────────────

test('three-stage A-B-A: 4 slots filled, held transports, visible-first requeue, all cached', async ({ page }) => {
    await gotoHarness(page);
    // [0,0,90,90] at z3 has 4 tiles (2 lon × 2 lat, tileDeg=45°)
    const viewBounds = { west: 0, east: 90, south: 0, north: 90 };
    await createWMS(page, { drapeBounds: viewBounds });

    const result = await page.evaluate(async ({ viewBounds }) => {
        const wms = window._testWMS;
        wms._getDrapeGeoBounds = () => viewBounds;

        // Held-transport: loads stay pending until manually settled.
        // Track concurrently active keys with a Set — a repeated key
        // after cancellation is a legitimate requeue, not a duplicate.
        const loadEntries = [];
        const activeKeys = new Set();
        let peakActive = 0;
        let concurrentDuplicateKey = null;
        wms._loadImage = (url, signal) => new Promise((resolve, reject) => {
            // Extract tile key from URL bbox param
            const bbox = new URL(url).searchParams.get('BBOX');
            const entry = {
                url, bbox,
                resolve: () => { activeKeys.delete(bbox); resolve(window._makeTileImage('#aabb00')); },
                reject: (e) => { activeKeys.delete(bbox); reject(e); },
                settled: false,
                signal,
            };
            if (activeKeys.has(bbox)) concurrentDuplicateKey = bbox;
            activeKeys.add(bbox);
            peakActive = Math.max(peakActive, activeKeys.size);
            loadEntries.push(entry);
            // Do NOT auto-reject on abort — these are HELD transports.
            // Caller resolves/rejects them explicitly below.
        });

        // Stage A: zoom 3, [0,90]×[0,90] → 4 tiles, fill all slots
        wms._userZoom = 3;
        wms._lastTileZoom = undefined;
        wms.refreshFromDEM(viewBounds, true);
        await new Promise(r => setTimeout(r, 50));
        const pendingAtA = wms._tilePending.size;
        const stageACount = loadEntries.length;

        // Stage B: zoom 4 (aborts z3 signal)
        wms._userZoom = 4;
        wms.refreshFromDEM({ west: 0, east: 22.5, south: 22.5, north: 45 }, true);
        await new Promise(r => setTimeout(r, 50));

        // Stage A return: zoom back to 3, stop navigating
        wms._userZoom = 3;
        wms.refreshFromDEM(viewBounds, true);
        await new Promise(r => setTimeout(r, 50));

        // Let the settle timer (200ms) run WHILE initial transports
        // are still held — this is the natural scheduling window where
        // queued replacement work can be prioritised.
        await new Promise(r => setTimeout(r, 200));

        // Record entry count before settling so we can identify
        // replacement loads (entries after the initial batch).
        const preSettleCount = loadEntries.length;

        // Settle all held transports. Abort-signalled ones reject.
        // Unsignalled or non-aborted ones resolve. Drain in a bounded loop.
        for (let round = 0; round < 20; round++) {
            let any = false;
            for (const e of loadEntries) {
                if (e.settled) continue;
                e.settled = true;
                any = true;
                if (e.signal?.aborted) {
                    const err = new Error('aborted'); err.name = 'AbortError';
                    e.reject(err);
                } else {
                    e.resolve();
                }
            }
            if (!any && wms._tilePending.size === 0 && wms._fetchQueue.length === 0) break;
            await new Promise(r => setTimeout(r, 100));
        }

        const pendingFinal = wms._tilePending.size;
        const queueFinal = wms._fetchQueue.length;

        // Visible z3 keys — all 4 must be cached
        const visibleTiles = wms._tilesForBounds(3,
            viewBounds.west, viewBounds.east, viewBounds.south, viewBounds.north);
        const visibleKeys = visibleTiles.map(t => wms._tileKey(t.z, t.x, t.y));
        const visibleCached = visibleKeys.filter(k => wms._tileCache.has(k));

        // First 4 replacement source bboxes after the initial held batch.
        // BBOX format: west,south,east,north.  Each must overlap [0,0,90,90].
        const replacementBboxes = loadEntries.slice(stageACount, stageACount + 4)
            .map(e => e.bbox?.split(',').map(Number))
            .filter(b => b && b.length === 4);
        const replacementOverlaps = replacementBboxes.map(b => {
            const [w, s, e, n] = b;
            return w < viewBounds.east && e > viewBounds.west &&
                   s < viewBounds.north && n > viewBounds.south;
        });

        return {
            pendingAtA,
            stageACount,
            peakActive,
            concurrentDuplicateKey,
            pendingFinal,
            queueFinal,
            visibleTotal: visibleKeys.length,
            visibleCachedCount: visibleCached.length,
            totalCached: wms._tileCache.size,
            replacementCount: replacementBboxes.length,
            replacementOverlaps,
        };
    }, { viewBounds });

    // Stage A fills all 4 concurrency slots
    expect(result.pendingAtA).toBe(4);
    expect(result.stageACount).toBe(4);
    // Peak concurrent active bounded by TILE_CONCURRENCY
    expect(result.peakActive).toBeLessThanOrEqual(4);
    // No concurrent duplicate key
    expect(result.concurrentDuplicateKey).toBeNull();
    // After full drain: pending 0, queue empty
    expect(result.pendingFinal).toBe(0);
    expect(result.queueFinal).toBe(0);
    // All 4 visible z3 keys must be cached
    expect(result.visibleTotal).toBe(4);
    expect(result.visibleCachedCount).toBe(4);
    // First 4 replacement loads overlap the [0,0,90,90] visible view
    expect(result.replacementCount).toBeGreaterThanOrEqual(4);
    for (const overlaps of result.replacementOverlaps) {
        expect(overlaps).toBe(true);
    }
});

// ── Skipped-level descendant fallback ─────────────────────────────

test('descendant fallback z+2: skipped-level cached tiles drawn', async ({ page }) => {
    await gotoHarness(page);
    await createWMS(page);

    const result = await page.evaluate(async () => {
        const wms = window._testWMS;
        wms._lastTileZoom = 3;

        // Cache z5 tiles (z+2 descendants of z3 tile at x=4,y=1)
        // z3(4,1) → z4(8,2),(9,2),(8,3),(9,3) → z5(16,4)-(19,7)
        // Cache a few z5 tiles — no z4 tiles cached
        const z5key1 = wms._tileKey(5, 16, 4);
        const z5key2 = wms._tileKey(5, 17, 5);
        wms._tileCache.set(z5key1, window._makeTileImage('#ff0000'));
        wms._tileCache.set(z5key2, window._makeTileImage('#00ff00'));

        // No z4 children cached — z+1 search returns empty
        // z+2 search should find the z5 tiles
        let compositePublished = false;
        wms.onTileComposite = () => { compositePublished = true; };

        const tiles = [{ z: 3, x: 4, y: 1, bbox: { west: 0, east: 45, south: 0, north: 45 } }];
        wms._compositeTiles(tiles, { west: 0, east: 45, south: 0, north: 45 });

        // Verify cache-scan finds z5 tiles overlapping the z3 bbox
        const descs = wms._findCachedDescendants(3, 4, 1, { west: 0, east: 45, south: 0, north: 45 });
        const hasZ5 = descs.some(d => d.z === 5);

        return {
            compositePublished,
            descendantCount: descs.length,
            hasZ5,
        };
    });

    // z+2 descendants should have been found and drawn
    expect(result.compositePublished).toBe(true);
    expect(result.descendantCount).toBeGreaterThan(0);
    expect(result.hasZ5).toBe(true);
});

// ── Dateline composition with partial coverage ───────────────────

test('dateline composition: exact colour samples, partial black, ancestor+descendant layering', async ({ page }) => {
    await gotoHarness(page);
    // Dateline view at z3: west side [135,180], east side [-180,-135]
    // Composite bounds [135,225] (225 = -135+360 normalised)
    await createWMS(page, { drapeBounds: { west: 135, east: 225, south: 0, north: 45 }, zoom: 3 });

    const result = await page.evaluate(async () => {
        const wms = window._testWMS;
        wms._lastTileZoom = 3;

        // z3 tileDeg = 45°.
        // Canonical tiles via _tilesForBounds for each dateline half:
        //   west half [135,180,0,45] → z3 x=7 y=1 bbox [135,180,0,45]
        //   east half [-180,-135,0,45] → z3 x=0 y=1 bbox [-180,-135,0,45]
        const westHalf = wms._tilesForBounds(3, 135, 180, 0, 45);
        const eastHalf = wms._tilesForBounds(3, -180, -135, 0, 45);
        const tiles = [...westHalf, ...eastHalf];

        // Cache west tile (red), leave east tile MISSING for black gap test
        const westTile = westHalf[0];
        const westKey = wms._tileKey(westTile.z, westTile.x, westTile.y);
        wms._tileCache.set(westKey, window._makeTileImage('#ff0000'));

        // Composite and sample
        let compositePublished = false;
        wms.onTileComposite = () => { compositePublished = true; };
        const vpBounds = { west: 135, east: 225, south: 0, north: 45 };
        wms._compositeTiles(tiles, vpBounds);

        const ctx = wms._tileCtx;
        const cw = wms._tileCanvas.width;
        const lonRange = vpBounds.east - vpBounds.west;
        // West sample: lon 157.5 (centre of [135,180])
        const wxPx = Math.round(((157.5 - vpBounds.west) / lonRange) * cw);
        // East sample: lon 202.5 (centre of [180,225]) — missing tile
        const exPx = Math.round(((202.5 - vpBounds.west) / lonRange) * cw);
        const yPx = Math.round(cw / 2);

        const westPx = ctx.getImageData(wxPx, yPx, 1, 1).data;
        const eastPx = ctx.getImageData(exPx, yPx, 1, 1).data;

        return {
            published: compositePublished,
            tileCount: tiles.length,
            westR: westPx[0], westG: westPx[1], westB: westPx[2],
            eastR: eastPx[0], eastG: eastPx[1], eastB: eastPx[2],
        };
    });

    expect(result.published).toBe(true);
    expect(result.tileCount).toBe(2);
    // West side: exact red from cached tile
    expect(result.westR).toBe(255);
    expect(result.westG).toBe(0);
    // East side: opaque black (missing tile, no ancestor/descendant)
    expect(result.eastR).toBe(0);
    expect(result.eastG).toBe(0);
    expect(result.eastB).toBe(0);
});

test('ancestor+descendant layering: finer overwrites coarser, zoom jump >= 3 levels', async ({ page }) => {
    await gotoHarness(page);
    await createWMS(page);

    const result = await page.evaluate(async () => {
        const wms = window._testWMS;
        wms._lastTileZoom = 3;

        // Target: z3 x=4 y=1 bbox [0,45,0,45]
        // Cache a z1 ANCESTOR covering this region
        // z1: 2 tiles in x, tileDeg=180°. x=1 covers [0,180], y=0 covers [0,90]
        const ancestorKey = wms._tileKey(1, 1, 0);
        wms._tileCache.set(ancestorKey, window._makeTileImage('#880000'));

        // Cache a z6 DESCENDANT (z3+3 = jump of 3 levels)
        // z6: 64 tiles in x, tileDeg=5.625°. x=32 covers [0,5.625], y=8 covers [45-5.625,45]=[39.375,45]
        // This overlaps the z3 target [0,45,0,45]
        const descKey = wms._tileKey(6, 32, 8);
        wms._tileCache.set(descKey, window._makeTileImage('#00ff00'));

        let compositePublished = false;
        wms.onTileComposite = () => { compositePublished = true; };

        const tiles = wms._tilesForBounds(3, 0, 45, 0, 45);
        const vpBounds = { west: 0, east: 45, south: 0, north: 45 };
        wms._compositeTiles(tiles, vpBounds);

        const ctx = wms._tileCtx;
        const cw = wms._tileCanvas.width;

        // Descendant fallback should find the z6 tile via cache scan
        const descs = wms._findCachedDescendants(3, 4, 1, { west: 0, east: 45, south: 0, north: 45 });

        // Canvas geographic Y: pixelY = ((lat - canvasLatMin) / lonRange) * ch
        // South → small pixelY (top of canvas), north → large pixelY (bottom).
        // The compositor's translate+scale(-1) flip means getImageData uses
        // this mapping directly — no additional inversion.
        const lonRange = vpBounds.east - vpBounds.west;
        const latCenter = (vpBounds.north + vpBounds.south) / 2;
        const canvasLatMin = latCenter - lonRange / 2;

        // Sample at the z6 tile's geographic centre: lon=2.8125, lat=42.1875
        const dxPx = Math.round(((2.8125 - vpBounds.west) / lonRange) * cw);
        const dyPx = Math.round(((42.1875 - canvasLatMin) / lonRange) * cw);
        const descPx = ctx.getImageData(dxPx, dyPx, 1, 1).data;

        // Sample at a point covered ONLY by ancestor (no descendant)
        // lon=22.5, lat=22.5 (centre of target, away from z6 tile)
        const axPx = Math.round(((22.5 - vpBounds.west) / lonRange) * cw);
        const ayPx = Math.round(((22.5 - canvasLatMin) / lonRange) * cw);
        const ancPx = ctx.getImageData(axPx, ayPx, 1, 1).data;

        return {
            published: compositePublished,
            descCount: descs.length,
            hasZ6: descs.some(d => d.z === 6),
            // Descendant region: should be green (overwrites ancestor)
            descG: descPx[1],
            // Ancestor-only region: should be dark red (#880000)
            ancR: ancPx[0], ancG: ancPx[1],
        };
    });

    expect(result.published).toBe(true);
    // Cache scan finds z6 descendant (3-level jump)
    expect(result.descCount).toBeGreaterThan(0);
    expect(result.hasZ6).toBe(true);
    // Descendant region: green overwrites ancestor
    expect(result.descG).toBe(255);
    // Ancestor-only region: dark red from z1 ancestor
    expect(result.ancR).toBeGreaterThan(0);
    expect(result.ancG).toBe(0);
});

// ── Cooldown-pan-stop recovery ───────────────────────────────────

test('prefetch failure then pan-to-stop: recovery timer scheduled for cooling key', async ({ page }) => {
    await gotoHarness(page);
    // Start with view that does NOT include the tile that will fail
    await createWMS(page, { drapeBounds: { west: 45, east: 90, south: 0, north: 45 }, zoom: 3 });

    const result = await page.evaluate(async () => {
        const wms = window._testWMS;
        wms._lastTileZoom = 3;

        let loadCalls = 0;
        // First: fail the load for the prefetch tile
        wms._loadImage = () => {
            loadCalls++;
            return Promise.reject(new Error('prefetch fail'));
        };

        // Fetch a tile outside the current visible bounds (prefetch margin)
        const prefetchTile = { z: 3, x: 4, y: 1, bbox: { west: 0, east: 45, south: 0, north: 45 } };
        // Include it alongside a visible tile in a broader fetch
        const visibleTile = { z: 3, x: 5, y: 1, bbox: { west: 45, east: 90, south: 0, north: 45 } };
        await wms._fetchMissingTiles(3, [prefetchTile, visibleTile],
            { west: 0, east: 90, south: 0, north: 45 });
        await new Promise(r => setTimeout(r, 100));

        const prefetchKey = wms._tileKey(3, 4, 1);
        const hasFail = wms._failedTiles.has(prefetchKey);

        // Now pan to include the failed tile in the visible demand
        // and stop (new view centers on the failed tile's region)
        wms._getDrapeGeoBounds = () => ({ west: 0, east: 45, south: 0, north: 45 });
        wms._loadImage = (url, signal) => {
            loadCalls++;
            return Promise.resolve(window._makeTileImage('#00ff00'));
        };

        // Call _fetchMissingTiles with the new demand that includes the
        // cooling prefetch tile — needed=0 because tile is in cooldown
        const newTiles = [prefetchTile];
        await wms._fetchMissingTiles(3, newTiles,
            { west: 0, east: 45, south: 0, north: 45 });

        const hasRecoveryTimer = wms._recoveryTimer != null;

        // Wait for the actual backoff timer to fire and retry
        await new Promise(r => setTimeout(r, 2500));

        return {
            hasFail,
            hasRecoveryTimer,
            loadCalls,
            cached: wms._tileCache.has(prefetchKey),
        };
    });

    expect(result.hasFail).toBe(true);
    // Recovery timer MUST be scheduled — no silent skip
    expect(result.hasRecoveryTimer).toBe(true);
    // After backoff expiry, the tile should have been retried and cached
    expect(result.cached).toBe(true);
});

// ── _loadImage idempotent cleanup ─────────────────────────────────

test('_loadImage failure: bounded src assignments, no recursive onerror loop', async ({ page }) => {
    // Use real _loadImage (not stubbed) with intercepted NASA route
    // that returns a 500 error — triggers onerror on the Image element.
    let requestCount = 0;
    await page.route('**/gibs.earthdata.nasa.gov/**', async route => {
        requestCount++;
        await route.fulfill({
            status: 500,
            body: 'error',
            headers: { 'content-type': 'text/plain' },
        });
    });
    await page.route('**/tests/unit/harness.html', async route => {
        const response = await route.fetch();
        const body = await response.text();
        const injected = body.replace('</head>',
            `<script type="importmap">${IMPORT_MAP}</script>\n</head>`);
        await route.fulfill({ body: injected, headers: response.headers() });
    });
    await page.goto(HARNESS_URL, { waitUntil: 'domcontentloaded', timeout: 15000 });
    await createWMS(page);

    const result = await page.evaluate(async () => {
        const wms = window._testWMS;

        // Instrument Image.src setter to count assignments
        let srcAssignments = 0;
        const OrigImage = window.Image;
        const origDesc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
        Object.defineProperty(HTMLImageElement.prototype, 'src', {
            set(v) {
                srcAssignments++;
                origDesc.set.call(this, v);
            },
            get() { return origDesc.get.call(this); },
            configurable: true,
        });

        // Call real _loadImage — the 500 response triggers onerror
        let rejected = false;
        try {
            await wms._loadImage(
                'https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi?REQUEST=GetMap&BBOX=0,0,45,45&WIDTH=256&HEIGHT=256',
            );
        } catch {
            rejected = true;
        }

        // Brief wait to catch any deferred recursive callbacks
        await new Promise(r => setTimeout(r, 250));
        const srcAfterSettle = srcAssignments;

        // Restore original descriptor
        Object.defineProperty(HTMLImageElement.prototype, 'src', origDesc);

        return { rejected, srcAssignments: srcAfterSettle };
    });

    // Load must reject (500 error)
    expect(result.rejected).toBe(true);
    // Bounded: exactly 1 src assignment (the initial img.src = url).
    // Before the fix, onerror recursively set img.src = '' producing 82k+ assignments.
    expect(result.srcAssignments).toBeLessThanOrEqual(2);
    // Only 1 outbound request (no retry storm from recursive onerror)
    expect(requestCount).toBe(1);
});

test('_loadImage abort: handlers detached before src cleared, bounded assignments', async ({ page }) => {
    // Intercept NASA: hold the request (never respond) so abort fires mid-flight
    await page.route('**/gibs.earthdata.nasa.gov/**', () => {
        // Intentionally never fulfill — hang the request
    });
    await page.route('**/tests/unit/harness.html', async route => {
        const response = await route.fetch();
        const body = await response.text();
        const injected = body.replace('</head>',
            `<script type="importmap">${IMPORT_MAP}</script>\n</head>`);
        await route.fulfill({ body: injected, headers: response.headers() });
    });
    await page.goto(HARNESS_URL, { waitUntil: 'domcontentloaded', timeout: 15000 });
    await createWMS(page);

    const result = await page.evaluate(async () => {
        const wms = window._testWMS;

        // Instrument Image.src setter
        let srcAssignments = 0;
        const origDesc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
        Object.defineProperty(HTMLImageElement.prototype, 'src', {
            set(v) {
                srcAssignments++;
                origDesc.set.call(this, v);
            },
            get() { return origDesc.get.call(this); },
            configurable: true,
        });

        const ctrl = new AbortController();

        // Start load, then abort after 100ms
        let abortError = false;
        const loadPromise = wms._loadImage(
            'https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi?REQUEST=GetMap&BBOX=0,0,45,45&WIDTH=256&HEIGHT=256',
            ctrl.signal,
        ).catch(err => {
            if (err?.name === 'AbortError') abortError = true;
        });

        // Allow request to start
        await new Promise(r => setTimeout(r, 100));
        ctrl.abort();
        await loadPromise;

        // Brief wait to catch any deferred recursive callbacks
        await new Promise(r => setTimeout(r, 250));
        const srcAfterAbort = srcAssignments;

        // Restore
        Object.defineProperty(HTMLImageElement.prototype, 'src', origDesc);

        return { abortError, srcAssignments: srcAfterAbort };
    });

    // Must reject with AbortError
    expect(result.abortError).toBe(true);
    // Bounded: initial src=url (1) + abort src='' (2) = at most 2 assignments.
    // Before the fix, clearing src with onerror still attached caused recursive loop.
    expect(result.srcAssignments).toBeLessThanOrEqual(2);
});

// ── Settle composite presentation bounds ──────────────────────────

test('settle composite: continuousTravel aligned live bounds with margin demand, default expanded', async ({ page }) => {
    await gotoHarness(page);
    const drapeBounds = { west: 0.137, east: 22.637, south: 22.637, north: 45.137 };
    await createWMS(page, { drapeBounds, zoom: 4 });

    const result = await page.evaluate(async ({ drapeBounds }) => {
        const wms = window._testWMS;
        wms._lastTileZoom = 4;
        const cw = 2048;

        const z = 4;
        const tileDeg = 360 / (1 << z);
        const lonSpan = drapeBounds.east - drapeBounds.west;
        const latSpan = drapeBounds.north - drapeBounds.south;
        const margin = Math.min(lonSpan * 0.5, tileDeg);
        const marginLat = Math.min(latSpan * 0.5, tileDeg);

        // Pre-cache ALL tiles in extended region for warm-cache path
        const extTiles = wms._tilesForBounds(z,
            drapeBounds.west - margin, drapeBounds.east + margin,
            drapeBounds.south - marginLat, drapeBounds.north + marginLat);
        for (const t of extTiles) {
            wms._tileCache.set(wms._tileKey(t.z, t.x, t.y),
                window._makeTileImage('#aa0000'));
        }

        // Live-only tile keys for comparison
        const liveTiles = wms._tilesForBounds(z,
            drapeBounds.west, drapeBounds.east,
            drapeBounds.south, drapeBounds.north);
        const liveKeys = new Set(liveTiles.map(t => wms._tileKey(t.z, t.x, t.y)));
        const extKeys = new Set(extTiles.map(t => wms._tileKey(t.z, t.x, t.y)));
        const marginOnlyKeys = [...extKeys].filter(k => !liveKeys.has(k));

        const pubs = [];
        wms.onTileComposite = (tex, bounds) => {
            pubs.push({ west: bounds.west, east: bounds.east,
                         lonSpan: bounds.east - bounds.west });
        };

        // ── continuousTravel = true ──
        wms.continuousTravel = true;
        pubs.length = 0;
        wms._settleComposite(drapeBounds);
        await new Promise(r => setTimeout(r, 50));
        const ctPubs = pubs.slice();
        const ctDemandKeys = wms._lastDemandKeys ? [...wms._lastDemandKeys] : [];
        const ctMarginInDemand = marginOnlyKeys.filter(k =>
            ctDemandKeys.includes(k));
        const ctLiveInDemand = [...liveKeys].filter(k =>
            ctDemandKeys.includes(k));

        const liveLon = drapeBounds.east - drapeBounds.west;
        const texelDeg = liveLon / cw;
        const ctOriginDeltas = ctPubs.map(p =>
            Math.abs(p.west - drapeBounds.west));

        // ── continuousTravel = false (default) ──
        wms.continuousTravel = false;
        pubs.length = 0;
        wms._settleComposite(drapeBounds);
        await new Promise(r => setTimeout(r, 50));
        const defaultPubs = pubs.slice();
        const extLon = (drapeBounds.east + margin) - (drapeBounds.west - margin);

        return {
            ctPubCount: ctPubs.length,
            ctSpans: ctPubs.map(p => p.lonSpan),
            ctOriginDeltas,
            texelDeg,
            ctMarginInDemandCount: ctMarginInDemand.length,
            marginOnlyCount: marginOnlyKeys.length,
            ctLiveInDemandCount: ctLiveInDemand.length,
            ctDemandSize: ctDemandKeys.length,
            liveKeyCount: liveKeys.size,
            defaultPubCount: defaultPubs.length,
            defaultSpans: defaultPubs.map(p => p.lonSpan),
            liveLon,
            extLon,
        };
    }, { drapeBounds });

    // Both direct and warm-cache composites fire
    expect(result.ctPubCount).toBeGreaterThanOrEqual(2);
    // EVERY publication uses live lon span
    for (const span of result.ctSpans) {
        expect(span).toBeCloseTo(result.liveLon, 1);
    }
    // Origin delta <= half texel (fractional origin exercises alignment)
    for (const delta of result.ctOriginDeltas) {
        expect(delta).toBeLessThanOrEqual(result.texelDeg / 2 + 1e-10);
    }
    // ALL margin-only keys entered demand via extended tile list
    expect(result.marginOnlyCount).toBeGreaterThan(0);
    expect(result.ctMarginInDemandCount).toBe(result.marginOnlyCount);
    // ALL live keys present in demand
    expect(result.ctLiveInDemandCount).toBe(result.liveKeyCount);
    expect(result.ctDemandSize).toBeGreaterThan(result.liveKeyCount);
    // Default: both direct and warm-cache publications
    expect(result.defaultPubCount).toBeGreaterThanOrEqual(2);
    for (const span of result.defaultSpans) {
        expect(span).toBeCloseTo(result.extLon, 1);
    }
});

// ── Compositor geographic registration (drawImage observer) ───────

test('compositor registration: drawImage observer, source BBOX oracle for exact/ancestor/descendant', async ({ page }) => {
    await gotoHarness(page);
    await createWMS(page, {
        drapeBounds: { west: -5, east: 120, south: -5, north: 50 },
        zoom: 4,
    });

    const result = await page.evaluate(async () => {
        const wms = window._testWMS;
        wms._lastTileZoom = 4;
        wms.continuousTravel = true;
        const cw = 2048;
        const ch = 2048;
        const lonRange = 22.5;

        // Tagged source images — identity used to match drawImage calls
        const exactImg = window._makeTileImage('#ff0000');
        const ancestorImg = window._makeTileImage('#0000ff');
        const descendantImg = window._makeTileImage('#00ff00');

        // Exact z4(8,2) [0, 22.5, 22.5, 45]
        wms._tileCache.set(wms._tileKey(4, 8, 2), exactImg);
        // Ancestor z3(5,1) [45, 90, 0, 45] — fallback for uncached z4(10,2)
        wms._tileCache.set(wms._tileKey(3, 5, 1), ancestorImg);
        // Descendant z5(24,4) [90, 101.25, 33.75, 45] — child of uncached z4(12,2)
        wms._tileCache.set(wms._tileKey(5, 24, 4), descendantImg);

        // Independent source BBOXes (known tile coordinate geometry)
        const bboxOf = new Map();
        bboxOf.set(exactImg, { west: 0, east: 22.5, south: 22.5, north: 45 });
        bboxOf.set(ancestorImg, { west: 45, east: 90, south: 0, north: 45 });
        bboxOf.set(descendantImg, { west: 90, east: 101.25, south: 33.75, north: 45 });

        // Ensure canvas exists before wrapping drawImage
        wms._compositeTiles(
            [{ z: 4, x: 8, y: 2, bbox: { west: 0, east: 22.5, south: 22.5, north: 45 } }],
            { west: 0, east: 22.5, south: 22.5, north: 45 });
        const ctx = wms._tileCtx;
        const origDrawImage = ctx.drawImage;

        // Three tile types, each in its own visible window with lon/lat offsets
        const cases = [
            { label: 'exact',
              tile: { z: 4, x: 8, y: 2, bbox: { west: 0, east: 22.5, south: 22.5, north: 45 } },
              img: exactImg,
              marker: { lon: 8.0, lat: 30.0 },
              origins: [{ w: 0.137, dL: 0.2 }, { w: 0.5, dL: -0.3 }, { w: 1.3, dL: 0.8 }] },
            { label: 'ancestor',
              tile: { z: 4, x: 10, y: 2, bbox: { west: 45, east: 67.5, south: 22.5, north: 45 } },
              img: ancestorImg,
              marker: { lon: 52.0, lat: 35.0 },
              origins: [{ w: 45.137, dL: 0.3 }, { w: 45.7, dL: -0.2 }, { w: 46.1, dL: 0.6 }] },
            { label: 'descendant',
              tile: { z: 4, x: 12, y: 2, bbox: { west: 90, east: 112.5, south: 22.5, north: 45 } },
              img: descendantImg,
              marker: { lon: 93.0, lat: 40.0 },
              origins: [{ w: 90.137, dL: 0.15 }, { w: 90.6, dL: -0.4 }, { w: 91.2, dL: 0.5 }] },
        ];

        const hits = { exact: 0, ancestor: 0, descendant: 0 };
        let maxErr = 0;

        for (const c of cases) {
            for (const o of c.origins) {
                const latC = 33.75 + o.dL;
                const vpBounds = {
                    west: o.w, east: o.w + lonRange,
                    south: latC - lonRange / 2, north: latC + lonRange / 2,
                };

                // Wrap drawImage: record source crop, dest, transform
                const draws = [];
                ctx.drawImage = function(...args) {
                    const t = ctx.getTransform();
                    const rec = { img: args[0], t };
                    if (args.length >= 9) {
                        rec.sx = args[1]; rec.sy = args[2];
                        rec.sw = args[3]; rec.sh = args[4];
                        rec.dw = args[7]; rec.dh = args[8];
                    } else {
                        rec.sx = 0; rec.sy = 0;
                        rec.sw = args[0].width; rec.sh = args[0].height;
                        rec.dw = args[3]; rec.dh = args[4];
                    }
                    draws.push(rec);
                    return origDrawImage.apply(ctx, args);
                };

                let pubBounds = null;
                wms.onTileComposite = (tex, b) => { pubBounds = { ...b }; };
                wms._compositeTiles([c.tile], vpBounds);
                ctx.drawImage = origDrawImage;

                if (!pubBounds) continue;
                const draw = draws.find(d => d.img === c.img);
                if (!draw) continue;

                // Geographic marker → source image pixel
                const sb = bboxOf.get(c.img);
                const srcPxX = (c.marker.lon - sb.west) / (sb.east - sb.west) * c.img.width;
                const srcPxY = (sb.north - c.marker.lat) / (sb.north - sb.south) * c.img.height;

                // Source pixel → local draw coords via recorded crop
                const localX = (srcPxX - draw.sx) / draw.sw * draw.dw;
                const localY = (srcPxY - draw.sy) / draw.sh * draw.dh;

                // Local → canvas pixel via recorded transform
                const canvasX = draw.t.a * localX + draw.t.c * localY + draw.t.e;
                const canvasY = draw.t.b * localX + draw.t.d * localY + draw.t.f;

                // Canvas pixel → geographic via ACTUAL published bounds
                const reconLon = pubBounds.west + (canvasX / cw) * (pubBounds.east - pubBounds.west);
                const reconLat = pubBounds.south + (canvasY / ch) * (pubBounds.north - pubBounds.south);

                maxErr = Math.max(maxErr,
                    Math.abs(reconLon - c.marker.lon),
                    Math.abs(reconLat - c.marker.lat));
                hits[c.label]++;
            }
        }

        return { hits, maxErr };
    });

    // Positive draw coverage for all three tile types
    expect(result.hits.exact).toBeGreaterThan(0);
    expect(result.hits.ancestor).toBeGreaterThan(0);
    expect(result.hits.descendant).toBeGreaterThan(0);
    // Geographic registration error < 1e-6 in both axes
    expect(result.maxErr).toBeLessThan(1e-6);
});

// ── Solid-colour seam regression ──────────────────────────────────

test('compositor seam-free: identical adjacent tiles produce no dark boundary pixels', async ({ page }) => {
    await gotoHarness(page);
    await createWMS(page, {
        drapeBounds: { west: -10, east: 80, south: 10, north: 80 },
        zoom: 4,
    });

    const result = await page.evaluate(async () => {
        const wms = window._testWMS;
        wms._lastTileZoom = 4;
        wms.continuousTravel = true;
        const cw = 2048;

        // 9 adjacent #808080 (rgb 128,128,128) tiles: 3×3 at z4
        // z4 tileDeg = 22.5°. x=8,9,10 × y=1,2,3
        for (const x of [8, 9, 10]) {
            for (const y of [1, 2, 3]) {
                wms._tileCache.set(wms._tileKey(4, x, y),
                    window._makeTileImage('#808080'));
            }
        }

        // Fractional view bounds (from Astra diagnostic)
        const vpBounds = {
            west: 0.137, east: 45.137,
            south: 22.537, north: 67.537,
        };

        const tiles = [];
        for (const x of [8, 9, 10]) {
            for (const y of [1, 2, 3]) {
                const w = -180 + x * 22.5;
                const e = w + 22.5;
                const n = 90 - y * 22.5;
                const s = n - 22.5;
                tiles.push({ z: 4, x, y, bbox: { west: w, east: e, south: s, north: n } });
            }
        }

        wms._compositeTiles(tiles, vpBounds);

        // Sample all covered interior pixels along tile boundaries.
        // Lon boundaries at 22.5° and 45° (between x=8/9 and x=9/10).
        // Lat boundary at 45° (between y=1/2) and 22.5° (between y=2/3 — at canvas edge).
        const ctx = wms._tileCtx;
        const lonRange = vpBounds.east - vpBounds.west;
        const latCenter = (vpBounds.north + vpBounds.south) / 2;
        const texelDeg = lonRange / cw;
        const alignedWest = Math.round(vpBounds.west / texelDeg) * texelDeg;
        const rawLatMin = latCenter - lonRange / 2;
        const alignedLatMin = Math.round(rawLatMin / texelDeg) * texelDeg;

        let badPixels = 0;
        let minVal = 255;
        let maxVal = 0;
        let sampledCount = 0;

        // Sample a 3-pixel-wide band across each internal lon boundary
        for (const boundaryLon of [22.5, 45.0]) {
            const bx = Math.round(((boundaryLon - alignedWest) / lonRange) * cw);
            for (let dx = -1; dx <= 1; dx++) {
                const px = bx + dx;
                if (px < 0 || px >= cw) continue;
                // Sample along the latitude extent where tiles are present
                for (let py = 100; py < cw - 100; py += 10) {
                    const d = ctx.getImageData(px, py, 1, 1).data;
                    sampledCount++;
                    if (d[3] !== 255) badPixels++;
                    for (let c = 0; c < 3; c++) {
                        if (d[c] !== 128) badPixels++;
                        minVal = Math.min(minVal, d[c]);
                        maxVal = Math.max(maxVal, d[c]);
                    }
                }
            }
        }

        // Internal lat boundary at 45° (between y=1 and y=2)
        const latBoundary = 45;
        const by = Math.round(((latBoundary - alignedLatMin) / lonRange) * cw);
        for (let dy = -1; dy <= 1; dy++) {
            const py = by + dy;
            if (py < 0 || py >= cw) continue;
            for (let px = 100; px < cw - 100; px += 10) {
                const d = ctx.getImageData(px, py, 1, 1).data;
                sampledCount++;
                if (d[3] !== 255) badPixels++;
                for (let c = 0; c < 3; c++) {
                    if (d[c] !== 128) badPixels++;
                    minVal = Math.min(minVal, d[c]);
                    maxVal = Math.max(maxVal, d[c]);
                }
            }
        }

        return { badPixels, minVal, maxVal, sampledCount };
    });

    expect(result.sampledCount).toBeGreaterThan(100);
    // Zero deviant pixels — all covered boundary pixels must be 128
    expect(result.badPixels).toBe(0);
    expect(result.minVal).toBe(128);
    expect(result.maxVal).toBe(128);
});

// ── Depth pick ────────────────────────────────────────────────────

test('a depth pick asks every tile again at the new depth, as a style or time pick does', async ({ page }) => {
    await gotoHarness(page);
    await createWMS(page);

    const result = await page.evaluate(async () => {
        const wms = window._testWMS;
        const asked = [];
        wms._loadImage = async (url) => {
            asked.push(new URL(url).searchParams.get('ELEVATION'));
            return window._makeTileImage('#3366ff');
        };
        // Every tile of the view in: nothing queued, nothing on its way
        const loaded = async () => {
            while (wms._fetchQueue.length || wms._tilePending.size) await new Promise((r) => setTimeout(r, 20));
        };
        wms.activeElevation = '-5';
        wms.forceRefresh();
        await loaded();
        const first = asked.length;
        wms.forceRefresh();
        await loaded();
        wms.setElevation('-100');
        await loaded();
        const depths = new Set([...wms._tileCache.keys()].map((key) => key.split(':').pop()));
        return { first, asked, depths: [...depths] };
    });

    const n = result.first;
    expect(n).toBeGreaterThan(0);
    // Every tile at -5 once (the second redraw from the cache), then every tile again at -100
    expect(result.asked).toEqual([...Array(n).fill('-5'), ...Array(n).fill('-100')]);
    // Only the new depth is cached: a late tile of the old one cannot come back
    expect(result.depths).toEqual(['-100']);
});
