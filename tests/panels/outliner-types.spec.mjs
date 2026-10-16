/**
 * D1: Outliner icons render from the type registrations (Fancytree custom
 * icons), for dataset nodes and for the child nodes a type builds.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

/** In the page: whether a Tropical Signals station has loaded. */
const STATION_LOADED = () => projectManager.getAllDatasets().some((d) => d.dataSpec === 'ts-water-column');

test('dataset and child-node icons render from the registrations', async ({ prismPage: page }) => {
    await page.waitForFunction(STATION_LOADED, null, { timeout: 60000 });
    const icons = await page.evaluate(async () => {
        const tree = APP.outlinerPanel.fancytree;
        const pm = projectManager;
        const tsId = pm.getAllDatasets().find((d) => d.dataSpec === 'ts-water-column').id;
        const ts = pm.getDataset(tsId);
        const period = Object.keys(ts.tsMetadata.hierarchy)[0];
        const keys = {
            dem: bundledId('gebco'),
            volume: bundledId('uup07'),
            tracking: bundledId('yelkouan'),
            ts: tsId,
            tsPeriod: `${tsId}_ts_period_${period}`,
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

test('clicks: dataset node selects it, TS period shows on the timeline, a track row selects its track', async ({
    prismPage: page,
}) => {
    await page.waitForFunction(STATION_LOADED, null, { timeout: 60000 });
    const r = await page.evaluate(async () => {
        const tree = APP.outlinerPanel.fancytree;
        const pm = projectManager;
        const tsId = pm.getAllDatasets().find((d) => d.dataSpec === 'ts-water-column').id;
        const click = async (key) => {
            const node = tree.getNodeByKey(key);
            await node.makeVisible({ noAnimation: true, noEvents: true });
            node.setActive(false);
            node.setActive(true);
        };
        pm.setActiveDataset(bundledId('gebco'));
        await click(bundledId('uup07'));
        const afterDataset = pm.activeDatasetId === bundledId('uup07');
        const [code, period] = Object.entries(pm.getDataset(tsId).tsMetadata.hierarchy)[1];
        await click(`${tsId}_ts_period_${code}`);
        const timeline = { ...APP.timelinePanel.timeRange };
        const country = Object.keys(pm.getDataset(bundledId('yelkouan')).trackingMetadata.hierarchy)[0];
        await click(`${bundledId('yelkouan')}_country_${country}`);
        return {
            afterDataset,
            timeline,
            period: { min: period.firstEpoch * 1000, max: period.lastEpoch * 1000 },
            track: pm.activeDatasetId === bundledId('yelkouan'),
        };
    });
    expect(r.afterDataset).toBe(true);
    // The timeline narrows to the clicked period
    expect(r.timeline).toEqual(r.period);
    // A child row of a type without its own click (a track's country) selects its dataset
    expect(r.track).toBe(true);
});
