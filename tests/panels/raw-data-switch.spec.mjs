/**
 * Raw Data follows the selection: the table fills once the selected layer's
 * data lands (no close and reopen), its "select one layer" message shows
 * from the top of a table scrolled far down, and a bird row of the Outliner
 * selects its track.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';
import { startupOver } from '../helpers/app-helpers.mjs';

test.setTimeout(180000);

// Each test selects, then checks later: start-up's own selection made first
test.beforeEach(async ({ prismPage }) => startupOver(prismPage));

test('the table fills once the selected DEM’s tiles land', async ({ prismPage: page }) => {
    const initial = await page.evaluate(() => {
        const vgg = projectManager.getDataset(bundledId('vgg'));
        vgg.setVisible(true);
        APP.rawDataPanel.show();
        projectManager.setActiveDataset(vgg.id);
        return APP.rawDataPanel._rows.length;
    });
    await page.waitForFunction(() => APP.rawDataPanel._rows.length > 0, null, { timeout: 120000, polling: 500 });
    const filled = await page.evaluate(() => ({
        rows: APP.rawDataPanel._rows.length,
        title: APP.rawDataPanel._titleEl.textContent,
    }));
    console.log(`  rows at selection: ${initial}, then ${filled.rows}`);
    expect(filled.title).toContain('SWOT - VGGA 2025');
});

test('the "select one layer" message shows from the top of a scrolled table', async ({ prismPage: page }) => {
    await page.evaluate(() => {
        APP.rawDataPanel.show();
        projectManager.setActiveDataset(bundledId('uup07'));
    });
    await page.waitForFunction(() => APP.rawDataPanel._rows.length > 1000, null, { timeout: 120000, polling: 500 });
    const r = await page.evaluate(async () => {
        const p = APP.rawDataPanel;
        p._scrollContainer.scrollTop = 500 * p._rowHeight;
        p._onScroll();
        // A group of two layers: no single table to show
        projectManager.setActiveGroup('test pair', [bundledId('uup07'), bundledId('gebco')]);
        await new Promise((resolve) => setTimeout(resolve, 300));
        const box = p._scrollContainer.getBoundingClientRect();
        const msg = p._rowsContainer.firstElementChild?.getBoundingClientRect();
        return {
            text: p._rowsContainer.textContent,
            inView: !!msg && msg.top >= box.top - 1 && msg.bottom <= box.bottom + 1,
        };
    });
    expect(r.text).toContain('Select one layer of this group');
    expect(r.inView).toBe(true);
});

test('a bird row of the Outliner selects its track', async ({ prismPage: page }) => {
    const r = await page.evaluate(() => {
        projectManager.setActiveDataset(bundledId('gebco'));
        const tree = APP.outlinerPanel.fancytree;
        const bird = tree.findFirst((n) => n.data?.isIndividual && n.data.datasetId === bundledId('yelkouan'));
        bird?.setActive();
        return { found: !!bird, active: projectManager.activeDatasetId === bundledId('yelkouan') };
    });
    expect(r).toEqual({ found: true, active: true });
});
