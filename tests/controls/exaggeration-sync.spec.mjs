/**
 * Test: Unified elevation exaggeration — global surface/depth sliders.
 *
 * All datasets (including deep-Earth volumes like UU-P07) participate
 * in the global Elevation folder's surface/depth exaggeration sliders.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';
import { activateDataset, folderVisible, getControlLabelsInFolder } from '../helpers/app-helpers.mjs';

/** In the page: window.__shallowVolume() makes a 0..−5 km (NCOM-like) volume layer. */
async function defineShallowVolume(page) {
    await page.evaluate(() => {
        window.__shallowVolume = async () => {
            const { Dataset, DataSpec } = await import('./src/project/Dataset.js');
            const ds = new Dataset({
                name: 'test-shallow-ncom-like',
                dataSpec: DataSpec.VOLUMETRIC_3D,
                dataMetadata: {
                    dimensions: { x: 2, y: 2, z: 2 },
                    bounds: { lon: [0, 10], lat: [30, 40], depth: [0, -5000] },
                },
                visualization: { visible: false },
                localData: { frames: [{ data: new Float32Array(8).fill(0.5) }] },
            });
            const layer = APP.layers.create(ds);
            await layer.ready;
            return { ds, layer };
        };
    });
}

test.describe('Unified elevation exaggeration', () => {
    test('Global Elevation folder exposes surface and depth sliders', async ({ prismPage: page }) => {
        // The boot's selection comes once it has loaded its list (data/autoload.json)
        test.setTimeout(180000);
        await page.waitForFunction(() => !document.querySelector('.prism-splash'), null, { timeout: 120000 });
        expect(await folderVisible(page, 'Elevation')).toBe(true);
        const ctrls = await getControlLabelsInFolder(page, 'Elevation');
        expect(ctrls).toContain('Exaggeration (surface)');
        expect(ctrls).toContain('Exaggeration (depth)');
    });

    test('Dragging global → DEM renderer + DEM slider UI match', async ({ prismPage: page }) => {
        await page.waitForFunction(() => !!APP.terrainDem?.(), null, { timeout: 60000 });
        await activateDataset(page, 'gebco');
        await page.waitForTimeout(600);

        const result = await page.evaluate(() => {
            APP.setElevationExaggeration(5);
            return {
                surfExag: APP.elevationExaggerationSurface,
                depthExag: APP.elevationExaggerationDepth,
                surfSlider: APP.controlPanel.values['Exaggeration (surface)'],
                depthSlider: APP.controlPanel.values['Exaggeration (depth)'],
                gebcoSurf: APP.terrainDem()?.planeMaterial?.uniforms?.rescaleYSurface?.value,
                gebcoDepth: APP.terrainDem()?.planeMaterial?.uniforms?.rescaleYDepth?.value,
                gebcoBase: APP.terrainDem()?._baseRescaleY,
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
        await activateDataset(page, 'gebco');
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
        await activateDataset(page, 'uup07');
        await page.waitForTimeout(600);

        const result = await page.evaluate(() => {
            const mesh = APP.layers.get(bundledId('uup07')).slot.meshPlanar;
            APP.setElevationExaggeration(1); // reset both surface + depth
            const baseZ = mesh.scale.z;
            APP.setElevationExaggeration(5); // sets both surface + depth
            const scaledZ = mesh.scale.z;
            APP.setElevationExaggeration(1); // reset
            return { baseZ, scaledZ };
        });
        expect(result.scaledZ).toBeCloseTo(result.baseZ * 5, 5);
    });

    test('Depth-Glue invariant: DEM metres→worldY matches volume metres→worldY at every exag', async ({
        prismPage: page,
    }) => {
        await page.waitForFunction(() => !!APP.terrainDem?.(), null, { timeout: 60000 });
        await activateDataset(page, 'gebco');
        await page.waitForTimeout(600);

        const exagValues = [1, 5, 50, 100];
        await defineShallowVolume(page);
        const results = await page.evaluate(async (values) => {
            const { ds, layer } = await window.__shallowVolume();
            const out = [];
            try {
                for (const exag of values) {
                    APP.setElevationExaggeration(exag);
                    const volumeWorldYPerM = layer.slot.meshPlanar.scale.z / 5000;
                    const gebco = APP.terrainDem();
                    const demWorldYPerM = gebco.planeMaterial.uniforms.rescaleYDepth.value * gebco.planeMesh.scale.z;
                    out.push({
                        exag,
                        demWorldYPerM,
                        volumeWorldYPerM,
                        expectedWorldYPerM: APP.WORLD_Y_PER_METER * exag,
                    });
                }
            } finally {
                APP.setElevationExaggeration(1);
                APP.layers.remove(ds.id);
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

    test('A new shallow volume layer starts at the current global exaggeration', async ({ prismPage: page }) => {
        await defineShallowVolume(page);
        const result = await page.evaluate(async () => {
            APP.setElevationExaggeration(5);
            let v = await window.__shallowVolume();
            const scaledZ = v.layer.slot.meshPlanar.scale.z;
            APP.layers.remove(v.ds.id);
            APP.setElevationExaggeration(1);
            v = await window.__shallowVolume();
            const baselineZ = v.layer.slot.meshPlanar.scale.z;
            APP.layers.remove(v.ds.id);
            return { scaledZ, baselineZ };
        });
        expect(result.scaledZ).toBeCloseTo(result.baselineZ * 5, 5);
    });
});
