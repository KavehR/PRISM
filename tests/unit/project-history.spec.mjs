/**
 * The project's one history (src/history/ProjectHistory.js; Kaveh 2026-11-29,
 * "One for the project", "All but the camera", "Ready now, build after"):
 * steps of data put back by their kind, undone and redone in order, a new
 * step dropping those undone; nothing recorded while quiet or while a step is
 * put back; nudges of one control joined; saved and restored, a kind that
 * cannot be saved kept as a stub the history stops at.
 */
import { test, expect } from '@playwright/test';
import { createHistory, findRow, HISTORY_FORMAT, MERGE_MS, rowOf } from '../../src/history/ProjectHistory.js';

/** A history over one value, with a clock the test moves */
function setup(options = {}) {
    const world = { value: 0, applied: [] };
    let clock = 1000;
    const history = createHistory({ now: () => clock, ...options });
    history.define('value', {
        apply: (step, value, side) => {
            world.value = value;
            world.applied.push(`${side}:${value}`);
        },
    });
    /** The user sets the value: the change happens, then it is recorded */
    const set = (value, extra = {}) => {
        const before = world.value;
        world.value = value;
        return history.record({ kind: 'value', label: `Value ${before} -> ${value}`, before, after: value, ...extra });
    };
    return { world, history, set, tick: (ms) => (clock += ms) };
}

test('undo puts each value back in turn, redo forward again; the state names the next steps', async () => {
    const { world, history, set } = setup();
    set(1);
    set(2);
    expect(history.state()).toMatchObject({ index: 1, canUndo: true, canRedo: false, undoLabel: 'Value 1 -> 2' });
    expect(await history.undo()).toBe(true);
    expect(world.value).toBe(1);
    expect(await history.undo()).toBe(true);
    expect(world.value).toBe(0);
    expect(await history.undo()).toBe(false);
    expect(history.state()).toMatchObject({ index: -1, canUndo: false, canRedo: true, redoLabel: 'Value 0 -> 1' });
    expect(await history.redo()).toBe(true);
    expect(await history.redo()).toBe(true);
    expect(await history.redo()).toBe(false);
    expect(world.value).toBe(2);
    expect(world.applied).toEqual(['before:1', 'before:0', 'after:1', 'after:2']);
});

test('a new step after an undo drops the steps undone; no change, no step; the newest kept', async () => {
    const { world, history, set } = setup({ max: 3 });
    set(1);
    set(2);
    await history.undo();
    set(5);
    expect(history.state().steps.map((s) => s.after)).toEqual([1, 5]);
    expect(history.state().canRedo).toBe(false);
    expect(set(5)).toBeNull();
    set(6);
    set(7);
    set(8);
    expect(history.state().steps.map((s) => s.after)).toEqual([6, 7, 8]);
    expect(world.value).toBe(8);
});

test('nothing is recorded while quiet or while a step is put back', async () => {
    const { world, history, set } = setup();
    history.define('echo', {
        // Putting a value back runs the user's code path, which would record it again
        apply: (step, value) => {
            world.value = value;
            set(value + 100);
        },
    });
    expect(history.quietly(() => set(1))).toBeNull();
    await history.quietly(async () => {
        await Promise.resolve();
        set(2);
    });
    expect(history.state().steps).toEqual([]);
    expect(history.recording).toBe(true);
    history.record({ kind: 'echo', label: 'Echo', before: 2, after: 3 });
    await history.undo();
    expect(history.state().steps.map((s) => s.kind)).toEqual(['echo']);
});

test('nudges of one control join its last step; later, or another control, a step of their own', () => {
    const { history, set, tick } = setup();
    set(1, { merge: 'opacity' });
    tick(MERGE_MS / 2);
    set(2, { merge: 'opacity' });
    expect(history.state().steps.map((s) => [s.before, s.after])).toEqual([[0, 2]]);
    tick(MERGE_MS + 1);
    set(3, { merge: 'opacity' });
    set(4, { merge: 'size' });
    expect(history.state().steps.map((s) => [s.before, s.after])).toEqual([
        [0, 2],
        [2, 3],
        [3, 4],
    ]);
    // Nudged back to where it started: the step goes
    set(3, { merge: 'size' });
    expect(history.state().steps.length).toBe(2);
});

test('a kind put back asynchronously: undo and redo wait for it, in order', async () => {
    const { world, history } = setup();
    const order = [];
    history.define('slow', {
        apply: async (step, value) => {
            await new Promise((done) => setTimeout(done, 20));
            world.value = value;
            order.push(value);
        },
    });
    history.record({ kind: 'slow', label: 'A', before: 0, after: 1 });
    history.record({ kind: 'slow', label: 'B', before: 1, after: 2 });
    await Promise.all([history.undo(), history.undo(), history.redo()]);
    expect(order).toEqual([1, 0, 1]);
    expect(history.state().index).toBe(0);
});

test('jumps to a step; forgets one, those after it kept to redo', async () => {
    const { world, history, set } = setup();
    set(1);
    set(2);
    set(3);
    const [a, b] = history.state().steps;
    await history.jumpTo(a.id);
    expect(world.value).toBe(1);
    expect(await history.remove(b.id)).toBe(true);
    expect(history.state().steps.map((s) => s.after)).toEqual([1, 3]);
    await history.redo();
    expect(world.value).toBe(3);
});

