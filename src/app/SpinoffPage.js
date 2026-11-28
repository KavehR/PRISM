/**
 * SpinoffPage.js - A spin-off page's start-up (the page made from
 * src/ui/generators/spinoff.html loads it): the shared parts made in the
 * boot's phases as prism-app makes them, without prism-app's own (splash,
 * examples, project files, the Remote Data, Create Spin-off and Import
 * panels, lasso, Mantle Dynamics, its panel keys and developer readouts),
 * booting the manifest the page holds ('#manifest'). The types modules
 * register come with their module (Tropical Signals stations). The status
 * bar counts the frames per second; the loading message goes once every
 * dataset is in. The page's data root is the app root its manifest names
 * (data-root): its code may be a pinned release (releases/<version>/).
 */
import { createApp, createVolumeEngine, linkProject, linkViewport } from './App.js';
import { createCameraMotion } from './CameraMotion.js';
import { ClippingManager } from './ClippingManager.js';
import { createControlFolders, setOrbitMode } from './ControlFolders.js';
import { CornerLabels } from './CornerLabels.js';
import { createGradientEditor, GradientManager } from './GradientManager.js';
import { createHover } from './Hover.js';
import { NavigationHelpers } from './NavigationHelpers.js';
import { createPanelDock } from './PanelDock.js';
import { createPanels } from './Panels.js';
import { PRISM } from './Prism.js';
import { NEUTRAL_PROFILE } from './profile.js';
import { createScene } from './SceneFactory.js';
import { createTimeline } from './Timeline.js';
import { ViewportManager } from './ViewportManager.js';
import { readDataHome, setDataRoot } from '../utils/appUrls.js';
// Modules: their dataset types and volume effects
import '../modules/tropical-signals/index.js';
import '../modules/geotraces/index.js';
import '../modules/seismology/index.js';
import '../modules/names/index.js';
import '../modules/tsunami/index.js';

const root = document.getElementById('manifest')?.dataset.root;
if (root !== undefined) setDataRoot(new URL(root, location.href).href);
// Heavy data the install lacks comes from the data home: known before any data loads
await readDataHome();

const app = createApp();
// Signed by the manifest's profile once it is read (Prism.js)
app.profile = NEUTRAL_PROFILE;

const viewportManager = new ViewportManager(app);
app.viewportManager = viewportManager;
app.clippingManager = new ClippingManager(app, viewportManager);
const labels = new CornerLabels(app, viewportManager);
const viewLinks = linkViewport(app, { labels });

const { onWindowResize } = createScene(app);
setOrbitMode(app, 'Standard');
const motion = createCameraMotion(app);
app.switchCameraView = motion.switchView;
app.animateCameraTo = motion.animateTo;
app.setOrthographicMode = motion.setOrthographic;
app.updateOrthoCameraFrustum = motion.orthoFrustum;
app.navigationHelpers = new NavigationHelpers(app);
GradientManager.ensureTooltipDOM();

let hover = null;
let panels = null;
let dock = null;
let timeline = null;

PRISM.boot('#manifest', {
    app,
    steps: {
        begin() {
            createGradientEditor(app);
            createVolumeEngine(app);
        },
        scene() {
            hover = createHover(app);
            createControlFolders(app, { motion, pivot: hover.pivot, labels, labelsChanged: viewLinks.updateLabels });
            panels = createPanels(app);
            dock = createPanelDock(app, { resize: onWindowResize });
        },
        terrain() {
            timeline = createTimeline(app, { dock });
            dock.restore();
        },
        tracks() {
            linkProject(app, { timeline, labelsChanged: viewLinks.updateLabels });
        },
        running() {
            labels.create();
            viewportManager.setupKeyboardControls();
        },
        loaded() {
            app.applyExaggeration();
            document.getElementById('no-data-message')?.remove();
        },
        // Its selection made: Data Centre keeps no view of the rows the start selected as it loaded
        ready() {
            app.dataCentre?.forget();
        },
    },
    frame: {
        input() {
            viewLinks.keyboard();
            motion.update();
        },
        busy: () => motion.busy,
        draw(now) {
            panels.tick();
            hover.tick(now);
            viewLinks.overlays();
        },
        after: countFps,
    },
});

/** The status bar's frames per second (rendered frames), every second */
function countFps(now) {
    if (now - app.lastFpsUpdate < 1000) return;
    const el = document.getElementById('fps-value');
    if (el) el.textContent = Math.round((app.frameCount * 1000) / (now - app.lastFpsUpdate));
    app.frameCount = 0;
    app.lastFpsUpdate = now;
}
