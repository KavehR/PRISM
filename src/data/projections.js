/**
 * projections.js - Coordinate systems as files name them, placed on WGS 84
 * longitude/latitude through proj4js (libs/proj4, 2.22.0): an EPSG number,
 * a WKT text (ESRI's .prj, OGC/GDAL WKT1, WKT2) or a proj string. Systems
 * PRISM knows by number (crsTable.js, written from PROJ's definitions by
 * tools/projection_tables.py) are read by number, a text's own EPSG id or
 * its ESRI name; the UTM zones of WGS 84, ETRS89, ED50 and NAD83 are
 * computed. Other texts go to proj4js, after fixing two ESRI forms it
 * misreads: the standard parallel of Mercator and of the north polar
 * stereographic (it takes them for latitudes of origin). A datum is placed
 * as WGS 84 when within about 2 m of it (WGS 84, ETRS89, NAD83 …), shifted
 * when the text gives its shift or the table knows one (ED50, Monte Mario,
 * GGRS87, NTF …), else refused, named: no point is placed by a guessed
 * shift.
 *
 * @license MIT
 */
import '../../libs/proj4/proj4.js';
import { EPSG, ESRI, NAMES, SHIFTS, WGS84_LIKE } from './crsTable.js';

const proj4 = globalThis.proj4;
// proj4js registers with an AMD loader instead when the page has one
if (typeof proj4 !== 'function') throw new Error('projections.js: libs/proj4/proj4.js did not load');

/** proj4js datum types that move a point: 3 or 7 parameters, a grid */
const SHIFTING = new Set([1, 2, 3]);

/** A datum name reduced as crsTable.js keeps them: lower-case letters and digits */
const reduce = (name) => `${name}`.toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Datums placed as WGS 84 beyond those the table names: realizations of
 * WGS 84, ETRS89 and ITRF, and datums "not specified (based on <ellipsoid>)"
 * (as tools/projection_tables.py decides)
 */
const WGS84_FAMILY = /^d?(wgs84|wgs1984|worldgeodeticsystem1984|notspecified|unspecified|unknown)|etrf|etrs|itrf|euref/;

/** UTM zones by EPSG number: the first number of a run, its zone, hemisphere, datum and its name in PROJ */
const UTM = [
    { first: 32601, last: 32660, zone: 1, south: false, datum: '+datum=WGS84', of: 'WGS 84' },
    { first: 32701, last: 32760, zone: 1, south: true, datum: '+datum=WGS84', of: 'WGS 84' },
    { first: 25828, last: 25838, zone: 28, south: false, datum: '+ellps=GRS80', of: 'ETRS89' },
    {
        first: 23028,
        last: 23038,
        zone: 28,
        south: false,
        datum: `+ellps=intl +towgs84=${SHIFTS.europeandatum1950}`,
        of: 'ED50',
    },
    { first: 26901, last: 26923, zone: 1, south: false, datum: '+datum=NAD83', of: 'NAD83' },
];

/** ESRI's names of those zones (WGS_1984_UTM_Zone_32N …): the number of zone 0, north and south */
const UTM_ESRI = { WGS_1984: [32600, 32700], ETRS_1989: [25800], ED_1950: [23000], NAD_1983: [26900] };

/** The UTM zone run of a number, or undefined */
const utmRun = (code) => UTM.find((r) => code >= r.first && code <= r.last);

/** The proj4js definition of a system known by number, or null */
export function known(code) {
    if (EPSG[code]) return EPSG[code];
    const run = utmRun(code);
    if (!run) return null;
    return `+proj=utm +zone=${run.zone + code - run.first}${run.south ? ' +south' : ''} ${run.datum} +units=m +no_defs`;
}

/** PROJ's name of a system known by number ("WGS 84 / UTM zone 32N"), or null */
function nameOf(code) {
    if (NAMES[code]) return NAMES[code];
    const run = utmRun(code);
    return run ? `${run.of} / UTM zone ${run.zone + code - run.first}${run.south ? 'S' : 'N'}` : null;
}

/** The EPSG number a definition names: 'EPSG:n', an OGC URN or URL, or a WKT text's own id */
function epsgCode(text) {
    const named =
        /^(?:EPSG:|urn:ogc:def:crs:EPSG:[\d.]*:|https?:\/\/www\.opengis\.net\/def\/crs\/EPSG\/[\d.]+\/)(\d+)$/i;
    // WKT1: the system's own AUTHORITY closes it; WKT2: its ID
    const own = /(?:AUTHORITY\["EPSG",\s*"?|ID\["EPSG",\s*)(\d+)"?\]\]\s*$/i;
    const m = named.exec(text) || own.exec(text);
    return m ? +m[1] : null;
}

/** The EPSG number of a WKT text's ESRI name (a .prj's PROJCS or GEOGCS), or null */
function esriCode(text) {
    const name = /^(?:PROJCS|GEOGCS)\["([^"]+)"/i.exec(text)?.[1];
    if (!name) return null;
    if (ESRI[name]) return ESRI[name];
    const m = /^(WGS_1984|ETRS_1989|ED_1950|NAD_1983)_UTM_Zone_(\d{1,2})([NS])$/.exec(name);
    const base = m && UTM_ESRI[m[1]][m[3] === 'S' ? 1 : 0];
    return base ? base + +m[2] : null;
}

/** A WKT1 PARAMETER's value by name (any case), or null */
function parameter(text, name) {
    const m = new RegExp(`PARAMETER\\["${name}",\\s*([-+\\d.eE]+)\\s*\\]`, 'i').exec(text);
    return m ? +m[1] : null;
}

