/**
 * TutorialPlayer.js - A tutorial played in the page itself (prism-app.html?tutorial=<name>, the Tutorials menu,
 * Convert to Tutorial's Preview): its start opened (an example, or an empty project), its steps put in the project's
 * history (ProjectHistory.js) to be redone one by one, each shown as a user would do it, slower than a script so the
 * viewer learns where things are: the camera flown to the view of the step's moment, an animated pointer gliding to
 * each place to click (the Outliner row, the folder, the control), a pulsing halo round it, the step's caption in a
 * bubble beside it, then the action done through the code redo runs (historyKinds.js): a slider gliding to its value,
 * else a click's ripple. About 3 s a step at ×1. A bar: play / pause, previous (the step before undone), next, speed,
 * quit; a click elsewhere or Escape pauses; the page's input is held while it plays, given back at its end.
 *
 * @license MIT
 */
import * as THREE from 'three';
import { CLIP_CONTROL_LABELS } from '../app/ClippingManager.js';
import { GlobeViewport } from '../app/GlobeViewport.js';
import { findRow, HISTORY_FORMAT, projectHistory } from '../history/ProjectHistory.js';
import { PrismDialog } from '../ui/components/PrismDialog.js';
import { createLogger } from '../utils/Logger.js';
import { checkedTutorial, isTutorialName, readingTime, TUTORIALS_INDEX_FORMAT, TUTORIALS_PATH } from './Tutorial.js';

const log = createLogger('Tutorial');

/** A step's moments at ×1 (ms) */
export const TIMING = Object.freeze({
    /** The camera to the view of the step's moment */
    flight: 1000,
    /** A small move of the camera */
    nudge: 300,
    /** The pointer to a place */
    glide: 700,
    /** The halo shown before the click */
    settle: 350,
    /** After a click, the page answering (a row selected, a folder opened) */
    answer: 450,
    /** A slider to its value */
    slide: 900,
    /** The result shown before the next step, at least */
    hold: 700,
    /** The title and introduction, at least */
    card: 2500,
    /** The page settling after its start opened (wall time) */
    opened: 600,
});

/** The bar's speeds */
export const SPEEDS = Object.freeze([0.5, 1, 1.5, 2]);

/** A stop asked (next, previous, quit): the step under way ends where it stands */
class Cancelled extends Error {}

const clamp01 = (t) => Math.max(0, Math.min(1, t));
/** Ease in and out (cubic) */
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const lerp = (a, b, t) => a + (b - a) * t;

/**
 * The tutorials the install lists (data/tutorials/index.json, prism-tutorials/v1)
 * @returns {Promise<Object|null>} null when there is none
 */
export async function readTutorialsIndex() {
    try {
        const res = await fetch(`${TUTORIALS_PATH}index.json`, { cache: 'no-cache' });
        if (!res.ok) return null;
        const index = await res.json();
        return index?.format === TUTORIALS_INDEX_FORMAT ? index : null;
    } catch {
        return null;
    }
}

/**
 * A tutorial of the install, read and checked (data/tutorials/<name>.json)
 * @param {string} name
 * @returns {Promise<Object>}
 */
export async function readTutorial(name) {
    if (!isTutorialName(name)) throw new Error(`"${name}" is not a tutorial's name`);
    const file = `${TUTORIALS_PATH}${name}.json`;
    const res = await fetch(file, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`${file}: HTTP ${res.status}`);
    return checkedTutorial(await res.json(), file);
}

/**
 * Plays a tutorial of the install by its name (?tutorial=<name>, the Tutorials menu)
 * @param {Object} app
 * @param {string} name
 * @param {Object} [options] - As playTutorial's
 * @returns {Promise<Object|null>} The player, null when the tutorial cannot be read
 */
export async function playTutorialNamed(app, name, options = {}) {
    let tutorial;
    try {
        tutorial = await readTutorial(name);
    } catch (err) {
        log.error('Tutorial not read:', err);
        PrismDialog.show({
            title: 'Tutorial Not Found',
            message: err.message,
            variant: 'error',
            buttons: [{ label: 'OK', value: null, primary: true }],
        });
        return null;
    }
    return playTutorial(app, tutorial, options);
}

/**
 * Plays a tutorial in the page (one at a time: one playing is quit first).
 * @param {Object} app - projectManager, loadExample, outlinerPanel, controlPanel, controlFactory, clippingManager,
 *   viewportManager, controls, userCamera / camera, dataCentre, requestRender, as the page has them
 * @param {Object} tutorial - prism-tutorial/v1, checked (Tutorial.js checkedTutorial)
 * @param {Object} [options]
 * @param {Object} [options.history] - The history its steps are put in (the page's)
 * @param {number} [options.speed] - 1 at the start
 * @param {Function} [options.onClose] - Once it is closed (Preview: the Convert to Tutorial window again)
 * @returns {Object} The player (app.tutorial while it is open; app.lastTutorial the tutorial, for Convert to Tutorial)
 */
