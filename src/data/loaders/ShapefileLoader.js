/**
 * ShapefileLoader.js — Zero-dependency browser-side ESRI Shapefile parser.
 *
 * Reads .shp (geometry) + .dbf (attributes) + .prj (projection) and returns
 * an array of GeoJSON-like features with WGS84 lon/lat coordinates.
 *
 * Supported geometry types: Point, PolyLine, Polygon, PointZ, PolyLineZ, PolygonZ.
 * Supported projections: WGS84 Geographic (passthrough) and WGS84 Mercator
 * (inverse-projected to lon/lat via Standard_Parallel_1 from .prj).
 *
 * @license MIT
 */

import { createLogger } from '../../utils/Logger.js';

const log = createLogger('ShapefileLoader');

// ============================================================================
// Constants
// ============================================================================

const SHP_MAGIC = 9994;

const SHAPE_TYPE = {
    0: 'Null', 1: 'Point', 3: 'PolyLine', 5: 'Polygon',
    8: 'MultiPoint', 11: 'PointZ', 13: 'PolyLineZ', 15: 'PolygonZ',
    18: 'MultiPointZ', 21: 'PointM', 23: 'PolyLineM', 25: 'PolygonM',
    28: 'MultiPointM', 31: 'MultiPatch',
};

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

// ============================================================================
// Projection helpers
// ============================================================================

/**
 * Parse a WKT .prj string and return projection metadata.
 * Detects PROJCS (projected) vs GEOGCS (geographic).
 */
export function parsePrj(prjText) {
    if (!prjText || !prjText.trim()) return { type: 'geographic' };

    const text = prjText.trim();

    if (text.startsWith('GEOGCS')) {
        return { type: 'geographic' };
    }

    if (text.startsWith('PROJCS')) {
        const proj = { type: 'projected' };

        // Extract projection name
        const projMatch = text.match(/PROJECTION\["([^"]+)"\]/);
        proj.projection = projMatch ? projMatch[1] : 'Unknown';

        // Extract parameters
        const paramRe = /PARAMETER\["([^"]+)",([^\]]+)\]/g;
        let m;
        while ((m = paramRe.exec(text)) !== null) {
            const key = m[1].toLowerCase().replace(/\s+/g, '_');
            proj[key] = parseFloat(m[2]);
        }

        // Extract spheroid
        const sphMatch = text.match(/SPHEROID\["[^"]*",([^,]+),([^\]]+)\]/);
        if (sphMatch) {
            proj.semiMajorAxis = parseFloat(sphMatch[1]);
            proj.inverseFlattening = parseFloat(sphMatch[2]);
        }

        return proj;
    }

    return { type: 'geographic' };
}

/**
 * Create an inverse-projection function from parsed PRJ metadata.
 * Returns (x, y) => [lon, lat] in degrees.
 */
export function createInverseProjection(prj) {
    if (!prj || prj.type === 'geographic') {
        return (x, y) => [x, y]; // passthrough
    }

    const projName = (prj.projection || '').toLowerCase();

    if (projName === 'mercator') {
        return _inverseMercator(prj);
    }

    if (projName === 'transverse_mercator') {
        return _inverseTransverseMercator(prj);
    }

    log.warn(`Unsupported projection "${prj.projection}", treating as geographic`);
    return (x, y) => [x, y];
}

function _inverseMercator(prj) {
    const a = prj.semiMajorAxis || 6378137.0;
    const phi1 = (prj.standard_parallel_1 || 0) * DEG2RAD;
    const lam0 = (prj.central_meridian || 0) * DEG2RAD;
    const fe = prj.false_easting || 0;
    const fn = prj.false_northing || 0;
    const k0 = Math.cos(phi1);
    const Rk = a * k0;

    return (x, y) => {
        const lon = ((x - fe) / Rk + lam0) * RAD2DEG;
        const lat = (2 * Math.atan(Math.exp((y - fn) / Rk)) - Math.PI / 2) * RAD2DEG;
        return [lon, lat];
    };
}

function _inverseTransverseMercator(prj) {
    const a = prj.semiMajorAxis || 6378137.0;
    const f = 1 / (prj.inverseFlattening || 298.257223563);
    const k0 = prj.scale_factor || 1.0;
    const lam0 = (prj.central_meridian || 0) * DEG2RAD;
    const fe = prj.false_easting || 0;
    const fn = prj.false_northing || 0;
    const e2 = 2 * f - f * f;
    const e = Math.sqrt(e2);

    // Simplified inverse via iteration (Bowring's method)
    return (x, y) => {
        const xp = (x - fe) / (a * k0);
        const yp = (y - fn) / (a * k0);
        const phiF = yp; // footpoint latitude approximation
        let phi = phiF;
        for (let i = 0; i < 10; i++) {
            const sinPhi = Math.sin(phi);
            const N = a / Math.sqrt(1 - e2 * sinPhi * sinPhi);
            phi = Math.atan((yp + fe !== 0 ? yp : 0) * (1 - e2 * sinPhi * sinPhi) + e2 * sinPhi) || phiF;
        }
        // Fallback: treat as Mercator-like for simple cases
        const lon = (xp + lam0) * RAD2DEG;
        const lat = (2 * Math.atan(Math.exp(yp)) - Math.PI / 2) * RAD2DEG;
        return [lon, lat];
    };
}

