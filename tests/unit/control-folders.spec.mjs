/**
 * The Visualization Controls panel's own folders (src/app/ControlFolders.js,
 * step 5 piece 2): the app shows every folder, a spin-off the ones its
 * author kept, the dataset zone after View and Projection, Data Info last; a
 * spin-off's left-out controls go by dataset, a group leaving out what any
 * of its datasets does; the orbit modes swap the stock and Prism orbits.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { importsFor } from '../../tools/import-map.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__control-folders-harness.html`;
const IMPORTS = importsFor('../../');

test.beforeEach(async ({ page }) => {
    await page.route(HARNESS_URL, (route) =>
        route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html><meta charset="utf-8"><script type="importmap">${JSON.stringify({ imports: IMPORTS })}</script>`,
        })
    );
    await page.goto(HARNESS_URL);
});

test('the app shows every folder; a spin-off the ones its author kept', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const { foldersOf } = await import('../../src/app/ControlFolders.js');
        const camera = { position: [1, 2, 3], target: [0, 0, 0], up: [0, 1, 0] };
        return {
            app: foldersOf({ bundles: ['gebco'], spinoff: null }),
            none: foldersOf(undefined),
            kept: foldersOf({ view: { camera, currentProjection: 'planar' }, spinoff: { sections: {} } }),
            noCamera: foldersOf({
                view: { currentProjection: 'spherical' },
                spinoff: { sections: { globalSettings: true } },
            }),
            noProjection: foldersOf({ view: { camera }, spinoff: {} }),
            noGlobal: foldersOf({
                view: { camera, currentProjection: 'planar' },
                spinoff: { sections: { globalSettings: false } },
            }),
        };
    });
    const all = { view: true, projection: true, clipping: true, lasso: true, dataInfo: true };
    const spinoff = { lasso: false, dataInfo: false };
    expect(r.app).toEqual(all);
    expect(r.none).toEqual(all);
    expect(r.kept).toEqual({ view: true, projection: true, clipping: true, ...spinoff });
    expect(r.noCamera).toEqual({ view: false, projection: true, clipping: true, ...spinoff });
    expect(r.noProjection).toEqual({ view: true, projection: false, clipping: true, ...spinoff });
    expect(r.noGlobal).toEqual({ view: false, projection: false, clipping: false, ...spinoff });
});

test('the panel holds the folders kept, the dataset zone after View and Projection, Data Info last', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const THREE = await import('three');
        const { createControlFolders } = await import('../../src/app/ControlFolders.js');
        const { projectManager } = await import('../../src/project/ProjectManager.js');
        const build = (manifest) => {
            const app = {
                manifest,
                projectManager,
                camera: new THREE.PerspectiveCamera(),
                renderer: { domElement: document.createElement('canvas') },
                controls: { target: new THREE.Vector3(), update() {}, dispose() {} },
                clippingManager: { createFolder: (panel) => panel.addFolder('Geographic Clipping') },
                // Its layers as the app's (a LayerList: iterable): Data Centre, the start's orbit, reads them
                layers: { setProjection() {}, *[Symbol.iterator]() {} },
                currentProjection: 'planar',
            };
            const panel = createControlFolders(app, { motion: { switchView() {}, setOrthographic() {} } });
            const order = [...panel.contentElement.children].map((el) =>
                el === panel.datasetContentElement
                    ? '(dataset)'
                    : el.querySelector('.prism-folder-title')?.textContent.trim()
            );
            panel.dispose();
            return {
                order,
                panel: app.controlPanel === panel,
                factory: app.controlFactory?.panel === panel,
                setProjection: typeof app.setProjection,
                dataInfo: !!app._dataInfoFolder,
            };
        };
        const camera = { position: [1, 2, 3], target: [0, 0, 0], up: [0, 1, 0] };
        return {
            app: build({ bundles: [] }),
            spinoff: build({ view: { camera, currentProjection: 'planar' }, spinoff: { sections: {} } }),
            noProjection: build({ view: { camera }, spinoff: {} }),
            noGlobal: build({ view: {}, spinoff: { sections: { globalSettings: false } } }),
        };
    });
    const made = { panel: true, factory: true, setProjection: 'function' };
    expect(r.app).toEqual({
        order: ['View', 'Projection', '(dataset)', 'Geographic Clipping', 'Lasso Tool', 'Data Info'],
        ...made,
        dataInfo: true,
    });
    expect(r.spinoff).toEqual({
        order: ['View', 'Projection', '(dataset)', 'Geographic Clipping'],
        ...made,
        dataInfo: false,
    });
    expect(r.noProjection.order).toEqual(['View', '(dataset)', 'Geographic Clipping']);
    // The projection switch is there even without its folder (a saved view uses it)
    expect(r.noGlobal).toEqual({ order: ['(dataset)'], ...made, dataInfo: false });
});

test("left-out controls go by dataset, a group's by any child; clipping rows hide and come back", async ({ page }) => {
    const r = await page.evaluate(async () => {
        const { controlExclusions } = await import('../../src/app/ControlFolders.js');
        const { ControlPanel } = await import('../../src/ui/components/ControlPanel.js');
        const { CLIP_CONTROL_LABELS } = await import('../../src/app/ClippingManager.js');
        const schema = [
            { id: 'opacity', group: 'Rendering' },
            { id: 'shading_model', group: 'Rendering' },
            { id: 'exaggeration_surface', group: 'Elevation' },
            { id: 'color_ramp', group: 'Appearance' },
        ];
        const ids = (list) => list.map((c) => c.id);
        const [a, b, c] = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
        const ex = controlExclusions({
            spinoff: {
                exclusions: {
                    a: { groups: ['Elevation'], controls: ['opacity'], clip: ['top'] },
                    b: { groups: ['Geographic Clipping'], controls: ['color_ramp'], clip: [] },
                },
            },
        });
        // The clipping folder's six rows
        const panel = new ControlPanel();
        const folder = panel.addFolder('Geographic Clipping');
        for (const label of Object.values(CLIP_CONTROL_LABELS)) folder.addSlider(label, 0, 1, 0.1, 0, () => {});
        panel.mount(document.body);
        const rowOf = (label) => panel.controls.get(label).element.closest('.prism-control-row');
        const shown = () =>
            Object.fromEntries(
                Object.entries(CLIP_CONTROL_LABELS).map(([dir, label]) => [dir, rowOf(label).style.display !== 'none'])
            );
        const state = () => ({ folder: folder.element.style.display !== 'none', rows: shown() });

        ex.clipping(panel, [a]);
        const forA = state();
        ex.clipping(panel, [c]);
        const forC = state();
        ex.clipping(panel, [a, b]);
        const forGroup = state();
        // Without any left out, nothing is touched
        folder.element.style.display = '';
        for (const label of Object.values(CLIP_CONTROL_LABELS)) rowOf(label).style.display = '';
        rowOf(CLIP_CONTROL_LABELS.west).style.display = 'none';
        controlExclusions({ spinoff: {} }).clipping(panel, [a]);
        controlExclusions({ bundles: ['gebco'] }).clipping(panel, [a]);
        const untouched = state();
        return {
            a: ids(ex.schema(schema, [a])),
            b: ids(ex.schema(schema, [b])),
            c: ids(ex.schema(schema, [c])),
            group: ids(ex.schema(schema, [a, b])),
            same: [controlExclusions({ spinoff: {} }), controlExclusions(undefined)].map(
                (none) => none.schema(schema, [a]) === schema
            ),
            forA,
            forC,
            forGroup,
            untouched,
        };
    });
    expect(r.a).toEqual(['shading_model', 'color_ramp']);
    expect(r.b).toEqual(['opacity', 'shading_model', 'exaggeration_surface']);
    expect(r.c).toEqual(['opacity', 'shading_model', 'exaggeration_surface', 'color_ramp']);
    expect(r.group).toEqual(['shading_model']);
    expect(r.same).toEqual([true, true]);
    const all = { west: true, east: true, south: true, north: true, top: true, bottom: true };
    expect(r.forA).toEqual({ folder: true, rows: { ...all, top: false } });
    expect(r.forC).toEqual({ folder: true, rows: all });
    expect(r.forGroup).toEqual({ folder: false, rows: { ...all, top: false } });
    expect(r.untouched).toEqual({ folder: true, rows: { ...all, west: false } });
});

test("orbit modes: Standard is the stock orbit, the others Prism's with the page pivot", async ({ page }) => {
    const r = await page.evaluate(async () => {
        const THREE = await import('three');
        const { OrbitControls } = await import('three/addons/controls/OrbitControls.js');
        const { PrismOrbitControls } = await import('../../src/app/PrismOrbitControls.js');
        const { ORBIT_MODES, setOrbitMode } = await import('../../src/app/ControlFolders.js');
        const canvas = document.createElement('canvas');
        document.body.appendChild(canvas);
        const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
        camera.position.set(0, 0, 10);
        const app = { camera, renderer: { domElement: canvas }, controls: new PrismOrbitControls(camera, canvas) };
        app.controls.target.set(1, 2, 3);
        app.controls.enableDamping = true;
        app.controls.dampingFactor = 0.2;
        // Data Centre's pivot and kept views (DataCentre.js): told whether the mode is theirs
        const told = [];
        app.dataCentre = { setActive: (on) => told.push(on) };
        const pivot = { pivotOnGroundPlane: true, getRaycastTargets: () => [], findPivot: () => null };
        const state = (c) => ({
            kind: c.constructor === OrbitControls ? 'stock' : c instanceof PrismOrbitControls ? 'prism' : '?',
            focus: c.focusMode ?? null,
            target: c.target.toArray(),
            damping: [c.enableDamping, c.dampingFactor],
            pivot:
                c.pivotOnGroundPlane === true &&
                c.getRaycastTargets === pivot.getRaycastTargets &&
                c.findPivot === pivot.findPivot,
        });
        // The page's first Prism orbit (SceneFactory's) keeps itself and takes the pivot (the View folder's start)
        const first = app.controls;
        setOrbitMode(app, 'Auto-Center', pivot);
        const start = { ...state(app.controls), same: app.controls === first };
        setOrbitMode(app, 'Standard', pivot);
        const standard = { ...state(app.controls), panning: app.controls.screenSpacePanning };
        setOrbitMode(app, 'Horizontal', pivot);
        const horizontal = state(app.controls);
        const prism = app.controls;
        setOrbitMode(app, 'Free', pivot);
        const free = { ...state(app.controls), same: app.controls === prism };
        // Data Centre (Kaveh 2026-11-27): Prism's orbit about the pivot DataCentre.js keeps
        setOrbitMode(app, 'Data Centre', pivot);
        const dataCentre = { ...state(app.controls), same: app.controls === prism };
        setOrbitMode(app, 'Standard', pivot);
        setOrbitMode(app, 'Data Centre', pivot);
        const fresh = state(app.controls);
        // Without a pivot: Prism's own defaults
        setOrbitMode(app, 'Standard');
        setOrbitMode(app, 'Auto-Center');
        const bare = { ...state(app.controls), finder: app.controls.findPivot };
        return { ORBIT_MODES, start, standard, horizontal, free, dataCentre, fresh, bare, told };
    });
    const kept = { target: [1, 2, 3], damping: [true, 0.2] };
    expect(r.ORBIT_MODES).toEqual(['Standard', 'Auto-Center', 'Horizontal', 'Free', 'Data Centre']);
    expect(r.start).toEqual({ kind: 'prism', focus: 'auto-center', ...kept, pivot: true, same: true });
    expect(r.standard).toEqual({ kind: 'stock', focus: null, ...kept, pivot: false, panning: true });
    expect(r.horizontal).toEqual({ kind: 'prism', focus: 'auto-center-xz', ...kept, pivot: true });
    expect(r.free).toEqual({ kind: 'prism', focus: 'free', ...kept, pivot: true, same: true });
    expect(r.dataCentre).toEqual({ kind: 'prism', focus: 'data-centre', ...kept, pivot: true, same: true });
    expect(r.fresh).toEqual({ kind: 'prism', focus: 'data-centre', ...kept, pivot: true });
    expect(r.bare).toEqual({ kind: 'prism', focus: 'auto-center', ...kept, pivot: false, finder: null });
    // On in Data Centre alone, each mode telling it
    expect(r.told).toEqual([false, false, false, false, true, false, true, false, false]);
});
