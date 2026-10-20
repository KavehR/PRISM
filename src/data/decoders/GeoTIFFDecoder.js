/**
 * GeoTIFFDecoder.js — decode a GetCoverage TIFF response into a Float32
 * grid + geographic bounds for the 2-D field layer (WCS coverages).
 *
 * Wraps the vendored geotiff.js UMD bundle (libs/geotiff/geotiff.min.js)
 * which exposes `window.GeoTIFF` with `fromArrayBuffer(buf)` + per-image
 * `readRasters / getBoundingBox / getFileDirectory / getGDALNoData`. The
 * UMD is lazy-loaded via `<script>` injection on first decode so no
 * import-graph coupling leaks into the panel or adapter.
 *
 * Output shape:
 *
 *   {
 *     data: Float32Array,                                — row-major, nLat rows × nLon cols
 *     nLon, nLat,
 *     bbox: { west, south, east, north },
 *     nodataValue: number|null,                          — the GDAL_NODATA the file declares
 *     resolution: [number, number],                      — [dx, dy] in native CRS units
 *   }
 *
 * Non-Float32 rasters (Int16, Uint8, …) are normalised to Float32. Pixels
 * holding the declared GDAL_NODATA become NaN: the field layer gives no-data
 * its own value when it uploads the grid.
 *
 * @license MIT
 */

import { createLogger } from '../../utils/Logger.js';
import { codeUrl } from '../../utils/appUrls.js';

const log = createLogger('GeoTIFFDecoder');

const UMD_URL = codeUrl('libs/geotiff/geotiff.min.js');

let _umdLoadPromise = null;

/**
 * Load the UMD bundle once. Idempotent — subsequent calls return the same
 * promise even if the script tag is still resolving.
 * @returns {Promise<typeof globalThis.GeoTIFF>}
 */
function _ensureGeoTIFF() {
    if (typeof window === 'undefined') {
        return Promise.reject(new Error('GeoTIFFDecoder: window unavailable (non-browser env)'));
    }
    if (window.GeoTIFF) return Promise.resolve(window.GeoTIFF);
    if (_umdLoadPromise) return _umdLoadPromise;

    _umdLoadPromise = new Promise((resolve, reject) => {
        const existing = document.querySelector(`script[data-geotiff-umd="1"]`);
        const finish = () => {
            if (window.GeoTIFF) resolve(window.GeoTIFF);
            else reject(new Error('GeoTIFFDecoder: UMD loaded but window.GeoTIFF is missing'));
        };
        if (existing) {
            existing.addEventListener('load', finish, { once: true });
            existing.addEventListener('error', () => reject(new Error('GeoTIFF UMD failed to load')), {
                once: true,
            });
            return;
        }
        const s = document.createElement('script');
        s.src = UMD_URL;
        s.async = true;
        s.dataset.geotiffUmd = '1';
        s.addEventListener('load', finish, { once: true });
        s.addEventListener('error', () => reject(new Error('GeoTIFF UMD failed to load')), {
            once: true,
        });
        document.head.appendChild(s);
    });

    return _umdLoadPromise;
}

/**
 * Convert an arbitrary typed-array raster into a Float32Array, the declared
 * NoData entries NaN (a declared NaN already is). Exported for unit testing.
 * @private
 */
export function _normalizeToFloat32(raster, declaredNoData) {
    const n = raster.length;
    if (raster instanceof Float32Array && !Number.isFinite(declaredNoData)) return raster;

    const out = new Float32Array(n);
    if (Number.isFinite(declaredNoData)) {
        const asStored = Math.fround(declaredNoData);
        for (let i = 0; i < n; i++) {
            const v = raster[i];
            out[i] = v === declaredNoData || v === asStored ? NaN : v;
        }
    } else {
        for (let i = 0; i < n; i++) out[i] = raster[i];
    }
    return out;
}

/**
 * Extract {west,south,east,north} from a GeoTIFF image. Uses the image's
 * native `getBoundingBox()` — which reads ModelTiepoint + ModelPixelScale
 * (or ModelTransformation) from the GeoKey directory. When the image is
 * not georeferenced, returns null (caller must fall back to the WCS
 * GetCoverage subset request we sent).
 * @private
 */
function _extractBBox(image) {
    try {
        const b = image.getBoundingBox();
        if (!Array.isArray(b) || b.length < 4) return null;
        const [west, south, east, north] = b;
        if (![west, south, east, north].every(Number.isFinite)) return null;
        return { west, south, east, north };
    } catch {
        return null;
    }
}

/**
 * Extract pixel resolution [dx, dy] in native CRS units. Falls back to
 * computing it from the bbox + dimensions when `image.getResolution()`
 * throws (some images omit ModelPixelScale).
 * @private
 */
