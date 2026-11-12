/**
 * okada.mjs — The sea floor's displacement by an earthquake: a rectangular
 * fault in an elastic half-space (Okada, Y., 1985, "Surface deformation due to
 * shear and tensile faults in a half-space", Bull. Seism. Soc. Am. 75(4),
 * 1135–1154, eqs. 25–30 and the rules for its singular points). The vertical
 * displacement starts a tsunami (C6 World Tsunami Risk, phase 3).
 * tests/unit/tsunami-okada.spec.mjs checks it against the paper's Table 2.
 *
 * Okada's frame: x along the fault's strike from its reference corner, y
 * across it (the fault rises towards +y), z up; the reference point lies on
 * the fault's lower edge at depth d, the fault extends L along x and W up its
 * dip. Lengths in any one unit (the displacements are in the unit of the slip).
 *
 * @license MIT
 */

const DEG = Math.PI / 180;

/**
 * Displacements at the surface point (x, y) in Okada's frame.
 * @param {number} x - Along strike, from the reference corner
 * @param {number} y - Across strike (the fault rises towards +y)
 * @param {number} d - Depth of the reference point (the lower edge), > 0
 * @param {number} dipDeg - Dip δ in degrees, −90 to 90
 * @param {number} L - Length along strike
 * @param {number} W - Width up the dip
 * @param {number} U1 - Strike-slip dislocation
 * @param {number} U2 - Dip-slip dislocation (positive: reverse for δ > 0)
 * @param {number} [U3=0] - Tensile dislocation
 * @param {number} [nu=0.25] - Poisson's ratio (0.25: λ = μ)
 * @returns {{ux: number, uy: number, uz: number}}
 */
export function okadaLocal(x, y, d, dipDeg, L, W, U1, U2, U3 = 0, nu = 0.25) {
    let cs = Math.cos(dipDeg * DEG);
    let sn = Math.sin(dipDeg * DEG);
    if (Math.abs(cs) < 1e-15) {
        cs = 0;
        sn = Math.sign(sn);
    }
    const p = y * cs + d * sn;
    const q = y * sn - d * cs;
    const k = 1 - 2 * nu; // μ / (λ + μ)
    let sx = 0,
        sy = 0,
        sz = 0, // strike-slip
        dx = 0,
        dy = 0,
        dz = 0, // dip-slip
        tx = 0,
        ty = 0,
        tz = 0; // tensile

    // Chinnery's notation: f(x, p) − f(x, p − W) − f(x − L, p) + f(x − L, p − W)
    const corner = (xi, eta, sign) => {
        const R = Math.sqrt(xi * xi + eta * eta + q * q);
        const yb = eta * cs + q * sn; // ỹ
        const db = eta * sn - q * cs; // d̃
        const X = Math.sqrt(xi * xi + q * q);
        // Okada's rules for the singular points: (i) q = 0: the arctangent is 0;
        // (ii) ξ = 0: I5 = 0; (iii) R + η = 0 (sin δ < 0, ξ = q = 0): the terms
        // over R + η are 0 and ln(R + η) becomes −ln(R − η)
        const at = q === 0 ? 0 : Math.atan((xi * eta) / (q * R));
        const singular = R + eta <= 1e-12 * Math.max(1, R);
        const lnRe = singular ? -Math.log(R - eta) : Math.log(R + eta);
        const overRe = singular ? 0 : 1 / (R + eta);
        // q / (R + ξ): 0 where q = 0 (R + ξ may vanish there)
        const qOverRx = q === 0 ? 0 : q / (R + xi);

        let I1, I2, I3, I4, I5;
        if (cs !== 0) {
            I5 =
                xi === 0
                    ? 0
                    : ((k * 2) / cs) * Math.atan((eta * (X + q * cs) + X * (R + X) * sn) / (xi * (R + X) * cs));
            I4 = (k / cs) * (Math.log(R + db) - sn * lnRe);
            I3 = k * (yb / (cs * (R + db)) - lnRe) + (sn / cs) * I4;
            I2 = k * -lnRe - I3;
            I1 = k * (-xi / (cs * (R + db))) - (sn / cs) * I5;
        } else {
            const Rd = R + db;
            I1 = ((-k / 2) * xi * q) / (Rd * Rd);
            I3 = (k / 2) * (eta / Rd + (yb * q) / (Rd * Rd) - lnRe);
            I2 = k * -lnRe - I3;
            I4 = (-k * q) / Rd;
            I5 = (-k * xi * sn) / Rd;
        }

        const xqRe = (xi * q * overRe) / R; // ξq / (R(R + η))
        // Strike-slip (eq. 25)
        sx += sign * (xqRe + at + I1 * sn);
        sy += sign * ((yb * q * overRe) / R + q * cs * overRe + I2 * sn);
        sz += sign * ((db * q * overRe) / R + q * sn * overRe + I4 * sn);
        // Dip-slip (eq. 26)
        dx += sign * (q / R - I3 * sn * cs);
        dy += sign * ((yb * qOverRx) / R + cs * at - I1 * sn * cs);
        dz += sign * ((db * qOverRx) / R + sn * at - I5 * sn * cs);
        // Tensile (eq. 27)
        tx += sign * ((q * q * overRe) / R - I3 * sn * sn);
        ty += sign * ((-db * qOverRx) / R - sn * (xqRe - at) - I1 * sn * sn);
        tz += sign * ((yb * qOverRx) / R + cs * (xqRe - at) - I5 * sn * sn);
    };
    corner(x, p, 1);
    corner(x, p - W, -1);
    corner(x - L, p, -1);
    corner(x - L, p - W, 1);

    const c = 1 / (2 * Math.PI);
    return {
        ux: -U1 * c * sx - U2 * c * dx + U3 * c * tx,
        uy: -U1 * c * sy - U2 * c * dy + U3 * c * ty,
        uz: -U1 * c * sz - U2 * c * dz + U3 * c * tz,
    };
}

