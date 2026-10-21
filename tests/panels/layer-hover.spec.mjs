/**
 * Hover through the layers (K09) in the app: the pointer over a vector
 * line shows that layer's tooltip; away from it, none.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

// 42–56 s alone; past 2 min with three heavy tests at once.
test.setTimeout(300000);

// The tooltip waits for a frame and the hover throttle, both slow under load.
const TOOLTIP = { timeout: 30000 };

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
    await expect(tooltip).toBeVisible(TOOLTIP);
    await expect(tooltip).toContainText('Hovered lines');
    await page.mouse.move(at.x, at.y - 150, { steps: 5 });
    await expect(tooltip).toBeHidden(TOOLTIP);
});

// A Mascle style of a dark colour: drawn as a thick line (LineSegments2)
const FAULT = {
    name: 'Hovered faults',
    dataSpec: 'vector-features',
    dataMetadata: { geoTectonicLayer: 'TA_Failles_Normales' },
    localData: {
        geomType: 'LineString',
        features: [
            {
                type: 'Feature',
                properties: { kind: 'test normal fault' },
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

test('the pointer over a thick fault line shows its tooltip and lights its Legend row', async ({ page }) => {
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
        () => typeof APP !== 'undefined' && !!APP.tooltipDispatcher && !!APP.terrainDem?.() && !!APP.legendPanel,
        null,
        { timeout: 60000 }
    );
    const at = await page.evaluate(async (line) => {
        const { Dataset } = await import('./src/project/Dataset.js');
        const THREE = await import('three');
        await APP.legendPanel.ready;
        const ds = new Dataset(structuredClone(line));
        const layer = APP.layers.create(ds);
        projectManager.addDataset(ds);
        await layer.ready;
        APP.navigationHelpers.navigateToGeoBounds(8, 16, 27, 32);
        await new Promise((resolve) => setTimeout(resolve, 1500));
        const mesh = [...layer.renderer.layers.values()][0].meshLines;
        mesh.updateMatrixWorld(true);
        // The middle of its one segment
        const s = mesh.geometry.attributes.instanceStart;
        const e = mesh.geometry.attributes.instanceEnd;
        const p = new THREE.Vector3(s.getX(0) + e.getX(0), s.getY(0) + e.getY(0), s.getZ(0) + e.getZ(0)).multiplyScalar(0.5);
        p.applyMatrix4(mesh.matrixWorld).project(APP.camera);
        const rect = APP.renderer.domElement.getBoundingClientRect();
        return {
            x: rect.left + ((p.x + 1) / 2) * rect.width,
            y: rect.top + ((1 - p.y) / 2) * rect.height,
            thick: mesh.isLineSegments2 === true,
        };
    }, FAULT);
    expect(at.thick).toBe(true);
    const tooltip = page.locator('#prism-tooltip');
    await page.mouse.move(at.x - 40, at.y - 40);
    await page.mouse.move(at.x, at.y, { steps: 5 });
    await expect(tooltip).toBeVisible(TOOLTIP);
    await expect(tooltip).toContainText('Normal Faults (Active)');
    const lit = await page.evaluate(
        () => document.querySelector('[data-legend-key="TA_Failles_Normales"]')?.style.borderLeftColor
    );
    expect(lit).toBe('rgb(128, 203, 196)');
});
