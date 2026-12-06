/**
 * ProjectHistory.js - The project's one history (Kaveh 2026-11-29: "a more
 * robust undo / redo stack properly connected to the history bound to our
 * final tutorial generator. I am slightly frustrated to propose those things
 * as greyed so far."; his choices "One for the project", "All but the
 * camera", "Ready now, build after").
 *
 * A step is data: its kind (a control's value, an Outliner eye, a layer's
 * gradient, the clipping box, the projection, the lasso, a row removed), the
 * rows it changed (by id, with what the examples' recipes find them by:
 * bundle key, name), its value before and after, a label and its time. Each
 * kind says how a value is put back (`define(kind, {apply, saved?})`),
 * through the code the user's own change runs, so the scene and the controls
 * agree. Undo puts `before` back, redo `after`; a new step after an undo
 * drops the steps undone; the newest MAX_STEPS are kept. Nothing is recorded
 * while a step is put back or while code changes the project on its own (a
 * project or an example opening, the page's start: `quietly`), nor a step
 * that changes nothing. A step of the same `merge` key as the last one,
 * within MERGE_MS, joins it (a slider stepped by its arrow keys, a value
 * typed then nudged). The steps are saved with the project (`serialize`,
 * `restore`); a kind that cannot be (`saved: false`: a removed row's data)
 * saves a stub the history stops at. Their data is what a tutorial replays
 * (src/tutorial/): each step also keeps the view of its moment (`view`: the
 * camera, the projection, the data viewport, as a saved project keeps its
 * view), never put back by undo or redo, where a tutorial flies the camera
 * before the step's action.
 *
 * @license MIT
 */
import { bundledDataset, bundleKeyOf } from '../app/BundledData.js';
import { eventBus } from '../utils/EventBus.js';
import { createLogger } from '../utils/Logger.js';

const log = createLogger('ProjectHistory');

export const HistoryEvents = Object.freeze({
    /** The steps or the place in them changed: {state} */
    CHANGED: 'history:changed',
});

export const HISTORY_FORMAT = 'prism-history/v1';

/** The newest steps kept */
export const MAX_STEPS = 200;

/** A step joins the last one of its merge key within this time (ms) */
export const MERGE_MS = 1200;

/** Whether two values are the same (objects by their JSON; never a removed row's entry against nothing) */
const same = (a, b) => {
    if (a === b) return true;
    if (a == null || b == null || typeof a !== 'object' || typeof b !== 'object') return false;
    try {
        return JSON.stringify(a) === JSON.stringify(b);
    } catch {
        return false; // (a lasso's state with a cycle: a change)
    }
};

/** A view as a step keeps it: plain data (a copy: the page's own objects change), none when it cannot be read */
function viewCopy(read) {
    if (!read) return undefined;
    try {
        const view = read();
        return view ? JSON.parse(JSON.stringify(view)) : undefined;
    } catch (err) {
        log.warn('view not kept with the step:', err.message);
        return undefined;
    }
}

/**
 * @param {Object} [options]
 * @param {number} [options.max] - The newest steps kept
 * @param {Function} [options.now] - The clock (ms), for tests
 * @param {Function} [options.view] - The view of the moment (Prism.js captureView), kept with each step recorded
 */