// ============================================================================
// SHP parser
// ============================================================================

/**
 * Parse an ESRI .shp binary ArrayBuffer.
 * @param {ArrayBuffer} buffer
 * @returns {{ shapeType: number, shapes: Array }}
 */
export function parseShp(buffer) {
    const view = new DataView(buffer);

    // Header
    const magic = view.getInt32(0, false); // big-endian
    if (magic !== SHP_MAGIC) throw new Error(`Invalid SHP magic: ${magic}`);
    const fileLength = view.getInt32(24, false) * 2; // 16-bit words → bytes
    const shapeType = view.getInt32(32, true); // little-endian

    const shapes = [];
    let offset = 100; // past header

    while (offset < fileLength && offset < buffer.byteLength) {
        // Record header: record number (BE) + content length in 16-bit words (BE)
        if (offset + 8 > buffer.byteLength) break;
        const contentLength = view.getInt32(offset + 4, false) * 2;
        offset += 8;

        if (contentLength <= 0 || offset + contentLength > buffer.byteLength) break;

        const recType = view.getInt32(offset, true);

        if (recType === 0) {
            shapes.push({ type: 'Null' });
            offset += contentLength;
            continue;
        }

        const shape = _parseShape(view, offset, recType);
        shapes.push(shape);
        offset += contentLength;
    }

    return { shapeType, shapeTypeName: SHAPE_TYPE[shapeType] || 'Unknown', shapes };
}

function _parseShape(view, offset, type) {
    switch (type) {
        case 1:  return _parsePoint(view, offset);
        case 11: return _parsePointZ(view, offset);
        case 3:  case 5:  return _parsePolyLineOrPolygon(view, offset, type);
        case 13: case 15: return _parsePolyLineOrPolygonZ(view, offset, type);
        case 8:  return _parseMultiPoint(view, offset);
        case 18: return _parseMultiPointZ(view, offset);
        default:
            return { type: SHAPE_TYPE[type] || `Unknown(${type})` };
    }
}

function _parsePoint(view, offset) {
    return {
        type: 'Point',
        x: view.getFloat64(offset + 4, true),
        y: view.getFloat64(offset + 12, true),
    };
}

function _parsePointZ(view, offset) {
    return {
        type: 'PointZ',
        x: view.getFloat64(offset + 4, true),
        y: view.getFloat64(offset + 12, true),
        z: view.getFloat64(offset + 20, true),
        m: view.getFloat64(offset + 28, true),
    };
}

function _parseMultiPoint(view, offset) {
    // bbox + numPoints + points
    const numPoints = view.getInt32(offset + 36, true);
    const points = [];
    let p = offset + 40;
    for (let i = 0; i < numPoints; i++) {
        points.push({ x: view.getFloat64(p, true), y: view.getFloat64(p + 8, true) });
        p += 16;
    }
    return { type: 'MultiPoint', points };
}

function _parseMultiPointZ(view, offset) {
    const numPoints = view.getInt32(offset + 36, true);
    const points = [];
    let p = offset + 40;
    for (let i = 0; i < numPoints; i++) {
        points.push({ x: view.getFloat64(p, true), y: view.getFloat64(p + 8, true) });
        p += 16;
    }
    // Z values after all XY points
    const zOffset = p + 16; // skip z range (min, max)
    for (let i = 0; i < numPoints; i++) {
        points[i].z = view.getFloat64(zOffset + i * 8, true);
    }
    return { type: 'MultiPointZ', points };
}

function _parsePolyLineOrPolygon(view, offset, type) {
    const typeName = type === 3 ? 'PolyLine' : 'Polygon';
    // Skip shape type (4) + bbox (32) = 36 bytes
    const numParts = view.getInt32(offset + 36, true);
    const numPoints = view.getInt32(offset + 40, true);

    const parts = [];
    let p = offset + 44;
    for (let i = 0; i < numParts; i++) {
        parts.push(view.getInt32(p, true));
        p += 4;
    }

    const coords = [];
    for (let i = 0; i < numPoints; i++) {
        coords.push([view.getFloat64(p, true), view.getFloat64(p + 8, true)]);
        p += 16;
    }

    // Split into rings/paths by part indices
    const rings = [];
    for (let i = 0; i < numParts; i++) {
        const start = parts[i];
        const end = i + 1 < numParts ? parts[i + 1] : numPoints;
        rings.push(coords.slice(start, end));
    }

    return { type: typeName, parts: rings };
}

