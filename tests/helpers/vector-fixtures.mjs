/**
 * Vector-features test data (Node side): two local imports in the areas of
 * ogc-fixtures.mjs — a: points and a line, b: polygons.
 */
import { AREA } from './ogc-fixtures.mjs';

const at = (k, fx, fy) => {
    const [w, e] = AREA[k].lon;
    const [s, n] = AREA[k].lat;
    return [w + (e - w) * fx, s + (n - s) * fy];
};

const feature = (type, coordinates) => ({ type: 'Feature', geometry: { type, coordinates }, properties: { id: 1 } });

function pointsAndLine(k) {
    const features = [];
    for (const fx of [0.25, 0.5, 0.75])
        for (const fy of [0.25, 0.5, 0.75]) features.push(feature('Point', at(k, fx, fy)));
    features.push(feature('LineString', [at(k, 0.1, 0.1), at(k, 0.9, 0.9)]));
    return { geomType: 'Point', features };
}

function polygons(k) {
    const square = (x0, y0, x1, y1) => [[at(k, x0, y0), at(k, x1, y0), at(k, x1, y1), at(k, x0, y1), at(k, x0, y0)]];
    return {
        geomType: 'Polygon',
        features: [feature('Polygon', square(0.1, 0.1, 0.45, 0.9)), feature('Polygon', square(0.55, 0.1, 0.9, 0.9))],
    };
}

const options = (k, localData) => ({
    name: `Features ${k}`,
    dataSpec: 'vector-features',
    dataSource: { type: 'file', format: 'geopackage', file: `${k}.gpkg`, layer: `Features ${k}` },
    visualization: { visible: true, projection: 'planar' },
    localData,
});

/** Dataset options: a and b, in AREA.a and AREA.b. */
export const VECTOR_DATASETS = {
    'vector-features': { a: options('a', pointsAndLine('a')), b: options('b', polygons('b')) },
};
