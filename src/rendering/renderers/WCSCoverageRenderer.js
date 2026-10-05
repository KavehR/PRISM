/**
 * WCSCoverageRenderer.js — OGC WCS gridded coverage.
 *
 * WCS GetCoverage returns numeric gridded data (Float32 elevation most
 * commonly). This renderer takes the decoded grid from GeoTIFFDecoder and
 * materialises it as a displaced plane (planar) or sphere segment
 * (spherical) with a gradient-coloured surface — same shader shape as the
 * IHO S-102 bathymetric surface, but self-contained (inline GLSL, no
 * dependency on prism-app.html-scoped helpers).
 *
 * Viewport-reactive (planar only): `setViewport(scaleX, scaleZ, lonMin,
 * lonMax, latMin, latMax)` is called from LayerSync on every viewport
 * change. The plane re-positions + re-scales against the clipped bbox.
 * Spherical mode bakes absolute sphere coords from the coverage's native
 * bbox, so no per-frame transform is needed.
 *
 * @license MIT
 */

import * as THREE from 'three';
import { createLogger } from '../../utils/Logger.js';
import { GLOBE_R } from '../../utils/CoordinateTransforms.js';
import { NODATA_SENTINEL } from '../../data/decoders/GeoTIFFDecoder.js';

const log = createLogger('WCSCoverageRenderer');

// Planar Y — sea level (S8 datum: Y=0), like WMS overlays: the coverage
// shows over sea and hides under land relief.
const DEFAULT_Y_SLOT = 0;

// Sphere radius for WCS coverages — just above WFS.
const WCS_SPHERE_R = GLOBE_R.wcs;
const DEG_TO_RAD = Math.PI / 180;

// Geometry tessellation caps. The displacement shader samples the
// elevation texture per-vertex, so resolution scales ~linearly with
// segment count. 256×256 is a good crisp-but-cheap default for 512×512
// → 1024×1024 input grids.
const MAX_SEGS = 256;

const DEFAULT_OPACITY = 0.95;
const DEFAULT_RESCALE_Y = 0.02;

const VERTEX_SHADER_PLANAR = /* glsl */ `
    uniform sampler2D elevationMap;
    uniform float elevMin;
    uniform float elevMax;
    uniform float rescaleY;
    uniform float noDataValue;
    uniform vec2 texSize;

    varying float vElevation;
    varying vec3 vNormal;

    void main() {
        float elev = texture2D(elevationMap, uv).r;
        bool isNoData = elev < (noDataValue + 1.0);
        float clamped = clamp(elev, elevMin, elevMax);
        vElevation = isNoData ? -1.0 : (clamped - elevMin) / max(1e-6, elevMax - elevMin);

        // PlaneGeometry is rotated -π/2 about X at mesh level, so the
        // geometry's local +Z corresponds to world +Y (up). Displacement
        // goes on position.z here — matches iho/surface.vert.glsl.
        vec3 pos = position;
        pos.z = isNoData ? 0.0 : clamped * rescaleY;

        float dx = 1.0 / texSize.x;
        float dy = 1.0 / texSize.y;
        float l = texture2D(elevationMap, uv - vec2(dx, 0.0)).r;
        float r = texture2D(elevationMap, uv + vec2(dx, 0.0)).r;
        float u = texture2D(elevationMap, uv - vec2(0.0, dy)).r;
        float d = texture2D(elevationMap, uv + vec2(0.0, dy)).r;
        if (l < noDataValue + 1.0) l = elev;
        if (r < noDataValue + 1.0) r = elev;
        if (u < noDataValue + 1.0) u = elev;
        if (d < noDataValue + 1.0) d = elev;

        vec3 normal = normalize(vec3((l - r) * rescaleY, 2.0, (u - d) * rescaleY));
        vNormal = normalMatrix * normal;

        gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
    }
`;

