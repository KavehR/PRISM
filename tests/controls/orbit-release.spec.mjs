/**
 * Test: a drag in the 3-D view never keeps the mouse captive (Kaveh 2026-11-27: "the rotation and the panning
 * behavior on the data viewport may in certain UI interaction situation, keep the mouse captive of this state, as if
 * we were still pressing the left and right mouse button. Pressing another button would not free the mouse ... it just
 * happened when I interrupted the panning with a print scren push"; Firefox then said "can't access property "x", pos
 * is undefined" in the orbit's release). A drag whose release never comes (the window's focus taken by Windows' capture
 * tool) ends when the mouse moves with no button held, when the window loses the focus, and when a new press finds it
 * still open (that press starting clean, its own release ending it, no error); held keys let go with the focus too.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';
import { startupOver } from '../helpers/app-helpers.mjs';

/** The orbit's drag as it stands, the data viewport's centre and the camera */
const state = (page) =>
    page.evaluate(() => ({
        state: APP.controls._state,
        pointers: APP.controls._pointers.length,
        dataPan: !!APP.controls._dataPan,
        centre: APP.viewportManager.getStableGeoCenter(),
        camera: APP.userCamera.position.toArray(),
    }));

test('a drag whose release is lost ends on a move with no button, on the window losing the focus, on the next press; no error', async ({
    prismPage: page,
}) => {
    await startupOver(page);
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    const box = await page.evaluate(async () => {
        APP.viewportManager.setViewportFromGeo(-5, 15, 36, 48);
        APP.viewportManager.recreateTexture();
        await new Promise((done) => setTimeout(done, 1500));
        const r = APP.renderer.domElement.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    /** A move of the mouse as the browser sends it once its release went elsewhere: no button held */
    const moveWithNoButton = (x, y) =>
        page.evaluate(
            ({ x, y }) =>
                APP.renderer.domElement.dispatchEvent(
                    new PointerEvent('pointermove', {
                        bubbles: true,
                        pointerId: 1,
                        pointerType: 'mouse',
                        buttons: 0,
                        clientX: x,
                        clientY: y,
                    })
                ),
            { x, y }
        );

    // A right drag over the map (the data pan), its release lost: the next move with no button ends it
    await page.mouse.move(box.x, box.y);
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(box.x - 20, box.y - 10);
    const panning = await state(page);
    await moveWithNoButton(box.x - 40, box.y - 20);
    const freed = await state(page);
    await page.mouse.up({ button: 'right' });
    // Moves after it, no button held: nothing moves
    const still = await state(page);
    await page.mouse.move(box.x + 60, box.y + 30);
    const after = await state(page);
    expect(panning).toMatchObject({ pointers: 1, dataPan: true });
    expect(freed).toMatchObject({ state: -1, pointers: 0, dataPan: false });
    expect(after.centre).toEqual(still.centre);
    expect(after.camera).toEqual(still.camera);

    // A rotate drag when the window loses the focus (Print Screen's capture tool, Alt+Tab)
    await page.mouse.move(box.x, box.y);
    await page.mouse.down({ button: 'left' });
    await page.mouse.move(box.x + 15, box.y);
    const rotating = await state(page);
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    const blurred = await state(page);
    await page.mouse.up({ button: 'left' });
    expect(rotating.pointers).toBe(1);
    expect(blurred).toMatchObject({ state: -1, pointers: 0 });

    // A press while a drag still holds the pointer (its release never came): it starts clean, its release ends it
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(box.x - 10, box.y);
    await page.evaluate(
        ({ x, y }) =>
            APP.renderer.domElement.dispatchEvent(
                new PointerEvent('pointerdown', {
                    bubbles: true,
                    pointerId: 1,
                    pointerType: 'mouse',
                    button: 2,
                    buttons: 2,
                    clientX: x,
                    clientY: y,
                })
            ),
        { x: box.x - 10, y: box.y }
    );
    const again = await state(page);
    await page.mouse.up({ button: 'right' });
    const released = await state(page);
    expect(again.pointers).toBe(1);
    expect(released).toMatchObject({ state: -1, pointers: 0, dataPan: false });
    expect(errors).toEqual([]);
});

test('keys held when the window loses the focus are let go: the view stops', async ({ prismPage: page }) => {
    await startupOver(page);
    const r = await page.evaluate(async () => {
        const vm = APP.viewportManager;
        vm.setViewportFromGeo(-5, 15, 36, 48);
        vm.recreateTexture();
        vm.keys.ArrowRight = true;
        vm.keys['+'] = true;
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
        window.dispatchEvent(new Event('blur'));
        const held = { right: vm.keys.ArrowRight, plus: vm.keys['+'] };
        const a = vm.getStableGeoCenter();
        await new Promise((done) => setTimeout(done, 300));
        return { held, moved: vm.getStableGeoCenter().lon - a.lon };
    });
    expect(r.held).toEqual({ right: false, plus: false });
    expect(r.moved).toBe(0);
});
