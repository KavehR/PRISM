/**
 * Manifest.js - What a page boots (PRISM.boot, Prism.js): the bundles it
 * loads (data/bundles), the datasets it holds itself as saved-project
 * entries (DatasetEntries.js), its view in the project format, the dataset
 * it selects, the deployment profile it is signed with (profile.js) and, for
 * a spin-off, its shell (`spinoff`: about, menus, sections, panels,
 * per-dataset exclusions, dock layout, timeline). A boot mode of
 * data/autoload.json is a manifest of bundles.
 */
import { saveEntry } from '../project/DatasetEntries.js';
import { typeRegistry } from '../types/TypeRegistry.js';
import { readBootMode } from './Bundles.js';
import { MANIFEST_FORMAT, checkedManifest, manifestInPage } from './ManifestFormat.js';

export { MANIFEST_FORMAT };

/**
 * @param {string|Object} source - A boot mode's name, '#id' of a JSON script
 *   element, the URL of a manifest file, or the manifest itself
 * @returns {Promise<Object>} {label, bundles, entries, view, select, profile, spinoff}
 */
export async function readManifest(source) {
    if (source && typeof source === 'object') return manifestOf(source);
    if (typeof source !== 'string' || !source) throw new Error('No manifest');
    if (/^[A-Za-z0-9_-]+$/.test(source)) return manifestOf(await readBootMode(source));
    if (source.startsWith('#')) return manifestOf(manifestInPage(source));
    const res = await fetch(new URL(source, document.baseURI));
    if (!res.ok) throw new Error(`${source}: HTTP ${res.status}`);
    return manifestOf(checkedManifest(await res.json(), source));
}

/** Every part, empty where the manifest leaves it out. */
function manifestOf(m) {
    return {
        // What its own datasets are called while they load
        label: m.spinoff?.about?.title || m.label || 'Datasets',
        bundles: Array.isArray(m.bundles) ? m.bundles : [],
        entries: Array.isArray(m.entries) ? m.entries : [],
        view: m.view ?? null,
        select: m.select ?? null,
        profile: m.profile ?? null,
        spinoff: m.spinoff ?? null,
    };
}

/**
 * The manifest of a spin-off of the app's project (Create Spin-off): every
 * included dataset as its saved-project entry, by reference — one whose
 * data only the author's app holds (embedded: imported from disk; a file on
 * the author's disk, as its type says: onUserDisk) is not exported — the
 * project's view (camera and projection when the spin-off takes them, the
 * clipping box), the selected dataset, the deployment profile and the
 * spin-off's shell.
 * @param {Object} app - projectManager, camera, controls, viewportManager,
 *   dockManager, elevationExaggerationSurface, elevationExaggerationDepth
 * @param {Object} config - SpinoffPanel.getSpinoffConfig()
 * @returns {{manifest: Object, notExported: string[]}} The manifest and the
 *   ids of the included datasets it leaves out
 */
export function spinoffManifest(app, config) {
    const pm = app.projectManager;
    const entries = [];
    const exclusions = {};
    const notExported = [];
    for (const d of (config.datasets || []).filter((c) => c.included)) {
        const ds = pm.getDataset(d.id);
        const entry = ds ? saveEntry(ds) : null;
        if (!entry || entry.assets || typeRegistry.get(ds.dataSpec)?.onUserDisk?.(ds)) {
            notExported.push(d.id);
            continue;
        }
        entries.push(entry);
        const excluded = {
            groups: d.excludedGroups || [],
            controls: (d.controls || []).filter((c) => !c.included).map((c) => c.id),
            clip: d.excludedClipControls || [],
        };
        if (Object.values(excluded).some((list) => list.length)) exclusions[d.id] = excluded;
    }
    const ids = entries.map((e) => e.id);
    const settings = config.globalSettings || {};
    const manifest = {
        format: MANIFEST_FORMAT,
        entries,
        view: spinoffView(app, settings),
        select: ids.includes(pm.activeDatasetId) ? pm.activeDatasetId : (ids.at(-1) ?? null),
        profile: config.profile ?? null,
        spinoff: {
            about: config.about ?? {},
            menus: config.menus ?? {},
            sections: config.sections ?? {},
            panels: config.panels ?? {},
            exclusions,
            dockLayout: app.dockManager?.getLayoutState() ?? null,
            timeline: config.timeline ?? null,
        },
    };
    return { manifest, notExported };
}

/** The project's view (Prism.applyView): camera and projection when the spin-off takes them, the clipping box. */
function spinoffView(app, settings) {
    const view = {
        viewport: app.viewportManager.getEffectiveLatLonRange(),
        elevationExaggerationSurface: app.elevationExaggerationSurface,
        elevationExaggerationDepth: app.elevationExaggerationDepth,
    };
    if (settings.clipping) view.clipping = { ...settings.clipping };
    if (settings.projection) view.currentProjection = settings.projection;
    // A spin-off opening on the globe: its data viewport too (Kaveh 2026-11-14, "Save it")
    if (settings.projection === 'spherical' && app.viewportManager.globe)
        view.globe = app.viewportManager.globe.state();
    // The camera the user moves (on the globe the scene is drawn with its twin: GlobeCamera.js)
    const camera = app.userCamera ?? app.camera;
    if (settings.camera && camera && app.controls) {
        const { position: p, up: u } = camera;
        const t = app.controls.target;
        view.camera = { position: [p.x, p.y, p.z], target: [t.x, t.y, t.z], up: [u.x, u.y, u.z] };
    }
    return view;
}