function _extractResolution(image, bbox, nLon, nLat) {
    try {
        const r = image.getResolution();
        if (Array.isArray(r) && r.length >= 2) {
            const [dx, dy] = r;
            if (Number.isFinite(dx) && Number.isFinite(dy)) return [Math.abs(dx), Math.abs(dy)];
        }
    } catch {
        /* fall through */
    }
    if (bbox && nLon > 0 && nLat > 0) {
        return [(bbox.east - bbox.west) / nLon, (bbox.north - bbox.south) / nLat];
    }
    return [0, 0];
}

/**
 * Extract GDAL_NODATA value from the TIFF directory. GDAL encodes it as
 * an ASCII string in tag 42113 ("GDAL_NODATA"). Returns null when the
 * tag is absent or unparseable.
 * @private
 */
function _extractGdalNoData(image) {
    try {
        if (typeof image.getGDALNoData === 'function') {
            const v = image.getGDALNoData();
            return Number.isFinite(v) ? v : null;
        }
    } catch {
        /* fall through */
    }
    try {
        const dir = image.getFileDirectory();
        const raw = dir?.GDAL_NODATA;
        if (typeof raw === 'string') {
            const v = parseFloat(raw.trim());
            return Number.isFinite(v) ? v : null;
        }
    } catch {
        /* fall through */
    }
    return null;
}

/**
 * Decode a GetCoverage TIFF arraybuffer.
 *
 * @param {ArrayBuffer} arrayBuffer
 * @param {Object} [opts]
 * @param {{west, south, east, north}} [opts.fallbackBbox] — used when the
 *   TIFF lacks georeferencing (caller passes the SUBSET bbox that was
 *   requested from GetCoverage).
 * @returns {Promise<{ data: Float32Array, nLon: number, nLat: number, bbox: {west, south, east, north}, nodataValue: number|null, resolution: [number, number], northUp: boolean }>}
 *   `data` rows are in file order: north first when `northUp`; no data NaN.
 */
export async function decodeCoverage(arrayBuffer, opts = {}) {
    if (!(arrayBuffer instanceof ArrayBuffer)) {
        throw new Error('GeoTIFFDecoder: decodeCoverage requires an ArrayBuffer');
    }
    const GeoTIFF = await _ensureGeoTIFF();

    const tiff = await GeoTIFF.fromArrayBuffer(arrayBuffer);
    const image = await tiff.getImage();
    const nLon = image.getWidth();
    const nLat = image.getHeight();
    if (!Number.isFinite(nLon) || !Number.isFinite(nLat) || nLon <= 0 || nLat <= 0) {
        throw new Error(`GeoTIFFDecoder: invalid image dimensions (${nLon}×${nLat})`);
    }

    const declaredNoData = _extractGdalNoData(image);

    // readRasters({ interleave: true }) returns a single typed array for a
    // one-band image; multi-band images come back as one interleaved array.
    // WCS single-band elevation is the v1 target — log a warning for
    // multi-band so upstream can fall back to band 0.
    const rasters = await image.readRasters({ interleave: true });
    const samplesPerPixel = image.getSamplesPerPixel();
    if (samplesPerPixel > 1) {
        log.warn(
            `GeoTIFFDecoder: multi-band image (${samplesPerPixel} bands), first band used`
        );
    }

    let raster;
    if (samplesPerPixel > 1) {
        const stride = samplesPerPixel;
        const n = nLon * nLat;
        raster = new Float32Array(n);
        for (let i = 0; i < n; i++) raster[i] = rasters[i * stride];
    } else {
        raster = rasters;
    }

    const data = _normalizeToFloat32(raster, declaredNoData);
    const bbox = _extractBBox(image) || opts.fallbackBbox || null;
    if (!bbox) {
        throw new Error('GeoTIFFDecoder: TIFF lacks georeferencing and no fallbackBbox provided');
    }

    const resolution = _extractResolution(image, bbox, nLon, nLat);
    const nodataValue = Number.isFinite(declaredNoData) ? declaredNoData : null;

    log.info(
        `GeoTIFF decoded: ${nLon}×${nLat}, bbox=[${bbox.west.toFixed(3)}, ${bbox.south.toFixed(
            3
        )}, ${bbox.east.toFixed(3)}, ${bbox.north.toFixed(3)}]${
            Number.isFinite(declaredNoData) ? `, noData=${declaredNoData}` : ''
        }`
    );

    return {
        data,
        nLon,
        nLat,
        bbox,
        nodataValue,
        resolution,
        northUp: _isNorthUp(image),
    };
}

/**
 * Whether the first raster row is the northern edge: the image's origin (where
 * row 0 starts) lies on the north side of its box. The sign of geotiff.js's y
 * resolution depends on the tags placing the image (positive for a north-up
 * ModelTransformation, EMODnet's), so it can't tell. No georeferencing: TIFF
 * rows run top to bottom.
 * @private
 */
function _isNorthUp(image) {
    try {
        const oy = image.getOrigin()[1];
        const [, south, , north] = image.getBoundingBox();
        if (Number.isFinite(oy) && north > south) return north - oy <= oy - south;
    } catch {
        /* not georeferenced */
    }
    return true;
}

export default decodeCoverage;
