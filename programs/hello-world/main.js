/**
 * main.js - PRISM's Hello world: a page of its own on PRISM's API, in four
 * steps.
 *   1. The app and its scene: the state every PRISM page shares (App.js),
 *      the data viewport (ViewportManager.js), the 3D scene (SceneFactory.js).
 *   2. A dataset type of its own (TypeRegistry.js): what PRISM knows of a
 *      'hello' dataset: its projections, its controls, how an entry saves and
 *      restores it, its layer.
 *   3. Its layer: the eight methods every layer has (src/layers/LayerContract.js),
 *      driven by the host (src/app/HostContract.js) with the data viewport, the
 *      projection and the exaggeration.
 *   4. What it boots (PRISM.boot, Prism.js): PRISM's bundled coastlines and
 *      GEBCO relief (data/bundles), and one entry of its own: "Hello, world!"
 *      over CIESM in Monaco.
 * Arrow keys pan the data viewport, + and - zoom it; the mouse turns the view.
 *
 * @license MIT
 */
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { createApp, linkViewport } from '../../src/app/App.js';
import { bundledDataset } from '../../src/app/BundledData.js';
import { CornerLabels } from '../../src/app/CornerLabels.js';
import { PRISM } from '../../src/app/Prism.js';
import { createScene } from '../../src/app/SceneFactory.js';
import { ViewportManager } from '../../src/app/ViewportManager.js';
import { DatasetEvents } from '../../src/project/Dataset.js';
import { PLANAR } from '../../src/types/common.js';
import { typeRegistry } from '../../src/types/TypeRegistry.js';
import { readDataHome } from '../../src/utils/appUrls.js';
import { metersToWorldY } from '../../src/utils/CoordinateTransforms.js';
import { eventBus } from '../../src/utils/EventBus.js';

// ── 1. The app and its scene ─────────────────────────────────────────
// Heavy data this install lacks (a fork's GEBCO tiles) comes from the data home: known before any data loads
await readDataHome();
const app = createApp(); // window.APP: the project, the event bus, the shared state
const viewport = new ViewportManager(app); // the data viewport: the part of the world the layers show
createScene(app); // renderer, cameras, orbit controls, lights and grid in #canvas-container
const corners = new CornerLabels(app, viewport);
// The data viewport in step with the layers and the corner labels
const viewLinks = linkViewport(app, { labels: corners });
// A dataset's eye (dataset.setVisible) reaches its layer
eventBus.on(DatasetEvents.VISIBILITY_CHANGED, ({ datasetId, visible }) => app.layers.setVisible(datasetId, visible));

// ── 2. A dataset type of its own ─────────────────────────────────────
typeRegistry.register({
    id: 'hello',
    label: 'Hello',
    projections: PLANAR,
    controls: () => [], // none in Visualization Controls (this page has none)
    createLayer: createHelloLayer,
    // An entry's source: its text and place; restored, the dataset's options
    save: (ds) => ({
        dataMetadata: { text: ds.dataMetadata.text, lon: ds.dataMetadata.lon, lat: ds.dataMetadata.lat },
    }),
    restore: ({ id, name, type, source }) => ({ id, name, dataSpec: type, ...source }),
});

// ── 3. Its layer ─────────────────────────────────────────────────────
const HEIGHT_M = 1000; // the text stands this high over its place, lifted by the surface exaggeration
const PAD_DEG = 0.5; // a point's bounds: a box around it

/**
 * A text over a place: a label (CSS2D) in the planar frame, hidden while its
 * place is outside the data viewport.
 * @param {Object} dataset - dataMetadata {text, lon, lat}
 * @param {Object} host - scene, view(), exaggeration() (HostContract.js)
 * @returns {Object} The layer (LayerContract.js)
 */
function createHelloLayer(dataset, host) {
    const { text, lon, lat } = dataset.dataMetadata;
    const element = document.createElement('div');
    element.className = 'hello-label';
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

// ── 4. What it boots ─────────────────────────────────────────────────
const caption = document.getElementById('caption');

PRISM.boot(
    {
        bundles: ['coastlines', 'gebco'],
        entries: [
            {
                type: 'hello',
                id: 'hello-world',
                name: 'Hello world',
                source: { dataMetadata: { text: 'Hello, world!', lon: 7.4246, lat: 43.7384 } },
            },
        ],
        // The Mediterranean, seen from the south
        view: {
            viewport: { lonMin: -6, lonMax: 37, latMin: 30, latMax: 46 },
            camera: { position: [0, 1.05, 1.15], target: [0, 0, 0.02], up: [0, 1, 0] },
        },
    },
    {
        app,
        steps: {
            running() {
                corners.create();
                viewport.setupKeyboardControls();
            },
            loaded() {
                // The bundle's coastlines start hidden: the HD ones shown
                bundledDataset(app.projectManager, 'coastlinesHD')?.setVisible(true);
            },
        },
        frame: { input: viewLinks.keyboard },
        failed: (error) => {
            caption.textContent = `PRISM did not start: ${error.message}`;
        },
    }
);
