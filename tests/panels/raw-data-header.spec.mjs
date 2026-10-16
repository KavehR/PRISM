/**
 * The Raw Data column names stay over their columns when the table scrolls
 * sideways, and after the panel is resized.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

test.setTimeout(180000);

test('the column names scroll sideways with the values', async ({ prismPage: page }) => {
    await page.evaluate(() => {
        APP.rawDataPanel.show();
        projectManager.setActiveDataset(bundledId('uup07'));
    });
    await page.waitForFunction(() => APP.rawDataPanel._rows.length > 0, null, { timeout: 120000, polling: 500 });
    const offsets = () =>
        page.evaluate(async () => {
            const p = APP.rawDataPanel;
            await new Promise((resolve) => setTimeout(resolve, 200));
            const heads = [...p._colHeaderRow.children].map((c) => c.getBoundingClientRect().left);
            const cells = [...p._rowsContainer.children[0].children].map((c) => c.getBoundingClientRect().left);
            return { scrolled: p._scrollContainer.scrollLeft, gaps: heads.map((x, k) => Math.round(x - cells[k])) };
        });
    // Narrow: the five columns no longer fit, the table scrolls sideways
    await page.evaluate(() => {
        const p = APP.rawDataPanel;
        p.panel.style.width = '400px';
        p._renderVisibleRows();
        p._scrollContainer.scrollLeft = 150;
    });
    const narrow = await offsets();
    // Wider again: the columns take the new width
    await page.evaluate(() => {
        const p = APP.rawDataPanel;
        p.panel.style.width = '560px';
        p._renderVisibleRows();
        p._scrollContainer.scrollLeft = 40;
    });
    const wider = await offsets();
    expect(narrow.scrolled).toBeGreaterThan(0);
    expect(narrow.gaps.every((g) => Math.abs(g) <= 1)).toBe(true);
    expect(wider.gaps.every((g) => Math.abs(g) <= 1)).toBe(true);
});