const VERTEX_SHADER_SPHERE = /* glsl */ `
    uniform sampler2D elevationMap;
    uniform float elevMin;
    uniform float elevMax;
    uniform float rescaleY;
    uniform float noDataValue;
    uniform vec2 texSize;
    uniform float sphereRadius;
    uniform float lonStart;
    uniform float lonLength;
    uniform float latStart;
    uniform float latLength;

    varying float vElevation;
    varying vec3 vNormal;

    vec3 uvToSphereDir(vec2 tc) {
        float lon = lonStart + tc.x * lonLength;
        float lat = latStart + tc.y * latLength;
        float cLat = cos(lat), sLat = sin(lat);
        float cLon = cos(lon), sLon = sin(lon);
        return vec3(cLat * sLon, sLat, cLat * cLon);
    }

    void main() {
        float elev = texture2D(elevationMap, uv).r;
        bool isNoData = elev < (noDataValue + 1.0);
        float clamped = clamp(elev, elevMin, elevMax);
        vElevation = isNoData ? -1.0 : (clamped - elevMin) / max(1e-6, elevMax - elevMin);

        vec3 dir = normalize(position);
        vec3 pos = position + dir * (isNoData ? 0.0 : clamped * rescaleY);

        float dx = 1.0 / texSize.x;
        float dy = 1.0 / texSize.y;
        float l = texture2D(elevationMap, uv - vec2(dx, 0.0)).r;
        float r = texture2D(elevationMap, uv + vec2(dx, 0.0)).r;
        float u_ = texture2D(elevationMap, uv - vec2(0.0, dy)).r;
        float d = texture2D(elevationMap, uv + vec2(0.0, dy)).r;
        if (l < noDataValue + 1.0) l = elev;
        if (r < noDataValue + 1.0) r = elev;
        if (u_ < noDataValue + 1.0) u_ = elev;
        if (d < noDataValue + 1.0) d = elev;
        float lv = clamp(l, elevMin, elevMax);
        float rv = clamp(r, elevMin, elevMax);
        float uv_ = clamp(u_, elevMin, elevMax);
        float dv_ = clamp(d, elevMin, elevMax);

        vec3 dirL = uvToSphereDir(uv - vec2(dx, 0.0));
        vec3 dirR = uvToSphereDir(uv + vec2(dx, 0.0));
        vec3 dirU = uvToSphereDir(uv - vec2(0.0, dy));
        vec3 dirD = uvToSphereDir(uv + vec2(0.0, dy));

        vec3 posL = dirL * (sphereRadius + lv * rescaleY);
        vec3 posR = dirR * (sphereRadius + rv * rescaleY);
        vec3 posU = dirU * (sphereRadius + uv_ * rescaleY);
        vec3 posD = dirD * (sphereRadius + dv_ * rescaleY);

        vec3 tangent = posR - posL;
        vec3 bitangent = posD - posU;
        vec3 normal = normalize(cross(tangent, bitangent));
        vNormal = normalMatrix * normal;

        gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
    }
`;

const FRAGMENT_SHADER = /* glsl */ `
    uniform sampler2D rampTexture;
    uniform float alphaMultiplier;

    varying float vElevation;
    varying vec3 vNormal;

    void main() {
        if (vElevation < 0.0) discard;
        vec4 color = texture2D(rampTexture, vec2(vElevation, 0.5));
        vec3 lightDir = normalize(vec3(0.5, 1.0, 0.3));
        float diffuse = max(dot(normalize(vNormal), lightDir), 0.0);
        color.rgb *= 0.3 + diffuse * 0.7;
        gl_FragColor = vec4(color.rgb, color.a * alphaMultiplier);
    }
`;

/**
 * Default Viridis-ish gradient — used when the renderer isn't given one
 * at construction time. 6 stops linearly interpolated into 256 texels.
 * @private
 */
