/**
 * IHO module (S3 T-IHO): IHO S-100 format knowledge lives in src/modules/iho
 * and reaches core code only as arguments from IHO callers; core code never
 * imports a module (hosts may: prism-app and the spin-off start-ups,
 * AppInitializer and SpinoffPage).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { parseS111Filename, s111Dataset } from '../../src/modules/iho/s111.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const HARNESS_URL = `${APP_BASE}/tests/unit/__iho-module-harness.html`;
const IMPORTS = { three: '../../libs/three.js-master/build/three.module.min.js' };

function jsFiles(dir) {
    return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
        const rel = `${dir}/${e.name}`;
        if (e.isDirectory()) return jsFiles(rel);
        return e.name.endsWith('.js') ? [rel] : [];
    });
}

test('S-111 file names give area and agency', () => {
    expect(parseS111Filename('s111_111FR00_20250601_20250604_3GHINB00_dcf2')).toEqual({
        areaCode: '3GHINB00',
        org: 'SHOM',
    });
    expect(parseS111Filename('s111_111XX00_20250610_20250612_AREA_dcf2').org).toBe('XX');
    expect(parseS111Filename('Currents (thetao)')).toEqual({ areaCode: '', org: '' });
});

/** A grid of an S-111 file covering first → last (compact ISO times). */
const grid = (name, first, last) => ({ name, meta: { time: { first, last } } });

test('IHO S-111 files are one vector field, grids in folders by period', () => {
    const grids = [
        grid('s111_111FR00_20250601_20250604_A1_dcf2', '20250601T000000Z', '20250604T230000Z'),
        grid('s111_111FR00_20250605_20250608_A2_dcf2', '20250605T000000Z', '20250608T230000Z'),
        grid('s111_111FR00_20250602_20250602_A3_dcf2', '20250602T000000Z', '20250602T234500Z'),
    ];
    const names = grids.map((g) => g.name);
    const dataSource = { type: 'grid-files', format: 's111', files: names.map((n) => `${n}.json`) };
    const opts = s111Dataset(grids, { dataSource, visible: true });
    expect(opts).toMatchObject({
        name: 'S-111 Surface Currents',
        dataSpec: 'vector-field',
        dataSource,
        dataMetadata: { group: 'IHO S-111', description: '3 layers, Brittany coast' },
        s111Metadata: { year: '2025', org: 'SHOM', layerCount: 3 },
        visualization: { visible: true },
    });
    const { hierarchy } = opts.s111Metadata;
    const periods = hierarchy.s111.periods;
    expect(hierarchy.s111.label).toBe('S-111 Surface Currents');
    expect(Object.keys(periods)).toEqual(['2025-06-01_2025-06-04', '2025-06-05_2025-06-08']);
    // Grid i is file i, its eye on; the single-day forecast joins the window around it
    expect(periods['2025-06-01_2025-06-04'].layers.map((l) => [l.layerIndex, l.areaCode, l.visible])).toEqual([
        [0, 'A1', true],
        [2, 'A3', true],
    ]);
    expect(periods['2025-06-05_2025-06-08']).toMatchObject({ label: 'Jun 5-8', year: '2025', org: 'SHOM' });
});

