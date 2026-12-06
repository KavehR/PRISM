/**
 * A tutorial as data (src/tutorial/Tutorial.js): the steps of the project's
 * history it can replay, each caption its step's label made readable, the
 * file it is saved as (prism-tutorial/v1) and read back, its file name, the
 * Tutorials menu from data/tutorials/index.json.
 */
import { test, expect } from '@playwright/test';
import {
    captionOf,
    checkedTutorial,
    readingTime,
    startOf,
    TUTORIAL_FORMAT,
    tutorialFile,
    tutorialFileName,
    tutorialsMenu,
    tutorialSteps,
} from '../../src/tutorial/Tutorial.js';

const NBSP = ' ';
const gebco = { id: 'ds-1', name: 'GEBCO_2026', bundle: 'gebco' };
const medsea = { id: 'ds-2', name: 'MEDSEA Daily Temperature', bundle: 'medseaDaily' };

test('a caption is its step label made readable, for every kind a tutorial replays', () => {
    const cases = [
        [
            { kind: 'control', label: 'Opacity: 100% → 40% (GEBCO_2026)', rows: [gebco] },
            `Set GEBCO_2026's Opacity to 40${NBSP}%`,
        ],
        [
            { kind: 'control', label: 'Wireframe: false → true (GEBCO_2026)', rows: [gebco] },
            "Turn on GEBCO_2026's Wireframe",
        ],
        [
            { kind: 'control', label: 'Wireframe: true → false (GEBCO_2026)', rows: [gebco] },
            "Turn off GEBCO_2026's Wireframe",
        ],
        [
            { kind: 'control', label: 'Opacity: 1 → 0.4 (3 rows)', rows: [gebco, medsea, { id: 'x', name: 'X' }] },
            'Set Opacity to 0.4 on 3 rows',
        ],
        [
            {
                kind: 'control',
                label: 'Interpolation: linear → nearest (Coastlines)',
                rows: [{ id: 'c', name: 'Coastlines' }],
            },
            "Set Coastlines' Interpolation to nearest",
        ],
        [{ kind: 'panel', label: 'Projection: planar → spherical' }, 'Set Projection to spherical'],
        [{ kind: 'panel', label: 'Show grid: false → true' }, 'Turn on Show grid'],
        [
            { kind: 'clip', field: 'west', bucket: 'shared', rows: [], label: 'Clipping West (°): -6.24° → 5.00°' },
            "Set the clipping's West edge to 5.00°",
        ],
        [
            {
                kind: 'clip',
                field: 'topDepth',
                bucket: 'depth',
                rows: [medsea],
                label: 'Clipping Top Depth (km): 0 km → 100 km (MEDSEA Daily Temperature)',
            },
            "Set MEDSEA Daily Temperature's clipping top depth to 100 km",
        ],
        [
            { kind: 'gradient', label: 'Color Ramp Viridis (MEDSEA Daily Temperature)', rows: [medsea] },
            "Set MEDSEA Daily Temperature's Color Ramp to Viridis",
        ],
        [
            { kind: 'gradient', label: 'Gradient stops (MEDSEA Daily Temperature)', rows: [medsea] },
            "Edit MEDSEA Daily Temperature's gradient stops",
        ],
        [{ kind: 'eye', label: 'Hide GEBCO_2026', rows: [gebco] }, 'Hide GEBCO_2026'],
        [{ kind: 'eye', label: 'Show CIESM C1 (2 rows)', rows: [gebco, medsea] }, 'Show CIESM C1'],
        [{ kind: 'remove', label: 'Remove GEBCO_2026', rows: [gebco] }, 'Remove GEBCO_2026 from the project'],
        [{ kind: 'lasso', label: 'Lasso: Polygon' }, 'Draw a lasso (Polygon)'],
        // A label that is no change: as it is
        [{ kind: 'control', label: 'Something else', rows: [gebco] }, 'Something else'],
        [{ kind: 'unknown', label: 'Odd step' }, 'Odd step'],
    ];
    for (const [step, caption] of cases) expect(captionOf(step), step.label).toBe(caption);
});

test('a tutorial is made of the steps done that it can replay; the lasso and stubs apart', () => {
    const steps = [
        { id: 's1', kind: 'control', label: 'A' },
        { id: 's2', kind: 'lasso', label: 'Lasso: L' },
        { id: 's3', kind: 'remove', label: 'Remove X', stub: true },
        { id: 's4', kind: 'eye', label: 'Hide X' },
        { id: 's5', kind: 'gradient', label: 'undone' },
    ];
    const made = tutorialSteps({ steps, index: 3 });
    expect(made.steps.map((s) => s.id)).toEqual(['s1', 's4']);
    expect(made.skipped.map((s) => s.id)).toEqual(['s2', 's3']);
    expect(tutorialSteps({ steps, index: -1 })).toEqual({ steps: [], skipped: [] });
});

