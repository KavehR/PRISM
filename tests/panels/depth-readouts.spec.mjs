/**
 * F18 regression: the volume readouts show the depth of the layer under the
 * cursor. UU-P07's texture is in level space (like the depth ruler and the
 * earthquake dots), so mid-volume is the 627.5 km layer; the old readouts
 * computed -5 + w x 2815.5 (wrong sign at the top, ~1,400 km mid-volume).
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

// The full autoload (and the splash the hover test waits for) can take
// over a minute under parallel workers.
test.describe.configure({ timeout: 180000 });

async function activateUUP07(page) {
    await page.evaluate(() => projectManager.setActiveDataset(projectManager.volumeDatasetId));
    await page.waitForFunction(() => APP.volumeRenderer?._activeDatasetId === projectManager.volumeDatasetId);
}

test('Sting label depth follows the volume levels (planar and spherical)', async ({ prismPage: page }) => {
    await activateUUP07(page);
    const r = await page.evaluate(async () => {
        const THREE = await import('three');
        const { INNER_RADIUS } = await import('./src/utils/CoordinateTransforms.js');
        const panel = APP.dataAnalysisPanel;
        const mesh = APP.volumeRenderer.meshPlanar;
        mesh.updateWorldMatrix(true, false);
        const planar = (w) => panel._posToGeo(new THREE.Vector3(0, 0, w - 0.5).applyMatrix4(mesh.matrixWorld)).depthKm;
        const sphere = (w) => panel._posToGeo(new THREE.Vector3(0, 0, 1 - w * (1 - INNER_RADIUS))).depthKm;
        const out = { planar: [planar(0), planar(0.5), planar(1)] };
        const prev = APP.currentProjection;
        APP.currentProjection = 'spherical';
        out.spherical = [sphere(0), sphere(0.5), sphere(1)];
        APP.currentProjection = prev;
        return out;
    });
    for (const depths of [r.planar, r.spherical]) {
        expect(depths[0]).toBeCloseTo(5, 6);
        expect(depths[1]).toBeCloseTo(627.5, 6);
        expect(depths[2]).toBeCloseTo(2815.5, 6);
    }
});

test('hover status bar and voxel tooltip show the hovered layer depth', async ({ prismPage: page }) => {
    await page.waitForFunction(() => !document.querySelector('.prism-splash'), null, { timeout: 120000 });
    await activateUUP07(page);
    // Side view at mid-depth: look along -x at the volume's +x face centre,
    // so the hover enters the volume around w = 0.5.
    const pt = await page.evaluate(async () => {
        const THREE = await import('three');
        APP.showDataDetails = true;
        APP.rangeMin = 0;
        APP.rangeMax = 1;
        document.activeElement?.blur();
        const mesh = APP.volumeRenderer.meshPlanar;
        mesh.updateWorldMatrix(true, false);
        const face = new THREE.Vector3(0.5, 0, 0).applyMatrix4(mesh.matrixWorld);
        APP.controls.target.copy(face);
        APP.camera.position.set(face.x + 3, face.y, face.z);
        APP.camera.lookAt(face);
        APP.controls.update();
        APP.camera.updateMatrixWorld();
        const ndc = face.clone().project(APP.camera);
        const rect = APP.renderer.domElement.getBoundingClientRect();
        const p = { x: rect.left + ((ndc.x + 1) / 2) * rect.width, y: rect.top + ((1 - ndc.y) / 2) * rect.height };
        return { ...p, onCanvas: document.elementFromPoint(p.x, p.y) === APP.renderer.domElement };
    });
    expect(pt.onCanvas).toBe(true);
    await page.mouse.move(pt.x - 2, pt.y - 2);
    await page.mouse.move(pt.x, pt.y);
    await expect(page.locator('#status-depth')).not.toHaveText('--', { timeout: 10000 });
    const r = await page.evaluate(async () => {
        const { volumeDepthKm } = await import('./src/utils/depthMapping.js');
        const tip = document.getElementById('prism-tooltip').innerText;
        const w = parseFloat(tip.match(/UVW\s+[\d.-]+,\s*[\d.-]+,\s*([\d.-]+)/)[1]);
        const ds = projectManager.getDataset(APP.volumeRenderer._activeDatasetId);
        return {
            w,
            status: parseFloat(document.getElementById('status-depth').textContent),
            tooltip: parseFloat(tip.match(/Depth\s+(-?[\d.]+)\s*km/)[1]),
            expected: volumeDepthKm(ds, w),
        };
    });
    expect(r.w).toBeGreaterThan(0.45);
    expect(r.w).toBeLessThan(0.55);
    expect(Math.abs(r.status - r.expected)).toBeLessThan(1);
    expect(r.tooltip).toBe(r.status);
});
