/**
 * rectangles.mjs — Fault rectangles as papers give them, brought to the
 * convention of okada.mjs (centroid lon, lat, depth) (C6 World Tsunami Risk,
 * phase 3).
 *
 * @license MIT
 */
import { destination, interfaceSize, momentOf } from './slab2.mjs';

const DEG = Math.PI / 180;

/**
 * A published rectangle, centred.
 * @param {Object} f - lon, lat, depth (km), strike, dip, rake, length, width (km), slip (m);
 *   `at`: the point given: 'centroid' (default), 'top-centre' (the top edge's middle) or
 *   'top-start' (the top edge's end the strike starts from: the fault runs along the strike from it);
 *   `depthAt`: the depth given: 'centroid' (default) or 'top'
 * @returns {Object} The sub-fault, its lon, lat and depth those of its centroid
 */
export function centredFault(f) {
    const { at = 'centroid', depthAt = 'centroid', ...rest } = f;
    const half = f.width / 2;
    const rise = half * Math.sin(f.dip * DEG);
    const depth = depthAt === 'top' ? f.depth + rise : f.depth;
    if (depthAt !== 'top' && depthAt !== 'centroid') throw new Error(`unknown depth point ${depthAt}`);
    if (depth - rise < -1e-6) throw new Error(`fault above the sea floor (top ${(depth - rise).toFixed(2)} km)`);
    let [lon, lat] = [f.lon, f.lat];
    if (at === 'top-start') [lon, lat] = destination(lon, lat, f.strike, f.length / 2);
    // From the top edge's middle, half the width down the dip (to the strike's right)
    if (at === 'top-centre' || at === 'top-start')
        [lon, lat] = destination(lon, lat, f.strike + 90, half * Math.cos(f.dip * DEG));
    else if (at !== 'centroid') throw new Error(`unknown point ${at}`);
    return { ...rest, lon, lat, depth };
}

/**
 * A rectangle from a mechanism (strike, dip, rake) at a place, sized like the
 * subduction ruptures (interfaceSize: Thingbaijam et al. 2017), its width held
 * so that its top stays `minTop` km deep, its slip from the moment.
 * @param {Object} m - lon, lat (its centroid); strike, dip, rake; `depth` (centroid, km) or `top` (km);
 *   `mw`; `mu` (Pa, default 4e10); `minTop` (km, default 5)
 * @returns {{fault: Object, width: number, capped: boolean}} `capped`: narrower than the scaling's width
 */
export function mechanismFault(m) {
    const { mu = 4e10, minTop = 5 } = m;
    const size = interfaceSize(m.mw);
    const sinD = Math.sin(m.dip * DEG);
    let width = size.width;
    let depth;
    if (m.depth != null) {
        // The centroid's depth is given: the width cannot lift the top above minTop
        width = Math.min(width, (2 * (m.depth - minTop)) / sinD);
        depth = m.depth;
    } else {
        depth = Math.max(m.top ?? minTop, minTop) + (width / 2) * sinD;
    }
    const slip = momentOf(m.mw) / (mu * size.length * width * 1e6);
    return {
        fault: {
            lon: m.lon,
            lat: m.lat,
            depth,
            strike: m.strike,
            dip: m.dip,
            rake: m.rake,
            length: size.length,
            width,
            slip,
        },
        width,
        capped: width < size.width,
    };
}
