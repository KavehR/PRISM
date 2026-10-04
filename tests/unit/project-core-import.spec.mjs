/**
 * F01 regression: the project core (ProjectManager + Dataset) must load in a
 * page whose import map maps only `three`, like generated spin-offs. The ZIP
 * helpers (bare 'fflate') are imported on demand by save/load/merge only.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__importmap-harness.html`;
const THREE = '../../libs/three.js-master/build/three.module.min.js';
const FFLATE = '../../node_modules/fflate/esm/browser.js';

/** Serve a blank page carrying the given import map (relative to tests/unit/). */
async function openHarness(page, imports) {
    await page.route(HARNESS_URL, (route) =>
        route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html><meta charset="utf-8"><script type="importmap">${JSON.stringify({ imports })}</script>`,
        })
    );
    await page.goto(HARNESS_URL);
}

test.describe('Project core imports (F01)', () => {
    test('ProjectManager loads with an import map that maps only three', async ({ page }) => {
        await openHarness(page, { three: THREE });
        const result = await page.evaluate(async () => {
            try {
                const { projectManager } = await import('../../src/project/ProjectManager.js');
                const { Dataset, DataSpec } = await import('../../src/project/Dataset.js');
                const ds = new Dataset({ name: 'probe', dataSpec: DataSpec.VOLUMETRIC_3D });
                projectManager.addDataset(ds);
                return { ok: true, count: projectManager.getDatasetCount() };
            } catch (e) {
                return { ok: false, error: String(e) };
            }
        });
        expect(result).toEqual({ ok: true, count: 1 });
    });

    test('load and merge still read .prism ZIPs when fflate is mapped', async ({ page }) => {
        await openHarness(page, { three: THREE, fflate: FFLATE });
        const result = await page.evaluate(async () => {
            const { projectManager, PROJECT_FORMAT_V2 } = await import('../../src/project/ProjectManager.js');
            const { createZip } = await import('../../src/project/ZipContainer.js');
            const zip = createZip({ format: PROJECT_FORMAT_V2, metadata: { name: 'zip-rt' }, datasets: [] });
            const file = new File([zip], 'zip-rt.prism');
            const manifest = await projectManager.loadProject(file);
            const { merged } = await projectManager.mergeProject(file);
            return { name: manifest.metadata.name, merged };
        });
        expect(result).toEqual({ name: 'zip-rt', merged: 0 });
    });
});
