/**
 * GeoPackageLoader.js — Browser-side OGC GeoPackage (.gpkg) parser.
 *
 * Uses sql.js (SQLite→WASM) to read the SQLite database, parses
 * gpkg_contents + gpkg_geometry_columns for layer discovery, then
 * reads feature tables and decodes GeoPackage WKB geometry blobs
 * into GeoJSON-like features with WGS84 lon/lat coordinates.
 *
 * Coordinates: EPSG:4326 and the undefined geographic system (srs_id 0) as
 * they are; any other system of gpkg_spatial_ref_sys placed on WGS 84
 * longitude/latitude by projections.js (proj4js), from its definition or
 * EPSG number.
 *
 * @license MIT
 */

import { createLogger } from '../../utils/Logger.js';
import { codeUrl } from '../../utils/appUrls.js';

const log = createLogger('GeoPackageLoader');

const SQL_WASM_URL = codeUrl('libs/sql.js/sql-wasm.js');
const WASM_URL = codeUrl('libs/sql.js/sql-wasm.wasm');

let _sqlPromise = null;

// ============================================================================
// sql.js lazy loader
// ============================================================================

function _ensureSqlJs() {
    if (_sqlPromise) return _sqlPromise;
    _sqlPromise = new Promise((resolve, reject) => {
        if (window.initSqlJs) {
            window.initSqlJs({ locateFile: () => WASM_URL }).then(resolve).catch(reject);
            return;
        }
        const script = document.createElement('script');
        script.src = SQL_WASM_URL;
        script.onload = () => {
            window.initSqlJs({ locateFile: () => WASM_URL }).then(resolve).catch(reject);
        };
        script.onerror = () => reject(new Error('Failed to load sql.js'));
        document.head.appendChild(script);
    });
    return _sqlPromise;
}

// ============================================================================
// GeoPackage WKB geometry decoder
// ============================================================================

/**
 * Parse a GeoPackage geometry blob (GP header + WKB).
 * Returns GeoJSON-like geometry object.
 */
function _parseGpkgGeom(blob) {
    if (!blob || blob.length < 8) return null;

    // GeoPackage binary header: "GP" + version + flags + srs_id + [envelope] + WKB
    const dv = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);

    if (blob[0] !== 0x47 || blob[1] !== 0x50) {
        // Not a GP header — try raw WKB
        return _parseWkb(dv, 0);
    }

    const flags = blob[3];
    const envelopeType = (flags >> 1) & 0x07;
    const byteOrder = flags & 0x01; // 0=big-endian, 1=little-endian (for envelope)
    const le = true; // GP srs_id is always little-endian per spec

    let offset = 8; // past magic(2) + version(1) + flags(1) + srs_id(4)

    // Skip envelope
    const envSizes = [0, 32, 48, 48, 64]; // bytes per envelope type
    offset += envSizes[envelopeType] || 0;

    return _parseWkb(dv, offset);
}

function _parseWkb(dv, offset) {
    if (offset + 5 > dv.byteLength) return null;

    const le = dv.getUint8(offset) === 1;
    offset += 1;
    let wkbType = le ? dv.getUint32(offset, true) : dv.getUint32(offset, false);
    offset += 4;

    // Handle ISO WKB types (e.g., 1001=PointZ, 2001=PointM, 3001=PointZM)
    // and EWKB (0x80000000 flag for SRID prefix)
    let hasZ = false;
    if (wkbType > 1000 && wkbType < 2000) { hasZ = true; wkbType -= 1000; }
    else if (wkbType > 2000 && wkbType < 3000) { wkbType -= 2000; }
    else if (wkbType > 3000 && wkbType < 4000) { hasZ = true; wkbType -= 3000; }
    // EWKB SRID flag
    if (wkbType & 0x20000000) { wkbType &= ~0x20000000; offset += 4; }
    if (wkbType & 0x80000000) { hasZ = true; wkbType &= ~0x80000000; }

    switch (wkbType) {
        case 1: return _readPoint(dv, offset, le, hasZ);
        case 2: return _readLineString(dv, offset, le, hasZ);
        case 3: return _readPolygon(dv, offset, le, hasZ);
        case 4: return _readMultiPoint(dv, offset, le, hasZ);
        case 5: return _readMultiLineString(dv, offset, le, hasZ);
        case 6: return _readMultiPolygon(dv, offset, le, hasZ);
        default:
            log.warn(`Unsupported WKB type: ${wkbType}`);
            return null;
    }
}

function _readCoord(dv, off, le, hasZ) {
    const x = dv.getFloat64(off, le);
    const y = dv.getFloat64(off + 8, le);
    if (hasZ) {
        const z = dv.getFloat64(off + 16, le);
        return { coord: [x, y, z], size: 24 };
    }
    return { coord: [x, y], size: 16 };
}

function _readCoordArray(dv, off, le, hasZ, count) {
    const coords = [];
    let pos = off;
    const step = hasZ ? 24 : 16;
    for (let i = 0; i < count; i++) {
        const x = dv.getFloat64(pos, le);
        const y = dv.getFloat64(pos + 8, le);
        if (hasZ) coords.push([x, y, dv.getFloat64(pos + 16, le)]);
        else coords.push([x, y]);
        pos += step;
    }
    return { coords, size: pos - off };
}

