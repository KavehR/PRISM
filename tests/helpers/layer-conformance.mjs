/**
 * Layer contract conformance, browser side (tests/unit/layer-contract.spec.mjs).
 *
 * Runs a type's layers in a small WebGL scene with a stub host, as the app
 * would, and checks what the contract promises:
 *   checkMethods    required methods; declared capabilities ⇔ implemented
 *   checkPair       (K01) two layers of one type stay independent
 *   checkAddRemove  (K03) add then remove, also mid-load, restores the scene,
 *                   renderer.info.memory and the host's timeline adapters
 *   checkOutOfView  (K06) nothing is drawn outside the data viewport, nor
 *                   in a view missing the data (unless it covers the world)
 *   checkSaveRestore (K04) a saved entry, restored, draws what the dataset
 *                   drew, its control values replayed through the bridge
 * A layer without a surface of its own (a terrain mosaic's source, drawn by
 * its terrain: `draws: false`) must draw nothing, before and after.
 * Each check resolves to a list of problems; empty means the layer conforms.
 */
import * as THREE from 'three';
import { LayerList } from '../../src/layers/LayerList.js';
import { layerProblems } from '../../src/layers/LayerContract.js';
import { typeRegistry } from '../../src/types/TypeRegistry.js';
import { packEntries, restoreEntry, saveEntry, savesItself, unpackEntries } from '../../src/project/DatasetEntries.js';
import { createBridgeForDataset } from '../../src/ui/bridges/ControlBridges.js';

const SIZE = 128; // render target, px
const FRAME_CAMERA = { x: 0, z: 0, extent: 3 }; // the planar frame spans ±1
const GRID = 2; // planar frame size (ViewportManager.getSubRectDims)
const EDGE_PX = 8; // a point sprite centred on the frame edge overhangs it
const SETTLE_MS = 8000;
const LATE_WORK_MS = 1500; // pending fetches and refresh timers

/** A view as the host computes it (getSubRectDims rule). */
export function makeView([lonMin, lonMax, latMin, latMax]) {
    const ar = (lonMax - lonMin) / (latMax - latMin);
    return {
        lonMin,
        lonMax,
        latMin,
        latMax,
        scaleX: ar > 1 ? GRID : GRID * ar,
        scaleZ: ar > 1 ? GRID / ar : GRID,
    };
}

export function createHarness() {
    const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: true });
    renderer.setSize(SIZE, SIZE, false);
    renderer.localClippingEnabled = true; // as the app (SceneFactory)
    const target = new THREE.WebGLRenderTarget(SIZE, SIZE);
    const scene = new THREE.Scene();
    // Top-down: screen right = +X (east), screen up = −Z (north).
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 1000);
    camera.up.set(0, 0, -1);

    const state = { projection: 'planar', view: makeView([-180, 180, -90, 90]) };
    const adapters = new Set();
    const host = {
        scene,
        projection: () => state.projection,
        view: () => state.view,
        exaggeration: () => ({ surface: 1, depth: 1 }),
        timeline: {
            register: (adapter) => adapters.add(adapter),
            unregister: (adapter) => adapters.delete(adapter),
            setTimeRange() {},
            progress: () => 1, // at its end: data revealed over time is all shown
        },
        status() {},
    };
    const buffer = new Uint8Array(SIZE * SIZE * 4);

    const h = {
        scene,
        host,
        state,
        /** The checks' camera (a fixture may zoom it onto small data). */
        frame: FRAME_CAMERA,
        /** How long a check waits for frames to settle (a fixture may need longer). */
        settleMs: SETTLE_MS,
        /** Render one frame seen from `cam`; RGBA pixels, row 0 = bottom. */
        render(cam = this.frame) {
            camera.left = camera.bottom = -cam.extent;
            camera.right = camera.top = cam.extent;
            camera.position.set(cam.x, 100, cam.z);
            camera.lookAt(cam.x, 0, cam.z);
            camera.updateProjectionMatrix();
            renderer.setRenderTarget(target);
            renderer.setClearColor(0x000000, 0);
            renderer.clear();
            renderer.render(scene, camera);
            renderer.readRenderTargetPixels(target, 0, 0, SIZE, SIZE, buffer);
            renderer.setRenderTarget(null);
            return buffer.slice();
        },
        memory() {
            let objects = 0;
            scene.traverse(() => objects++);
            const m = renderer.info.memory;
            return {
                objects,
                geometries: m.geometries,
                textures: m.textures,
                programs: renderer.info.programs?.length ?? 0,
                timelineAdapters: adapters.size,
            };
        },
    };
    h.render(); // allocate the target before any baseline
    return h;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const lit = (img, i) => img[i] | img[i + 1] | img[i + 2] | img[i + 3];

