/**
 * 2-D field test data (Node side): a local import in AREA.b of
 * ogc-fixtures.mjs, its values in memory (the WCS coverage of
 * ogc-fixtures.mjs is the other 2-D field sample).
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
function gridValues() {
    const d = new Float32Array(N_LON * N_LAT);
    for (let y = 0; y < N_LAT; y++) {
        for (let x = 0; x < N_LON; x++) d[y * N_LON + x] = -40 + x * 3 + y * 2;
    }
    d[0] = -9999;
    return d;
}

/** Dataset options of a local grid import in AREA.b. */
export const LOCAL_FIELD = {
    name: 'Field b',
    dataSpec: '2d-field',
    dataSource: { type: 'file', format: 'grid', files: ['b.json', 'b.bin'] },
    fieldMetadata: { relief: 'height' },
    visualization: { visible: true, projection: 'planar', opacity: 0.9 },
    localData: { tiles: [{ meta: gridMeta('b'), data: gridValues() }] },
};