function _makeDefaultGradient() {
    const W = 256;
    const d = new Uint8Array(W * 4);
    const STOPS = [
        [0.0, 68, 1, 84],
        [0.25, 59, 82, 139],
        [0.5, 33, 145, 140],
        [0.75, 94, 201, 98],
        [1.0, 253, 231, 37],
    ];
    for (let i = 0; i < W; i++) {
        const t = i / (W - 1);
        let a = STOPS[0],
            b = STOPS[STOPS.length - 1];
        for (let j = 0; j < STOPS.length - 1; j++) {
            if (t >= STOPS[j][0] && t <= STOPS[j + 1][0]) {
                a = STOPS[j];
                b = STOPS[j + 1];
                break;
            }
        }
        const f = b[0] === a[0] ? 0 : (t - a[0]) / (b[0] - a[0]);
        const p = i * 4;
        d[p] = Math.round(a[1] + (b[1] - a[1]) * f);
        d[p + 1] = Math.round(a[2] + (b[2] - a[2]) * f);
        d[p + 2] = Math.round(a[3] + (b[3] - a[3]) * f);
        d[p + 3] = 255;
    }
    const tex = new THREE.DataTexture(d, W, 1, THREE.RGBAFormat);
    tex.needsUpdate = true;
    return tex;
}

/**
 * Sphere-segment BufferGeometry over a geographic bbox. Duplicates the
 * shape used by WMSOverlayRenderer / IHO S-102 so the renderer stays
 * self-contained. UVs: u=west→east, v=south→north.
 * @private
 */
function _makeSphereSegment(west, east, south, north, wSegs, hSegs, radius) {
    const geom = new THREE.BufferGeometry();
    const nVW = wSegs + 1;
    const nVH = hSegs + 1;
    const count = nVW * nVH;
    const positions = new Float32Array(count * 3);
    const uvs = new Float32Array(count * 2);
    for (let j = 0; j < nVH; j++) {
        const v = j / hSegs;
        const lat = (south + v * (north - south)) * DEG_TO_RAD;
        const cLat = Math.cos(lat),
            sLat = Math.sin(lat);
        for (let i = 0; i < nVW; i++) {
            const u = i / wSegs;
            const lon = (west + u * (east - west)) * DEG_TO_RAD;
            const cLon = Math.cos(lon),
                sLon = Math.sin(lon);
            const idx = j * nVW + i;
            positions[idx * 3] = radius * cLat * sLon;
            positions[idx * 3 + 1] = radius * sLat;
            positions[idx * 3 + 2] = radius * cLat * cLon;
            uvs[idx * 2] = u;
            uvs[idx * 2 + 1] = v;
        }
    }
    const IndexArray = count > 65535 ? Uint32Array : Uint16Array;
    const indices = new IndexArray(wSegs * hSegs * 6);
    let io = 0;
    for (let j = 0; j < hSegs; j++) {
        for (let i = 0; i < wSegs; i++) {
            const a = j * nVW + i;
            const b = a + 1;
            const c = a + nVW;
            const d = c + 1;
            indices[io++] = a;
            indices[io++] = c;
            indices[io++] = b;
            indices[io++] = b;
            indices[io++] = c;
            indices[io++] = d;
        }
    }
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geom.setIndex(new THREE.BufferAttribute(indices, 1));
    return geom;
}

/**
 * Intersect a layer's native BBox with the current viewport BBox.
 * @private
 */
function _clipBBox(layerBBox, vpLonMin, vpLonMax, vpLatMin, vpLatMax) {
    const west = Math.max(layerBBox.west, vpLonMin);
    const east = Math.min(layerBBox.east, vpLonMax);
    const south = Math.max(layerBBox.south, vpLatMin);
    const north = Math.min(layerBBox.north, vpLatMax);
    if (east <= west || north <= south) return null;
    return { west, east, south, north };
}

