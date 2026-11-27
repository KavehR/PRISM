/**
 * Test: the status bar's Position (Kaveh 2026-11-27: "align the "Position" display alone to the right, just before /
 * to the left of the console button. Then, I need you to set the longitude and latitude fields editable, to let the user
 * enter a custom data viewport position. The data viewport should update live, accordingly. Then add arrows button on
 * each sides of the longitude and the latitude fields ... Depending the zoom level the increment or decrement value
 * should scale accordingly ... The keyboard arrow should as well be synced to those value ... both planar or spherical
 * projections"; his choice for the hover readout: "Left, after Tess"). Position stands alone on the right before the
 * Console button, the hover readout after Tess; a typed place moves the data viewport's centre there (the plane's view,
 * the planar clipping and the labels with it; the globe turned under the camera, its heading kept); a button steps a
 * tenth of the ground in view (1-2-5 degrees), dimmed where the centre can go no farther (the plane's world view, a
 * pole); + keeps a typed centre; the held arrows move the ground a third of the view's width a second at every zoom,
 * and stop at the world's sides; a step button held past a second scrolls on as they do (Kaveh 2026-11-27, "When we
 * keep the bottom status bar arrows pressed for more than one second, start to scroll"), North staying north on a
 * globe upside down.
 */
/* global G */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';
import { startupOver } from '../helpers/app-helpers.mjs';

test.setTimeout(180000);

/** In the page (window.G): frames, the plane's view, the fields and buttons, the held arrows' pace */
const HELPERS = () => {
    const vm = APP.viewportManager;
    const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
    const el = () => document.getElementById('status-position');
    window.G = {
        sleep,
        frames(n = 3) {
            return new Promise((done) => {
                const step = () => (--n <= 0 ? done() : requestAnimationFrame(step));
                requestAnimationFrame(step);
            });
        },
        view(lonMin, lonMax, latMin, latMax) {
            vm.setViewportFromGeo(lonMin, lonMax, latMin, latMax);
            vm.recreateTexture();
        },
        /** The plane's start camera, looking at the grid's centre */
        startPose() {
            const c = APP.controls;
            c.target.set(0, 0, 0);
            c.object.position.set(2, 1.5, 2);
            c.object.up.set(0, 1, 0);
            c.object.lookAt(c.target);
            c.syncFromCamera?.();
            c.update();
            APP.syncCamera();
        },
        fields: () => [...el().querySelectorAll('.position-input')].map((input) => input.value),
        dimmed: () => [...el().querySelectorAll('.position-step')].map((b) => b.disabled),
        /** The step its buttons say (degrees) */
        step: () => Number(/by ([\d.e-]+)°/.exec(el().querySelector('.position-lon-plus').title)?.[1]),
        /** The step the zoom gives now (degrees) */
        async expectedStep() {
            const { niceStep, STEP_SHARE } = await import('./src/app/PositionField.js');
            return niceStep(APP.globeCamera.viewDegrees() * STEP_SHARE);
        },
        /**
         * An arrow held ~`ms` ms: degrees of longitude (latitude) it moved the centre a second, and the ground the view's
         * width showed (degrees)
         */
        async pace(key, ms = 700) {
            const centre = () => (APP.currentProjection === 'spherical' ? vm.globe.centre() : vm.getStableGeoCenter());
            await G.frames(2);
            const seen = APP.globeCamera.viewDegrees();
            const a = centre();
            vm.keys[key] = true;
            const t = performance.now();
            await sleep(ms);
            vm.keys[key] = false;
            const dt = (performance.now() - t) / 1000;
            await G.frames(2);
            const b = centre();
            const along = key === 'ArrowLeft' || key === 'ArrowRight' ? b.lon - a.lon : b.lat - a.lat;
            return { perSecond: Math.abs(along) / dt, seen };
        },
        /** Until a camera flight has landed (the orbit given back), at most 15 s */
        async landed() {
            const t = performance.now();
            while (!APP.controls.enabled && performance.now() - t < 15000) await sleep(20);
            await G.frames(3);
        },
    };
};

