/**
 * Particles test data (Node side): two small simulation runs in the areas
 * of ogc-fixtures.mjs, written as Zarr stores (format 2, consolidated, no
 * compressor) in OceanParcels' layout. Dataset a reads its store and release
 * table from a fake server (routeParticles), dataset b holds its store as a
 * local import does.
 */
import { Buffer } from 'node:buffer';
import { AREA } from './ogc-fixtures.mjs';

export const PARTICLES = 'https://particles.test';

const COUNT = 3;
const STEPS = 4;
const RELEASE_S = 14 * 86400; // 15 July: seconds since 1 July

/**
 * The store of a run crossing area k: particle p from west to east at its
 * own latitude, one record an hour; particle 1 dead from step 2.
 * @returns {Object<string, Buffer>} Store key → bytes
 */
export function particleStore(k) {
    const [w, e] = AREA[k].lon;
    const [s, n] = AREA[k].lat;
    const values = (f) => Float32Array.from({ length: COUNT * STEPS }, (_, i) => f(Math.floor(i / STEPS), i % STEPS));
    const arrays = {
        lon: values((p, step) => w + (e - w) * (0.2 + 0.2 * step)),
        lat: values((p) => s + (n - s) * (0.25 + 0.25 * p)),
        z: values((p, step) => 1 + step),
        alive: values((p, step) => (p === 1 && step >= 2 ? 0 : 1)),
        survival_prob: values((p, step) => 1 - 0.1 * step),
        time: Float64Array.from({ length: COUNT * STEPS }, (_, i) => RELEASE_S + (i % STEPS) * 3600),
    };
    const attrs = {
        lon: { units: 'degrees_east' },
        lat: { units: 'degrees_north' },
        z: { units: 'm', positive: 'down' },
        alive: {},
        survival_prob: {},
        time: { units: 'seconds since 2020-07-01T00:00:00' },
    };
    const metadata = { '.zgroup': { zarr_format: 2 }, '.zattrs': { feature_type: 'trajectory' } };
    const store = {};
    for (const [name, data] of Object.entries(arrays)) {
        metadata[`${name}/.zarray`] = {
            zarr_format: 2,
            shape: [COUNT, STEPS],
            chunks: [COUNT, STEPS],
            dtype: data instanceof Float64Array ? '<f8' : '<f4',
            compressor: null,
            fill_value: 'NaN',
            order: 'C',
            filters: null,
        };
        metadata[`${name}/.zattrs`] = { _ARRAY_DIMENSIONS: ['trajectory', 'obs'], ...attrs[name] };
        store[`${name}/0.0`] = Buffer.from(data.buffer);
    }
    store['.zmetadata'] = Buffer.from(JSON.stringify({ zarr_consolidated_format: 1, metadata }));
    return store;
}

/** The release table of a run: two zones */
export function releaseCsv() {
    return 'point_id,zone_name\n1,north\n2,north\n3,south\n';
}

/** Serve dataset a's store and release table (others: 404). */
export async function routeParticles(page) {
    const store = particleStore('a');
    await page.route(`${PARTICLES}/**`, (route) => {
        const path = new URL(route.request().url()).pathname;
        const headers = { 'Access-Control-Allow-Origin': '*' };
        if (path === '/a.csv')
            return route.fulfill({ body: releaseCsv(), headers: { ...headers, 'Content-Type': 'text/csv' } });
        const key = path.replace(/^\/a\.zarr\//, '');
        const body = store[key];
        return body ? route.fulfill({ body, headers }) : route.fulfill({ status: 404, headers });
    });
}

const options = (k) => ({
    name: `Particles ${k}`,
    dataSpec: 'particles',
    dataMetadata: { bounds: { ...AREA[k] } },
    particleMetadata: {
        species: 'Testia particularis',
        fields: [{ name: 'survival_prob', label: 'Survival', unit: '%', scale: 100, digits: 0 }],
        colorBy: { name: 'survival_prob', min: 0, max: 1 },
        groupBy: 'zone_name',
    },
    visualization: { visible: true, projection: 'planar' },
});

/** Dataset options: a (a store and table on a server), b (a local import's store). */
export const PARTICLE_DATASETS = {
    particles: {
        a: {
            ...options('a'),
            dataSource: { type: 'zarr', path: `${PARTICLES}/a.zarr`, zarrFormat: 2 },
            particleMetadata: { ...options('a').particleMetadata, release: `${PARTICLES}/a.csv` },
        },
        b: {
            ...options('b'),
            dataSource: { type: 'zarr', path: 'b.zarr' },
            localData: {
                store: Object.fromEntries(Object.entries(particleStore('b')).map(([key, bytes]) => [key, [...bytes]])),
            },
        },
    },
};
