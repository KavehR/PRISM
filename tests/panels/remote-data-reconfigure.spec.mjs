/**
 * Test: Double-click re-access + Apply flow.
 *
 * The reconfigure flow re-opens RemoteDataPanel for a streamed dataset
 * pre-seeded with its stored cascade, swaps the action button to "Apply",
 * and routes Apply-click through a subset/superset diff. We can test the
 * diff logic + event wiring without an ERDDAP server by stubbing
 * `dataMetadata.remoteQuery` directly on a Dataset and firing the
 * `remote:reconfigure` event.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

/**
 * Construct a canonical remoteQuery used as the "original" baseline in
 * every diff test. Same shape as `_buildRemoteQuery` stamps onto a
 * streamed dataset.
 */
const ORIGINAL_QUERY = {
    protocolId: 'erddap',
    serverUrl: 'https://example.com/erddap',
    datasetId: 'ncom_region2',
    datasetTitle: 'NCOM Region 2',
    parameter: { id: 'water_temp', name: 'water_temp', longName: 'Water Temperature', units: 'degree_C' },
    extents: {
        lat: { min: 20, max: 50 },
        lon: { min: -80, max: -20 },
        depth: { min: 0, max: 500 },
    },
    strides: { lat: 4, lon: 4, depth: 1 },
    timeRange: { start: '2024-06-01', end: '2024-06-07' },
    valueSubRange: { min: 5, max: 30 },
    savedAt: 1717200000000,
};

