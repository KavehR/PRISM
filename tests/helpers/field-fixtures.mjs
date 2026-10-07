/**
 * 2-D field test data (Node side): grids in the areas of ogc-fixtures.mjs —
 * a: a PRISM grid file pair (.json + .bin) the layer fetches (routeFields),
 * b: a local import, its values in memory.
 */
import { AREA } from './ogc-fixtures.mjs';

const N_LON = 24;
const N_LAT = 16;

function gridMeta(k) {
    const [west, east] = AREA[k].lon;
    const [south, north] = AREA[k].lat;
    return { grid: { nLon: N_LON, nLat: N_LAT }, bounds: { west, east, south, north }, noDataValue: -9999 };
}

/** Values rising east and north; one no-data cell. */
function gridValues(k) {
    const d = new Float32Array(N_LON * N_LAT);
    for (let y = 0; y < N_LAT; y++) {
        for (let x = 0; x < N_LON; x++) d[y * N_LON + x] = k === 'a' ? 5 + x * 2 + y : -40 + x * 3 + y * 2;
    }
    d[0] = -9999;
    return d;
}

const FILES = {
    'a.json': JSON.stringify(gridMeta('a')),
    'a.bin': Buffer.from(gridValues('a').buffer),
};

/** Serve the grid files under field-fixtures/ (resolved from the data root). */
export async function routeFields(page) {
    await page.route('**/field-fixtures/**', (route) => {
        const name = new URL(route.request().url()).pathname.split('/').pop();
        if (!FILES[name]) return route.fulfill({ status: 404, body: '' });
        return route.fulfill({
            body: FILES[name],
            headers: { 'Content-Type': name.endsWith('.json') ? 'application/json' : 'application/octet-stream' },
        });
    });
}

const shown = (opacity) => ({ visible: true, projection: 'planar', opacity });

/** Dataset options: a and b, in AREA.a and AREA.b. */
export const FIELD_DATASETS = {
    '2d-field': {
        a: {
            name: 'Field a',
            dataSpec: '2d-field',
            dataSource: { type: 'grid-files', files: ['field-fixtures/a.json'] },
            fieldMetadata: { relief: 'depth' },
            visualization: shown(1),
        },
        b: {
            name: 'Field b',
            dataSpec: '2d-field',
            dataSource: { type: 'file', format: 'grid', files: ['b.json', 'b.bin'] },
            fieldMetadata: { relief: 'height' },
            visualization: shown(0.9),
            localData: { tiles: [{ meta: gridMeta('b'), data: gridValues('b') }] },
        },
    },
};
