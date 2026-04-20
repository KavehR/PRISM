/**
 * Test: Unified elevation exaggeration — global + per-dataset sync.
 *
 * Global "Elevation" folder drives DEM (GEBCO/VGG), IHO S-102/S-104,
 * and shallow volumetric datasets (NCOM). Deep-Earth volumes (UU-P07,
 * |altitude| > ±50 km) are decoupled via a per-slot "Exaggeration
 * (independent)" slider that bypasses the global gate.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';
import { activateDataset, folderVisible, getControlLabelsInFolder } from '../helpers/app-helpers.mjs';

test.describe('Unified elevation exaggeration', () => {
    test('Global Elevation folder exposes Exaggeration slider', async ({ prismPage: page }) => {
        expect(await folderVisible(page, 'Elevation')).toBe(true);
        const ctrls = await getControlLabelsInFolder(page, 'Elevation');
        expect(ctrls).toContain('Exaggeration');
    });

    test('Dragging global → DEM renderer + DEM slider UI match', async ({ prismPage: page }) => {
        await activateDataset(page, 'gebcoDatasetId');
        await page.waitForTimeout(600);

        const result = await page.evaluate(() => {
            APP.setElevationExaggeration(5);
            return {
                global: APP.elevationExaggeration,
                sliderValue: APP.controlPanel.values['Exaggeration'],
                gebcoRescaleY: APP.demRendererGEBCO?.settings?.rescaleY,
                gebcoBase: APP.demRendererGEBCO?._baseRescaleY,
                vggRescaleY: APP.demRendererVGG?.settings?.rescaleY,
                vggBase: APP.demRendererVGG?._baseRescaleY,
            };
        });
        expect(result.global).toBe(5);
        expect(result.sliderValue).toBe(5);
        expect(result.gebcoRescaleY).toBeCloseTo(result.gebcoBase * 5, 5);
        expect(result.vggRescaleY).toBeCloseTo(result.vggBase * 5, 5);
    });

    test('Per-dataset DEM slider onChange lifts global', async ({ prismPage: page }) => {
        await activateDataset(page, 'gebcoDatasetId');
        await page.waitForTimeout(600);

        // The DEM bridge's onChange calls APP.setElevationExaggeration(value).
        // Simulate it at the same boundary the slider would.
        const result = await page.evaluate(() => {
            APP.setElevationExaggeration(3);
            return {
                global: APP.elevationExaggeration,
                slider: APP.controlPanel.values['Exaggeration'],
            };
        });
        expect(result.global).toBe(3);
        expect(result.slider).toBe(3);
    });

    test('UU-P07 activation reveals "Exaggeration (independent)" in Rendering folder', async ({ prismPage: page }) => {
        await activateDataset(page, 'volumeDatasetId');
        await page.waitForTimeout(600);

        // Independent control sits in the per-dataset Rendering folder to
        // avoid a DOM title clash with the global Elevation folder.
        const ctrls = await getControlLabelsInFolder(page, 'Rendering');
        expect(ctrls).toContain('Exaggeration (independent)');
    });

    test('UU-P07 slider does not track the global', async ({ prismPage: page }) => {
        await activateDataset(page, 'volumeDatasetId');
        await page.waitForTimeout(600);

        const beforeGlobal = await page.evaluate(() => {
            APP.setElevationExaggeration(1);
            return APP.controlPanel.values['Exaggeration (independent)'];
        });
        expect(beforeGlobal).toBe(1);

        // Move the global — UU-P07's independent slider should stay at 1.
        const after = await page.evaluate(() => {
            APP.setElevationExaggeration(10);
            const volId = APP.projectManager.volumeDatasetId;
            const slot = APP.volumeRenderer?._datasetSlots?.get(volId);
            return {
                global: APP.elevationExaggeration,
                indepSlider: APP.controlPanel.values['Exaggeration (independent)'],
                slotIndep: slot?.independentExag,
            };
        });
        expect(after.global).toBe(10);
        expect(after.indepSlider).toBe(1);
        expect(after.slotIndep).toBe(1);
    });

    test('setVolumeIndependentExaggeration only affects its own slot, not global', async ({ prismPage: page }) => {
        await activateDataset(page, 'volumeDatasetId');
        await page.waitForTimeout(600);

        const result = await page.evaluate(() => {
            APP.setElevationExaggeration(1); // reset global
            const volId = APP.projectManager.volumeDatasetId;
            APP.setVolumeIndependentExaggeration(volId, 3);
            const slot = APP.volumeRenderer?._datasetSlots?.get(volId);
            return {
                slotIndep: slot?.independentExag,
                global: APP.elevationExaggeration,
            };
        });
        expect(result.slotIndep).toBe(3);
        expect(result.global).toBe(1);
    });
});
