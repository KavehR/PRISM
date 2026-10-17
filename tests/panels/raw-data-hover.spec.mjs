/**
 * P4-15b: the item under the pointer lights its Raw Data row — a vector
 * feature and a track fix, as voxels and DEM cells do. The winning hover
 * layer reports {datasetId, key} through the host service `hovered`; the
 * table finds the row by its key, after a column sort too, and the row goes
 * dark once the pointer leaves the item.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { TRACK_DATASETS } from '../helpers/track-fixtures.mjs';

test.setTimeout(120000);

test.beforeEach(async ({ page }) => {
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
        () => typeof APP !== 'undefined' && !!APP.tooltipDispatcher && !!APP.rawDataPanel && !!APP.terrainDem?.(),
        null,
        { timeout: 60000 }
    );
});

/** Three faults, one above the other: the hover aims at the middle one. */
const FAULTS = {
    name: 'Row faults',
    dataSpec: 'vector-features',
    localData: {
        geomType: 'LineString',
        features: ['south fault', 'middle fault', 'north fault'].map((kind, i) => ({
            type: 'Feature',
            properties: { kind },
            geometry: {
                type: 'LineString',
                coordinates: [
                    [10, 28 + 1.5 * i],
                    [14, 28 + 1.5 * i],
                ],
            },
        })),
    },
};

/** A mousemove on the 3-D view itself (the Raw Data panel may float over that point). */
function move(page, at) {
    return page.evaluate(
        ({ x, y }) =>
            APP.renderer.domElement.dispatchEvent(new MouseEvent('mousemove', { clientX: x, clientY: y, bubbles: true })),
        at
    );
}

/** Hover a point (after the dispatcher's 50 ms throttle); the tooltip and the lit row. */
async function hoverRow(page, at, title) {
    await page.waitForTimeout(120);
    await move(page, at);
    await expect(page.locator('#prism-tooltip')).toContainText(title, { timeout: 10000 });
    return page.evaluate(() => {
        const p = APP.rawDataPanel;
        const row = p._rows[p._hoverRow];
        return { tip: document.getElementById('prism-tooltip').innerText, index: p._hoverRow, row: row ?? null };
    });
}

/** Away from every item: the tooltip hides and no row stays lit. */
async function leave(page, at) {
    await page.waitForTimeout(120);
    await move(page, at);
    await expect(page.locator('#prism-tooltip')).toBeHidden({ timeout: 10000 });
    return page.evaluate(() => APP.rawDataPanel._hoverRow);
}

test('a hovered vector feature lights its Raw Data row, after a sort too', async ({ page }) => {
    const at = await page.evaluate(async (faults) => {
        const { Dataset } = await import('./src/project/Dataset.js');
        const THREE = await import('three');
        const ds = new Dataset(structuredClone(faults));
        const layer = APP.layers.create(ds);
        projectManager.addDataset(ds);
        await layer.ready;
        projectManager.setActiveDataset(ds.id);
        APP.rawDataPanel.show();
        APP.navigationHelpers.navigateToGeoBounds(8, 16, 26, 33);
        await new Promise((resolve) => setTimeout(resolve, 1500));
        // The middle of the middle fault's segment
        const mesh = layer.renderer.layers.get(ds.name).meshLines;
        mesh.updateMatrixWorld(true);
        const seg = mesh.userData.featureIndices.indexOf(1);
        const g = mesh.geometry.attributes;
        const [s, e, i, j] = mesh.isLineSegments2
            ? [g.instanceStart, g.instanceEnd, seg, seg]
            : [g.position, g.position, 2 * seg, 2 * seg + 1];
        const p = new THREE.Vector3(s.getX(i) + e.getX(j), s.getY(i) + e.getY(j), s.getZ(i) + e.getZ(j));
        p.multiplyScalar(0.5).applyMatrix4(mesh.matrixWorld).project(APP.camera);
        const rect = APP.renderer.domElement.getBoundingClientRect();
        return { x: rect.left + ((p.x + 1) / 2) * rect.width, y: rect.top + ((1 - p.y) / 2) * rect.height };
    }, FAULTS);

    const before = await hoverRow(page, at, 'Row faults');
    // Kind, descending: the middle fault's row moves
    await page.evaluate(() => {
        APP.rawDataPanel._toggleSort('prop_kind');
        APP.rawDataPanel._toggleSort('prop_kind');
    });
    const sorted = await hoverRow(page, at, 'Row faults');
    const away = await leave(page, { x: at.x, y: at.y - 400 });

    for (const r of [before, sorted]) {
        expect(r.tip).toContain('middle fault');
        expect(r.row?.prop_kind).toBe('middle fault');
    }
    // South, middle, north; then descending: south, north, middle
    expect(before.index).toBe(1);
    expect(sorted.index).toBe(2);
    expect(away).toBe(-1);
});

test('a hovered track fix lights its Raw Data row, after a sort too', async ({ page }) => {
    const at = await page.evaluate(async (options) => {
        const { Dataset } = await import('./src/project/Dataset.js');
        const THREE = await import('three');
        const ds = new Dataset(structuredClone(options));
        const layer = APP.layers.create(ds);
        projectManager.addDataset(ds);
        await layer.ready;
        projectManager.setActiveDataset(ds.id);
        APP.rawDataPanel.show();
        APP.navigationHelpers.navigateToGeoBounds(18, 32, 38, 48);
        await new Promise((resolve) => setTimeout(resolve, 1500));
        // Every fix drawn; individual A's middle fix
        layer.setProgress(1);
        const tr = layer.renderer;
        const key = Object.keys(tr.dataLoader.dataByIndividual).find((k) => k.endsWith('_A'));
        const dots = tr.positionDots[key].points;
        dots.updateMatrixWorld(true);
        const pos = dots.geometry.attributes.position;
        const p = new THREE.Vector3(pos.getX(1), pos.getY(1), pos.getZ(1));
        p.applyMatrix4(dots.matrixWorld).project(APP.camera);
        const rect = APP.renderer.domElement.getBoundingClientRect();
        const rec = tr.dataLoader.dataByIndividual[key].records[1];
        return {
            x: rect.left + ((p.x + 1) / 2) * rect.width,
            y: rect.top + ((1 - p.y) / 2) * rect.height,
            key: `${key}:1`,
            lat: rec.lat,
            lon: rec.lon,
            shown: dots.visible && dots.geometry.drawRange.count === 3,
        };
    }, TRACK_DATASETS.tracks.b);
    expect(at.shown).toBe(true);

    const before = await hoverRow(page, at, 'Lat');
    // Latitude, descending: the fix's row moves
    await page.evaluate(() => {
        APP.rawDataPanel._toggleSort('lat');
        APP.rawDataPanel._toggleSort('lat');
    });
    const sorted = await hoverRow(page, at, 'Lat');
    const away = await leave(page, { x: at.x, y: at.y - 400 });

    for (const r of [before, sorted]) {
        expect(r.row?._key).toBe(at.key);
        expect(r.row.lat).toBeCloseTo(at.lat, 3);
        expect(r.row.lon).toBeCloseTo(at.lon, 3);
        expect(parseFloat(r.tip.match(/Lat:\s*(-?[\d.]+)/)?.[1])).toBeCloseTo(at.lat, 3);
    }
    expect(sorted.index).not.toBe(before.index);
    expect(away).toBe(-1);
});
