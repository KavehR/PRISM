/**
 * H15: without data/servers.json the Remote Data panel lists no server; its
 * server menu still offers Custom URL.
 * SF2: a REST endpoint names the style its answers take.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

test('without data/servers.json the server menu offers only Custom URL', async ({ prismPage: page }) => {
    await page.route('**/data/servers.json', (route) => route.fulfill({ status: 404, body: '' }));
    const options = await page.evaluate(async () => {
        const panel = APP.remoteDataPanel;
        panel.show();
        panel._protocolSection.select.value = 'wms';
        await panel._onProtocolChanged();
        const values = [...panel._serverSection.select.options].map((o) => o.value);
        panel.hide();
        return values;
    });
    expect(options).toEqual(['', '__custom__']);
});

test('quakes fetched from the USGS REST endpoint take the earthquake style', async ({ prismPage: page }) => {
    await page.route('https://earthquake.usgs.gov/fdsnws/event/1/query**', (route) =>
        route.fulfill({
            headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
            body: JSON.stringify({
                type: 'FeatureCollection',
                features: [
                    [20, 38, 10, 5, 1000],
                    [22, 39, 60, 7, 2000],
                ].map(([lon, lat, depth, mag, time], i) => ({
                    type: 'Feature',
                    id: `q${i}`,
                    geometry: { type: 'Point', coordinates: [lon, lat, depth] },
                    properties: { mag, time },
                })),
            }),
        })
    );
    const r = await page.evaluate(async () => {
        const panel = APP.remoteDataPanel;
        panel.show();
        panel._protocolSection.select.value = 'rest';
        await panel._onProtocolChanged();
        const usgs = [...panel._serverSection.select.options].find((o) => o.textContent.startsWith('USGS'));
        panel._serverSection.select.value = usgs.value;
        await panel._onServerChanged();
        panel._datasetSection.select.value = 'query';
        await panel._onDatasetChanged();
        panel._paramSection.select.value = 'surface-m5';
        panel._onParameterChanged();
        await panel._importRestDataset();
        panel.hide();
        const ds = projectManager.getAllDatasets().find((d) => d.name.startsWith('REST:'));
        const layer = APP.layers.get(ds.id);
        await layer.ready;
        const quakes = [...layer.renderer.layers.values()][0];
        const attributes = quakes.meshPoints.geometry.attributes;
        return {
            style: ds.dataMetadata.geoTectonicLayer,
            seismicity: !!quakes.style?.seismicity,
            magnitudeColours: !!attributes.color,
            dateReveal: !!attributes.timeNorm,
        };
    });
    expect(r).toEqual({ style: 'USGS_Global_Earthquakes', seismicity: true, magnitudeColours: true, dateReveal: true });
});
