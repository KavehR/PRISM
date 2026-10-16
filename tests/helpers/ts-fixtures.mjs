/**
 * Tropical Signals test data (Node side), served by a fake host
 * (routeStations): stations a and b in AREA.a of ogc-fixtures.mjs, close
 * enough for one zoomed frame camera to see both columns (a column is 0.008
 * scene units wide), and c with a winter and a summer period; every period
 * holds two frames a day apart over four depths. Conformance draws them at
 * the app's default exaggeration: at 1× a 20 m column is too thin for its
 * ray march seen from the harness camera. Station d lists its periods out
 * of date order.
 */
import { BOX } from './ogc-fixtures.mjs';

export const TS_HOST = 'https://ts.test/';

const DEPTHS = [5, 10, 15, 20];
const DAY = 86400; // s
const JAN = Date.UTC(2024, 0, 1) / 1000; // epoch s
const JUL = Date.UTC(2024, 6, 1) / 1000;
const JUN = Date.UTC(2024, 5, 1) / 1000;

/** Place and periods [code, label, start (epoch s), value shift] of each station. */
const STATIONS = {
    a: { name: 'Station a', lon: 10, lat: 43, periods: [['P1', 'Jul 2024', JUL, 0]] },
    b: { name: 'Station b', lon: 10.2, lat: 43, periods: [['P1', 'Jul 2024', JUL, 0.1]] },
    c: {
        name: 'Station c',
        lon: 11,
        lat: 44,
        periods: [
            ['P1', 'Jan 2024', JAN, 0.03],
            ['P2', 'Jun 2024', JUN, 0.06],
        ],
    },
    // Its file lists its periods out of order (like Ayvalik's)
    d: {
        name: 'Station d',
        lon: 12,
        lat: 44,
        periods: [
            ['P1', 'Jan 2024', JAN, 0.02],
            ['P3', 'Jul 2024', JUL, 0.04],
            ['P2', 'Jun 2024', JUN, 0.03],
        ],
    },
};

/** The station file of station k. */
export function stationFile(k) {
    const { name, lon, lat, periods } = STATIONS[k];
    return {
        station: { name, location: `Test ${k}`, lat, lon, seafloorDepth: 20 },
        depths: DEPTHS,
        numDepths: DEPTHS.length,
        periods: periods.map(([periodCode, label, t0], i) => ({
            periodCode,
            label,
            binFile: `${k}_p${i + 1}.bin`,
            frameCount: 2,
            firstEpoch: t0,
            lastEpoch: t0 + DAY,
        })),
        temperature: { min: 15, max: 25, unit: '°C', normMin: 14, normMax: 26 },
    };
}

/** Period i of station k: two frames × four depths (0..1), warmer at the surface. */
export function periodValues(k, i = 0) {
    const shift = STATIONS[k].periods[i][3];
    return Float32Array.from([0.9, 0.7, 0.5, 0.3, 0.8, 0.6, 0.4, 0.2].map((v) => v - shift));
}

/** Serve the station files and their period files. */
export async function routeStations(page) {
    await page.route(`${TS_HOST}**`, (route) => {
        const file = new URL(route.request().url()).pathname.slice(1);
        const k = file[0];
        const period = file.match(/^[a-z]_p(\d+)\.bin$/);
        const cors = { 'Access-Control-Allow-Origin': '*' };
        if (STATIONS[k] && file === `${k}_wc.json`) {
            return route.fulfill({
                body: JSON.stringify(stationFile(k)),
                headers: { ...cors, 'Content-Type': 'application/json' },
            });
        }
        if (STATIONS[k] && period && STATIONS[k].periods[period[1] - 1]) {
            return route.fulfill({
                body: Buffer.from(periodValues(k, period[1] - 1).buffer),
                headers: { ...cors, 'Content-Type': 'application/octet-stream' },
            });
        }
        return route.fulfill({ status: 404, body: '' });
    });
}

const options = (k) => {
    const file = stationFile(k);
    const first = file.periods[0].firstEpoch;
    const last = file.periods[file.periods.length - 1].lastEpoch;
    return {
        name: STATIONS[k].name,
        dataSpec: 'ts-water-column',
        dataSource: { type: 'ts-station', jsonFile: `${k}_wc.json`, basePath: TS_HOST },
        dataMetadata: { valueRange: { min: 14, max: 26 }, unit: '°C' },
        visualization: { visible: true, projection: 'planar', renderMode: 'nearest', opacity: 1 },
        tsMetadata: { station: file.station, depths: DEPTHS, timeRange: { min: first * 1000, max: last * 1000 } },
    };
};

/** Top-down frame camera over columns a and b, in the view of BOX (getSubRectDims rule). */
function frameOverStations() {
    const [lonMin, lonMax, latMin, latMax] = BOX;
    const ar = (lonMax - lonMin) / (latMax - latMin);
    const scaleX = ar > 1 ? 2 : 2 * ar;
    const scaleZ = ar > 1 ? 2 / ar : 2;
    const x = (lon) => ((lon - lonMin) / (lonMax - lonMin) - 0.5) * scaleX;
    const z = (lat) => ((latMax - lat) / (latMax - latMin) - 0.5) * scaleZ;
    const { a, b } = STATIONS;
    return { x: (x(a.lon) + x(b.lon)) / 2, z: (z(a.lat) + z(b.lat)) / 2, extent: 0.03 };
}

export const TS_DATASETS = {
    'ts-water-column': {
        a: options('a'),
        b: options('b'),
        frame: frameOverStations(),
        exaggeration: { surface: 103, depth: 250 },
    },
};