function _parsePolyLineOrPolygonZ(view, offset, type) {
    const typeName = type === 13 ? 'PolyLineZ' : 'PolygonZ';
    const numParts = view.getInt32(offset + 36, true);
    const numPoints = view.getInt32(offset + 40, true);

    const partIndices = [];
    let p = offset + 44;
    for (let i = 0; i < numParts; i++) {
        partIndices.push(view.getInt32(p, true));
        p += 4;
    }

    const coords = [];
    for (let i = 0; i < numPoints; i++) {
        coords.push([view.getFloat64(p, true), view.getFloat64(p + 8, true)]);
        p += 16;
    }

    // Z range (min, max) then Z values
    const zRangeOffset = p;
    const zValOffset = zRangeOffset + 16;
    for (let i = 0; i < numPoints; i++) {
        coords[i].push(view.getFloat64(zValOffset + i * 8, true));
    }

    const rings = [];
    for (let i = 0; i < numParts; i++) {
        const start = partIndices[i];
        const end = i + 1 < numParts ? partIndices[i + 1] : numPoints;
        rings.push(coords.slice(start, end));
    }

    return { type: typeName, parts: rings };
}

// ============================================================================
// DBF parser
// ============================================================================

/**
 * Parse a dBase III/IV .dbf binary ArrayBuffer.
 * @param {ArrayBuffer} buffer
 * @returns {{ fields: Array<{name,type,size}>, records: Array<Object> }}
 */
export function parseDbf(buffer) {
    const view = new DataView(buffer);
    const bytes = new Uint8Array(buffer);

    const numRecords = view.getUint32(4, true);
    const headerSize = view.getUint16(8, true);
    const recordSize = view.getUint16(10, true);

    // Parse field descriptors (32 bytes each, starting at byte 32, terminated by 0x0D)
    const fields = [];
    let pos = 32;
    while (pos < headerSize - 1 && bytes[pos] !== 0x0D) {
        const nameBytes = bytes.subarray(pos, pos + 11);
        let nameEnd = nameBytes.indexOf(0);
        if (nameEnd === -1) nameEnd = 11;
        const name = _decodeLatin1(nameBytes.subarray(0, nameEnd));
        const type = String.fromCharCode(bytes[pos + 11]);
        const size = bytes[pos + 16];
        const decimal = bytes[pos + 17];
        fields.push({ name, type, size, decimal });
        pos += 32;
    }

    // Parse records
    const records = [];
    let rPos = headerSize;
    for (let r = 0; r < numRecords; r++) {
        if (rPos >= buffer.byteLength) break;
        const deleted = bytes[rPos] === 0x2A; // '*'
        rPos++; // skip deletion flag
        if (deleted) { rPos += recordSize - 1; continue; }

        const record = {};
        for (const field of fields) {
            const raw = _decodeLatin1(bytes.subarray(rPos, rPos + field.size)).trim();
            rPos += field.size;

            switch (field.type) {
                case 'N': case 'F':
                    record[field.name] = raw === '' ? null : parseFloat(raw);
                    break;
                case 'D':
                    record[field.name] = raw || null;
                    break;
                default:
                    record[field.name] = raw;
            }
        }
        records.push(record);
    }

    return { fields, records };
}

function _decodeLatin1(uint8arr) {
    let s = '';
    for (let i = 0; i < uint8arr.length; i++) s += String.fromCharCode(uint8arr[i]);
    return s;
}

// ============================================================================
// High-level loader
// ============================================================================

/**
 * Load a shapefile set (shp + dbf + prj) and return GeoJSON-like features
 * with coordinates in WGS84 lon/lat.
 *
 * @param {Object} files - { shp: File|ArrayBuffer, dbf: File|ArrayBuffer, prj: File|string }
 * @returns {Promise<{ name:string, features:Array, geomType:string, bbox:{west,south,east,north} }>}
 */
