/**
 * E4 smoke: the Yelkouan spin-off (programs/HMS/Yelkouan_Shearwater), a page
 * filled from the spin-off template, boots against the current PRISM modules
 * without errors: its 3 datasets shown and drawn by their layers, its view,
 * Yelkouan selected with the timeline over its fixes, menus Windows + About,
 * its About in its own words, data from this checkout's data root.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { aboutSplash } from '../helpers/app-helpers.mjs';
import { filterKnownErrors } from '../helpers/known-errors.mjs';

const PAGE_URL = `${APP_BASE}/programs/HMS/Yelkouan_Shearwater/Yelkouan_Tracking.html`;
const TITLE = 'CIESM HMS - Yelkouan Shearwater Tracking';
const CREDITS = [
    'Head of CIESM Highly Migratory Species Program - Dr. Loriane Mendez',
    'Head of CIESM Prism Program - Mr. Kaveh Rassoulzadegan',
].join('\n');

test('Yelkouan spin-off loads without errors', async ({ page }) => {
    test.setTimeout(120000);
    const errors = [];
    const alerts = [];
    page.on('console', (msg) => {
        if (msg.type() === 'error') errors.push(msg.text());
    });
    page.on('pageerror', (err) => errors.push(`PAGE: ${err.message}`));
    page.on('dialog', async (dialog) => {
        alerts.push(dialog.message());
        await dialog.dismiss();
    });
    const dataRequests = [];
    page.on('request', (req) => {
        const p = new URL(req.url()).pathname;
        if (p.includes('/data/') && !p.includes('/src/')) dataRequests.push(req.url());
    });

    await page.goto(PAGE_URL);
    // Every dataset in: the loading message goes
    await page.waitForFunction(
        () => window.APP?.running === true && !document.getElementById('no-data-message'),
        null,
        { timeout: 90000 }
    );

    const state = await page.evaluate(async () => {
        const datasets = projectManager.getAllDatasets();
        const drawn = await Promise.all(datasets.map((ds) => APP.layers.get(ds.id)?.ready));
        const tracks = datasets.find((ds) => ds.dataSpec === 'tracks');
        const { offsetX, offsetY, sizeX, sizeY } = APP.viewportManager.sourceRegion;
        const tp = APP.timelinePanel;
        return {
            datasets: datasets.map((ds) => [ds.name, ds.visualization.visible]),
            drawn,
            fixes: APP.layers.get(tracks.id).renderer.dataLoader.allData.length > 0,
            // The view the hand-made page opened on: 0-40°E, 25-50°N
            cells: [offsetX, offsetY, sizeX, sizeY],
            selected: projectManager.getActiveDataset()?.name,
            timeline: { shown: tp.visible, range: [tp.timeRange?.min, tp.timeRange?.max] },
            fixesRange: [tracks.trackingMetadata.timeRange.min, tracks.trackingMetadata.timeRange.max],
            menus: [...document.querySelectorAll('.prism-menubar > .prism-menu-item')].map((m) => m.dataset.menuId),
            about: document.querySelector('.prism-menubar [data-action="about:dialog"]').textContent.trim(),
            title: document.title,
        };
    });
    expect(state.datasets).toEqual([
        ['Coastlines', true],
        ['GEBCO_2026', true],
        ['Yelkouan Tracking', true],
    ]);
    expect(state.drawn).toEqual([true, true, true]);
    expect(state.fixes).toBe(true);
    expect(state.cells).toEqual([360, 79, 80, 50]);
    expect(state.selected).toBe('Yelkouan Tracking');
    expect(state.timeline).toEqual({ shown: true, range: state.fixesRange });
    expect(state.menus).toEqual(['windows', 'about']);
    expect(state.about).toBe(`About ${TITLE}`);
    expect(state.title).toBe(TITLE);

    // About: its title, then its credits, in the start's splash with the animated logo (no alert)
    await page.evaluate(() => document.querySelector('.prism-menubar [data-action="about:dialog"]').click());
    const about = await aboutSplash(page);
    expect(about.text.split('\n\n').slice(0, 2)).toEqual([TITLE, CREDITS]);
    expect(alerts).toEqual([]);

    expect(filterKnownErrors(errors)).toEqual([]);
    // H01: data comes from this checkout's data root, whatever its path.
    const dataRoot = new URL(`${APP_BASE}/data/`, page.url()).href;
    expect(dataRequests.length).toBeGreaterThan(0);
    expect(dataRequests.filter((u) => !u.startsWith(dataRoot))).toEqual([]);
});
