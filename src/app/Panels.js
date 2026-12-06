/**
 * Panels.js - The optional panels and the menu bar that opens them. The
 * panels, each hidden until opened: the Performance Monitor (with the GPU's
 * figures and the video memory the layers hold), Data Analysis, the Legend,
 * Raw Data and History. The menu bar does what any page can (each panel, the
 * Outliner, Visualization Controls, the timeline, the gradient editor, full
 * screen, About, undo and redo) and the actions its page hands over. A spin-off's manifest turns panels
 * off (panelsOf) and keeps the menus its author chose, showing only what its
 * page can do (spinoffMenus).
 */
import * as THREE from 'three';
import { demLayers } from '../layers/DemLayer.js';
import { fieldLayers } from '../layers/FieldLayer.js';
import { volumeLayers } from '../layers/VolumeLayer.js';
import { linkProjectHistory } from '../history/historyKinds.js';
import { HistoryEvents, projectHistory } from '../history/ProjectHistory.js';
import { showAboutSplash } from '../ui/components/AboutSplash.js';
import { DEFAULT_MENUS, MenuBar } from '../ui/components/MenuBar.js';
import { PerformanceMonitor } from '../ui/components/PerformanceMonitor.js';
import { DataAnalysisPanel } from '../ui/panels/DataAnalysisPanel.js';
import { HistoryPanel } from '../ui/panels/HistoryPanel.js';
import { LegendPanel } from '../ui/panels/LegendPanel.js';
import { RawDataPanel } from '../ui/panels/RawDataPanel.js';
import { eventBus } from '../utils/EventBus.js';
import { createLogger } from '../utils/Logger.js';
import { aboutParagraphs, spinoffAboutParagraphs, spinoffTitle } from './profile.js';
import { toggleTimeline } from './Timeline.js';

const log = createLogger('Panels');

/** The optional panels, by their manifest key (spinoff.panels) */
const PANELS = Object.freeze(['perfMonitor', 'dataAnalysis', 'legend', 'rawData', 'history']);

/**
 * The optional panels a manifest's page has: every one, but those a
 * spin-off's manifest turns off (spinoff.panels[key] === false).
 * @param {Object} [manifest] - As read (Manifest.js)
 * @returns {{perfMonitor: boolean, dataAnalysis: boolean, legend: boolean, rawData: boolean, history: boolean}}
 */
export function panelsOf(manifest) {
    const chosen = manifest?.spinoff?.panels ?? {};
    return Object.fromEntries(PANELS.map((key) => [key, chosen[key] !== false]));
}

/**
 * A spin-off's menus: the app's as its author left them (spinoff.menus: a
 * menu {included: false} out, an item {items: {[action]: false}} out), never
 * the logo menu or Create > Spin-off, and only the items its page can do; a
 * menu left without items goes. No menu bar when its Menus section is off or
 * no menu is left (the dock then starts at the top edge), no About item when
 * its About section is off.
 * @param {Object} spinoff - The manifest's spinoff block
 * @param {Function} can - (action) => whether the page can do it
 * @param {string} [title] - The spin-off's title: its About item reads "About <title>"
 * @returns {Object|null} Every menu by id, null for one left out (MenuBar
 *   menus); null for no menu bar
 */
export function spinoffMenus(spinoff, can, title) {
    if (spinoff.sections?.menus === false) return null;
    const chosen = spinoff.menus ?? {};
    const aboutOff = spinoff.sections?.about === false;
    const labelled = (item) => (title && item.action === 'about:dialog' ? { ...item, label: `About ${title}` } : item);
    const menus = {};
    for (const [id, menu] of Object.entries(DEFAULT_MENUS)) {
        const pick = chosen[id];
        const kept = (item) =>
            item.type === 'separator' ||
            (!item.disabled &&
                item.action !== 'create:spinoff' &&
                !(aboutOff && item.action === 'about:dialog') &&
                pick?.items?.[item.action] !== false &&
                can(item.action));
        const items = menu.isLogo || pick?.included === false ? [] : separated(menu.items.filter(kept));
        menus[id] = items.length ? { ...menu, items: items.map(labelled) } : null;
    }
    return Object.values(menus).some(Boolean) ? menus : null;
}

/** Separators only between items: none first, last or twice */
function separated(items) {
    const out = [];
    for (const item of items) {
        if (item.type === 'separator' && (!out.length || out.at(-1).type === 'separator')) continue;
        out.push(item);
    }
    while (out.at(-1)?.type === 'separator') out.pop();
    return out;
}

