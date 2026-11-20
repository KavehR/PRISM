/**
 * H13 regression: the shared engine budgets live in src/utils/EngineConfig.js
 * with the values their modules hand-placed before, and the live app reads
 * them.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';
import * as cfg from '../../src/utils/EngineConfig.js';

const MiB = 1024 * 1024;

test('engine budgets keep their values', () => {
    expect(cfg.NETWORK).toEqual({
        erddap: { requestDelayMs: 1100, maxRetries: 5, backoffBaseMs: 2000 },
        opendap: { requestDelayMs: 800, maxRetries: 4, backoffBaseMs: 2000 },
        wmsTiles: { concurrency: 4, loadTimeoutMs: 15000, retryBaseMs: 2000, retryMaxMs: 30000, maxFailures: 5 },
        medseaRanges: { concurrency: 4 },
    });
    expect(cfg.MAX_RESPONSE_BYTES).toBe(20 * MiB);
    expect(cfg.MAX_TIME_FRAMES).toBe(32);
    expect(cfg.IMPORT_FRAME_BYTES).toBe(20 * MiB);
    expect(cfg.CACHE_CAPS).toEqual({ erddapResponseBytes: 200 * MiB, wmsTiles: 1024 });
    expect(cfg.MEMORY_CAPS).toEqual({
        demTexturePx: 4096,
        // maxTiles 6500: an L7 window of the globe's patch and its coarser levels (Kaveh 2026-11-19, "Bigger caches")
        demTileCache: { deviceMemoryShare: 0.25, defaultDeviceMemoryGB: 4, minTiles: 200, maxTiles: 6500 },
        atlasResourceBytes: 1000 * MiB,
        vectorArrowCells: 1_000_000,
    });
    expect(cfg.MAX_WORKERS).toBe(16);
    expect(cfg.PLAYBACK_DURATION_S).toBe(45);
    expect(cfg.FEATURE_CAPS).toEqual({ wfsFeatures: 10000, trackPoints: 10000 });
});

test('the live app reads the engine budgets', async ({ prismPage: page }) => {
    await page.waitForFunction(() => !!APP.terrainDem?.(), null, { timeout: 60000 });
    const r = await page.evaluate(async () => {
        const c = await import('./src/utils/EngineConfig.js');
        return {
            animator: APP.timelineAnimator.duration,
            panel: APP.timelinePanel.duration,
            tracking: APP.layers.get(bundledId('yelkouan')).renderer.animationDuration,
            workers: APP.terrainDem().workerPool.size,
            expectedWorkers: Math.min(16, navigator.hardwareConcurrency || 4),
            workerCount: c.workerCount(),
        };
    });
    expect([r.animator, r.panel, r.tracking]).toEqual([45, 45, 45]);
    expect(r.workers).toBe(r.expectedWorkers);
    expect(r.workerCount).toBe(r.expectedWorkers);
});
