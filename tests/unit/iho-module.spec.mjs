/**
 * IHO module (S3 T-IHO): IHO S-100 format knowledge lives in src/modules/iho
 * and reaches core code only as arguments from IHO callers; core code never
 * imports a module (hosts may: prism-app, the spin-off boot AppInitializer).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { parseS111Filename, s111DatasetOptions } from '../../src/modules/iho/s111.js';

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

test('S-111 file names give period, area, agency and year', () => {
    expect(parseS111Filename('s111_111FR00_20250601_20250604_3GHINB00_dcf2')).toEqual({
        periodKey: 'jun1_4',
        periodLabel: 'Jun 1-4',
        areaCode: '3GHINB00',
        startDate: '20250601',
        endDate: '20250604',
        year: '2025',
        org: 'SHOM',
    });
    expect(parseS111Filename('s111_111GB00_20250606_20250606_AREA_dcf2').periodLabel).toBe('Jun 5-8');
    expect(parseS111Filename('s111_111XX00_20250610_20250612_AREA_dcf2').org).toBe('XX');
    expect(parseS111Filename('Currents (thetao)').periodKey).toBe('unknown');
});

test('IHO S-111 dataset options group layers by period and label them', () => {
    const layer = (name, i) => ({ candidateName: name, layerIndex: i, mesh: { visible: true } });
    const layers = [
        layer('s111_111FR00_20250601_20250604_A1_dcf2', 0),
        layer('s111_111FR00_20250605_20250608_A2_dcf2', 1),
        layer('s111_111FR00_20250602_20250602_A3_dcf2', 2),
    ];
    const opts = s111DatasetOptions(layers, { visible: true });
    expect(opts).toMatchObject({
        name: 'S-111 Surface Currents',
        sourceType: 'iho-s111',
        basePath: 'data/IHO/converted/',
        group: 'IHO S-111',
        description: '3 layers, Brittany coast',
        year: '2025',
        org: 'SHOM',
        visible: true,
    });
    const periods = opts.hierarchy.s111.periods;
    expect(opts.hierarchy.s111.label).toBe('S-111 Surface Currents');
    expect(Object.keys(periods)).toEqual(['jun1_4', 'jun5_8']);
    expect(periods.jun1_4.layers.map((l) => [l.layerIndex, l.areaCode])).toEqual([
        [0, 'A1'],
        [2, 'A3'],
    ]);
    expect(layers[1].labels).toEqual({ areaCode: 'A2', period: 'Jun 5-8', org: 'SHOM' });
});

test('core code never imports a module', () => {
    const HOSTS = new Set(['src/app/AppInitializer.js']);
    const offenders = jsFiles('src')
        .filter((f) => !f.startsWith('src/modules/') && !HOSTS.has(f))
        .filter((f) =>
            /(?:from\s+|import\s*\(?\s*)['"][^'"]*\/modules\//.test(fs.readFileSync(path.join(ROOT, f), 'utf8'))
        );
    expect(offenders).toEqual([]);
});

test('S-111 finalizeImport without IHO options names nothing IHO; ramps build 256-wide textures', async ({ page }) => {
    await page.route(HARNESS_URL, (route) =>
        route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html><meta charset="utf-8"><script type="importmap">${JSON.stringify({ imports: IMPORTS })}</script>`,
        })
    );
    await page.goto(HARNESS_URL);
    const r = await page.evaluate(async () => {
        const { S111Renderer } = await import('../../src/rendering/renderers/S111Renderer.js');
        const { projectManager } = await import('../../src/project/ProjectManager.js');
        const ramps = await import('../../src/modules/iho/ramps.js');
        const s111 = new S111Renderer({});
        s111._layers.push({
            geoBounds: { west: 0, east: 1, south: 40, north: 41 },
            meta: { time: {} },
            candidateName: 'Currents',
            mesh: { visible: true },
        });
        s111._applyLayerVisibility = () => {};
        s111.finalizeImport([]);
        const ds = projectManager.getAllDatasets()[0];
        return {
            name: ds.name,
            group: ds.dataMetadata.group ?? null,
            description: ds.dataMetadata.description,
            hierarchy: ds.s111Metadata.hierarchy,
            ramps: [
                ramps.createBathyGradientTexture().image.width,
                ramps.createWaterLevelGradientTexture().image.width,
            ],
        };
    });
    expect(r).toEqual({
        name: 'Surface Currents',
        group: null,
        description: '1 layers',
        hierarchy: {},
        ramps: [256, 256],
    });
});
