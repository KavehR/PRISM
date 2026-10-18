/**
 * D4 step 4 in the app: a spin-off's manifest (src/app/Manifest.js
 * spinoffManifest) lists every included dataset as its saved-project entry,
 * by reference — a disk import is not exported — with the project's view
 * and clipping box, selection, dock layout and the spin-off's choices. A reopened project
 * restores its entries through the bundle loader (P9-setup10a): those that
 * do not load are named in one dialog, the others come back.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

test.setTimeout(120000);

test.beforeEach(async ({ page }) => {
    await page.route('**/data/missing-coast.json', (route) => route.fulfill({ status: 404, body: '' }));
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
        () => typeof APP !== 'undefined' && !!APP.terrainDem?.() && !!APP.dockManager && !!APP.datasetEventRouter,
        null,
        { timeout: 60000 }
    );
});

test('a spin-off manifest lists every included dataset by reference; a disk import is not exported', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { Dataset } = await import('./src/project/Dataset.js');
        const { spinoffManifest } = await import('./src/app/Manifest.js');
        const { bundledDataset } = await import('./src/app/BundledData.js');
        // Imported from disk: its features exist only in the page
        const local = new Dataset({
            name: 'Drawn faults',
            dataSpec: 'vector-features',
            localData: {
                geomType: 'LineString',
                features: [
                    {
                        type: 'Feature',
                        properties: { kind: 'fault' },
                        geometry: {
                            type: 'LineString',
                            coordinates: [
                                [10, 30],
                                [14, 31],
                            ],
                        },
                    },
                ],
            },
        });
        await APP.layers.create(local).ready;
        projectManager.addDataset(local);
        const coast = bundledDataset(projectManager, 'coastlines');
        const gebco = bundledDataset(projectManager, 'gebco');
        projectManager.setActiveDataset(gebco.id);
        const config = {
            datasets: [
                { id: coast.id, included: true, controls: [] },
                {
                    id: gebco.id,
                    included: true,
                    excludedGroups: ['Lighting'],
                    controls: [
                        { id: 'opacity', included: false },
                        { id: 'render_mode', included: true },
                    ],
                    excludedClipControls: ['top'],
                },
                { id: local.id, included: true, controls: [] },
            ],
            globalSettings: {
                projection: 'planar',
                camera: { x: 1, y: 2, z: 3 },
                clipping: { west: -10, east: 40, south: 30, north: 46 },
            },
            about: { title: 'Probe spin-off' },
            menus: { view: { included: false } },
            sections: { about: true },
            panels: { history: false },
            profile: APP.profile,
            timeline: { duration: 30 },
        };
        const { manifest, notExported } = spinoffManifest(APP, config);
        const cam = APP.camera;
        return {
            manifest: JSON.parse(JSON.stringify(manifest)),
            ids: { coast: coast.id, gebco: gebco.id, local: local.id },
            notExported,
            camera: {
                position: cam.position.toArray(),
                target: APP.controls.target.toArray(),
                up: cam.up.toArray(),
            },
            range: APP.viewportManager.getEffectiveLatLonRange(),
            exag: [APP.elevationExaggerationSurface, APP.elevationExaggerationDepth],
            layout: APP.dockManager.getLayoutState(),
            profile: APP.profile.name,
        };
    });
    const { manifest: m, ids } = r;
    expect(m.format).toBe('prism-manifest/v1');
    // By reference: nothing embedded
    expect(m.entries.map((e) => [e.type, e.id, 'assets' in e])).toEqual([
        ['coastlines', ids.coast, false],
        ['dem', ids.gebco, false],
    ]);
    expect(r.notExported).toEqual([ids.local]);
    expect(m.select).toBe(ids.gebco);
    expect(m.view).toEqual({
        viewport: r.range,
        elevationExaggerationSurface: r.exag[0],
        elevationExaggerationDepth: r.exag[1],
        clipping: { west: -10, east: 40, south: 30, north: 46 },
        currentProjection: 'planar',
        camera: r.camera,
    });
    expect(m.profile.name).toBe(r.profile);
    expect(m.spinoff).toEqual({
        about: { title: 'Probe spin-off' },
        menus: { view: { included: false } },
        sections: { about: true },
        panels: { history: false },
        exclusions: { [ids.gebco]: { groups: ['Lighting'], controls: ['opacity'], clip: ['top'] } },
        dockLayout: r.layout,
        timeline: { duration: 30 },
    });
});

test('a reopened project names the datasets that did not load; the others come back', async ({ page }) => {
    const { buffer, coast } = await page.evaluate(async () => {
        const { createZip } = await import('./src/project/ZipContainer.js');
        const { saveEntry } = await import('./src/project/DatasetEntries.js');
        const { bundledDataset } = await import('./src/app/BundledData.js');
        const { PrismDialog } = await import('./src/ui/components/PrismDialog.js');
        const entry = saveEntry(bundledDataset(projectManager, 'coastlines'));
        const src = entry.source.dataSource;
        const lost = {
            ...entry,
            id: 'lost-coast',
            name: 'Lost coast',
            source: { ...entry.source, dataSource: { ...src, path: 'data/missing-coast.json' } },
        };
        const manifest = {
            format: 'prism-project/v2',
            version: '2.0.0',
            metadata: { name: 'restore probe' },
            recipes: [],
            entries: [entry, lost],
            datasets: [],
            view: {},
            activeDatasetId: entry.id,
        };
        // The not-loaded dialog: its message kept, Skip answered
        window.__asked = [];
        const show = PrismDialog.show.bind(PrismDialog);
        PrismDialog.show = (opts) =>
            opts.title === 'Data Not Loaded' ? (window.__asked.push(opts.message), Promise.resolve(false)) : show(opts);
        projectManager.isDirty = false;
        return { buffer: Array.from(createZip(manifest, {})), coast: entry.name };
    });
    const file = { name: 'restore-probe.prism', mimeType: 'application/zip', buffer: Buffer.from(buffer) };
    const chooser = page.waitForEvent('filechooser');
    await page.keyboard.press('Control+o');
    await (await chooser).setFiles(file);
    await expect
        .poll(() => page.evaluate(() => window.__asked), { timeout: 60000 })
        .toEqual(['1 of 2 datasets (Lost coast) of restore-probe.prism could not be loaded.']);
    const r = await page.evaluate(() => ({
        names: projectManager.getAllDatasets().map((d) => d.name),
        layers: APP.layers.size,
        active: projectManager.getDataset(projectManager.activeDatasetId)?.name ?? null,
    }));
    expect(r).toEqual({ names: [coast], layers: 1, active: coast });
});
