/**
 * F17 regression: GeoTectonic point layers that are not seismicity (drill
 * sites, imported point shapefiles / GeoPackages) compile with the planar
 * viewport clipping planes. The vertex shader named its view position `mv`
 * while three.js's clipping chunk needs `mvPosition`, so it never compiled.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

test('non-seismicity point layers compile with viewport clipping', async ({ prismPage: page }) => {
    const r = await page.evaluate(async () => {
        const { runExample } = await import('./src/ui/examples/RecipeRunner.js');
        const fc = {
            type: 'FeatureCollection',
            features: [
                { type: 'Feature', geometry: { type: 'Point', coordinates: [5, 40] }, properties: { site: 'A' } },
                { type: 'Feature', geometry: { type: 'Point', coordinates: [15, 38] }, properties: { site: 'B' } },
            ],
        };
        const name = 'F17 drill sites';
        await runExample(APP, {
            recipes: [
                {
                    step: 'file.geojson',
                    name,
                    layerName: name,
                    assetKey: 'assets/f17.geojson',
                    _assetData: new TextEncoder().encode(JSON.stringify(fc)),
                },
            ],
        });
        const ds = [...projectManager.datasets.values()].find((d) => d.name === name);
        const layer = APP.layers.get(ds.id).renderer.layers.get(name);
        APP.renderer.render(APP.scene, APP.camera);
        return {
            seismicity: !!layer?.style?.seismicity,
            clipPlanes: layer?.meshPoints?.material?.clippingPlanes?.length ?? 0,
            broken: APP.renderer.info.programs.filter((p) => p.diagnostics?.runnable === false).length,
        };
    });
    expect(r.seismicity).toBe(false);
    expect(r.clipPlanes).toBe(4);
    expect(r.broken).toBe(0);
});
