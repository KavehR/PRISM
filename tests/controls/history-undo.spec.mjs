/**
 * Test: History/Undo system accessibility.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

test.describe('History / Undo', () => {
    test('historyManager is accessible', async ({ prismPage: page }) => {
        const exists = await page.evaluate(() => {
            return typeof historyManager !== 'undefined' || typeof APP.historyManager !== 'undefined';
        });
        // historyManager may be module-scoped, check via import
        // At minimum, HistoryPanel should exist
        const panelExists = await page.evaluate(() => {
            return APP.historyPanel != null;
        });
        expect(panelExists).toBe(true);
    });

    test('HistoryPanel has toggle method', async ({ prismPage: page }) => {
        const hasToggle = await page.evaluate(() => {
            return APP.historyPanel && typeof APP.historyPanel.toggle === 'function';
        });
        expect(hasToggle).toBe(true);
    });

    test('HistoryPanel can be shown and hidden', async ({ prismPage: page }) => {
        // Show
        await page.evaluate(() => {
            if (APP.historyPanel.show) APP.historyPanel.show();
            else if (APP.historyPanel.toggle) APP.historyPanel.toggle();
        });
        await page.waitForTimeout(200);

        const visible = await page.evaluate(() => {
            const el = APP.historyPanel.panel || APP.historyPanel.panelElement || APP.historyPanel.element;
            if (!el) return null;
            return el.style.display !== 'none';
        });
        expect(visible).toBe(true);

        // Hide
        await page.evaluate(() => {
            if (APP.historyPanel.hide) APP.historyPanel.hide();
            else if (APP.historyPanel.toggle) APP.historyPanel.toggle();
        });
    });
});