/**
 * Make the page's optional panels (hidden) and its menu bar (app.menuBar,
 * its actions app.menuActions).
 * @param {Object} app - renderer, controlPanel, profile, manifest,
 *   projectManager, and what the panels read (DataAnalysisPanel,
 *   RawDataPanel); outlinerPanel, timelinePanel, restoreVolumeGradient when
 *   the page has them
 * @param {Object} [page]
 * @param {Object} [page.menus] - The page's own menus by id (the app's Examples)
 * @param {Object} [page.actions] - The page's own menu actions, {action: (item) => void}
 * @returns {{tick: Function}} tick() for every rendered frame
 */
export function createPanels(app, page = {}) {
    const has = panelsOf(app.manifest);

    // What any page can do (the gradient editor where the page has one), then the page's own
    const actions = {
        'edit:undo': () => projectHistory.undo(),
        'edit:redo': () => projectHistory.redo(),
        'window:outliner': () => app.outlinerPanel?.toggle(),
        'window:controls': () => app.controlPanel?.toggle(),
        'window:timeline': () => toggleTimeline(app),
        ...(app.restoreVolumeGradient && { 'window:gradient': () => app.restoreVolumeGradient() }),
        'window:fullscreen': toggleFullscreen,
        // The app's own start; a spin-off starts as its author left it
        ...(!app.manifest?.spinoff && {
            'window:reset-layout': () => app.dockManager?.resetLayout({ open: [app.outlinerPanel, app.controlPanel] }),
        }),
        'about:prism': () => showAbout(app),
        'about:dialog': () => showAbout(app),
        ...(has.perfMonitor && { 'window:performance': () => app.perfMonitor.toggle() }),
        ...(has.dataAnalysis && { 'window:analysis': () => app.dataAnalysisPanel.toggle() }),
        ...(has.legend && { 'window:legend': () => app.legendPanel.toggle() }),
        ...(has.rawData && { 'window:raw-data': () => app.rawDataPanel.toggle() }),
        ...(has.history && { 'window:history': () => app.historyPanel.toggle() }),
        ...page.actions,
    };
    // The menu bar's actions by name: a plugin switched on later adds its own (Plugins.js)
    app.menuActions = actions;

    // The app's menus, with the page's own; a spin-off's as its author chose
    const spinoff = app.manifest?.spinoff;
    const menus = spinoff
        ? spinoffMenus(spinoff, (action) => action in actions, spinoffTitle(app.profile, spinoff.about))
        : (page.menus ?? {});
    if (menus) {
        // The logo animated where the profile gives a video of it (PRISM's own), else its picture
        app.menuBar = new MenuBar({
            logoUrl: app.profile.logo.menu,
            logoVideo: app.profile.logo.menuVideo,
            name: app.profile.name,
            menus,
        });
        app.menuBar.mount(document.body);
        app.menuBar.on('action', ({ action, item }) => {
            log.debug('Menu action:', action);
            if (actions[action]) actions[action](item);
            else log.debug('Unhandled action:', action);
        });
    }
    linkHistory(app);

    if (has.perfMonitor) {
        app.perfMonitor = new PerformanceMonitor({ position: 'top-right', mode: 'all' });
        app.perfMonitor.mount(document.body);
        app.perfMonitor.hide(); // Hidden by default
        app.perfMonitor.setWebGLContext(app.renderer.getContext(), app.renderer);
        trackVRAM(app);
    }
    if (has.dataAnalysis) app.dataAnalysisPanel = new DataAnalysisPanel(document.body, { APP: app });
    if (has.legend) app.legendPanel = new LegendPanel(document.body);
    if (has.rawData) app.rawDataPanel = new RawDataPanel(document.body, { APP: app });
    // With its Convert to Tutorial button where the page converts (prism-app)
    if (has.history) {
        app.historyPanel = new HistoryPanel(document.body, projectHistory, {
            onConvert: actions['file:convert-tutorial'] ?? null,
        });
    }

    return {
        /** A rendered frame: the Data Analysis sting gizmo keeps its size on screen */
        tick: () => app.dataAnalysisPanel?.updateGizmoScale(),
    };
}

/** The longest step name an Edit menu item shows */
const MENU_LABEL_MAX = 48;

/** Whether an element takes typed text (its own undo there) */
const TEXT_INPUTS = new Set(['text', 'number', 'search', 'email', 'url', 'password', 'tel', 'date', 'time']);
const typesText = (el) =>
    !!el && (el.isContentEditable || el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && TEXT_INPUTS.has(el.type)));

/**
 * Edit > Undo / Redo follow the project's one history (Kaveh 2026-11-29, "One
 * for the project"): lit while it has a step to undo or redo, named after it
 * ("Undo Opacity 1 → 0.6 (GEBCO 2026)"); Ctrl+Z undoes, Ctrl+Y or
 * Ctrl+Shift+Z redoes (Cmd on a Mac), anywhere but in a text field, which
 * keeps its own undo (a slider just dragged keeps the focus: it undoes).
 */
