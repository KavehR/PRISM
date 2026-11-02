/**
 * MetaCube opened on a host: its own page (index.html) or PRISM (plugin.js).
 * Both give it the Outliner, Visualization Controls, Raw Data and the dock
 * (host.app); its page also shows MetaCube's own menu bar (host.menuBar).
 * Each host makes its Outliner drive MetaCube (followOutliner).
 */
import { eventBus } from '../../src/utils/EventBus.js';
import { start } from './start.js';
import {
    hoverFromOutliner,
    metadagPanel,
    renderCube,
    selectElement,
    selectFromOutliner,
    setupScenes,
    toggleElementVisibility,
} from './MGS.2.geometry.js';
import { createFileGUI, createMenuBar, createSettingsGUI, initUI } from './MGS.2.GUI.js';
import { sampleClicked } from './mc-geo-markers.js';
import { makeDockable } from './mc-render-panel.js';

let opened = null;

/**
 * @param {Object} host
 * @param {Object} host.app - outlinerPanel, controlPanel, controlFactory, rawDataPanel, dockManager
 * @param {boolean} [host.menuBar=false] - MetaCube's own menu bar (its page)
 * @returns {Promise<void>} Resolves once MetaCube runs (once, whatever the calls)
 */
export function open(host) {
    opened ??= (async () => {
        await start();
        initUI();

        // The MetaDAG window, once the settings exist (createSettingsGUI)
        window.addEventListener('MC_UI:ready', () => {
            setupScenes();
            makeDockable(metadagPanel, host.app.dockManager);
        });

        createFileGUI(); // file I/O handlers (hidden inputs)
        if (host.menuBar) createMenuBar(); // File, Create, Examples, Windows
        createSettingsGUI(); // settings panel (sliders, dropdowns, operations)

        renderCube();
    })();
    return opened;
}

/**
 * MetaDAG Outliner nodes drive the 3-D view (a sample's row, in PRISM, its
 * species' sampling sites too: mc-geo-markers.js)
 * @returns {Function} Takes the Outliner's hold off
 */
export function followOutliner() {
    const offs = [
        eventBus.on('metadag:node:selected', ({ nodeKey, nodeType, mode }) => {
            // A pathway or reaction row: as a click in the view (Shift adds, Alt removes, else only it)
            if (nodeType === 'pathway' || nodeType === 'reaction') selectFromOutliner(nodeKey, mode);
            else selectElement(nodeKey, nodeType, null, true);
            if (nodeType === 'sample') sampleClicked(nodeKey);
        }),
        eventBus.on('metadag:node:hover', ({ nodeKey, nodeType, entering }) => {
            if (nodeType === 'pathway' || nodeType === 'reaction') hoverFromOutliner(nodeKey, nodeType, entering);
        }),
        eventBus.on('metadag:visibility:changed', ({ nodeKey, nodeType, visible }) => {
            toggleElementVisibility(nodeKey, nodeType, !visible);
        }),
    ];
    return () => offs.forEach((off) => off());
}
