/**
 * Voxel hover follows the hovered volume (D2: no special volume): with a
 * second volume under the cursor, the voxel tooltip names it and reads its
 * value range, and the status bar reads its own box.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

// The full autoload (and the splash) can take over a minute under parallel workers.
test.describe.configure({ timeout: 180000 });

test('the voxel tooltip and status bar follow the hovered volume', async ({ prismPage: page }) => {
    await page.waitForFunction(() => !document.querySelector('.prism-splash'), null, { timeout: 120000 });
    const pt = await page.evaluate(async () => {
        const THREE = await import('three');
        const { Dataset, DataSpec } = await import('./src/project/Dataset.js');
        // Only the volumes under test are shown
        for (const d of projectManager.getAllDatasets()) if (d.id !== bundledId('uup07')) d.setVisible(false);
        const ds = new Dataset({
            name: 'hover test volume',
            dataSpec: DataSpec.VOLUMETRIC_3D,
            dataMetadata: {
                dimensions: { x: 2, y: 2, z: 2 },
                bounds: { lon: [10, 20], lat: [36, 42], depth: [0, -100000] },
                valueRange: { min: 10, max: 20 },
                unit: 'degC',
            },
            visualization: { thresholdMin: 0, thresholdMax: 1 },
            localData: { frames: [{ data: new Float32Array(8).fill(0.5) }] },
        });
        await APP.layers.create(ds).ready;
        projectManager.addDataset(ds);
        window.__hoverDs = ds;
        APP.showDataDetails = true;
        document.activeElement?.blur();
        // Look straight down at the centre of its top face
        const mesh = APP.layers.get(ds.id).slot.meshPlanar;
        mesh.updateWorldMatrix(true, false);
        const top = new THREE.Vector3(0, 0, -0.5).applyMatrix4(mesh.matrixWorld);
        APP.controls.target.copy(top);
        APP.camera.position.set(top.x, top.y + 3, top.z + 0.001);
        APP.camera.lookAt(top);
        APP.controls.update();
        APP.camera.updateMatrixWorld();
        const ndc = top.clone().project(APP.camera);
        const rect = APP.renderer.domElement.getBoundingClientRect();
        const p = { x: rect.left + ((ndc.x + 1) / 2) * rect.width, y: rect.top + ((1 - ndc.y) / 2) * rect.height };
        return { ...p, onCanvas: document.elementFromPoint(p.x, p.y) === APP.renderer.domElement };
    });
    expect(pt.onCanvas).toBe(true);
    await page.mouse.move(pt.x - 2, pt.y - 2);
    await page.mouse.move(pt.x, pt.y);
    await expect(page.locator('#prism-tooltip')).toContainText('hover test volume', { timeout: 10000 });
    const r = await page.evaluate(() => {
        const tip = document.getElementById('prism-tooltip').innerText;
        const out = {
            value: tip.match(/Value\s+(-?[\d.]+)\s*(\S+)/)?.slice(1),
            lon: parseFloat(document.getElementById('status-lon').textContent),
            lat: parseFloat(document.getElementById('status-lat').textContent),
        };
        projectManager.removeDataset(window.__hoverDs.id);
        return out;
    });
    expect(r.value).toEqual(['15.0', 'degC']);
    expect(r.lon).toBeCloseTo(15, 0);
    expect(r.lat).toBeCloseTo(39, 0);
});

test('the voxel tooltip and its highlighted Raw Data row read the same voxel, after a sort too', async ({
    prismPage: page,
}) => {
    await page.waitForFunction(() => !document.querySelector('.prism-splash'), null, { timeout: 120000 });
    await page.evaluate(async () => {
        const { Dataset, DataSpec } = await import('./src/project/Dataset.js');
        // Only the volume under test is shown
        for (const d of projectManager.getAllDatasets()) d.setVisible(false);
        const ds = new Dataset({
            name: 'row test volume',
            dataSpec: DataSpec.VOLUMETRIC_3D,
            dataMetadata: {
                dimensions: { x: 2, y: 2, z: 2 },
                bounds: { lon: [10, 20], lat: [36, 42], depth: [0, -100000] },
                valueRange: { min: 0, max: 100 },
                unit: 'u',
            },
            visualization: { thresholdMin: 0, thresholdMax: 1 },
            localData: { frames: [{ data: new Float32Array([0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65]) }] },
        });
        await APP.layers.create(ds).ready;
        projectManager.addDataset(ds);
        window.__rowDs = ds;
        APP.showDataDetails = true;
        APP.rawDataPanel.show();
        projectManager.setActiveDataset(ds.id);
        document.activeElement?.blur();
    });
    // The panels dock and the view resizes: aim once the layout settled
    await page.waitForTimeout(1000);
    const pt = await page.evaluate(async () => {
        const THREE = await import('three');
        const ds = window.__rowDs;
        // Straight down onto the centre of voxel [0, 0] of its top face
        const mesh = APP.layers.get(ds.id).slot.meshPlanar;
        mesh.updateWorldMatrix(true, false);
        const at = new THREE.Vector3(-0.25, -0.25, -0.5).applyMatrix4(mesh.matrixWorld);
        APP.controls.target.copy(at);
        APP.camera.position.set(at.x, at.y + 3, at.z + 0.001);
        APP.camera.lookAt(at);
        APP.controls.update();
        APP.camera.updateMatrixWorld();
        const ndc = at.clone().project(APP.camera);
        const rect = APP.renderer.domElement.getBoundingClientRect();
        return { x: rect.left + ((ndc.x + 1) / 2) * rect.width, y: rect.top + ((1 - ndc.y) / 2) * rect.height };
    });
    // Moves sent to the 3-D view itself (the Raw Data panel may float over that point)
    const move = (x, y) =>
        page.evaluate(
            ({ x, y }) =>
                APP.renderer.domElement.dispatchEvent(
                    new MouseEvent('mousemove', { clientX: x, clientY: y, bubbles: true })
                ),
            { x, y }
        );
    const hoverRead = async () => {
        await move(pt.x - 3, pt.y - 3);
        await move(pt.x, pt.y);
        await expect(page.locator('#prism-tooltip')).toContainText('row test volume', { timeout: 10000 });
        return page.evaluate(() => {
            const tip = document.getElementById('prism-tooltip').innerText;
            const p = APP.rawDataPanel;
            const row = p._rows[p._hoverRow];
            return {
                voxel: tip.match(/Voxel\s+\[(\d+), (\d+), (\d+)\]/)?.slice(1).map(Number),
                lon: parseFloat(tip.match(/Lon\s+(-?[\d.]+)/)?.[1]),
                lat: parseFloat(tip.match(/Lat\s+(-?[\d.]+)/)?.[1]),
                row: row ? { id: row.id, lon: row.lon, lat: row.lat } : null,
            };
        });
    };
    const before = await hoverRead();
    // Value, descending
    await page.evaluate(() => {
        APP.rawDataPanel._toggleSort('value');
        APP.rawDataPanel._toggleSort('value');
    });
    const sorted = await hoverRead();
    await page.evaluate(() => projectManager.removeDataset(window.__rowDs.id));
    expect(before.lon).toBeCloseTo(12.5, 4);
    expect(before.lat).toBeCloseTo(40.5, 4);
    for (const r of [before, sorted]) {
        const [ix, iy, iz] = r.voxel;
        expect(r.row?.id).toBe(iz * 4 + iy * 2 + ix);
        expect(r.row.lon).toBeCloseTo(r.lon, 4);
        expect(r.row.lat).toBeCloseTo(r.lat, 4);
    }
});
