/**
 * Test: IHO S-102 / S-104 spherical projection.
 *
 * Verifies that S-102 bathymetry (a 2-D field layer) and S-104 water level
 * surfaces render on both the planar and spherical projections — mesh twin
 * visibility swaps with projection mode, and the Projection dropdown offers
 * Spherical once the dataset is active.
 *
 * Runs as a serial describe with a single worker. The full-autoload
 * fixture + IHO auto-load already saturates CPU/GPU on one workeronly;
 * parallelising wedges Chromium heavily enough to blow the 60 s timeout
 * on unrelated tests.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';
import { getProjectionOptions } from '../helpers/app-helpers.mjs';
import { filterKnownErrors } from '../helpers/known-errors.mjs';

/** Activate a dataset and reveal it in the Outliner (IHO S-100 starts hidden). */
async function activateAndShow(page, group) {
    await page.evaluate((group) => {
        // The 2-D field of the IHO group
        const id = projectManager.getAllDatasets().find((d) => d.dataMetadata?.group === group)?.id;
        if (!id) return;
        projectManager.setActiveDataset(id);
        const ds = projectManager.getDataset(id);
        if (ds) ds.setVisible(true);
    }, group);
    await page.waitForTimeout(400);
}

/** Visibility of the S-102 layer's planar plane and globe segment. */
async function s102State(page) {
    return page.evaluate(() => {
        const ds = projectManager.getAllDatasets().find((d) => d.dataMetadata?.group === 'IHO S-102');
        const surface = APP.layers.get(ds?.id)?.tiles[0]?.surface;
        return { planar: surface?.planar.visible, sphere: surface?.sphere.visible, mode: APP.currentProjection };
    });
}

/** S-104 grids drawn now (one per area at the timeline's time), per projection. */
async function s104State(page) {
    return page.evaluate(() => {
        const ds = projectManager.getAllDatasets().find((d) => d.dataMetadata?.group === 'IHO S-104');
        const tiles = APP.layers.get(ds?.id)?.tiles || [];
        const areas = new Set(tiles.map((t) => JSON.stringify(t.bounds)));
        return {
            areas: areas.size,
            planar: tiles.filter((t) => t.surface.planar.visible).length,
            sphere: tiles.filter((t) => t.surface.sphere.visible).length,
        };
    });
}

/** Fire a real change event on the Projection dropdown so the onChange runs. */
async function setProjection(page, mode) {
    await page.evaluate((m) => {
        const label = m === 'planar' ? 'Planar' : 'Spherical';
        const ctrl = APP.controlPanel.controls.get('Projection');
        if (ctrl?.element) {
            ctrl.element.value = label;
            ctrl.element.dispatchEvent(new Event('change', { bubbles: true }));
        }
    }, mode);
    await page.waitForTimeout(400);
}