function _readPoint(dv, off, le, hasZ) {
    const { coord } = _readCoord(dv, off, le, hasZ);
    return { type: 'Point', coordinates: coord };
}

function _readLineString(dv, off, le, hasZ) {
    const numPoints = le ? dv.getUint32(off, true) : dv.getUint32(off, false);
    const { coords } = _readCoordArray(dv, off + 4, le, hasZ, numPoints);
    return { type: 'LineString', coordinates: coords };
}

function _readPolygon(dv, off, le, hasZ) {
    const numRings = le ? dv.getUint32(off, true) : dv.getUint32(off, false);
    off += 4;
    const rings = [];
    for (let r = 0; r < numRings; r++) {
        const numPoints = le ? dv.getUint32(off, true) : dv.getUint32(off, false);
        off += 4;
        const { coords, size } = _readCoordArray(dv, off, le, hasZ, numPoints);
        rings.push(coords);
        off += size;
    }
    return { type: 'Polygon', coordinates: rings };
}

function _readMultiPoint(dv, off, le, hasZ) {
    const num = le ? dv.getUint32(off, true) : dv.getUint32(off, false);
    off += 4;
    const coords = [];
    for (let i = 0; i < num; i++) {
        off += 1; // byte order
        off += 4; // wkb type
        const { coord, size } = _readCoord(dv, off, le, hasZ);
        coords.push(coord);
        off += size;
    }
    return { type: 'MultiPoint', coordinates: coords };
}

function _readMultiLineString(dv, off, le, hasZ) {
    const num = le ? dv.getUint32(off, true) : dv.getUint32(off, false);
    off += 4;
    const lines = [];
    for (let i = 0; i < num; i++) {
        off += 1; // byte order
        off += 4; // wkb type
        const numPts = le ? dv.getUint32(off, true) : dv.getUint32(off, false);
        off += 4;
        const { coords, size } = _readCoordArray(dv, off, le, hasZ, numPts);
        lines.push(coords);
        off += size;
    }
    return { type: 'MultiLineString', coordinates: lines };
}

function _readMultiPolygon(dv, off, le, hasZ) {
    const num = le ? dv.getUint32(off, true) : dv.getUint32(off, false);
    off += 4;
    const polygons = [];
    for (let i = 0; i < num; i++) {
        off += 1; // byte order
        off += 4; // wkb type
        const numRings = le ? dv.getUint32(off, true) : dv.getUint32(off, false);
        off += 4;
        const rings = [];
        for (let r = 0; r < numRings; r++) {
            const numPts = le ? dv.getUint32(off, true) : dv.getUint32(off, false);
            off += 4;
            const { coords, size } = _readCoordArray(dv, off, le, hasZ, numPts);
            rings.push(coords);
            off += size;
        }
        polygons.push(rings);
    }
    return { type: 'MultiPolygon', coordinates: polygons };
}

// ============================================================================
// High-level API
// ============================================================================

/**
 * List layers in a GeoPackage file.
 * @param {File|ArrayBuffer} source - .gpkg file
 * @returns {Promise<Array<{ name, geomType, srsId, featureCount, bbox }>>}
 */
export async function listGpkgLayers(source) {
    const SQL = await _ensureSqlJs();
    const buf = source instanceof ArrayBuffer ? source : await source.arrayBuffer();
    const db = new SQL.Database(new Uint8Array(buf));

    const layers = [];
    try {
        const contents = db.exec(
            `SELECT c.table_name, c.data_type, c.srs_id, c.min_x, c.min_y, c.max_x, c.max_y,
                    g.geometry_type_name
             FROM gpkg_contents c
             LEFT JOIN gpkg_geometry_columns g ON c.table_name = g.table_name
             WHERE c.data_type = 'features'`
        );
        if (contents.length > 0) {
            for (const row of contents[0].values) {
                const tbl = row[0];
                let count = 0;
                try {
                    const cr = db.exec(`SELECT COUNT(*) FROM "${tbl}"`);
                    count = cr[0]?.values[0][0] || 0;
                } catch { /* empty */ }
                layers.push({
                    name: tbl,
                    geomType: row[7] || 'UNKNOWN',
                    srsId: row[2],
                    bbox: { west: row[3], south: row[4], east: row[5], north: row[6] },
                    featureCount: count,
                });
            }
        }
    } finally {
        db.close();
    }
    return layers;
}

/**
 * Load a single layer from a GeoPackage as GeoJSON-like features.
 * @param {File|ArrayBuffer} source - .gpkg file
 * @param {string} layerName - table name from gpkg_contents
 * @param {Object} [options] - { maxFeatures }
 * @returns {Promise<{ name, features, geomType, bbox, fields }>}
 */
