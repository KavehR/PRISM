/**
 * One timeline date for every timed layer: each shows its data for the date
 * the timeline shows (its frame for that date, its first frame before it
 * starts, its last after it ends); selecting a dataset sets the timeline to
 * its span. Tracks keep each bird's campaign time in Sync mode and follow
 * the date in Chrono mode (the timeline's Sync/Chrono button).
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { trackCsv } from '../helpers/track-fixtures.mjs';

test.setTimeout(180000);

const DAY = 86400000;
const D = (d) => Date.UTC(2024, 5, d); // June 2024

test.beforeEach(async ({ page }) => {
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof APP !== 'undefined' && APP.datasetEventRouter != null, null, {
        timeout: 60000,
    });
});

/** In the page: window.__volume(name, [[value, epoch ms]…]) adds a 2³ volume, a frame per value. */
async function defineVolume(page) {
    await page.evaluate(() => {
        window.__volume = async (name, frames) => {
            const { Dataset, DataSpec } = await import('./src/project/Dataset.js');
            const ds = new Dataset({
                name,
                dataSpec: DataSpec.VOLUMETRIC_3D,
                dataMetadata: {
                    dimensions: { x: 2, y: 2, z: 2 },
                    bounds: { lon: [0, 10], lat: [30, 40], depth: [0, -5000] },
                    timeRange: { min: frames[0][1], max: frames[frames.length - 1][1] },
                },
                localData: { frames: frames.map(([v, timeMs]) => ({ data: new Float32Array(8).fill(v), timeMs })) },
            });
            await APP.layers.create(ds).ready;
            projectManager.addDataset(ds);
            return ds.id;
        };
    });
}

test('volumes over different days play the shown date', async ({ page }) => {
    await defineVolume(page);
    const r = await page.evaluate(
        async (d) => {
            const x = await window.__volume('days 1-2', [
                [0.1, d[1]],
                [0.2, d[2]],
            ]);
            const y = await window.__volume('days 3-4', [
                [0.3, d[3]],
                [0.4, d[4]],
            ]);
            const value = (id) => +APP.layers.get(id).planarTex.image.data[0].toFixed(3);
            const at = (progress) => {
                APP.timelineAnimator.setProgress(progress);
                return [value(x), value(y)];
            };
            projectManager.setActiveDataset(x);
            const xRange = { ...APP.timelinePanel.timeRange };
            const xEnd = at(1);
            projectManager.setActiveDataset(y);
            return { xRange, xEnd, yStart: at(0), yEnd: at(1) };
        },
        { 1: D(1), 2: D(2), 3: D(3), 4: D(4) }
    );
    expect(r.xRange).toEqual({ min: D(1), max: D(2) });
    // Day 2: the later volume has not started (its first frame)
    expect(r.xEnd).toEqual([0.2, 0.3]);
    // Days 3 and 4: the earlier volume has ended (its last frame)
    expect(r.yStart).toEqual([0.2, 0.3]);
    expect(r.yEnd).toEqual([0.2, 0.4]);
});

test('tracks keep campaign time in Sync and follow the shown date in Chrono', async ({ page }) => {
    await defineVolume(page);
    const r = await page.evaluate(
        async ({ csv, d }) => {
            const { Dataset } = await import('./src/project/Dataset.js');
            // Two birds, three hourly fixes on 1 Jan 2025
            const tracks = new Dataset({
                name: 'Birds',
                dataSpec: 'tracks',
                dataSource: { type: 'csv', path: 'birds.csv' },
                visualization: { visible: true, projection: 'planar' },
                localData: { text: csv },
            });
            const layer = APP.layers.create(tracks);
            await layer.ready;
            projectManager.addDataset(tracks);
            const volume = await window.__volume('June', [
                [0.1, d[1]],
                [0.2, d[2]],
            ]);
            const drawn = () => Object.values(layer.renderer.visiblePointsCache);
            const at = (progress) => {
                APP.timelineAnimator.setProgress(progress);
                return drawn();
            };
            projectManager.setActiveDataset(volume);
            const panel = APP.timelinePanel;
            const sync = { mode: panel.showAllCampaigns, drawn: at(1) };
            panel.modeToggle.click(); // Chrono
            const chronoJune = { mode: panel.showAllCampaigns, drawn: at(1) };
            projectManager.setActiveDataset(tracks.id);
            const chronoBirds = at(0.5);
            return { sync, chronoJune, chronoBirds };
        },
        { csv: trackCsv('b'), d: { 1: D(1), 2: D(2) } }
    );
    // Sync: each bird's whole campaign, whatever the date
    expect(r.sync).toEqual({ mode: true, drawn: [3, 3] });
    // Chrono, 2 June 2024: the birds (2025) have not started — their first fix
    expect(r.chronoJune).toEqual({ mode: false, drawn: [1, 1] });
    // Chrono over the birds' own span: 01:00, two fixes each
    expect(r.chronoBirds).toEqual([2, 2]);
});

test('the handle shows its date at the start while the pointer is over the slider, before 1970 too', async ({
    page,
}) => {
    await page.evaluate(() => {
        const p = APP.timelinePanel;
        p.show();
        p.setTimeRange({ min: Date.UTC(1960, 0, 1), max: Date.UTC(1961, 0, 1) });
        p.setProgress(0);
    });
    const r = await page.evaluate(() => {
        const p = APP.timelinePanel;
        const shown = () => p.playheadLabel.style.display !== 'none';
        const idle = shown();
        p.slider.dispatchEvent(new PointerEvent('pointerenter'));
        const over = shown();
        const text = p.playheadLabel.textContent;
        p.slider.dispatchEvent(new PointerEvent('pointerleave'));
        return { idle, over, text, left: shown() };
    });
    expect(r).toEqual({ idle: false, over: true, text: expect.stringContaining('01 Jan 1960'), left: false });
});
