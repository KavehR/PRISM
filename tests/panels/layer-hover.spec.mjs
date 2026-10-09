/**
 * Hover through the layers (K09) in the app: the pointer over a vector
 * line shows that layer's tooltip; away from it, none.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

test.setTimeout(120000);

const LINE = {
    name: 'Hovered lines',
    dataSpec: 'vector-features',
    localData: {
        geomType: 'LineString',
        features: [
            {
                type: 'Feature',
                properties: { kind: 'test fault' },
                geometry: {
                    type: 'LineString',
                    coordinates: [
                        [10, 29.5],
                        [14, 30],
                    ],
                },
            },
        ],
    },
};

test('the pointer over a vector line shows its tooltip', async ({ page }) => {
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
        () => typeof APP !== 'undefined' && !!APP.tooltipDispatcher && !!APP.terrainDem?.(),
        null,
        {
            timeout: 60000,
        }
    );
    // The line, framed; its middle in page pixels
    const at = await page.evaluate(async (line) => {
        const { Dataset } = await import('./src/project/Dataset.js');
        const THREE = await import('three');
        const ds = new Dataset(structuredClone(line));
        const layer = APP.layers.create(ds);
        projectManager.addDataset(ds);
        await layer.ready;
        APP.navigationHelpers.navigateToGeoBounds(8, 16, 27, 32);
        await new Promise((resolve) => setTimeout(resolve, 1500));
        const mesh = layer.renderer.layers.get(ds.name).meshLines;
        mesh.updateMatrixWorld(true);
        const a = mesh.geometry.attributes.instanceStart ?? mesh.geometry.attributes.position;
        const p = new THREE.Vector3(a.getX(0) * 0.5 + a.getX(1) * 0.5, a.getY(0), a.getZ(0) * 0.5 + a.getZ(1) * 0.5);
        p.applyMatrix4(mesh.matrixWorld).project(APP.camera);
        const rect = APP.renderer.domElement.getBoundingClientRect();
        return { x: rect.left + ((p.x + 1) / 2) * rect.width, y: rect.top + ((1 - p.y) / 2) * rect.height };
    }, LINE);
    const tooltip = page.locator('#prism-tooltip');
    await page.mouse.move(at.x - 40, at.y - 40);
    await page.mouse.move(at.x, at.y, { steps: 5 });
    await expect(tooltip).toBeVisible({ timeout: 10000 });
    await expect(tooltip).toContainText('Hovered lines');
    await page.mouse.move(at.x, at.y - 150, { steps: 5 });
    await expect(tooltip).toBeHidden({ timeout: 10000 });
});