export async function loadGpkgLayer(source, layerName, options = {}) {
    const SQL = await _ensureSqlJs();
    const buf = source instanceof ArrayBuffer ? source : await source.arrayBuffer();
    const db = new SQL.Database(new Uint8Array(buf));

    try {
        // Get geometry column name and SRS
        const gcRes = db.exec(
            `SELECT column_name, geometry_type_name, srs_id FROM gpkg_geometry_columns WHERE table_name = '${layerName}'`
        );
        if (!gcRes.length || !gcRes[0].values.length) {
            throw new Error(`No geometry column found for layer "${layerName}"`);
        }
        const geomCol = gcRes[0].values[0][0];
        const geomType = gcRes[0].values[0][1];
        const srsId = gcRes[0].values[0][2];

        // The layer's system on WGS 84 longitude/latitude (a refusal throws, naming why)
        const inv = await _lonLatOf(db, srsId);

        // Get non-geometry columns for attribute extraction
        const colInfo = db.exec(`PRAGMA table_info("${layerName}")`);
        const allCols = colInfo[0].values.map(r => r[1]);
        const attrCols = allCols.filter(c => c !== geomCol && c !== 'fid');
        const fields = attrCols.map(c => ({ name: c }));

        // Read features
        const limit = options.maxFeatures ? `LIMIT ${options.maxFeatures}` : '';
        const selectCols = [`"${geomCol}"`, ...attrCols.map(c => `"${c}"`)].join(', ');
        const rows = db.exec(`SELECT ${selectCols} FROM "${layerName}" ${limit}`);

        const features = [];
        let minLon = Infinity, maxLon = -Infinity, minLat = Infinity, maxLat = -Infinity;

        if (rows.length > 0) {
            for (const row of rows[0].values) {
                const geomBlob = row[0];
                if (!geomBlob) continue;

                const rawGeom = _parseGpkgGeom(new Uint8Array(geomBlob));
                if (!rawGeom) continue;

                // Reproject coordinates
                const geometry = _reprojectGeom(rawGeom, inv);
                if (!geometry) continue;

                // Build properties
                const props = {};
                for (let i = 0; i < attrCols.length; i++) {
                    props[attrCols[i]] = row[i + 1];
                }

                // Expand bbox
                _visitCoords(geometry, (lon, lat) => {
                    if (lon < minLon) minLon = lon;
                    if (lon > maxLon) maxLon = lon;
                    if (lat < minLat) minLat = lat;
                    if (lat > maxLat) maxLat = lat;
                });

                features.push({ geometry, properties: props });
            }
        }

        log.info(`GeoPackage layer "${layerName}": ${features.length} features, geom=${geomType}, srs=${srsId}`);

        return {
            name: layerName,
            geomType,
            features,
            bbox: { west: minLon, south: minLat, east: maxLon, north: maxLat },
            fields,
        };
    } finally {
        db.close();
    }
}

// ============================================================================
// Projection helpers
// ============================================================================

/**
 * (x, y) → [lon, lat] of a layer's system: EPSG:4326 and the undefined
 * geographic system (0) as they are; another from gpkg_spatial_ref_sys, by
 * its definition (WKT), else its EPSG number.
 * @throws {Error} Undefined Cartesian coordinates (-1), or a system projections.js does not read
 */
async function _lonLatOf(db, srsId) {
    if (srsId === 4326 || srsId === 0) return (x, y) => [x, y];
    if (srsId === -1) throw new Error('coordinates in an undefined Cartesian system: not placed');
    const res = db.exec(
        `SELECT organization, organization_coordsys_id, definition FROM gpkg_spatial_ref_sys WHERE srs_id = ${srsId}`
    );
    const [organization, code, definition] = res[0]?.values[0] ?? [];
    const wkt = typeof definition === 'string' && definition.trim() && !/^undefined$/i.test(definition.trim());
    const epsg = /^epsg$/i.test(organization ?? '') && code > 0 ? code : null;
    if (!wkt && epsg === null) throw new Error(`system ${srsId}: no definition`);
    const { coordinateSystem } = await import('../projections.js');
    return coordinateSystem(wkt ? definition : epsg).toLonLat;
}

function _reprojectGeom(geom, inv) {
    if (!geom) return null;

    const reproj = (coords) => {
        if (typeof coords[0] === 'number') {
            const [lon, lat] = inv(coords[0], coords[1]);
            return coords.length > 2 ? [lon, lat, coords[2]] : [lon, lat];
        }
        return coords.map(reproj);
    };

    if (geom.type === 'Point') {
        return { type: 'Point', coordinates: reproj(geom.coordinates) };
    }

    // MultiPolygon: coordinates is [polygon[ring[coord]]]
    if (geom.type === 'MultiPolygon') {
        const polys = geom.coordinates.map(poly => poly.map(ring => ring.map(reproj)));
        // Flatten to single Polygon if only one
        if (polys.length === 1) return { type: 'Polygon', coordinates: polys[0] };
        return { type: 'MultiPolygon', coordinates: polys };
    }

    return { type: geom.type, coordinates: reproj(geom.coordinates) };
}

function _visitCoords(geom, fn) {
    const visit = (coords) => {
        if (typeof coords[0] === 'number') { fn(coords[0], coords[1]); return; }
        for (const c of coords) visit(c);
    };
    visit(geom.coordinates);
}
