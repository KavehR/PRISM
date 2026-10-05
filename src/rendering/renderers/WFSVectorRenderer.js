/**
 * WFSVectorRenderer.js — OGC WFS vector overlay.
 *
 * WFS is a vector service: GetFeature returns a GeoJSON (or GML) feature
 * collection. This renderer fetches the layer's full feature collection
 * once at import-time (bbox = feature type's native WGS84 bbox, capped
 * at MAX_FEATURES for v1), caches the decoded coordinates, and rebuilds
 * merged THREE.Points + THREE.LineSegments per geometry type:
 *
 *   - Point / MultiPoint        → one merged THREE.Points  (screen-space size)
 *   - LineString / MultiLineString → one merged THREE.LineSegments
 *   - Polygon / MultiPolygon    → outline-only via LineSegments (v1;
 *                                  filled via earcut is v2)
 *
 * Planar mode applies the same (lon, lat) → (normX, normY) → scene
 * position convention as CoastlineRenderer — viewport-normalized, clipped
 * to the current viewport. No network round-trip on pan/zoom: the cached
 * GeoJSON is re-projected against the new viewport extent.
 *
 * Spherical mode projects each vertex onto R = SPHERE_R so features hug
 * the globe without needing per-frame transforms.
 *
 * @license MIT
 */

import * as THREE from 'three';
import { createLogger } from '../../utils/Logger.js';
import { GLOBE_R } from '../../utils/CoordinateTransforms.js';
import { pickJsonOutputFormat } from '../../data/parsers/wfs/WfsCapabilitiesParser.js';

const log = createLogger('WFSVectorRenderer');

// Planar Y — sea level (S8 datum: Y=0), like WMS overlays. Features keep
// drawing on top (depthTest off).
const DEFAULT_Y_SLOT = 0;

// Sphere radius for WFS features — just above WMS so features
// sit flush on top of raster overlays without z-fighting.
const SPHERE_R = GLOBE_R.wfs;
const DEG_TO_RAD = Math.PI / 180;

// Hard-cap on how many features we download + render per import. Large
// feature collections blow the GPU budget and lock the main thread when
// parsed. v1 caps at MAX_FEATURES; overflow surfaces in the status line.
const MAX_FEATURES = 10000;

// Default screen-space point size (pixels) for Point/MultiPoint geometries.
const DEFAULT_POINT_SIZE = 6;
const DEFAULT_OPACITY = 1.0;
const DEFAULT_COLOR = 0xffd95a;

// Render order — sits above the WMS plane (999) so vector features win
// the z-order regardless of Y-slot precision noise.
const RENDER_ORDER = 1000;

/**
 * Push a single GeoJSON coordinate pair into the running arrays. Silently
 * drops entries that aren't finite numbers — WFS servers occasionally
 * emit `null` or NaN coordinates for gaps we'd otherwise NaN-propagate.
 * @private
 */
function _validPair(coord) {
    return Array.isArray(coord) && coord.length >= 2 && Number.isFinite(coord[0]) && Number.isFinite(coord[1]);
}

/**
 * Iterate a GeoJSON LineString/ring and emit consecutive segments as
 * (prev, curr) pairs into the target array. Skips segments where either
 * endpoint is invalid. Returns the number of segments appended.
 * @private
 */
function _pushLineSegments(line, outXY) {
    if (!Array.isArray(line) || line.length < 2) return 0;
    let emitted = 0;
    let prev = null;
    for (const pt of line) {
        if (!_validPair(pt)) {
            prev = null; // break the run when a point is unparseable
            continue;
        }
        if (prev) {
            outXY.push(prev[0], prev[1], pt[0], pt[1]);
            emitted++;
        }
        prev = pt;
    }
    return emitted;
}

/**
 * Walk a FeatureCollection and sort geometries into three flat lat/lon
 * arrays: pointsXY (one entry per point), linesXY (segment endpoint
 * pairs), polygonsXY (outline segment endpoint pairs — v1 outline-only).
 *
 * Returns { pointsXY, linesXY, polygonsXY, totalFeatures } with the raw
 * arrays stored as plain number[] so the caller can build typed arrays
 * after the full pass.
 * @private
 */
