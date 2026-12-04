/**
 * Examples > Marine Biogeochemistry (C3) > Marine Litter Drift 2025 (data/examples/marine-litter.prism; Kaveh
 * 2026-12-03, "a simulation, that would show at the end of drifting, zones were litter would have accumulated"; his
 * choices "A year at 4.2 km", "Density map building up"), its run in data/Litter (tools/litter, heavy data): it
 * opens at the year's end, its 10,000 parcels of floating litter grouped by their outlet's country, the largest
 * emitters first; the accumulation map drawn under them, the first day's litter alone at the timeline's start and
 * growing through the year, the litter of a hidden country left out; Rendering's map box hides it; hovered, its value in kg per km²;
 * a beached parcel's tooltip says so. Runs after a minimal boot.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

async function openExample(page) {
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
        () => typeof APP !== 'undefined' && APP.datasetEventRouter != null && !document.querySelector('.prism-splash'),
        null,
        { timeout: 240000 }
    );
    await page.evaluate(() => APP.handleExampleLoad('data/examples/marine-litter.prism'));
    await page.waitForFunction(
        () => {
            const ds = projectManager.getDataset(projectManager.activeDatasetId);
            const layer = ds?.dataSpec === 'particles' && APP.layers.get(ds.id);
            return !!layer?._densityMap && !!layer._run;
        },
        null,
        { timeout: 120000 }
    );
}

/** The map now: its cells shown, its mass (kg), whether its mesh shows */
function map(page) {
    return page.evaluate(() => {
        const layer = APP.layers.get(projectManager.activeDatasetId);
        const m = layer._densityMap;
        let shown = 0;
        let kg = 0;
        for (let j = 0; j < m.grid.nLat; j++) {
            for (let i = 0; i < m.grid.nLon; i++) {
                const v = m.values[j * m.grid.nLon + i];
                if (v > m.scale.min) shown++;
                kg += v * m.grid.area[j];
            }
        }
        return { shown, kg, visible: layer._density.planar.visible, time: layer._time, range: layer._run.timeRange };
    });
}

test('Marine Litter Drift 2025: the year’s end, grouped by country, the accumulation map growing, hidden, hovered', async ({
    page,
}) => {
    test.setTimeout(360000);
    await openExample(page);

    const ds = await page.evaluate(() => {
        const d = projectManager.getDataset(projectManager.activeDatasetId);
        return {
            name: d.name,
            count: d.particleMetadata.count,
            beached: d.particleMetadata.died,
            groups: d.particleMetadata.groups.slice(0, 3).map((g) => g.label),
            rows: APP.typeRegistry?.get?.('particles')?.infoRows?.(d) ?? null,
        };
    });
    expect(ds.name).toBe('Floating litter, 2025');
    expect(ds.count).toBe(10000);
    expect(ds.beached).toBeGreaterThan(5000);
    expect(ds.groups).toEqual(['Algeria', 'Turkey', 'Egypt']);

    // At the year's end, the map holds every parcel released
    const end = await map(page);
    expect(end.time).toBe(end.range.max);
    expect(end.visible).toBe(true);
    expect(end.kg / 1000).toBeGreaterThan(15000);
    expect(end.shown).toBeGreaterThan(1000);

    // At the timeline's start (the first midnight's releases): that day's parcels alone; mid-year: about half
    await page.evaluate(() => APP.timelineAnimator.setProgress(0, true));
    await expect.poll(async () => (await map(page)).kg).toBeLessThan(end.kg * 0.01);
    expect((await map(page)).shown).toBeLessThan(100);
    await page.evaluate(() => APP.timelineAnimator.setProgress(0.5, true));
    await expect.poll(async () => (await map(page)).kg).toBeLessThan(end.kg * 0.6);
    await page.evaluate(() => APP.timelineAnimator.setProgress(1, true));
    await expect.poll(async () => (await map(page)).kg).toBeCloseTo(end.kg, -2);

    // Algeria's litter hidden (its eye): the map loses it
    await page.evaluate(() => APP.layers.get(projectManager.activeDatasetId).setGroupVisible('Algeria', false));
    await expect.poll(async () => (await map(page)).kg).toBeLessThan(end.kg * 0.8);
    await page.evaluate(() => APP.layers.get(projectManager.activeDatasetId).setGroupVisible('Algeria', true));

    // Rendering's box hides the map; on again, it shows
    await page.evaluate(() => APP.layers.get(projectManager.activeDatasetId).setDensityVisible(false));
    expect((await map(page)).visible).toBe(false);
    await page.evaluate(() => APP.layers.get(projectManager.activeDatasetId).setDensityVisible(true));
    expect((await map(page)).visible).toBe(true);

    // Hovered: the value under the pointer, in kg per km²
    const hover = await page.evaluate(() => {
        const layer = APP.layers.get(projectManager.activeDatasetId);
        const m = layer._densityMap;
        const k = m.values.findIndex((v) => v > 20 && v < m.scale.max);
        const lon = m.grid.box.west + ((k % m.grid.nLon) + 0.5) * m.grid.cellDeg;
        const lat = m.grid.box.north - (Math.floor(k / m.grid.nLon) + 0.5) * m.grid.cellDeg;
        const point = layer._density.planar.localToWorld(
            layer._density.meshes.planar.position.clone().set(lon, 0, -lat)
        );
        return layer.hoverInfo({ point });
    });
    expect(hover).toContain('kg per km²');

    // A beached parcel's tooltip
    const beached = await page.evaluate(() => {
        const layer = APP.layers.get(projectManager.activeDatasetId);
        const p = layer._run.death.findIndex((d) => d >= 0);
        return layer._tooltip(p);
    });
    expect(beached).toContain('Beached');
    expect(beached).toContain('the outlet near');
});