export function playTutorial(app, tutorial, { history = projectHistory, speed = 1, onClose = null } = {}) {
    app.tutorial?.quit();
    const player = createPlayer(app, tutorial, { history, speed, onClose });
    app.tutorial = player;
    app.lastTutorial = tutorial;
    player.start();
    return player;
}

function createPlayer(app, tutorial, { history, speed: startSpeed, onClose }) {
    const steps = tutorial.steps;
    const n = steps.length;
    const pm = app.projectManager;
    let speed = startSpeed;
    let playing = false;
    /** The tutorial's own time (ms at ×1): it stands still while paused */
    let clock = 0;
    let last = null;
    let raf = 0;
    /** Bumped by every stop: a step under way whose number is no longer this one ends */
    let run = 0;
    /** -1 the title card, 0..n-1 a step, n the end */
    let pos = -1;
    /** 'opening' | 'playing' | 'ended' | 'closed' */
    let phase = 'opening';
    /** The step under way: its action (a promise once begun), whether done, whether a slider showed a value on its way */
    let current = null;
    /** A control of the bar is being carried out (next, previous): the others wait */
    let busy = false;
    /** A slider glides to its step's value */
    let gliding = false;
    /** Timers and animations on the tutorial's clock */
    const pending = new Set();
    /** Waiting for play */
    let resumes = [];
    let finish;
    const done = new Promise((resolve) => (finish = resolve));

    const ui = createOverlay(tutorial.title, {
        play: () => (playing ? pause() : play()),
        previous: () => previous(),
        next: () => next(),
        speed: (v) => setSpeed(v),
        quit: () => quit(),
        replay: () => replay(),
        shield: () => pause(),
    });
    ui.speed(speed);

    // ── The tutorial's clock ───────────────────────────────────────────────────
    function frame(now) {
        if (phase === 'closed') return;
        raf = requestAnimationFrame(frame);
        const dt = last === null ? 0 : Math.min(100, now - last);
        last = now;
        if (playing) clock += dt * speed;
        for (const p of [...pending]) {
            if (p.fn) {
                const t = p.ms > 0 ? clamp01((clock - p.start) / p.ms) : 1;
                p.fn(t);
                if (t < 1) continue;
            } else if (clock < p.at) {
                continue;
            }
            pending.delete(p);
            p.resolve();
        }
        ui.follow();
        if (playing || pending.size) app.requestRender?.(2);
    }

    const checkpoint = (id) => {
        if (id !== run || phase === 'closed') throw new Cancelled();
    };
    /** `ms` of the tutorial's time */
    async function wait(ms, id) {
        if (ms > 0) await new Promise((resolve) => pending.add({ at: clock + ms, resolve }));
        checkpoint(id);
    }
    /** fn(t) every frame for `ms` of the tutorial's time, t from 0 to 1 */
    async function animate(ms, fn, id) {
        await new Promise((resolve) => pending.add({ start: clock, ms, fn, resolve }));
        checkpoint(id);
    }
    /** Until the bar's play */
    async function untilPlaying(id) {
        if (!playing) await new Promise((resolve) => resumes.push(resolve));
        checkpoint(id);
    }
    const wake = () => {
        const waiting = resumes;
        resumes = [];
        waiting.forEach((resolve) => resolve());
    };
    /** Every step under way ends where it stands */
    function cancel() {
        run++;
        for (const p of pending) p.resolve();
        pending.clear();
        wake();
    }

    function setPlaying(on) {
        playing = on;
        ui.playing(on);
        if (on) wake();
    }

    // ── Input held while it plays ──────────────────────────────────────────────
    const onKey = (e) => {
        if (phase === 'closed' || phase === 'ended') return;
        // The browser's own keys pass: F-keys, Ctrl / Cmd with what the page does not use
        if (/^F\d+$/.test(e.key)) return;
        if ((e.ctrlKey || e.metaKey) && !/^[zysonie]$/i.test(e.key)) return;
        // The bar's buttons take their own Space and Enter
        if (ui.bar.contains(e.target) && (e.key === ' ' || e.key === 'Enter')) return;
        e.preventDefault();
        e.stopPropagation();
        if (e.key === 'Escape') pause();
        else if (e.key === ' ') (playing ? pause : play)();
        else if (e.key === 'ArrowRight') next();
        else if (e.key === 'ArrowLeft') previous();
    };

    // ── Opening, playing, ending ───────────────────────────────────────────────
    async function start() {
        phase = 'opening';
        ui.state('opening');
        ui.hold(true);
        ui.pointer(false);
        ui.caption(null);
        ui.halo(null);
        document.activeElement?.blur?.();
        window.addEventListener('keydown', onKey, true);
        if (!raf) raf = requestAnimationFrame(frame);
        ui.card(tutorial.title, 'Opening…');
        player.opening = true;
        try {
            if (tutorial.start?.example) await app.loadExample(tutorial.start.example);
            else pm.newProject();
        } catch (err) {
            player.opening = false;
            log.error('Tutorial start not opened:', err);
            quit();
            PrismDialog.show({
                title: 'Tutorial Not Started',
                message: `Its start could not be opened.\n\n${err.message || err}`,
                variant: 'error',
                buttons: [{ label: 'OK', value: null, primary: true }],
            });
            return;
        }
        player.opening = false;
        // Its steps, to redo one by one (Previous undoes them; the viewer's to redo or undo once it is closed)
        const now = Date.now();
        history.restore({ format: HISTORY_FORMAT, index: -1, steps: steps.map((s) => ({ ...s, time: now })) });
        // Closed while its start opened: told now, the history holding its steps
        if (phase === 'closed') {
            onClose?.();
            return;
        }
        await new Promise((resolve) => setTimeout(resolve, TIMING.opened));
        if (phase === 'closed') return;
        phase = 'playing';
        ui.state('playing');
        pos = -1;
        current = null;
        setPlaying(true);
        loop(run);
    }

    async function loop(id) {
        try {
            while (pos < n) {
                await untilPlaying(id);
                if (pos < 0) {
                    await titleCard(id);
                    pos = 0;
                    continue;
                }
                try {
                    await perform(steps[pos], id);
                } catch (err) {
                    if (err instanceof Cancelled) throw err;
                    log.error(`Tutorial step ${pos + 1} not shown:`, err);
                }
                pos++;
            }
            ending();
        } catch (err) {
            if (!(err instanceof Cancelled)) log.error('Tutorial stopped:', err);
        }
    }

    async function titleCard(id) {
        ui.count(0, n);
        ui.caption(null);
        ui.pointer(false);
        ui.card(tutorial.title, tutorial.intro);
        await wait(Math.max(TIMING.card, readingTime(tutorial.intro) + 800), id);
        ui.card(null);
    }

    function ending() {
        phase = 'ended';
        pos = n;
        setPlaying(false);
        ui.halo(null);
        ui.caption(null);
        ui.pointer(false);
        ui.card(tutorial.title, tutorial.end || 'The end of the tutorial.', true);
        ui.count(n, n);
        ui.state('ended');
        // The page is the viewer's again
        ui.hold(false);
        finish({ ended: true });
    }

    function play() {
        if (phase === 'ended') return replay();
        if (phase !== 'playing' || busy) return;
        setPlaying(true);
    }

    function pause() {
        if (phase === 'playing') setPlaying(false);
    }

    function setSpeed(v) {
        const s = Number(v);
        if (Number.isFinite(s) && s > 0) speed = s;
        ui.speed(speed);
    }

    /** The steps the history holds done: how many of the tutorial's (its truth: Previous and Next move it) */
    function doneCount() {
        const state = history.state();
        const at = state.steps[state.index];
        if (!at) return 0;
        const i = steps.findIndex((s) => s.id === at.id);
        return i >= 0 ? i + 1 : Math.max(0, pos);
    }

    /** The step under way's action, when begun, finished first */
    const settle = () => current?.action?.catch(() => {});

    async function next() {
        if (phase !== 'playing' || busy) return;
        busy = true;
        try {
            cancel();
            await settle();
            ui.card(null);
            if (pos < 0) {
                pos = 0;
            } else if (pos < n) {
                await finishNow(steps[pos]);
                pos = doneCount();
            }
            if (phase === 'playing') loop(run);
        } finally {
            busy = false;
        }
    }

    async function previous() {
        if ((phase !== 'playing' && phase !== 'ended') || busy) return;
        busy = true;
        try {
            cancel();
            await settle();
            if (phase === 'ended') {
                phase = 'playing';
                ui.state('playing');
                ui.hold(true);
            }
            ui.card(null);
            ui.halo(null);
            // A slider half way to its value: its value before
            const step = steps[pos];
            if (step && current?.step === step && current.shown && !current.applied) {
                await history.show(step, step.before);
            }
            if (doneCount() > 0) await history.undo();
            pos = doneCount();
            current = null;
            setPlaying(false);
            if (pos < n) {
                ui.pointer(true);
                ui.caption(steps[pos].caption);
                ui.count(pos + 1, n);
            }
            loop(run);
        } finally {
            busy = false;
        }
    }

    function replay() {
        if (busy) return;
        cancel();
        ui.card(null);
        start();
    }

    function quit() {
        if (phase === 'closed') return;
        cancel();
        phase = 'closed';
        playing = false;
        cancelAnimationFrame(raf);
        window.removeEventListener('keydown', onKey, true);
        ui.dispose();
        if (app.tutorial === player) app.tutorial = null;
        finish({ ended: false });
        // Its start still opening: told once it has opened (start)
        if (!player.opening) onClose?.();
    }

    // ── A step ─────────────────────────────────────────────────────────────────
    async function perform(step, id) {
        current = { step, action: null, applied: false, shown: false };
        const began = clock;
        ui.count(pos + 1, n);
        ui.card(null);
        ui.pointer(true);
        ui.caption(step.caption);
        ui.halo(null);
        // The camera to the view of the step's moment
        await fly(step.view, id);
        switch (step.kind) {
            case 'control':
                await rowLeg(rowsOf(step), id);
                await controlLeg(step, () => app.controlFactory?.widgetOf?.(step.control) ?? null, id);
                break;
            case 'panel':
                await controlLeg(step, () => panelWidget(step.control), id);
                break;
            case 'clip':
                if (step.bucket !== 'shared') await rowLeg(rowsOf(step), id);
                await controlLeg(step, () => panelWidget(clipControlName(step.field)), id);
                break;
            case 'gradient':
                await rowLeg(rowsOf(step), id);
                await gradientLeg(step, id);
                break;
            case 'eye':
                await clickLeg(step, () => outlinerButton(rowsOf(step), '.outliner-visibility-toggle'), id);
                break;
            case 'remove':
                await clickLeg(step, () => outlinerButton(rowsOf(step), '.outliner-delete-btn'), id);
                break;
            default:
                await doStep(step);
        }
        ui.halo(null);
        await wait(Math.max(TIMING.hold, began + readingTime(step.caption) - clock), id);
    }

    /** The step's action, once, through the code redo runs (its own value when the history does not hold it next) */
    async function doStep(step) {
        if (current?.step !== step) current = { step, action: null, applied: false, shown: false };
        const c = current;
        c.action ??= (async () => {
            const state = history.state();
            if (state.steps[state.index + 1]?.id === step.id) await history.redo();
            else await history.show(step, step.after);
            c.applied = true;
        })();
        await c.action;
    }

    /** A step done at once (Next): its view, its action */
    async function finishNow(step) {
        await fly(step.view, run, true);
        await doStep(step);
        ui.halo(null);
    }

    // ── The camera to a step's view ────────────────────────────────────────────
    /**
     * The camera, the plane's data viewport or the globe's turn eased to a step's view (in the projection it was in;
     * a step of another projection, or of the other camera, flies nowhere). `now`: at once.
     */
    async function fly(view, id, now = false) {
        const move = flightTo(app, view);
        if (!move) return;
        // A Data Centre glide (an eye's) or flight still under way ends: the step's view is where the camera goes
        const centre = app.dataCentre;
        if (centre?.gliding || centre?.flying) centre.setActive(centre.active);
        if (now) {
            move.at(1);
            move.end();
            return;
        }
        try {
            await animate(move.small ? TIMING.nudge : TIMING.flight, (t) => move.at(ease(t)), id);
        } finally {
            move.end();
        }
    }

    // ── The places ─────────────────────────────────────────────────────────────
    /** The datasets a step names, as this page has them */
    const rowsOf = (step) => (step.rows ?? []).map((row) => findRow(pm, row)).filter(Boolean);

    /** Whether these datasets are the selection (one, or the group of just them) */
    function selected(datasets) {
        if (datasets.length === 1) return !pm.activeGroupId && pm.activeDatasetId === datasets[0].id;
        const ids = new Set(pm.activeGroupChildren ?? []);
        return !!pm.activeGroupId && ids.size === datasets.length && datasets.every((d) => ids.has(d.id));
    }

    /** The Outliner's row of these datasets (one: its own; several: the folder holding just them), shown */
    async function outlinerNode(datasets) {
        const outliner = app.outlinerPanel;
        if (outliner && outliner.isVisible?.() === false) outliner.show();
        const tree = outliner?.fancytree;
        if (!tree || !datasets.length) return null;
        let node = null;
        if (datasets.length === 1) {
            node = tree.getNodeByKey(datasets[0].id) ?? null;
        } else {
            const want = datasets
                .map((d) => d.id)
                .sort()
                .join();
            tree.visit((n) => {
                const d = n.data;
                if (!(d.isGroup || d.isSubgroup || d.isCountryFolder)) return undefined;
                const ids = outliner._resolveChildDatasetIds?.(n) ?? [];
                if ([...ids].sort().join() !== want) return undefined;
                node = n;
                return false;
            });
        }
        try {
            await node?.makeVisible?.({ scrollIntoView: true, noAnimation: true });
        } catch {
            // Shown or not, the step goes on
        }
        return node;
    }

    /** These datasets selected as a click on their row selects them (no flight to a view kept: the step's own) */
    function select(datasets, node) {
        app.dataCentre?.forget?.();
        if (datasets.length === 1) {
            pm.setActiveDataset(datasets[0].id);
            return;
        }
        const d = node?.data ?? {};
        pm.setActiveGroup?.(
            d.groupKey || d.subgroupKey || node?.title,
            datasets.map((ds) => ds.id)
        );
    }

    /** The Outliner leg: the row clicked, unless it is the selection already */
    async function rowLeg(datasets, id) {
        if (!datasets.length || selected(datasets)) return;
        const node = await outlinerNode(datasets);
        checkpoint(id);
        const title = () => node?.span?.querySelector('.fancytree-title') ?? node?.span ?? null;
        if (title()) await pointAt(title, id);
        await click(id, () => select(datasets, node));
    }

    /** A button of a row in the Outliner (its eye, its bin), found again each frame: its row is drawn again on a click */
    async function outlinerButton(datasets, selector) {
        const node = await outlinerNode(datasets);
        return () => node?.span?.querySelector(selector) ?? node?.span?.querySelector('.fancytree-title') ?? null;
    }

    /** A global control's widget (View, Projection, Geographic Clipping…) and its folder */
    function panelWidget(name) {
        const panel = app.controlPanel;
        const element = panel?.controls.get(name)?.element ?? null;
        if (!element) return null;
        const folder = [...(panel.folders?.values() ?? [])].find((f) => f.element?.contains(element)) ?? null;
        return { element, folder };
    }

    /** A clipping slider's name ("West (°)") from the field a step moved */
    const clipControlName = (field) =>
        CLIP_CONTROL_LABELS[{ topDepth: 'top', bottomDepth: 'bottom' }[field] ?? field] ?? field;

    /** The folder's header clicked when it is closed, then the control: dragged (a slider), else clicked */
    async function controlLeg(step, widget, id) {
        const panel = app.controlPanel;
        if (panel?.element?.style.display === 'none') panel.show();
        // The selection's controls are built after its click: their widget is read now
        let found = widget();
        if (found?.folder && !found.folder.isOpen) {
            const { folder } = found;
            await pointAt(() => folder.headerElement, id);
            await click(id, () => folder.toggle());
            found = widget() ?? found;
        }
        const el = found?.element ?? null;
        if (!el?.isConnected) {
            // Not shown (a control its type hides now): the value applied all the same
            await click(id, () => doStep(step));
            return;
        }
        el.closest('.prism-control-row')?.scrollIntoView?.({ block: 'nearest' });
        // The widget as the panel shows it now (a change may build the selection's controls again)
        const shown = () => (widget()?.element?.isConnected ? widget().element : el);
        const range = el.type === 'range' && Number.isFinite(step.before) && Number.isFinite(step.after);
        if (!range) {
            await pointAt(shown, id);
            await click(id, () => doStep(step));
            return;
        }
        // A slider: the pointer on its thumb, dragged to the value, the scene following
        await pointAt(shown, id, () => thumbAt(el, step.before));
        ui.ripple();
        let frames = 0;
        gliding = true;
        await animate(
            TIMING.slide,
            (t) => {
                const v = snapped(el, lerp(step.before, step.after, ease(t)));
                ui.goTo(thumbAt(el, v));
                // Every other frame, the value through the step's kind (its widget and the scene)
                if (t < 1 && frames++ % 2 === 0 && !current.applied) {
                    current.shown = true;
                    history.show(step, v);
                }
            },
            id
        ).finally(() => (gliding = false));
        await doStep(step);
        checkpoint(id);
        await wait(TIMING.settle, id);
    }

    /** The Gradient Editor shown (the selection's ramp): its Color Ramp, else its stops */
    async function gradientLeg(step, id) {
        if (!app._gradientEditorVisible) app.restoreVolumeGradient?.();
        await wait(TIMING.answer, id);
        const place = /^Color Ramp /.test(step.label)
            ? document.getElementById('gradient-color-ramp')
            : (document.querySelector('#gradient-editor .grp-wrapper') ?? document.getElementById('gradient-editor'));
        await clickLeg(step, () => place, id);
    }

    /** The pointer to a place (an element, or what finds it each frame), a click there: the step's action */
    async function clickLeg(step, target, id) {
        const got = await target();
        checkpoint(id);
        const find = typeof got === 'function' ? got : () => got;
        if (find()) await pointAt(find, id);
        await click(id, () => doStep(step));
    }

    /**
     * The pointer glides to a place (its element's middle, or `at()`), the halo round the element
     * @param {Function} element - () => the element (read each frame: the page may lay it out again, or draw it anew)
     */
    async function pointAt(element, id, at = null) {
        const el = element();
        if (!el) return;
        ui.halo(element);
        const from = ui.at();
        await animate(
            TIMING.glide,
            (t) => {
                const to = at ? at() : middleOf(element() ?? el);
                if (!to) return;
                const e = ease(t);
                // A slight arc, as a hand moves
                const dx = to.x - from.x;
                const dy = to.y - from.y;
                const len = Math.hypot(dx, dy) || 1;
                const lift = Math.sin(Math.PI * e) * Math.min(40, 0.12 * len);
                ui.goTo({ x: from.x + dx * e + (dy / len) * lift, y: from.y + dy * e - (dx / len) * lift });
            },
            id
        );
        await wait(TIMING.settle, id);
    }

    /** A click where the pointer is: its ripple, then what it does, then the page answering */
    async function click(id, action) {
        ui.ripple();
        await action();
        checkpoint(id);
        await wait(TIMING.answer, id);
    }

    const player = {
        start,
        play,
        pause,
        next,
        previous,
        quit,
        setSpeed,
        /** Whether its start is being opened (a new project then is the tutorial's) */
        opening: false,
        /** Resolves when it ends ({ended: true}) or is quit ({ended: false}) */
        done,
        get tutorial() {
            return tutorial;
        },
        /**
         * Where it stands: its phase, the step shown (-1 its title card, its step count at its end), playing, speed,
         * whether a slider glides
         */
        get state() {
            return { phase, pos, steps: n, playing, speed, gliding };
        },
    };
    return player;
}

