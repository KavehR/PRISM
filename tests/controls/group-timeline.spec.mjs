/**
 * F03 regression: selecting a group of several non-TS timeline datasets
 * (e.g. CIESM C2) syncs their timelines instead of throwing in
 * DatasetEventRouter.syncTimelineForGroup.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

test('multi-child non-TS timeline group shows its synced layers', async ({ prismPage: page }) => {
    const errorsBefore = page._prismConsoleErrors.length;
    const title = await page.evaluate(async () => {
        const { Dataset, DataSpec } = await import('./src/project/Dataset.js');
        const ids = [];
        for (const name of ['F03 A', 'F03 B']) {
            const ds = new Dataset({
                name,
                dataSpec: DataSpec.VOLUMETRIC_3D,
                dataMetadata: {
                    group: 'F03 Group',
                    timeRange: { min: Date.UTC(2024, 5, 1), max: Date.UTC(2024, 5, 7) },
                },
            });
            projectManager.addDataset(ds);
            ids.push(ds.id);
        }
        projectManager.setActiveGroup('F03 Group', ids);
        return APP.timelinePanel._headerTitle.textContent;
    });
    expect(title).toBe('Timeline: F03 Group — 2 layers synced');
    expect(page._prismConsoleErrors.slice(errorsBefore)).toEqual([]);
});
