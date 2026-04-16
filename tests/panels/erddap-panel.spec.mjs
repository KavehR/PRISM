/**
 * Test: Remote Data Stream Panel UI (formerly ERDDAP Connector).
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

test.describe('Remote Data Stream Panel', () => {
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
            const panel = APP.erddapPanel; // backward compat alias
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
        expect(info.dockWidth).toBe(370);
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

    test('panel contains cascading dropdowns', async ({ prismPage: page }) => {
        await page.evaluate(() => APP.erddapPanel.show());

        const dropdowns = await page.evaluate(() => {
            const panel = document.getElementById('erddap-connector-panel');
            const selects = panel.querySelectorAll('select');
            return {
                count: selects.length,
                // First dropdown is Protocol with multiple options
                firstOptions: selects[0] ? selects[0].options.length : 0,
                // Has a text input (custom URL)
                hasInput: panel.querySelector('input[type="text"]') !== null,
            };
        });
        expect(dropdowns.count).toBeGreaterThanOrEqual(4); // protocol, server, dataset, parameter
        expect(dropdowns.firstOptions).toBeGreaterThan(1); // "Choose protocol..." + protocols
        expect(dropdowns.hasInput).toBe(true);

        await page.evaluate(() => APP.erddapPanel.hide());
    });

    test('panel contains Connect and Import buttons', async ({ prismPage: page }) => {
        await page.evaluate(() => APP.erddapPanel.show());

        const buttons = await page.evaluate(() => {
            const panel = document.getElementById('erddap-connector-panel');
            return Array.from(panel.querySelectorAll('button')).map((b) => b.textContent.trim());
        });
        expect(buttons).toContain('Connect');
        expect(buttons).toContain('Import Dataset');

        await page.evaluate(() => APP.erddapPanel.hide());
    });

    test('header shows Remote Data Stream title', async ({ prismPage: page }) => {
        const title = await page.evaluate(() => {
            return APP.erddapPanel.headerElement.textContent.trim();
        });
        expect(title).toContain('Remote Data Stream');
    });
});
