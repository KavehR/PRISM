/**
 * Layers whose files are lost among many requests (a big project
 * reopened): stations read their files a few at a time, and a station or a
 * vector-features layer whose files could not be read reads them again
 * when its eye is turned on.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { TS_HOST, routeStations, stationFile } from '../helpers/ts-fixtures.mjs';

test.setTimeout(180000);

/** A point shapefile (.shp + .dbf, one numeric Id field), WGS 84. */
function pointShapefile(points) {
    const n = points.length;
    const shp = Buffer.alloc(100 + n * 28);
    shp.writeInt32BE(9994, 0);
    shp.writeInt32BE((100 + n * 28) / 2, 24);
    shp.writeInt32LE(1000, 28);
    shp.writeInt32LE(1, 32);
    points.forEach(([x, y], i) => {
        const o = 100 + i * 28;
        shp.writeInt32BE(i + 1, o);
        shp.writeInt32BE(10, o + 4);
        shp.writeInt32LE(1, o + 8);
        shp.writeDoubleLE(x, o + 12);
        shp.writeDoubleLE(y, o + 20);
    });
    const width = 8;
    const headLen = 32 + 32 + 1;
    const recLen = 1 + width;
    const dbf = Buffer.alloc(headLen + n * recLen + 1);
    dbf[0] = 3;
    dbf.writeUInt32LE(n, 4);
    dbf.writeUInt16LE(headLen, 8);
    dbf.writeUInt16LE(recLen, 10);
    dbf.write('Id', 32, 'ascii');
    dbf[32 + 11] = 'N'.charCodeAt(0);
    dbf[32 + 16] = width;
    points.forEach((_, i) => {
        const o = headLen + i * recLen;
        dbf[o] = 0x20;
        dbf.write(String(i).padStart(width, ' '), o + 1, 'ascii');
    });
    dbf[headLen - 1] = 0x0d;
    dbf[dbf.length - 1] = 0x1a;
    return { shp, dbf };
}

const WGS84 =
    'GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]],' +
    'PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]';

test.beforeEach(async ({ page }) => {
    await routeStations(page);
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof APP !== 'undefined' && APP.datasetEventRouter != null, null, {
        timeout: 60000,
    });
});

test('a hundred stations read their files a few at a time', async ({ page }) => {
    // Slow answers, so requests started together overlap
    await page.route(`${TS_HOST}c_*`, async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 200));
        await route.fallback();
    });
    const r = await page.evaluate(
        async ({ host, file }) => {
            const { Dataset } = await import('./src/project/Dataset.js');
            const { stationDataset } = await import('./src/modules/tropical-signals/stations.js');
            // The station requests under way at once
            const realFetch = window.fetch;
            let inFlight = 0;
            let peak = 0;
            window.fetch = async (input, init) => {
                const mine = String(input?.url ?? input).startsWith(host);
                if (mine) peak = Math.max(peak, ++inFlight);
                try {
                    return await realFetch(input, init);
                } finally {
                    if (mine) inFlight--;
                }
            };
            const layers = Array.from({ length: 100 }, () =>
                APP.layers.create(new Dataset(stationDataset(file, 'c_wc.json', { basePath: host })))
            );
            const ready = await Promise.all(layers.map((l) => l.ready));
            window.fetch = realFetch;
            for (const l of layers) APP.layers.remove(l.dataset.id);
            return { all: ready.every(Boolean), peak };
        },
        { host: TS_HOST, file: stationFile('c') }
    );
    expect(r.all).toBe(true);
    // 24 stations at a time, each its file then its two periods
    expect(r.peak).toBeLessThanOrEqual(48);
});

test('a station whose files could not be read reads them again when shown', async ({ page }) => {
    let lost = false;
    await page.route(`${TS_HOST}a_wc.json`, (route) => {
        if (lost) return route.fallback();
        lost = true;
        return route.abort('failed');
    });
    const r = await page.evaluate(
        async ({ host, file }) => {
            const { Dataset } = await import('./src/project/Dataset.js');
            const { stationDataset } = await import('./src/modules/tropical-signals/stations.js');
            const layer = APP.layers.create(new Dataset(stationDataset(file, 'a_wc.json', { basePath: host })));
            const first = await layer.ready;
            layer.setVisible(false);
            layer.setVisible(true);
            const again = await layer.ready;
            const drawn = !!layer.mesh;
            APP.layers.remove(layer.dataset.id);
            return { first, again, drawn };
        },
        { host: TS_HOST, file: stationFile('a') }
    );
    expect(r).toEqual({ first: false, again: true, drawn: true });
});

test('a vector-features layer whose files could not be read reads them again when shown', async ({ page }) => {
    const { shp, dbf } = pointShapefile([
        [10, 43],
        [11, 44],
    ]);
    let lost = false;
    await page.route('**/retry-test/points.*', (route) => {
        const url = route.request().url();
        if (url.endsWith('.shp') && !lost) {
            lost = true;
            return route.abort('failed');
        }
        if (url.endsWith('.shp')) return route.fulfill({ body: shp, contentType: 'application/octet-stream' });
        if (url.endsWith('.dbf')) return route.fulfill({ body: dbf, contentType: 'application/octet-stream' });
        return route.fulfill({ body: WGS84, contentType: 'text/plain' });
    });
    const r = await page.evaluate(async () => {
        const { Dataset } = await import('./src/project/Dataset.js');
        const ds = new Dataset({
            name: 'Retried points',
            dataSpec: 'vector-features',
            dataSource: { type: 'local', path: 'retry-test/points.shp' },
            visualization: { visible: true, projection: 'planar' },
        });
        const layer = APP.layers.create(ds);
        const first = await layer.ready;
        layer.setVisible(false);
        layer.setVisible(true);
        const again = await layer.ready;
        const features = layer.renderer?.layers.values().next().value?.data?.features?.length ?? 0;
        APP.layers.remove(ds.id);
        return { first, again, features };
    });
    expect(r).toEqual({ first: false, again: true, features: 2 });
});
