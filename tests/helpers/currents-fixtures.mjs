/**
 * Vector-field test data (Node side): local current grids in AREA.a and
 * AREA.b of ogc-fixtures.mjs, held in memory as an import holds them — a
 * surface grid over three hourly steps, and a two-depth column over two.
 */
import { AREA } from './ogc-fixtures.mjs';

const N_LON = 6;
const N_LAT = 4;
const CELLS = N_LON * N_LAT;
const HOUR = ['20250601T000000Z', '20250601T010000Z', '20250601T020000Z'];

function gridMeta(k, steps, depths) {
    const [west, east] = AREA[k].lon;
    const [south, north] = AREA[k].lat;
    return {
        grid: { nLon: N_LON, nLat: N_LAT, nDepth: depths ? depths.length : 1 },
        time: { steps, first: HOUR[0], last: HOUR[steps - 1], intervalSeconds: 3600 },
        bounds: { west, east, south, north },
        speed: { max: 1 },
        noDataValue: -9999,
        ...(depths && { depths }),
    };
}

/** `frames` frames of 0.5 m/s, turning with the frame and the cell; one cell without data. */
function frames(count) {
    const speed = new Float32Array(count * CELLS).fill(0.5);
    const direction = new Float32Array(count * CELLS);
    for (let i = 0; i < direction.length; i++) direction[i] = (Math.floor(i / CELLS) * 40 + (i % CELLS) * 15) % 360;
    speed[0] = -9999;
    return { speed, direction };
}

const surface = frames(3);
const top = frames(2);
const column = frames(2 * 2);

/** Dataset options of two vector fields: a (surface, timed) and b (two depths). */
export const CURRENTS = {
    a: {
        name: 'Currents a',
        dataSpec: 'vector-field',
        dataSource: { type: 'file', format: 's111', files: ['a'] },
        visualization: { visible: true, projection: 'planar', opacity: 0.9 },
        localData: { grids: [{ name: 'a', meta: gridMeta('a', 3), ...surface }] },
    },
    b: {
        name: 'Currents b',
        dataSpec: 'vector-field',
        dataSource: { type: 'file', format: 'currents', files: ['b'] },
        visualization: { visible: true, projection: 'planar', opacity: 0.9 },
        localData: {
            grids: [
                {
                    name: 'b',
                    meta: gridMeta('b', 2, [0, 50]),
                    ...top,
                    speed3D: column.speed,
                    direction3D: column.direction,
                },
            ],
        },
    },
};
