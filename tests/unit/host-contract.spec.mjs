/**
 * Host contract (D4, src/app/HostContract.js): the four required fields make
 * a host; each broken host names its problem; createHost (src/app/Host.js)
 * gives an app's state through the contract, and it is prism-app's layer
 * host; layers read exactly the fields the contract declares, the app itself
 * not among them; earthquake dots stand on the host's depth reference.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';
import * as THREE from '../../libs/three.js-master/build/three.module.min.js';
import { HOST_FIELDS, HOST_SERVICES, LIST_FIELDS, hostProblems } from '../../src/app/HostContract.js';
import { APP_BASE } from '../helpers/app-base.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const HARNESS_URL = `${APP_BASE}/tests/unit/__host-contract-harness.html`;
const IMPORTS = {
    three: '../../libs/three.js-master/build/three.module.min.js',
    'three/addons/': '../../libs/three.js-master/examples/jsm/',
};

/** A page with the code's import map, for modules that import three. */
async function openHarness(page) {
    await page.route(HARNESS_URL, (route) =>
        route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html><meta charset="utf-8"><script type="importmap">${JSON.stringify({ imports: IMPORTS })}</script>`,
        })
    );
    await page.goto(HARNESS_URL);
}

/** The unit fake of tests/unit/field-layer.spec.mjs: the four required fields. */
function fakeHost() {
    const view = { lonMin: 0, lonMax: 20, latMin: 30, latMax: 50, scaleX: 2, scaleZ: 2 };
    return {
        scene: new THREE.Scene(),
        projection: () => 'planar',
        view: () => view,
        exaggeration: () => ({ surface: 6000, depth: 4000 }),
    };
}

function jsFiles(dir) {
    return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
        const rel = `${dir}/${e.name}`;
        if (e.isDirectory()) return jsFiles(rel);
        return e.name.endsWith('.js') ? [rel] : [];
    });
}

test('the four required fields make a host', () => {
    expect(hostProblems(fakeHost())).toEqual([]);
    // As LayerList hands it on, with the reference terrain
    expect(hostProblems(Object.create(fakeHost(), { terrain: { value: {} } }))).toEqual([]);
});

test('each broken host names its problem', () => {
    const broken = (patch) => hostProblems({ ...fakeHost(), ...patch });
    expect(hostProblems(null)).toEqual(['not an object']);
    expect(broken({ scene: undefined })).toEqual(['missing scene']);
    expect(broken({ view: { lonMin: 0 } })).toEqual(['missing view()']);
    expect(broken({ scene: {} })).toEqual(['scene cannot add or remove objects']);
    expect(broken({ projection: () => 'flat' })).toEqual(['projection() gives "flat"']);
    expect(broken({ view: () => ({ lonMin: 0, lonMax: 1, latMin: 0, latMax: 1, scaleX: 2 }) })).toEqual([
        'view() lacks scaleZ',
    ]);
    expect(broken({ exaggeration: () => ({ surface: 1 }) })).toEqual(['exaggeration() lacks surface or depth']);
    const timeline = { register() {}, unregister() {}, setTimeRange() {} };
    expect(broken({ timeline })).toEqual([]);
    expect(broken({ timeline: { register() {}, unregister() {} } })).toEqual(['timeline lacks setTimeRange']);
    expect(broken({ timeline: { ...timeline, progress: 0.5 } })).toEqual(['timeline has progress but not as methods']);
    expect(broken({ requestRender: 2 })).toEqual(['requestRender is not a function']);
    expect(broken({ dems: null })).toEqual(['dems is not an object']);
    expect(broken({ ui: {} })).toEqual(['undeclared ui']);
    // A service made on first use is not read
    const lazy = fakeHost();
    Object.defineProperty(lazy, 'dems', {
        get() {
            throw new Error('read');
        },
    });
    expect(hostProblems(lazy)).toEqual([]);
});

test("createHost gives an app's state through the contract, each read when asked", async ({ page }) => {
    await openHarness(page);
    const r = await page.evaluate(async () => {
        const THREE = await import('three');
        const { createHost } = await import('../../src/app/Host.js');
        const { hostProblems } = await import('../../src/app/HostContract.js');
        const view = { lonMin: -10, lonMax: 10, latMin: 30, latMax: 50, scaleX: 2, scaleZ: 2 };
        const app = {
            scene: new THREE.Scene(),
            currentProjection: 'planar',
            viewportManager: { getSubRectDims: () => view },
            elevationExaggerationSurface: 103,
            elevationExaggerationDepth: 250,
        };
        const host = createHost(app);
        const problems = hostProblems(host);
        const before = {
            projection: host.projection(),
            exaggeration: host.exaggeration(),
            depthReference: host.depthReference(),
            seabedMasking: host.seabedMasking(),
            progress: host.timeline.progress(),
        };
        const ref = { levelsKm: [5, 2815], topM: -5000, bottomM: -2815000 };
        Object.assign(app, {
            currentProjection: 'spherical',
            elevationExaggerationDepth: 500,
            volumeDepthReference: () => ref,
            seabedMaskingEnabled: false,
            timelineAnimator: { progress: 0.25 },
        });
        const after = {
            projection: host.projection(),
            exaggeration: host.exaggeration(),
            depthReference: host.depthReference() === ref,
            seabedMasking: host.seabedMasking(),
            progress: host.timeline.progress(),
            view: host.view() === view,
        };
        return { problems, engineMade: 'demEngine' in app, before, after };
    });
    expect(r.problems).toEqual([]);
    // Judging the host made no DEM engine (made on first use)
    expect(r.engineMade).toBe(false);
    expect(r.before).toEqual({
        projection: 'planar',
        exaggeration: { surface: 103, depth: 250 },
        depthReference: null,
        seabedMasking: true,
        progress: 0,
    });
    expect(r.after).toEqual({
        projection: 'spherical',
        exaggeration: { surface: 103, depth: 500 },
        depthReference: true,
        seabedMasking: false,
        progress: 0.25,
        view: true,
    });
});

test("prism-app's layer host is createHost's and conforms", async ({ page }) => {
    test.setTimeout(120000);
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof APP !== 'undefined' && APP.datasetEventRouter != null, null, {
        timeout: 60000,
    });
    const r = await page.evaluate(async () => {
        const { hostProblems } = await import('./src/app/HostContract.js');
        const { createHost } = await import('./src/app/Host.js');
        const host = Object.getPrototypeOf(APP.layers.host);
        return {
            problems: hostProblems(APP.layers.host),
            terrain: APP.layers.host.terrain === APP.layers.terrain,
            fields: Object.keys(host).sort().join(),
            createHost: Object.keys(createHost(APP)).sort().join(),
        };
    });
    expect(r.problems).toEqual([]);
    expect(r.terrain).toBe(true);
    expect(r.fields).toBe(r.createHost);
});

test("earthquake dots stand on the host's depth reference, else at their physical depth", async ({ page }) => {
    await openHarness(page);
    const r = await page.evaluate(async () => {
        const THREE = await import('three');
        const { LayerList } = await import('../../src/layers/LayerList.js');
        const { Dataset } = await import('../../src/project/Dataset.js');
        const { metersToWorldY } = await import('../../src/utils/CoordinateTransforms.js');
        const { depthToTexFrac } = await import('../../src/utils/depthMapping.js');
        let reference = null;
        const list = new LayerList({
            scene: new THREE.Scene(),
            projection: () => 'planar',
            view: () => ({ lonMin: 0, lonMax: 40, latMin: 20, latMax: 60, scaleX: 2, scaleZ: 2 }),
            exaggeration: () => ({ surface: 1, depth: 10 }),
            depthReference: () => reference,
        });
        const layer = list.create(
            new Dataset({
                name: 'quakes',
                dataSpec: 'vector-features',
                dataMetadata: { colorQuantified: true, geoTectonicLayer: 'USGS_Global_Earthquakes' },
                localData: {
                    geomType: 'Point',
                    features: [
                        // USGS gives the depth (km) as the third coordinate
                        {
                            type: 'Feature',
                            properties: { mag: 6, time: 1 },
                            geometry: { type: 'Point', coordinates: [20, 40, 660] },
                        },
                    ],
                },
            })
        );
        await layer.ready;
        const y = () => layer.renderer.layers.get(layer.layerName).meshPoints.geometry.attributes.position.array[1];
        const physical = y();
        reference = { levelsKm: [5, 100, 410, 660, 1000, 2815], topM: -5000, bottomM: -2815000 };
        layer.renderer.refreshSeismicDepths();
        const top = metersToWorldY(reference.topM);
        const bottom = metersToWorldY(reference.bottomM);
        const f = depthToTexFrac(660, reference.levelsKm);
        const out = {
            physical,
            expectedPhysical: metersToWorldY(-660000) * 10,
            onReference: y(),
            expectedOnReference: (top + (bottom - top) * f) * 10,
        };
        list.clear();
        return out;
    });
    // Positions are Float32
    expect(r.physical).toBeCloseTo(r.expectedPhysical, 6);
    expect(r.onReference).toBeCloseTo(r.expectedOnReference, 6);
    expect(r.onReference).not.toBeCloseTo(r.physical, 3);
});

test('layers read exactly the declared host fields', () => {
    const files = [...jsFiles('src/layers'), ...jsFiles('src/modules').filter((f) => /Layer\.js$/.test(f))];
    const read = new Set();
    for (const f of files) {
        for (const m of fs.readFileSync(path.join(ROOT, f), 'utf8').matchAll(/\bhost\??\.(\w+)/g)) read.add(m[1]);
    }
    const declared = [...Object.keys(HOST_FIELDS), ...Object.keys(HOST_SERVICES), ...LIST_FIELDS];
    expect([...read].sort()).toEqual(declared.sort());
});
