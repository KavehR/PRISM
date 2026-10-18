/**
 * A spin-off page the old generator made boots through its stand-in
 * (src/app/AppInitializer.js) and the shared start-up, with the scene,
 * viewport, clipping and corner labels the page made: its datasets with
 * their layers (under the page's ids), the last one selected with its
 * timeline, its dock layout, no menu bar (its Menus section off), its
 * clipping box, camera and data viewport, the frames-per-second readout, no
 * errors. The page is a copy of programs/HMS/CIESM_Prism_3D_data_visualization.html
 * as published in May 2026 (tests/fixtures/old-spinoff-page.html), served
 * from memory where it was published, its install path this one's.
 */
import fs from 'node:fs';
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { filterKnownErrors } from '../helpers/known-errors.mjs';

test.setTimeout(120000);

const COPY = new URL('../fixtures/old-spinoff-page.html', import.meta.url);
const SERVED = `${APP_BASE}/programs/HMS/__old-spinoff.html`;

test('a page the old generator made boots its datasets through the shared start-up', async ({ page }) => {
    const html = fs.readFileSync(COPY, 'utf8').replaceAll('/prism/', `${APP_BASE}/`);
    await page.route(`**${SERVED}`, (route) => route.fulfill({ contentType: 'text/html', body: html }));
    const errors = [];
    page.on('pageerror', (err) => errors.push(`PAGE: ${err.message}`));
    page.on('console', (msg) => {
        if (msg.type() === 'error') errors.push(msg.text());
    });
    await page.goto(SERVED);
    // Running, every dataset in (the loading message goes once they are)
    await page.waitForFunction(
        () =>
            window.APP?.running &&
            projectManager.getAllDatasets().length === 3 &&
            !document.getElementById('no-data-message'),
        null,
        { timeout: 90000 }
    );
    const r = await page.evaluate(async () => {
        const datasets = [];
        for (const ds of projectManager.getAllDatasets()) {
            datasets.push([ds.id, ds.name, ds.dataSpec, ds.visualization.visible, await APP.layers.get(ds.id)?.ready]);
        }
        const dock = APP.dockManager.getLayoutState();
        const round = (list) => list.map((v) => +v.toFixed(3));
        return {
            datasets,
            selected: projectManager.getDataset(projectManager.activeDatasetId)?.name,
            timeline: APP.timelinePanel.isVisible(),
            dock: ['outliner-panel', 'control-panel', 'timeline-panel'].map((id) => dock[id]?.edge),
            menuBar: !!APP.menuBar || !!document.querySelector('.prism-menubar, #menu-bar'),
            clip: round([APP.clipping.west, APP.clipping.east, APP.clipping.south, APP.clipping.north]),
            camera: round(APP.camera.position.toArray()),
            view: APP.viewportManager.getEffectiveLatLonRange(),
            fps: document.getElementById('fps-counter').textContent,
            title: document.title,
        };
    });
    expect(r.datasets).toEqual([
        ['019dfd4d-edc8-7a15-82e7-95f26b888100', 'Coastlines', 'coastlines', true, true],
        ['019dfd4d-f2ea-7462-bde4-bed651f96520', 'GEBCO_2024', 'dem', true, true],
        ['019dfd50-771f-7549-9873-3690813ecdf1', 'Yelkouan Tracking', 'tracks', true, true],
    ]);
    expect(r.selected).toBe('Yelkouan Tracking');
    expect(r.timeline).toBe(true);
    expect(r.dock).toEqual(['left', 'right', 'bottom']);
    expect(r.menuBar).toBe(false);
    expect(r.clip).toEqual([-132.066, 132.566, -89.501, 89.501]);
    expect(r.camera).toEqual([-0.317, 3.307, 1.127]);
    expect(r.view.lonMin).toBeCloseTo(-179.5, 2);
    expect(r.view.latMax).toBeCloseTo(89.5, 2);
    expect(r.fps).toMatch(/^\d+$/);
    expect(r.title).toBe('CIESM Prism 3D data visualization');
    expect(filterKnownErrors(errors)).toEqual([]);
});
