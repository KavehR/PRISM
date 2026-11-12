/**
 * Names layers (src/modules/names), in the World Tsunami Risk example
 * (Examples > C6): one row per kind of names with its eye, the names drawn on
 * the view in Play, Data Info's count and sources, the tooltip of the name
 * under the pointer (with the people of the tsunami flood zone near a place),
 * the globe's near side only, Text size.
 */
import fs from 'node:fs';
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const ROWS = {
    'Seafloor features': [
        'Banks, shoals & reefs',
        'Basins & plains',
        'Canyons & channels',
        'Hills & knolls',
        'Mud volcanoes & seeps',
        'Plateaus, shelves & slopes',
        'Ridges & fracture zones',
        'Seamounts & guyots',
        'Trenches & troughs',
    ],
    Places: ['Capitals', 'Cities', 'Countries'],
};

async function openExample(page) {
    await page.goto(`${APP_BASE}/prism-app.html?example=tsunami-world`);
    await page.waitForFunction(
        () => typeof APP !== 'undefined' && APP.datasetEventRouter != null && !document.querySelector('.prism-splash'),
        null,
        { timeout: 180000 }
    );
    await page.waitForFunction(
        () => projectManager.getAllDatasets().filter((d) => d.dataSpec === 'names').length === 12,
        null,
        { timeout: 120000 }
    );
    await page.waitForFunction(
        () => [...document.querySelectorAll('.names-layer .uf-label')].some((el) => el.style.display !== 'none'),
        null,
        { timeout: 30000 }
    );
}

/** The class names of the labels shown. */
function shown(page, selector = '.names-layer .uf-label') {
    return page.evaluate(
        (sel) =>
            [...document.querySelectorAll(sel)].filter((el) => el.style.display !== 'none').map((el) => el.className),
        selector
    );
}

/** Click an Outliner row's title, or its eye. */
function outlinerClick(page, title, eye = false) {
    return page.evaluate(
        ({ title, eye }) => {
            const el = [...document.querySelectorAll('#outliner-panel .fancytree-title')].find(
                (e) => e.textContent.trim() === title
            );
            (eye ? el.closest('.fancytree-node').querySelector('.outliner-visibility-toggle') : el).click();
        },
        { title, eye }
    );
}

