/**
 * SpinoffGenerator.js — Phase 3: HTML Generation Engine
 *
 * Takes a spin-off config (from SpinoffPanel.getSpinoffConfig()) and produces
 * a standalone HTML file that can be downloaded and served independently.
 *
 * A spin-off whose datasets are all of moved types (thinPage) gets the new
 * page: the template src/ui/generators/spinoff.html with its manifest,
 * linking PRISM relative to where it is published (generateThin). Any other
 * keeps the old page (generate), which uses the install's root-relative base
 * path (codeUrl) for module imports, so it must be served from the same web
 * server that hosts PRISM.
 *
 * @license MIT
 */

import { DataSpec } from '../../project/Dataset.js';
import { typeRegistry } from '../../types/TypeRegistry.js';
import { DEFAULT_MENUS } from '../components/MenuBar.js';
import { WORLD_SIZE, DATA_EXTENTS, VOLUME_SCALE } from '../../utils/CoordinateTransforms.js';
import { codeUrl, dataUrl } from '../../utils/appUrls.js';
import { spinoffManifest } from '../../app/Manifest.js';
import { NEUTRAL_PROFILE, nameAndVersion, spinoffTitle } from '../../app/profile.js';

// Root-relative code base of this install (here: /prism/).
const BASE = new URL(codeUrl()).pathname;

/** Data base for the spin-off config: root-relative when on the code's origin. */
function dataBase() {
    const d = new URL(dataUrl());
    return d.origin === new URL(codeUrl()).origin ? d.pathname : d.href;
}

/**
 * The included datasets a spin-off page leaves out (K08 interim: Create
 * Spin-off marks them "not exported yet"). The page (AppInitializer) draws
 * the overview coastlines, one GEBCO-named DEM, the first tracks and volume,
 * the first vector field when it reads grid files, the first S-102 and S-104
 * surfaces, and every Tropical Signals station read from a station file.
 * @param {{id: string, name: string, dataSpec: string, dataSource?: Object, included: boolean}[]} datasets
 * @returns {Set<string>} Ids of the included datasets the page leaves out
 */
export function notExported(datasets) {
    const left = new Set();
    const taken = new Set(); // per-type single picks already made
    const first = (key) => !taken.has(key) && taken.add(key);
    for (const d of datasets) {
        if (!d.included) continue;
        const src = d.dataSource || {};
        let drawn = false;
        switch (typeRegistry.resolve(d.dataSpec)) {
            case DataSpec.COASTLINES:
                drawn = src.type !== 'tiles' && first('coastlines');
                break;
            case DataSpec.DEM_TILED:
                drawn = /gebco/i.test(d.name || '') && first('dem');
                break;
            case DataSpec.TRACKING_DATA:
                drawn = first('tracks');
                break;
            case DataSpec.VOLUMETRIC_3D:
                drawn = first('volume');
                break;
            case DataSpec.S111_CURRENT:
                // The first one is the page's, files or not
                drawn = first('vector-field') && (src.type === 'grid-files' || !!src.basePath) && !!src.files?.length;
                break;
            case DataSpec.OVERLAY_2D: {
                const format = ['s102', 's104'].find((f) => src.format === f || src.type === `iho-${f}`);
                drawn = !!format && first(format);
                break;
            }
            case DataSpec.TS_WATER_COLUMN:
                drawn = !!src.jsonFile;
                break;
        }
        if (!drawn) left.add(d.id);
    }
    return left;
}

/**
 * The dataset types the new spin-off page draws so far (one type at a time);
 * a spin-off holding any other type keeps the old page.
 */
export const MOVED_TYPES = Object.freeze([
    DataSpec.COASTLINES,
    DataSpec.DEM_TILED,
    DataSpec.TRACKING_DATA,
    DataSpec.VOLUMETRIC_3D,
    DataSpec.S111_CURRENT,
    DataSpec.OVERLAY_2D,
    DataSpec.TS_WATER_COLUMN,
]);

/**
 * Whether Create Spin-off writes the new page: every included dataset is of
 * a moved type.
 * @param {{dataSpec: string, included: boolean}[]} datasets
 * @returns {boolean}
 */
export function thinPage(datasets) {
    const included = datasets.filter((d) => d.included);
    return included.length > 0 && included.every((d) => MOVED_TYPES.includes(typeRegistry.resolve(d.dataSpec)));
}

/**
 * The included datasets the page Generate writes leaves out (Create
 * Spin-off's "not exported yet"): the new page those that keep their data
 * only embedded (imported from disk: Manifest.js), the old page those its
 * per-type picks skip (notExported).
 * @param {Object} app - The running app
 * @param {Object} config - from SpinoffPanel.getSpinoffConfig()
 * @returns {Set<string>} Their ids
 */