export class WCSCoverageRenderer {
    /**
     * @param {THREE.Scene} scene
     * @param {Object} options
     * @param {string} options.coverageId
     * @param {{west, south, east, north}} options.bbox  — coverage native extent
     * @param {number} [options.opacity=0.95]
     * @param {number} [options.yPosition=0]
     * @param {string} [options.projection='planar']     — 'planar' | 'spherical'
     * @param {THREE.DataTexture} [options.gradient]     — optional initial gradient
     */
    constructor(scene, options = {}) {
        this.scene = scene;
        this.coverageId = options.coverageId || '';
        this.bbox = options.bbox || { west: -180, east: 180, south: -90, north: 90 };
        this.opacity = Number.isFinite(options.opacity) ? options.opacity : DEFAULT_OPACITY;
        this.yPosition = Number.isFinite(options.yPosition) ? options.yPosition : DEFAULT_Y_SLOT;
        this.projection = options.projection === 'spherical' ? 'spherical' : 'planar';

        this._vp = null;
        this._datasetVisible = true;
        this._elevTexture = null;
        this._gradientTexture = options.gradient || _makeDefaultGradient();
        this._ownsDefaultGradient = !options.gradient;

        // Grid metadata populated on the first setCoverage() call.
        this._nLon = 0;
        this._nLat = 0;
        this._elevMin = 0;
        this._elevMax = 1;
        this._nodataValue = NODATA_SENTINEL;

        this._planarMesh = null;
        this._planarMaterial = null;
        this._planarGeometry = null;

        this._sphereMesh = null;
        this._sphereMaterial = null;
        this._sphereGeometry = null;

        log.info(`WCSCoverageRenderer created for ${this.coverageId}`);
    }

    /**
     * Upload a decoded coverage grid and (re)build the display meshes.
     *
     * @param {{data: Float32Array, nLon: number, nLat: number, bbox: Object, nodataValue: number}} decoded
     */
    setCoverage(decoded) {
        if (!decoded?.data || !Number.isFinite(decoded.nLon) || !Number.isFinite(decoded.nLat)) {
            throw new Error('WCSCoverageRenderer.setCoverage: invalid decoded payload');
        }

        // Dispose prior meshes + texture before rebuilding.
        this._disposeMeshes();
        if (this._elevTexture) {
            this._elevTexture.dispose();
            this._elevTexture = null;
        }

        const { data, nLon, nLat, bbox, nodataValue } = decoded;
        this._nLon = nLon;
        this._nLat = nLat;
        this._nodataValue = Number.isFinite(nodataValue) ? nodataValue : NODATA_SENTINEL;
        if (bbox) this.bbox = bbox;

        // Compute value range over non-NoData pixels. Feeds elevMin/elevMax
        // uniforms AND the gradient editor downstream via the dataset's
        // valueRange metadata (panel writes that back in _importWcsDataset).
        let min = Number.POSITIVE_INFINITY;
        let max = Number.NEGATIVE_INFINITY;
        const threshold = this._nodataValue + 1.0;
        for (let i = 0; i < data.length; i++) {
            const v = data[i];
            if (v < threshold) continue; // NoData
            if (v < min) min = v;
            if (v > max) max = v;
        }
        if (!Number.isFinite(min) || !Number.isFinite(max) || min >= max) {
            min = 0;
            max = 1;
        }
        this._elevMin = min;
        this._elevMax = max;

        // Upload the elevation DataTexture — shared by planar + spherical.
        const elevTex = new THREE.DataTexture(data, nLon, nLat, THREE.RedFormat, THREE.FloatType);
        elevTex.minFilter = THREE.LinearFilter;
        elevTex.magFilter = THREE.LinearFilter;
        elevTex.wrapS = THREE.ClampToEdgeWrapping;
        elevTex.wrapT = THREE.ClampToEdgeWrapping;
        elevTex.needsUpdate = true;
        this._elevTexture = elevTex;

        this._buildPlanar();
        this._buildSphere();
        this._updateVisibility();
        this._updatePlanarPlacement();

        log.info(
            `WCSCoverage[${this.coverageId}] uploaded: ${nLon}×${nLat}, range=[${min.toFixed(3)}, ${max.toFixed(3)}]`
        );
    }

    /** Expose the decoded value range for the gradient editor. */
    getValueRange() {
        return { min: this._elevMin, max: this._elevMax };
    }