export function createHistory({ max = MAX_STEPS, now = () => Date.now(), view = null } = {}) {
    /** @type {Object[]} */
    let steps = [];
    /** The last step done (-1: none) */
    let index = -1;
    let quiet = 0;
    let applying = false;
    let nextId = 1;
    let readView = view;
    /** Undo / redo one after another: a kind may put its value back asynchronously (a row added again) */
    let queue = Promise.resolve();
    const kinds = new Map();

    const state = () => ({
        steps: steps.map((s) => ({ ...s })),
        index,
        canUndo: index >= 0 && !steps[index].stub,
        canRedo: index < steps.length - 1 && !steps[index + 1].stub,
        undoLabel: index >= 0 ? steps[index].label : '',
        redoLabel: index < steps.length - 1 ? steps[index + 1].label : '',
    });
    const changed = () => eventBus.emit(HistoryEvents.CHANGED, { state: state() });

    /** How a kind's values are put back: apply(step, value, side) with side 'before' (undo) or 'after' (redo) */
    function define(kind, { apply, saved = true }) {
        kinds.set(kind, { apply, saved });
    }

    /**
     * A change the user made, with the view of its moment (the joined step: the view at its last nudge).
     * @param {{kind: string, label: string, before: *, after: *, rows?: Object[], merge?: string}} step
     * @returns {Object|null} The step recorded, null when none (quiet, putting a step back, no change)
     */
    function record(step) {
        if (quiet > 0 || applying) return null;
        if (!kinds.has(step.kind)) {
            log.warn(`no kind "${step.kind}": not recorded`);
            return null;
        }
        const time = now();
        const last = index === steps.length - 1 ? steps[index] : null;
        if (step.merge && last && last.merge === step.merge && time - last.time < MERGE_MS) {
            last.after = step.after;
            last.label = step.label;
            last.time = time;
            const seen = viewCopy(readView);
            if (seen) last.view = seen;
            if (same(last.before, last.after)) {
                steps.pop();
                index--;
            }
            changed();
            return last;
        }
        if (same(step.before, step.after)) return null;
        steps.length = index + 1;
        const seen = viewCopy(readView);
        const recorded = { ...step, id: `s${nextId++}`, time, ...(seen && { view: seen }) };
        steps.push(recorded);
        if (steps.length > max) steps.splice(0, steps.length - max);
        index = steps.length - 1;
        changed();
        return recorded;
    }

    function put(step, side, value = step[side]) {
        const kind = kinds.get(step.kind);
        applying = true;
        let done;
        try {
            done = kind.apply(step, value, side);
        } catch (err) {
            applying = false;
            throw err;
        }
        return Promise.resolve(done).finally(() => {
            applying = false;
        });
    }

    const queued = (fn) => {
        const run = queue.then(fn, fn);
        queue = run.catch((err) => log.error('history step not put back:', err));
        return run;
    };

    /**
     * A value put through a step's kind as undo and redo put theirs, recording nothing, the history's place unmoved: a
     * tutorial's slider on its way to the step's value (src/tutorial/TutorialPlayer.js)
     * @param {Object} step
     * @param {*} value
     * @returns {Promise<void>}
     */
    function show(step, value) {
        if (!kinds.has(step.kind)) return Promise.resolve();
        return queued(() => put(step, 'after', value));
    }

    /** @returns {Promise<boolean>} Whether a step was undone */
    function undo() {
        return queued(async () => {
            if (index < 0 || steps[index].stub) return false;
            const step = steps[index];
            await put(step, 'before');
            // (a new project meanwhile forgot it)
            const at = steps.indexOf(step);
            if (at >= 0) index = at - 1;
            changed();
            return at >= 0;
        });
    }

    /** @returns {Promise<boolean>} Whether a step was redone */
    function redo() {
        return queued(async () => {
            const step = steps[index + 1];
            if (!step || step.stub) return false;
            await put(step, 'after');
            const at = steps.indexOf(step);
            if (at >= 0) index = at;
            changed();
            return at >= 0;
        });
    }

    /** Undoes or redoes until the step `id` is the last done (a stub stops it) */
    async function jumpTo(id) {
        const target = steps.findIndex((s) => s.id === id);
        if (target < 0) return;
        while (index > target && (await undo()));
        while (index < target && (await redo()));
    }

    /** Forgets a step: undone first with those after it (they stay, to redo) */
    async function remove(id) {
        const at = steps.findIndex((s) => s.id === id);
        if (at < 0) return false;
        while (index >= at && (await undo()));
        if (index >= at) return false;
        steps.splice(at, 1);
        changed();
        return true;
    }

    /** Forgets every step (a new project) */
    function clear() {
        steps = [];
        index = -1;
        changed();
    }

    /**
     * Runs fn with nothing recorded (code changing the project on its own).
     * @template T
     * @param {() => T} fn
     * @returns {T}
     */
    function quietly(fn) {
        quiet++;
        let out;
        try {
            out = fn();
        } catch (err) {
            quiet--;
            throw err;
        }
        if (out && typeof out.then === 'function') return out.finally(() => quiet--);
        quiet--;
        return out;
    }

    /**
     * Records nothing until the function it returns is called (once): code
     * changing the project on its own over several turns (the page's start).
     * @returns {() => void}
     */
    function hold() {
        quiet++;
        let held = true;
        return () => {
            if (!held) return;
            held = false;
            quiet--;
        };
    }

    /** @returns {Object} The steps as a project saves them */
    function serialize() {
        return {
            format: HISTORY_FORMAT,
            index,
            steps: steps.map((s) =>
                kinds.get(s.kind)?.saved === false || s.stub
                    ? { id: s.id, kind: s.kind, label: s.label, time: s.time, rows: s.rows, stub: true }
                    : s
            ),
        };
    }

    /** Takes the steps a project saved (any earlier history forgotten); another format: none */
    function restore(data) {
        steps = [];
        index = -1;
        if (data?.format === HISTORY_FORMAT && Array.isArray(data.steps)) {
            steps = data.steps
                .filter((s) => s && typeof s.kind === 'string')
                .map((s) => ({ ...s, stub: s.stub || !kinds.has(s.kind) || undefined }));
            index = Math.min(Number.isInteger(data.index) ? data.index : steps.length - 1, steps.length - 1);
            nextId = steps.reduce((n, s) => Math.max(n, Number(String(s.id).slice(1)) + 1 || n), nextId);
        }
        changed();
    }

    /**
     * What gives the view each step recorded keeps (the page's: Prism.js captureView)
     * @param {Function|null} fn - () => the view, null: none kept
     */
    function setView(fn) {
        readView = typeof fn === 'function' ? fn : null;
    }

    return {
        define,
        record,
        undo,
        redo,
        show,
        jumpTo,
        remove,
        clear,
        quietly,
        hold,
        serialize,
        restore,
        setView,
        state,
        /** Whether a step is being put back (its kind's apply runs) */
        get applying() {
            return applying;
        },
        /** Whether changes are recorded now */
        get recording() {
            return quiet === 0 && !applying;
        },
    };
}

