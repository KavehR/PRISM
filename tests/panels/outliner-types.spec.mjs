/**
 * D1: Outliner icons render from the type registrations (Fancytree custom
 * icons), for dataset nodes and for the child nodes a type builds.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

test('dataset and child-node icons render from the registrations', async ({ prismPage: page }) => {
    await page.waitForFunction(() => !!window.APP?.tsDatasetId, null, { timeout: 60000 });
    const icons = await page.evaluate(async () => {
        const tree = APP.outlinerPanel.fancytree;
        const pm = projectManager;
        const ts = pm.getDataset(APP.tsDatasetId);
        const period = Object.keys(ts.tsMetadata.hierarchy)[0];
        const keys = {
            dem: pm.gebcoDatasetId,
            volume: pm.volumeDatasetId,
            tracking: pm.trackingDatasetId,
            ts: APP.tsDatasetId,
            tsPeriod: `${APP.tsDatasetId}_ts_period_${period}`,
        };
        for (const key of Object.values(keys)) {
            await tree.getNodeByKey(key)?.makeVisible({ noAnimation: true, noEvents: true });
        }
        await new Promise((r) => setTimeout(r, 300));
        const out = {};
        for (const [name, key] of Object.entries(keys)) {
            const el = tree.getNodeByKey(key)?.span?.querySelector('.fancytree-custom-icon');
            out[name] = el?.isConnected ? [el.textContent, getComputedStyle(el.firstElementChild).color] : null;
        }
        return out;
    });
    expect(icons).toEqual({
        dem: ['☰', 'rgb(0, 212, 255)'],
        volume: ['▦', 'rgb(129, 212, 250)'],
        tracking: ['✈', 'rgb(255, 159, 67)'],
        ts: ['▥', 'rgb(255, 112, 67)'],
        tsPeriod: ['\u{1F4C5}', 'rgb(255, 112, 67)'],
    });
});
