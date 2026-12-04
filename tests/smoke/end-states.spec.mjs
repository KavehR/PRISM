/**
 * Where each boot and each example ends (H14): the view (camera, viewport
 * cells, exaggeration, projection), the selection and the project name, as
 * the app ended before views and selections moved into the boot and example
 * manifests; with two fixes: the layers draw the cells of the view (the
 * MEDSEA framing set the cells alone) and no load leaves the shared clipping
 * box set (UU-P07's clipped its first view). Examples run after a minimal
 * boot.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const WORLD = [0, 0, 720, 360];
const START = { position: [2, 1.5, 2], target: [0, 0, 0] };
const MASCLE = { cells: [323, 32, 146, 146], position: [1.731206, 1.298404, 1.731206], target: [0, 0, 0] };
const UU = 'UU-P07 - Mantle Temperature Anomalies';
const UNTITLED = 'Untitled Project';

/** Scenario → its end: selected dataset, project name, viewport cells [x, y, w, h], camera, exaggeration. */
const END = {
    'boot:full': { selected: 'GEBCO_2026', project: 'UU-P07 Sample', ...MASCLE, exag: [40, 40] },
    'boot:minimal': { selected: 'GEBCO_2026', project: UNTITLED, cells: WORLD, ...START, exag: [40, 40] },
    'all-datasets': { selected: UU, project: 'UU-P07 Sample', cells: [347, 56, 98, 98], ...START, exag: [40, 40] },
    'ciesm-c1': { selected: 'Coastlines', project: UNTITLED, ...MASCLE, exag: [40, 40] },
    'ciesm-hms': { selected: 'GEBCO_2026', project: UNTITLED, cells: WORLD, ...START, exag: [40, 40] },
    'earthquakes-uup07': {
        selected: UU,
        project: 'UU-P07 Sample',
        cells: [373, 89, 32, 32],
        position: [1.396513, -0.442576, 2.017101],
        target: [0.653839, -0.376792, 0.993892],
        exag: [103, 7],
    },
    'iho-s111': { selected: 'S-111 Surface Currents', project: UNTITLED, cells: WORLD, ...START, exag: [40, 40] },
    // As Kaveh saved it (File > Save, Example)
    'jellywatch-simulation': {
        selected: 'Pelagia noctiluca, summer 2013 (source zones)',
        project: UNTITLED,
        cells: [344, 57, 94, 95],
        position: [0.0017175663210349883, 1.0152443472492474, 0.4113790472815619],
        target: [0, 0, 0],
        exag: [40, 40],
    },
    'malo-gsa': { selected: 'Coastlines', project: UNTITLED, cells: WORLD, ...START, exag: [40, 40] },
    'med-showcase': {
        selected: 'MEDSEA Daily Salinity (2024-2025)',
        project: 'UU-P07 Sample',
        // The grid on its true 0.5° edges (Kaveh 2026-11-14, "Strike the frame"): from its recipe's 68°N exactly
        cells: [333, 44, 120, 120],
        ...START,
        exag: [40, 40],
    },
    'medsea-salinity': {
        selected: 'MEDSEA Daily Salinity (2024-2025)',
        project: UNTITLED,
        cells: [347, 87, 86, 33],
        ...START,
        exag: [40, 40],
    },
    'medsea-temperature': {
        selected: 'MEDSEA Daily Temperature (2024-2025)',
        project: UNTITLED,
        cells: [347, 87, 86, 33],
        ...START,
        exag: [40, 40],
    },
    'tropical-signals-moschella': {
        selected: 'Coastlines',
        project: UNTITLED,
        cells: [347, 56, 98, 98],
        ...START,
        exag: [40, 40],
    },
    'tsunami-world': { selected: 'Coastlines', project: UNTITLED, cells: WORLD, ...START, exag: [40, 40] },
    // Examples > C3 (Kaveh 2026-12-03): its saved range −7°…37° × 29°…47° on the grid's true 0.5° cells
    'marine-litter': {
        selected: 'Floating litter, 2025',
        project: UNTITLED,
        cells: [346, 86, 89, 37],
        position: [0, 1.32, 0.52],
        target: [0, 0, 0.04],
        exag: [40, 40],
    },
    'geotraces-ga04n': {
        selected: 'Station 01 · 64PE370',
        project: UNTITLED,
        // Its saved range −16°…42° × 30°…47° on the grid's true 0.5° cells
        cells: [328, 86, 117, 35],
        position: [0, 0.9, 1.3],
        target: [0, -0.05, 0.02],
        exag: [40, 40],
    },
};

async function boot(page, mode) {
    await page.goto(`${APP_BASE}/prism-app.html?autoload=${mode}`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
        () => typeof APP !== 'undefined' && APP.datasetEventRouter != null && !document.querySelector('.prism-splash'),
        null,
        { timeout: 240000 }
    );
}

function endState(page) {
    return page.evaluate(() => {
        const vm = APP.viewportManager;
        const sr = vm.sourceRegion;
        const cells = vm.getEffectiveLatLonRange();
        const view = vm.getSubRectDims();
        const c = APP.clipping;
        return {
            // The layers' view spans the cells (within a cell)
            viewOnCells:
                Math.max(
                    Math.abs(view.lonMin - cells.lonMin),
                    Math.abs(view.lonMax - cells.lonMax),
                    Math.abs(view.latMin - cells.latMin),
                    Math.abs(view.latMax - cells.latMax)
                ) <= 0.5,
            clip: [c.west, c.east, c.south, c.north],
            selected: projectManager.getDataset(projectManager.activeDatasetId)?.name ?? null,
            project: projectManager.metadata.name,
            cells: [sr.offsetX, sr.offsetY, sr.sizeX, sr.sizeY],
            position: APP.camera.position.toArray(),
            target: APP.controls.target.toArray(),
            exag: [APP.elevationExaggerationSurface, APP.elevationExaggerationDepth],
            projection: APP.currentProjection || 'planar',
            ortho: !!APP.isOrthographic,
        };
    });
}

for (const [scenario, end] of Object.entries(END)) {
    test(`ends where it did: ${scenario}`, async ({ page }) => {
        test.setTimeout(360000);
        if (scenario.startsWith('boot:')) {
            await boot(page, scenario.slice(5));
        } else {
            await boot(page, 'minimal');
            await page.evaluate((file) => APP.handleExampleLoad(file), `data/examples/${scenario}.prism`);
        }
        await page.waitForTimeout(1500); // Mascle's framing comes 300 ms after its view
        const { position, target, ...got } = await endState(page);
        const { position: wantPosition, target: wantTarget, ...want } = end;
        expect(got).toEqual({
            ...want,
            projection: 'planar',
            ortho: false,
            viewOnCells: true,
            clip: [-180, 180, -90, 90],
        });
        position.forEach((v, i) => expect(v, `camera position ${i}`).toBeCloseTo(wantPosition[i], 4));
        target.forEach((v, i) => expect(v, `camera target ${i}`).toBeCloseTo(wantTarget[i], 4));
    });
}
