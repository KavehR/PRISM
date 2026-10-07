/**
 * Volume test data (Node side): two small volumes held in memory, in the
 * areas of ogc-fixtures.mjs — a: two frames over a day (a stream), b: one
 * grid (a local import). Values are 0..1, as volume layers hold them.
 */
import { AREA } from './ogc-fixtures.mjs';

const N = 6; // cells per axis

/** Values rising east and with depth, offset by `shift`. */
function values(shift) {
    const d = new Float32Array(N * N * N);
    for (let z = 0; z < N; z++) {
        for (let y = 0; y < N; y++) {
            for (let x = 0; x < N; x++) d[(z * N + y) * N + x] = Math.min(1, 0.3 + shift + x * 0.05 + z * 0.04);
        }
    }
    return d;
}

function volume(k, name, frames) {
    const times = frames.map((_, i) => Date.UTC(2024, 5, 1, i * 24));
    return {
        name,
        dataSpec: 'volume',
        dataSource: { type: 'file', path: `${name}.bin`, format: 'binary' },
        dataMetadata: {
            dimensions: { x: N, y: N, z: N },
            bounds: { lon: AREA[k].lon, lat: AREA[k].lat, depth: [0, -5000] },
            valueRange: { min: 10, max: 20 },
            unit: 'degC',
            ...(frames.length > 1 && { timeRange: { min: times[0], max: times[times.length - 1] } }),
        },
        visualization: { visible: true, projection: 'planar', opacity: 0.9 },
        localData: { frames: frames.map((shift, i) => ({ data: values(shift), timeMs: times[i] })) },
    };
}

export const VOLUME_DATASETS = {
    volume: { a: volume('a', 'Volume a', [0, 0.2]), b: volume('b', 'Volume b', [0.1]) },
};
