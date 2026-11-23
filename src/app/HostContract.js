/**
 * HostContract.js - What a host gives the dataset layers.
 *
 * LayerList hands its host to every type's createLayer(dataset, host)
 * (src/layers/LayerContract.js). Every layer reads the required fields. The
 * services are optional: a layer tests for one before use and does without
 * it. A service, when given, is of its kind and has the methods it lists.
 * LayerList adds `terrain`, the reference terrain (src/layers/Terrain.js).
 */

/** Required on every host. */
export const HOST_FIELDS = Object.freeze({
    scene: 'object', // THREE.Object3D the layers add their objects to
    projection: 'function', // () → 'planar' | 'spherical'
    view: 'function', // () → {lonMin, lonMax, latMin, latMax, scaleX, scaleZ}: the data viewport and its planar size
    exaggeration: 'function', // () → {surface, depth}: above and below sea level
});

/** Optional services: their kind, the methods they must have and those they may have. */
export const HOST_SERVICES = Object.freeze({
    // register/unregister(layer) a timed layer, setTimeRange({min, max} epoch ms, {clock?}: (ms) → the
    // text shown instead of the date);
    // progress() 0..1, range() the range shown, mode() 'sync' | 'chrono'
    timeline: {
        kind: 'object',
        methods: ['register', 'unregister', 'setTimeRange'],
        optional: ['progress', 'range', 'mode'],
    },
    requestRender: { kind: 'function' }, // (frames, ms?): frames for completions that come without input, or that long
    dataChanged: { kind: 'function' }, // (datasetId): a layer's values changed; their readers follow
    // ({datasetId, key}): the item under the pointer, by its Raw Data row key (rawData rows' `_key`
    // or `_aliases`; several from the most exact to the broadest); key null: that layer's item left the pointer
    hovered: { kind: 'function' },
    status: { kind: 'function' }, // (text, level): a status line
    camera: { kind: 'function' }, // () → the camera the user sees through (screen-space sizes)
    canvas: { kind: 'function' }, // () → the canvas drawn into
    localGeoJson: { kind: 'function' }, // (datasetId, filename) → features of a GeoJSON on the user's disk
    dems: { kind: 'object' }, // the engine DEM layers share (DEMEngine); else one per scene
    volumes: { kind: 'object' }, // the engine volume layers take a slot in (VolumeRenderer); else one per scene
    depthReference: { kind: 'function' }, // () → {levelsKm, topM, bottomM} earthquake dots line up with, or null
    seabedMasking: { kind: 'function' }, // () → false when vector fields keep what lies below the sea floor
});

/** Added by LayerList to the host its layers get. */
export const LIST_FIELDS = Object.freeze(['terrain']);

const PROJECTIONS = ['planar', 'spherical'];
const VIEW_KEYS = ['lonMin', 'lonMax', 'latMin', 'latMax', 'scaleX', 'scaleZ'];

/** Own and inherited properties (LayerList's host inherits its host's): name → descriptor. */
function properties(host) {
    const found = new Map();
    for (let o = host; o && o !== Object.prototype; o = Object.getPrototypeOf(o)) {
        for (const name of Object.getOwnPropertyNames(o)) {
            if (name !== 'constructor' && !found.has(name)) found.set(name, Object.getOwnPropertyDescriptor(o, name));
        }
    }
    return found;
}

/**
 * Reads the required fields (calls projection, view and exaggeration);
 * services are judged without calling them, and one given by a getter
 * (made on first use) is not read.
 * @param {Object} host
 * @returns {string[]} Contract problems; empty when the host conforms
 */
export function hostProblems(host) {
    if (!host || typeof host !== 'object') return ['not an object'];
    const problems = [];
    for (const [name, kind] of Object.entries(HOST_FIELDS)) {
        if (host[name] == null || typeof host[name] !== kind) {
            problems.push(`missing ${kind === 'function' ? `${name}()` : name}`);
        }
    }
    if (problems.length) return problems;

    if (typeof host.scene.add !== 'function' || typeof host.scene.remove !== 'function') {
        problems.push('scene cannot add or remove objects');
    }
    const mode = host.projection();
    if (!PROJECTIONS.includes(mode)) problems.push(`projection() gives ${JSON.stringify(mode)}`);
    const view = host.view();
    const notNumbers = VIEW_KEYS.filter((k) => !Number.isFinite(view?.[k]));
    if (notNumbers.length) problems.push(`view() lacks ${notNumbers}`);
    const exag = host.exaggeration();
    if (!Number.isFinite(exag?.surface) || !Number.isFinite(exag?.depth)) {
        problems.push('exaggeration() lacks surface or depth');
    }

    const props = properties(host);
    for (const [name, service] of Object.entries(HOST_SERVICES)) {
        const d = props.get(name);
        if (!d || d.get) continue;
        const value = d.value;
        if (value == null || typeof value !== service.kind) {
            problems.push(`${name} is not ${service.kind === 'object' ? 'an object' : 'a function'}`);
            continue;
        }
        const missing = (service.methods || []).filter((m) => typeof value[m] !== 'function');
        if (missing.length) problems.push(`${name} lacks ${missing}`);
        const wrong = (service.optional || []).filter((m) => m in value && typeof value[m] !== 'function');
        if (wrong.length) problems.push(`${name} has ${wrong} but not as methods`);
    }

    for (const name of props.keys()) {
        if (!(name in HOST_FIELDS) && !(name in HOST_SERVICES) && !LIST_FIELDS.includes(name)) {
            problems.push(`undeclared ${name}`);
        }
    }
    return problems;
}