function _partitionFeatures(geojson) {
    const pointsXY = [];
    const linesXY = [];
    const polygonsXY = [];
    const features = Array.isArray(geojson?.features) ? geojson.features : [];
    let totalFeatures = 0;

    for (const feat of features) {
        const geom = feat?.geometry;
        if (!geom) continue;
        totalFeatures++;
        const type = geom.type;
        const coords = geom.coordinates;
        if (!coords) continue;

        if (type === 'Point') {
            if (_validPair(coords)) pointsXY.push(coords[0], coords[1]);
        } else if (type === 'MultiPoint') {
            for (const pt of coords) {
                if (_validPair(pt)) pointsXY.push(pt[0], pt[1]);
            }
        } else if (type === 'LineString') {
            _pushLineSegments(coords, linesXY);
        } else if (type === 'MultiLineString') {
            for (const line of coords) _pushLineSegments(line, linesXY);
        } else if (type === 'Polygon') {
            for (const ring of coords) _pushLineSegments(ring, polygonsXY);
        } else if (type === 'MultiPolygon') {
            for (const poly of coords) {
                for (const ring of poly) _pushLineSegments(ring, polygonsXY);
            }
        }
        // GeometryCollection is rare in WFS output — skip in v1.
    }

    return { pointsXY, linesXY, polygonsXY, totalFeatures };
}

/**
 * Build the GetFeature URL. Uses CRS84 (lon-first) when the server is
 * WFS 2.0.0 so the BBox + emitted GeoJSON coordinate order match our
 * expectation, falling back to EPSG:4326 for 1.1.0 (where that CRS was
 * already lon-first).
 * @private
 */
function _buildGetFeatureUrl(serverUrl, typeName, version, bbox, outputFormat, count) {
    const u = new URL(serverUrl);
    const params = u.searchParams;
    params.set('SERVICE', 'WFS');
    params.set('VERSION', version);
    params.set('REQUEST', 'GetFeature');
    // WFS 2.0.0 uses TYPENAMES (plural); 1.1.0 uses TYPENAME.
    if (version.startsWith('2')) {
        params.set('TYPENAMES', typeName);
        params.set('COUNT', String(count));
    } else {
        params.set('TYPENAME', typeName);
        params.set('MAXFEATURES', String(count));
    }
    params.set('OUTPUTFORMAT', outputFormat);
    // CRS84 (lon-first) for 2.0.0, EPSG:4326 for 1.1.0 (also lon-first).
    if (version.startsWith('2')) {
        params.set('SRSNAME', 'urn:ogc:def:crs:OGC:1.3:CRS84');
    } else {
        params.set('SRSNAME', 'EPSG:4326');
    }
    if (bbox) {
        const bboxStr = `${bbox.west},${bbox.south},${bbox.east},${bbox.north},urn:ogc:def:crs:OGC:1.3:CRS84`;
        params.set('BBOX', bboxStr);
    }
    return u.toString();
}

export class WFSVectorRenderer {
    /**
     * @param {THREE.Scene} scene
     * @param {Object} options
     * @param {string} options.serverUrl
     * @param {string} options.typeName
     * @param {string} [options.version='2.0.0']
     * @param {Object} options.bbox                   — { west, south, east, north }
     * @param {string[]} [options.outputFormats]      — server-advertised outputFormat list
     * @param {number} [options.opacity=1.0]
     * @param {number} [options.color=0xffd95a]
     * @param {number} [options.pointSize=6]          — screen-space pixels
     * @param {number} [options.yPosition=0]
     * @param {string} [options.projection='planar']  — 'planar' | 'spherical'
     */
    constructor(scene, options = {}) {
        this.scene = scene;
        this.serverUrl = options.serverUrl || '';
        this.typeName = options.typeName || '';
        this.version = options.version || '2.0.0';
        this.bbox = options.bbox || { west: -180, east: 180, south: -90, north: 90 };
        this.outputFormats = Array.isArray(options.outputFormats) ? options.outputFormats : [];
        this.opacity = Number.isFinite(options.opacity) ? options.opacity : DEFAULT_OPACITY;
        this.color = Number.isFinite(options.color) ? options.color : DEFAULT_COLOR;
        this.pointSize = Number.isFinite(options.pointSize) ? options.pointSize : DEFAULT_POINT_SIZE;
        this.yPosition = Number.isFinite(options.yPosition) ? options.yPosition : DEFAULT_Y_SLOT;
        this.projection = options.projection === 'spherical' ? 'spherical' : 'planar';

        this._vp = null; // { scaleX, scaleZ, lonMin, lonMax, latMin, latMax }
        this._datasetVisible = true;

        // Raw decoded lat/lon arrays from the last GetFeature response.
        // These feed all geometry rebuilds — both planar (viewport-
        // normalized) and spherical (per-vertex sphere projection).
        this._pointsXY = null; // Float64Array [lon, lat, lon, lat, ...]
        this._linesXY = null;
        this._polygonsXY = null;
        this._featureCount = 0;
        this._truncated = false;

        this._abortController = null;

        // Parent group so setVisible() / projection swaps touch one
        // transform rather than multiple meshes individually.
        this._group = new THREE.Group();
        this._group.name = `wfs-vector:${this.typeName}`;
        this._group.renderOrder = RENDER_ORDER;
        this._group.visible = this._datasetVisible;
        this.scene.add(this._group);

        // Materials — shared across planar + spherical meshes. Vector
        // overlays intentionally skip depth-test so they always draw
        // above the volume/DEM regardless of actual scene Y.
        this._lineMat = new THREE.LineBasicMaterial({
            color: this.color,
            transparent: true,
            opacity: this.opacity,
            depthTest: false,
            depthWrite: false,
        });
        this._polygonMat = new THREE.LineBasicMaterial({
            color: this.color,
            transparent: true,
            opacity: this.opacity,
            depthTest: false,
            depthWrite: false,
        });
        // Screen-space points — `sizeAttenuation:false` keeps size
        // constant in pixels regardless of camera distance.
        this._pointMat = new THREE.PointsMaterial({
            color: this.color,
            size: this.pointSize,
            sizeAttenuation: false,
            transparent: true,
            opacity: this.opacity,
            depthTest: false,
            depthWrite: false,
        });

        // Meshes lazily created when first geometry arrives. Tracking
        // them per-projection lets setProjection flip visibility without
        // rebuilding every geometry from scratch.
        this._planar = { points: null, lines: null, polys: null };
        this._spherical = { points: null, lines: null, polys: null };

        log.info(`WFSVectorRenderer created for ${this.typeName} (${this.version})`);
    }

