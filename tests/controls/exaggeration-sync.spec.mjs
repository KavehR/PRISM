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

    test('Depth-Glue invariant: DEM metres→worldY matches volume metres→worldY at every exag', async ({
        prismPage: page,
    }) => {
        // Depth-glue invariant: a physical depth d (metres) must map to the
        // same world-Y in every participating renderer, equal to
        // `d × WORLD_Y_PER_METER × exag`. DEM side reduces to `rescaleY ×
        // scale.z`; volume side reduces to `meshScale.z / |topM−bottomM|`.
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
                    APP.setElevationExaggeration(exag); // sets both surface + depth
                    APP.viewportManager.updateMeshScale();
                    const slot = APP.volumeRenderer._datasetSlots.get(slotId);
                    const altSpan = Math.abs(slot.altBounds.topM - slot.altBounds.bottomM);
                    const volumeWorldYPerM = slot.meshPlanar.scale.z / altSpan;
                    const gebco = APP.demRendererGEBCO;
                    // With split exag, depth uniform tracks depthExag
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
        // Simulates the streaming path (RemoteDataPanel → setActiveDataset →
        // _swapVolumeTexturesForDataset → registerDataset + updateMeshScale)
        // by mirroring what _swapVolumeTexturesForDataset does for a new
        // volumetric slot. If this ever regresses, a user streaming NCOM
        // (or any shallow volume) after dragging the global slider would
        // see the new mesh render at 1× while the DEMs + existing volumes
        // sit at the current exag — a visible depth-scale mismatch.
        const result = await page.evaluate(() => {
            APP.setElevationExaggeration(5);
            const slotId = 'test-shallow-ncom-like';
            APP.volumeRenderer.registerDataset(slotId, {
                altBounds: { topM: 0, bottomM: -5000 }, // same shape as NCOM
                visible: false,
            });
            // This is the call that _swapVolumeTexturesForDataset makes right
            // after registerDataset — it's the post-registration sync point.
            APP.viewportManager.updateMeshScale();

            const slot = APP.volumeRenderer._datasetSlots.get(slotId);
            const scaledZ = slot?.meshPlanar?.scale?.z;

            // Tear down and re-register at exag=1 for a baseline.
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
