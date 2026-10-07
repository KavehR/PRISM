/**
 * Coastlines test data (Node side), served by a fake host (routeCoastlines):
 * a world overview file whose lines cross AREA.a of ogc-fixtures.mjs, and an
 * HD tile pyramid answering every tile with lines across AREA.b.
 */
import { AREA } from './ogc-fixtures.mjs';

export const COAST = 'https://coast.test';

/** Two line strings across area k, [lon, lat] pairs. */
function lines(k) {
    const [w, e] = AREA[k].lon;
    const [s, n] = AREA[k].lat;
    const at = (fx, fy) => [w + (e - w) * fx, s + (n - s) * fy];
    return [
        [at(0.05, 0.1), at(0.4, 0.6), at(0.95, 0.8)],
        [at(0.1, 0.9), at(0.5, 0.5), at(0.9, 0.1)],
    ];
}

/** Serve the overview (a MultiLineString list) and the HD tiles (JSON only). */
export async function routeCoastlines(page) {
    await page.route(`${COAST}/**`, (route) => {
        const url = route.request().url();
        const json = (body) =>
            route.fulfill({
                body: JSON.stringify(body),
                headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
            });
        if (url.endsWith('/world.json')) return json([lines('a')]);
        if (url.includes('/hd/') && url.endsWith('.json')) return json(lines('b'));
        return route.fulfill({ status: 404, body: '' });
    });
}

const options = (k) => ({
    name: `Coastlines ${k}`,
    dataSpec: 'coastlines',
    visualization: { visible: true, projection: 'planar', opacity: 0.8 },
});

/** Dataset options: a (overview file), b (HD tile pyramid). */
export const COASTLINE_DATASETS = {
    coastlines: {
        a: { ...options('a'), dataSource: { type: 'file', path: `${COAST}/world.json`, format: 'json' } },
        b: { ...options('b'), dataSource: { type: 'tiles', path: `${COAST}/hd`, format: 'json-tiles' } },
    },
};
