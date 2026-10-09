/**
 * F16f regression, K09: SOS station layers (hover priority 15) are asked
 * before vector-features layers (16), whatever order the layers were made
 * in; the layers of one priority answer together.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';
import { OGC_DATASETS, routeOgc } from '../helpers/ogc-fixtures.mjs';

const LINE = {
    name: 'Hovered lines',
    dataSpec: 'vector-features',
    localData: {
        geomType: 'LineString',
        features: [
            {
                type: 'Feature',
                properties: {},
                geometry: {
                    type: 'LineString',
                    coordinates: [
                        [5, 42],
                        [8, 44],
                    ],
                },
            },
        ],
    },
};

test('SOS layers are asked before vector features, whatever their order', async ({ prismPage: page }) => {
    await routeOgc(page);
    const groups = await page.evaluate(
        async ({ line, sos }) => {
            const { Dataset } = await import('./src/project/Dataset.js');
            // Vector features first, the stations after them
            for (const options of [line, sos, { ...line, name: 'More hovered lines' }]) {
                const ds = new Dataset(structuredClone(options));
                APP.layers.create(ds);
                projectManager.addDataset(ds);
            }
            const spec = (source) => projectManager.getDataset(source.id.replace('layer:', ''))?.dataSpec ?? source.id;
            return APP.tooltipDispatcher._sourceGroups().map((group) => [...new Set(group.map(spec))]);
        },
        { line: LINE, sos: OGC_DATASETS.sos.a }
    );
    const at = (spec) => groups.findIndex((group) => group.includes(spec));
    expect(at('sos')).toBeGreaterThanOrEqual(0);
    expect(at('vector-features')).toBeGreaterThan(at('sos'));
    // Every vector-features layer in one group
    expect(groups.filter((group) => group.includes('vector-features'))).toHaveLength(1);
    // No provider is registered by name any more
    expect(await page.evaluate(() => APP.tooltipDispatcher._providers.length)).toBe(0);
});
