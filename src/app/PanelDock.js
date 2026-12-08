/**
 * PanelDock.js - The Outliner and the dock the panels share: a panel docks to
 * an edge of the window (the 3-D view takes the space left) or floats.
 * Visualization Controls dock right and the Outliner left, shown; the panels
 * the page already made join floating, later ones as the page adds them.
 * Once every panel is in, the layout comes back (restore): the app's saved
 * layout, stored again from then on as panels move; a spin-off's from its
 * manifest, never stored (the saved layout is the app's, one for the whole
 * site). Project files carry the layout too.
 */
import { DockManager } from '../ui/DockManager.js';
import { applyDockableBehavior } from '../ui/mixins/DockablePanelMixin.js';
import { OutlinerPanel } from '../ui/panels/OutlinerPanel.js';

/**
 * Create the Outliner (app.outlinerPanel) and the dock (app.dockManager).
 * @param {Object} app - controlPanel, projectManager, layers, manifest;
 *   menuBar, gradientManager, perfMonitor, dataAnalysisPanel, legendPanel,
 *   rawDataPanel, historyPanel and dataCentre when the page has them
 * @param {Object} page
 * @param {Function} page.resize - The 3-D view's new size (the docked panels changed)
 * @returns {{add: Function, restore: Function}}
 */
export function createPanelDock(app, page) {
    app.outlinerPanel = new OutlinerPanel(document.body);
    // The reference terrain its DEM menu picks
    app.outlinerPanel.terrain = app.layers.terrain;
    // Its "On select go to", unticked, where the camera flies back to a row's view (the View folder's Data Centre orbit)
    if (app.dataCentre) app.outlinerPanel.offerGoTo();

    // A page without the menu bar (a spin-off's Menus off) docks from the top edge
    const dock = new DockManager('canvas-container', page.resize, { menuBar: !!app.menuBar });
    app.dockManager = dock;
    // Nothing stored while the panels come in: restore() reads the saved layout first
    dock.suspendSaving();

    app.projectManager.registerExtension('dockLayout', {
        serialize: () => dock.getLayoutState(),
        deserialize: (state) => dock.applyLayoutState(state),
    });

    /**
     * A panel joins the dock, docked to that edge (its home, Reset Layout's) or floating.
     * @param {Object} panel - panelId, panelElement, dockWidth, dockHeight
     * @param {string} [edge] - 'left', 'right', 'top' or 'bottom'
     */
    const add = (panel, edge) => {
        dock.registerPanel(panel);
        applyDockableBehavior(panel, dock);
        if (!edge) return;
        dock.dockPanel(panel, edge);
        dock.setHome(panel, edge);
    };

    add(app.controlPanel, 'right');
    add(app.outlinerPanel, 'left');
    app.outlinerPanel.show();
    // These two leave the dock when hidden
    for (const panel of [app.perfMonitor, app.dataAnalysisPanel]) if (panel) panel._dockManager = dock;
    const made = [
        app.gradientManager,
        app.perfMonitor,
        app.dataAnalysisPanel,
        app.legendPanel,
        app.rawDataPanel,
        app.historyPanel,
    ];
    for (const panel of made.filter(Boolean)) add(panel);

    /**
     * The layout back, every panel in: the app's saved one, stored again from
     * now on; a spin-off's from its manifest (spinoff.dockLayout, as
     * getLayoutState gives it), never stored.
     */
    const restore = () => {
        const spinoff = app.manifest?.spinoff;
        if (!spinoff) {
            dock.restoreLayout();
            dock.resumeSaving();
        } else if (spinoff.dockLayout) {
            dock.applyLayoutState(spinoff.dockLayout);
        }
    };

    return { add, restore };
}