test('the file keeps each step but the history bookkeeping, with its caption; read back the same', () => {
    const view = { camera: { position: [0, 1, 2], target: [0, 0, 0], up: [0, 1, 0] }, currentProjection: 'planar' };
    const history = [
        {
            id: 's7',
            kind: 'control',
            control: 'opacity',
            label: 'Opacity: 100% → 40% (GEBCO_2026)',
            rows: [gebco],
            before: 1,
            after: 0.4,
            merge: 'control:ds-1:opacity',
            time: 123,
            view,
        },
        {
            id: 's9',
            kind: 'clip',
            field: 'west',
            userField: 'userWest',
            bucket: 'shared',
            rows: [],
            label: 'Clipping West (°): -6.24° → 5.00°',
            before: -6.24,
            after: 5,
            caption: '  Narrow the box from the west  ',
        },
        { id: 's10', kind: 'lasso', label: 'Lasso: L', before: null, after: {} },
    ];
    const file = tutorialFile({
        title: '  MEDSEA in three steps ',
        start: startOf('medsea-temperature.prism'),
        intro: 'Hello',
        end: 'Done',
        steps: history,
    });
    expect(file).toEqual({
        format: TUTORIAL_FORMAT,
        title: 'MEDSEA in three steps',
        start: { example: 'medsea-temperature' },
        intro: 'Hello',
        end: 'Done',
        steps: [
            {
                id: 's1',
                kind: 'control',
                control: 'opacity',
                label: 'Opacity: 100% → 40% (GEBCO_2026)',
                rows: [gebco],
                before: 1,
                after: 0.4,
                view,
                caption: `Set GEBCO_2026's Opacity to 40${NBSP}%`,
            },
            {
                id: 's2',
                kind: 'clip',
                field: 'west',
                userField: 'userWest',
                bucket: 'shared',
                rows: [],
                label: 'Clipping West (°): -6.24° → 5.00°',
                before: -6.24,
                after: 5,
                caption: 'Narrow the box from the west',
            },
        ],
    });
    // Saved and read back: the same tutorial
    expect(checkedTutorial(JSON.parse(JSON.stringify(file)))).toEqual(file);
});

test('a file read is checked: its format, its start, its steps; captions made where missing', () => {
    expect(() => checkedTutorial({ format: 'prism-project/v1', steps: [] }, 'x.json')).toThrow(/x\.json is not a/);
    expect(() => checkedTutorial({ format: TUTORIAL_FORMAT })).toThrow(/no steps/);
    expect(() => checkedTutorial({ format: TUTORIAL_FORMAT, start: { example: '../x' }, steps: [] })).toThrow(
        /no example/
    );
    const read = checkedTutorial({
        format: TUTORIAL_FORMAT,
        steps: [
            { kind: 'eye', label: 'Hide GEBCO_2026', rows: [gebco], before: {}, after: {}, view: 'not a view' },
            { kind: 'remove', label: 'Remove nothing' },
            { kind: 'lasso', label: 'Lasso: L' },
            'junk',
            { kind: 'panel', label: 'Projection: planar → spherical', control: 'Projection', rows: 'junk' },
        ],
    });
    expect(read.title).toBe('PRISM tutorial');
    expect(read.start).toEqual({ new: true });
    expect(read.steps).toEqual([
        {
            id: 's1',
            kind: 'eye',
            label: 'Hide GEBCO_2026',
            rows: [gebco],
            before: {},
            after: {},
            caption: 'Hide GEBCO_2026',
        },
        {
            id: 's2',
            kind: 'panel',
            label: 'Projection: planar → spherical',
            control: 'Projection',
            rows: [],
            caption: 'Set Projection to spherical',
        },
    ]);
});

test('a file name from its title; the start from an example file; reading time grows with the caption', () => {
    expect(tutorialFileName('MEDSEA Temperature: opacity, ramp & clipping')).toBe(
        'medsea-temperature-opacity-ramp-clipping.json'
    );
    expect(tutorialFileName('Température à 40 %')).toBe('temperature-a-40.json');
    expect(tutorialFileName('  ')).toBe('tutorial.json');
    expect(startOf('data/examples/medsea-temperature.prism')).toEqual({ example: 'medsea-temperature' });
    expect(startOf(null)).toEqual({ new: true });
    expect(startOf('two words.prism')).toEqual({ new: true });
    expect(readingTime('Hide it')).toBe(1500);
    expect(readingTime('one two three four five six seven eight nine ten')).toBe(2500);
    expect(readingTime('word '.repeat(100))).toBe(5000);
});

test('the Tutorials menu from its index: entries play their tutorial, a bad name greyed, none listed one line', () => {
    const menu = tutorialsMenu({
        format: 'prism-tutorials/v1',
        items: [
            { id: 't1', label: 'MEDSEA', name: 'medsea-temperature' },
            { separator: true },
            { id: 'g', label: 'Group', items: [{ id: 't2', label: 'Bad', name: '../x', hint: 'soon' }] },
        ],
    });
    expect(menu).toEqual({
        id: 'tutorials',
        label: 'Tutorials',
        items: [
            { id: 't1', label: 'MEDSEA', action: 'tutorials:play', tutorial: 'medsea-temperature' },
            { type: 'separator' },
            {
                id: 'g',
                label: 'Group',
                hasSubmenu: true,
                items: [{ id: 't2', label: 'Bad', disabled: true, hint: 'soon' }],
            },
        ],
    });
    expect(tutorialsMenu(null).items).toEqual([{ id: 'tutorials-none', label: 'No tutorial yet', disabled: true }]);
});