    /**
     * Kick off the first GetFeature fetch. Returns a promise that
     * resolves with { featureCount, truncated } once the feature
     * collection is decoded and geometries are built, or rejects on
     * network / parse failure.
     */
    async loadFeatures() {
        const outputFormat = pickJsonOutputFormat(this.outputFormats) || 'application/json';
        const url = _buildGetFeatureUrl(
            this.serverUrl,
            this.typeName,
            this.version,
            this.bbox,
            outputFormat,
            MAX_FEATURES
        );

        if (this._abortController) {
            try {
                this._abortController.abort();
            } catch {}
        }
        const ctrl = new AbortController();
        this._abortController = ctrl;

        let geojson;
        try {
            const res = await fetch(url, {
                signal: ctrl.signal,
                headers: { Accept: 'application/json, application/geo+json, */*' },
            });
            if (!res.ok) {
                const body = await res.text().catch(() => '');
                const err = new Error(`WFS: ${url} → HTTP ${res.status}: ${res.statusText}`);
                err.queryUrl = url;
                err.httpStatus = res.status;
                err.responseBody = body.slice(0, 4096);
                throw err;
            }
            geojson = await res.json();
        } finally {
            if (this._abortController === ctrl) this._abortController = null;
        }

        const partitioned = _partitionFeatures(geojson);
        this._pointsXY = partitioned.pointsXY.length ? new Float64Array(partitioned.pointsXY) : null;
        this._linesXY = partitioned.linesXY.length ? new Float64Array(partitioned.linesXY) : null;
        this._polygonsXY = partitioned.polygonsXY.length ? new Float64Array(partitioned.polygonsXY) : null;
        this._featureCount = partitioned.totalFeatures;
        this._truncated = partitioned.totalFeatures >= MAX_FEATURES;

        this._rebuildGeometries();

        log.info(
            `WFS ${this.typeName}: ${this._featureCount} features (points=${
                partitioned.pointsXY.length / 2
            }, lineSegs=${partitioned.linesXY.length / 4}, polySegs=${partitioned.polygonsXY.length / 4})${
                this._truncated ? ' [TRUNCATED]' : ''
            }`
        );

        return { featureCount: this._featureCount, truncated: this._truncated };
    }

    /**
     * Rebuild both planar and spherical meshes from the cached decoded
     * arrays. Called once after `loadFeatures()` and again whenever the
     * viewport changes (planar needs re-normalization).
     * @private
     */
    _rebuildGeometries() {
        this._rebuildPlanar();
        this._rebuildSpherical();
        this._updateVisibility();
    }

