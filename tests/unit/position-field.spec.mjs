/**
 * The status bar's Position (src/app/PositionField.js, Kaveh 2026-11-27: "set the longitude and latitude fields
 * editable, to let the user enter a custom data viewport position ... add arrows button on each sides of the longitude
 * and the latitude fields ... Depending the zoom level the increment or decrement value should scale accordingly"): its
 * step (the largest 1, 2 or 5 × 10ⁿ degrees not over a tenth of the ground in view, 1e-6° to 10°) and the decimals it
 * needs, the coordinates as written and as typed, the fields and buttons in a page: typed places applied after a pause
 * or at Enter, Escape back where the centre stood, ↑ / ↓ a step, a step clamped where the centre can go no farther (its
 * button dimmed there), a longitude wrapped round 180° where it may go anywhere.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { importsFor } from '../../tools/import-map.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__position-field-harness.html`;
const IMPORTS = importsFor('../../');

test.beforeEach(async ({ page }) => {
    await page.route(HARNESS_URL, (route) =>
        route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html><meta charset="utf-8"><script type="importmap">${JSON.stringify({ imports: IMPORTS })}</script><span id="status-position">--</span><button id="away">away</button>`,
        })
    );
    await page.goto(HARNESS_URL);
});

test('the step: the largest 1, 2 or 5 × 10ⁿ degrees not over the span, 1e-6° to 10°; its decimals', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const m = await import('../../src/app/PositionField.js');
        return {
            steps: [4.05, 0.4, 0.0107, 25, 1e-9, 0.001, 5, 4.9999, 2, 0.3].map(m.niceStep),
            unknown: [0, NaN, -1, Infinity].map(m.niceStep),
            decimals: [10, 0.2, 0.01, 0.005, 0.0005, 1e-6, null].map(m.stepDecimals),
            share: m.STEP_SHARE,
        };
    });
    expect(r.steps).toEqual([2, 0.2, 0.01, 10, 1e-6, 0.001, 5, 2, 2, 0.2]);
    expect(r.unknown).toEqual([null, null, null, null]);
    expect(r.decimals).toEqual([2, 2, 2, 3, 4, 6, 2]);
    expect(r.share).toBe(0.1);
});

test('coordinates written with their hemisphere, read signed or lettered, a comma for the point, a longitude wrapped', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const m = await import('../../src/app/PositionField.js');
        const lon = (t) => m.parseCoordinate(t, 'lon');
        const lat = (t) => m.parseCoordinate(t, 'lat');
        return {
            written: [
                m.formatLon(12.3456),
                m.formatLon(-4.47),
                m.formatLon(-0.0001),
                m.formatLat(-12),
                m.formatLat(43.5, 4),
            ],
            lons: ['12.5', '-4.47', '4.47W', '4,47 W', 'w 4.47', '−4.47', '190', '-180', '12.5E', '+3'].map(lon),
            badLons: ['abc', '', '12.5N', 'E', '1E5', '4.4.7'].map(lon),
            lats: ['43.5°N', '12 S', '-90', 'n 0.5', '90'].map(lat),
            badLats: ['95', '12E', 'S', '-90.5'].map(lat),
        };
    });
    expect(r.written).toEqual(['12.35°E', '4.47°W', '0.00°E', '12.00°S', '43.5000°N']);
    expect(r.lons).toEqual([12.5, -4.47, -4.47, -4.47, -4.47, -4.47, -170, -180, 12.5, 3]);
    expect(r.badLons).toEqual([null, null, null, null, null, null]);
    expect(r.lats).toEqual([43.5, -12, -90, 0.5, 90]);
    expect(r.badLats).toEqual([null, null, null, null]);
});

test('the fields and buttons: the centre shown, a step each click clamped where it can go no farther, typed places after a pause or at Enter, Escape back, ↑ / ↓ a step', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { createPositionField } = await import('../../src/app/PositionField.js');
        const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
        const moves = [];
        let field;
        const host = {
            step: () => 0.05,
            room: () => ({ west: -10, east: 10, south: -5, north: 5 }),
            // The centre goes there at once, as the app's does (its labels show it)
            moveTo: (lon, lat) => {
                moves.push([+lon.toFixed(9), +lat.toFixed(9)]);
                field.show(lon, lat);
            },
        };
        const el = document.getElementById('status-position');
        field = createPositionField(el, host);
        const [lonIn, latIn] = el.querySelectorAll('.position-input');
        const button = (cls) => el.querySelector(`.${cls}`);
        const dimmed = () => [...el.querySelectorAll('.position-step')].map((b) => b.disabled);
        const values = () => [lonIn.value, latIn.value];
        const key = (input, k) => input.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
        // What reaches the page's own keys from a field
        const heard = [];
        document.addEventListener('keydown', (e) => heard.push(e.key));
        const out = { glyphs: [...el.querySelectorAll('.position-step')].map((b) => b.textContent) };

        field.show(9.98, 0);
        out.shown = values();
        out.titles = [button('position-lon-minus').title, button('position-lat-plus').title];
        out.open = dimmed();
        button('position-lon-plus').click();
        out.clampedEast = moves.at(-1);
        out.atEast = dimmed();
        button('position-lon-minus').click();
        out.west = moves.at(-1);

        // Typed: applied once the typing pauses
        lonIn.focus();
        lonIn.value = '3.5';
        lonIn.dispatchEvent(new Event('input', { bubbles: true }));
        await sleep(100);
        out.early = moves.length;
        await sleep(400);
        out.paused = moves.at(-1);
        // Shown as typed while it has the keys
        field.show(3.5, 0);
        out.whileTyped = lonIn.value;
        // Escape: back where it stood when the field was entered
        key(lonIn, 'Escape');
        out.escaped = { move: moves.at(-1), focused: document.activeElement === lonIn, shown: lonIn.value };

        // Enter: at once, the keys back to the page
        latIn.focus();
        latIn.value = '-2,5';
        latIn.dispatchEvent(new Event('input', { bubbles: true }));
        key(latIn, 'Enter');
        out.entered = { move: moves.at(-1), focused: document.activeElement === latIn };

        // A wrong entry: outlined, nothing moved
        const count = moves.length;
        latIn.focus();
        latIn.value = 'zz';
        latIn.dispatchEvent(new Event('input', { bubbles: true }));
        await sleep(400);
        out.wrong = { invalid: latIn.classList.contains('invalid'), moved: moves.length !== count };
        // ↑ in a field: a step north (the field shows it)
        key(latIn, 'ArrowUp');
        out.up = { move: moves.at(-1), shown: latIn.value, invalid: latIn.classList.contains('invalid') };
        key(latIn, 'ArrowDown');
        out.down = moves.at(-1);
        document.getElementById('away').focus();
        out.heard = heard;
        // A finer step (the camera nearer the ground), read again at its pace
        host.step = () => 0.0005;
        await sleep(250);
        field.show(1.23456, -0.5);
        out.decimals = values();
        return out;
    });
    expect(r.glyphs).toEqual(['◀−', '+▶', '▼−', '+▲']);
    expect(r.shown).toEqual(['9.98°E', '0.00°N']);
    expect(r.titles).toEqual(['West by 0.05° (the step follows the zoom)', 'North by 0.05°']);
    expect(r.open).toEqual([false, false, false, false]);
    // A step past the room's east: to its edge, the east button then dimmed
    expect(r.clampedEast).toEqual([10, 0]);
    expect(r.atEast).toEqual([false, true, false, false]);
    expect(r.west).toEqual([9.95, 0]);
    expect(r.early).toBe(2);
    expect(r.paused).toEqual([3.5, 0]);
    expect(r.whileTyped).toBe('3.5');
    expect(r.escaped).toEqual({ move: [9.95, 0], focused: false, shown: '9.95°E' });
    expect(r.entered).toEqual({ move: [9.95, -2.5], focused: false });
    expect(r.wrong).toEqual({ invalid: true, moved: false });
    expect(r.up).toEqual({ move: [9.95, -2.45], shown: '2.45°S', invalid: false });
    expect(r.down).toEqual([9.95, -2.5]);
    // The field's own keys stay its own
    expect(r.heard).toEqual([]);
    // As many decimals as the step needs
    expect(r.decimals).toEqual(['1.2346°E', '0.5000°S']);
});

test('where the centre may go anywhere (the globe): a longitude stepped past 180° wraps round, the latitude stops at a pole', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { createPositionField } = await import('../../src/app/PositionField.js');
        const moves = [];
        let field;
        field = createPositionField(document.getElementById('status-position'), {
            step: () => 0.05,
            room: () => null,
            moveTo: (lon, lat) => {
                moves.push([+lon.toFixed(9), +lat.toFixed(9)]);
                field.show(lon, lat);
            },
        });
        const el = document.getElementById('status-position');
        field.show(179.99, 89.98);
        el.querySelector('.position-lon-plus').click();
        el.querySelector('.position-lat-plus').click();
        return { moves, dimmed: [...el.querySelectorAll('.position-step')].map((b) => b.disabled) };
    });
    expect(r.moves).toEqual([
        [-179.96, 89.98],
        [-179.96, 90],
    ]);
    expect(r.dimmed).toEqual([false, false, false, true]);
});

test('a button held longer than a second (Kaveh 2026-11-27): one step as it is pressed, then the centre moves on until it is let go, its click stepping no more; let go where it can go no farther, within a step of a pole, turned back, or the window left', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { createPositionField, HOLD_DELAY_MS } = await import('../../src/app/PositionField.js');
        const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
        const el = document.getElementById('status-position');
        const moves = [];
        const holds = [];
        const released = [];
        let field;
        const host = {
            step: () => 1,
            room: () => ({ west: -10, east: 10, south: -80, north: 80 }),
            moveTo: (lon, lat) => {
                moves.push([lon, lat]);
                field.show(lon, lat);
            },
            hold: (axis, dir) => {
                holds.push([axis, dir]);
                return () => released.push([axis, dir]);
            },
        };
        field = createPositionField(el, host);
        field.show(0, 0);
        const east = el.querySelector('.position-lon-plus');
        const north = el.querySelector('.position-lat-plus');
        const south = el.querySelector('.position-lat-minus');
        const down = (b) => b.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
        const up = (b) => {
            b.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
            // A pointer's click: its count 1
            b.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0, detail: 1 }));
        };
        const out = { delay: HOLD_DELAY_MS };

        // A short press: one step, nothing held
        down(east);
        await sleep(100);
        up(east);
        await sleep(HOLD_DELAY_MS + 200);
        out.short = { moves: moves.length, holds: holds.length };

        // A long press: a step at once, the centre moving on past the delay until let go
        down(east);
        await sleep(HOLD_DELAY_MS - 300);
        out.before = holds.length;
        await sleep(500);
        out.during = { holds: [...holds], active: east.classList.contains('active'), moves: moves.length };
        up(east);
        out.after = { released: [...released], active: east.classList.contains('active'), moves: moves.length };

        // Held to where it can go no farther: its button dimmed, let go
        down(east);
        await sleep(HOLD_DELAY_MS + 100);
        field.show(10, 0);
        out.edge = { released: released.length, dimmed: east.disabled };
        up(east);

        // A latitude held towards its pole (anywhere: the globe): let go within a step of it
        host.room = () => null;
        await sleep(250);
        field.show(0, 85);
        down(north);
        await sleep(HOLD_DELAY_MS + 100);
        out.poleHeld = holds.at(-1);
        field.show(0, 88.5);
        out.notYet = released.length;
        field.show(0, 89.2);
        out.poleLetGo = released.length;
        up(north);

        // Turned back (past a pole the arrow keys carry it down the other side): let go
        field.show(0, 0);
        down(north);
        await sleep(HOLD_DELAY_MS + 100);
        field.show(0, 5);
        const kept = released.length;
        field.show(0, 4.9);
        out.turnedBack = released.length - kept;
        up(north);

        // A click with no press (the keyboard's) still steps
        const count = moves.length;
        east.click();
        out.keyboardClick = moves.length - count;

        // The window left while one is held: let go
        down(south);
        await sleep(HOLD_DELAY_MS + 100);
        const n = released.length;
        window.dispatchEvent(new Event('blur'));
        out.blur = released.length - n;
        up(south);
        out.finally = { holds: holds.length, released: released.length };
        return out;
    });
    expect(r.delay).toBe(1000);
    expect(r.short).toEqual({ moves: 1, holds: 0 });
    expect(r.before).toBe(0);
    expect(r.during).toEqual({ holds: [['lon', 1]], active: true, moves: 2 });
    expect(r.after).toEqual({ released: [['lon', 1]], active: false, moves: 2 });
    expect(r.edge).toEqual({ released: 2, dimmed: true });
    expect(r.poleHeld).toEqual(['lat', 1]);
    expect(r.notYet).toBe(2);
    expect(r.poleLetGo).toBe(3);
    expect(r.turnedBack).toBe(1);
    expect(r.keyboardClick).toBe(1);
    expect(r.blur).toBe(1);
    // Every hold let go
    expect(r.finally).toEqual({ holds: 5, released: 5 });
});
