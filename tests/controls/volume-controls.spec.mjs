/**
 * Test: Volume dataset schema-driven controls.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';
import { activateDataset, getVisibleFolders, getControlLabelsInFolder } from '../helpers/app-helpers.mjs';

test.describe('Volume Controls', () => {
    test.beforeEach(async ({ prismPage: page }) => {
        await activateDataset(page, 'volumeDatasetId');
        await page.waitForTimeout(800);
    });

    test('Rendering and Appearance folders appear', async ({ prismPage: page }) => {
        const folders = await getVisibleFolders(page);
        expect(folders).toContain('Rendering');
        expect(folders).toContain('Appearance');
    });

    test('Rendering folder excludes Threshold trio (relocated to Data Analysis per R5)', async ({
        prismPage: page,
    }) => {
        const ctrls = await getControlLabelsInFolder(page, 'Rendering');
        const expectedPresent = ['Render Mode', 'Interpolation', 'Opacity', 'Ray Steps', 'Lighting'];
        for (const e of expectedPresent) {
            expect(ctrls, `missing control: ${e}`).toContain(e);
        }
        const expectedAbsent = ['Threshold Min', 'Threshold Max', 'Threshold to Material'];
        for (const e of expectedAbsent) {
            expect(ctrls, `Threshold control should have moved out of Rendering: ${e}`).not.toContain(e);
        }
    });

    test('no old hard-coded folders', async ({ prismPage: page }) => {
        const folders = await getVisibleFolders(page);
        expect(folders).not.toContain('Volume');
        expect(folders).toContain('Elevation');
    });

    test('global folders remain intact', async ({ prismPage: page }) => {
        const folders = await getVisibleFolders(page);
        for (const g of ['View', 'Projection', 'Geographic Clipping']) {
            expect(folders).toContain(g);
        }
    });

    test('render mode and interpolation belong to each volume', async ({ prismPage: page }) => {
        const r = await page.evaluate(async () => {
            const { Dataset, DataSpec } = await import('./src/project/Dataset.js');
            const { createBridgeForDataset } = await import('./src/ui/bridges/ControlBridges.js');
            const uu = projectManager.getDataset(projectManager.volumeDatasetId);
            const ds = new Dataset({
                name: 'per-volume test',
                dataSpec: DataSpec.VOLUMETRIC_3D,
                dataMetadata: {
                    dimensions: { x: 2, y: 2, z: 2 },
                    bounds: { lon: [0, 10], lat: [30, 40], depth: [0, -5000] },
                },
                visualization: { renderMode: 'iso', interpolation: 'bilinear' },
                localData: { frames: [{ data: new Float32Array(8).fill(0.5) }] },
            });
            await APP.layers.create(ds).ready;
            projectManager.addDataset(ds);
            const uniforms = (d) => {
                const u = APP.layers.get(d.id).slot.materialPlanar.uniforms;
                return [u.raycastMode.value, u.interpMode.value];
            };
            const uuBefore = uniforms(uu);
            const bridge = createBridgeForDataset(APP, ds);
            bridge.applyValue('render_mode', 'mip');
            bridge.applyValue('interpolation', 'tricubic');
            // Selecting either volume changes neither
            projectManager.setActiveDataset(ds.id);
            projectManager.setActiveDataset(uu.id);
            const out = {
                uuBefore,
                uuAfter: uniforms(uu),
                own: uniforms(ds),
                saved: [ds.visualization.renderMode, ds.visualization.interpolation],
            };
            projectManager.removeDataset(ds.id);
            return out;
        });
        expect(r.uuAfter).toEqual(r.uuBefore);
        expect(r.own).toEqual([1, 2]); // MIP, tricubic
        expect(r.saved).toEqual(['mip', 'tricubic']);
    });
});
