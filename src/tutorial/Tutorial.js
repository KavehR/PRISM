/**
 * Tutorial.js - A tutorial as data (prism-tutorial/v1): what it starts from (an
 * example, or an empty project), an introduction, the steps of the project's
 * history it replays (src/history/ProjectHistory.js: each with its kind, rows,
 * values, label and the view of its moment), each with a caption, and an end
 * sentence. Made from the history by File > Convert to Tutorial
 * (TutorialWindow.js), played in the page by TutorialPlayer.js
 * (prism-app.html?tutorial=<name>: data/tutorials/<name>.json, listed in
 * data/tutorials/index.json). Pure: no page, no app.
 *
 * A caption is the step's label made readable ("Opacity: 100% → 40% (GEBCO
 * 2026)" → "Set GEBCO 2026's Opacity to 40 %"), the author's to rewrite.
 *
 * @license MIT
 */

export const TUTORIAL_FORMAT = 'prism-tutorial/v1';
export const TUTORIALS_INDEX_FORMAT = 'prism-tutorials/v1';

/** Where the tutorials are, from the page */
export const TUTORIALS_PATH = 'data/tutorials/';

/** The kinds a tutorial replays (the lasso's shape not yet) */
export const PLAYED_KINDS = Object.freeze(['control', 'panel', 'eye', 'gradient', 'clip', 'remove']);

/** A tutorial's name in a page address and its file's: letters, digits, - and _ */
const NAME = /^[A-Za-z0-9_-]+$/;

/** A step's fields the file leaves out: the history's own bookkeeping */
const UNSAVED = new Set(['id', 'time', 'merge', 'stub']);

/** A non-breaking space (a value and its % sign stay together) */
const NBSP = ' ';

/** @returns {boolean} Whether a tutorial name can be one (?tutorial=<name>) */
export const isTutorialName = (name) => typeof name === 'string' && NAME.test(name);

/** @returns {boolean} Whether a step of the history can be replayed by a tutorial */
export const playable = (step) => !!step && !step.stub && PLAYED_KINDS.includes(step.kind);

/**
 * The steps a tutorial can be made of: those done (an undone step is not part of what the project shows), in order;
 * those it cannot replay apart (the lasso, a step a saved project kept as a stub).
 * @param {{steps: Object[], index: number}} state - The history's state
 * @returns {{steps: Object[], skipped: Object[]}}
 */
export function tutorialSteps(state) {
    const done = (state?.steps ?? []).slice(0, (state?.index ?? -1) + 1);
    return { steps: done.filter(playable), skipped: done.filter((s) => !playable(s)) };
}

/** "GEBCO 2026", "3 rows": who a step names, as its label ends (ProjectHistory.js rowsLabel) */
const whoOf = (rows) => (!rows?.length ? null : rows.length === 1 ? rows[0].name : `${rows.length} rows`);

/** "GEBCO 2026's", "Coastlines'" */
const whose = (name) => (/s$/i.test(name) ? `${name}'` : `${name}'s`);

/** A shown value as a caption writes it: "40%" → "40 %" */
const readable = (value) =>
    String(value)
        .trim()
        .replace(/(\d)\s?%/g, `$1${NBSP}%`);

/** A label without the rows it names at its end ("Opacity: 1 → 0.4 (GEBCO 2026)" → "Opacity: 1 → 0.4") */
function withoutRows(label, rows) {
    const who = whoOf(rows);
    const suffix = who ? ` (${who})` : '';
    return suffix && label.endsWith(suffix) ? label.slice(0, -suffix.length) : label;
}

/** "Name: before → after" → {name, before, after}; null when the label is not one */
function change(text) {
    const arrow = text.lastIndexOf(' → ') >= 0 ? ' → ' : ' -> ';
    const at = text.lastIndexOf(arrow);
    const colon = text.indexOf(': ');
    if (at < 0 || colon < 0 || colon > at) return null;
    return { name: text.slice(0, colon), before: text.slice(colon + 2, at), after: text.slice(at + arrow.length) };
}