test('the plane: Position alone on the right before Console, the hover readout after Tess; typed places and steps move the view, the clipping and the labels; + keeps the centre; the world view cannot move', async ({
    prismPage: page,
}) => {
    // The start-up's own view applied first (Prism.js applyView), never over the test's
    await startupOver(page);
    await page.evaluate(HELPERS);
    const layout = await page.evaluate(async () => {
        const rect = (e) => {
            const r = e.getBoundingClientRect();
            return { left: r.left, right: r.right };
        };
        const geo = document.getElementById('status-geo');
        geo.style.display = '';
        const out = {
            position: rect(document.querySelector('.status-position-item')),
            console: rect(document.querySelector('.status-console')),
            tess: rect(document.getElementById('tess-value').parentElement),
            geo: rect(geo),
            bar: rect(document.getElementById('status-bar')),
        };
        geo.style.display = 'none';
        // The world's view: nowhere to go (its buttons read again at their pace)
        G.view(-180, 180, -90, 90);
        await G.frames(3);
        await G.sleep(250);
        await G.frames(2);
        out.worldDimmed = G.dimmed();
        // Held arrows at the world's sides: the centre stays (no fraction past them), its label with it
        APP.viewportManager.keys.ArrowRight = true;
        await G.frames(8);
        APP.viewportManager.keys.ArrowRight = false;
        await G.frames(2);
        out.world = {
            centre: APP.viewportManager.getStableGeoCenter(),
            fraction: APP.viewportManager.fractionalOffsetX,
            label: document.querySelector('.center-label')?.textContent,
        };
        return out;
    });
    // Alone on the right, just before Console
    expect(layout.position.right).toBeLessThanOrEqual(layout.console.left);
    expect(layout.console.left - layout.position.right).toBeLessThan(16);
    expect(layout.position.left).toBeGreaterThan(layout.geo.right);
    // The hover readout right after Tess
    expect(layout.geo.left).toBeGreaterThanOrEqual(layout.tess.right);
    expect(layout.geo.left - layout.tess.right).toBeLessThan(30);
    expect(layout.worldDimmed).toEqual([true, true, true, true]);
    expect(layout.world.centre).toEqual({ lon: 0, lat: 0 });
    expect(layout.world.fraction).toBe(0);
    expect(layout.world.label).toBe('0.00°N, 0.00°E');

    // A regional view, the start camera
    await page.evaluate(async () => {
        G.startPose();
        G.view(0, 40, 20, 50);
        await G.frames(3);
        await G.sleep(300);
    });
    const lon = page.locator('#status-position .position-input').nth(0);
    const lat = page.locator('#status-position .position-input').nth(1);
    await lon.fill('12.3456');
    await lon.press('Enter');
    await lat.fill('41,2345 N');
    // Live: applied once the typing pauses, no Enter
    await page.waitForFunction(() => Math.abs(APP.viewportManager.getStableGeoCenter().lat - 41.2345) < 1e-9, null, {
        timeout: 5000,
    });
    await lat.press('Escape');
    const typed = await page.evaluate(async () => {
        await G.frames(2);
        const vm = APP.viewportManager;
        const edges = vm.getViewEdges();
        return {
            centre: vm.getStableGeoCenter(),
            fields: G.fields(),
            focused: document.activeElement?.tagName,
            label: document.querySelector('.center-label')?.textContent,
            clipping: [APP.clipping.west, APP.clipping.east, APP.clipping.south, APP.clipping.north],
            edges: [edges.lonMin, edges.lonMax, edges.latMin, edges.latMax],
        };
    });
    // Escape after a live move takes the centre back to where it stood when the field was entered
    expect(typed.centre.lon).toBeCloseTo(12.3456, 9);
    expect(typed.centre.lat).not.toBeCloseTo(41.2345, 3);
    expect(typed.focused).not.toBe('INPUT');
    await lat.fill('41.2345');
    await lat.press('Enter');
    const entered = await page.evaluate(async () => {
        await G.frames(2);
        const vm = APP.viewportManager;
        const edges = vm.getViewEdges();
        return {
            centre: vm.getStableGeoCenter(),
            fields: G.fields(),
            label: document.querySelector('.center-label')?.textContent,
            clipping: [APP.clipping.west, APP.clipping.east, APP.clipping.south, APP.clipping.north],
            edges: [edges.lonMin, edges.lonMax, edges.latMin, edges.latMax],
            step: G.step(),
            expected: await G.expectedStep(),
            width: vm.planeView().width,
        };
    });
    expect(entered.centre.lon).toBeCloseTo(12.3456, 9);
    expect(entered.centre.lat).toBeCloseTo(41.2345, 9);
    expect(entered.fields).toEqual(['12.35°E', '41.23°N']);
    expect(entered.label).toBe('41.23°N, 12.35°E');
    // The planar clipping follows the view, as the arrows move it
    expect(entered.clipping).toEqual(entered.edges);
    // A tenth of the ground in view, 1-2-5 degrees: the 40° view's 2°
    expect(entered.step).toBe(entered.expected);
    expect(entered.step).toBe(2);

    // A step east with the button, then + held: the centre stays where it was put
    await page.locator('#status-position .position-lon-plus').click();
    const stepped = await page.evaluate(async () => {
        const vm = APP.viewportManager;
        const after = vm.getStableGeoCenter();
        vm.keys['+'] = true;
        await G.frames(12);
        vm.keys['+'] = false;
        await G.frames(2);
        return { after, zoomed: vm.getStableGeoCenter(), width: vm.planeView().width };
    });
    expect(stepped.after.lon).toBeCloseTo(14.3456, 9);
    expect(stepped.after.lat).toBeCloseTo(41.2345, 9);
    expect(stepped.width).toBeLessThan(entered.width);
    expect(stepped.zoomed.lon).toBeCloseTo(14.3456, 9);
    expect(stepped.zoomed.lat).toBeCloseTo(41.2345, 9);
});