test.describe('Remote Data Stream — double-click re-access + Apply', () => {
    test('subset change → isSubset=true (no dialog)', async ({ prismPage: page }) => {
        const diff = await page.evaluate((orig) => {
            const newQ = JSON.parse(JSON.stringify(orig));
            // Tighter lat, tighter lon, coarser depth stride — all subset.
            newQ.extents.lat = { min: 25, max: 45 };
            newQ.extents.lon = { min: -70, max: -30 };
            newQ.strides.depth = 2; // coarser (≥ original 1) → still subset
            newQ.timeRange = { start: '2024-06-02', end: '2024-06-06' };
            return APP.remoteDataPanel._diffRemoteQuery(newQ, orig);
        }, ORIGINAL_QUERY);
        expect(diff.isSubset).toBe(true);
        expect(diff.reasons).toEqual([]);
    });

    test('superset change → isSubset=false (dialog required)', async ({ prismPage: page }) => {
        const diff = await page.evaluate((orig) => {
            const newQ = JSON.parse(JSON.stringify(orig));
            // Wider latitude → superset.
            newQ.extents.lat = { min: 10, max: 60 };
            return APP.remoteDataPanel._diffRemoteQuery(newQ, orig);
        }, ORIGINAL_QUERY);
        expect(diff.isSubset).toBe(false);
        expect(diff.reasons.join(' ')).toMatch(/Latitude/i);
    });

    test('parameter change → always superset', async ({ prismPage: page }) => {
        const diff = await page.evaluate((orig) => {
            const newQ = JSON.parse(JSON.stringify(orig));
            // Identical extents / strides / time, but different parameter.
            newQ.parameter.id = 'salinity';
            return APP.remoteDataPanel._diffRemoteQuery(newQ, orig);
        }, ORIGINAL_QUERY);
        expect(diff.isSubset).toBe(false);
        expect(diff.reasons.join(' ')).toMatch(/Parameter changed/);
    });

    test('finer stride on any axis → superset', async ({ prismPage: page }) => {
        const diff = await page.evaluate((orig) => {
            const newQ = JSON.parse(JSON.stringify(orig));
            newQ.strides.lat = 2; // finer than original 4
            return APP.remoteDataPanel._diffRemoteQuery(newQ, orig);
        }, ORIGINAL_QUERY);
        expect(diff.isSubset).toBe(false);
        expect(diff.reasons.join(' ')).toMatch(/stride finer/);
    });

    test('initial stream flow unchanged — panel opens without re-access state', async ({ prismPage: page }) => {
        const state = await page.evaluate(() => {
            const panel = APP.remoteDataPanel;
            panel.show();
            return {
                visible: panel.visible,
                reaccessDataset: panel._reaccessDataset,
                reaccessSeed: panel._reaccessSeed,
                importBtnText: panel._importBtn?.textContent?.trim(),
            };
        });
        expect(state.visible).toBe(true);
        expect(state.reaccessDataset).toBeNull();
        expect(state.reaccessSeed).toBeNull();
        // Action button defaults to "Import Dataset" until a streamable
        // volume or surface parameter is selected.
        expect(state.importBtnText).toBe('Import Dataset');

        await page.evaluate(() => APP.remoteDataPanel.hide());
    });

    test('hide() exits re-access mode and resets action label', async ({ prismPage: page }) => {
        const state = await page.evaluate(() => {
            const panel = APP.remoteDataPanel;
            panel.show();
            // Pretend we're in re-access mode — set the flag + label directly
            // (bypasses the cascade walk so no ERDDAP server needed).
            panel._reaccessDataset = { id: 'fake' };
            panel._reaccessOriginalQuery = { parameter: { id: 'x' } };
            panel._refreshActionLabel();
            const duringText = panel._importBtn?.textContent?.trim();

            panel.hide();

            return {
                duringText,
                afterDataset: panel._reaccessDataset,
                afterLabel: panel._importBtn?.textContent?.trim(),
            };
        });
        expect(state.duringText).toBe('Apply');
        expect(state.afterDataset).toBeNull();
        expect(state.afterLabel).toBe('Import Dataset');
    });

    test('Outliner dblclick on remote dataset fires remote:reconfigure', async ({ prismPage: page }) => {
        const result = await page.evaluate(async (orig) => {
            // 1) Stamp a remoteQuery onto an existing dataset so it
            //    looks "remote-origin" to OutlinerPanel.
            const ds = projectManager.getDataset(projectManager.volumeDatasetId);
            if (!ds) return { error: 'no volume dataset' };
            const prior = ds.dataMetadata.remoteQuery;
            ds.dataMetadata.remoteQuery = orig;

            // 2) Capture the event before firing.
            const captured = { fired: 0, datasetId: null };
            const unsub = eventBus.on('remote:reconfigure', (p) => {
                captured.fired++;
                captured.datasetId = p.dataset?.id || null;
            });

            // 3) Call the Outliner's handler directly (no Fancytree
            //    double-click synthesis needed for unit-level coverage).
            const handled = APP.outlinerPanel._onDatasetDoubleClicked(ds.id);
            unsub();
            ds.dataMetadata.remoteQuery = prior; // restore

            return { handled, fired: captured.fired, eventDatasetId: captured.datasetId, datasetId: ds.id };
        }, ORIGINAL_QUERY);
        expect(result.handled).toBe(false); // Fancytree-compat: false = "I handled it"
        expect(result.fired).toBe(1);
        expect(result.eventDatasetId).toBe(result.datasetId);
    });

    test('Outliner dblclick on non-remote dataset does nothing', async ({ prismPage: page }) => {
        const result = await page.evaluate(() => {
            // UU-P07 has no remoteQuery → handler must return undefined
            // and NOT emit remote:reconfigure.
            const ds = projectManager.getDataset(projectManager.volumeDatasetId);
            if (!ds) return { error: 'no volume dataset' };
            // Guarantee clean slate
            const prior = ds.dataMetadata.remoteQuery;
            ds.dataMetadata.remoteQuery = null;

            let fired = 0;
            const unsub = eventBus.on('remote:reconfigure', () => fired++);
            const handled = APP.outlinerPanel._onDatasetDoubleClicked(ds.id);
            unsub();
            ds.dataMetadata.remoteQuery = prior;

            return { handled, fired };
        });
        expect(result.handled).toBeUndefined();
        expect(result.fired).toBe(0);
    });
});