function litCount(img) {
    let n = 0;
    for (let i = 0; i < img.length; i += 4) if (lit(img, i)) n++;
    return n;
}

function same(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
}

/**
 * Wait until frames stop changing. By default the frame must show something
 * (and differ from `differentFrom`); null when that never happens.
 */
async function settled(h, { needLit = true, differentFrom = null } = {}) {
    const end = performance.now() + h.settleMs;
    let prev = null;
    let stableSince = 0;
    while (performance.now() < end) {
        const img = h.render();
        const ok = (!needLit || litCount(img) > 0) && !same(img, differentFrom);
        if (ok && same(img, prev)) {
            if (performance.now() - stableSince > 300) return img;
        } else {
            stableSince = performance.now();
        }
        prev = ok ? img : null;
        await sleep(50);
    }
    return null;
}

/** Camera over the scene rectangle where `view` places bounds `b`. */
function cameraOver(b, view) {
    const lonR = view.lonMax - view.lonMin;
    const latR = view.latMax - view.latMin;
    const x0 = ((b.west - view.lonMin) / lonR - 0.5) * view.scaleX;
    const x1 = ((b.east - view.lonMin) / lonR - 0.5) * view.scaleX;
    const z0 = ((view.latMax - b.north) / latR - 0.5) * view.scaleZ;
    const z1 = ((view.latMax - b.south) / latR - 0.5) * view.scaleZ;
    const extent = Math.max(x1 - x0, z1 - z0) * 0.6 + 0.1;
    return { x: (x0 + x1) / 2, z: (z0 + z1) / 2, extent };
}

/** Lit pixels seen by `cam` that lie outside the planar frame of `view`. */
function litOutsideFrame(img, cam, view) {
    const perPx = (2 * cam.extent) / SIZE;
    const halfX = view.scaleX / 2 + EDGE_PX * perPx;
    const halfZ = view.scaleZ / 2 + EDGE_PX * perPx;
    let n = 0;
    for (let py = 0; py < SIZE; py++) {
        for (let px = 0; px < SIZE; px++) {
            if (!lit(img, (py * SIZE + px) * 4)) continue;
            const x = cam.x + ((px + 0.5) / SIZE - 0.5) * 2 * cam.extent;
            const z = cam.z - ((py + 0.5) / SIZE - 0.5) * 2 * cam.extent;
            if (Math.abs(x) > halfX || Math.abs(z) > halfZ) n++;
        }
    }
    return n;
}

function boundsProblem(b) {
    const ok =
        b &&
        ['west', 'east', 'south', 'north'].every((k) => Number.isFinite(b[k])) &&
        b.south < b.north &&
        b.west !== b.east;
    return ok ? null : `getBounds() → ${JSON.stringify(b)}`;
}

function memoryDiff(label, base, now) {
    return Object.keys(base)
        .filter((k) => base[k] !== now[k])
        .map((k) => `${label}: ${k} ${base[k]} → ${now[k]}`);
}

/** Required methods, capabilities declared ⇔ implemented, bounds shape. */
export function checkMethods(h, dataset) {
    const type = typeRegistry.get(dataset.dataSpec);
    const layer = type.createLayer(dataset, h.host);
    const problems = layerProblems(layer, type, dataset);
    if (typeof layer.getBounds === 'function') {
        const p = boundsProblem(layer.getBounds());
        if (p) problems.push(p);
    }
    layer.dispose?.();
    return problems;
}

/** K01: hiding, restyling or removing one layer leaves the other unchanged. */
export async function checkPair(h, a, b, box) {
    h.state.view = makeView(box);
    const list = new LayerList(h.host);
    list.create(b);
    const onlyB = await settled(h);
    if (!onlyB) {
        list.clear();
        return ['a layer never drew in view'];
    }
    const problems = [];
    const layerA = list.create(a);
    if (!(await settled(h, { differentFrom: onlyB }))) problems.push('a second layer never drew in view');
    layerA.setOpacity(0.25);
    layerA.setRenderOrder(7);
    layerA.setVisible(false);
    const afterHide = await settled(h, { needLit: false });
    if (!same(afterHide, onlyB)) problems.push('restyling and hiding one layer changed the other');
    layerA.setVisible(true);
    list.remove(a.id);
    const afterRemove = await settled(h, { needLit: false });
    if (!same(afterRemove, onlyB)) problems.push('removing one layer changed the other');
    list.clear();
    return problems;
}

/** No surface of its own: once its data was read, the frame it leaves (nothing drawn), else null */
async function drewNothing(h) {
    await sleep(LATE_WORK_MS);
    const img = h.render();
    return litCount(img) ? null : img;
}

