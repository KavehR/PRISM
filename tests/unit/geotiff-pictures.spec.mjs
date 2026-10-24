/**
 * GeoTIFF pictures (geotiffImport.js and the GeoTIFF worker; Kaveh [7/8],
 * step 6 [1/8]–[3/8] and [8/8]): a picture is one row, all its bands, read
 * as RGBA pixels as GDAL reads them (tests/fixtures/geotiff/pictures.json
 * from tools/geotiff_fixtures.py: RGB, colour tables, RGB + alpha, JPEG in
 * YCbCr with GDAL's mask, CMYK, 16 bits, no data), clear where its alpha,
 * no-data value or mask says so; at a step each block averaged (weighted by
 * alpha), a colour table's 1 pixel in N, placed by the blocks' edges; in
 * another system redrawn onto latitude/longitude, each node the colour of
 * the cell it falls in. It becomes a WMS overlay drawing it whole (nothing
 * fetched, uploaded once, the plane showing its part in view), its pixels
 * saved in the project file; draped on the reference terrain when its row's
 * Drape box is ticked ([4/8]; the drape itself: wms-drape.spec).
 */
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { APP_BASE } from '../helpers/app-base.mjs';

const DIR = `${APP_BASE}/tests/fixtures/geotiff/`;
const PICTURES = JSON.parse(fs.readFileSync(new URL('../fixtures/geotiff/pictures.json', import.meta.url), 'utf8'));
const IMPORT_MAP = JSON.stringify({ imports: { three: `${APP_BASE}/libs/three.js-master/build/three.module.min.js` } });

test.beforeEach(async ({ page }) => {
    // Three.js by name, as the app's import map gives it (the WMS renderer imports it)
    await page.route('**/tests/unit/harness.html', async (route) => {
        const response = await route.fetch();
        const body = (await response.text()).replace(
            '</head>',
            `<script type="importmap">${IMPORT_MAP}</script>\n</head>`
        );
        await route.fulfill({ body, headers: response.headers() });
    });
    await page.goto(`${APP_BASE}/tests/unit/harness.html`);
    await page.evaluate((DIR) => {
        /** A fixture's first row at a budget (and a Subset… choice), and the dataset it becomes */
        window.picture = async (name, budget, choice) => {
            const { geotiffRows, geotiffDataset, subsetGeotiff } =
                await import('../../src/data/import/geotiffImport.js');
            const file = new File([await (await fetch(`${DIR}${name}.tif`)).blob()], `${name}.tif`);
            const { reader, rows } = await geotiffRows(file, budget);
            const row = choice ? subsetGeotiff(rows[0], choice) : rows[0];
            return { row, ds: row.kind ? await geotiffDataset(reader, row, file.name) : null };
        };
    }, DIR);
});

test('a picture is one row, its kind named, its alpha too', async ({ page }) => {
    const names = ['rgb', 'palette', 'rgba', 'ycbcr', 'cmyk', 'rgb16', 'rgb_nodata', 'palette_nodata', 'utm_rgb'];
    const r = await page.evaluate(async (names) => {
        const out = {};
        for (const name of names) {
            const { row } = await window.picture(name);
            out[name] = [row.kind, row.kind ? row.description : row.reason];
        }
        return out;
    }, names);
    expect(r).toEqual({
        rgb: ['picture', 'picture (RGB) · 4 × 2 · ≈ 1 KB'],
        palette: ['picture', 'picture (colour table) · 4 × 2 · ≈ 1 KB'],
        rgba: ['picture', 'picture (RGB + alpha) · 4 × 2 · ≈ 1 KB'],
        ycbcr: ['picture', 'picture (YCbCr) · 32 × 32 · ≈ 4 KB'],
        cmyk: ['picture', 'picture (CMYK) · 4 × 2 · ≈ 1 KB'],
        rgb16: ['picture', 'picture (RGB) · 4 × 2 · ≈ 1 KB'],
        rgb_nodata: ['picture', 'picture (RGB) · 4 × 2 · ≈ 1 KB'],
        palette_nodata: ['picture', 'picture (colour table) · 4 × 2 · ≈ 1 KB'],
        utm_rgb: ['picture', 'picture (RGB) · 40 × 30 · redrawn from WGS 84 / UTM zone 32N · ≈ 5 KB'],
    });
});

