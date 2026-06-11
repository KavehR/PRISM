/**
 * Test: Unified elevation exaggeration — global surface/depth sliders.
 *
 * All datasets (including deep-Earth volumes like UU-P07) participate
 * in the global Elevation folder's surface/depth exaggeration sliders.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';
import { activateDataset, folderVisible, getControlLabelsInFolder } from '../helpers/app-helpers.mjs';

test.describe('Unified elevation exaggeration', () => {
    test('Global Elevation folder exposes surface and depth sliders', async ({ prismPage: page }) => {
        expect(await folderVisible(page, 'Elevation')).toBe(true);
        const ctrls = await getControlLabelsInFolder(page, 'Elevation');
        expect(ctrls).toContain('Exaggeration (surface)');
        expect(ctrls).toContain('Exaggeration (depth)');
    });

    test('Dragging global → DEM renderer + DEM slider UI match', async ({ prismPage: page }) => {
        await activateDataset(page, 'gebcoDatasetId');
        await page.waitForTimeout(600);

        const result = await page.evaluate(() => {
            APP.setElevationExaggeration(5);
            return {
                surfExag: APP.elevationExaggerationSurface,
                depthExag: APP.elevationExaggerationDepth,
                surfSlider: APP.controlPanel.values['Exaggeration (surface)'],
                depthSlider: APP.controlPanel.values['Exaggeration (depth)'],
                gebcoSurf: APP.demRendererGEBCO?.planeMaterial?.uniforms?.rescaleYSurface?.value,
                gebcoDepth: APP.demRendererGEBCO?.planeMaterial?.uniforms?.rescaleYDepth?.value,
                gebcoBase: APP.demRendererGEBCO?._baseRescaleY,
            };
        });
        expect(result.surfExag).toBe(5);
        expect(result.depthExag).toBe(5);
        expect(result.surfSlider).toBe(5);
        expect(result.depthSlider).toBe(5);
        expect(result.gebcoSurf).toBeCloseTo(result.gebcoBase * 5, 5);
        expect(result.gebcoDepth).toBeCloseTo(result.gebcoBase * 5, 5);
    });

    test('Per-dataset DEM slider onChange lifts global', async ({ prismPage: page }) => {
        await activateDataset(page, 'gebcoDatasetId');
        await page.waitForTimeout(600);

        const result = await page.evaluate(() => {
            APP.setSurfaceExaggeration(3);
            APP.setDepthExaggeration(7);
            return {
                surface: APP.elevationExaggerationSurface,
                depth: APP.elevationExaggerationDepth,
                surfSlider: APP.controlPanel.values['Exaggeration (surface)'],
                depthSlider: APP.controlPanel.values['Exaggeration (depth)'],
            };
        });
        expect(result.surface).toBe(3);
        expect(result.depth).toBe(7);
        expect(result.surfSlider).toBe(3);
        expect(result.depthSlider).toBe(7);
    });

    test('UU-P07 tracks global elevation exaggeration', async ({ prismPage: page }) => {
        await activateDataset(page, 'volumeDatasetId');
        await page.waitForTimeout(600);

        const result = await page.evaluate(() => {
            APP.setElevationExaggeration(1); // reset both surface + depth
            APP.viewportManager.updateMeshScale();
            const volId = APP.projectManager.volumeDatasetId;
            const slot = APP.volumeRenderer?._datasetSlots?.get(volId);
            const baseZ = slot?.meshPlanar?.scale?.z;

            APP.setElevationExaggeration(5); // sets both surface + depth
            APP.viewportManager.updateMeshScale();
            const scaledZ = slot?.meshPlanar?.scale?.z;

            APP.setElevationExaggeration(1); // reset
            return { baseZ, scaledZ };
        });
        expect(result.scaledZ).toBeCloseTo(result.baseZ * 5, 5);
    });

    test('Depth-Glue invariant: DEM metres→worldY matches volume metres→worldY at every exag', async ({
        prismPage: page,
    }) => {
        await activateDataset(page, 'gebcoDatasetId');
        await page.waitForTimeout(600);

        const exagValues = [1, 5, 50, 100];
        const results = await page.evaluate((values) => {
            const slotId = 'test-depth-glue-ncom-like';
            APP.volumeRenderer.registerDataset(slotId, {
                altBounds: { topM: 0, bottomM: -5000 },
                visible: false,
            });
            const out = [];
            try {
                for (const exag of values) {
                    APP.setElevationExaggeration(exag);
                    APP.viewportManager.updateMeshScale();
                    const slot = APP.volumeRenderer._datasetSlots.get(slotId);
                    const altSpan = Math.abs(slot.altBounds.topM - slot.altBounds.bottomM);
                    const volumeWorldYPerM = slot.meshPlanar.scale.z / altSpan;
                    const gebco = APP.demRendererGEBCO;
                    const demWorldYPerM = gebco.planeMaterial.uniforms.rescaleYDepth.value * gebco.planeMesh.scale.z;
                    const expectedWorldYPerM = APP.WORLD_Y_PER_METER * exag;
                    out.push({
                        exag,
                        demWorldYPerM,
                        volumeWorldYPerM,
                        expectedWorldYPerM,
                        demGluedToVolume: Math.abs(demWorldYPerM - volumeWorldYPerM) < 1e-12,
                        demGluedToExpected: Math.abs(demWorldYPerM - expectedWorldYPerM) < 1e-12,
                    });
                }
            } finally {
                APP.setElevationExaggeration(1);
                APP.volumeRenderer.unregisterDataset(slotId);
            }
            return out;
        }, exagValues);

        for (const r of results) {
            expect(r.demWorldYPerM, `DEM matches volume at exag=${r.exag}`).toBeCloseTo(r.volumeWorldYPerM, 12);
            expect(r.demWorldYPerM, `DEM matches expected at exag=${r.exag}`).toBeCloseTo(r.expectedWorldYPerM, 12);
            expect(r.volumeWorldYPerM, `volume matches expected at exag=${r.exag}`).toBeCloseTo(
                r.expectedWorldYPerM,
                12
            );
        }
    });

    test('Freshly-registered shallow slot inherits current global exaggeration', async ({ prismPage: page }) => {
        const result = await page.evaluate(() => {
            APP.setElevationExaggeration(5);
            const slotId = 'test-shallow-ncom-like';
            APP.volumeRenderer.registerDataset(slotId, {
                altBounds: { topM: 0, bottomM: -5000 },
                visible: false,
            });
            APP.viewportManager.updateMeshScale();

            const slot = APP.volumeRenderer._datasetSlots.get(slotId);
            const scaledZ = slot?.meshPlanar?.scale?.z;

            APP.volumeRenderer.unregisterDataset(slotId);
            APP.setElevationExaggeration(1);
            APP.volumeRenderer.registerDataset(slotId, {
                altBounds: { topM: 0, bottomM: -5000 },
                visible: false,
            });
            APP.viewportManager.updateMeshScale();
            const baselineZ = APP.volumeRenderer._datasetSlots.get(slotId)?.meshPlanar?.scale?.z;
            APP.volumeRenderer.unregisterDataset(slotId);

            return { scaledZ, baselineZ };
        });
        expect(result.scaledZ).toBeCloseTo(result.baselineZ * 5, 5);
    });
});
