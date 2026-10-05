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
        await page.evaluate(() => projectManager.setActiveDataset(projectManager.volumeDatasetId));
        const v = await readSectionVisibility(page);
        expect(v.probe).toBe(true);
        expect(v.mhw).toBe(false);
        expect(v.placeholder).toBe(false);
    });

    test('DEM dataset → probe OFF (deferred), MHW OFF, placeholder shown', async ({ prismPage: page }) => {
        await page.evaluate(() => projectManager.setActiveDataset(projectManager.gebcoDatasetId));
        const v = await readSectionVisibility(page);
        expect(v.probe).toBe(false);
        expect(v.mhw).toBe(false);
        expect(v.placeholder).toBe(true);
    });

    test('Tracking dataset → both OFF, placeholder shown', async ({ prismPage: page }) => {
        await page.evaluate(() => projectManager.setActiveDataset(projectManager.trackingDatasetId));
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
                const ts = all.find((d) => d.dataSpec === 'ts-water-column');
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

    test('R5: Volume → Threshold subfolder hosts the three threshold widgets', async ({ prismPage: page }) => {
        await page.evaluate(() => projectManager.setActiveDataset(projectManager.volumeDatasetId));
        // Threshold rebuild is queueMicrotask'd — give it a tick to settle.
        await page.waitForTimeout(50);
        const state = await page.evaluate(() => {
            const p = APP.dataAnalysisPanel;
            const folder = p?._thresholdFolder;
            return {
                folderExists: !!folder,
                folderTitle: folder?.title,
                containerVisible: p?._thresholdContainer?.style.display !== 'none',
                widgetNames: [...(p?._thresholdWidgets?.keys() ?? [])],
                inControlPanelRegistry: ['Threshold Min', 'Threshold Max', 'Threshold to Material'].map((n) =>
                    APP.controlPanel.controls.has(n)
                ),
            };
        });
        expect(state.folderExists).toBe(true);
        expect(state.folderTitle).toBe('Threshold');
        expect(state.containerVisible).toBe(true);
        expect(state.widgetNames).toEqual(
            expect.arrayContaining(['Threshold Min', 'Threshold Max', 'Threshold to Material'])
        );
        expect(state.inControlPanelRegistry).toEqual([true, true, true]);
    });

    test('R5: Threshold widget drives volumeRenderer + emits VALUE_CHANGE (probe clamping)', async ({
        prismPage: page,
    }) => {
        await page.evaluate(() => projectManager.setActiveDataset(projectManager.volumeDatasetId));
        await page.waitForTimeout(50);
        const result = await page.evaluate(async () => {
            // Drive the slider via DOM input event, just like a real user drag.
            const widget = APP.controlPanel.controls.get('Threshold Min');
            const slider = widget?.element;
            slider.value = '0.42';
            slider.dispatchEvent(new Event('input', { bubbles: true }));
            slider.dispatchEvent(new Event('change', { bubbles: true }));
            // Defer one tick so any synchronous handlers settle.
            await new Promise((r) => setTimeout(r, 30));
            const renderer = APP.volumeRenderer;
            const rendererMin =
                renderer?.materialPlanar?.uniforms?.rangeMin?.value ??
                renderer?.materialSpherical?.uniforms?.rangeMin?.value;
            return {
                sliderValue: parseFloat(slider.value),
                panelValue: APP.controlPanel.values['Threshold Min'],
                rendererMin,
            };
        });
        expect(result.sliderValue).toBeCloseTo(0.42, 3);
        expect(result.panelValue).toBeCloseTo(0.42, 3);
        // Volume bridge wired through ControlFactory must update the renderer uniform.
        expect(result.rendererMin).toBeCloseTo(0.42, 3);
    });

    test('R5: switching to Tracking removes Threshold subfolder', async ({ prismPage: page }) => {
        await page.evaluate(() => projectManager.setActiveDataset(projectManager.volumeDatasetId));
        await page.waitForTimeout(50);
        await page.evaluate(() => projectManager.setActiveDataset(projectManager.trackingDatasetId));
        await page.waitForTimeout(50);
        const state = await page.evaluate(() => {
            const p = APP.dataAnalysisPanel;
            return {
                folderExists: !!p?._thresholdFolder,
                containerVisible: p?._thresholdContainer?.style.display !== 'none',
                inRegistry: APP.controlPanel.controls.has('Threshold Min'),
            };
        });
        expect(state.folderExists).toBe(false);
        expect(state.containerVisible).toBe(false);
        expect(state.inRegistry).toBe(false);
    });

    test('switching from Volume → Tracking deactivates probe if active', async ({ prismPage: page }) => {
        const result = await page.evaluate(() => {
            projectManager.setActiveDataset(projectManager.volumeDatasetId);
            // Force-activate the probe (without simulating button click)
            const p = APP.dataAnalysisPanel;
            if (!p._active) p._toggleProbe();
            const wasActive = p._active;
            // Switch to a non-probe dataset
            projectManager.setActiveDataset(projectManager.trackingDatasetId);
            return { wasActive, isActive: p._active };
        });
        expect(result.wasActive).toBe(true);
        expect(result.isActive).toBe(false);
    });
});
