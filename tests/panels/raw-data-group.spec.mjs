/**
 * F07 regression: the Raw Data table follows group selection. A group of
 * one layer shows that layer's rows; a group of several layers asks the
 * user to pick one (previously the table kept the previous selection's
 * rows because the group event was never received).
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

test('Raw Data table follows group selection', async ({ prismPage: page }) => {
    const r = await page.evaluate(() => {
        const panel = APP.rawDataPanel;
        const read = () => ({
            title: panel._titleEl.textContent,
            rows: panel._rows.length,
            text: panel._rowsContainer.textContent,
        });
        panel.show();
        projectManager.setActiveDataset(projectManager.gebcoDatasetId);
        const dem = read();
        projectManager.setActiveGroup('F07 pair', [
            projectManager.trackingDatasetId,
            projectManager.coastlineDatasetId,
        ]);
        const pair = read();
        projectManager.setActiveGroup('F07 single', [projectManager.trackingDatasetId]);
        const single = read();
        panel.hide();
        return { dem, pair, single };
    });
    expect(r.dem.title).toBe('Raw Data — GEBCO_2024');
    expect(r.pair.title).toBe('Raw Data');
    expect(r.pair.rows).toBe(0);
    expect(r.pair.text).toContain('Select one layer of this group to see its values');
    expect(r.single.title).toBe('Raw Data — Yelkouan Tracking');
    expect(r.single.rows).toBeGreaterThan(0);
});