    _buildPlanar() {
        const aspect = Math.max(0.01, this._nLon / Math.max(1, this._nLat));
        const wSegs = Math.min(MAX_SEGS, Math.max(32, this._nLon));
        const hSegs = Math.max(32, Math.round(wSegs / aspect));
        this._planarGeometry = new THREE.PlaneGeometry(1, 1, wSegs, Math.min(MAX_SEGS, hSegs));

        this._planarMaterial = new THREE.ShaderMaterial({
            uniforms: {
                elevationMap: { value: this._elevTexture },
                rampTexture: { value: this._gradientTexture },
                elevMin: { value: this._elevMin },
                elevMax: { value: this._elevMax },
                rescaleY: { value: DEFAULT_RESCALE_Y },
                noDataValue: { value: this._nodataValue },
                texSize: { value: new THREE.Vector2(this._nLon, this._nLat) },
                alphaMultiplier: { value: this.opacity },
            },
            vertexShader: VERTEX_SHADER_PLANAR,
            fragmentShader: FRAGMENT_SHADER,
            side: THREE.DoubleSide,
            transparent: true,
            depthWrite: true,
        });

        this._planarMesh = new THREE.Mesh(this._planarGeometry, this._planarMaterial);
        this._planarMesh.rotation.x = -Math.PI / 2;
        this._planarMesh.position.y = this.yPosition;
        this._planarMesh.frustumCulled = false;
        this._planarMesh.name = `wcs-coverage-planar:${this.coverageId}`;
        this.scene.add(this._planarMesh);
    }

    _buildSphere() {
        const aspect = Math.max(
            0.01,
            (this.bbox.east - this.bbox.west) / Math.max(0.01, this.bbox.north - this.bbox.south)
        );
        const wSegs = Math.min(MAX_SEGS, Math.max(32, this._nLon));
        const hSegs = Math.min(MAX_SEGS, Math.max(16, Math.round(wSegs / aspect)));

        this._sphereGeometry = _makeSphereSegment(
            this.bbox.west,
            this.bbox.east,
            this.bbox.south,
            this.bbox.north,
            wSegs,
            hSegs,
            WCS_SPHERE_R
        );

        this._sphereMaterial = new THREE.ShaderMaterial({
            uniforms: {
                elevationMap: { value: this._elevTexture },
                rampTexture: { value: this._gradientTexture },
                elevMin: { value: this._elevMin },
                elevMax: { value: this._elevMax },
                rescaleY: { value: DEFAULT_RESCALE_Y * 0.00025 },
                noDataValue: { value: this._nodataValue },
                texSize: { value: new THREE.Vector2(this._nLon, this._nLat) },
                alphaMultiplier: { value: this.opacity },
                sphereRadius: { value: WCS_SPHERE_R },
                lonStart: { value: this.bbox.west * DEG_TO_RAD },
                lonLength: { value: (this.bbox.east - this.bbox.west) * DEG_TO_RAD },
                latStart: { value: this.bbox.south * DEG_TO_RAD },
                latLength: { value: (this.bbox.north - this.bbox.south) * DEG_TO_RAD },
            },
            vertexShader: VERTEX_SHADER_SPHERE,
            fragmentShader: FRAGMENT_SHADER,
            side: THREE.DoubleSide,
            transparent: true,
            depthWrite: true,
        });

        this._sphereMesh = new THREE.Mesh(this._sphereGeometry, this._sphereMaterial);
        this._sphereMesh.frustumCulled = false;
        this._sphereMesh.name = `wcs-coverage-sphere:${this.coverageId}`;
        this.scene.add(this._sphereMesh);
    }

    _disposeMeshes() {
        if (this._planarMesh) {
            this.scene.remove(this._planarMesh);
            this._planarGeometry?.dispose();
            this._planarMaterial?.dispose();
            this._planarMesh = null;
            this._planarGeometry = null;
            this._planarMaterial = null;
        }
        if (this._sphereMesh) {
            this.scene.remove(this._sphereMesh);
            this._sphereGeometry?.dispose();
            this._sphereMaterial?.dispose();
            this._sphereMesh = null;
            this._sphereGeometry = null;
            this._sphereMaterial = null;
        }
    }

    setViewport(scaleX, scaleZ, lonMin, lonMax, latMin, latMax) {
        this._vp = { scaleX, scaleZ, lonMin, lonMax, latMin, latMax };
        this._updatePlanarPlacement();
    }