/** "Set GEBCO 2026's Opacity to 40 %", "Turn on Wireframe", "Set Opacity to 40 % on 3 rows" */
function setCaption(name, after, rows) {
    const who = whoOf(rows);
    const own = who && rows.length === 1 ? `${whose(who)} ` : '';
    const on = who && rows.length > 1 ? ` on ${who}` : '';
    if (after === 'true') return `Turn on ${own}${name}${on}`;
    if (after === 'false') return `Turn off ${own}${name}${on}`;
    return `Set ${own}${name} to ${readable(after)}${on}`;
}

/** A clipping slider's field as a caption names it */
const CLIP_FIELDS = Object.freeze({
    west: 'West edge',
    east: 'East edge',
    south: 'South edge',
    north: 'North edge',
    topDepth: 'top depth',
    bottomDepth: 'bottom depth',
});

/**
 * A step's caption, its label made readable.
 * @param {{kind: string, label: string, rows?: Object[], field?: string}} step
 * @returns {string}
 */
export function captionOf(step) {
    const label = String(step?.label ?? '').trim();
    const rows = step?.rows ?? [];
    const text = withoutRows(label, rows);
    switch (step?.kind) {
        case 'control':
        case 'panel': {
            const c = change(text);
            return c ? setCaption(c.name, c.after, step.kind === 'control' ? rows : []) : label;
        }
        case 'clip': {
            const c = change(text);
            if (!c) return label;
            const field = CLIP_FIELDS[step.field] ?? c.name.replace(/^Clipping /, '').replace(/ \(.*\)$/, '');
            const own = rows.length === 1 ? `${whose(rows[0].name)} clipping` : "the clipping's";
            return `Set ${own} ${field} to ${readable(c.after)}`;
        }
        case 'gradient': {
            const one = rows.length === 1 ? rows[0].name : null;
            const ramp = /^Color Ramp (.+)$/.exec(text);
            if (ramp) return one ? `Set ${whose(one)} Color Ramp to ${ramp[1]}` : `Set the Color Ramp to ${ramp[1]}`;
            if (text === 'Gradient stops') return one ? `Edit ${whose(one)} gradient stops` : 'Edit the gradient stops';
            return one ? `${text} for ${one}` : text;
        }
        case 'eye':
            return text;
        case 'remove':
            return /^Remove .+/.test(text) ? `${text} from the project` : text;
        case 'lasso':
            return /^Lasso: (.+)$/.test(text) ? `Draw a lasso (${text.slice(7)})` : text;
        default:
            return label;
    }
}

/**
 * A step as a tutorial file keeps it: the history's step but its bookkeeping (a new id, given by its place), with its
 * caption.
 * @param {Object} step
 * @param {number} i - Its place in the tutorial
 * @returns {Object}
 */
function savedStep(step, i) {
    const out = { id: `s${i + 1}` };
    for (const [key, value] of Object.entries(step)) {
        if (!UNSAVED.has(key) && value !== undefined) out[key] = value;
    }
    out.caption = typeof step.caption === 'string' && step.caption.trim() ? step.caption.trim() : captionOf(step);
    return out;
}

/** "medsea-temperature.prism" → "medsea-temperature" */
export const exampleKey = (file) =>
    String(file ?? '')
        .split('/')
        .pop()
        .replace(/\.prism$/i, '');

/**
 * What a tutorial starts from as its file says it: an example (by its key, data/examples/<key>.prism), else an empty
 * project.
 * @param {string|null} [example] - The example's key or file
 * @returns {{example: string}|{new: true}}
 */
export function startOf(example) {
    const key = exampleKey(example);
    return key && isTutorialName(key) ? { example: key } : { new: true };
}