test.describe.serial('IHO S-102 / S-104 — spherical projection', () => {
    // The fixture + IHO auto-load (121 S-111 + S-102 + S-104) can exceed 60 s
    // under worker contention. Give the describe a generous budget so the
    // beforeEach IHO-ID wait + the test body fit comfortably.
    test.setTimeout(180000);

    test.beforeEach(async ({ prismPage: page }) => {
        await page.waitForFunction(
            () =>
                ['IHO S-102', 'IHO S-104'].every((group) =>
                    projectManager.getAllDatasets().some((d) => d.dataMetadata?.group === group)
                ),
            null,
            { timeout: 90000 }
        );
    });

    test('S-102: aptitudes + sphere mesh + vertex radii', async ({ prismPage: page }) => {
        await activateAndShow(page, 'IHO S-102');

        const options = await getProjectionOptions(page);
        expect(options).toEqual(expect.arrayContaining(['Planar', 'Spherical']));

        const mesh = await page.evaluate(() => {
            const ds = projectManager.getAllDatasets().find((d) => d.dataMetadata?.group === 'IHO S-102');
            const sphere = APP.layers.get(ds?.id)?.tiles[0]?.surface.sphere;
            if (!sphere || sphere.isMesh !== true) return { ok: false };
            const pos = sphere.geometry.attributes.position;
            const samples = [0, 100, 1000, pos.count - 1];
            const dists = samples.map((i) => {
                const x = pos.getX(i),
                    y = pos.getY(i),
                    z = pos.getZ(i);
                return Math.sqrt(x * x + y * y + z * z);
            });
            return { ok: true, dists };
        });
        expect(mesh.ok).toBe(true);
        for (const d of mesh.dists) {
            expect(d).toBeGreaterThan(1.0);
            expect(d).toBeLessThan(1.01);
        }
    });

    test('S-104: aptitudes + every layer has a sphere mesh', async ({ prismPage: page }) => {
        await activateAndShow(page, 'IHO S-104');

        const options = await getProjectionOptions(page);
        expect(options).toEqual(expect.arrayContaining(['Planar', 'Spherical']));

        const allHaveSphere = await page.evaluate(() => {
            const ds = projectManager.getAllDatasets().find((d) => d.dataMetadata?.group === 'IHO S-104');
            const tiles = APP.layers.get(ds?.id)?.tiles || [];
            return tiles.length > 0 && tiles.every((t) => t.surface.sphere?.isMesh);
        });
        expect(allHaveSphere).toBe(true);
    });

    test('S-102: switching projections swaps planar/sphere visibility', async ({ prismPage: page }) => {
        await activateAndShow(page, 'IHO S-102');

        const planarState = await s102State(page);
        expect(planarState.mode).toBe('planar');
        expect(planarState.planar).toBe(true);
        expect(planarState.sphere).toBe(false);

        await setProjection(page, 'spherical');
        const sphericalState = await s102State(page);
        expect(sphericalState.mode).toBe('spherical');
        expect(sphericalState.planar).toBe(false);
        expect(sphericalState.sphere).toBe(true);

        await setProjection(page, 'planar');
        const backState = await s102State(page);
        expect(backState.mode).toBe('planar');
        expect(backState.planar).toBe(true);
        expect(backState.sphere).toBe(false);
    });

    test('S-104: switching projections swaps planar/sphere visibility of the grids shown', async ({
        prismPage: page,
    }) => {
        await activateAndShow(page, 'IHO S-104');

        const planarState = await s104State(page);
        expect(planarState.areas).toBe(3);
        expect(planarState).toMatchObject({ planar: 3, sphere: 0 });

        await setProjection(page, 'spherical');
        expect(await s104State(page)).toMatchObject({ planar: 0, sphere: 3 });

        await setProjection(page, 'planar');
        expect(await s104State(page)).toMatchObject({ planar: 3, sphere: 0 });
    });

    test('no console errors through a full projection cycle with S-102 + S-104 visible', async ({
        prismPage: page,
    }) => {
        const errorsBefore = page._prismConsoleErrors.length;

        await activateAndShow(page, 'IHO S-102');
        await activateAndShow(page, 'IHO S-104');
        await setProjection(page, 'spherical');
        await setProjection(page, 'planar');
        await setProjection(page, 'spherical');
        await page.waitForTimeout(300);

        const newErrors = filterKnownErrors(page._prismConsoleErrors.slice(errorsBefore));
        expect(newErrors).toHaveLength(0);
    });

    test('a removed S-102 stays hidden across projection switches', async ({ prismPage: page }) => {
        await activateAndShow(page, 'IHO S-102');
        page.once('dialog', (dialog) => dialog.accept()); // Outliner's remove confirm()
        const id = await page.evaluate(() => {
            const ds = projectManager.getAllDatasets().find((d) => d.dataMetadata?.group === 'IHO S-102');
            APP.outlinerPanel._removeDataset(ds.id);
            projectManager.setActiveDataset(projectManager.volumeDatasetId);
            return ds.id;
        });
        await setProjection(page, 'spherical');
        await setProjection(page, 'planar');
        const state = await page.evaluate(
            (id) => ({
                removed: !projectManager.getDataset(id),
                layer: APP.layers.has(id),
                fieldMeshes: APP.scene.getObjectByName(`field-layer:${id}`) !== undefined,
            }),
            id
        );
        expect(state).toEqual({ removed: true, layer: false, fieldMeshes: false });
    });
});