test("a picture's pixels as GDAL reads them: colours, alpha, no data, the mask", async ({ page }) => {
    const names = Object.keys(PICTURES);
    const r = await page.evaluate(async (names) => {
        const out = {};
        for (const name of names) {
            const { width, height, pixels } = (await window.picture(name)).ds.localData.picture;
            out[name] = { width, height, rgba: Array.from(pixels) };
        }
        return out;
    }, names);
    // Alpha exactly; colours exactly but CMYK's within 3 levels (another formula) and JPEG's within 12: GDAL's
    // libjpeg interpolates the colour samples JPEG keeps at half size, geotiff.js repeats them (a missed
    // YCbCr conversion would miss by about 100)
    const tolerance = { ycbcr: 12, cmyk: 3 };
    expect(names).toEqual(['rgb', 'palette', 'rgba', 'ycbcr', 'cmyk', 'rgb16', 'rgb_nodata', 'palette_nodata']);
    for (const name of names) {
        const want = PICTURES[name];
        const got = r[name];
        expect([got.width, got.height], name).toEqual([want.width, want.height]);
        const alpha = got.rgba.filter((_, i) => i % 4 === 3);
        expect(alpha, name).toEqual(want.rgba.filter((_, i) => i % 4 === 3));
        const off = got.rgba.map((v, i) => (i % 4 === 3 ? 0 : Math.abs(v - want.rgba[i])));
        expect(Math.max(...off), name).toBeLessThanOrEqual(tolerance[name] ?? 0);
    }
    // What the reference holds: the mask's 8 western columns clear, the no-data pixels clear
    expect(PICTURES.ycbcr.rgba.filter((v, i) => i % 4 === 3 && v === 0).length).toBe(8 * 32);
    expect(PICTURES.rgb_nodata.rgba.slice(0, 8)).toEqual([0, 0, 0, 0, 0, 0, 1, 255]);
    expect(PICTURES.palette_nodata.rgba[15]).toBe(0);
});

test("a big picture's blocks averaged by alpha, a colour table's 1 pixel in N, placed by the blocks' edges", async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        // A budget of 2 pixels: step 2
        const read = async (name) => {
            const { row, ds } = await window.picture(name, 8);
            const { pixels, bounds } = ds.localData.picture;
            return { description: row.description, pixels: Array.from(pixels), bounds };
        };
        return { rgb: await read('rgb'), rgba: await read('rgba'), palette: await read('palette') };
    });
    expect(r.rgb).toEqual({
        description: 'picture (RGB) · 2 × 1 · each 2 × 2 block averaged · ≈ 1 KB',
        // Columns 0–1 and 2–3 of rows 0–1: band c's c*80 + 2.5 and c*80 + 4.5, halves rounded to even
        pixels: [2, 82, 162, 255, 4, 84, 164, 255],
        bounds: { west: 0, east: 4, south: 8, north: 10 },
    });
    // Weighted by alpha (0, 36, 144 and 180 in the first block): colours c*80 + 4.2, alpha their mean
    expect(r.rgba.pixels.slice(0, 4)).toEqual([4, 84, 164, 90]);
    expect(r.palette).toEqual({
        description: 'picture (colour table) · 2 × 1 · 1 pixel in 2 · ≈ 1 KB',
        // Entries 0 and 2: each block's first pixel
        pixels: [0, 255, 128, 255, 60, 195, 128, 255],
        bounds: { west: 0, east: 4, south: 8, north: 10 },
    });
});

test('a picture in another system redrawn: each node the colour of the cell it falls in', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const { row, ds } = await window.picture('utm_rgb');
        const { lats, lons, redraw } = row.plan;
        const { x0, y0, dx, dy, width, height } = redraw.source;
        const { crs } = row.grid.system;
        const { pixels, bounds } = ds.localData.picture;
        // Each node against the cell it falls in, away from cell edges; rows from the north
        let checked = 0;
        const wrong = [];
        lats.forEach((lat, j) => {
            lons.forEach((lon, i) => {
                const [x, y] = crs.fromLonLat(lon, lat);
                const [u, v] = [(x - x0) / dx, (y - y0) / dy];
                const edge = Math.min(u - Math.floor(u), Math.ceil(u) - u, v - Math.floor(v), Math.ceil(v) - v);
                if (edge < 0.02 || !(u > 0 && u < width && v > 0 && v < height)) return;
                checked++;
                const at = (j * lons.length + i) * 4;
                const got = Array.from(pixels.slice(at, at + 4));
                const want = [Math.floor(u) * 6, Math.floor(v) * 8, 100, 255];
                if (got.join() !== want.join()) wrong.push({ i, j, got, want });
            });
        });
        return { nodes: lats.length * lons.length, checked, wrong: wrong.slice(0, 5), bounds, source: ds.dataSource };
    });
    expect(r.wrong).toEqual([]);
    expect(r.checked).toBeGreaterThan(0.85 * r.nodes);
    expect(r.source.redrawnFrom).toBe('WGS 84 / UTM zone 32N');
    // The UTM grid's box in degrees, as its values' (9°E, its central meridian, to 9.5°E)
    expect(r.bounds.west).toBeCloseTo(9, 6);
    expect(r.bounds.east).toBeCloseTo(9.501, 3);
    expect(r.bounds.south).toBeCloseTo(43.982, 3);
    expect(r.bounds.north).toBeCloseTo(44.253, 3);
});