test('one row per kind of names, each with its eye; Data Info gives the count and sources', async ({ page }) => {
    test.setTimeout(300000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await openExample(page);

    const tree = await page.evaluate(() => {
        const out = {};
        for (const ds of projectManager.getAllDatasets().filter((d) => d.dataSpec === 'names')) {
            (out[ds.dataMetadata.group] ??= []).push(ds.name);
        }
        for (const rows of Object.values(out)) rows.sort();
        return out;
    });
    expect(tree).toEqual(ROWS);
    const titles = await page.evaluate(() =>
        [...document.querySelectorAll('#outliner-panel .fancytree-title')].map((e) => e.textContent.trim())
    );
    for (const [group, rows] of Object.entries(ROWS)) expect(titles).toEqual(expect.arrayContaining([group, ...rows]));

    // The world view: country names among them, in Play
    expect((await shown(page)).some((c) => c.includes('uf-country'))).toBe(true);
    expect(
        await page.evaluate(() => getComputedStyle(document.querySelector('.names-layer .uf-text')).fontFamily)
    ).toMatch(/Play/);

    // Countries' eye off: no country name, others take their places
    await outlinerClick(page, 'Countries', true);
    await expect.poll(async () => (await shown(page)).filter((c) => c.includes('uf-country')).length).toBe(0);
    expect((await shown(page)).length).toBeGreaterThan(0);

    // Data Info of a seafloor row: how many names, where they come from (links)
    await outlinerClick(page, 'Mud volcanoes & seeps');
    await expect.poll(() => page.evaluate(() => APP._dataInfoFolder.contentElement.innerText)).toContain('Names: 590');
    const links = await page.evaluate(() =>
        [...APP._dataInfoFolder.contentElement.querySelectorAll('a')].map((a) => a.href)
    );
    expect(links).toEqual(['https://www.ngdc.noaa.gov/gazetteer/', 'https://www.emodnet-geology.eu/']);
    expect(errors).toEqual([]);
});

test('the tooltip of the name under the pointer; the globe shows its near side; Text size', async ({ page }) => {
    test.setTimeout(300000);
    // The people file the Capitals and Cities rows name: here every capital with 4, 3, 2 and 1 people by band
    const places = JSON.parse(fs.readFileSync(new URL('../../data/PlaceLabels/places.json', import.meta.url), 'utf8'));
    const capitals = [];
    for (let i = 0; i < places.count; i++) {
        if (places.kinds[places.kind[i]] === 'capital')
            capitals.push({ name: places.name[i], lat: places.lat[i], lon: places.lon[i], people: [1, 2, 3, 4] });
    }
    await page.route('**/data/Tsunami/people.json', (route) =>
        route.fulfill({
            contentType: 'application/json',
            body: JSON.stringify({
                format: 'prism-tsunami-people/v1',
                radiusKm: 50,
                bands: [
                    { label: 'under 0.3 m' },
                    { label: '0.3 to 1 m' },
                    { label: '1 to 2 m' },
                    { label: '2 m and more' },
                ],
                world: [1, 2, 3, 4],
                places: capitals,
            }),
        })
    );
    await openExample(page);
    // Countries rank first: at the world's scale they take the places' room; capitals show without them
    await outlinerClick(page, 'Countries', true);
    await page.evaluate(() => APP.setProjection('spherical'));
    await expect
        .poll(async () => (await shown(page, '.names-layer .uf-label.uf-capital')).length, { timeout: 30000 })
        .toBeGreaterThan(5);
    await page.waitForTimeout(1500); // the view settles on the globe

    // Every capital placed faces the camera (less than 90° from the point under it)
    const angles = await page.evaluate(() => {
        const ds = projectManager.getAllDatasets().find((d) => d.name === 'Capitals');
        const board = APP.layers.get(ds.id)._board;
        const c = APP.camera.position;
        const rad = Math.PI / 180;
        const camLat = Math.asin(c.y / c.length()) / rad;
        const camLon = Math.atan2(c.x, c.z) / rad;
        const out = [];
        for (let p = 0; p < board._placedN; p++) {
            const i = board._placed[p];
            if (board.row[i] !== board.rowIndex('capital')) continue;
            const la = board.lat[i] * rad,
                lo = board.lon[i] * rad;
            const cos =
                Math.sin(la) * Math.sin(camLat * rad) +
                Math.cos(la) * Math.cos(camLat * rad) * Math.cos(lo - camLon * rad);
            out.push(Math.acos(Math.min(1, Math.max(-1, cos))) / rad);
        }
        return out;
    });
    expect(angles.length).toBeGreaterThan(5);
    expect(Math.max(...angles)).toBeLessThan(90);

    // The pointer over a capital: its tooltip, the name underlined
    const target = await page.evaluate(() => {
        const el = [...document.querySelectorAll('.names-layer .uf-label.uf-capital')].find(
            (e) => e.style.display !== 'none'
        );
        const r = el.querySelector('.uf-text').getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, name: el.textContent };
    });
    await page.mouse.move(target.x, target.y);
    await expect
        .poll(() => page.evaluate(() => document.getElementById('prism-tooltip').innerText), { timeout: 15000 })
        .toContain(target.name);
    const tip = await page.evaluate(() => document.getElementById('prism-tooltip').innerText);
    expect(tip).toContain('Capital ·');
    // The tsunami flood zone near it, deepest band first
    expect(tip).toContain('Tsunami flood zone within 50 km: 10 people');
    expect(tip).toContain('Water 2 m and more: 4');
    expect(tip.indexOf('Water 2 m and more: 4')).toBeLessThan(tip.indexOf('Water under 0.3 m: 1'));
    expect(await page.evaluate(() => document.querySelector('.names-layer .uf-label.selected')?.textContent)).toBe(
        target.name
    );
    await page.mouse.move(5, 500);

    // Text size ×2 on Capitals: 12 px → 24 px, kept on the dataset
    const scale = await page.evaluate(async () => {
        const ds = projectManager.getAllDatasets().find((d) => d.name === 'Capitals');
        const { createBridgeForDataset } = await import('./src/ui/bridges/ControlBridges.js');
        createBridgeForDataset(APP, ds).applyValue('names_text_size', 2);
        APP.requestRender(3);
        return ds.visualization.textScale;
    });
    expect(scale).toBe(2);
    await expect
        .poll(
            () =>
                page.evaluate(
                    () =>
                        [...document.querySelectorAll('.names-layer .uf-label.uf-capital')].find(
                            (e) => e.style.display !== 'none'
                        )?.style.fontSize
                ),
            { timeout: 15000 }
        )
        .toBe('24px');
});
