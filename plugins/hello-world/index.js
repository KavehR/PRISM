/**
 * Hello world's light entry: PRISM's plugin example. A plugin is a folder
 * plugins/<id>/ that data/plugins.json names: prism-app imports its index.js
 * at start (src/app/Plugins.js), unless it is off in this browser: switched
 * off in Logo > Plugin Manager…, which shows its plugin.json's name, or listed
 * off by the install and not ticked there (this one, by default). It registers its
 * types as it loads, and may export
 *   menu      a top-level menu, shown before About
 *   onAction  (action, item, app): what its menu's items do
 *   load      (scope): its scope for this load, whose cleanups run at switch-off
 *   unload    (app): switched off in the page, it undoes what it did (false keeps it on)
 * Its type, 'hello-world', is a text over a place: an Outliner row with its
 * icon, an Opacity slider in Visualization Controls, kept in project files.
 * Hello > Say hello adds "Hello, world!" over CIESM in Monaco to the open
 * project; switched off, the row goes (its type stays registered in the page:
 * PRISM unregisters none).
 *
 * @license MIT
 */
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { PLANAR, opacityControl } from '../../src/types/common.js';
import { typeRegistry } from '../../src/types/TypeRegistry.js';
import { metersToWorldY } from '../../src/utils/CoordinateTransforms.js';

const HEIGHT_M = 1000; // the text stands this high over its place, lifted by the surface exaggeration
const PAD_DEG = 0.5; // a point's bounds: a box around it

// The row Say hello adds, an entry as project files and manifests hold them
const HELLO = {
    type: 'hello-world',
    id: 'hello-world',
    name: 'Hello world',
    source: { dataMetadata: { text: 'Hello, world!', lon: 7.4246, lat: 43.7384 } },
    state: { visible: true, opacity: 1 },
};

typeRegistry.register({
    id: 'hello-world',
    label: 'Hello world',
    projections: PLANAR,
    // Visualization Controls: one slider, its value kept on the dataset (valueKey) and saved
    controls: () => [opacityControl(1)],
    // A control's value to the dataset's layer
    bridge: (app, datasetId) => ({
        applyValue(controlId, value) {
            if (controlId === 'opacity') app.layers.get(datasetId)?.setOpacity(value);
        },
    }),
    createLayer: createHelloLayer,
    // An entry's source: its text and place; restored, the dataset's options
    save: (ds) => ({
        dataMetadata: { text: ds.dataMetadata.text, lon: ds.dataMetadata.lon, lat: ds.dataMetadata.lat },
    }),
    restore: ({ id, name, type, source }) => ({ id, name, dataSpec: type, ...source }),
    outliner: { icon: { char: '✦', color: '#4fc3f7' } },
});

/**
 * A text over a place: a label (CSS2D) in the planar frame, hidden while its
 * place is outside the data viewport (src/layers/LayerContract.js).
 * @param {Object} dataset - dataMetadata {text, lon, lat}
 * @param {Object} host - scene, view(), exaggeration() (src/app/HostContract.js)
 * @returns {Object} The layer
 */
function createHelloLayer(dataset, host) {
    const { text, lon, lat } = dataset.dataMetadata;
    const element = document.createElement('div');
    element.className = 'hello-world-label';
    element.style.cssText =
        'margin-bottom: 8px; padding: 4px 10px; color: #fff; font: 600 18px system-ui, sans-serif; white-space: nowrap;' +
        ' background: rgba(10, 10, 21, 0.8); border: 1px solid #4fc3f7; border-radius: 4px; pointer-events: none;';
    element.textContent = text;
    const label = new CSS2DObject(element);
    label.center.set(0.5, 1); // the text above its place
    host.scene.add(label);

    let visible = true;
    let view = host.view();
    let surfaceExag = host.exaggeration().surface;

    function place() {
        const { lonMin, lonMax, latMin, latMax, scaleX, scaleZ } = view;
        label.position.set(
            ((lon - lonMin) / (lonMax - lonMin) - 0.5) * scaleX,
            metersToWorldY(HEIGHT_M * surfaceExag),
            ((latMax - lat) / (latMax - latMin) - 0.5) * scaleZ
        );
        // Nothing outside the data viewport
        label.visible = visible && lon >= lonMin && lon <= lonMax && lat >= latMin && lat <= latMax;
    }
    place();

    return {
        setVisible(on) {
            visible = on;
            place();
        },
        // Planar only (its registration's projections): on the globe LayerList hides it
        setProjection() {},
        setViewport(v) {
            view = v;
            place();
        },
        setExaggeration(surface) {
            surfaceExag = surface;
            place();
        },
        setOpacity(opacity) {
            element.style.opacity = String(opacity);
        },
        // A label is drawn over the scene
        setRenderOrder() {},
        getBounds: () => ({ west: lon - PAD_DEG, east: lon + PAD_DEG, south: lat - PAD_DEG, north: lat + PAD_DEG }),
        dispose() {
            host.scene.remove(label); // its element leaves the page with it
        },
    };
}

/** PRISM's top-level Hello menu, shown before About */
export const menu = {
    id: 'hello-world',
    label: 'Hello',
    items: [{ id: 'hello-say', label: 'Say hello', action: 'hello:say' }],
};

/** Hello > Say hello: the row added to the open project (once: an id the project has is skipped), then selected */
export async function onAction(action, item, app) {
    if (action !== 'hello:say') return;
    await app.bundles.restore(HELLO.name, [HELLO]);
    if (app.projectManager.getDataset(HELLO.id)) app.projectManager.setActiveDataset(HELLO.id);
}

/** Switched off in Logo > Plugin Manager…: its row leaves the project, its layer with it */
export function unload(app) {
    if (app.projectManager.getDataset(HELLO.id)) app.projectManager.removeDataset(HELLO.id);
}