/** The page's one history */
export const projectHistory = createHistory();

/**
 * A row as a step names it: its id, with what the examples' recipes find it
 * by (its bundle key, its name: RecipeRunner stepDataset) and its Outliner
 * group (two rows of one name in two groups: a tutorial's start opened again).
 * @param {Object} dataset
 * @returns {{id: string, name: string, bundle?: string, group?: string}}
 */
export function rowOf(dataset) {
    const bundle = bundleKeyOf(dataset);
    const group = dataset.dataMetadata?.group;
    return { id: dataset.id, name: dataset.name, ...(bundle && { bundle }), ...(group && { group }) };
}

/**
 * The row a step names, as the recipes find it: by id, else its bundle key, else its name in its group, else its name.
 * @returns {Object|null} The dataset
 */
export function findRow(projectManager, row) {
    const all = () => projectManager.getAllDatasets();
    return (
        projectManager.getDataset(row.id) ??
        (row.bundle ? bundledDataset(projectManager, row.bundle) : null) ??
        (row.group ? all().find((d) => d.name === row.name && d.dataMetadata?.group === row.group) : null) ??
        all().find((d) => d.name === row.name) ??
        null
    );
}

/** "GEBCO 2026", "3 rows": who a step changed, for its label */
export const rowsLabel = (rows) => (rows.length === 1 ? rows[0].name : `${rows.length} rows`);
