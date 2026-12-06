/**
 * TutorialWindow.js - File > Convert to Tutorial… and the History window's button: the project's history as a
 * tutorial (Tutorial.js). Its steps listed, each with its caption to rewrite (made from its label) and a box to leave
 * it out; a title, what it starts from (an example, or an empty project), an introduction and an end sentence. Save
 * downloads its file (<name>.json, for data/tutorials/); Preview plays it at once (TutorialPlayer.js), the window
 * coming back when it is closed. While the history holds a tutorial played (its preview, one of data/tutorials/), the
 * window starts from it: all its steps, its texts. The texts stay for the session, until another project opens.
 *
 * @license MIT
 */
import { projectHistory } from '../history/ProjectHistory.js';
import { formatJson } from '../project/ExampleFile.js';
import { ProjectEvents } from '../project/ProjectManager.js';
import { PrismDialog } from '../ui/components/PrismDialog.js';
import { eventBus } from '../utils/EventBus.js';
import { captionOf, exampleKey, playable, tutorialFile, tutorialFileName, tutorialSteps } from './Tutorial.js';
import { playTutorial } from './TutorialPlayer.js';

/** Each page's texts as left: app → draft */
const drafts = new WeakMap();
/** The pages whose new projects drop their draft */
const linked = new WeakSet();

/** The page's draft: title, start, introduction, end (null: not given yet), captions by step id, the ids left out */
function draftOf(app) {
    if (!linked.has(app)) {
        linked.add(app);
        // Another project: its history is another (the tutorial's own opening keeps it)
        eventBus.on(ProjectEvents.NEW_PROJECT, () => {
            if (!app.tutorial?.opening) drafts.delete(app);
        });
    }
    let draft = drafts.get(app);
    if (!draft) {
        draft = { title: null, start: null, intro: null, end: null, captions: new Map(), off: new Set() };
        drafts.set(app, draft);
    }
    return draft;
}

/** The examples a tutorial may start from, as the Examples menu lists them: [{key, label}] */
function examplesOf(index) {
    const out = [];
    const walk = (items = []) => {
        for (const e of items) {
            if (e.file) out.push({ key: exampleKey(e.file), label: e.label });
            if (e.items) walk(e.items);
        }
    };
    walk(index?.items);
    return out;
}

/** The tutorial played last (TutorialPlayer.js: app.lastTutorial) while the history holds its steps, else null */
function playedOf(app, state) {
    const played = app.lastTutorial;
    const ids = (steps) => steps.map((s) => s.id).join();
    return played && ids(state.steps) === ids(played.steps) ? played : null;
}

/** The steps listed: a tutorial played, all of its steps; else the steps done */
function listed(state, played) {
    return played ? { steps: state.steps.filter(playable), skipped: [] } : tutorialSteps(state);
}

const make = (tag, className, text) => {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
};

/** A labelled field of the form */
function field(label, control) {
    const row = make('label', 'prism-tutorial-field');
    row.append(make('span', 'prism-tutorial-field-label', label), control);
    return row;
}

