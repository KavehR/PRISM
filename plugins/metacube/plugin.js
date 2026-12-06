/**
 * MetaCube inside PRISM, opened on first use from PRISM's MetaCube menu
 * (index.js onAction) or by a project file's saved rows (index.js reopen):
 * its styles and its page's scripts load, its elements live in one .metacube
 * root, and its 3-D windows dock beside the map (the map keeps half the 3-D
 * view, the windows share the other half); PRISM places its controls
 * (index.js). A new project empties it. PRISM's Plugin Manager unloads it
 * (closeInPrism, then PRISM's scope: what it follows comes off); its next use
 * shows it again.
 */
import { strToU8, zipSync } from 'fflate';
import { ProjectEvents } from '../../src/project/ProjectManager.js';
import { PrismDialog } from '../../src/ui/components/PrismDialog.js';
import { codeUrl } from '../../src/utils/appUrls.js';
import { eventBus } from '../../src/utils/EventBus.js';
import { loadNetwork, openProjectFile, projectHasReactions, projectPayload, runMenuAction } from './MGS.2.GUI.js';
import { MC, setMcRoot } from './MGS.2.state.js';
import { attach, isMarkerRow, rowAdded } from './mc-geo-markers.js';
import { closeOrganismPanel } from './mc-organism-panel.js';
import { makeDockable, RenderPanelManager } from './mc-render-panel.js';
import { followOutliner, open } from './open.js';

const STYLES = ['css/MGS.2.css', 'css/main.css', 'css/ui.css'].map((p) => new URL(p, import.meta.url).href);
// What MetaCube's page loads and PRISM does not: its context menu, zip and
// hash libraries, and FancyTree's older dnd extension (PRISM's bundle has dnd5)
const SCRIPTS = [
    new URL('libs/ui-contextmenu/jquery.ui-contextmenu.min.js', import.meta.url).href,
    new URL('libs/jszip.min.js', import.meta.url).href,
    new URL('libs/sha3.min.js', import.meta.url).href,
    codeUrl('libs/fancytree-master/src/jquery.fancytree.dnd.js'),
];
const TYPES = new Set(['kegg-network', 'metagenome']);

let opened = null;
// The scope MetaCube follows PRISM through (PRISM hands one per load)
let following = null;
// Its MetaDAG window, closed with an emptied project, shows the next one
let reshow = false;

/**
 * @param {Object} scope - PRISM's scope for this load (index.js load)
 * @returns {Promise<void>} Resolves once MetaCube runs inside PRISM (opened once), following it
 */
export function openInPrism(app, scope) {
    opened ??= (async () => {
        await Promise.all(STYLES.map(loadStyle));
        for (const src of SCRIPTS) await loadScript(src);
        setMcRoot(makeRoot());
        RenderPanelManager.setPlacement((panels) => placeBeside(app, panels));
        await open({ app });
    })();
    return opened.then(() => follow(app, scope));
}

/**
 * What MetaCube follows in PRISM, through the scope of this load: off when
 * it is switched off, back at its next use (its windows shown again).
 */
function follow(app, scope) {
    if (scope === following) return;
    if (following) runMenuAction('mc:windows:show');
    following = scope;
    // A dataset MetaCube adds is selected, as PRISM selects one a user action adds
    // (Remote Data, Examples); once the add is through
    scope.dispose(
        eventBus.on(ProjectEvents.DATASET_ADDED, ({ dataset }) => {
            if (isMarkerRow(dataset)) return rowAdded(app, dataset);
            if (!TYPES.has(dataset.dataSpec)) return;
            // Its MetaDAG window again with the next project holding reactions (MetaCube > Create >
            // Organism adds organisms without reactions too)
            if (dataset.dataSpec === 'metagenome' && reshow && projectHasReactions()) {
                reshow = false;
                const panel = RenderPanelManager.get('metadag');
                if (panel && !panel._visible) {
                    panel.show();
                    RenderPanelManager.tile();
                }
            }
            queueMicrotask(() => {
                if (app.projectManager.getDataset(dataset.id)) app.projectManager.setActiveDataset(dataset.id);
            });
        })
    );
    // A new project (File > New Project, one opened): MetaCube empties with it
    scope.dispose(eventBus.on(ProjectEvents.NEW_PROJECT, () => empty(app)));
    scope.dispose(followOutliner());
    // Its samples' sampling sites on the map, linked to its views
    attach(app, scope);
    // Its windows' frame loop runs while it is on
    RenderPanelManager.resume();
    scope.dispose(() => RenderPanelManager.pause());
}

/** A MetaCube menu action from PRISM's MetaCube menu */
export { runMenuAction };
// MetaCube's own Outliner nodes moved and edited (index.js registration's outliner hooks)
export { outlineDrop, outlineDropModes, outlineMenu } from './MGS.2.GUI.js';

/**
 * The .mgp of MetaCube's open project, for its row: what a PRISM project file
 * carries (index.js save).
 * @returns {Uint8Array|null} null for any other row
 */
