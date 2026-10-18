/**
 * AppInitializer.js - The start-up of the spin-off pages the old generator
 * made: they import this file from the install and call
 * `new AppInitializer(APP, config, parts).initialize()` once they have made
 * their scene, viewport, clipping and corner labels. Their config becomes a
 * manifest (oldManifest) and boots through the shared start-up as a new
 * spin-off page's does (SpinoffPage.js), with the parts the page made. The
 * page's own menu bar gives way to the shared one; its status bar counts
 * the frames per second. Deleted once those pages are made again.
 *
 * @license MIT
 */
import { typeRegistry } from '../types/TypeRegistry.js';
import { createApp, createVolumeEngine, linkProject, linkViewport } from './App.js';
import { BUNDLED, isBundled } from './BundledData.js';
import { readBundle } from './Bundles.js';
import { createCameraMotion } from './CameraMotion.js';
import { createControlFolders, setOrbitMode } from './ControlFolders.js';
import { createGradientEditor, GradientManager } from './GradientManager.js';
import { createHover } from './Hover.js';
import { MANIFEST_FORMAT } from './Manifest.js';
import { NavigationHelpers } from './NavigationHelpers.js';
import { createPanelDock } from './PanelDock.js';
import { createPanels } from './Panels.js';
import { PRISM } from './Prism.js';
import { loadProfile, NEUTRAL_PROFILE } from './profile.js';
import { createTimeline } from './Timeline.js';
// Dataset type modules
import '../modules/tropical-signals/index.js';

/** What the page made before its AppInitializer (createScene, ClippingManager); createApp() would clear them */
const PAGE_MADE = Object.freeze(['renderer', 'scene', 'camera', 'controls', 'labelRenderer', 'clipping']);

const EDGES = Object.freeze(['left', 'right', 'top', 'bottom']);

export class AppInitializer {
    /**
     * @param {Object} APP - The page's app (window.APP), its scene made (createScene)
     * @param {Object} config - The page's spin-off config (oldManifest)
     * @param {Object} parts - What the page made: {viewportManager,
     *   clippingManager, cornerLabels} (its gradientManager and layerSync go unused)
     */
    constructor(APP, config, parts) {
        this.APP = APP;
        this.config = config;
        this.parts = parts;
    }

    /** Boot the page's config with the parts it made. */
    async initialize() {
        const made = Object.fromEntries(PAGE_MADE.map((key) => [key, this.APP[key]]));
        const app = createApp();
        Object.assign(app, made);
        // Signed by the manifest's profile once it is read (Prism.js)
        app.profile = NEUTRAL_PROFILE;
        const { viewportManager, clippingManager, cornerLabels: labels } = this.parts;
        app.viewportManager = viewportManager;
        app.clippingManager = clippingManager;
        const viewLinks = linkViewport(app, { labels });

        setOrbitMode(app, 'Standard');
        const motion = createCameraMotion(app);
        app.switchCameraView = motion.switchView;
        app.animateCameraTo = motion.animateTo;
        app.setOrthographicMode = motion.setOrthographic;
        app.updateOrthoCameraFrustum = motion.orthoFrustum;
        app.navigationHelpers = new NavigationHelpers(app);
        GradientManager.ensureTooltipDOM();
        // The shared menu bar takes the place of the page's own
        document.getElementById('menu-bar')?.remove();
        // The page's scene follows the window's size (createScene)
        const resize = () => window.dispatchEvent(new Event('resize'));

        // Signed by the install's deployment profile: old pages carry none
        const manifest = await oldManifest(this.config);
        manifest.profile ??= await loadProfile();

        let hover = null;
        let panels = null;
        let dock = null;
        let timeline = null;

        await PRISM.boot(manifest, {
            app,
            steps: {
                begin() {
                    createGradientEditor(app);
                    createVolumeEngine(app);
                },
                scene() {
                    hover = createHover(app);
                    createControlFolders(app, {
                        motion,
                        pivot: hover.pivot,
                        labels,
                        labelsChanged: viewLinks.updateLabels,
                    });
                    panels = createPanels(app);
                    dock = createPanelDock(app, { resize });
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
                },
                after: (now) => countFps(app, now),
            },
        });
    }
}

/**
 * An old page's config as a manifest (Manifest.js): each included dataset as
 * an entry, shown as old pages showed every one — read from data shipped
 * with PRISM (BundledData) it is that bundle's entry under the page's id
 * and name, else its source alone — with the control groups, controls and
 * clipping rows the page leaves out; the view it takes (camera, projection,
 * the clipping box; its data viewport is the page's ViewportManager's); the
 * last dataset selected, as old pages did; its About, menus, sections,
 * panels, timeline and dock layout (the old format read as the project's).
 * @param {Object} config - The old generator's spin-off config
 * @returns {Promise<Object>} The manifest
 */
export async function oldManifest(config) {
    const entries = [];
    const exclusions = {};
    for (const d of (config.datasets || []).filter((c) => c.included)) {
        entries.push(await oldEntry(d));
        // As spinoffManifest writes them
        const excluded = {
            groups: d.excludedGroups || [],
            controls: (d.controls || []).filter((c) => !c.included).map((c) => c.id),
            clip: d.excludedClipControls || [],
        };
        if (Object.values(excluded).some((list) => list.length)) exclusions[d.id] = excluded;
    }
    const settings = config.globalSettings || {};
    const view = {};
    if (settings.camera) {
        const { x, y, z } = settings.camera;
        view.camera = { position: [x, y, z], target: [0, 0, 0], up: [0, 1, 0] };
    }
    if (settings.projection) view.currentProjection = settings.projection;
    if (settings.clipping) view.clipping = { ...settings.clipping };
    return {
        format: MANIFEST_FORMAT,
        entries,
        view,
        select: entries.at(-1)?.id ?? null,
        profile: config.profile ?? null,
        spinoff: {
            about: config.about ?? {},
            menus: config.menus ?? {},
            sections: config.sections ?? {},
            panels: config.panels ?? {},
            exclusions,
            dockLayout: layoutState(config.dockLayout),
            timeline: config.timeline ?? null,
        },
    };
}

/** An old page's dataset as an entry: its bundle's (data/bundles/<key>.json) when its data is bundled, else its source alone; shown. */
async function oldEntry(d) {
    const key = Object.keys(BUNDLED).find((k) => isBundled({ dataSource: d.dataSource }, k));
    const bundle = key ? await readBundle(key).catch(() => null) : null;
    const entry = bundle?.entries.find((e) => isBundled(e.source, key)) ?? {
        type: typeRegistry.resolve(d.dataSpec),
        source: { dataSource: { ...d.dataSource } },
    };
    return { ...entry, id: d.id, name: d.name, state: { ...entry.state, visible: true } };
}

/** The old dock layout (edge → [{panelId, order}]) as DockManager.getLayoutState() gives it ({panelId: {edge, order}}). */
function layoutState(layout) {
    if (!layout) return null;
    const state = {};
    for (const edge of EDGES) {
        (layout[edge] || []).forEach(({ panelId, order }, i) => {
            state[panelId] = { edge, order: order ?? i };
        });
    }
    return state;
}

/** The page's frames per second (#fps-counter, rendered frames), every second */
function countFps(app, now) {
    if (now - app.lastFpsUpdate < 1000) return;
    const el = document.getElementById('fps-counter');
    if (el) el.textContent = Math.round((app.frameCount * 1000) / (now - app.lastFpsUpdate));
    app.frameCount = 0;
    app.lastFpsUpdate = now;
}