/**
 * A WKT1 text as proj4js reads it right: Mercator with a standard parallel
 * given the scale at the equator that parallel implies (OGC's Mercator_2SP,
 * a name proj4js lacks, as Mercator); ESRI's north polar stereographic as
 * OGC's polar stereographic, its standard parallel the latitude of true
 * scale.
 */
function fixedWkt(text) {
    const parallel = parameter(text, 'Standard_Parallel_1');
    if (/PROJECTION\["Mercator(_2SP)?"\]/i.test(text)) {
        const out = text.replace(/PROJECTION\["Mercator_2SP"\]/i, 'PROJECTION["Mercator"]');
        if (!parallel || parameter(text, 'Scale_Factor') !== null) return out;
        const [, a, rf] = /SPHEROID\["[^"]*",\s*([\d.eE+]+),\s*([\d.eE+]+)/i.exec(text) || [];
        const f = a && +rf > 0 ? 1 / +rf : 0;
        const e2 = 2 * f - f * f;
        const phi = (parallel * Math.PI) / 180;
        const k = Math.cos(phi) / Math.sqrt(1 - e2 * Math.sin(phi) ** 2);
        return out.replace(/(PARAMETER\["Standard_Parallel_1",[^\]]*\])/i, `$1,PARAMETER["Scale_Factor",${k}]`);
    }
    if (/PROJECTION\["Stereographic_North_Pole"\]/i.test(text) && parallel !== null) {
        return text
            .replace(/PROJECTION\["Stereographic_North_Pole"\]/i, 'PROJECTION["Polar_Stereographic"]')
            .replace(/PARAMETER\["Standard_Parallel_1",/i, 'PARAMETER["latitude_of_origin",');
    }
    return text;
}

/**
 * The definition proj4js reads for a WKT text not known by number, its datum
 * shift added from the table when the text gives none
 * @throws {Error} The datum's shift is not known, or the angles are grads
 */
function wktDefinition(text) {
    // proj4js misplaces angles in grads (NTF Paris): those known by number are read
    if (/UNIT\["grad/i.test(text.split(/PROJECTION\[|CONVERSION\[/i)[0])) {
        throw new Error('angles in grads: not read yet');
    }
    const name = /(?:DATUM|ENSEMBLE)\["([^"]+)"/i.exec(text)?.[1] ?? '';
    const datum = reduce(name);
    // A shift the text gives (WKT1 TOWGS84, WKT2 bound to WGS 84), or none needed
    if (/TOWGS84\[|ABRIDGEDTRANSFORMATION\[/i.test(text) || WGS84_LIKE.has(datum) || WGS84_FAMILY.test(datum)) {
        return fixedWkt(text);
    }
    // WKT1: the table's shift goes in the datum, after its spheroid
    const spheroid = /(DATUM\["[^"]*",\s*SPHEROID\[[^[\]]*(?:\[[^[\]]*\][^[\]]*)*\])/i;
    if (SHIFTS[datum] && spheroid.test(text)) return fixedWkt(text.replace(spheroid, `$1,TOWGS84[${SHIFTS[datum]}]`));
    throw new Error(`datum ${name || 'not named'}: its shift to WGS 84 is not known yet`);
}

/**
 * A coordinate system.
 * @param {number|string} definition - An EPSG number, 'EPSG:n', a WKT text or a proj string
 * @returns {{name: string, code: number|null, geographic: boolean, shifted: boolean,
 *   toLonLat: (x: number, y: number) => number[], fromLonLat: (lon: number, lat: number) => number[]}}
 *   toLonLat: degrees on WGS 84 (not finite outside the projection's domain); shifted: its datum
 *   moves points to WGS 84
 * @throws {Error} Not read (the message says why: an unknown number, datum or form)
 */
export function coordinateSystem(definition) {
    const text = typeof definition === 'number' ? `EPSG:${definition}` : String(definition ?? '').trim();
    if (!text) throw new Error('no coordinate system');
    const wkt = /^[A-Z][A-Z0-9_]*\[/i.test(text);
    // ESRI's mark of an unknown geographic system (its datum a default NAD27): degrees on WGS 84
    if (/^GEOGCS\["GCS_Assumed_Geographic/i.test(text)) return lonLat('GCS_Assumed_Geographic_1', null);
    const code = epsgCode(text) ?? (wkt ? esriCode(text) : null);
    // A text's own name; a number's in PROJ
    const name = (wkt && /^\w+\["([^"]+)"/.exec(text)?.[1]) || (code !== null ? nameOf(code) || `EPSG:${code}` : text);
    let def = code !== null ? known(code) : null;
    if (!def) {
        if (wkt) def = wktDefinition(text);
        else if (text.startsWith('+')) def = text;
        else throw new Error(code !== null ? `EPSG:${code}: not known yet` : `${text.slice(0, 40)}: not read`);
    }
    let proj;
    try {
        proj = new proj4.Proj(def);
    } catch (err) {
        throw new Error(`${name}: not read (${err?.message || err})`);
    }
    const geographic = proj.projName === 'longlat';
    // Degrees on a datum placed as WGS 84: as they are
    if (geographic && !SHIFTING.has(proj.datum?.datum_type)) return lonLat(name, code);
    const toWgs84 = proj4(proj, proj4.WGS84);
    return {
        name,
        code,
        geographic,
        shifted: SHIFTING.has(proj.datum?.datum_type),
        toLonLat: (x, y) => toWgs84.forward([x, y]),
        fromLonLat: (lon, lat) => toWgs84.inverse([lon, lat]),
    };
}

/** A system of degrees on WGS 84, or placed as it */
function lonLat(name, code) {
    const same = (x, y) => [x, y];
    return { name, code, geographic: true, shifted: false, toLonLat: same, fromLonLat: same };
}
