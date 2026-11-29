/**
 * historyKinds.js - What each kind of step of the project's history puts
 * back (ProjectHistory.js; Kaveh 2026-11-29, "All but the camera"), through
 * the code the user's own change runs, so the scene, its rows and the
 * controls agree:
 * - control: a row's Visualization Controls value (its bridge, as a
 *   selection replays it; its widget when the panel shows those rows);
 * - panel: a control of the View, Projection, Lasso folders by its name (its
 *   widget, then what its change does: Projection switches as the user's);
 * - eye: Outliner eyes (each row as it was: a group's mixed eyes too);
 * - gradient: a layer's stops and Color Ramp (GradientManager.restoreRamp);
 * - clip: the Geographic Clipping value a slider moved, in the box it moved
 *   (ClippingManager.restoreClip);
 * - lasso: the lasso's shape (LassoTool.restoreState; not kept in a file);
 * - remove: a row removed in the Outliner, back from its entry as File >
 *   Merge Project restores one (selected again if it was), removed again by
 *   redo (not kept in a file).
 * A new project (File > New, each example or project opened: NEW_PROJECT)
 * starts with no history; a project saves its history (its extension
 * 'history') and brings it back when opened.
 *
 * @license MIT
 */
import { ProjectEvents } from '../project/ProjectManager.js';
import { createBridgeForDataset } from '../ui/bridges/ControlBridges.js';
import { eventBus } from '../utils/EventBus.js';
import { findRow, projectHistory } from './ProjectHistory.js';

/**
 * @param {Object} app - projectManager, and as they come: controlPanel,
 *   controlFactory, outlinerPanel, gradientManager, clippingManager,
 *   lassoTool, bundles
 * @param {Object} [history]
 */
export function linkProjectHistory(app, history = projectHistory) {
    const pm = app.projectManager;

    history.define('control', {
        apply(step, value) {
            const rows = (step.rows ?? []).map((row) => findRow(pm, row)).filter(Boolean);
            for (const ds of rows) createBridgeForDataset(app, ds).applyValue(step.control, value);
            app.controlFactory?.showValue(
                step.control,
                value,
                rows.map((ds) => ds.id)
            );
        },
    });

    history.define('panel', {
        apply(step, value) {
            app.controlPanel?.controls.get(step.control)?.apply?.(value);
        },
    });

    history.define('eye', {
        apply(step, values) {
            const changed = new Map();
            for (const row of step.rows ?? []) {
                const ds = findRow(pm, row);
                const visible = values?.[row.id];
                if (!ds || typeof visible !== 'boolean') continue;
                if ((ds.visualization.visible !== false) !== visible) ds.setVisible(visible);
                if (!changed.has(visible)) changed.set(visible, []);
                changed.get(visible).push(ds.id);
            }
            app.outlinerPanel?.showVisibility?.([...changed.values()].flat());
            // As the user's eye click does (the Data Centre orbit glides its pivot)
            for (const [visible, datasetIds] of changed) {
                eventBus.emit('dataset:outliner-eye', { datasetIds, visible });
            }
        },
    });

    history.define('gradient', {
        apply(step, ramp) {
            const ds = step.rows?.[0] ? findRow(pm, step.rows[0]) : null;
            if (ds && ramp) app.gradientManager?.restoreRamp(ds, ramp);
        },
    });

    history.define('clip', {
        apply(step, value) {
            app.clippingManager?.restoreClip(step, value);
        },
    });

    history.define('lasso', {
        saved: false,
        apply(step, state) {
            app.lassoTool?.restoreState(state);
        },
    });

    history.define('remove', {
        saved: false,
        async apply(step, value, side) {
            const row = step.rows[0];
            if (side === 'before') {
                if (pm.getDataset(row.id) || !value?.entry) return;
                await app.bundles?.restore(row.name, [value.entry], { ask: false });
                // Its layer came after the view's box: it clips to its box now
                app.clippingManager?.updateUniforms();
                if (value.selected && pm.getDataset(row.id)) pm.setActiveDataset(row.id);
            } else {
                const ds = pm.getDataset(row.id);
                if (!ds) return;
                ds.setVisible(false);
                pm.removeDataset(ds.id);
            }
        },
    });

    eventBus.on(ProjectEvents.NEW_PROJECT, () => history.clear());
    pm?.registerExtension?.('history', {
        serialize: () => (history.state().steps.length ? history.serialize() : undefined),
        deserialize: (data) => history.restore(data),
    });
}