export function projectFile(dataset) {
    if (dataset.id !== MC.data._metadagDatasetId) return null;
    return zipSync({ 'project.json': strToU8(projectPayload(dataset.name)) });
}

/**
 * A PRISM project file's saved row back in MetaCube (index.js reopen): its
 * project read from the .mgp it carries, or its network fetched again by its
 * source and id; MetaCube takes the row as its own.
 * @returns {Promise<boolean>} Whether it came back
 */
export async function reopenRow(dataset) {
    let back = false;
    try {
        if (dataset.dataSpec === 'metagenome') {
            const mgp = dataset._localData?.mgp;
            dataset._localData = null;
            back = !!mgp && (await openProjectFile(mgp, dataset.name, dataset));
        } else {
            back = await loadNetwork(dataset.dataSource, dataset.name, dataset);
        }
    } finally {
        // A row that did not come back is not MetaCube's: PRISM drops it
        for (const key of ['_metadagDatasetId', '_keggDatasetId']) {
            if (!back && MC.data[key] === dataset.id) MC.data[key] = null;
        }
    }
    return back;
}

/**
 * MetaCube unloaded in the page (PRISM's Plugin Manager): its windows close
 * (its Organism window gone) and its datasets leave the project, asked first
 * when it has some; it waits with an empty project, its SON window made anew
 * on its next map.
 * @returns {Promise<boolean>} false when the user keeps MetaCube
 */
export async function closeInPrism(app) {
    const datasets = app.projectManager.getAllDatasets().filter((d) => TYPES.has(d.dataSpec) || isMarkerRow(d));
    if (datasets.length) {
        const unload = await PrismDialog.show({
            title: 'Unload MetaCube',
            message: `${datasets.length > 1 ? `Its ${datasets.length} datasets leave` : 'Its dataset leaves'} the project: ${datasets.map((d) => d.name).join(', ')}.`,
            buttons: [
                { label: 'Unload', value: true, primary: true },
                { label: 'Keep MetaCube', value: false },
            ],
        });
        if (!unload) return false;
    }
    empty(app, datasets);
    closeOrganismPanel();
    return true;
}

/**
 * MetaCube emptied: no project, no network, its windows closed (the MetaDAG
 * window shows the next project; the SON window is made anew for the next
 * network); its samples' sampling sites leave with them.
 * @param {Object[]} [rows] - Its datasets, when the project still holds them
 */
function empty(app, rows = []) {
    runMenuAction('mc:file:new');
    for (const dataset of rows) {
        if (app.projectManager.getDataset(dataset.id)) app.projectManager.removeDataset(dataset.id);
    }
    MC.data._metadagDatasetId = null;
    MC.data._keggDatasetId = null;
    RenderPanelManager.get('metadag')?.hide();
    reshow = true;
    const son = RenderPanelManager.get('kegg-network');
    if (son && !son._disposed) {
        son.hide();
        son.dispose();
        placed.delete(son.panelId);
    }
    app.dockManager.recalculateLayout();
}

/** MetaCube's root: what its page's body holds (its dialogs, its settings' place) */
function makeRoot() {
    const root = document.createElement('div');
    root.id = 'metacube-root';
    root.className = 'metacube';
    root.innerHTML =
        '<div id="sceneGraphDialog" title="outliner" style="display:none"><div id="sceneGraphTree"></div></div>' +
        '<div id="settingsPanel" style="display:none"></div>';
    document.body.appendChild(root);
    return root;
}

const placed = new Set();

/**
 * MetaCube's windows docked right of the map, a new one in front of those
 * already there: the map keeps half the width it shares with them, they
 * share the other half. A window moved elsewhere stays where it was put.
 */
function placeBeside(app, panels) {
    const dock = app.dockManager;
    // The layout as the windows now stand (one may just have shown again)
    dock.recalculateLayout();
    const beside = (p) => dock.getDockedEdge(p) === 'right' && p.panelElement.style.display !== 'none';
    const already = [...placed].map((id) => RenderPanelManager.get(id)).filter((p) => p && beside(p));
    const shared = dock.container.getBoundingClientRect().width + already.reduce((sum, p) => sum + p.dockWidth, 0);
    for (const panel of panels) {
        if (placed.has(panel.panelId)) continue;
        placed.add(panel.panelId);
        makeDockable(panel, dock);
        dock.dockPanel(panel, 'right');
    }
    const docked = panels.filter(beside);
    for (const panel of docked) {
        panel.dockWidth = Math.floor(shared / 2 / docked.length);
        dock.setHome(panel, 'right');
    }
    dock.recalculateLayout();
}

function loadStyle(href) {
    return new Promise((resolve, reject) => {
        const link = Object.assign(document.createElement('link'), { rel: 'stylesheet', href });
        link.onload = resolve;
        link.onerror = () => reject(new Error(`${href} not loaded`));
        document.head.appendChild(link);
    });
}

function loadScript(src) {
    return new Promise((resolve, reject) => {
        const script = Object.assign(document.createElement('script'), { src });
        script.onload = resolve;
        script.onerror = () => reject(new Error(`${src} not loaded`));
        document.head.appendChild(script);
    });
}
