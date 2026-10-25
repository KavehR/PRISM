/**
 * H07: a tiled DEM describes itself in its metadata's `pyramid` block (tile
 * folder beside the file, tile size, levels, formats per level, alignment,
 * wrap, unit, no-data); its layer reads it, today's values where it does not
 * say, and refuses what PRISM cannot draw yet. Opening a DEM is its metadata
 * file alone; the globe keeps the pyramid's own latitudes (VGGA ±80°); the
 * Data Resolution menu offers the selected DEM's own levels; values that are
 * not metres read by their unit.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { DEM_SELF_DESCRIBED, DEM_UNSUPPORTED, routeDems } from '../helpers/dem-fixtures.mjs';
import { importsFor } from '../../tools/import-map.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (file) => JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf-8'));
const pyramidModule = () => import('../../src/utils/demPyramid.js');

test('GEBCO and VGGA describe their pyramids; older metadata reads as today', async () => {
    const { demPyramid } = await pyramidModule();
    const gebco = read('data/GEBCO_2024_metadata.json');
    const vgg = read('data/vgg_smooth_Oct16_metadata.json');
    expect(demPyramid(gebco, 'http://host/prism/data/GEBCO_2024_metadata.json')).toEqual({
        tileFolder: 'http://host/prism/data/GEBCO_2024_tile_lz4',
        tileSize: 256,
        zoom: { min: 0, start: 3, max: 9 },
        formats: { bin: [0, 9], lz4: [0, 9] },
        alignment: { x: -1, y: -1 },
        wrapLon: true,
        unit: 'm',
        noData: 'NaN',
        unsupported: [],
    });
    const v = demPyramid(vgg, 'http://host/prism/data/vgg_smooth_Oct16_metadata.json');
    expect([v.tileFolder, v.zoom.max, v.formats, v.unit]).toEqual([
        'http://host/prism/data/vgg_smooth_Oct16_tile_lz4',
        7,
        { bin: [0, 7], lz4: [0, 7] },
        'E',
    ]);
    // The dead rescaleY keys are gone; the bundles name their metadata file alone
    expect(['rescaleY' in gebco, 'rescaleY' in vgg]).toEqual([false, false]);
    for (const key of ['gebco', 'vgg']) {
        const { source } = read(`data/bundles/${key}.json`).entries[0];
        expect(Object.keys(source.dataSource), key).toEqual(['type', 'metadataPath']);
        expect(source.tileMetadata, key).toBeUndefined();
    }

    // Metadata without a block: today's values
    expect(demPyramid({ maxZoom: 6, band_metadata: { units: 'm' } })).toEqual({
        tileFolder: null,
        tileSize: 256,
        zoom: { min: 0, start: 3, max: 6 },
        formats: { bin: [0, 9], lz4: [0, Infinity] },
        alignment: null,
        wrapLon: true,
        unit: 'm',
        noData: 'NaN',
        unsupported: [],
    });
    expect(demPyramid({ pyramid: { tileSize: 512, wrapLon: false, noData: -32768 } }).unsupported).toEqual([
        'tileSize 512: only 256 is supported yet',
        'wrapLon false: only true is supported yet',
        'noData -32768: only NaN is supported yet',
    ]);
    // Metadata named by its path under the data root: the tile folder a path
    // beside it, which the layer fetches through dataUrl (a fork: the data home)
    expect(demPyramid(gebco, 'data/GEBCO_2024_metadata.json').tileFolder).toBe('data/GEBCO_2024_tile_lz4');
    expect(demPyramid({ pyramid: { tileFolder: 'https://tiles.example.org/gebco' } }, 'data/x.json').tileFolder).toBe(
        'https://tiles.example.org/gebco'
    );
});

const HARNESS_URL = `${APP_BASE}/tests/unit/__dem-pyramid-harness.html`;
const IMPORTS = importsFor('../../');

test('a DEM layer reads its pyramid, keeps its latitudes on the globe, refuses what it cannot draw', async ({
    page,
}) => {
    await page.route(HARNESS_URL, (route) =>
        route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html><meta charset="utf-8"><script type="importmap">${JSON.stringify({ imports: IMPORTS })}</script>`,
        })
    );
    await routeDems(page);
    await page.goto(HARNESS_URL);
    const r = await page.evaluate(
        async ({ described, unsupported }) => {
            const { Dataset } = await import('../../src/project/Dataset.js');
            const { LayerList } = await import('../../src/layers/LayerList.js');
            const { typeRegistry } = await import('../../src/types/TypeRegistry.js');
            const conf = await import('../helpers/layer-conformance.mjs');
            const until = async (ok) => {
                const t0 = performance.now();
                while (!ok() && performance.now() - t0 < 30000) await new Promise((res) => setTimeout(res, 100));
                return ok();
            };
            const h = conf.createHarness();
            h.state.view = conf.makeView([0, 32, 36, 50]);
            const list = new LayerList(h.host);
            const ds = new Dataset(structuredClone(described));
            const layer = list.create(ds);
            const ready = await layer.ready;
            const dem = layer.renderer;
            const drawn = await until(() => dem._renderedZoom != null);
            const out = {
                ready,
                drawn,
                folder: dem.options.folder,
                levels: [dem.minZoom, dem.maxZoom],
                alignment: dem.alignmentOffset,
                elevation: layer.isElevation,
                labels: { unit: dem.settings.unit, title: dem.settings.title },
                info: typeRegistry.get('dem').infoRows(ds),
            };
            layer.setProjection('spherical');
            await until(() => dem._globeDisplacementTexture);
            const u = dem.sphereMaterial.uniforms;
            out.globe = [u.dataLatMin.value, u.dataLatMax.value];
            list.clear();

            const refused = list.create(new Dataset(structuredClone(unsupported)));
            out.refused = await refused.ready;
            list.clear();
            return out;
        },
        { described: DEM_SELF_DESCRIBED, unsupported: DEM_UNSUPPORTED }
    );
    expect(r).toEqual({
        ready: true,
        drawn: true,
        folder: 'https://dem.test/p/tiles',
        levels: [1, 5],
        alignment: { x: -1, y: -1 },
        elevation: false,
        labels: { unit: 'E', title: 'DEM p' },
        info: [
            ['Grid', '8192 × 2048'],
            ['Min', '39.0 E'],
            ['Max', '41.0 E'],
        ],
        globe: [-45, 45],
        refused: false,
    });
});

test.setTimeout(180000);

test('Data Resolution offers the selected DEM’s own levels; VGGA reads in E', async ({ page }) => {
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof APP !== 'undefined' && APP.datasetEventRouter != null, null, {
        timeout: 60000,
    });
    const r = await page.evaluate(async () => {
        const { bundledDataset } = await import('./src/app/BundledData.js');
        const { typeRegistry } = await import('./src/types/TypeRegistry.js');
        await APP.bundles.load('vgg');
        const levels = () => [...APP.controlPanel.controls.get('Data Resolution').element.options];
        const select = async (key) => {
            projectManager.setActiveDataset(bundledDataset(projectManager, key).id);
            await new Promise((res) => setTimeout(res, 200));
            return levels().map((o) => o.value);
        };
        const title = () =>
            (document.getElementById('gradient-editor-title-text') || document.getElementById('gradient-editor-title'))
                .textContent;
        const vgg = await select('vgg');
        const vggTitle = title();
        const vggInfo = typeRegistry.get('dem').infoRows(bundledDataset(projectManager, 'vgg'));
        const gebco = await select('gebco');
        return { vgg, vggTitle, vggInfo, gebco, gebcoTitle: title() };
    });
    expect(r.vgg).toEqual(['auto', '0', '1', '2', '3', '4', '5', '6', '7']);
    expect(r.gebco).toEqual(['auto', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9']);
    expect(r.vggTitle).toMatch(/^SWOT - VGGA 2025 Color Gradient \(-?[\d.]+ E to -?[\d.]+ E\)$/);
    expect(r.vggInfo).toEqual([
        ['Grid', '21600 × 9600'],
        ['Min', '-759.0 E'],
        ['Max', '1012.0 E'],
    ]);
    expect(r.gebcoTitle).toMatch(/^Elevation Color Gradient \(/);
});