function linkHistory(app, history = projectHistory) {
    linkProjectHistory(app, history);
    const short = (text) => (text.length > MENU_LABEL_MAX ? `${text.slice(0, MENU_LABEL_MAX - 1)}…` : text);
    const show = (state) => {
        const bar = app.menuBar;
        if (!bar) return;
        bar.setItemEnabled('edit:undo', state.canUndo);
        bar.setItemEnabled('edit:redo', state.canRedo);
        bar.setItemLabel('edit:undo', state.canUndo ? `Undo ${short(state.undoLabel)}` : 'Undo');
        bar.setItemLabel('edit:redo', state.canRedo ? `Redo ${short(state.redoLabel)}` : 'Redo');
    };
    eventBus.on(HistoryEvents.CHANGED, ({ state }) => show(state));
    show(history.state());
    const mac = navigator.platform.indexOf('Mac') !== -1;
    document.addEventListener('keydown', (e) => {
        if (!(mac ? e.metaKey : e.ctrlKey) || e.altKey) return;
        const key = e.key.toLowerCase();
        if ((key !== 'z' && key !== 'y') || typesText(document.activeElement)) return;
        e.preventDefault();
        if (key === 'y' || e.shiftKey) history.redo();
        else history.undo();
    });
}

/** Full screen, or back */
function toggleFullscreen() {
    if (document.fullscreenElement) {
        document.exitFullscreen();
    } else {
        document.documentElement.requestFullscreen();
    }
}

/**
 * About: the deployment profile's paragraphs, a spin-off's title and credits first (profile.js), in the start's splash
 * with its animated logo (AboutSplash.js; Kaveh 2026-12-04, "Ajoute le logo animé de PRISM dans les About PRISM
 * splashes")
 */
function showAbout(app) {
    const spinoff = app.manifest?.spinoff;
    const paragraphs = spinoff ? spinoffAboutParagraphs(app.profile, spinoff.about) : aboutParagraphs(app.profile);
    showAboutSplash(app.profile, paragraphs);
}

/**
 * Wire VRAM tracking callback — the performance monitor calls this
 * every stats cycle (~100ms) to refresh GPU allocation data.
 */
function trackVRAM(app) {
    const pm = app.perfMonitor;
    if (!pm) return;
    pm._vramCallback = () => {
        // DEM atlas (one, shared by every DEM) + displacement textures
        const atlas = app.demEngine?.atlas;
        pm.reportVRAM('dem-atlas', atlas ? atlas.maxLayers * atlas.layerSize * atlas.layerSize * 4 : 0);
        let disp = 0;
        for (const layer of demLayers(app)) {
            const dm = layer.renderer.planeMaterial?.uniforms?.displacementMap?.value;
            if (dm?.image) disp += dm.image.width * dm.image.height * 4;
        }
        pm.reportVRAM('dem-disp', disp);

        // Volume textures (planar + spherical), every volume
        {
            const bytes = (tex) => {
                const img = tex?.image;
                if (!img) return 0;
                const bpp = tex.type === THREE.FloatType ? 4 : tex.type === THREE.HalfFloatType ? 2 : 1;
                const channels = tex.format === THREE.RGBAFormat ? 4 : tex.format === THREE.RedFormat ? 1 : 4;
                return img.width * img.height * (img.depth || 1) * bpp * channels;
            };
            let planar = 0;
            let spherical = 0;
            for (const layer of volumeLayers(app)) {
                planar += bytes(layer.planarTex);
                spherical += bytes(layer.sphericalTex);
            }
            pm.reportVRAM('vol-planar', planar);
            pm.reportVRAM('vol-spherical', spherical);
        }

        // 2-D field value textures
        pm.reportVRAM(
            'field-values',
            fieldLayers(app).reduce((sum, layer) => sum + layer.textureBytes, 0)
        );

        // DEM plane geometry (vertex buffers)
        let geomBytes = 0;
        for (const layer of demLayers(app)) {
            const geometry = layer.renderer.planeMesh?.geometry;
            if (!geometry) continue;
            for (const a of Object.values(geometry.attributes)) {
                geomBytes += a.count * a.itemSize * (a.array?.BYTES_PER_ELEMENT || 4);
            }
            const idx = geometry.index;
            if (idx) geomBytes += idx.count * (idx.array?.BYTES_PER_ELEMENT || 2);
        }
        pm.reportVRAM('dem-geom', geomBytes);
    };
}