/**
 * The tutorial file.
 * @param {Object} parts
 * @param {string} parts.title
 * @param {{example: string}|{new: true}} parts.start
 * @param {string} [parts.intro] - Shown before the first step
 * @param {string} [parts.end] - Shown after the last
 * @param {Object[]} parts.steps - The history's steps it replays, in order, each with its caption (else made)
 * @returns {Object} prism-tutorial/v1
 */
export function tutorialFile({ title, start, intro = '', end = '', steps }) {
    return {
        format: TUTORIAL_FORMAT,
        title: String(title ?? '').trim() || 'PRISM tutorial',
        start: start?.example ? { example: start.example } : { new: true },
        intro: String(intro ?? '').trim(),
        end: String(end ?? '').trim(),
        steps: (steps ?? []).filter(playable).map(savedStep),
    };
}

/**
 * A tutorial file as read, checked: its steps the kinds it replays, each with a caption (made when it has none).
 * @param {Object} data
 * @param {string} [source] - Where it was read (its error says)
 * @returns {Object} The tutorial
 * @throws {Error} When it is not one
 */
export function checkedTutorial(data, source = 'The tutorial') {
    if (!data || typeof data !== 'object' || data.format !== TUTORIAL_FORMAT) {
        throw new Error(`${source} is not a ${TUTORIAL_FORMAT} file`);
    }
    if (!Array.isArray(data.steps)) throw new Error(`${source} has no steps`);
    const example = data.start?.example;
    if (example && !isTutorialName(example)) throw new Error(`${source}: no example "${example}"`);
    const start = example ? { example } : { new: true };
    // Steps it can replay: a removed row's step names its row
    const steps = data.steps.filter(
        (s) => s && typeof s === 'object' && playable(s) && (s.kind !== 'remove' || s.rows?.[0]?.name)
    );
    return {
        ...tutorialFile({ ...data, start, steps: [] }),
        steps: steps.map((s, i) => {
            const step = savedStep(s, i);
            if (!step.view || typeof step.view !== 'object') delete step.view;
            if (step.rows !== undefined && !Array.isArray(step.rows)) step.rows = [];
            return step;
        }),
    };
}

/**
 * A tutorial file's name from its title: "MEDSEA Temperature: opacity" → "medsea-temperature-opacity.json".
 * @param {string} title
 * @returns {string}
 */
export function tutorialFileName(title) {
    const slug = String(title ?? '')
        .normalize('NFKD')
        .replace(/[̀-ͯ]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 60)
        .replace(/-+$/, '');
    return `${slug || 'tutorial'}.json`;
}

/**
 * The Tutorials menu from its index (data/tutorials/index.json, prism-tutorials/v1: items {id, label, name}, else
 * submenus {id, label, items}, separators): an entry plays its tutorial (`tutorials:play`), none listed shows one
 * greyed line.
 * @param {{items?: Object[]}|null} index
 * @returns {Object} The menu {id: 'tutorials', label, items}
 */
export function tutorialsMenu(index) {
    const item = (e) => {
        if (e.separator) return { type: 'separator' };
        if (e.items) return { id: e.id, label: e.label, hasSubmenu: true, items: e.items.map(item) };
        if (isTutorialName(e.name)) return { id: e.id, label: e.label, action: 'tutorials:play', tutorial: e.name };
        return { id: e.id, label: e.label, disabled: true, hint: e.hint };
    };
    const items = (index?.items ?? []).map(item);
    return {
        id: 'tutorials',
        label: 'Tutorials',
        items: items.length ? items : [{ id: 'tutorials-none', label: 'No tutorial yet', disabled: true }],
    };
}

/**
 * How long a caption stays read at speed 1: a second and a half, longer for a longer text (~4 words a second), at
 * most 5 s.
 * @param {string} caption
 * @returns {number} ms
 */
export function readingTime(caption) {
    const words = String(caption ?? '')
        .split(/\s+/)
        .filter(Boolean).length;
    return Math.min(5000, Math.max(1500, words * 250));
}