const NEVER_DREW = 'the layer never drew in view';
const DREW = 'a layer without a surface of its own drew';

/**
 * K03: the scene, GPU memory and timeline adapters return to baseline.
 * @param {{draws?: boolean}} [options] - false: the layer has no surface of its own
 */
export async function checkAddRemove(h, dataset, box, { draws = true } = {}) {
    h.state.view = makeView(box);
    const base = h.memory();
    const list = new LayerList(h.host);
    const problems = [];

    list.create(dataset);
    if (!(draws ? await settled(h) : await drewNothing(h))) problems.push(draws ? NEVER_DREW : DREW);
    list.remove(dataset.id);
    h.render();
    problems.push(...memoryDiff('after removal', base, h.memory()));

    list.create(dataset);
    list.remove(dataset.id);
    await sleep(LATE_WORK_MS);
    h.render();
    problems.push(...memoryDiff('after removal mid-load', base, h.memory()));
    return problems;
}

/**
 * K06: nothing drawn outside the frame; a view missing the data draws nothing.
 * @param {{worldwide?: boolean}} [options] - The data covers the world: no view misses it
 */
export async function checkOutOfView(h, dataset, box, { worldwide = false } = {}) {
    h.state.view = makeView(box);
    const list = new LayerList(h.host);
    const layer = list.create(dataset);
    if (!(await settled(h))) {
        list.clear();
        return ['the layer never drew in view'];
    }
    const problems = [];
    const b = layer.getBounds();
    const midLon = (b.west + b.east) / 2;
    const midLat = (b.south + b.north) / 2;

    const westHalf = makeView([b.west - 1, midLon, b.south - 1, b.north + 1]);
    layer.setViewport(westHalf);
    await sleep(LATE_WORK_MS);
    for (const cam of [h.frame, cameraOver(b, westHalf)]) {
        const n = litOutsideFrame(h.render(cam), cam, westHalf);
        if (n) problems.push(`view over half the data: ${n} px drawn outside the frame`);
    }

    if (worldwide) {
        list.clear();
        return problems;
    }
    const lon = midLon > 0 ? -170 : 160;
    const lat = midLat > 0 ? -80 : 70;
    const away = makeView([lon, lon + 10, lat, lat + 10]);
    layer.setViewport(away);
    await sleep(LATE_WORK_MS);
    const cams = [h.frame, cameraOver(b, away)];
    for (const cam of cams) {
        const n = litCount(h.render(cam));
        if (n) problems.push(`view missing the data: ${n} px drawn`);
    }
    layer.setVisible(true);
    layer.setProjection('planar');
    for (const cam of cams) {
        const n = litCount(h.render(cam));
        if (n) problems.push(`view missing the data, after setVisible + setProjection: ${n} px drawn`);
    }
    list.clear();
    return problems;
}

/**
 * K04 (types that save themselves): set the opacity control, save the
 * dataset's entry, remove it, restore the entry; the layer must draw the same.
 * @param {{draws?: boolean}} [options] - false: the layer has no surface of its own (drawn nothing, restored the same)
 */
export async function checkSaveRestore(h, dataset, box, { draws = true } = {}) {
    if (!savesItself(dataset)) return [];
    h.state.view = makeView(box);
    const list = new LayerList(h.host);
    const datasets = new Map();
    const projectManager = { addDataset: (ds) => datasets.set(ds.id, ds), getDataset: (id) => datasets.get(id) };
    const bridgeFor = (ds) => createBridgeForDataset({ layers: list, projectManager }, ds);
    list.create(dataset);
    projectManager.addDataset(dataset);
    if (
        typeRegistry
            .get(dataset.dataSpec)
            .controls(dataset)
            .some((c) => c.id === 'opacity')
    ) {
        bridgeFor(dataset).applyValue('opacity', 0.6);
    }
    const before = draws ? await settled(h) : await drewNothing(h);
    if (!before) {
        list.clear();
        return [draws ? NEVER_DREW : DREW];
    }
    // Through a project file: JSON, embedded data as files.
    const { entries, files } = packEntries([saveEntry(dataset)]);
    const [entry] = unpackEntries(JSON.parse(JSON.stringify(entries)), files);
    list.remove(dataset.id);
    const restored = restoreEntry(entry, { projectManager, layers: list, bridgeFor });
    const problems = [];
    if (restored.id !== dataset.id || restored.name !== dataset.name) problems.push('restored id or name differs');
    const after = draws ? await settled(h) : await drewNothing(h);
    if (!same(after, before)) problems.push('the restored layer draws differently');
    list.clear();
    return problems;
}
