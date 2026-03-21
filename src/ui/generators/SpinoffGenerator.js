/**
 * SpinoffGenerator.js — Phase 3: HTML Generation Engine
 *
 * Takes a spin-off config (from SpinoffPanel.getSpinoffConfig()) and produces
 * a standalone HTML file that can be downloaded and served independently.
 *
 * Uses /prism/ absolute base path for module imports, so the generated HTML
 * must be served from the same web server that hosts PRISM.
 *
 * @license MIT
 */

import { DataSpec } from '../../project/Dataset.js';

const BASE = '/prism/';

/**
 * SpinoffGenerator - Assembles a standalone HTML file from config
 */
export class SpinoffGenerator {
    /**
     * Generate a complete standalone HTML file from spin-off config.
     * @param {Object} config - from SpinoffPanel.getSpinoffConfig()
     * @returns {string} Complete HTML document as string
     */
    generate(config) {
        const parts = [];
        parts.push(this._doctype());
        parts.push(this._head(config));
        parts.push(this._bodyOpen(config));
        parts.push(this._libraries(config));
        parts.push(this._importMap(config));
        parts.push(this._moduleScript(config));
        parts.push(this._bodyClose());
        return parts.join('\n');
    }

    // ========================================================================
    // Helper: check if a DataSpec is included
    // ========================================================================
    _has(config, spec) {
        return config.datasets.some((d) => d.included && d.dataSpec === spec);
    }

    _included(config) {
        return config.datasets.filter((d) => d.included);
    }

    _bySpec(config, spec) {
        return config.datasets.filter((d) => d.included && d.dataSpec === spec);
    }

    _escape(str) {
        return (str || '').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }

    _escapeJS(str) {
        return (str || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n');
    }

    // ========================================================================
    // DOCTYPE
    // ========================================================================
    _doctype() {
        return '<!DOCTYPE html>\n<html lang="en">';
    }

    // ========================================================================
    // HEAD: meta, CSS links, inline styles
    // ========================================================================
    _head(config) {
        const title = this._escape(config.about?.title || 'PRISM Spin-off');
        const hasDEM = this._has(config, DataSpec.DEM_TILED);
        const hasVolume = this._has(config, DataSpec.VOLUMETRIC_3D);
        const hasTracking = this._has(config, DataSpec.TRACKING_DATA);
        const needsGradient = hasDEM || hasVolume;

        return `<head>
    <title>${title}</title>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, user-scalable=no, minimum-scale=1.0, maximum-scale=1.0">
    <link rel="stylesheet" href="${BASE}src/ui/styles/main.css">
    <link rel="stylesheet" href="${BASE}libs/grapick-master/dist/grapick.min.css">
    <link rel="stylesheet" href="${BASE}libs/jquery/jquery-ui-1.12.1.custom/jquery-ui.min.css">
    <link rel="stylesheet" href="${BASE}libs/fancytree-master/dist/skin-win8/ui.fancytree.min.css">
    <style>
        #canvas-container {
            position: fixed; top: 28px; left: 0; right: 0; bottom: 24px; overflow: hidden;
        }
        #status-bar {
            position: fixed; bottom: 0; left: 0; right: 0; height: 24px;
            background: rgba(20, 20, 35, 0.95); border-top: 1px solid #333355;
            display: flex; align-items: center; padding: 0 15px;
            font-size: 11px; color: #888; z-index: 1000;
        }
        #status-bar .status-item { margin-right: 20px; }
        #status-bar .status-value { color: #4fc3f7; }
        .no-data-message {
            position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%);
            text-align: center; color: #666;
        }
        .no-data-message h2 { color: #4fc3f7; margin-bottom: 15px; font-weight: normal; }
${needsGradient ? this._gradientCSS() : ''}
${this._menuCSS()}
${this._aboutModalCSS()}
        .corner-label {
            position: absolute; color: rgba(255,255,255,0.6); font-size: 11px;
            font-family: monospace; z-index: 100;
        }
    </style>
</head>`;
    }

    _gradientCSS() {
        return `        #gradient-editor-container {
            position: fixed; bottom: 40px; left: 50%; transform: translateX(-50%);
            width: 60vw; min-width: 300px; min-height: 80px;
            padding: 15px; padding-bottom: 45px;
            background: rgba(20, 20, 35, 0.95); border: 1px solid #333355;
            border-radius: 5px; z-index: 500; overflow: hidden;
            display: flex; flex-direction: column;
        }
        .ge-resize-handle { position: absolute; z-index: 501; }
        .ge-resize-n { top: -4px; left: 8px; right: 8px; height: 8px; cursor: n-resize; }
        .ge-resize-s { bottom: -4px; left: 8px; right: 8px; height: 8px; cursor: s-resize; }
        .ge-resize-w { left: -4px; top: 8px; bottom: 8px; width: 8px; cursor: w-resize; }
        .ge-resize-e { right: -4px; top: 8px; bottom: 8px; width: 8px; cursor: e-resize; }
        .ge-resize-nw { top: -4px; left: -4px; width: 12px; height: 12px; cursor: nw-resize; }
        .ge-resize-ne { top: -4px; right: -4px; width: 12px; height: 12px; cursor: ne-resize; }
        .ge-resize-sw { bottom: -4px; left: -4px; width: 12px; height: 12px; cursor: sw-resize; }
        .ge-resize-se { bottom: -4px; right: -4px; width: 12px; height: 12px; cursor: se-resize; }
        #gradient-editor-title {
            color: #4fc3f7; margin-bottom: 10px; font-size: 12px;
            text-align: center; cursor: move; user-select: none;
        }
        #gradient-editor {
            width: 100%; flex: 1; min-height: 30px; position: relative;
        }
        .grp-handler-close { display: none !important; }
        .grp-wrapper {
            position: absolute !important;
            top: 0 !important; left: 0 !important; right: 0 !important; bottom: 0 !important;
            height: auto !important;
        }
        .grp-handler {
            top: 50% !important; transform: translateY(-50%); width: 12px; height: 12px;
        }
        .temp-label {
            position: absolute; bottom: -18px; font-size: 9px;
            color: rgba(255,255,255,0.6); pointer-events: none; white-space: nowrap;
            transform: translateX(-50%);
        }`;
    }

    _menuCSS() {
        return `        #menu-bar {
            position: fixed; top: 0; left: 0; right: 0; height: 28px;
            background: rgba(20, 20, 35, 0.95); border-bottom: 1px solid #333355;
            display: flex; align-items: center; padding: 0 10px;
            font-size: 13px; color: #ccc; z-index: 2000;
            font-family: 'Play', sans-serif;
        }
        .menu-item {
            position: relative; padding: 4px 12px; cursor: pointer; border-radius: 3px;
        }
        .menu-item:hover { background: rgba(79, 195, 247, 0.15); }
        .menu-dropdown {
            display: none; position: absolute; top: 100%; left: 0;
            min-width: 200px; background: rgba(25, 25, 40, 0.98);
            border: 1px solid #333355; border-radius: 4px; padding: 4px 0;
            box-shadow: 0 4px 12px rgba(0,0,0,0.5); z-index: 2001;
        }
        .menu-item:hover .menu-dropdown { display: block; }
        .menu-dropdown-item {
            padding: 6px 16px; cursor: pointer; white-space: nowrap;
        }
        .menu-dropdown-item:hover { background: rgba(79, 195, 247, 0.2); color: #4fc3f7; }
        .menu-separator { height: 1px; background: #333355; margin: 4px 8px; }`;
    }

    _aboutModalCSS() {
        return `        #about-modal {
            display: none; position: fixed; top: 0; left: 0; right: 0; bottom: 0;
            background: rgba(0,0,0,0.7); z-index: 5000;
            justify-content: center; align-items: center;
        }
        #about-modal.visible { display: flex; }
        .about-content {
            background: rgba(20, 20, 35, 0.98); border: 1px solid #4fc3f7;
            border-radius: 8px; padding: 30px 40px; max-width: 500px;
            text-align: center; color: #ccc; font-family: 'Play', sans-serif;
        }
        .about-content h2 { color: #4fc3f7; margin-bottom: 15px; font-weight: normal; }
        .about-content p { margin-bottom: 10px; line-height: 1.6; font-size: 13px; }
        .about-content .close-btn {
            margin-top: 20px; padding: 8px 24px; background: #4fc3f7;
            border: none; border-radius: 4px; color: #0a0a15;
            cursor: pointer; font-family: 'Play', sans-serif; font-size: 13px;
        }`;
    }

    // ========================================================================
    // BODY: HTML elements
    // ========================================================================
    _bodyOpen(config) {
        const hasTracking = this._has(config, DataSpec.TRACKING_DATA);
        const hasDEM = this._has(config, DataSpec.DEM_TILED);
        const hasVolume = this._has(config, DataSpec.VOLUMETRIC_3D);
        const needsGradient = hasDEM || hasVolume;
        const title = this._escape(config.about?.title || 'PRISM Spin-off');
        const credits = config.about?.credits || '';
        const loadingMsg = config.about?.title || 'Spin-off';

        let html = '<body>\n';

        // Tracking tooltip
        if (hasTracking) {
            html += `    <div id="tracking-tooltip" style="
        display: none; position: fixed; pointer-events: none; z-index: 10000;
        background: rgba(12, 12, 29, 0.94); border: 1px solid #4fc3f7;
        border-radius: 6px; padding: 10px 14px; color: #e0e0e0;
        font-family: 'Play', monospace; font-size: 12px; line-height: 1.6;
        max-width: 340px; white-space: nowrap; box-shadow: 0 4px 12px rgba(0,0,0,0.5);
    "></div>\n`;
        }

        // Menu bar
        html += this._menuBarHTML(config);

        // Canvas container
        html += `    <div id="canvas-container">
        <div class="no-data-message" id="no-data-message">
            <h2>Loading ${this._escape(loadingMsg)}...</h2>
            <p>Please wait while data loads</p>
        </div>
    </div>\n`;

        // Status bar
        html += `    <div id="status-bar">
        <span class="status-item">FPS: <span class="status-value" id="fps-counter">--</span></span>
        <span class="status-item">Datasets: <span class="status-value" id="dataset-count">${this._included(config).length}</span></span>
    </div>\n`;

        // Gradient editor
        if (needsGradient) {
            html += `    <div id="gradient-editor-container" style="display: none;">
        <div class="ge-resize-handle ge-resize-n"></div>
        <div class="ge-resize-handle ge-resize-s"></div>
        <div class="ge-resize-handle ge-resize-w"></div>
        <div class="ge-resize-handle ge-resize-e"></div>
        <div class="ge-resize-handle ge-resize-nw"></div>
        <div class="ge-resize-handle ge-resize-ne"></div>
        <div class="ge-resize-handle ge-resize-sw"></div>
        <div class="ge-resize-handle ge-resize-se"></div>
        <div id="gradient-editor-title">Gradient Color Editor</div>
        <div id="gradient-editor"></div>
    </div>\n`;
        }

        // About modal
        html += `    <div id="about-modal">
        <div class="about-content">
            <h2>${title}</h2>
            <p>${this._escape(credits) || 'Generated with CIESM PRISM'}</p>
            <p style="font-size: 11px; color: #666; margin-top: 15px;">
                Powered by <a href="https://github.com/ciesm/prism" style="color: #4fc3f7;">PRISM</a>
            </p>
            <button class="close-btn" onclick="document.getElementById('about-modal').classList.remove('visible')">Close</button>
        </div>
    </div>\n`;

        // Nav info
        html +=
            '    <div id="nav-info" style="position:absolute;bottom:30px;left:10px;color:rgba(255,255,255,0.5);font-size:10px;font-family:monospace;z-index:100;"></div>\n';

        // XLSX file input (if tracking)
        if (hasTracking) {
            html += '    <input type="file" id="xlsx-file-input" accept=".xlsx,.xls,.csv" style="display:none">\n';
        }

        return html;
    }

    _menuBarHTML(config) {
        const menus = config.menus || {};
        const title = config.about?.title || 'About';

        // Menu definitions matching MenuBar.js DEFAULT_MENUS
        const menuDefs = {
            file: {
                label: 'File',
                items: [
                    { action: 'file:new', label: 'New Project' },
                    { action: 'file:open', label: 'Open Project...' },
                    { type: 'separator' },
                    { action: 'file:save', label: 'Save' },
                    { action: 'file:save-as', label: 'Save As...' },
                    { type: 'separator' },
                    { action: 'file:import', label: 'Import Data...' },
                    { action: 'file:export', label: 'Export...' },
                    { type: 'separator' },
                    { action: 'file:close', label: 'Close' },
                ],
            },
            edit: {
                label: 'Edit',
                items: [
                    { action: 'edit:undo', label: 'Undo' },
                    { action: 'edit:redo', label: 'Redo' },
                    { type: 'separator' },
                    { action: 'edit:cut', label: 'Cut' },
                    { action: 'edit:copy', label: 'Copy' },
                    { action: 'edit:paste', label: 'Paste' },
                    { action: 'edit:delete', label: 'Delete' },
                    { type: 'separator' },
                    { action: 'edit:select-all', label: 'Select All' },
                ],
            },
            create: {
                label: 'Create',
                items: [
                    { action: 'create:volume', label: 'Volume Layer' },
                    { action: 'create:dem', label: 'DEM Layer' },
                    { action: 'create:coastline', label: 'Coastline Layer' },
                    { type: 'separator' },
                    { action: 'create:annotation', label: 'Annotation' },
                    { action: 'create:measurement', label: 'Measurement' },
                ],
            },
            windows: {
                label: 'Windows',
                items: [
                    { action: 'window:outliner', label: 'Outliner' },
                    { action: 'window:timeline', label: 'Timeline' },
                    { action: 'window:history', label: 'History' },
                    { type: 'separator' },
                    { action: 'window:fullscreen', label: 'Toggle Fullscreen' },
                ],
            },
            about: {
                label: 'About',
                items: [
                    { action: 'about:docs', label: 'Documentation' },
                    { action: 'about:tutorials', label: 'Tutorials' },
                    { type: 'separator' },
                    { action: 'about:github', label: 'GitHub Repository' },
                    { action: 'about:report-issue', label: 'Report Issue...' },
                    { type: 'separator' },
                    { action: 'about:dialog', label: `About ${this._escape(title)}` },
                ],
            },
        };

        let html = '    <div id="menu-bar">\n';

        for (const [menuId, def] of Object.entries(menuDefs)) {
            const menuSel = menus[menuId];
            // Skip entire menu if unchecked
            if (menuSel && menuSel.included === false) continue;

            html += `        <div class="menu-item">${def.label}<div class="menu-dropdown">\n`;

            for (const item of def.items) {
                if (item.type === 'separator') {
                    html += '            <div class="menu-separator"></div>\n';
                    continue;
                }
                // Skip individual item if unchecked
                if (menuSel?.items && menuSel.items[item.action] === false) continue;

                html += `            <div class="menu-dropdown-item" data-action="${item.action}">${item.label}</div>\n`;
            }

            html += '        </div></div>\n';
        }

        html += '    </div>\n';
        return html;
    }

    // ========================================================================
    // LIBRARIES
    // ========================================================================
    _libraries(config) {
        const hasTracking = this._has(config, DataSpec.TRACKING_DATA);
        let html = '';
        html += `    <script src="${BASE}libs/grapick-master/dist/grapick.min.js"><\/script>\n`;
        html += `    <script src="${BASE}libs/jquery/jquery-3.6.0.min.js"><\/script>\n`;
        html += `    <script src="${BASE}libs/jquery/jquery-ui-1.12.1.custom/jquery-ui.min.js"><\/script>\n`;
        html += `    <script src="${BASE}libs/fancytree-master/dist/jquery.fancytree-all-deps.min.js"><\/script>\n`;
        if (hasTracking) {
            html += `    <script src="${BASE}libs/sheetjs/xlsx.full.min.js"><\/script>\n`;
        }
        return html;
    }

    // ========================================================================
    // IMPORT MAP
    // ========================================================================
    _importMap(config) {
        const P = `${BASE}src/`;
        const L = `${BASE}libs/`;
        const imports = {
            three: `${L}three.js-master/build/three.module.min.js`,
            'three/addons/': `${L}three.js-master/examples/jsm/`,
        };

        // Always needed
        const modules = [
            [`${P}app/ViewportManager.js`, `${P}app/ViewportManager.js?v=1`],
            [`${P}ui/components/ControlPanel.js`, `${P}ui/components/ControlPanel.js?v=6`],
            [`${P}ui/panels/OutlinerPanel.js`, `${P}ui/panels/OutlinerPanel.js?v=7`],
            [`${P}ui/mixins/DockablePanelMixin.js`, `${P}ui/mixins/DockablePanelMixin.js?v=2`],
            [`${P}ui/bridges/ControlBridges.js`, `${P}ui/bridges/ControlBridges.js?v=2`],
        ];

        if (this._has(config, DataSpec.DEM_TILED)) {
            modules.push([
                `${P}rendering/renderers/DEMTileRenderer.js`,
                `${P}rendering/renderers/DEMTileRenderer.js?v=37`,
            ]);
        }
        if (this._has(config, DataSpec.TRACKING_DATA)) {
            modules.push([
                `${P}rendering/renderers/TrackingRenderer.js`,
                `${P}rendering/renderers/TrackingRenderer.js?v=7`,
            ]);
            modules.push([`${P}data/loaders/TrackingDataLoader.js`, `${P}data/loaders/TrackingDataLoader.js?v=4`]);
            modules.push([`${P}ui/panels/TimelinePanel.js`, `${P}ui/panels/TimelinePanel.js?v=2`]);
        }
        if (this._has(config, DataSpec.VOLUMETRIC_3D)) {
            modules.push([
                `${P}rendering/renderers/VolumeRenderer.js`,
                `${P}rendering/renderers/VolumeRenderer.js?v=17`,
            ]);
        }

        for (const [from, to] of modules) {
            imports[from] = to;
        }

        const json = JSON.stringify({ imports }, null, 8);
        return `    <script type="importmap">\n    ${json}\n    <\/script>`;
    }

    // ========================================================================
    // MODULE SCRIPT: the main <script type="module"> block
    // ========================================================================
    _moduleScript(config) {
        const parts = [];
        parts.push('    <script type="module">');
        parts.push(this._imports(config));
        parts.push(this._appState(config));
        parts.push(this._coordHelpers());
        parts.push(this._clippingFunctions(config));
        parts.push(this._sceneSetup(config));
        parts.push(this._initFunctions(config));
        parts.push(this._controlPanelSetup(config));
        parts.push(this._gradientEditorSetup(config));
        parts.push(this._updateMeshScale(config));
        parts.push(this._updateDEMTrackingPosition(config));
        parts.push(this._cornerLabels());
        parts.push(this._datasetCreation(config));
        parts.push(this._eventListeners(config));
        parts.push(this._menuHandlers(config));
        parts.push(this._keyboardNavigation(config));
        parts.push(this._renderLoop(config));
        parts.push(this._initialize(config));
        parts.push('    <\/script>');
        return parts.join('\n');
    }

    // ========================================================================
    // IMPORTS
    // ========================================================================
    _imports(config) {
        const P = `${BASE}src/`;
        const hasCoast = this._has(config, DataSpec.COASTLINES);
        const hasDEM = this._has(config, DataSpec.DEM_TILED);
        const hasTracking = this._has(config, DataSpec.TRACKING_DATA);
        const hasVolume = this._has(config, DataSpec.VOLUMETRIC_3D);

        let code = `
        import * as THREE from 'three';
        import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
        import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';

        import { createLogger, setLogLevel, LogLevel } from '${P}utils/Logger.js';
        import { eventBus } from '${P}utils/EventBus.js';

        import { ControlPanel } from '${P}ui/components/ControlPanel.js';
        import { ControlFactory } from '${P}ui/components/ControlFactory.js';
        import { OutlinerPanel } from '${P}ui/panels/OutlinerPanel.js';
        import { DockManager } from '${P}ui/DockManager.js';
        import { applyDockableBehavior } from '${P}ui/mixins/DockablePanelMixin.js';
        import { createBridgeForDataset, syncGlobalControls } from '${P}ui/bridges/ControlBridges.js';
        import { ViewportManager } from '${P}app/ViewportManager.js';

        import { projectManager, ProjectEvents } from '${P}project/ProjectManager.js';
        import { Dataset, DataSpec, DatasetEvents } from '${P}project/Dataset.js';
`;

        if (hasCoast)
            code += `        import { CoastlineRenderer } from '${P}rendering/renderers/CoastlineRenderer.js';\n`;
        if (hasDEM) code += `        import { DEMTileRenderer } from '${P}rendering/renderers/DEMTileRenderer.js';\n`;
        if (hasTracking) {
            code += `        import { TrackingRenderer } from '${P}rendering/renderers/TrackingRenderer.js';\n`;
            code += `        import { TrackingDataLoader, TRACK_COLOR_PALETTE } from '${P}data/loaders/TrackingDataLoader.js';\n`;
            code += `        import { TimelinePanel, TimelineEvents } from '${P}ui/panels/TimelinePanel.js';\n`;
            code += `        import { TimelineAnimator, AnimatorEvents } from '${P}rendering/controllers/TimelineAnimator.js';\n`;
        }
        if (hasVolume) code += `        import { VolumeRenderer } from '${P}rendering/renderers/VolumeRenderer.js';\n`;

        code += `
        setLogLevel(LogLevel.DEBUG);
        const log = createLogger('SpinoffApp');
        const BASE = '${BASE}';
`;
        return code;
    }

    // ========================================================================
    // APP STATE
    // ========================================================================
    _appState(config) {
        const hasCoast = this._has(config, DataSpec.COASTLINES);
        const hasDEM = this._has(config, DataSpec.DEM_TILED);
        const hasTracking = this._has(config, DataSpec.TRACKING_DATA);
        const hasVolume = this._has(config, DataSpec.VOLUMETRIC_3D);
        const vp = config.viewport || {};

        return `
        // ====================================================================
        // APPLICATION STATE
        // ====================================================================
        window.APP = window.APP || {};
        const APP = window.APP;
        window.projectManager = projectManager;

        Object.assign(APP, {
            renderer: null, scene: null, camera: null, controls: null, labelRenderer: null,
${hasCoast ? '            coastlineRenderer: null,\n' : ''}${hasDEM ? '            demRendererGEBCO: null,\n' : ''}${hasTracking ? '            trackingRenderer: null, timelinePanel: null, timelineAnimator: null,\n' : ''}${hasVolume ? '            volumeRenderer: null,\n' : ''}
${hasCoast ? '            coastlineDatasetId: null,\n' : ''}${hasDEM ? '            gebcoDatasetId: null,\n' : ''}${hasTracking ? '            trackingDatasetId: null,\n' : ''}${hasVolume ? '            volumeDatasetId: null,\n' : ''}
            controlPanel: null, controlFactory: null, outlinerPanel: null, dockManager: null,
            gradientTexture: null, activeGradientMode: 'dem', activeDEMRenderer: null,
            running: false, frameCount: 0, lastFpsUpdate: 0,
            cornerLabels: [],
            VOLUME_SCALE: { x: 1.0, y: 0.5, z: 0.5 },
            sourceRegion: { offsetX: ${vp.offsetX || 0}, offsetY: ${vp.offsetY || 0}, offsetZ: 0, sizeX: ${vp.sizeX || 720}, sizeY: ${vp.sizeY || 360}, sizeZ: ${vp.sizeZ || vp.worldZ || 1} },
            viewportSize: { x: ${vp.sizeX || 720}, y: ${vp.sizeY || 360}, z: ${vp.sizeZ || vp.worldZ || 1} },
            WORLD_SIZE: { x: 720, y: 360, z: ${vp.worldZ || 1} },
            DATA_EXTENTS: { lonMin: -179.75, lonMax: 179.75, latMin: -89.75, latMax: 89.75 },
            keys: {}, moveSpeed: 0.5, fractionalOffsetX: 0.0, fractionalOffsetY: 0.0,
            currentView: 'persp', currentProjection: '${config.globalSettings?.projection || 'planar'}',
            _lastDEMCenter: null,
            clipping: null,
${hasTracking ? '            additionalTracking: []\n' : ''}        });
`;
    }

    // ========================================================================
    // VIEWPORT MANAGER + COORDINATE HELPERS
    // ========================================================================
    _coordHelpers() {
        return `
        // ====================================================================
        // VIEWPORT MANAGER (shared module — same code as prism-app)
        // ====================================================================
        const viewportManager = new ViewportManager(APP);
        const lonToX = (v) => viewportManager.lonToX(v);
        const latToY = (v) => viewportManager.latToY(v);
        const xToLon = (v) => viewportManager.xToLon(v);
        const yToLat = (v) => viewportManager.yToLat(v);
`;
    }

    // ========================================================================
    // CLIPPING FUNCTIONS (minimal)
    // ========================================================================
    _clippingFunctions(config) {
        const clip = config.globalSettings?.clipping || {};
        const cw = clip.west ?? -180;
        const ce = clip.east ?? 180;
        const cs = clip.south ?? -90;
        const cn = clip.north ?? 90;
        return `
        // ====================================================================
        // CLIPPING
        // ====================================================================
        function initClipping() {
            APP.clipping = {
                values: [0, 0, 0, 1, 1, 1],
                userWest: ${cw}, userEast: ${ce}, userSouth: ${cs}, userNorth: ${cn},
                topDepth: -5, bottomDepth: 2815,
                enableVolume: true, enableGEBCO: true, enableVGG: true, enableCoastlines: true
            };
        }
        APP.updateClippingUniforms = function() {
            const vals = APP.clipping.values;
            const noClip = [0, 0, 0, 1, 1, 1];

            // Volume renderer
            if (APP.volumeRenderer) {
                const vvals = APP.clipping.enableVolume ? vals : noClip;
                [APP.volumeRenderer.materialPlanar, APP.volumeRenderer.materialSpherical].forEach(mat => {
                    if (mat && mat.uniforms.clippingValues) mat.uniforms.clippingValues.value = vvals;
                });
            }

            // DEM renderers — use absolute geographic bounds
            const geo = {
                west: APP.clipping.userWest,
                east: APP.clipping.userEast,
                south: APP.clipping.userSouth,
                north: APP.clipping.userNorth
            };
            if (APP.demRendererGEBCO) APP.demRendererGEBCO.setGeoClipping(geo);
        };
`;
    }

    // ========================================================================
    // SCENE SETUP (Three.js boilerplate)
    // ========================================================================
    _sceneSetup(config) {
        const cam = config.globalSettings?.camera;
        const cx = cam?.x ?? 0;
        const cy = cam?.y ?? 0.6;
        const cz = cam?.z ?? 1.2;
        return `
        // ====================================================================
        // THREE.JS SCENE SETUP
        // ====================================================================
        function initScene() {
            APP.scene = new THREE.Scene();
            APP.scene.background = new THREE.Color(0x0c0c1d);

            APP.camera = new THREE.PerspectiveCamera(45, window.innerWidth / window.innerHeight, 0.01, 100);
            APP.camera.position.set(${cx}, ${cy}, ${cz});

            APP.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
            APP.renderer.setPixelRatio(window.devicePixelRatio);
            const container = document.getElementById('canvas-container');
            APP.renderer.setSize(container.clientWidth, container.clientHeight);
            container.appendChild(APP.renderer.domElement);

            APP.labelRenderer = new CSS2DRenderer();
            APP.labelRenderer.setSize(container.clientWidth, container.clientHeight);
            APP.labelRenderer.domElement.style.cssText = 'position: absolute; top: 0; left: 0; pointer-events: none;';
            container.appendChild(APP.labelRenderer.domElement);

            APP.controls = new OrbitControls(APP.camera, APP.renderer.domElement);
            APP.controls.enableDamping = true;
            APP.controls.dampingFactor = 0.05;
            APP.controls.minDistance = 0;
            APP.controls.maxDistance = 10;

            // Lighting
            const ambientLight = new THREE.AmbientLight(0xffffff, 0.6);
            APP.scene.add(ambientLight);
            const dirLight = new THREE.DirectionalLight(0xffffff, 0.8);
            dirLight.position.set(5, 10, 7);
            APP.scene.add(dirLight);

            // Grid helper
            const grid = new THREE.GridHelper(2, 10, 0x333355, 0x222244);
            APP.scene.add(grid);

            window.addEventListener('resize', onWindowResize);
        }

        function onWindowResize() {
            const container = document.getElementById('canvas-container');
            const w = container.clientWidth, h = container.clientHeight;
            APP.camera.aspect = w / h;
            APP.camera.updateProjectionMatrix();
            APP.renderer.setSize(w, h);
            APP.labelRenderer.setSize(w, h);
        }
`;
    }

    // ========================================================================
    // INIT FUNCTIONS (per renderer type)
    // ========================================================================
    _initFunctions(config) {
        let code = '';
        if (this._has(config, DataSpec.COASTLINES)) code += this._initCoastlines(config);
        if (this._has(config, DataSpec.DEM_TILED)) code += this._initDEM(config);
        if (this._has(config, DataSpec.TRACKING_DATA)) code += this._initTracking(config);
        if (this._has(config, DataSpec.VOLUMETRIC_3D)) code += this._initVolume(config);
        return code;
    }

    _initCoastlines(config) {
        return `
        // ====================================================================
        // COASTLINE RENDERER
        // ====================================================================
        async function initCoastlineRenderer() {
            APP.coastlineRenderer = new CoastlineRenderer(APP.scene, {
                color: 0xffffff, opacity: 0.8, lineWidth: 1.0, yOffset: 0.251
            });
            try {
                await APP.coastlineRenderer.loadData(BASE + 'data/coastlines.json');
                log.info('Coastlines data loaded');
            } catch (e) {
                log.error('Failed to load coastlines:', e);
            }
            APP.coastlineRenderer.init(APP.camera);
            APP.coastlineRenderer.setMeshScale(APP.VOLUME_SCALE.x, APP.VOLUME_SCALE.z);
            APP.coastlineRenderer.setPlanarYOffset(0.251);
            APP.coastlineRenderer.setVisible(true);
        }

        function updateCoastlines() {
            if (!APP.coastlineRenderer) return;
            const lonMin = xToLon(APP.sourceRegion.offsetX);
            const lonMax = xToLon(APP.sourceRegion.offsetX + APP.sourceRegion.sizeX - 1);
            const latMax = yToLat(APP.sourceRegion.offsetY);
            const latMin = yToLat(APP.sourceRegion.offsetY + APP.sourceRegion.sizeY - 1);
            APP.coastlineRenderer.setViewport(lonMin, lonMax, latMin, latMax);

            const lonRange = lonMax - lonMin;
            const latRange = latMax - latMin;
            const geoAR = lonRange / latRange;
            const meshAR = APP.VOLUME_SCALE.x / APP.VOLUME_SCALE.z;
            let scaleX, scaleZ;
            if (geoAR > meshAR) { scaleX = APP.VOLUME_SCALE.x; scaleZ = scaleX / geoAR; }
            else { scaleZ = APP.VOLUME_SCALE.z; scaleX = scaleZ * geoAR; }
            APP.coastlineRenderer.setMeshScale(scaleX, scaleZ);
        }
`;
    }

    _initDEM(config) {
        const demDatasets = this._bySpec(config, DataSpec.DEM_TILED);
        const gebco = demDatasets.find((d) => d.name.toLowerCase().includes('gebco'));
        if (!gebco) return '';

        const vp = config.viewport || {};
        const centerLat = vp.latMin != null && vp.latMax != null ? (vp.latMin + vp.latMax) / 2 : 34.5;
        const centerLon = vp.lonMin != null && vp.lonMax != null ? (vp.lonMin + vp.lonMax) / 2 : 33.0;

        return `
        // ====================================================================
        // DEM RENDERER (GEBCO)
        // ====================================================================
        async function initDEMRenderers() {
            APP.demRendererGEBCO = new DEMTileRenderer(APP.scene, {
                planeSize: 1024, tileSize: 256, initialZoom: 3,
                folder: BASE + '${this._escapeJS(gebco.dataSource?.tileFolder || 'data/GEBCO_2024_tile_lz4')}',
                coordinateScale: 1/1024
            });
            APP.demRendererGEBCO.init(APP.camera);
            APP.activeDEMRenderer = APP.demRendererGEBCO;

            try {
                await APP.demRendererGEBCO.loadMetadata(BASE + '${this._escapeJS(gebco.dataSource?.metadataPath || 'data/GEBCO_2024_metadata.json')}');
                APP.demRendererGEBCO.settings.rescaleY = 0.005;
                APP.demRendererGEBCO.planeMaterial.uniforms.rescaleY.value = 0.005;
                APP.demRendererGEBCO.settings.sphericalRescaleY = 0.000005;
                APP.demRendererGEBCO._baseRescaleY = 0.005;
                APP.demRendererGEBCO._baseSphericalRescaleY = 0.000005;

                // Center on viewport region from config
                APP.demRendererGEBCO.centerOnLatLon(${centerLat}, ${centerLon}, 8);
                APP.demRendererGEBCO._userZoom = 8;

                // Alignment offset for GEBCO pixel registration
                if (typeof APP.demRendererGEBCO.setAlignmentOffset === 'function') {
                    APP.demRendererGEBCO.setAlignmentOffset(-1, -1);
                }

                // Hide mesh until first viewport sync (Firefox fix)
                if (APP.demRendererGEBCO.planeMesh) {
                    APP.demRendererGEBCO.planeMesh.visible = false;
                    APP.demRendererGEBCO.planeMesh.frustumCulled = false;
                }
                APP.demRendererGEBCO._datasetVisible = true;

                // Reveal after first tile render, reset position, re-sync
                APP.demRendererGEBCO.onTilesRendered = () => {
                    const dem = APP.demRendererGEBCO;
                    if (!dem || !dem.planeMesh) return;
                    const y = dem.planeMesh.position.y;
                    dem.planeMesh.position.set(0, y, 0);
                    if (!dem.planeMesh.visible && dem._datasetVisible && APP.currentProjection === 'planar') {
                        dem.planeMesh.visible = true;
                        if (typeof updateDEMTrackingPosition === 'function') updateDEMTrackingPosition();
                    }
                };

                log.info('GEBCO DEM loaded');
            } catch (e) {
                log.error('Failed to load GEBCO:', e);
            }
        }
`;
    }

    _initTracking(config) {
        const trackDs = this._bySpec(config, DataSpec.TRACKING_DATA)[0];
        if (!trackDs) return '';
        const path = trackDs.dataSource?.path || 'data/tracking.csv';

        return `
        // ====================================================================
        // TRACKING RENDERER
        // ====================================================================
        async function initTrackingRenderer() {
            APP.trackingRenderer = new TrackingRenderer(APP.scene, { yOffset: 0.252 });
            APP.trackingRenderer.init();
            try {
                const loaded = await APP.trackingRenderer.loadData(BASE + '${this._escapeJS(path)}');
                if (loaded) {
                    APP.trackingRenderer.dataLoader = APP.trackingRenderer._dataLoader || APP.trackingRenderer.dataLoader;
                    APP.trackingRenderer.setProgress(0);
                    updateDEMTrackingPosition();
                    log.info('Tracking data loaded');
                }
            } catch (e) {
                log.error('Failed to load tracking data:', e);
            }
        }

        function initTrackingTooltip() {
            const raycaster = new THREE.Raycaster();
            raycaster.params.Points.threshold = 0.008;
            const mouse = new THREE.Vector2();
            const tooltip = document.getElementById('tracking-tooltip');
            if (!tooltip) return;

            let lastHover = 0;
            document.addEventListener('mousemove', (e) => {
                const now = Date.now();
                if (now - lastHover < 50) return;
                lastHover = now;
                if (!APP.trackingRenderer?.root?.visible) { tooltip.style.display = 'none'; return; }

                mouse.x = (e.clientX / window.innerWidth) * 2 - 1;
                mouse.y = -(e.clientY / window.innerHeight) * 2 + 1;
                raycaster.setFromCamera(mouse, APP.camera);
                raycaster.params.Points.threshold = 0.004 * APP.camera.position.length();

                const pointObjects = [];
                APP.trackingRenderer.root.traverse(c => { if (c.isPoints && c.visible) pointObjects.push(c); });
                const intersects = raycaster.intersectObjects(pointObjects, false);

                if (intersects.length === 0) { tooltip.style.display = 'none'; return; }
                const hit = intersects[0];
                const idx = hit.index;
                const parent = hit.object.parent;
                const individual = APP.trackingRenderer._individuals?.find(ind => ind.dotsMesh === hit.object);
                if (!individual || !individual.records?.[idx]) { tooltip.style.display = 'none'; return; }

                const rec = individual.records[idx];
                tooltip.innerHTML = \`<b style="color:#4fc3f7">\${individual.key}</b><br>
                    \${rec.datetime ? new Date(rec.datetime).toLocaleString() : ''}<br>
                    Lat: \${rec.lat?.toFixed(4)} Lon: \${rec.lon?.toFixed(4)}\`;
                tooltip.style.display = 'block';
                tooltip.style.left = (e.clientX + 15) + 'px';
                tooltip.style.top = (e.clientY + 15) + 'px';
            });
        }

        function initTimelineComponents() {
            APP.timelinePanel = new TimelinePanel(document.body, {
                duration: ${config.timeline?.duration || 45},
                speed: 1.0,
                onProgressChange: (progress) => {
                    if (APP.trackingRenderer) APP.trackingRenderer.setProgress(progress);
                }
            });

            if (APP.trackingRenderer?.dataLoader) {
                const timeRange = APP.trackingRenderer.dataLoader.getTimeRange();
                if (timeRange) APP.timelinePanel.setTimeRange(timeRange);
            }

            APP.timelinePanel.hide(); // Shown after datasets created
        }
`;
    }

    _initVolume(config) {
        const volDs = this._bySpec(config, DataSpec.VOLUMETRIC_3D)[0];
        if (!volDs) return '';
        const path = volDs.dataSource?.path || 'data/sat_world.bin';

        return `
        // ====================================================================
        // VOLUME RENDERER
        // ====================================================================
        function initVolumeRenderer() {
            APP.volumeRenderer = new VolumeRenderer(APP.scene, {
                projection: 'planar', steps: 150
            });
            APP.volumeRenderer.init(APP.camera);
            if (APP.gradientTexture) APP.volumeRenderer.setGradientTexture(APP.gradientTexture);
            APP.volumeRenderer.visible = false;
            log.info('VolumeRenderer initialized');
        }

        async function loadVolumeData() {
            try {
                const response = await fetch(BASE + '${this._escapeJS(path)}');
                if (!response.ok) throw new Error('HTTP ' + response.status);
                const arrayBuffer = await response.arrayBuffer();
                const headerView = new DataView(arrayBuffer);
                const dataCount = headerView.getUint32(0, true);
                const data = new Float32Array(arrayBuffer, 4);

                // Re-normalize to 0-1
                let min = Infinity, max = -Infinity;
                for (let i = 0; i < data.length; i++) {
                    if (data[i] < min) min = data[i];
                    if (data[i] > max) max = data[i];
                }
                const range = max - min;
                APP.worldData = new Float32Array(data.length);
                if (range > 0.001) {
                    for (let i = 0; i < data.length; i++) APP.worldData[i] = (data[i] - min) / range;
                } else {
                    APP.worldData.set(data);
                }

                // Set viewport via shared ViewportManager
                viewportManager.setViewportFromGeo(${config.viewport?.lonMin ?? 29}, ${config.viewport?.lonMax ?? 37}, ${config.viewport?.latMin ?? 32}, ${config.viewport?.latMax ?? 37});
                const vpData = viewportManager.extractViewportData();
                const dims = APP.viewportSize;

                APP.volumeTexture = new THREE.Data3DTexture(vpData, dims.x, dims.y, dims.z);
                APP.volumeTexture.format = THREE.RedFormat;
                APP.volumeTexture.type = THREE.FloatType;
                APP.volumeTexture.minFilter = THREE.LinearFilter;
                APP.volumeTexture.magFilter = THREE.LinearFilter;
                APP.volumeTexture.unpackAlignment = 1;
                APP.volumeTexture.needsUpdate = true;

                APP.volumeRenderer.setVolumeTexture(APP.volumeTexture);
                if (APP.volumeRenderer.root) APP.volumeRenderer.root.visible = true;
                if (APP.volumeRenderer.meshPlanar) {
                    APP.volumeRenderer.meshPlanar.visible = true;
                    APP.volumeRenderer.meshPlanar.position.set(0, 0, 0);
                }
                APP.volumeRenderer.setRangeMin(0.0);
                APP.volumeRenderer.setRangeMax(1.0);
                if (APP.gradientTexture) APP.volumeRenderer.setGradientTexture(APP.gradientTexture);
                APP.volumeRenderer.setProjection('planar');

                // Create full-world spherical texture (for projection switching)
                APP.sphericalTexture = new THREE.Data3DTexture(
                    APP.worldData, APP.WORLD_SIZE.x, APP.WORLD_SIZE.y, APP.WORLD_SIZE.z
                );
                APP.sphericalTexture.format = THREE.RedFormat;
                APP.sphericalTexture.type = THREE.FloatType;
                APP.sphericalTexture.minFilter = THREE.LinearFilter;
                APP.sphericalTexture.magFilter = THREE.LinearFilter;
                APP.sphericalTexture.unpackAlignment = 1;
                APP.sphericalTexture.needsUpdate = true;

                // Post-load alignment via shared ViewportManager
                viewportManager.updateMeshScale();
                log.info('Volume data loaded:', dims);
            } catch (e) {
                log.error('Failed to load volume data:', e);
            }
        }
`;
    }

    // ========================================================================
    // CONTROL PANEL SETUP
    // ========================================================================
    _controlPanelSetup(config) {
        return `
        // ====================================================================
        // CONTROL PANEL
        // ====================================================================
        function initControlPanel() {
            initClipping();

            APP.controlPanel = new ControlPanel({ title: 'Visualization Controls' });
            APP.controlPanel.mount(document.body);
            APP.controlFactory = new ControlFactory(APP.controlPanel);

            // View folder
            const viewFolder = APP.controlPanel.addFolder('View');
            viewFolder.addDropdown('Camera', ['Front', 'Top', 'Right', 'Left', 'Back', 'Bottom'], 'Front', (val) => {
                const presets = {
                    Front: [0, 0.3, 1.5], Top: [0, 1.5, 0.01], Right: [1.5, 0.3, 0],
                    Left: [-1.5, 0.3, 0], Back: [0, 0.3, -1.5], Bottom: [0, -1.5, 0.01]
                };
                const p = presets[val]; if (p) APP.camera.position.set(...p);
            });

            // Projection folder
            const projFolder = APP.controlPanel.addFolder('Projection');
            projFolder.addDropdown('Projection', ['Planar', 'Spherical'], 'Planar', (val) => {
                const mode = val.toLowerCase();
                APP.currentProjection = mode;
                if (APP.volumeRenderer) {
                    if (mode === 'spherical' && APP.sphericalTexture) {
                        APP.volumeRenderer.setVolumeTexture(APP.sphericalTexture);
                    } else if (mode === 'planar' && APP.volumeTexture) {
                        APP.volumeRenderer.setVolumeTexture(APP.volumeTexture);
                    }
                    APP.volumeRenderer.setProjection(mode);
                }
                if (APP.coastlineRenderer) APP.coastlineRenderer.setProjection(mode);
                if (APP.demRendererGEBCO) APP.demRendererGEBCO.setProjection(mode);
                if (APP.trackingRenderer) APP.trackingRenderer.setProjection(mode);
                // Recalculate clipping for new projection mode
                updateClippingFromGeo();
                log.info('Projection changed to:', mode);
            });

            // Geographic Clipping folder with sync checkbox
            const clipFolder = APP.controlPanel.addFolder('Geographic Clipping', false);
            clipFolder.setHeaderCheckbox(true, (checked) => {
                // Checkbox enables sync of clipping values across all datasets
                APP.clipping.enableVolume = checked;
                APP.clipping.enableGEBCO = checked;
                APP.clipping.enableVGG = checked;
                APP.clipping.enableCoastlines = checked;
                updateClippingFromGeo();
            });
            const updateClippingFromGeo = () => {
                const lonMin = xToLon(APP.sourceRegion.offsetX);
                const lonMax = xToLon(APP.sourceRegion.offsetX + APP.sourceRegion.sizeX - 1);
                const latMax = yToLat(APP.sourceRegion.offsetY);
                const latMin = yToLat(APP.sourceRegion.offsetY + APP.sourceRegion.sizeY - 1);
                if (APP.currentProjection === 'planar') {
                    APP.clipping.values[0] = Math.max(0, Math.min(1, (APP.clipping.userWest - lonMin) / (lonMax - lonMin)));
                    APP.clipping.values[3] = Math.max(0, Math.min(1, (APP.clipping.userEast - lonMin) / (lonMax - lonMin)));
                    APP.clipping.values[1] = Math.max(0, Math.min(1, (latMax - APP.clipping.userNorth) / (latMax - latMin)));
                    APP.clipping.values[4] = Math.max(0, Math.min(1, (latMax - APP.clipping.userSouth) / (latMax - latMin)));
                } else {
                    APP.clipping.values[0] = (APP.clipping.userWest + 180) / 360;
                    APP.clipping.values[3] = (APP.clipping.userEast + 180) / 360;
                    APP.clipping.values[1] = (90 - APP.clipping.userNorth) / 180;
                    APP.clipping.values[4] = (90 - APP.clipping.userSouth) / 180;
                }
                APP.clipping.values[2] = (APP.clipping.topDepth + 5) / 2820;
                APP.clipping.values[5] = (APP.clipping.bottomDepth + 5) / 2820;
                APP.updateClippingUniforms();
            };
            const cw = APP.clipping.userWest, ce = APP.clipping.userEast;
            const cs = APP.clipping.userSouth, cn = APP.clipping.userNorth;
            clipFolder.addSlider('West (°)', -180, 180, 0.1, cw, (v) => { APP.clipping.userWest = v; updateClippingFromGeo(); }, (v) => v.toFixed(2) + '°');
            clipFolder.addSlider('East (°)', -180, 180, 0.1, ce, (v) => { APP.clipping.userEast = v; updateClippingFromGeo(); }, (v) => v.toFixed(2) + '°');
            clipFolder.addSlider('South (°)', -90, 90, 0.1, cs, (v) => { APP.clipping.userSouth = v; updateClippingFromGeo(); }, (v) => v.toFixed(2) + '°');
            clipFolder.addSlider('North (°)', -90, 90, 0.1, cn, (v) => { APP.clipping.userNorth = v; updateClippingFromGeo(); }, (v) => v.toFixed(2) + '°');
            clipFolder.addSlider('Top Depth (km)', -5, 2815, 10, -5, (v) => { APP.clipping.topDepth = v; updateClippingFromGeo(); }, (v) => v.toFixed(0) + ' km');
            clipFolder.addSlider('Bottom Depth (km)', -5, 2815, 10, 2815, (v) => { APP.clipping.bottomDepth = v; updateClippingFromGeo(); }, (v) => v.toFixed(0) + ' km');
            clipFolder.addButton('Reset Clipping', () => {
                APP.clipping.userWest = -180; APP.clipping.userEast = 180;
                APP.clipping.userSouth = -90; APP.clipping.userNorth = 90;
                APP.clipping.topDepth = -5; APP.clipping.bottomDepth = 2815;
                APP.clipping.values = [0, 0, 0, 1, 1, 1];
                APP.updateClippingUniforms();
            });

            // Outliner
            APP.outlinerPanel = new OutlinerPanel(document.body);

            // Dock manager
            APP.dockManager = new DockManager('canvas-container', onWindowResize);
            APP.dockManager.registerPanel(APP.controlPanel);
            applyDockableBehavior(APP.controlPanel, APP.dockManager);
            APP.dockManager.dockPanel(APP.controlPanel, 'right');
            APP.dockManager.registerPanel(APP.outlinerPanel);
            applyDockableBehavior(APP.outlinerPanel, APP.dockManager);
        }
`;
    }

    // ========================================================================
    // GRADIENT EDITOR SETUP
    // ========================================================================
    _gradientEditorSetup(config) {
        const hasDEM = this._has(config, DataSpec.DEM_TILED);
        const hasVolume = this._has(config, DataSpec.VOLUMETRIC_3D);
        if (!hasDEM && !hasVolume) return '';
        const defaultVolumeStops =
            'linear-gradient(90deg, rgb(0,0,179) 0%, rgb(128,102,255) 14%, rgb(102,204,230) 29%, rgb(179,255,230) 43%, rgb(255,242,153) 57%, rgb(255,153,77) 71%, rgb(255,26,0) 100%)';
        const stops =
            config.gradientStops ||
            config.volumeGradient ||
            (hasDEM
                ? 'rgb(0,0,80) 0%, rgb(0,100,200) 25%, rgb(0,200,100) 50%, rgb(200,200,0) 75%, rgb(200,50,0) 100%'
                : defaultVolumeStops);

        return `
        // ====================================================================
        // GRADIENT EDITOR
        // ====================================================================
        function initGradientEditor() {
            const container = document.getElementById('gradient-editor-container');
            if (!container || typeof Grapick === 'undefined') return;

            const grapick = new Grapick({ el: '#gradient-editor' });
            APP.grapick = grapick;

            // Set default gradient
            const defaultStops = '${this._escapeJS(stops)}';
            grapick.setValue(defaultStops);

            function applyGradient() {
                // Match prism-app: use THREE.Color.lerpColors for linear RGB interpolation
                const width = 256;
                const data = new Uint8Array(width * 4);
                const handlers = grapick.getHandlers();
                if (!handlers || handlers.length === 0) return;
                const sorted = handlers.slice().sort((a, b) => a.getPosition() - b.getPosition());

                for (let i = 0; i < width; i++) {
                    const pos = (i / (width - 1)) * 100;
                    let color;
                    if (pos <= sorted[0].getPosition()) {
                        color = sorted[0].getColor();
                    } else if (pos >= sorted[sorted.length - 1].getPosition()) {
                        color = sorted[sorted.length - 1].getColor();
                    } else {
                        for (let j = 0; j < sorted.length - 1; j++) {
                            const p1 = sorted[j].getPosition(), p2 = sorted[j+1].getPosition();
                            if (pos >= p1 && pos <= p2) {
                                const t = (pos - p1) / (p2 - p1);
                                const c1 = new THREE.Color(sorted[j].getColor());
                                const c2 = new THREE.Color(sorted[j+1].getColor());
                                color = '#' + new THREE.Color().lerpColors(c1, c2, t).getHexString();
                                break;
                            }
                        }
                    }
                    const c = new THREE.Color(color);
                    data[i*4] = Math.floor(c.r * 255);
                    data[i*4+1] = Math.floor(c.g * 255);
                    data[i*4+2] = Math.floor(c.b * 255);
                    data[i*4+3] = 255;
                }

                if (!APP.gradientTexture) {
                    APP.gradientTexture = new THREE.DataTexture(data, width, 1, THREE.RGBAFormat);
                    APP.gradientTexture.minFilter = THREE.LinearFilter;
                    APP.gradientTexture.magFilter = THREE.LinearFilter;
                    APP.gradientTexture.wrapS = THREE.ClampToEdgeWrapping;
                    APP.gradientTexture.wrapT = THREE.ClampToEdgeWrapping;
                } else {
                    const existing = APP.gradientTexture.image.data;
                    for (let i = 0; i < data.length; i++) existing[i] = data[i];
                }
                APP.gradientTexture.needsUpdate = true;
                if (APP.demRendererGEBCO) APP.demRendererGEBCO.setGradientTexture(APP.gradientTexture);
                if (APP.volumeRenderer) APP.volumeRenderer.setGradientTexture(APP.gradientTexture);
            }

            function updateGradientLabels() {
                document.querySelectorAll('.temp-label').forEach(el => el.remove());
                const editorEl = document.getElementById('gradient-editor');
                const titleEl = document.getElementById('gradient-editor-title');
                if (!editorEl || !titleEl) return;
                titleEl.textContent = 'Gradient Color Editor';
                grapick.getHandlers().forEach(h => {
                    const pos = h.getPosition();
                    const label = document.createElement('div');
                    label.className = 'temp-label';
                    label.textContent = pos.toFixed(0) + '%';
                    label.style.left = pos + '%';
                    editorEl.appendChild(label);
                });
            }

            grapick.on('change', () => { applyGradient(); updateGradientLabels(); });
            grapick.on('handler:add', updateGradientLabels);
            grapick.on('handler:remove', updateGradientLabels);
            applyGradient();
            updateGradientLabels();

            // Show/hide toggle
            container.style.display = 'none';
            APP._gradientEditorVisible = false;

            // Toggle functions called by ControlBridges color_ramp handler
            APP.loadGradientForDEM = function(dem) {
                container.style.display = APP._gradientEditorVisible ? 'none' : 'flex';
                APP._gradientEditorVisible = !APP._gradientEditorVisible;
            };
            APP.restoreVolumeGradient = function() {
                container.style.display = APP._gradientEditorVisible ? 'none' : 'flex';
                APP._gradientEditorVisible = !APP._gradientEditorVisible;
            };

            // Drag/resize
            initGradientEditorDrag();
        }

        function initGradientEditorDrag() {
            const container = document.getElementById('gradient-editor-container');
            const title = document.getElementById('gradient-editor-title');
            if (!container || !title) return;

            let isDragging = false, startX, startY, startLeft, startTop;
            title.addEventListener('mousedown', (e) => {
                isDragging = true;
                const rect = container.getBoundingClientRect();
                startX = e.clientX; startY = e.clientY;
                startLeft = rect.left; startTop = rect.top;
                e.preventDefault();
            });
            document.addEventListener('mousemove', (e) => {
                if (!isDragging) return;
                container.style.left = (startLeft + e.clientX - startX) + 'px';
                container.style.top = (startTop + e.clientY - startY) + 'px';
                container.style.transform = 'none';
            });
            document.addEventListener('mouseup', () => { isDragging = false; });
        }
`;
    }

    // ========================================================================
    // UPDATE MESH SCALE (delegated to ViewportManager)
    // ========================================================================
    _updateMeshScale(config) {
        if (!this._has(config, DataSpec.VOLUMETRIC_3D)) return '';
        return `
        const updateMeshScale = () => viewportManager.updateMeshScale();
`;
    }

    // ========================================================================
    // UPDATE DEM / TRACKING POSITION
    // ========================================================================
    _updateDEMTrackingPosition(config) {
        const hasDEM = this._has(config, DataSpec.DEM_TILED);
        const hasTracking = this._has(config, DataSpec.TRACKING_DATA);
        if (!hasDEM && !hasTracking) return '';

        return `
        // ====================================================================
        // DEM / TRACKING POSITION UPDATE
        // ====================================================================
        function updateDEMTrackingPosition() {
            const lonMin = xToLon(APP.sourceRegion.offsetX);
            const lonMax = xToLon(APP.sourceRegion.offsetX + APP.sourceRegion.sizeX - 1);
            const latMax = yToLat(APP.sourceRegion.offsetY);
            const latMin = yToLat(APP.sourceRegion.offsetY + APP.sourceRegion.sizeY - 1);

            const viewportLonRange = lonMax - lonMin;
            const viewportLatRange = latMax - latMin;

            const geoAspectRatio = viewportLonRange / viewportLatRange;
            const baseAspectRatio = APP.VOLUME_SCALE.x / APP.VOLUME_SCALE.z;
            let volumeScaleX, volumeScaleZ;
            if (geoAspectRatio > baseAspectRatio) {
                volumeScaleX = APP.VOLUME_SCALE.x;
                volumeScaleZ = volumeScaleX / geoAspectRatio;
            } else {
                volumeScaleZ = APP.VOLUME_SCALE.z;
                volumeScaleX = volumeScaleZ * geoAspectRatio;
            }

            const gebcoY = 0.251;
            const viewportCenterLon = (lonMin + lonMax) / 2;
            const viewportCenterLat = (latMin + latMax) / 2;

            if (!APP._lastDEMCenter) APP._lastDEMCenter = { lat: 0, lon: 0 };
            const centerChanged = viewportCenterLat !== APP._lastDEMCenter.lat ||
                                  viewportCenterLon !== APP._lastDEMCenter.lon;

            function autoAdjustDEMZoom(dem, lonRange) {
                if (dem._userZoom === undefined) dem._userZoom = dem.zoom;
                const maxZoom = dem.getMaxZoomForCoverage(lonRange);
                const effectiveZoom = Math.min(dem._userZoom, maxZoom);
                if (effectiveZoom !== dem.zoom) {
                    dem._lastResolutionChangeTime = 0;
                    dem.setZoomForProjection(effectiveZoom);
                }
            }
${
    hasDEM
        ? `
            if (APP.demRendererGEBCO && APP.demRendererGEBCO.planeMesh && APP.demRendererGEBCO.metadata) {
                const dem = APP.demRendererGEBCO;
                autoAdjustDEMZoom(dem, viewportLonRange);

                if (centerChanged) {
                    dem.setViewportRange(viewportLonRange, viewportLatRange);
                    dem.centerOnLatLon(viewportCenterLat, viewportCenterLon);
                }

                const zoom = dem.zoom, planeSize = dem.planeSize, tileSize = dem.tileSize;
                const mosaicSize = tileSize * Math.pow(2, zoom);
                const demLonCoverage = (planeSize / mosaicSize) * 360;
                const aspectRatio = dem.metadata.width / dem.metadata.height;
                const demLatCoverage = (planeSize / mosaicSize) * 180 * aspectRatio;
                const demScaleX = volumeScaleX * (demLonCoverage / viewportLonRange);
                const demScaleZ = volumeScaleZ * (demLatCoverage / viewportLatRange);
                const effectiveScale = 1 / planeSize;

                dem.planeMesh.scale.set(demScaleX * effectiveScale, demScaleZ * effectiveScale, demScaleX * effectiveScale);

                let posX = 0, posZ = 0;
                if (typeof dem.getOffsetDelta === 'function') {
                    const delta = dem.getOffsetDelta();
                    posX = delta.dx * (demScaleX / planeSize);
                    posZ = delta.dy * (demScaleZ / planeSize);
                }
                dem.planeMesh.position.set(posX, gebcoY, posZ);

                if (typeof dem.setViewportClipping === 'function') {
                    dem.setViewportClipping(true, -volumeScaleX/2, volumeScaleX/2, -volumeScaleZ/2, volumeScaleZ/2);
                }
            }`
        : ''
}
${
    hasTracking
        ? `
            if (APP.trackingRenderer) {
                APP.trackingRenderer.setViewport(lonMin, lonMax, latMin, latMax);
                APP.trackingRenderer.setMeshScale(volumeScaleX, volumeScaleZ);
                APP.trackingRenderer.updatePositions();
            }`
        : ''
}

            if (centerChanged) APP._lastDEMCenter = { lat: viewportCenterLat, lon: viewportCenterLon };
        }
        APP.updateDEMTrackingPosition = updateDEMTrackingPosition;
`;
    }

    // ========================================================================
    // CORNER LABELS
    // ========================================================================
    _cornerLabels() {
        return `
        // ====================================================================
        // CORNER LABELS (3D CSS2DObjects that follow the grid corners)
        // ====================================================================
        function createCornerLabels() {
            APP.cornerLabels.forEach(label => APP.scene.remove(label));
            APP.cornerLabels = [];
            ['TL', 'TR', 'BL', 'BR'].forEach(name => {
                const div = document.createElement('div');
                div.className = 'corner-label';
                div.textContent = 'Loading...';
                const label = new CSS2DObject(div);
                label.userData.corner = name;
                APP.cornerLabels.push(label);
                APP.scene.add(label);
            });
            updateCornerLabels();
        }

        function updateCornerLabels() {
            if (APP.cornerLabels.length === 0) return;
            if (APP.currentProjection === 'spherical') {
                APP.cornerLabels.forEach(l => l.visible = false);
                return;
            }
            APP.cornerLabels.forEach(l => l.visible = true);

            const lonMin = xToLon(APP.sourceRegion.offsetX);
            const lonMax = xToLon(APP.sourceRegion.offsetX + APP.sourceRegion.sizeX - 1);
            const latMax = yToLat(APP.sourceRegion.offsetY);
            const latMin = yToLat(APP.sourceRegion.offsetY + APP.sourceRegion.sizeY - 1);

            const lonRange = lonMax - lonMin;
            const latRange = latMax - latMin;
            const geoAR = lonRange / latRange;
            const meshAR = APP.VOLUME_SCALE.x / APP.VOLUME_SCALE.z;
            let scaleX, scaleZ;
            if (geoAR > meshAR) { scaleX = APP.VOLUME_SCALE.x; scaleZ = scaleX / geoAR; }
            else { scaleZ = APP.VOLUME_SCALE.z; scaleX = scaleZ * geoAR; }
            const topY = APP.VOLUME_SCALE.y / 2;

            APP.cornerLabels.forEach(label => {
                const c = label.userData.corner;
                let lon, lat, x, z;
                if (c === 'TL') { lon = lonMin; lat = latMax; x = -scaleX/2; z = -scaleZ/2; }
                else if (c === 'TR') { lon = lonMax; lat = latMax; x = scaleX/2; z = -scaleZ/2; }
                else if (c === 'BL') { lon = lonMin; lat = latMin; x = -scaleX/2; z = scaleZ/2; }
                else { lon = lonMax; lat = latMin; x = scaleX/2; z = scaleZ/2; }
                label.position.set(x, topY, z);
                const lonStr = lon >= 0 ? lon.toFixed(2) + '\\u00B0E' : Math.abs(lon).toFixed(2) + '\\u00B0W';
                const latStr = lat >= 0 ? lat.toFixed(2) + '\\u00B0N' : Math.abs(lat).toFixed(2) + '\\u00B0S';
                label.element.textContent = latStr + ', ' + lonStr;
            });
        }
`;
    }

    // ========================================================================
    // DATASET CREATION
    // ========================================================================
    _datasetCreation(config) {
        let code = `
        // ====================================================================
        // DATASET CREATION
        // ====================================================================
        function createDatasets() {
`;
        for (const ds of this._included(config)) {
            const name = this._escapeJS(ds.name);
            const spec = ds.dataSpec;
            const src = ds.dataSource || {};

            code += `            // ${name}\n`;
            if (spec === DataSpec.COASTLINES) {
                code += `            if (APP.coastlineRenderer) {
                const ds = new Dataset({ name: '${name}', dataSpec: DataSpec.COASTLINES,
                    dataSource: { type: 'file', path: '${this._escapeJS(src.path || 'data/coastlines.json')}', format: 'json' },
                    visualization: { visible: true, projection: 'planar', opacity: 0.8 }
                });
                projectManager.addDataset(ds);
                APP.coastlineDatasetId = ds.id;
            }\n\n`;
            } else if (spec === DataSpec.DEM_TILED) {
                code += `            {
                const ds = new Dataset({ name: '${name}', dataSpec: DataSpec.DEM_TILED,
                    dataSource: { type: 'tiled', metadataPath: '${this._escapeJS(src.metadataPath || '')}', tileFolder: '${this._escapeJS(src.tileFolder || '')}' },
                    visualization: { visible: true, projection: 'planar' }
                });
                projectManager.addDataset(ds);
                APP.gebcoDatasetId = ds.id;
            }\n\n`;
            } else if (spec === DataSpec.TRACKING_DATA) {
                code += `            if (APP.trackingRenderer) {
                const hierarchy = APP.trackingRenderer.dataLoader?.getHierarchy() || {};
                const colors = APP.trackingRenderer.dataLoader?.individualColors || {};
                const ds = new Dataset({ name: '${name}', dataSpec: DataSpec.TRACKING_DATA,
                    dataSource: { type: 'csv', path: '${this._escapeJS(src.path || '')}' },
                    trackingMetadata: { hierarchy, individualColors: colors },
                    visualization: { visible: true, projection: 'planar' }
                });
                projectManager.addDataset(ds);
                APP.trackingDatasetId = ds.id;
            }\n\n`;
            } else if (spec === DataSpec.VOLUMETRIC_3D) {
                code += `            if (APP.volumeRenderer) {
                const ds = new Dataset({ name: '${name}', dataSpec: DataSpec.VOLUMETRIC_3D,
                    dataSource: { type: 'binary', path: '${this._escapeJS(src.path || 'data/sat_world.bin')}' },
                    visualization: { visible: true, projection: 'planar' }
                });
                projectManager.addDataset(ds);
                APP.volumeDatasetId = ds.id;
            }\n\n`;
            }
        }

        const projName = this._escapeJS(config.about?.title || 'PRISM Spin-off');
        code += `            projectManager.setProjectName('${projName}');\n`;
        code += '        }\n';
        return code;
    }

    // ========================================================================
    // EVENT LISTENERS
    // ========================================================================
    _eventListeners(config) {
        const hasCoast = this._has(config, DataSpec.COASTLINES);
        const hasDEM = this._has(config, DataSpec.DEM_TILED);
        const hasTracking = this._has(config, DataSpec.TRACKING_DATA);
        const hasVolume = this._has(config, DataSpec.VOLUMETRIC_3D);

        return `
        // ====================================================================
        // EVENT LISTENERS
        // ====================================================================
        function initEventListeners() {
            // Active dataset changed → rebuild schema controls
            eventBus.on(ProjectEvents.ACTIVE_DATASET_CHANGED, ({ datasetId }) => {
                const dataset = projectManager.getDataset(datasetId);
                if (!dataset) return;
                if (APP.controlFactory) {
                    APP.controlFactory.clearSchemaFolders();
                    const schema = dataset.getControlSchema();
                    const bridge = createBridgeForDataset(APP, dataset);
                    APP.controlFactory.buildFromSchema(schema, dataset, bridge);
                    syncGlobalControls(APP, dataset);
                }
            });

            // Visibility changed
            eventBus.on(DatasetEvents.VISIBILITY_CHANGED, ({ datasetId, visible }) => {
${hasVolume ? '                if (datasetId === APP.volumeDatasetId && APP.volumeRenderer) APP.volumeRenderer.setDatasetVisible(visible);\n' : ''}${hasCoast ? '                if (datasetId === APP.coastlineDatasetId && APP.coastlineRenderer) APP.coastlineRenderer.setVisible(visible);\n' : ''}${hasDEM ? '                if (datasetId === APP.gebcoDatasetId && APP.demRendererGEBCO) { APP.demRendererGEBCO.setVisible(visible); if (visible) APP.demRendererGEBCO.renderTiles(); }\n' : ''}${hasTracking ? '                if (datasetId === APP.trackingDatasetId && APP.trackingRenderer?.root) { APP.trackingRenderer.root.visible = visible; if (APP.timelinePanel) { if (visible) APP.timelinePanel.show(); else APP.timelinePanel.hide(); } }\n' : ''}            });
        }
`;
    }

    // ========================================================================
    // MENU HANDLERS
    // ========================================================================
    _menuHandlers(config) {
        const hasTracking = this._has(config, DataSpec.TRACKING_DATA);

        return `
        // ====================================================================
        // MENU HANDLERS
        // ====================================================================
        function initMenuHandlers() {
            // Wire all menu items via data-action
            document.querySelectorAll('.menu-dropdown-item[data-action]').forEach(item => {
                item.addEventListener('click', () => {
                    const action = item.dataset.action;
                    switch (action) {
                        case 'about:dialog':
                            document.getElementById('about-modal')?.classList.add('visible');
                            break;
                        case 'file:import':
                            document.getElementById('xlsx-file-input')?.click();
                            break;
                        case 'window:outliner':
                            if (APP.outlinerPanel) APP.outlinerPanel.toggle();
                            break;
                        case 'window:fullscreen':
                            if (document.fullscreenElement) document.exitFullscreen();
                            else document.documentElement.requestFullscreen();
                            break;
                        default:
                            log.info('Menu action:', action);
                    }
                });
            });
        }
`;
    }

    // ========================================================================
    // KEYBOARD NAVIGATION
    // ========================================================================
    _keyboardNavigation(config) {
        const hasVolume = this._has(config, DataSpec.VOLUMETRIC_3D);
        if (!hasVolume) return '';

        return `
        // ====================================================================
        // KEYBOARD NAVIGATION (delegated to shared ViewportManager)
        // ====================================================================
        // Wire the post-viewport-change sync callback
        viewportManager.onViewportChanged = () => {
            updateCornerLabels();
            if (typeof updateCoastlines === 'function') updateCoastlines();
            if (typeof updateDEMTrackingPosition === 'function') updateDEMTrackingPosition();
        };

        function setupKeyboardControls() {
            viewportManager.setupKeyboardControls();
        }

        function processKeyboardInput() {
            viewportManager.processKeyboardInput();
            updateCornerLabels();
        }
`;
    }

    // ========================================================================
    // RENDER LOOP
    // ========================================================================
    _renderLoop(config) {
        const hasVolume = this._has(config, DataSpec.VOLUMETRIC_3D);
        return `
        // ====================================================================
        // RENDER LOOP
        // ====================================================================
        function animate() {
            requestAnimationFrame(animate);
${hasVolume ? '            processKeyboardInput();\n' : ''}            APP.controls.update();
${hasVolume ? '            if (APP.volumeRenderer) APP.volumeRenderer.update(0);\n' : ''}            APP.renderer.render(APP.scene, APP.camera);
            APP.labelRenderer.render(APP.scene, APP.camera);

            APP.frameCount++;
            const now = performance.now();
            if (now - APP.lastFpsUpdate > 500) {
                const fps = Math.round(APP.frameCount / ((now - APP.lastFpsUpdate) / 1000));
                const el = document.getElementById('fps-counter');
                if (el) el.textContent = fps;
                APP.frameCount = 0;
                APP.lastFpsUpdate = now;
            }
        }
`;
    }

    // ========================================================================
    // INITIALIZE — main entry point
    // ========================================================================
    _initialize(config) {
        const hasCoast = this._has(config, DataSpec.COASTLINES);
        const hasDEM = this._has(config, DataSpec.DEM_TILED);
        const hasTracking = this._has(config, DataSpec.TRACKING_DATA);
        const hasVolume = this._has(config, DataSpec.VOLUMETRIC_3D);

        return `
        // ====================================================================
        // INITIALIZE
        // ====================================================================
        async function initialize() {
            log.info('Initializing spin-off...');
            initScene();
            initControlPanel();
${hasDEM || hasVolume ? '            initGradientEditor();\n' : ''}
${hasVolume ? '            initVolumeRenderer();\n' : ''}${hasCoast ? '            await initCoastlineRenderer();\n' : ''}${hasDEM ? '            await initDEMRenderers();\n' : ''}${
            hasTracking
                ? `            await initTrackingRenderer();
            initTrackingTooltip();
            initTimelineComponents();\n`
                : ''
        }${hasVolume ? '            await loadVolumeData();\n' : ''}
            createDatasets();
            initEventListeners();
            initMenuHandlers();
            createCornerLabels();
${hasVolume ? '            setupKeyboardControls();\n' : ''}

            // Initial viewport sync (DEM/tracking positions)
${hasDEM || hasTracking ? '            updateDEMTrackingPosition();\n' : ''}
            // Hide loading message
            const msg = document.getElementById('no-data-message');
            if (msg) msg.style.display = 'none';

            // Activate last dataset and show panels
            const allDs = projectManager.getAllDatasets();
            if (allDs.length > 0) {
                projectManager.setActiveDataset(allDs[allDs.length - 1].id);
            }
            if (APP.outlinerPanel) APP.outlinerPanel.show();
${hasTracking ? '            if (APP.timelinePanel) APP.timelinePanel.show();\n' : ''}
            APP.running = true;
            APP.lastFpsUpdate = performance.now();
            animate();

            // Deferred sync after async tile loads settle
            setTimeout(() => {
${hasCoast ? '                updateCoastlines();\n' : ''}${hasDEM || hasTracking ? '                updateDEMTrackingPosition();\n' : ''}                updateCornerLabels();
            }, 500);

            log.info('Spin-off initialized');
        }

        initialize().catch(e => log.error('Init failed:', e));
`;
    }

    // ========================================================================
    // BODY CLOSE
    // ========================================================================
    _bodyClose() {
        return '</body>\n</html>';
    }
}

export default SpinoffGenerator;