test('the held arrows: the ground crosses a third of the view’s width a second at every zoom of the plane, past its smallest view too', async ({
    prismPage: page,
}) => {
    // The start-up's own view applied first (Prism.js applyView), never over the test's
    await startupOver(page);
    await page.evaluate(HELPERS);
    const r = await page.evaluate(async () => {
        G.startPose();
        G.view(-10, 30, 20, 50);
        await G.sleep(300);
        const wide = await G.pace('ArrowRight');
        const up = await G.pace('ArrowUp');
        // The smallest view: 8 cells, 4°
        G.view(10, 14, 40, 44);
        await G.sleep(300);
        const narrow = await G.pace('ArrowLeft');
        return { wide, up, narrow, width: APP.viewportManager.planeView().width };
    });
    for (const p of [r.wide, r.up, r.narrow]) {
        expect(p.perSecond / p.seen).toBeGreaterThan(0.2);
        expect(p.perSecond / p.seen).toBeLessThan(0.45);
    }
    // The smallest view's ground is a tenth of the wide one's: so is its pace
    expect(r.width).toBe(4);
    expect(r.narrow.perSecond).toBeLessThan(r.wide.perSecond / 5);
});

test('a step button held past a second scrolls on as the held arrow keys do until let go (Kaveh 2026-11-27), its press one step', async ({
    prismPage: page,
}) => {
    await startupOver(page);
    await page.evaluate(HELPERS);
    await page.evaluate(async () => {
        G.startPose();
        G.view(-10, 30, 20, 50);
        await G.frames(3);
        await G.sleep(300);
    });
    const read = () =>
        page.evaluate(() => ({
            lon: APP.viewportManager.getStableGeoCenter().lon,
            key: !!APP.viewportManager.keys.ArrowRight,
            active: document.querySelector('#status-position .position-lon-plus').classList.contains('active'),
        }));
    const box = await page.locator('#status-position .position-lon-plus').boundingBox();
    const start = await read();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(400);
    const pressed = await read();
    await page.waitForTimeout(1300);
    const held = await read();
    await page.mouse.up();
    await page.evaluate(() => G.frames(3));
    const released = await read();
    await page.waitForTimeout(300);
    const later = await read();
    // The press: the 40° view's step, nothing held yet
    expect(pressed.lon).toBeCloseTo(start.lon + 2, 9);
    expect(pressed.key).toBe(false);
    // Past a second: its arrow key held, the view scrolling on
    expect(held.key).toBe(true);
    expect(held.active).toBe(true);
    expect(held.lon).toBeGreaterThan(pressed.lon + 1);
    // Let go: stopped, no step more for its click
    expect(released.key).toBe(false);
    expect(released.active).toBe(false);
    expect(later.lon).toBeCloseTo(released.lon, 9);
});