test('a picture as a WMS overlay: drawn whole, uploaded once, the plane showing its part in view; nothing fetched', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { WMSOverlayRenderer } = await import('../../src/rendering/renderers/WMSOverlayRenderer.js');
        const { PictureSource } = await import('../../src/rendering/PictureSource.js');
        const bounds = { west: 0, east: 4, south: 8, north: 10 };
        const picture = { width: 4, height: 2, pixels: new Uint8ClampedArray(4 * 2 * 4).fill(200), bounds };
        const wms = new WMSOverlayRenderer({ add() {}, remove() {} }, { bbox: bounds, picture });
        let fetched = 0;
        wms._loadImage = async () => {
            fetched++;
            throw new Error('no server');
        };
        // The view 1°E–3°E, 9°N–12°N cuts the picture on three sides
        wms.setViewport(10, 10, 1, 3, 9, 12);
        await wms._refresh();
        const plane = wms.planarMaterial.map;
        const sphere = wms.sphereMaterial.map;
        // A picture wider than a texture takes: scaled to 4096 pixels a side
        const wide = new PictureSource({ width: 5000, height: 2, pixels: new Uint8ClampedArray(5000 * 8), bounds });
        const small = new PictureSource(picture);
        wms.dispose();
        return {
            fetched,
            sameSource: plane.source === sphere.source,
            image: [plane.image.width, plane.image.height],
            plane: [plane.repeat.x, plane.repeat.y, plane.offset.x, plane.offset.y],
            sphere: [sphere.repeat.x, sphere.repeat.y, sphere.offset.x, sphere.offset.y],
            wide: [wide.texture().width, wide.texture().height],
            small: small.texture() === small.canvas,
        };
    });
    expect(r).toEqual({
        fetched: 0,
        sameSource: true,
        image: [4, 2],
        // Its part 1°E–3°E (half its width from a quarter), 9°N–10°N (its northern half)
        plane: [0.5, 0.5, 0.25, 0.5],
        sphere: [1, 1, 0, 0],
        wide: [4096, 2],
        small: true,
    });
});

test("a picture's pixels travel in the project file: saved as assets, restored whole, its icon kept", async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { Dataset } = await import('../../src/project/Dataset.js');
        const { saveEntry, packEntries, unpackEntries, entryDataset } =
            await import('../../src/project/DatasetEntries.js');
        const { typeRegistry } = await import('../../src/types/TypeRegistry.js');
        const { outlinerIcon } = await import('../../src/types/common.js');
        const options = (await window.picture('rgba')).ds;
        const entry = saveEntry(new Dataset(options));
        const { entries, files } = packEntries([entry]);
        const back = entryDataset(unpackEntries(entries, files)[0]);
        const { pixels, ...picture } = back._localData.picture;
        return {
            files: Object.keys(files).map((path) => path.split('/').pop()),
            same: Array.from(pixels).join() === Array.from(options.localData.picture.pixels).join(),
            pixels: pixels.constructor.name,
            picture,
            icon: outlinerIcon(typeRegistry.get('wms'), back),
            group: back.dataMetadata.group,
            source: back.dataSource,
        };
    });
    expect(r).toEqual({
        files: ['picture.json', 'picture.rgba'],
        same: true,
        pixels: 'Uint8ClampedArray',
        picture: { width: 4, height: 2, bounds: { west: 0, east: 4, south: 8, north: 10 } },
        icon: { char: '\u{1F5BC}', color: '#ce93d8' },
        group: 'Imported GeoTIFF',
        source: { type: 'file', format: 'geotiff', path: 'rgba.tif', image: 0, step: 1 },
    });
});

test("a picture's row has a Drape box while there is a terrain: ticked, draped; unticked, its own plane", async ({
    page,
}) => {
    const r = await page.evaluate(async (DIR) => {
        await import('../../src/project/Dataset.js');
        const { DataImportPanel } = await import('../../src/ui/panels/DataImportPanel.js');
        const { loadGeotiff } = await import('../../src/data/import/geotiffImport.js');
        const file = new File([await (await fetch(`${DIR}rgb.tif`)).blob()], 'rgb.tif');
        // The panel's list of rgb.tif, with or without a reference terrain
        const scan = async (terrainName) => {
            window.APP = terrainName
                ? { layers: { terrain: { layer: () => ({ dataset: { name: terrainName } }) } } }
                : undefined;
            const panel = new DataImportPanel(document.body, {});
            await panel._scanFiles(new Map([['rgb.tif', file]]));
            const box = [...panel.listEl.querySelectorAll('label')].find((l) => l.textContent === 'Drape');
            return { c: panel.candidates[0], box };
        };
        const bare = await scan(null);
        const { c, box } = await scan('GEBCO 2024');
        const tick = box.querySelector('input');
        const ticked = { checked: tick.checked, title: box.title, wms: (await loadGeotiff(c)).dataset.wmsMetadata };
        tick.click();
        const unticked = { drape: c.drape, wms: (await loadGeotiff(c)).dataset.wmsMetadata };
        return { bare: bare.box ?? null, bareDrape: bare.c.drape ?? null, ticked, unticked };
    }, DIR);
    expect(r).toEqual({
        bare: null,
        bareDrape: null,
        ticked: {
            checked: true,
            title: 'Drape on terrain (GEBCO 2024); unticked: its own plane at sea level',
            wms: { layerName: 'rgb.tif', drapeOnTerrain: true, tileMode: true },
        },
        unticked: { drape: false, wms: { layerName: 'rgb.tif' } },
    });
});