test('core code never imports a module', () => {
    const HOSTS = new Set(['src/app/AppInitializer.js', 'src/app/SpinoffPage.js']);
    const offenders = jsFiles('src')
        .filter((f) => !f.startsWith('src/modules/') && !HOSTS.has(f))
        .filter((f) =>
            /(?:from\s+|import\s*\(?\s*)['"][^'"]*\/modules\//.test(fs.readFileSync(path.join(ROOT, f), 'utf8'))
        );
    expect(offenders).toEqual([]);
});

test('vector-field hover labels come from its hierarchy, none without one; IHO ramps', async ({ page }) => {
    await page.route(HARNESS_URL, (route) =>
        route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html><meta charset="utf-8"><script type="importmap">${JSON.stringify({ imports: IMPORTS })}</script>`,
        })
    );
    await page.goto(HARNESS_URL);
    const r = await page.evaluate(async () => {
        const THREE = await import('three');
        const { Dataset } = await import('../../src/project/Dataset.js');
        const { createVectorFieldLayer } = await import('../../src/layers/VectorFieldLayer.js');
        const ramps = await import('../../src/utils/gradientRamp.js');
        const host = {
            scene: new THREE.Scene(),
            projection: () => 'planar',
            view: () => ({ lonMin: -10, lonMax: 10, latMin: 30, latMax: 50, scaleX: 2, scaleZ: 2 }),
        };
        const grid = {
            name: 'g',
            meta: {
                grid: { nLon: 2, nLat: 2 },
                time: { steps: 1, first: null },
                bounds: { west: 0, east: 1, south: 40, north: 41 },
                speed: { max: 1 },
                noDataValue: -9999,
            },
            speed: new Float32Array(4).fill(0.5),
            direction: new Float32Array(4).fill(90),
        };
        const labelsOf = async (s111Metadata) => {
            const ds = new Dataset({
                name: 'Currents',
                dataSpec: 'vector-field',
                localData: { grids: [grid] },
                s111Metadata,
            });
            const layer = createVectorFieldLayer(ds, host);
            await layer.ready;
            const labels = layer.renderer.layers[0].labels;
            layer.dispose();
            return labels;
        };
        const period = { label: 'Jun 1-4', org: 'SHOM', layers: [{ layerIndex: 0, areaCode: 'A1' }] };
        return {
            plain: await labelsOf({}),
            iho: await labelsOf({ hierarchy: { s111: { label: 'S-111', periods: { p: period } } } }),
            ramps: [ramps.BATHYMETRY_STOPS.length, ramps.WATER_LEVEL_STOPS.length],
        };
    });
    expect(r).toEqual({
        plain: {},
        iho: { areaCode: 'A1', period: 'Jun 1-4', org: 'SHOM' },
        ramps: [10, 6],
    });
});

test('IHO surfaces and currents are saved by their types, not bundle steps', async ({ page }) => {
    const { entries } = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/bundles/iho.json'), 'utf-8'));
    await page.route(HARNESS_URL, (route) =>
        route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html><meta charset="utf-8"><script type="importmap">${JSON.stringify({ imports: IMPORTS })}</script>`,
        })
    );
    await page.goto(HARNESS_URL);
    const r = await page.evaluate(async (entries) => {
        const { Dataset } = await import('../../src/project/Dataset.js');
        const { serializeRecipes, classifyOrigin } = await import('../../src/project/RecipeSerializer.js');
        const { typeRegistry } = await import('../../src/types/TypeRegistry.js');
        await import('../../src/modules/iho/index.js');
        // The bundled IHO datasets as their entries make them; what the IHO
        // file names say comes from the IHO module's formats
        const [s111, s102, s104] = entries.map(({ type, name, source, state }) => {
            const options = { name, dataSpec: type, ...structuredClone(source) };
            typeRegistry.format(options.dataSource.format)?.complete?.(options);
            const ds = new Dataset(options);
            ds.visualization.visible = state.visible !== false;
            ds.visualization.opacity = state.opacity;
            if (state.relief) ds.fieldMetadata.relief = state.relief;
            return ds;
        });

        const datasets = [
            new Dataset({ name: 'Currents', dataSpec: 'vector-field', dataSource: { type: 'iho-s111' } }),
            s111,
            s102,
            s104,
        ];
        const { recipes } = serializeRecipes({ getAllDatasets: () => datasets });
        const older = Dataset.deserialize({
            id: 'old',
            name: 'S-102 Bathymetry',
            dataSpec: 'S-102 Bathymetry',
            dataSource: { type: 'iho-s102', jsonUrl: 'data/IHO/converted/s102_bathy.json' },
        });
        return {
            // S-111 periods come from its grids' times, once its layer reads them
            s111: {
                type: s111.dataSpec,
                hierarchy: s111.s111Metadata.hierarchy,
                fromGrids: typeof typeRegistry.format('s111').grids,
                visible: s111.visualization.visible,
            },
            s102: {
                type: s102.dataSpec,
                source: s102.dataSource,
                relief: s102.fieldMetadata.relief,
                group: s102.dataMetadata.group,
                description: s102.dataMetadata.description,
                icon: s102.dataMetadata.icon.char,
                visible: s102.visualization.visible,
            },
            s104: {
                type: s104.dataSpec,
                files: s104.dataSource.files.length,
                tiles: s104.fieldMetadata.tiles.slice(0, 2),
                relief: s104.fieldMetadata.relief,
                group: s104.dataMetadata.group,
                opacity: s104.visualization.opacity,
            },
            bundles: recipes.filter((x) => x.step.startsWith('bundle.')).map((x) => x.step),
            olderType: older.dataSpec,
            olderOrigin: classifyOrigin(older),
        };
    }, entries);
    expect(r.s111).toEqual({ type: 'vector-field', hierarchy: {}, fromGrids: 'function', visible: false });
    expect(r.s102).toEqual({
        type: '2d-field',
        source: { type: 'grid-files', format: 's102', files: ['data/IHO/converted/s102_bathy.json'] },
        relief: 'depth',
        group: 'IHO S-102',
        description: 'Brittany coast, 4000×3000',
        icon: '⚓',
        visible: false,
    });
    expect(r.s104).toEqual({
        type: '2d-field',
        files: 9,
        tiles: [
            { name: '2GGIO000', group: 'Dec 1-5' },
            { name: '2GHIN000', group: 'Dec 1-5' },
        ],
        relief: 'height',
        group: 'IHO S-104',
        opacity: 0.7,
    });
    // bundle.iho (all three parts) would bring them back twice beside their entries
    expect(r.bundles).toEqual([]);
    // An older file's S-102 is a 2-D field restored by its file's bundle.iho step
    expect(r.olderType).toBe('2d-field');
    expect(r.olderOrigin).toBe('bundle');
});