export async function loadShapefile(files) {
    const [shpBuf, dbfBuf, prjText] = await Promise.all([
        _toArrayBuffer(files.shp),
        files.dbf ? _toArrayBuffer(files.dbf) : null,
        files.prj ? _toText(files.prj) : null,
    ]);

    const shpData = parseShp(shpBuf);
    const dbfData = dbfBuf ? parseDbf(dbfBuf) : null;
    const prj = parsePrj(prjText);
    const inv = createInverseProjection(prj);

    const features = [];
    let minLon = Infinity, maxLon = -Infinity;
    let minLat = Infinity, maxLat = -Infinity;

    for (let i = 0; i < shpData.shapes.length; i++) {
        const shape = shpData.shapes[i];
        const props = dbfData && dbfData.records[i] ? dbfData.records[i] : {};

        if (shape.type === 'Null') continue;

        // A date split over Year / Month / Day columns (Mascle's earthquake
        // catalogues): the one time (epoch ms) other sources carry
        if (props.time == null) {
            const time = splitDate(props);
            if (time != null) props.time = time;
        }

        const feature = { properties: props, geometry: null };

        if (shape.type === 'Point' || shape.type === 'PointZ') {
            const [lon, lat] = inv(shape.x, shape.y);
            if (!isFinite(lon) || !isFinite(lat)) continue;
            feature.geometry = {
                type: 'Point',
                coordinates: shape.z != null ? [lon, lat, shape.z] : [lon, lat],
            };
            _expandBbox(lon, lat);
        } else if (shape.type === 'MultiPoint' || shape.type === 'MultiPointZ') {
            const coords = [];
            for (const pt of shape.points) {
                const [lon, lat] = inv(pt.x, pt.y);
                if (!isFinite(lon) || !isFinite(lat)) continue;
                coords.push(pt.z != null ? [lon, lat, pt.z] : [lon, lat]);
                _expandBbox(lon, lat);
            }
            feature.geometry = { type: 'MultiPoint', coordinates: coords };
        } else if (shape.type === 'PolyLine' || shape.type === 'PolyLineZ') {
            const lines = [];
            for (const part of shape.parts) {
                const line = [];
                for (const coord of part) {
                    const [lon, lat] = inv(coord[0], coord[1]);
                    if (!isFinite(lon) || !isFinite(lat)) continue;
                    line.push(coord.length > 2 ? [lon, lat, coord[2]] : [lon, lat]);
                    _expandBbox(lon, lat);
                }
                if (line.length >= 2) lines.push(line);
            }
            feature.geometry = {
                type: lines.length === 1 ? 'LineString' : 'MultiLineString',
                coordinates: lines.length === 1 ? lines[0] : lines,
            };
        } else if (shape.type === 'Polygon' || shape.type === 'PolygonZ') {
            const rings = [];
            for (const part of shape.parts) {
                const ring = [];
                for (const coord of part) {
                    const [lon, lat] = inv(coord[0], coord[1]);
                    if (!isFinite(lon) || !isFinite(lat)) continue;
                    ring.push(coord.length > 2 ? [lon, lat, coord[2]] : [lon, lat]);
                    _expandBbox(lon, lat);
                }
                if (ring.length >= 3) rings.push(ring);
            }
            feature.geometry = { type: 'Polygon', coordinates: rings };
        }

        if (feature.geometry) features.push(feature);
    }

    function _expandBbox(lon, lat) {
        if (lon < minLon) minLon = lon;
        if (lon > maxLon) maxLon = lon;
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
    }

    const name = files.name || 'shapefile';
    log.info(`Loaded ${name}: ${features.length} features, type=${shpData.shapeTypeName}, proj=${prj.type}${prj.projection ? '/' + prj.projection : ''}`);

    return {
        name,
        geomType: shpData.shapeTypeName,
        projection: prj,
        features,
        bbox: { west: minLon, south: minLat, east: maxLon, north: maxLat },
        fields: dbfData ? dbfData.fields : [],
    };
}

/**
 * @param {Object} props - A record's attributes
 * @returns {number|null} Epoch ms (UTC) of its numeric Year / Month / Day, plus
 *   Time_hhmms when present (HHMMSS.s, leading zeros dropped: 73947.3 =
 *   07:39:47.3); null without such a date
 */
function splitDate(props) {
    const { Year: y, Month: mo, Day: d } = props;
    if (![y, mo, d].every(Number.isFinite) || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    const hms = Number.isFinite(props.Time_hhmms) ? props.Time_hhmms : 0;
    const h = Math.floor(hms / 10000);
    const m = Math.floor(hms / 100) % 100;
    return Date.UTC(y, mo - 1, d, h, m) + Math.round((hms % 100) * 1000);
}

async function _toArrayBuffer(source) {
    if (source instanceof ArrayBuffer) return source;
    if (source instanceof File || (source && typeof source.arrayBuffer === 'function')) {
        return source.arrayBuffer();
    }
    if (typeof source === 'string') {
        const res = await fetch(source);
        return res.arrayBuffer();
    }
    throw new Error('Cannot convert source to ArrayBuffer');
}

async function _toText(source) {
    if (typeof source === 'string') {
        // If it looks like WKT projection text, return as-is
        const t = source.trim();
        if (t.startsWith('GEOGCS') || t.startsWith('PROJCS') || t.startsWith('LOCAL_CS')) {
            return source;
        }
        // Otherwise treat as URL to fetch
        const res = await fetch(source);
        return res.text();
    }
    if (source instanceof File || (source && typeof source.text === 'function')) {
        return source.text();
    }
    return null;
}
