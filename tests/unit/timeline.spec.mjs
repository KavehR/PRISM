/**
 * The timeline (src/app/Timeline.js, step 5 piece 4a): made hidden and docked
 * at the bottom, its animator linked and looping, playing the engine's
 * duration or a spin-off manifest's; the rows a dataset type adds sit under
 * the header, each made once, the newest on top, the page's own rows too;
 * a volume effect's row (the seismology module's Shockwaves) is made there,
 * its state travels in project files in the shape it had, and a spin-off's
 * row starts as its author left it; with Data Analysis it
 * moves the playhead (piece 8); Windows > Timeline
 * toggles it with the selection's rows.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { importsFor } from '../../tools/import-map.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__timeline-harness.html`;
const IMPORTS = importsFor('../../');

test.beforeEach(async ({ page }) => {
    await page.route(HARNESS_URL, (route) =>
        route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html><meta charset="utf-8"><script type="importmap">${JSON.stringify({ imports: IMPORTS })}</script>`,
        })
    );
    await page.goto(HARNESS_URL);
    // The probe's helper: the timeline made for a manifest (the seismology module loaded, as pages do), with
    // the dock calls, the Shockwaves row and the module's settings for the app
    await page.evaluate(() => {
        window.probe = {
            async timeline(manifest) {
                const { shockwaveSettingsOf, SHOCKWAVE_EFFECT } = await import('../../src/modules/seismology/index.js');
                const { typeRegistry } = await import('../../src/types/TypeRegistry.js');
                const { createTimeline } = await import('../../src/app/Timeline.js');
                const { projectManager } = await import('../../src/project/ProjectManager.js');
                const docked = [];
                const app = { projectManager, layers: new Map(), manifest };
                const dock = { add: (panel, edge) => docked.push([panel.panelId, edge]) };
                const rows = createTimeline(app, { dock });
                const effect = typeRegistry.volumeEffect(SHOCKWAVE_EFFECT);
                return {
                    app,
                    rows,
                    docked,
                    shockwaveRow: () => rows.effectRow(effect),
                    spinoffSettings: () => effect.timeline.spinoff.settings(app),
                    settings: () => ({ ...shockwaveSettingsOf(app) }),
                };
            },
        };
    });
});

test('made hidden and docked at the bottom, its animator linked and looping; a spin-off plays its own duration', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { app, docked, settings } = await window.probe.timeline({ spinoff: { timeline: { duration: 30 } } });
        const panel = app.timelinePanel;
        const animator = app.timelineAnimator;
        return {
            shown: panel.visible,
            display: panel.panel.style.display,
            docked,
            linked: animator.timelinePanel === panel,
            loop: animator.loop,
            durations: [panel.duration, animator.duration],
            // The volume effects' feeds (the earthquakes' shockwaves) play on it, on until their row turns them off
            adapters: animator.renderers.size,
            shockwaves: settings().enabled,
        };
    });
    expect(r).toEqual({
        shown: false,
        display: 'none',
        docked: [['timeline-panel', 'bottom']],
        linked: true,
        loop: true,
        durations: [30, 30],
        adapters: 1,
        shockwaves: true,
    });
});

test("the app's timeline, and a spin-off's without a duration, play the engine's", async ({ page }) => {
    const r = await page.evaluate(async () => {
        const { PLAYBACK_DURATION_S } = await import('../../src/utils/EngineConfig.js');
        const durations = [];
        for (const manifest of [{ spinoff: null }, { spinoff: { sections: {} } }]) {
            const { app } = await window.probe.timeline(manifest);
            durations.push([app.timelinePanel.duration, app.timelineAnimator.duration]);
        }
        return { durations, engine: PLAYBACK_DURATION_S };
    });
    expect(r.durations).toEqual([
        [r.engine, r.engine],
        [r.engine, r.engine],
    ]);
});

test('rows sit under the header, each made once, the newest on top; the page mounts its own there too', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { app, rows, shockwaveRow } = await window.probe.timeline({ spinoff: null });
        const trail = rows.ensureS111TrailSlider();
        const again = rows.ensureS111TrailSlider();
        rows.ensureS111ParticleToggle();
        rows.ensureS111SmokeToggle();
        rows.ensureS111PhysicsToggles();
        rows.ensureTrackingArrowToggle();
        shockwaveRow();
        const effectRowsOnce = rows.effectRows().length === 1 && shockwaveRow() === rows.effectRows()[0];
        const own = document.createElement('div');
        own.id = 'page-row';
        rows.mount(own);
        // No vector field selected: the rows show the default display
        app._syncVectorFieldWidgets();
        const panel = app.timelinePanel;
        return {
            once: trail === again && document.querySelectorAll('#s111-trail-slider').length === 1 && effectRowsOnce,
            header: panel.panel.children[0] === panel.headerElement,
            order: [...panel.panel.children].slice(1, 9).map((el) => el.id || 'controls'),
            controls: panel.panel.children[8].contains(panel.playBtn),
            defaults: {
                arrowSize: trail.querySelector('.arrow-size-val').textContent,
                trail: trail.querySelector('.trail-val').textContent,
                shown: trail.style.display,
                particles: document.querySelector('#s111-particle-toggle .particle-cb').checked,
            },
        };
    });
    expect(r.once).toBe(true);
    expect(r.header).toBe(true);
    expect(r.order).toEqual([
        'page-row',
        'quake-shockwave-toggle',
        'tracking-arrow-toggle',
        's111-physics-toggles',
        's111-smoke-toggle',
        's111-particle-toggle',
        's111-trail-slider',
        'controls',
    ]);
    expect(r.controls).toBe(true);
    expect(r.defaults).toEqual({ arrowSize: '1.0x', trail: '20px', shown: 'flex', particles: false });
});

test("a type's row (registration timelineRow) is made once; the particles' row shows its dataset's values and hands its changes on", async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { rows } = await window.probe.timeline({ spinoff: null });
        let made = 0;
        const type = {
            id: 'probe-type',
            timelineRow: (app, mount) => {
                made++;
                const el = document.createElement('div');
                mount(el);
                return el;
            },
        };
        const once = rows.typeRow(type) === rows.typeRow(type) && made === 1 && rows.typeRows().length === 1;

        const { particleTimelineRow, syncParticleTimelineRow } =
            await import('../../src/ui/components/ParticleTimelineRow.js');
        const applied = [];
        const row = particleTimelineRow({}, rows.mount, {
            apply: (ds, id, value) => applied.push([ds.name, id, value]),
        });
        const text = (sel) => row.querySelector(sel).textContent;
        const ds = {
            name: 'run',
            visualization: { pointSize: 12, deadSize: 30, trailHours: 0, trailWidth: 2.5, currents: true },
            particleMetadata: { currents: { label: 'Currents (5.5 m)' } },
        };
        row.sync(ds);
        const shown = {
            size: text('.size-val'),
            dead: text('.dead-val'),
            trail: text('.trail-val'),
            width: text('.width-val'),
            currents: row.querySelector('.currents-cb').checked,
            label: text('.currents-name'),
            labelShown: row.querySelector('.currents-label').style.display,
        };
        const size = row.querySelector('.size-slider');
        size.value = '40';
        size.dispatchEvent(new Event('input'));
        const width = row.querySelector('.width-slider');
        width.value = '4.5';
        width.dispatchEvent(new Event('input'));
        const checkbox = row.querySelector('.currents-cb');
        checkbox.checked = false;
        checkbox.dispatchEvent(new Event('change'));
        // A control changed elsewhere (Visualization Controls): the row follows its dataset
        ds.visualization.trailHours = 72;
        syncParticleTimelineRow(ds);
        const followed = text('.trail-val');
        syncParticleTimelineRow({ visualization: { trailHours: 5 } }); // not the row's: nothing changes
        const kept = text('.trail-val');
        // A dataset without currents and settings: no checkbox, the defaults
        row.sync({ name: 'other', visualization: {}, particleMetadata: {} });
        return {
            once,
            shown,
            applied,
            followed,
            kept,
            defaults: [
                text('.size-val'),
                text('.dead-val'),
                text('.trail-val'),
                text('.width-val'),
                row.querySelector('.currents-label').style.display,
            ],
        };
    });
    expect(r.once).toBe(true);
    expect(r.shown).toEqual({
        size: '12 px',
        dead: '30 px',
        trail: 'Off',
        width: '2.5 px',
        currents: true,
        label: 'Currents (5.5 m)',
        labelShown: 'flex',
    });
    expect(r.applied).toEqual([
        ['run', 'point_size', 40],
        ['run', 'trail_width', 4.5],
        ['run', 'currents', false],
    ]);
    expect(r.followed).toBe('72 h');
    expect(r.kept).toBe('72 h');
    expect(r.defaults).toEqual(['21 px', '29 px', '48 h', '1 px', 'none']);
});

test("the Shockwaves row's state travels in project files: none before the row is made, then on/off, model, propagation", async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { app, shockwaveRow, settings } = await window.probe.timeline({ spinoff: null });
        const saved = () => app.projectManager.serialize().extensions?.timelineState ?? null;
        const before = saved();
        const row = shockwaveRow();
        const made = saved();
        // A project file's state, opened
        app.projectManager._extensions
            .get('timelineState')
            .deserialize({ shockwavesEnabled: false, shockwaveMode: 1, rippleRadius: 20 });
        return {
            before,
            made,
            opened: {
                checked: row.querySelector('.shockwave-cb').checked,
                options: row.querySelector('.sw-options').style.display,
                mode: row.querySelector('input[name="quake-mode"]:checked').value,
                radius: [row.querySelector('.ripple-radius').value, row.querySelector('.ripple-val').textContent],
                settings: settings(),
            },
            again: saved(),
        };
    });
    expect(r.before).toBeNull();
    expect(r.made).toEqual({ shockwavesEnabled: true, shockwaveMode: 0, rippleRadius: 50 });
    expect(r.opened).toEqual({
        checked: false,
        options: 'none',
        mode: '1',
        radius: ['20', '20'],
        settings: { enabled: false, mode: 1, radius: 20, latExag: 15, strict: false },
    });
    expect(r.again).toEqual({ shockwavesEnabled: false, shockwaveMode: 1, rippleRadius: 20 });
});

test("a spin-off's Shockwaves row starts as its author left it, set as clicks would: on/off, model, propagation", async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        // What Create Spin-off read from the author's row (getSpinoffConfig)
        const shockwaves = { shockwavesEnabled: false, shockwaveMode: 2, rippleRadius: 30 };
        const { shockwaveRow, spinoffSettings, settings } = await window.probe.timeline({
            spinoff: { timeline: { duration: 30, shockwaves } },
        });
        const before = spinoffSettings() ?? null;
        const row = shockwaveRow();
        return {
            before,
            settings: spinoffSettings(),
            row: {
                checked: row.querySelector('.shockwave-cb').checked,
                options: row.querySelector('.sw-options').style.display,
                lateral: row.querySelector('.lat-distortion-group').style.display,
                radius: [row.querySelector('.ripple-radius').value, row.querySelector('.ripple-val').textContent],
                settings: settings(),
            },
        };
    });
    // Nothing to read before the row is made
    expect(r.before).toBeNull();
    expect(r.settings).toEqual({ shockwavesEnabled: false, shockwaveMode: 2, rippleRadius: 30 });
    expect(r.row).toEqual({
        checked: false,
        options: 'none',
        // Tomographic shows its Lateral Distortion slider
        lateral: 'flex',
        radius: ['30', '30'],
        settings: { enabled: false, mode: 2, radius: 30, latExag: 15, strict: false },
    });
});

test('with Data Analysis the timeline moves its playhead too; the station stings read the frames of that date', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        // The pages' modules: the seismology module's shockwave feed plays on the timeline too
        await import('../../src/modules/seismology/index.js');
        const { createTimeline } = await import('../../src/app/Timeline.js');
        const { projectManager } = await import('../../src/project/ProjectManager.js');
        const calls = [];
        const app = {
            projectManager,
            layers: new Map(),
            dataAnalysisPanel: {
                setPlayhead: (p) => calls.push(['playhead', p]),
                resampleStings: (kind) => calls.push(['stings', kind]),
            },
        };
        createTimeline(app, { dock: { add() {} } });
        app.timelineAnimator.setProgress(0.25);
        const sync = calls.slice();
        await new Promise((resolve) => queueMicrotask(resolve));
        return { adapters: app.timelineAnimator.renderers.size, sync, after: calls };
    });
    expect(r.adapters).toBe(2);
    // The stings re-read once the layers have their frames (a microtask later)
    expect(r.sync).toEqual([['playhead', 0.25]]);
    expect(r.after).toEqual([
        ['playhead', 0.25],
        ['stings', 'TS Water Column'],
    ]);
});

test("Windows > Timeline hides it when shown; else the selection's rows bring it back (group, dataset), or it just shows", async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { toggleTimeline } = await import('../../src/app/Timeline.js');
        const { app } = await window.probe.timeline({});
        const panel = app.timelinePanel;
        const calls = [];
        toggleTimeline(app);
        const plain = panel.visible;
        toggleTimeline(app);
        const hidden = !panel.visible;
        app.datasetEventRouter = {
            syncTimelineForGroup: (key, ids) => calls.push(['group', key, ids]),
            syncTimelineForDataset: (ds) => calls.push(['dataset', ds.id]),
        };
        app.projectManager = {
            activeGroupId: 'g',
            activeGroupChildren: ['a', 'b'],
            getActiveDataset: () => ({ id: 'a' }),
        };
        toggleTimeline(app);
        app.projectManager = { activeGroupId: null, getActiveDataset: () => ({ id: 'a' }) };
        toggleTimeline(app);
        app.projectManager = { activeGroupId: null, getActiveDataset: () => null };
        toggleTimeline(app);
        return { plain, hidden, calls, nothingSelected: panel.visible };
    });
    expect(r).toEqual({
        plain: true,
        hidden: true,
        calls: [
            ['group', 'g', ['a', 'b']],
            ['dataset', 'a'],
        ],
        nothingSelected: true,
    });
});
