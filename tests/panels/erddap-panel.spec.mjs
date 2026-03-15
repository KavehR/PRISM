/**
 * Test: ERDDAP Connector Panel UI.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

test.describe('ERDDAP Connector Panel', () => {
    test('panel exists and is initially hidden', async ({ prismPage: page }) => {
        const exists = await page.evaluate(() => {
            return document.getElementById('erddap-connector-panel') !== null;
        });
        expect(exists).toBe(true);

        const display = await page.evaluate(() => {
            return document.getElementById('erddap-connector-panel').style.display;
        });
        expect(display).toBe('none');
    });

    test('panel has correct dockable interface', async ({ prismPage: page }) => {
        const info = await page.evaluate(() => {
            const panel = APP.erddapPanel;
            if (!panel) return null;
            return {
                panelId: panel.panelId,
                dockWidth: panel.dockWidth,
                dockHeight: panel.dockHeight,
                minWidth: panel.minWidth,
                minHeight: panel.minHeight,
                hasPanelElement: !!panel.panelElement,
                hasHeaderElement: !!panel.headerElement,
            };
        });
        expect(info).not.toBeNull();
        expect(info.panelId).toBe('erddap-connector');
        expect(info.dockWidth).toBe(350);
        expect(info.hasPanelElement).toBe(true);
        expect(info.hasHeaderElement).toBe(true);
    });

    test('panel shows and hides via toggle', async ({ prismPage: page }) => {
        // Show
        await page.evaluate(() => APP.erddapPanel.show());
        const visible = await page.evaluate(() => APP.erddapPanel.visible);
        expect(visible).toBe(true);

        const display = await page.evaluate(() => {
            return document.getElementById('erddap-connector-panel').style.display;
        });
        expect(display).toBe('flex');

        // Hide
        await page.evaluate(() => APP.erddapPanel.hide());
        const hidden = await page.evaluate(() => !APP.erddapPanel.visible);
        expect(hidden).toBe(true);
    });

    test('panel contains server URL input and preset dropdown', async ({ prismPage: page }) => {
        await page.evaluate(() => APP.erddapPanel.show());

        const hasInput = await page.evaluate(() => {
            const panel = document.getElementById('erddap-connector-panel');
            return panel.querySelector('input[type="text"]') !== null;
        });
        expect(hasInput).toBe(true);

        const hasPresets = await page.evaluate(() => {
            const panel = document.getElementById('erddap-connector-panel');
            const select = panel.querySelector('select');
            if (!select) return false;
            return select.options.length > 1; // "Custom URL..." + presets
        });
        expect(hasPresets).toBe(true);

        await page.evaluate(() => APP.erddapPanel.hide());
    });

    test('panel contains Connect and Import buttons', async ({ prismPage: page }) => {
        await page.evaluate(() => APP.erddapPanel.show());

        const buttons = await page.evaluate(() => {
            const panel = document.getElementById('erddap-connector-panel');
            return Array.from(panel.querySelectorAll('button')).map(b => b.textContent.trim());
        });
        expect(buttons).toContain('Connect');
        expect(buttons).toContain('Import Dataset');

        await page.evaluate(() => APP.erddapPanel.hide());
    });

    test('header shows ERDDAP Connector title', async ({ prismPage: page }) => {
        const title = await page.evaluate(() => {
            return APP.erddapPanel.headerElement.textContent.trim();
        });
        expect(title).toContain('ERDDAP Connector');
    });
});