    _updatePlanarPlacement() {
        const mesh = this._planarMesh;
        if (!mesh) return;
        const vp = this._vp;
        if (!vp) return;
        const clip = _clipBBox(this.bbox, vp.lonMin, vp.lonMax, vp.latMin, vp.latMax);
        if (!clip) {
            mesh.visible = false;
            return;
        }
        mesh.visible = this.projection === 'planar' && this._datasetVisible;

        const lonRange = vp.lonMax - vp.lonMin;
        const latRange = vp.latMax - vp.latMin;
        if (lonRange <= 0 || latRange <= 0) return;

        const clipCenterLon = (clip.west + clip.east) / 2;
        const clipCenterLat = (clip.south + clip.north) / 2;
        const normX = (clipCenterLon - vp.lonMin) / lonRange;
        const normY = (vp.latMax - clipCenterLat) / latRange;

        const sceneX = (normX - 0.5) * vp.scaleX;
        const sceneZ = (normY - 0.5) * vp.scaleZ;
        mesh.position.set(sceneX, this.yPosition, sceneZ);

        const spanX = (clip.east - clip.west) / lonRange;
        const spanY = (clip.north - clip.south) / latRange;
        // Geometry Z drives displacement; X/Y scale covers the clipped area.
        // The "Z" component of mesh.scale multiplies shader displacement —
        // we leave it at 1 so the rescaleY uniform alone controls vertical.
        mesh.scale.set(spanX * vp.scaleX, spanY * vp.scaleZ, 1);

        // UV window: only the portion of the coverage overlapping the
        // viewport should be sampled. The plane itself is unit-sized in UV
        // space though — we rely on clamp-to-edge + the shader's NoData
        // discard to handle overlap. More elaborate UV offsetting is v2.
    }

    _updateVisibility() {
        if (this._planarMesh) {
            this._planarMesh.visible = this.projection === 'planar' && this._datasetVisible;
        }
        if (this._sphereMesh) {
            this._sphereMesh.visible = this.projection === 'spherical' && this._datasetVisible;
        }
    }

    setOpacity(opacity) {
        this.opacity = Math.max(0, Math.min(1, Number(opacity) || 0));
        if (this._planarMaterial) this._planarMaterial.uniforms.alphaMultiplier.value = this.opacity;
        if (this._sphereMaterial) this._sphereMaterial.uniforms.alphaMultiplier.value = this.opacity;
    }

    setGradient(texture) {
        if (!texture) return;
        // Ownership: if we created the default gradient, dispose it before
        // swapping — user-supplied textures are the caller's responsibility.
        if (this._ownsDefaultGradient && this._gradientTexture !== texture) {
            try {
                this._gradientTexture.dispose();
            } catch {}
        }
        this._gradientTexture = texture;
        this._ownsDefaultGradient = false;
        if (this._planarMaterial) this._planarMaterial.uniforms.rampTexture.value = texture;
        if (this._sphereMaterial) this._sphereMaterial.uniforms.rampTexture.value = texture;
    }

    setElevationExaggeration(multiplier) {
        const m = Number(multiplier);
        if (!Number.isFinite(m)) return;
        if (this._planarMaterial) this._planarMaterial.uniforms.rescaleY.value = DEFAULT_RESCALE_Y * m;
        if (this._sphereMaterial) this._sphereMaterial.uniforms.rescaleY.value = DEFAULT_RESCALE_Y * 0.00025 * m;
    }

    setProjection(projection) {
        this.projection = projection === 'spherical' ? 'spherical' : 'planar';
        this._updateVisibility();
    }

    setVisible(visible) {
        this._datasetVisible = !!visible;
        this._updateVisibility();
    }

    dispose() {
        this._disposeMeshes();
        if (this._elevTexture) {
            try {
                this._elevTexture.dispose();
            } catch {}
            this._elevTexture = null;
        }
        if (this._ownsDefaultGradient && this._gradientTexture) {
            try {
                this._gradientTexture.dispose();
            } catch {}
        }
        this._gradientTexture = null;
        log.info(`WCSCoverageRenderer disposed for ${this.coverageId}`);
    }
}

export default WCSCoverageRenderer;