test('saved with the project and restored; a kind that cannot be saved is a stub the history stops at', async () => {
    const { world, history, set } = setup();
    history.define('row', { apply: () => {}, saved: false });
    set(1);
    history.record({ kind: 'row', label: 'Remove row', before: { entry: 'big' }, after: null, rows: [{ id: 'a' }] });
    set(2);
    const saved = JSON.parse(JSON.stringify(history.serialize()));
    expect(saved.format).toBe(HISTORY_FORMAT);
    expect(saved.steps[1]).toEqual({
        id: saved.steps[1].id,
        kind: 'row',
        label: 'Remove row',
        time: 1000,
        rows: [{ id: 'a' }],
        stub: true,
    });

    const again = setup();
    again.history.define('row', { apply: () => {}, saved: false });
    again.world.value = 2;
    again.history.restore(saved);
    expect(again.history.state()).toMatchObject({ index: 2, canUndo: true, undoLabel: 'Value 1 -> 2' });
    expect(await again.history.undo()).toBe(true);
    expect(again.world.value).toBe(1);
    // The stub: no undo past it
    expect(again.history.state().canUndo).toBe(false);
    expect(await again.history.undo()).toBe(false);
    // New steps after the restored ones get their own ids
    again.set(9);
    const ids = again.history.state().steps.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    // Another format: nothing
    again.history.restore({ format: 'other', steps: [{ kind: 'value' }] });
    expect(again.history.state().steps).toEqual([]);
    expect(world.value).toBe(2);
});

test('each step keeps the view of its moment (a copy), a joined step the last; none read while quiet; undo leaves it', async () => {
    let seen = { camera: { position: [1, 2, 3] }, currentProjection: 'planar' };
    let reads = 0;
    const { world, history, set, tick } = setup({
        view: () => {
            reads++;
            return seen;
        },
    });
    set(1);
    const [first] = history.state().steps;
    expect(first.view).toEqual({ camera: { position: [1, 2, 3] }, currentProjection: 'planar' });
    // A copy: the page's own objects move on
    seen.camera.position[0] = 9;
    expect(history.state().steps[0].view.camera.position).toEqual([1, 2, 3]);

    // A joined nudge: the view at its end
    seen = { camera: { position: [4, 5, 6] } };
    set(2, { merge: 'opacity' });
    tick(MERGE_MS / 2);
    seen = { camera: { position: [7, 8, 9] } };
    set(3, { merge: 'opacity' });
    expect(history.state().steps.map((s) => s.view.camera.position)).toEqual([
        [1, 2, 3],
        [7, 8, 9],
    ]);

    // Nothing recorded, nothing read
    const before = reads;
    history.quietly(() => set(4));
    expect(set(4)).toBeNull();
    expect(reads).toBe(before);

    // Undo and redo put values back, never a view; the view is saved with the step
    await history.undo();
    expect(world.value).toBe(1);
    expect(history.serialize().steps[1].view).toEqual({ camera: { position: [7, 8, 9] } });

    // A view that cannot be read: the step is kept without one; none given later: none kept
    history.setView(() => {
        throw new Error('no camera yet');
    });
    expect(set(5).view).toBeUndefined();
    history.setView(null);
    expect(set(6).view).toBeUndefined();
});

test('a value shown through a step kind (a tutorial slider on its way) records nothing and moves no place', async () => {
    const { world, history, set } = setup();
    set(1);
    const [step] = history.state().steps;
    await history.show(step, 0.5);
    expect(world.value).toBe(0.5);
    expect(world.applied).toEqual(['after:0.5']);
    expect(history.state()).toMatchObject({ index: 0, canUndo: true });
    expect(history.state().steps.length).toBe(1);
});

test('a row is found again in another session: by its name in its Outliner group when two rows share the name', () => {
    const ds = (id, name, group) => ({ id, name, dataSource: {}, dataMetadata: group ? { group } : {} });
    // Recorded: the potential tsunamis' "Depth colours", a session's id
    const recorded = rowOf(ds('old-2', 'Depth colours', 'Potential tsunamis'));
    expect(recorded).toEqual({ id: 'old-2', name: 'Depth colours', group: 'Potential tsunamis' });
    expect(rowOf(ds('x', 'Coastlines'))).toEqual({ id: 'x', name: 'Coastlines' });
    // Played: the same rows, new ids
    const rows = [
        ds('new-1', 'Depth colours', 'Recorded tsunamis'),
        ds('new-2', 'Depth colours', 'Potential tsunamis'),
    ];
    const pm = { getDataset: (id) => rows.find((d) => d.id === id), getAllDatasets: () => rows };
    expect(findRow(pm, recorded)?.id).toBe('new-2');
    // Its own id first; a row without a group (a step saved before): the name alone
    expect(findRow(pm, { ...recorded, id: 'new-1' })?.id).toBe('new-1');
    expect(findRow(pm, { id: 'old', name: 'Depth colours' })?.id).toBe('new-1');
    expect(findRow(pm, { id: 'old', name: 'Gone' })).toBeNull();
});