/** A file downloaded */
function download(text, name) {
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * The tutorial the window shows, as a file (prism-tutorial/v1)
 * @returns {Object}
 */
function fileOf(draft, steps) {
    return tutorialFile({
        title: draft.title,
        start: draft.start ? { example: draft.start } : { new: true },
        intro: draft.intro,
        end: draft.end,
        steps: steps
            .filter((s) => !draft.off.has(s.id))
            .map((s) => ({ ...s, caption: draft.captions.get(s.id) ?? s.caption ?? captionOf(s) })),
    });
}

/**
 * Opens the window.
 * @param {Object} app - projectManager (its example), tutorial (the player, when one plays)
 * @param {Object} [options]
 * @param {Object} [options.history] - The page's history
 * @param {Object} [options.examples] - The Examples menu's index (data/examples/index.json): the starts offered
 * @returns {Promise<'save'|'preview'|null>} What was done
 */
export async function openTutorialWindow(app, options = {}) {
    const { history = projectHistory, examples = null } = options;
    const pm = app.projectManager;
    const draft = draftOf(app);
    const state = history.state();
    const played = playedOf(app, state);
    const { steps, skipped } = listed(state, played);
    draft.title ??= played?.title || pm.example?.data?.metadata?.name || 'PRISM tutorial';
    draft.start ??= played ? (played.start?.example ?? '') : pm.example ? exampleKey(pm.example.file) : '';
    draft.intro ??= played?.intro ?? '';
    draft.end ??= played?.end ?? '';

    const body = make('div', 'prism-tutorial-form');

    const title = make('input', 'prism-tutorial-input');
    title.type = 'text';
    title.value = draft.title;
    title.addEventListener('input', () => (draft.title = title.value));
    body.appendChild(field('Title', title));

    const start = make('select', 'prism-tutorial-input');
    start.appendChild(new Option('An empty project (File > New Project)', ''));
    const starts = examplesOf(examples);
    if (draft.start && !starts.some((e) => e.key === draft.start))
        starts.unshift({ key: draft.start, label: draft.start });
    for (const e of starts) start.appendChild(new Option(`Example: ${e.label}`, e.key));
    start.value = draft.start;
    start.addEventListener('change', () => (draft.start = start.value));
    body.appendChild(field('Starts from', start));

    const intro = make('textarea', 'prism-tutorial-input');
    intro.rows = 2;
    intro.placeholder = 'Shown with the title before the first step';
    intro.value = draft.intro;
    intro.addEventListener('input', () => (draft.intro = intro.value));
    body.appendChild(field('Introduction', intro));

    const list = make('ol', 'prism-tutorial-steps');
    for (const step of steps) {
        const item = make('li', 'prism-tutorial-step');
        item.dataset.stepId = step.id;
        const kept = make('input');
        kept.type = 'checkbox';
        kept.checked = !draft.off.has(step.id);
        kept.title = 'Keep this step in the tutorial';
        const text = make('div', 'prism-tutorial-step-text');
        const caption = make('input', 'prism-tutorial-input prism-tutorial-caption');
        caption.type = 'text';
        caption.value = draft.captions.get(step.id) ?? step.caption ?? captionOf(step);
        caption.addEventListener('input', () => draft.captions.set(step.id, caption.value));
        const label = make('span', 'prism-tutorial-step-label', step.label);
        text.append(caption, label);
        const shown = () => item.classList.toggle('off', !kept.checked);
        kept.addEventListener('change', () => {
            if (kept.checked) draft.off.delete(step.id);
            else draft.off.add(step.id);
            shown();
        });
        shown();
        item.append(kept, text);
        list.appendChild(item);
    }
    const stepsField = make('div', 'prism-tutorial-field');
    stepsField.append(make('span', 'prism-tutorial-field-label', `Steps (${steps.length})`), list);
    if (steps.length) body.appendChild(stepsField);

    const end = make('textarea', 'prism-tutorial-input');
    end.rows = 2;
    end.placeholder = 'Shown after the last step';
    end.value = draft.end;
    end.addEventListener('input', () => (draft.end = end.value));
    body.appendChild(field('End', end));

    if (skipped.length) {
        const names = skipped.map((s) => s.label).join(', ');
        body.appendChild(
            make('div', 'prism-tutorial-note', `Not replayed by a tutorial (${skipped.length}): ${names}`)
        );
    }

    const choice = await PrismDialog.show({
        title: 'Convert to Tutorial',
        message: steps.length
            ? "The history's steps, replayed from the start chosen: rewrite a caption, untick a step to leave it out. " +
              'Preview plays it here. Save downloads its file: put it in data/tutorials/ and list it in index.json.'
            : 'The history holds no step a tutorial can replay yet: change a control, an eye, a colour ramp or the ' +
              'clipping, then convert.',
        body,
        variant: 'wide',
        buttons: steps.length
            ? [
                  { label: 'Close', value: null },
                  { label: 'Preview', value: 'preview' },
                  { label: 'Save', value: 'save', primary: true },
              ]
            : [{ label: 'Close', value: null, primary: true }],
    });

    if (choice === 'save') {
        const file = fileOf(draft, steps);
        download(formatJson(file), tutorialFileName(file.title));
    } else if (choice === 'preview') {
        const file = fileOf(draft, steps);
        // The history then holds the tutorial's own steps: the window lists them with their captions
        draft.captions = new Map(file.steps.map((s) => [s.id, s.caption]));
        draft.off = new Set();
        playTutorial(app, file, { history, onClose: () => openTutorialWindow(app, options) });
    }
    return choice;
}