/** @returns {{x: number, y: number}|null} An element's middle on screen */
function middleOf(el) {
    if (!el?.isConnected) return null;
    const r = el.getBoundingClientRect();
    if (!r.width && !r.height) return null;
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

/** A value as a range input's steps take it */
function snapped(el, v) {
    const min = Number(el.min) || 0;
    const step = Number(el.step);
    if (!(step > 0)) return v;
    const out = min + Math.round((v - min) / step) * step;
    // As many decimals as the step (no 0.30000000000000004)
    const decimals = (String(el.step).split('.')[1] ?? '').length;
    return Number(out.toFixed(Math.min(10, decimals)));
}

/** @returns {{x: number, y: number}} Where a range input's thumb stands for a value */
function thumbAt(el, v) {
    const r = el.getBoundingClientRect();
    const min = Number(el.min) || 0;
    const max = Number(el.max);
    const span = Number.isFinite(max) && max !== min ? max - min : 1;
    const half = Math.min(7, r.width / 2);
    const t = clamp01((v - min) / span);
    return { x: r.left + half + t * (r.width - 2 * half), y: r.top + r.height / 2 };
}

/**
 * A step's view as a flight: the camera (the user's), the plane's data viewport or the globe's turn, from where they
 * stand to the view's; null when there is nothing to fly (no view, another projection or camera, the same view).
 * @param {Object} app
 * @param {Object} view - In the saved-project format (Prism.js captureView)
 * @returns {{at: (e: number) => void, end: () => void, small: boolean}|null}
 */
export function flightTo(app, view) {
    const cam = app.userCamera ?? app.camera;
    const controls = app.controls;
    if (!view?.camera || !cam || !controls?.target) return null;
    if ((view.currentProjection ?? 'planar') !== (app.currentProjection ?? 'planar')) return null;
    if (!!view.isOrthographic !== !!app.isOrthographic) return null;
    const v3 = (a) => (Array.isArray(a) && a.length === 3 && a.every(Number.isFinite) ? new THREE.Vector3(...a) : null);
    const to = { position: v3(view.camera.position), target: v3(view.camera.target), up: v3(view.camera.up) };
    if (!to.position || !to.target) return null;
    to.up ??= cam.up.clone();
    const from = { position: cam.position.clone(), target: controls.target.clone(), up: cam.up.clone() };
    from.right = new THREE.Vector3(1, 0, 0).applyQuaternion(cam.quaternion);
    to.right = new THREE.Vector3().subVectors(to.target, to.position).cross(to.up).normalize();
    if (!(to.right.lengthSq() > 0.5)) to.right.copy(from.right);
    // How far, against the camera's distance to what it looks at
    const reach = Math.max(1e-9, from.position.distanceTo(from.target));
    const apart = Math.max(
        from.position.distanceTo(to.position) / reach,
        from.target.distanceTo(to.target) / reach,
        from.up.distanceTo(to.up)
    );
    const moves = apart > 1e-6;

    const vm = app.viewportManager;
    const cm = app.clippingManager;
    const plane = planeLeg(app, view);
    const globe = globeLeg(app, view);
    if (!moves && !plane && !globe) return null;

    const position = new THREE.Vector3();
    const target = new THREE.Vector3();
    const up = new THREE.Vector3();
    const right = new THREE.Vector3();
    const frame = new THREE.Quaternion();
    const boxChanged = (before, after) => ['west', 'east', 'south', 'north'].some((s) => after[s] !== before[s]);
    return {
        small: !plane && !globe && apart < 0.02,
        at(e) {
            // Its place first (the layers follow), then the camera over it
            if (plane) {
                const [a, b] = plane;
                vm.setView(lerp(a.lon, b.lon, e), lerp(a.lat, b.lat, e), a.width * (b.width / a.width) ** e);
                cm?.setPlanarClippingToViewport?.();
            }
            if (globe) {
                const before = vm.globe.box();
                vm.globe.setFrame(frame.slerpQuaternions(globe[0], globe[1], e));
                const after = vm.globe.box();
                if (boxChanged(before, after)) cm?.setGlobeClippingToViewport?.(after);
            }
            if (moves) {
                position.lerpVectors(from.position, to.position, e);
                target.lerpVectors(from.target, to.target, e);
                if (typeof controls.setPose === 'function') {
                    right.lerpVectors(from.right, to.right, e);
                    if (!(right.lengthSq() > 1e-12)) right.copy(to.right);
                    controls.setPose(position, target, right);
                } else {
                    cam.position.copy(position);
                    controls.target.copy(target);
                    cam.up.copy(up.lerpVectors(from.up, to.up, e).normalize());
                    cam.lookAt(controls.target);
                }
            }
            app.requestRender?.(2);
        },
        end() {
            // Landed on the view exactly, the terrain asked for its tiles
            if (plane) {
                const vp = view.viewport;
                vm.setViewportToRange(vp.lonMin, vp.lonMax, vp.latMin, vp.latMax);
                vm.recreateTexture();
                cm?.setPlanarClippingToViewport?.();
                vm.onResetDEMThrottle?.();
            }
            if (globe) {
                const before = vm.globe.box();
                vm.globe.setState(view.globe);
                const after = vm.globe.box();
                if (boxChanged(before, after)) cm?.setGlobeClippingToViewport?.(after);
            }
            if (moves) controls.update?.();
            app.syncCamera?.();
            app.requestRender?.(2);
        },
    };
}

/** The plane's data viewport from where it stands to a view's ({lon, lat, width} each), null when it stands there */
function planeLeg(app, view) {
    const vm = app.viewportManager;
    const vp = view.viewport;
    if (app.currentProjection === 'spherical' || !vm?.planeView || !vp) return null;
    const keys = ['lonMin', 'lonMax', 'latMin', 'latMax'];
    if (!keys.every((k) => Number.isFinite(vp[k]))) return null;
    const now = vm.getEffectiveLatLonRange();
    if (keys.every((k) => Math.abs(now[k] - vp[k]) < 1e-6)) return null;
    const { lonMin, lonMax } = app.DATA_EXTENTS ?? { lonMin: -180, lonMax: 180 };
    const cell = (lonMax - lonMin) / (app.WORLD_SIZE?.x || 360);
    const a = vm.planeView();
    return [
        { lon: a.lon, lat: a.lat, width: a.width },
        { lon: (vp.lonMin + vp.lonMax) / 2, lat: (vp.latMin + vp.latMax) / 2, width: vp.lonMax - vp.lonMin + cell },
    ];
}

/** The globe's turn from where it stands to a view's (two frames), null when it stands there */
function globeLeg(app, view) {
    const globe = app.viewportManager?.globe;
    const g = view.globe;
    if (app.currentProjection !== 'spherical' || !globe || !Number.isFinite(g?.lon) || !Number.isFinite(g?.lat)) {
        return null;
    }
    const now = globe.state();
    const same = ['lon', 'lat', 'heading', 'width', 'height'].every(
        (k) => !Number.isFinite(g[k]) || Math.abs(now[k] - g[k]) < 1e-3
    );
    if (same) return null;
    const there = new GlobeViewport();
    there.setCentre(g.lon, g.lat, Number.isFinite(g.heading) ? g.heading : 0);
    return [globe.frame.clone(), there.frame.clone()];
}

// ── The overlay: shield, pointer, halo, bubble, title card, bar ──────────────────────────────────────────────────────

/** The pointer: an arrow, its tip at (2, 2) */
const POINTER_SVG =
    '<svg width="26" height="32" viewBox="0 0 26 32" aria-hidden="true">' +
    '<path d="M2 2 L2 24 L8 18.5 L12 28 L16 26.3 L12 17 L20.5 17 Z" fill="#ffffff" stroke="#0a0a1a" ' +
    'stroke-width="1.8" stroke-linejoin="round"/></svg>';

const make = (tag, className, text) => {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
};

/**
 * The player's layer over the page: a shield holding the page's input (a press on it: `on.shield`), the pointer, the
 * halo, the caption's bubble, the title card and the bar (its buttons call `on.<act>`)
 */
function createOverlay(title, on) {
    const root = make('div', 'prism-tutorial');
    const shield = make('div', 'prism-tutorial-shield');
    const halo = make('div', 'prism-tutorial-halo');
    const pointer = make('div', 'prism-tutorial-pointer');
    pointer.innerHTML = POINTER_SVG;
    const bubble = make('div', 'prism-tutorial-bubble');
    const card = make('div', 'prism-tutorial-card');
    const cardTitle = make('div', 'prism-tutorial-card-title');
    const cardText = make('div', 'prism-tutorial-card-text');
    card.append(cardTitle, cardText);

    const bar = make('div', 'prism-tutorial-bar');
    const name = make('span', 'prism-tutorial-name', title);
    name.title = title;
    const count = make('span', 'prism-tutorial-count');
    const button = (act, text, tip) => {
        const b = make('button', 'prism-tutorial-btn', text);
        b.dataset.act = act;
        b.title = tip;
        b.addEventListener('click', () => on[act]());
        return b;
    };
    const previousBtn = button('previous', '◀ Previous', 'The step before, undone (Left arrow)');
    const playBtn = button('play', '⏸ Pause', 'Play or pause (Space; Escape pauses)');
    playBtn.classList.add('primary');
    const nextBtn = button('next', 'Next ▶', 'This step done at once (Right arrow)');
    const replayBtn = button('replay', '↺ Replay', 'Play it again from its start');
    replayBtn.classList.add('primary');
    const speed = make('select', 'prism-tutorial-speed');
    speed.title = 'Speed';
    for (const s of SPEEDS) speed.appendChild(new Option(`×${s}`, String(s)));
    speed.addEventListener('change', () => on.speed(Number(speed.value)));
    const quitBtn = button('quit', '✕', 'Close the tutorial');
    bar.append(name, count, previousBtn, playBtn, replayBtn, nextBtn, speed, quitBtn);

    root.append(shield, halo, pointer, bubble, card, bar);
    document.body.appendChild(root);

    // A press outside the bar pauses (the page's input is held meanwhile)
    shield.addEventListener('mousedown', (e) => {
        e.preventDefault();
        on.shield();
    });
    shield.addEventListener('contextmenu', (e) => e.preventDefault());
    shield.addEventListener('wheel', (e) => e.preventDefault(), { passive: false });

    let x = window.innerWidth / 2;
    let y = window.innerHeight / 2;
    let target = null;
    // The last element the halo's target was (a finder may miss a frame while the page draws it again)
    let last = null;
    let caption = null;
    let shown = false;

    const place = () => {
        pointer.style.transform = `translate(${x - 2}px, ${y - 2}px)`;
    };
    place();

    return {
        bar,
        /** Where the pointer's tip stands */
        at: () => ({ x, y }),
        goTo(p) {
            if (!p) return;
            x = p.x;
            y = p.y;
            place();
        },
        pointer(visible) {
            shown = visible;
            pointer.classList.toggle('shown', visible);
        },
        /** The halo round an element, or round what a function finds each frame (null: none) */
        halo(el) {
            target = el;
            last = null;
            if (!el) halo.classList.remove('shown');
        },
        caption(text) {
            caption = text || null;
            bubble.textContent = caption ?? '';
        },
        /** The title card (null: none); at the end, low, the result in sight */
        card(heading, text, low = false) {
            card.classList.toggle('shown', !!heading);
            card.classList.toggle('low', low);
            cardTitle.textContent = heading ?? '';
            cardText.textContent = text ?? '';
        },
        /** A click's ripple at the pointer's tip */
        ripple() {
            const r = make('div', 'prism-tutorial-ripple');
            r.style.left = `${x}px`;
            r.style.top = `${y}px`;
            r.addEventListener('animationend', () => r.remove());
            root.appendChild(r);
            setTimeout(() => r.remove(), 1500);
        },
        count(i, total) {
            count.textContent = total ? `${Math.min(i, total)} / ${total}` : '';
        },
        playing(on) {
            playBtn.textContent = on ? '⏸ Pause' : '▶ Play';
        },
        speed(v) {
            const s = String(v);
            if (![...speed.options].some((o) => o.value === s)) speed.appendChild(new Option(`×${v}`, s));
            speed.value = s;
        },
        /** 'opening' | 'playing' | 'ended': the bar's buttons */
        state(phase) {
            root.dataset.phase = phase;
            previousBtn.disabled = phase === 'opening';
            nextBtn.disabled = phase !== 'playing';
            playBtn.disabled = phase === 'opening';
            playBtn.hidden = phase === 'ended';
            replayBtn.hidden = phase !== 'ended';
        },
        /** The page's input held (true) or given back */
        hold(on) {
            shield.classList.toggle('shown', on);
        },
        /**
         * Every frame: the halo on its element; the bubble beside the place marked (its row: the next controls stay in
         * sight), on the side towards the middle of the screen, else beside the pointer
         */
        follow() {
            const found = typeof target === 'function' ? target() : target;
            if (found?.isConnected) last = found;
            const el = last?.isConnected ? last : null;
            const r = el ? el.getBoundingClientRect() : null;
            const marked = !!r && (r.width > 0 || r.height > 0);
            halo.classList.toggle('shown', marked);
            if (marked) {
                halo.style.left = `${r.left - 5}px`;
                halo.style.top = `${r.top - 5}px`;
                halo.style.width = `${r.width + 10}px`;
                halo.style.height = `${r.height + 10}px`;
            }
            const visible = shown && !!caption;
            bubble.classList.toggle('shown', visible);
            if (!visible) return;
            const w = bubble.offsetWidth;
            const h = bubble.offsetHeight;
            const margin = 8;
            // Between places (the camera flying, a window opening): at the top of the screen's middle, beside no control
            if (!marked) {
                bubble.style.left = `${Math.max(margin, (window.innerWidth - w) / 2)}px`;
                bubble.style.top = '96px';
                return;
            }
            const row = el.closest?.('.prism-control-row, .fancytree-node') ?? el;
            const a = row.getBoundingClientRect();
            const middle = (a.top + a.bottom) / 2;
            const toRight = (a.left + a.right) / 2 < window.innerWidth / 2;
            let left = toRight ? a.right + 16 : a.left - 16 - w;
            let top = middle - h / 2;
            // No room on that side (a place across the screen): under it
            if (left < margin || left + w > window.innerWidth - margin) {
                left = (a.left + a.right) / 2 - w / 2;
                top = a.bottom + 14;
            }
            left = Math.min(Math.max(margin, left), window.innerWidth - w - margin);
            top = Math.min(Math.max(margin, top), window.innerHeight - h - 84);
            bubble.style.left = `${left}px`;
            bubble.style.top = `${top}px`;
        },
        dispose() {
            root.remove();
        },
    };
}