    _rebuildPlanar() {
        this._disposePlanar();
        const vp = this._vp;
        if (!vp) return; // no viewport yet — nothing to draw

        const lonRange = vp.lonMax - vp.lonMin;
        const latRange = vp.latMax - vp.latMin;
        if (lonRange <= 0 || latRange <= 0) return;
        const epsilon = 0.0001;

        // Normalize (lon, lat) → (normX, normY) → scene (x, 0, z) using
        // the same convention as CoastlineRenderer: x = west→east normed,
        // y = north→south normed (inverted), then (norm - 0.5) * scale.
        const project = (lon, lat) => {
            const normX = (lon - vp.lonMin) / lonRange;
            const normY = (vp.latMax - lat) / latRange;
            if (normX < -epsilon || normX > 1 + epsilon || normY < -epsilon || normY > 1 + epsilon) {
                return null;
            }
            return [(normX - 0.5) * vp.scaleX, (normY - 0.5) * vp.scaleZ];
        };

        // Points mesh — merged into one Float32Array with [x, yPos, z, ...].
        if (this._pointsXY) {
            const src = this._pointsXY;
            const out = [];
            for (let i = 0; i < src.length; i += 2) {
                const p = project(src[i], src[i + 1]);
                if (!p) continue;
                out.push(p[0], 0, p[1]);
            }
            if (out.length) {
                const geom = new THREE.BufferGeometry();
                geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(out), 3));
                const mesh = new THREE.Points(geom, this._pointMat);
                mesh.frustumCulled = false;
                mesh.position.y = this.yPosition;
                mesh.renderOrder = RENDER_ORDER;
                this._group.add(mesh);
                this._planar.points = mesh;
            }
        }

        // Line segments mesh — each pair of decoded coords becomes a
        // (start, end) vertex pair. Points lying outside the viewport
        // turn their pair into a cull; we don't cull partially-visible
        // segments (keeps the line cleanly clipped by viewport edge).
        if (this._linesXY) {
            const src = this._linesXY;
            const out = [];
            for (let i = 0; i < src.length; i += 4) {
                const a = project(src[i], src[i + 1]);
                const b = project(src[i + 2], src[i + 3]);
                if (!a || !b) continue;
                out.push(a[0], 0, a[1], b[0], 0, b[1]);
            }
            if (out.length) {
                const geom = new THREE.BufferGeometry();
                geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(out), 3));
                const mesh = new THREE.LineSegments(geom, this._lineMat);
                mesh.frustumCulled = false;
                mesh.position.y = this.yPosition;
                mesh.renderOrder = RENDER_ORDER;
                this._group.add(mesh);
                this._planar.lines = mesh;
            }
        }

        if (this._polygonsXY) {
            const src = this._polygonsXY;
            const out = [];
            for (let i = 0; i < src.length; i += 4) {
                const a = project(src[i], src[i + 1]);
                const b = project(src[i + 2], src[i + 3]);
                if (!a || !b) continue;
                out.push(a[0], 0, a[1], b[0], 0, b[1]);
            }
            if (out.length) {
                const geom = new THREE.BufferGeometry();
                geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(out), 3));
                const mesh = new THREE.LineSegments(geom, this._polygonMat);
                mesh.frustumCulled = false;
                mesh.position.y = this.yPosition;
                mesh.renderOrder = RENDER_ORDER;
                this._group.add(mesh);
                this._planar.polys = mesh;
            }
        }
    }

    _rebuildSpherical() {
        this._disposeSpherical();

        const sphere = (lon, lat) => {
            const lonRad = lon * DEG_TO_RAD;
            const latRad = lat * DEG_TO_RAD;
            const cLat = Math.cos(latRad);
            return [
                SPHERE_R * cLat * Math.sin(lonRad),
                SPHERE_R * Math.sin(latRad),
                SPHERE_R * cLat * Math.cos(lonRad),
            ];
        };

        if (this._pointsXY) {
            const src = this._pointsXY;
            const out = new Float32Array((src.length / 2) * 3);
            let w = 0;
            for (let i = 0; i < src.length; i += 2) {
                const p = sphere(src[i], src[i + 1]);
                out[w++] = p[0];
                out[w++] = p[1];
                out[w++] = p[2];
            }
            const geom = new THREE.BufferGeometry();
            geom.setAttribute('position', new THREE.BufferAttribute(out, 3));
            const mesh = new THREE.Points(geom, this._pointMat);
            mesh.frustumCulled = false;
            mesh.renderOrder = RENDER_ORDER;
            this._group.add(mesh);
            this._spherical.points = mesh;
        }

        if (this._linesXY) {
            const src = this._linesXY;
            const out = new Float32Array((src.length / 2) * 3);
            let w = 0;
            for (let i = 0; i < src.length; i += 2) {
                const p = sphere(src[i], src[i + 1]);
                out[w++] = p[0];
                out[w++] = p[1];
                out[w++] = p[2];
            }
            const geom = new THREE.BufferGeometry();
            geom.setAttribute('position', new THREE.BufferAttribute(out, 3));
            const mesh = new THREE.LineSegments(geom, this._lineMat);
            mesh.frustumCulled = false;
            mesh.renderOrder = RENDER_ORDER;
            this._group.add(mesh);
            this._spherical.lines = mesh;
        }

        if (this._polygonsXY) {
            const src = this._polygonsXY;
            const out = new Float32Array((src.length / 2) * 3);
            let w = 0;
            for (let i = 0; i < src.length; i += 2) {
                const p = sphere(src[i], src[i + 1]);
                out[w++] = p[0];
                out[w++] = p[1];
                out[w++] = p[2];
            }
            const geom = new THREE.BufferGeometry();
            geom.setAttribute('position', new THREE.BufferAttribute(out, 3));
            const mesh = new THREE.LineSegments(geom, this._polygonMat);
            mesh.frustumCulled = false;
            mesh.renderOrder = RENDER_ORDER;
            this._group.add(mesh);
            this._spherical.polys = mesh;
        }
    }

    _disposePlanar() {
        for (const key of ['points', 'lines', 'polys']) {
            const m = this._planar[key];
            if (!m) continue;
            this._group.remove(m);
            m.geometry?.dispose?.();
            this._planar[key] = null;
        }
    }

    _disposeSpherical() {
        for (const key of ['points', 'lines', 'polys']) {
            const m = this._spherical[key];
            if (!m) continue;
            this._group.remove(m);
            m.geometry?.dispose?.();
            this._spherical[key] = null;
        }
    }

    /**
     * Accept the current viewport from LayerSync. Triggers a planar
     * rebuild (spherical meshes are viewport-independent).
     */
    setViewport(scaleX, scaleZ, lonMin, lonMax, latMin, latMax) {
        this._vp = { scaleX, scaleZ, lonMin, lonMax, latMin, latMax };
        // Cheap rebuild — just re-project cached arrays. No network.
        if (this._pointsXY || this._linesXY || this._polygonsXY) {
            this._rebuildPlanar();
            this._updateVisibility();
        }
    }

    setOpacity(opacity) {
        const v = Math.max(0, Math.min(1, Number(opacity) || 0));
        this.opacity = v;
        this._lineMat.opacity = v;
        this._polygonMat.opacity = v;
        this._pointMat.opacity = v;
    }

    setColor(color) {
        const hex = color instanceof THREE.Color ? color.getHex() : Number(color);
        if (!Number.isFinite(hex)) return;
        this.color = hex;
        this._lineMat.color.setHex(hex);
        this._polygonMat.color.setHex(hex);
        this._pointMat.color.setHex(hex);
    }

    setPointSize(px) {
        const v = Math.max(1, Math.min(30, Number(px) || DEFAULT_POINT_SIZE));
        this.pointSize = v;
        this._pointMat.size = v;
    }

    setProjection(projection) {
        this.projection = projection === 'spherical' ? 'spherical' : 'planar';
        this._updateVisibility();
    }

    setVisible(visible) {
        this._datasetVisible = !!visible;
        this._group.visible = this._datasetVisible;
        this._updateVisibility();
    }

    /**
     * Flip per-projection mesh visibility so only the active one draws.
     * Dataset-level visibility lives on the parent group, so this leaves
     * the group untouched and just walks the per-projection buckets.
     * @private
     */
    _updateVisibility() {
        const planarOn = this.projection === 'planar';
        for (const key of ['points', 'lines', 'polys']) {
            if (this._planar[key]) this._planar[key].visible = planarOn;
            if (this._spherical[key]) this._spherical[key].visible = !planarOn;
        }
    }

    dispose() {
        if (this._abortController) {
            try {
                this._abortController.abort();
            } catch {}
            this._abortController = null;
        }
        this._disposePlanar();
        this._disposeSpherical();
        if (this._group) {
            this.scene.remove(this._group);
        }
        this._lineMat?.dispose?.();
        this._polygonMat?.dispose?.();
        this._pointMat?.dispose?.();
        this._pointsXY = null;
        this._linesXY = null;
        this._polygonsXY = null;
        log.info(`WFSVectorRenderer disposed for ${this.typeName}`);
    }
}

export default WFSVectorRenderer;
