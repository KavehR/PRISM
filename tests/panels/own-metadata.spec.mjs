/**
 * H05: shared code reads each volume's own value range, unit, depth levels
 * and extent; what a volume does not say stays neutral (no unit — never
 * UU-P07's 'K' or ±400 —, raw 0..1, the scene's depth frame). The depth ruler
 * labels round depths over the volume's own span plus the depths its
 * metadata names; Ctrl+I reads files by what they say, not by their name.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import * as depthMapping from '../../src/utils/depthMapping.js';
import { resolveDisplayParser, resolveFormatter } from '../../src/ui/Formatters.js';
import { VolumetricDataLoader } from '../../src/data/loaders/VolumetricDataLoader.js';

const UUP07 = [
    5, 15, 27.5, 52.5, 90, 135, 185, 235, 285, 335, 385, 440, 500, 562.5, 627.5, 710, 810, 920, 1040, 1175, 1325, 1500,
    1700, 1900, 2100, 2300, 2480, 2650, 2815.5,
];
const UUP07_RULER = [5, 100, 200, 300, 410, 660, 1000, 1500, 2000, 2500, 2815];

test('the ruler labels round depths spread over the drawn height, and the named marks', () => {
    const { rulerDepths } = depthMapping;
    expect(rulerDepths([5, 2815], [410, 660], UUP07)).toEqual(UUP07_RULER);
    expect(rulerDepths([0, 1000], [], [0, 1000])).toEqual([0, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000]);
});

test('slider values map onto the own range, unit or not; no range, no Kelvin', () => {
    expect(resolveFormatter('', 0.001, { min: 10, max: 20 })(0.5)).toBe('15.0');
    expect(resolveFormatter('', 0.001, undefined)).toBeNull();
    expect(resolveFormatter('K', 0.001, undefined)(0.5)).toBe('0.500 K');
    expect(resolveDisplayParser('', { min: 10, max: 20 })('15')).toBe(0.5);
});

test('Ctrl+I reads what a file says, not its name', async () => {
    const loader = new VolumetricDataLoader();
    const values = new Float32Array(1 + 64 * 64 * 29);
    const named = await loader.loadFromFile(new File([values], 'sat_cyprus.bin'));
    expect({ dims: named.dimensions, bounds: named.bounds, unit: named.unit }).toEqual({
        dims: { x: 64, y: 64, z: 29 },
        bounds: { lon: [-180, 180], lat: [-90, 90], depth: [5, 2815] },
        unit: '',
    });
    const json = { data: [0, 1, 2, 3, 4, 5, 6, 7], dimensions: { x: 2, y: 2, z: 2 } };
    const own = JSON.stringify({ ...json, unit: 'degC', valueRange: { min: 10, max: 20 } });
    const described = await loader.loadFromFile(new File([own], 'grid.json'));
    expect({ unit: described.unit, range: described.valueRange }).toEqual({
        unit: 'degC',
        range: { min: 10, max: 20 },
    });
});

test.setTimeout(120000);

test('volumes read their own range, unit, levels and extent', async ({ page }) => {
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof APP !== 'undefined' && APP.datasetEventRouter != null, null, {
        timeout: 60000,
    });
    const r = await page.evaluate(async (levels) => {
        const THREE = await import('three');
        const { Dataset, DataSpec } = await import('./src/project/Dataset.js');
        const { typeRegistry } = await import('./src/types/TypeRegistry.js');
        const type = typeRegistry.get('volume');
        const box = { lon: [10, 20], lat: [36, 42] };
        const dataset = (name, meta, z = 2) =>
            new Dataset({
                name,
                dataSpec: DataSpec.VOLUMETRIC_3D,
                dataSource: { type: 'file', path: `${name}.bin`, format: 'binary' },
                dataMetadata: { dimensions: { x: 2, y: 2, z }, bounds: { ...box, depth: [0, -5000] }, ...meta },
                localData: { frames: [{ data: new Float32Array(4 * z).fill(0.5) }] },
            });
        const add = async (ds) => {
            await APP.layers.create(ds).ready;
            projectManager.addDataset(ds);
            return ds;
        };
        const title = () =>
            (document.getElementById('gradient-editor-title-text') || document.getElementById('gradient-editor-title'))
                .textContent;
        const select = async (ds) => {
            projectManager.setActiveDataset(ds.id);
            await new Promise((res) => setTimeout(res, 100));
        };
        // Sting Ray-Probe values on a ray through the middle of the volume
        const probe = (ds) => {
            const mesh = APP.layers.get(ds.id).slot.meshPlanar;
            mesh.updateMatrixWorld(true);
            const entry = new THREE.Vector3(0, 0, -0.4).applyMatrix4(mesh.matrixWorld);
            const exit = new THREE.Vector3(0, 0, 0.4).applyMatrix4(mesh.matrixWorld);
            const p = APP.dataAnalysisPanel._sampleVolumeAtRay(entry, exit, { datasetId: ds.id });
            return { unit: p.unit, value: p.samples[0].value };
        };
        const raw = (ds) => {
            const t = type.rawData(APP, ds);
            return { label: t.columns.at(-1).label, value: t.rows[0].value };
        };
        const thresholdUnit = (ds) => type.controls(ds).find((c) => c.id === 'threshold_min').options.unit;

        const shallow = dataset('Own range', { valueRange: { min: 10, max: 20 } });
        // Before anything clips it (+ 0: a 0 m top reads -0)
        const startClip = { top: shallow.clipping.depth.top + 0, bottom: shallow.clipping.depth.bottom };
        const own = await add(shallow);
        const bare = await add(dataset('Bare', {}));
        const deep = await add(
            dataset(
                'Deep',
                {
                    bounds: { ...box, depth: [-5000, -2815000] },
                    depthLevels: levels,
                    depthMarks: [410, 660],
                    valueRange: { min: -400, max: 400 },
                    unit: 'K',
                },
                levels.length
            )
        );

        await select(own);
        const ownTitle = title();
        // A projection switch keeps the selected volume's own depth on the sliders (its clipping step)
        APP.clippingManager.followProjection();
        const globeDepth = ['Top Depth (km)', 'Bottom Depth (km)'].map((k) => APP.controlPanel.values[k] + 0);
        await select(bare);
        const bareTitle = title();
        const deepLayer = APP.layers.get(deep.id);
        await deepLayer.setDepthRuler(true);
        const deepRows = type.rawData(APP, deep).rows;
        return {
            titles: [ownTitle, bareTitle],
            thresholdUnits: [own, bare, deep].map(thresholdUnit),
            probes: [probe(own), probe(bare)],
            raw: [raw(own), raw(bare)],
            // One row per voxel: 4 per depth slice
            deepDepths: [0, 11, 15, 28].map((z) => deepRows[z * 4].depth),
            startClip,
            globeDepth,
            ruler: deepLayer._ruler.labels.map((l) => l.element.textContent),
        };
    }, UUP07);

    expect(r).toEqual({
        titles: ['Own range (10.0 to 20.0)', 'Bare (0.00 to 1.00)'],
        thresholdUnits: ['', '', 'K'],
        probes: [
            { unit: '', value: 15 },
            { unit: '', value: 0.5 },
        ],
        raw: [
            { label: 'Value', value: 15 },
            { label: 'Value', value: 0.5 },
        ],
        deepDepths: [-5000, -440000, -710000, -2815500],
        startClip: { top: 0, bottom: 5 },
        globeDepth: [0, 5],
        ruler: UUP07_RULER.map((km) => `- ${km} km`),
    });
});
