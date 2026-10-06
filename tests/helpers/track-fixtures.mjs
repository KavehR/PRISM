/**
 * Tracks test data (Node side): two small trajectory tables in the areas of
 * ogc-fixtures.mjs. Dataset a reads its CSV from a fake server
 * (routeTracks), dataset b holds its table as a local import does.
 */
import { AREA } from './ogc-fixtures.mjs';

export const TRACKS = 'https://tracks.test';

const HEADER = 'dataset,device_id,UTC_datetime,Latitude,Longitude,Altitude_m,speed_km_h,direction_deg';

/** Two individuals crossing the area, three hourly fixes each. */
export function trackCsv(k) {
    const [w, e] = AREA[k].lon;
    const [s, n] = AREA[k].lat;
    const at = (fx, fy) => [s + (n - s) * fy, w + (e - w) * fx].map((v) => v.toFixed(3)).join(',');
    const rows = [
        ['A', [0.1, 0.2], [0.5, 0.5], [0.9, 0.8]],
        ['B', [0.2, 0.8], [0.5, 0.3], [0.8, 0.2]],
    ].flatMap(([id, ...fixes]) =>
        fixes.map(([fx, fy], h) => `Area-${k},${id},2025-01-01T0${h}:00:00Z,${at(fx, fy)},3,10,90`)
    );
    return [HEADER, ...rows].join('\n') + '\n';
}

/** Serve dataset a's CSV. */
export async function routeTracks(page) {
    await page.route(`${TRACKS}/**`, (route) =>
        route.fulfill({
            body: trackCsv('a'),
            headers: { 'Content-Type': 'text/csv', 'Access-Control-Allow-Origin': '*' },
        })
    );
}

const options = (k) => ({
    name: `Tracks ${k}`,
    dataSpec: 'tracks',
    dataMetadata: { bounds: { ...AREA[k] } },
    visualization: { visible: true, projection: 'planar' },
});

/** Dataset options: a (CSV at a path), b (local import). */
export const TRACK_DATASETS = {
    tracks: {
        a: { ...options('a'), dataSource: { type: 'csv', path: `${TRACKS}/a.csv` } },
        b: { ...options('b'), dataSource: { type: 'csv', path: 'b.csv' }, localData: { text: trackCsv('b') } },
    },
};
