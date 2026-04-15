/**
 * Test: Data Analysis panel context-aware section visibility (R4).
 *
 * Asserts the visibility matrix Boss approved during Operation LENS scoping:
 *   - Volume    → Sting Ray-Probe ON  | Marine Heat Waves OFF
 *   - DEM       → both OFF (deferred per Boss)
 *   - TS        → both ON
 *   - Tracking  → both OFF + placeholder shown
 *   - Coastlines→ both OFF + placeholder shown
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

/**
 * Read the live visibility of probe + MHW folders + the empty-state placeholder
 * from the running panel instance.
 */
async function readSectionVisibility(page) {
    return page.evaluate(() => {
        const p = APP.dataAnalysisPanel;
        if (!p) return null;
        return {
            probe: p._probeFolder?.folder?.style.display !== 'none',
            mhw: p._mhwFolder?.folder?.style.display !== 'none',
            placeholder: p._noToolsPlaceholder?.style.display !== 'none',
        };
    });
}

test.describe('Data Analysis Context Awareness (R4)', () => {
    test('panel exposes folder + placeholder handles', async ({ prismPage: page }) => {
        const handles = await page.evaluate(() => ({
            probeFolder: !!APP.dataAnalysisPanel?._probeFolder,
            mhwFolder: !!APP.dataAnalysisPanel?._mhwFolder,
            placeholder: !!APP.dataAnalysisPanel?._noToolsPlaceholder,
        }));
        expect(handles.probeFolder).toBe(true);
        expect(handles.mhwFolder).toBe(true);
        expect(handles.placeholder).toBe(true);
    });

    test('Volume dataset → probe ON, MHW OFF, no placeholder', async ({ prismPage: page }) => {
        await page.evaluate(() => projectManager.setActiveDataset(APP.volumeDatasetId));
        const v = await readSectionVisibility(page);
        expect(v.probe).toBe(true);
        expect(v.mhw).toBe(false);
        expect(v.placeholder).toBe(false);
    });

    test('DEM dataset → probe OFF (deferred), MHW OFF, placeholder shown', async ({ prismPage: page }) => {
        await page.evaluate(() => projectManager.setActiveDataset(APP.gebcoDatasetId));
        const v = await readSectionVisibility(page);
        expect(v.probe).toBe(false);
        expect(v.mhw).toBe(false);
        expect(v.placeholder).toBe(true);
    });

    test('Tracking dataset → both OFF, placeholder shown', async ({ prismPage: page }) => {
        await page.evaluate(() => projectManager.setActiveDataset(APP.trackingDatasetId));
        const v = await readSectionVisibility(page);
        expect(v.probe).toBe(false);
        expect(v.mhw).toBe(false);
        expect(v.placeholder).toBe(true);
    });

    test('TS Water Column dataset → both ON, no placeholder', async ({ prismPage: page }) => {
        // TS auto-loads asynchronously — wait up to 20s for any TS station to register.
        let tsId = null;
        const deadline = Date.now() + 20000;
        while (Date.now() < deadline) {
            tsId = await page.evaluate(() => {
                if (APP.tsDatasetId) return APP.tsDatasetId;
                const all = projectManager.getAllDatasets();
                const ts = all.find((d) => d.dataSpec === 'TS Water Column');
                return ts?.id || null;
            });
            if (tsId) break;
            await page.waitForTimeout(500);
        }
        test.skip(!tsId, 'No TS Water Column dataset registered (auto-load disabled)');

        await page.evaluate((id) => projectManager.setActiveDataset(id), tsId);
        const v = await readSectionVisibility(page);
        expect(v.probe).toBe(true);
        expect(v.mhw).toBe(true);
        expect(v.placeholder).toBe(false);
    });

    test('switching from Volume → Tracking deactivates probe if active', async ({ prismPage: page }) => {
        const result = await page.evaluate(() => {
            projectManager.setActiveDataset(APP.volumeDatasetId);
            // Force-activate the probe (without simulating button click)
            const p = APP.dataAnalysisPanel;
            if (!p._active) p._toggleProbe();
            const wasActive = p._active;
            // Switch to a non-probe dataset
            projectManager.setActiveDataset(APP.trackingDatasetId);
            return { wasActive, isActive: p._active };
        });
        expect(result.wasActive).toBe(true);
        expect(result.isActive).toBe(false);
    });
});