test('the globe: a typed place turns the globe under the camera, its heading kept; a step a tenth of the ground in view; the arrows at its pace; North held moves north upside down too; a pole dims its button', async ({
    prismPage: page,
}) => {
    // The start-up's own view applied first (Prism.js applyView), never over the test's
    await startupOver(page);
    await page.evaluate(HELPERS);
    await page.evaluate(async () => {
        G.view(-20, 40, 20, 50);
        APP.setProjection('spherical', { user: true });
        await G.landed();
        // North at the bottom of the screen
        APP.viewportManager.globe.setCentre(10, 20, 180);
        APP.syncCamera();
        await G.frames(3);
        await G.sleep(300);
    });
    const lon = page.locator('#status-position .position-input').nth(0);
    await lon.fill('15.5');
    await lon.press('Enter');
    const r = await page.evaluate(async () => {
        await G.frames(2);
        const g = APP.viewportManager.globe;
        const out = {
            centre: g.centre(),
            heading: g.heading(),
            moved: g.moved,
            fields: G.fields(),
            step: G.step(),
            expected: await G.expectedStep(),
        };
        document.querySelector('#status-position .position-lat-plus').click();
        await G.frames(2);
        out.north = g.centre();
        out.pace = await G.pace('ArrowUp');
        return out;
    });
    // North held, north at the bottom of the screen: the arrow key that carries the centre north there, held
    const northButton = await page.locator('#status-position .position-lat-plus').boundingBox();
    const beforeHold = await page.evaluate(() => APP.viewportManager.globe.centre().lat);
    await page.mouse.move(northButton.x + northButton.width / 2, northButton.y + northButton.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(1700);
    const held = await page.evaluate(() => {
        const vm = APP.viewportManager;
        return { lat: vm.globe.centre().lat, keys: Object.keys(vm.keys).filter((k) => vm.keys[k]) };
    });
    await page.mouse.up();
    r.pole = await page.evaluate(async () => {
        const g = APP.viewportManager.globe;
        g.moveTo(0, 90);
        APP.syncCamera();
        await G.frames(2);
        await G.sleep(250);
        return G.dimmed();
    });
    expect(r.centre.lon).toBeCloseTo(15.5, 9);
    expect(r.centre.lat).toBeCloseTo(20, 9);
    expect(Math.abs(r.heading)).toBeCloseTo(180, 6);
    expect(r.moved).toBe(true);
    expect(r.fields[0]).toBe('15.50°E');
    expect(r.step).toBe(r.expected);
    expect(r.step).toBeGreaterThan(0);
    // North, whatever way up the globe is
    expect(r.north.lat).toBeCloseTo(20 + r.step, 9);
    expect(r.pace.perSecond / r.pace.seen).toBeGreaterThan(0.2);
    expect(r.pace.perSecond / r.pace.seen).toBeLessThan(0.45);
    expect(held.keys).toEqual(['ArrowDown']);
    // Past its press's one step: moving on north
    expect(held.lat).toBeGreaterThan(beforeHold + r.step + 1e-6);
    expect(r.pole).toEqual([false, false, false, true]);
});
