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
        const hasTracking = this._has(config, DataSpec.TRACKING_DATA);

        return `<head>
    <title>${title}</title>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, user-scalable=no, minimum-scale=1.0, maximum-scale=1.0">
    <link rel="stylesheet" href="${BASE}src/ui/styles/main.css">
    <link rel="stylesheet" href="${BASE}libs/grapick-master/dist/grapick.min.css">
    <link rel="stylesheet" href="${BASE}src/ui/styles/gradient-editor.css">
    <link rel="stylesheet" href="${BASE}src/ui/styles/spinoff-ui.css">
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
        .corner-label {
            position: absolute; color: rgba(255,255,255,0.6); font-size: 11px;
            font-family: monospace; z-index: 100;
        }
    </style>
</head>`;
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
            [`${P}app/SceneFactory.js`, `${P}app/SceneFactory.js?v=1`],
            [`${P}app/ClippingManager.js`, `${P}app/ClippingManager.js?v=1`],
            [`${P}app/GradientManager.js`, `${P}app/GradientManager.js?v=1`],
            [`${P}app/CornerLabels.js`, `${P}app/CornerLabels.js?v=1`],
            [`${P}app/LayerSync.js`, `${P}app/LayerSync.js?v=1`],
            [`${P}app/AppInitializer.js`, `${P}app/AppInitializer.js?v=1`],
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
        const P = `${BASE}src/`;
        const vp = config.viewport || {};
        const clip = config.globalSettings?.clipping || {};
        const cam = config.globalSettings?.camera;
        const cx = cam?.x ?? 2;
        const cy = cam?.y ?? 1.5;
        const cz = cam?.z ?? 2;
        const cw = clip.west ?? -180;
        const ce = clip.east ?? 180;
        const cs = clip.south ?? -90;
        const cn = clip.north ?? 90;
        const gradientStops = config.gradientStops || config.volumeGradient || 'null';

        return `    <script type="module">
        import { setLogLevel, LogLevel } from '${P}utils/Logger.js';
        import { ViewportManager } from '${P}app/ViewportManager.js';
        import { createScene } from '${P}app/SceneFactory.js';
        import { ClippingManager } from '${P}app/ClippingManager.js';
        import { GradientManager } from '${P}app/GradientManager.js';
        import { CornerLabels } from '${P}app/CornerLabels.js';
        import { LayerSync } from '${P}app/LayerSync.js';
        import { AppInitializer } from '${P}app/AppInitializer.js';

        setLogLevel(LogLevel.DEBUG);
        const BASE = '${BASE}';

        // ================================================================
        // APP STATE (metadata only)
        // ================================================================
        window.APP = window.APP || {};
        const APP = window.APP;
        window.projectManager = (await import('${P}project/ProjectManager.js')).projectManager;

        Object.assign(APP, {
            renderer: null, scene: null, camera: null, controls: null, labelRenderer: null,
            coastlineRenderer: null, demRendererGEBCO: null, trackingRenderer: null,
            volumeRenderer: null, timelinePanel: null, timelineAnimator: null,
            coastlineDatasetId: null, gebcoDatasetId: null, trackingDatasetId: null, volumeDatasetId: null,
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
            _lastDEMCenter: null, clipping: null,
        });

        // ================================================================
        // SHARED MODULES (same code as prism-app)
        // ================================================================
        const { onWindowResize } = createScene(APP, 'canvas-container', {
            cameraPosition: [${cx}, ${cy}, ${cz}]
        });
        const viewportManager = new ViewportManager(APP);
        const clippingManager = new ClippingManager(APP, viewportManager);
        APP.clipping.west = ${cw}; APP.clipping.east = ${ce};
        APP.clipping.south = ${cs}; APP.clipping.north = ${cn};
        APP.clipping.userWest = ${cw}; APP.clipping.userEast = ${ce};
        APP.clipping.userSouth = ${cs}; APP.clipping.userNorth = ${cn};
        const gradientManager = new GradientManager(APP);
        const cornerLabels = new CornerLabels(APP, viewportManager);
        const layerSync = new LayerSync(APP, viewportManager);

        // ================================================================
        // SPIN-OFF CONFIG (scene metadata)
        // ================================================================
        const config = ${JSON.stringify({
            _basePath: BASE,
            datasets: config.datasets,
            viewport: config.viewport,
            globalSettings: config.globalSettings,
            about: config.about,
            menus: config.menus,
            gradientStops: config.gradientStops,
            volumeGradient: config.volumeGradient,
            timeline: config.timeline,
        })};

        // ================================================================
        // INITIALIZE (one call — all logic in shared AppInitializer)
        // ================================================================
        const appInit = new AppInitializer(APP, config, {
            viewportManager, clippingManager, gradientManager, cornerLabels, layerSync
        });
        appInit.initialize().catch(e => console.error('Init failed:', e));
    <\/script>`;
    }
    // BODY CLOSE
    // ========================================================================
    _bodyClose() {
        return '</body>\n</html>';
    }
}

export default SpinoffGenerator;
