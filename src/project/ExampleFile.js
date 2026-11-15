/**
 * ExampleFile.js - An example (data/examples/<key>.prism, JSON) saved again
 * from the app, still an example: the file as it was read (its recipes, the
 * bundles its data and their texts come from, its name, description and
 * author), with the view shown now (its clipping box only when it cuts
 * something), the selected bundled dataset and the control values changed
 * since it opened (settings, by bundle and entry name, added to those it
 * had). No project entries, no panel layout. The bundle loader starts the
 * datasets from their settings (Bundles.js).
 */
import { typeRegistry } from '../types/TypeRegistry.js';
import { controlFields, getField } from '../types/common.js';
import { ownExaggeration } from './Dataset.js';

const WIDTH = 120; // a value fitting in it stays on one line
const GLOBE = Object.freeze({ lonMin: -180, lonMax: 180, latMin: -90, latMax: 90 });

/**
 * The control values of the datasets the bundles added (dataset._bundleEntry),
 * and the own exaggeration of those that keep one ("(all sync)" unticked:
 * elevation {allSync: false, surface, depth}).
 * @param {Object} projectManager
 * @returns {Object} {bundle: {entry name: {visible, elevation?, control id: value}}}
 */
export function exampleStates(projectManager) {
    const states = {};
    for (const ds of projectManager.getAllDatasets()) {
        const from = ds._bundleEntry;
        if (!from) continue;
        const own = ownExaggeration(ds);
        const state = { visible: ds.visualization?.visible !== false };
        if (own) state.elevation = { allSync: false, ...own };
        for (const [id, path] of controlFields(typeRegistry.get(ds.dataSpec), ds)) {
            const value = getField(ds, path);
            if (value !== undefined) state[id] = structuredClone(value);
        }
        (states[from.bundle] ??= {})[from.name] = state;
    }
    return states;
}

/**
 * The example to write again: as read, its settings with what changed since
 * it ran, the view and selection shown.
 * @param {{data: Object, baseline: Object}} example - As read, and its datasets' values once it ran (exampleStates)
 * @param {Object} now - exampleStates now
 * @param {{view?: Object|null, select?: string|null}} [shown] - The view, the selected dataset's bundled key
 * @returns {Object} The example file's content
 */
export function exampleFile(example, now, { view = null, select = null } = {}) {
    const data = structuredClone(example.data);
    const settings = structuredClone(data.settings ?? {});
    for (const [bundle, entries] of Object.entries(now)) {
        for (const [name, state] of Object.entries(entries)) {
            const before = example.baseline?.[bundle]?.[name] ?? {};
            // One that kept its own exaggeration follows the global pair again
            const values = before.elevation && !state.elevation ? { ...state, elevation: { allSync: true } } : state;
            for (const [id, value] of Object.entries(values)) {
                if (JSON.stringify(value) === JSON.stringify(before[id])) continue;
                ((settings[bundle] ??= {})[name] ??= {})[id] = value;
            }
        }
    }
    if (Object.keys(settings).length) data.settings = settings;
    if (view) data.view = shownView(view);
    if (select) data.select = select;
    return data;
}

/**
 * The view to write: a clipping box that cuts nothing (the arrow keys leave
 * one on the frame's edges) left out, so the example opens with none; the
 * globe's data viewport only when it is shown (on the plane the globe takes
 * it from the plane's view).
 */
function shownView(view) {
    const { clipping, globe, ...rest } = view;
    const shown = { ...rest };
    if (clipping && cuts(clipping, view)) shown.clipping = clipping;
    if (globe && view.currentProjection === 'spherical') shown.globe = globe;
    return shown;
}

/** Whether a box is narrower on a side than the frame (planar) or the globe */
function cuts(box, view) {
    const frame = view.currentProjection === 'spherical' ? GLOBE : (view.viewport ?? GLOBE);
    return box.west > frame.lonMin || box.east < frame.lonMax || box.south > frame.latMin || box.north < frame.latMax;
}

/**
 * JSON as the example files are written by hand: two-space indents, an
 * object or array on one line where it fits.
 * @param {*} value
 * @returns {string}
 */
export function formatJson(value) {
    return `${format(value, '')}\n`;
}

function format(value, indent) {
    const line = inline(value);
    if (!value || typeof value !== 'object' || indent.length + line.length <= WIDTH) return line;
    const inner = `${indent}  `;
    if (Array.isArray(value)) return `[\n${value.map((v) => inner + format(v, inner)).join(',\n')}\n${indent}]`;
    const fields = Object.entries(value).filter(([, v]) => v !== undefined);
    return `{\n${fields.map(([k, v]) => `${inner}${JSON.stringify(k)}: ${format(v, inner)}`).join(',\n')}\n${indent}}`;
}

function inline(value) {
    if (Array.isArray(value)) return `[${value.map(inline).join(', ')}]`;
    if (value && typeof value === 'object') {
        const fields = Object.entries(value).filter(([, v]) => v !== undefined);
        return fields.length ? `{ ${fields.map(([k, v]) => `${JSON.stringify(k)}: ${inline(v)}`).join(', ')} }` : '{}';
    }
    return JSON.stringify(value) ?? 'null';
}
