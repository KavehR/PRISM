/**
 * The Console as a window (Kaveh 2026-11-09): the status bar's button and
 * Windows > Console open it, its × closes it; it minimizes, maximizes, docks
 * and resizes like the others; it reads what the page logged from its start,
 * without a logger's %c and CSS; scrolled up to read, new lines leave it there.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';
import { startupOver } from '../helpers/app-helpers.mjs';

const win = (page) => page.locator('#console-panel');
const lines = (page) => page.locator('#console-panel .console-panel-lines > div');
const statusButton = (page) => page.locator('#status-bar').getByText('Console', { exact: true });

/** The window's, its title bar's, its lines' and the 3-D view's boxes */
const boxes = (page) =>
    page.evaluate(() => {
        const rect = (el) => {
            const { left, top, right, bottom } = el.getBoundingClientRect();
            return { left, top, right, bottom };
        };
        const panel = APP.consolePanel;
        return {
            window: rect(panel.panelElement),
            title: rect(panel.headerElement),
            lines: rect(panel.linesElement),
            view: rect(APP.dockManager.container),
        };
    });

test.describe('Console window', () => {
    test.beforeEach(async ({ prismPage: page }) => {
        await startupOver(page);
    });

    test('the status bar and Windows > Console open it, its × closes it; no overlay left', async ({
        prismPage: page,
    }) => {
        expect(await page.locator('#mobile-console').count()).toBe(0);
        await expect(win(page)).toBeHidden();

        await statusButton(page).click();
        await expect(win(page)).toBeVisible();
        await expect(win(page).locator('.dock-panel-buttons button')).toHaveCount(3);
        await statusButton(page).click();
        await expect(win(page)).toBeHidden();

        await page.locator('[data-menu-id="windows"] > .prism-menu-trigger').click();
        await page.locator('.prism-menubar [data-action="window:console"]').click();
        await expect(win(page)).toBeVisible();
        await win(page).locator('.dock-close-btn').click();
        await expect(win(page)).toBeHidden();
    });

    test('it shows what was logged before it opened, then each new line, without %c and CSS', async ({
        prismPage: page,
    }) => {
        await page.evaluate(() => {
            console.warn('%c[12:00:00.000] [Probe] warned', 'color: #ffaa00; font-weight: bold;');
            console.info('%c[Probe] with data', 'color: #44aaff;', { a: 1 });
        });
        await statusButton(page).click();
        const warned = lines(page).filter({ hasText: 'warned' });
        await expect(warned).toHaveText('[WARN] [12:00:00.000] [Probe] warned');
        await expect(warned).toHaveCSS('color', 'rgb(255, 255, 0)');
        const data = lines(page).filter({ hasText: 'with data' });
        await expect(data).toContainText('[INFO] [Probe] with data {');
        await expect(data).toHaveCSS('color', 'rgb(79, 195, 247)');

        await page.evaluate(() => {
            console.info('a fresh line');
            window.dispatchEvent(
                new ErrorEvent('error', { message: 'probe boom', filename: 'x.js', lineno: 7, colno: 2 })
            );
        });
        await expect(lines(page).filter({ hasText: 'a fresh line' })).toHaveCount(1);
        const boom = lines(page).filter({ hasText: 'probe boom' });
        await expect(boom).toContainText('at x.js:7:2');
        await expect(boom).toHaveCSS('color', 'rgb(255, 68, 68)');
    });

    test('it minimizes to a tab, maximizes over the 3-D view, docks; its lines fill it', async ({
        prismPage: page,
    }) => {
        await statusButton(page).click();
        const filled = (b) => ({
            top: Math.abs(b.lines.top - b.title.bottom) <= 2,
            bottom: Math.abs(b.lines.bottom - b.window.bottom) <= 2,
        });
        const fills = { top: true, bottom: true };
        expect(filled(await boxes(page))).toEqual(fills);

        await win(page).locator('.dock-minimize-btn').click();
        await expect(win(page)).toBeHidden();
        await page.locator('.dock-tab', { hasText: 'Console' }).click();
        await expect(win(page)).toBeVisible();

        await win(page).locator('.dock-maximize-btn').click();
        await expect
            .poll(async () => {
                const b = await boxes(page);
                return Math.max(...['left', 'top', 'right', 'bottom'].map((s) => Math.abs(b.window[s] - b.view[s])));
            })
            .toBeLessThanOrEqual(1);
        expect(filled(await boxes(page))).toEqual(fills);
        await win(page).locator('.dock-maximize-btn').click();

        // A bigger window: its lines take the room
        await page.evaluate(() => {
            APP.consolePanel.panelElement.style.height = '420px';
        });
        expect(filled(await boxes(page))).toEqual(fills);

        // Dragged to the bottom edge of the 3-D view: docked, the view above it
        const { title, view } = await boxes(page);
        await page.mouse.move(Math.round((title.left + title.right) / 2), Math.round((title.top + title.bottom) / 2));
        await page.mouse.down();
        await page.mouse.move(Math.round((view.left + view.right) / 2), Math.round(view.bottom - 12), { steps: 20 });
        await page.mouse.up();
        await expect.poll(() => page.evaluate(() => APP.dockManager.panels.get('console-panel').edge)).toBe('bottom');
        const docked = await boxes(page);
        expect(docked.view.bottom).toBeLessThanOrEqual(docked.window.top + 1);
        expect(filled(docked)).toEqual(fills);
    });

    test('it keeps the last 200 lines, follows them at the end, stays put when scrolled up', async ({
        prismPage: page,
    }) => {
        await statusButton(page).click();
        const seen = await page.evaluate(async () => {
            const box = APP.consolePanel.linesElement;
            const frames = async () => {
                await new Promise(requestAnimationFrame);
                await new Promise(requestAnimationFrame);
            };
            const atEnd = () => box.scrollHeight - box.scrollTop - box.clientHeight <= 4;
            for (let i = 0; i < 250; i++) console.log(`probe line ${i}`);
            await frames();
            const end = { kept: box.childElementCount, first: box.firstElementChild.textContent, atEnd: atEnd() };
            box.scrollTop = 300;
            await frames();
            const reading = box.scrollTop;
            console.log('one more');
            await frames();
            return {
                end,
                moved: Math.abs(box.scrollTop - reading),
                atEnd: atEnd(),
                last: box.lastElementChild.textContent,
            };
        });
        expect(seen.end).toEqual({ kept: 200, first: '[LOG] probe line 50', atEnd: true });
        // One line's height at most (the oldest line left the top)
        expect(seen.moved).toBeLessThan(30);
        expect(seen.atEnd).toBe(false);
        expect(seen.last).toBe('[LOG] one more');
    });
});
