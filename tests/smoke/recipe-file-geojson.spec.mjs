/**
 * F08 regression: after New Project (GeoTectonic renderer disposed, no
 * viewport), a file.geojson recipe step still loads its layer. RecipeRunner
 * used THREE without importing it, so the step failed and was skipped.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

test('file.geojson step loads its layer after New Project', async ({ prismPage: page }) => {
    const r = await page.evaluate(async () => {
        const { runExample } = await import('./src/ui/examples/RecipeRunner.js');
        projectManager.newProject();
        const fc = {
            type: 'FeatureCollection',
            features: [
                { type: 'Feature', geometry: { type: 'Point', coordinates: [25, 35, -10] }, properties: { mag: 4.1 } },
                { type: 'Feature', geometry: { type: 'Point', coordinates: [26, 36, -20] }, properties: { mag: 5.2 } },
            ],
        };
        const step = {
            step: 'file.geojson',
            name: 'F08 quakes',
            layerName: 'F08 quakes',
            assetKey: 'assets/f08.geojson',
            _assetData: new TextEncoder().encode(JSON.stringify(fc)),
        };
        await runExample(APP, { recipes: [step] });
        const ds = [...projectManager.datasets.values()].find((d) => d.name === 'F08 quakes');
        return APP.layers.get(ds?.id)?.renderer?.layers.get('F08 quakes')?.data?.features?.length ?? 0;
    });
    expect(r).toBe(2);
});
