/**
 * Windows → Gradient Editor opens the selected layer's own ramp: closed and
 * reopened from the menu with GEBCO selected, it shows GEBCO's ramp (not
 * the last volume's, which an edit would then have overwritten).
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';
import { activateDataset } from '../helpers/app-helpers.mjs';

test('Windows → Gradient Editor reopens on the selected layer’s ramp', async ({ prismPage: page }) => {
    await activateDataset(page, 'uup07');
    await page.waitForTimeout(300);
    await activateDataset(page, 'gebco');
    await page.waitForTimeout(500);
    const editor = () =>
        page.evaluate(() => ({
            visible: !!APP._gradientEditorVisible,
            mode: APP.activeGradientMode,
            title: (
                document.getElementById('gradient-editor-title-text') ||
                document.getElementById('gradient-editor-title')
            )?.textContent,
        }));
    const selected = await editor();
    const menu = () => page.evaluate(() => document.querySelector('[data-action="window:gradient"]').click());
    await menu(); // close
    const closed = await editor();
    await menu(); // reopen
    const reopened = await editor();
    expect(selected.visible).toBe(true);
    expect(selected.mode).toBe('dem');
    expect(closed.visible).toBe(false);
    expect(reopened).toEqual(selected);
});
