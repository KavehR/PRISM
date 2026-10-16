/**
 * Host contract (D4 step 1, src/app/HostContract.js): the four required
 * fields make a host; each broken host names its problem; prism-app's
 * layer host conforms; layers read exactly the fields the contract declares.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';
import * as THREE from '../../libs/three.js-master/build/three.module.min.js';
import { HOST_FIELDS, HOST_SERVICES, LIST_FIELDS, hostProblems } from '../../src/app/HostContract.js';
import { APP_BASE } from '../helpers/app-base.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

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

test("prism-app's layer host conforms", async ({ page }) => {
    test.setTimeout(120000);
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof APP !== 'undefined' && APP.datasetEventRouter != null, null, {
        timeout: 60000,
    });
    const r = await page.evaluate(async () => {
        const { hostProblems } = await import('./src/app/HostContract.js');
        return { problems: hostProblems(APP.layers.host), terrain: APP.layers.host.terrain === APP.layers.terrain };
    });
    expect(r).toEqual({ problems: [], terrain: true });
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