/**
 * A sub-fault as tsunami sources give it.
 * @typedef {Object} Subfault
 * @property {number} lon - Centroid longitude, degrees
 * @property {number} lat - Centroid latitude, degrees
 * @property {number} depth - Centroid depth, km (> 0)
 * @property {number} strike - Degrees clockwise from north (the fault dips to its right: Aki & Richards)
 * @property {number} dip - Degrees
 * @property {number} rake - Degrees (90: pure thrust)
 * @property {number} slip - Metres
 * @property {number} length - Along strike, km
 * @property {number} width - Down dip, km
 */

const EARTH_KM = 6371.0;

/**
 * The sub-fault's displacement (m) at a geographic point, in a flat frame
 * around its centroid (sub-faults of a few hundred kilometres at most).
 * @param {Subfault} f
 * @param {number} lon - Degrees
 * @param {number} lat - Degrees
 * @returns {{ue: number, un: number, uz: number}} East, north, up
 */
export function subfaultDisplacement(f, lon, lat) {
    let dLon = lon - f.lon;
    dLon -= 360 * Math.round(dLon / 360);
    const e = dLon * DEG * EARTH_KM * Math.cos(f.lat * DEG);
    const n = (lat - f.lat) * DEG * EARTH_KM;
    const s = f.strike * DEG;
    const dip = f.dip * DEG;
    const cs = Math.cos(dip);
    // Okada's frame (after F. Beauducel's okada85): the reference point on the lower edge
    const d = f.depth + (Math.sin(dip) * f.width) / 2;
    const ec = e + (Math.cos(s) * cs * f.width) / 2;
    const nc = n - (Math.sin(s) * cs * f.width) / 2;
    const x = Math.cos(s) * nc + Math.sin(s) * ec + f.length / 2;
    const y = Math.sin(s) * nc - Math.cos(s) * ec + cs * f.width;
    const U1 = Math.cos(f.rake * DEG) * f.slip;
    const U2 = Math.sin(f.rake * DEG) * f.slip;
    const { ux, uy, uz } = okadaLocal(x, y, d, f.dip, f.length, f.width, U1, U2);
    return { ue: Math.sin(s) * ux - Math.cos(s) * uy, un: Math.cos(s) * ux + Math.sin(s) * uy, uz };
}

/**
 * Add a sub-fault's vertical displacement to a grid of the sea floor, over
 * the window where it matters (beyond a few fault sizes it is below a
 * millimetre per metre of slip).
 * @param {{lon0: number, lat0: number, dlon: number, dlat: number, nx: number, ny: number, data: Float32Array}} grid -
 *   Cell (i, j) centred at lon0 + (i + 0.5)·dlon, lat0 + (j + 0.5)·dlat; data[j·nx + i]
 * @param {Subfault} f
 * @param {number} [reachKm] - Half-width of the window, km (default: the fault's size, plus its depth, × 3)
 */
export function addUplift(grid, f, reachKm) {
    const reach = reachKm ?? 3 * (Math.max(f.length, f.width) + f.depth);
    const dLat = reach / (DEG * EARTH_KM);
    const dLon = dLat / Math.max(0.05, Math.cos(f.lat * DEG));
    const j0 = Math.max(0, Math.floor((f.lat - dLat - grid.lat0) / grid.dlat));
    const j1 = Math.min(grid.ny - 1, Math.ceil((f.lat + dLat - grid.lat0) / grid.dlat));
    const iSpan = Math.ceil((2 * dLon) / grid.dlon) + 1;
    const iStart = Math.floor((f.lon - dLon - grid.lon0) / grid.dlon);
    for (let j = j0; j <= j1; j++) {
        const lat = grid.lat0 + (j + 0.5) * grid.dlat;
        for (let k = 0; k < Math.min(iSpan, grid.nx); k++) {
            const i = (((iStart + k) % grid.nx) + grid.nx) % grid.nx; // longitudes wrap
            const lon = grid.lon0 + (i + 0.5) * grid.dlon;
            grid.data[j * grid.nx + i] += subfaultDisplacement(f, lon, lat).uz;
        }
    }
}