export function leftOut(app, config) {
    if (!thinPage(config.datasets)) return notExported(config.datasets);
    return new Set(spinoffManifest(app, config).notExported);
}

/**
 * The way back to the app root from a page published at that path: '../' per
 * folder (programs/HMS/My_page.html → '../../').
 * @param {string} publishPath - Under the app root, e.g. 'programs/HMS/My_page.html'
 * @returns {string}
 */
export function rootPrefix(publishPath) {
    return '../'.repeat(publishPath.split('/').length - 1);
}

const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };

/**
 * The new page from its template (src/ui/generators/spinoff.html), in one
 * pass: its title, the way back to the app root before every link, its
 * manifest as JSON with every '<' written <, so no text in it can close
 * its script element.
 * @param {string} template
 * @param {{title: string, root: string, manifest: Object}} page
 * @returns {string} The page's HTML
 */
export function fillThinPage(template, { title, root, manifest }) {
    const values = {
        TITLE: String(title).replace(/[&<>"]/g, (c) => HTML_ESCAPES[c]),
        ROOT: root,
        MANIFEST: JSON.stringify(manifest).replace(/</g, '\\u003c'),
    };
    return template.replace(/\{\{(TITLE|ROOT|MANIFEST)\}\}/g, (_, key) => values[key]);
}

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
        // Cache buster — unique per generation, ensures fresh resources
        this._cacheBust = `cb=${Date.now()}`;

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

    /**
     * The new page (thinPage): the template filled with the spin-off's title,
     * the way back to the app root from where it is published, and its
     * manifest (Manifest.js spinoffManifest).
     * @param {Object} app - The running app (its project, view and dock layout)
     * @param {Object} config - from SpinoffPanel.getSpinoffConfig()
     * @returns {Promise<string>} Complete HTML document as string
     */
    async generateThin(app, config) {
        const res = await fetch(codeUrl('src/ui/generators/spinoff.html'));
        if (!res.ok) throw new Error(`Spin-off page template: HTTP ${res.status}`);
        return fillThinPage(await res.text(), {
            title: spinoffTitle(this._profile(config), config.about),
            root: rootPrefix(config.about.publishPath),
            manifest: spinoffManifest(app, config).manifest,
        });
    }

    // ========================================================================
    // Helper: check if a DataSpec is included
    // ========================================================================
    _has(config, spec) {
        return config.datasets.some((d) => d.included && typeRegistry.resolve(d.dataSpec) === spec);
    }

    /** A 2-D field read from IHO files of `format` ('s102', 's104'; older configs: source type 'iho-<format>') is included. */
    _hasIhoSurface(config, format) {
        return config.datasets.some((d) => {
            const src = d.dataSource || {};
            const ihoFile = src.format === format || src.type === `iho-${format}`;
            return d.included && ihoFile && typeRegistry.resolve(d.dataSpec) === DataSpec.OVERLAY_2D;
        });
    }

    _included(config) {
        return config.datasets.filter((d) => d.included);
    }

    _bySpec(config, spec) {
        return config.datasets.filter((d) => d.included && typeRegistry.resolve(d.dataSpec) === spec);
    }

    _escape(str) {
        return (str || '').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }

    _escapeJS(str) {
        return (str || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n');
    }

    /** The deployment profile the page is signed with (config.profile, else the name alone). */
    _profile(config) {
        return config.profile || NEUTRAL_PROFILE;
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
        const title = this._escape(config.about?.title || this._profile(config).spinoff.title);
        const hasTracking = this._has(config, DataSpec.TRACKING_DATA);

        const cb = this._cacheBust;
        return `<head>
    <title>${title}</title>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, user-scalable=no, minimum-scale=1.0, maximum-scale=1.0">
    <link rel="stylesheet" href="${BASE}src/ui/styles/main.css?${cb}">
    <link rel="stylesheet" href="${BASE}libs/grapick-master/dist/grapick.min.css?${cb}">
    <link rel="stylesheet" href="${BASE}src/ui/styles/gradient-editor.css?${cb}">
    <link rel="stylesheet" href="${BASE}src/ui/styles/spinoff-ui.css?${cb}">
    <link rel="stylesheet" href="${BASE}src/ui/styles/spinoff-layout.css?${cb}">
    <link rel="stylesheet" href="${BASE}libs/jquery/jquery-ui-1.12.1.custom/jquery-ui.min.css?${cb}">
    <link rel="stylesheet" href="${BASE}libs/fancytree-master/dist/skin-win8/ui.fancytree.min.css?${cb}">
</head>`;
    }

    // ========================================================================
    // BODY: HTML elements
    // ========================================================================
    _bodyOpen(config) {
        const hasTracking = this._has(config, DataSpec.TRACKING_DATA);
        const profile = this._profile(config);
        const title = this._escape(config.about?.title || profile.spinoff.title);
        const credits = config.about?.credits || '';
        const loadingMsg = config.about?.title || 'Spin-off';

        let html = '<body>\n';

        // Unified tooltip — created dynamically by AppInitializer via GradientManager.ensureTooltipDOM()

        // Menu bar (skip if section excluded)
        if (config.sections?.menus !== false) {
            html += this._menuBarHTML(config);
        }

        // Canvas container (adjust top if no menu bar)
        const noMenus = config.sections?.menus === false;
        html += `    <div id="canvas-container"${noMenus ? ' style="top:0"' : ''}>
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

        // Gradient editor — created dynamically by AppInitializer via GradientManager.ensureDOM()

        // About modal (skip if section excluded): signed by the deployment profile
        if (config.sections?.about !== false) {
            const expansion = profile.expansion.join(' ');
            const signed = [nameAndVersion(profile), expansion].filter(Boolean).join(' — ');
            const signing = profile.signing.map((line) => this._escape(line)).join('<br>\n                ');
            const link = profile.poweredBy;
            html += `    <div id="about-modal">
        <div class="about-content">
            <h2>${title}</h2>
            <p>${this._escape(credits) || this._escape(signed)}</p>`;
            if (signing) {
                html += `
            <p style="font-size: 11px; color: #999; margin-top: 8px;">
                ${signing}
            </p>`;
            }
            if (profile.copyright) {
                html += `
            <p style="font-size: 11px; color: #888; margin-top: 4px;">${this._escape(profile.copyright)}</p>`;
            }
            if (link?.url) {
                html += `
            <p style="font-size: 11px; color: #666; margin-top: 15px;">
                Powered by <a href="${this._escape(link.url)}" style="color: #4fc3f7;">${this._escape(link.label || profile.name)}</a>
            </p>`;
            }
            html += `
            <button class="close-btn" onclick="document.getElementById('about-modal').classList.remove('visible')">Close</button>
        </div>
    </div>\n`;
        }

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

        let html = '    <div id="menu-bar">\n';

        // Use DEFAULT_MENUS from shared MenuBar.js — skip logo entry
        for (const [menuId, def] of Object.entries(DEFAULT_MENUS)) {
            if (def.isLogo) continue;
            const menuSel = menus[menuId];
            if (menuSel && menuSel.included === false) continue;

            const label = def.label || menuId;
            html += `        <div class="menu-item">${label}<div class="menu-dropdown">\n`;

            for (const item of def.items || []) {
                if (item.type === 'separator') {
                    html += '            <div class="menu-separator"></div>\n';
                    continue;
                }
                if (menuSel?.items && menuSel.items[item.action] === false) continue;
                if (item.action === 'create:spinoff') continue; // TODO: spin-off from spin-off needs config filtering

                let itemLabel = item.label || '';
                if (item.action === 'about:dialog') itemLabel = `About ${this._escape(title)}`;
                html += `            <div class="menu-dropdown-item" data-action="${item.action}">${itemLabel}</div>\n`;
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
        const cb = this._cacheBust;
        let html = '';
        html += `    <script src="${BASE}libs/grapick-master/dist/grapick.min.js?${cb}"><\/script>\n`;
        html += `    <script src="${BASE}libs/jquery/jquery-3.6.0.min.js?${cb}"><\/script>\n`;
        html += `    <script src="${BASE}libs/jquery/jquery-ui-1.12.1.custom/jquery-ui.min.js?${cb}"><\/script>\n`;
        html += `    <script src="${BASE}libs/fancytree-master/dist/jquery.fancytree-all-deps.min.js?${cb}"><\/script>\n`;
        if (hasTracking) {
            html += `    <script src="${BASE}libs/sheetjs/xlsx.full.min.js?${cb}"><\/script>\n`;
        }
        return html;
    }

    // ========================================================================
    // IMPORT MAP
    // ========================================================================
    _importMap(config) {
        const P = `${BASE}src/`;
        const L = `${BASE}libs/`;
        const cb = this._cacheBust;
        const imports = {
            three: `${L}three.js-master/build/three.module.min.js`,
            'three/addons/': `${L}three.js-master/examples/jsm/`,
        };

        // All modules — cache-busted with generation timestamp
        const modulePaths = [
            `${P}app/ViewportManager.js`,
            `${P}app/SceneFactory.js`,
            `${P}app/PrismOrbitControls.js`,
            `${P}app/ClippingManager.js`,
            `${P}app/GradientManager.js`,
            `${P}app/CornerLabels.js`,
            `${P}app/LayerSync.js`,
            `${P}app/AppInitializer.js`,
            `${P}ui/components/ControlPanel.js`,
            `${P}ui/panels/OutlinerPanel.js`,
            `${P}ui/mixins/DockablePanelMixin.js`,
            `${P}ui/bridges/ControlBridges.js`,
            `${P}ui/TooltipManager.js`,
            `${P}ui/TooltipDispatcher.js`,
        ];

        if (this._has(config, DataSpec.DEM_TILED)) {
            modulePaths.push(`${P}rendering/renderers/DEMTileRenderer.js`);
        }
        if (this._has(config, DataSpec.TRACKING_DATA)) {
            modulePaths.push(`${P}rendering/renderers/TrackingRenderer.js`);
            modulePaths.push(`${P}data/loaders/TrackingDataLoader.js`);
            modulePaths.push(`${P}ui/providers/TrackingTooltipProvider.js`);
        }
        if (this._has(config, DataSpec.VOLUMETRIC_3D)) {
            modulePaths.push(`${P}rendering/renderers/VolumeRenderer.js`);
        }
        if (this._has(config, DataSpec.S111_CURRENT)) {
            modulePaths.push(`${P}rendering/renderers/S111Renderer.js`);
            modulePaths.push(`${P}ui/providers/S111TooltipProvider.js`);
        }
        if (this._hasIhoSurface(config, 's102')) {
            modulePaths.push(`${P}modules/iho/S102Loader.js`);
        }
        if (this._hasIhoSurface(config, 's104')) {
            modulePaths.push(`${P}modules/iho/S104Loader.js`);
        }
        if (this._has(config, DataSpec.TS_WATER_COLUMN)) {
            modulePaths.push(`${P}rendering/renderers/TSRenderer.js`);
        }

        // Timeline panel — needed by any dataset with timeline support
        const needsTimeline =
            this._has(config, DataSpec.TRACKING_DATA) ||
            this._has(config, DataSpec.S111_CURRENT) ||
            this._hasIhoSurface(config, 's104') ||
            this._has(config, DataSpec.TS_WATER_COLUMN);
        if (needsTimeline) {
            modulePaths.push(`${P}ui/panels/TimelinePanel.js`);
        }

        // Optional panels (M2) — opt-in via config.panels
        const panels = config.panels || { dataAnalysis: true, history: true, perfMonitor: true };
        if (panels.dataAnalysis) {
            modulePaths.push(`${P}ui/panels/DataAnalysisPanel.js`);
        }
        if (panels.history) {
            modulePaths.push(`${P}ui/panels/HistoryPanel.js`);
        }
        if (panels.perfMonitor) {
            modulePaths.push(`${P}ui/components/PerformanceMonitor.js`);
        }

        for (const path of modulePaths) {
            imports[path] = `${path}?${cb}`;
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
            volumeRenderer: null, s111Renderer: null, tsRenderer: null,
            timelinePanel: null, timelineAnimator: null,
            coastlineDatasetId: null, gebcoDatasetId: null, trackingDatasetId: null, volumeDatasetId: null,
            s111DatasetId: null, s102DatasetId: null, s104DatasetId: null, tsDatasetId: null,
            controlPanel: null, controlFactory: null, outlinerPanel: null, dockManager: null,
            gradientTexture: null, activeGradientMode: 'dem', activeDEMRenderer: null,
            running: false, frameCount: 0, lastFpsUpdate: 0,
            cornerLabels: [],
            VOLUME_SCALE: { x: ${VOLUME_SCALE.x}, y: ${VOLUME_SCALE.y}, z: ${VOLUME_SCALE.z} },
            sourceRegion: { offsetX: ${vp.offsetX || 0}, offsetY: ${vp.offsetY || 0}, offsetZ: 0, sizeX: ${vp.sizeX || 720}, sizeY: ${vp.sizeY || 360}, sizeZ: ${vp.sizeZ || vp.worldZ || 1} },
            viewportSize: { x: ${vp.sizeX || 720}, y: ${vp.sizeY || 360}, z: ${vp.sizeZ || vp.worldZ || 1} },
            WORLD_SIZE: { x: ${WORLD_SIZE.x}, y: ${WORLD_SIZE.y}, z: ${vp.worldZ || 1} },
            DATA_EXTENTS: { lonMin: ${DATA_EXTENTS.lonMin}, lonMax: ${DATA_EXTENTS.lonMax}, latMin: ${DATA_EXTENTS.latMin}, latMax: ${DATA_EXTENTS.latMax} },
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
            _basePath: dataBase(),
            datasets: config.datasets,
            viewport: config.viewport,
            globalSettings: config.globalSettings,
            about: config.about,
            menus: config.menus,
            sections: config.sections,
            panels: config.panels,
            gradientStops: config.gradientStops,
            volumeGradient: config.volumeGradient,
            timeline: config.timeline,
            dockLayout: config.dockLayout,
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
