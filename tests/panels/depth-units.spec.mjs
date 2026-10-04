/**
 * F16a regression: volume depth ranges are shown as positive-down depths in
 * the right unit (bounds.depth holds signed altitude metres; UU-P07 used to
 * read "-5000 to -2815000 km").
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

test('depth ranges use one formatter with the right unit', async ({ prismPage: page }) => {
    const r = await page.evaluate(async () => {
        const { formatDepthRange } = await import('./src/utils/altitude.js');
        const volId = projectManager.volumeDatasetId;
        projectManager.setActiveDataset(volId);
        await new Promise((res) => setTimeout(res, 300));
        return {
            deep: formatDepthRange(-5000, -2815000),
            shallow: formatDepthRange(0, -200),
            outliner: APP.outlinerPanel.fancytree.getNodeByKey(`${volId}_meta_Depth`)?.title,
            dataInfo: APP._dataInfoFolder.contentElement.textContent,
        };
    });
    expect(r.deep).toBe('5 to 2815 km');
    expect(r.shallow).toBe('0 to 200 m');
    expect(r.outliner).toBe('Depth: 5 to 2815 km');
    expect(r.dataInfo).toContain('Depth: 5 to 2815 km');
});
