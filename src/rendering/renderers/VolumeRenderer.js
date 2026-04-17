/**
 * @module VolumeRenderer
 * @description GPU-accelerated volume renderer for 3D/4D scientific data
 *
 * Supports:
 * - Planar and spherical projection modes
 * - ISO-surface and MIP rendering
 * - SDF-based polygon clipping (lasso selection)
 * - Customizable color gradients
 * - Time series animation (4D)
 *
 * @maintainer AI-optimized - Key concepts:
 *   - Raycasting: GPU-based volume traversal
 *   - SDF clipping: Signed distance field for polygon clipping
 *   - Dual-sphere: Inner/outer radius for Earth shell
 *   - Trilinear: Optional high-quality interpolation
 *
 * @example
 * import { VolumeRenderer } from './VolumeRenderer.js';
 *
 * const renderer = new VolumeRenderer(scene, {
 *     projection: 'planar', // or 'spherical'
 *     steps: 300
 * });
 *
 * // Load volume data
 * renderer.setVolumeTexture(texture3D);
 * renderer.setGradientTexture(gradientTexture);
 *
 * // Configure rendering
 * renderer.setRangeMin(0.3);
 * renderer.setRangeMax(0.7);
 * renderer.setRenderMode('iso'); // or 'mip'
 *
 * @license MIT
 */

import * as THREE from 'three';
import { BaseRenderer, RendererState } from './BaseRenderer.js';
import { eventBus } from '../../utils/EventBus.js';
import { createLogger } from '../../utils/Logger.js';

const log = createLogger('VolumeRenderer');

// ============================================================================
// CONSTANTS
// ============================================================================

/**
 * Earth parameters for spherical projection
 */
export const EARTH_RADIUS_KM = 6371.0;
export const MAX_DEPTH_KM = 2815.5;
export const INNER_RADIUS = (EARTH_RADIUS_KM - MAX_DEPTH_KM) / EARTH_RADIUS_KM;

/**
 * Render modes
 * @enum {number}
 */
export const RenderMode = {
    ISO_SURFACE: 0,
    MIP: 1,
};

/**
 * Projection modes
 * @enum {string}
 */
export const ProjectionMode = {
    PLANAR: 'planar',
    SPHERICAL: 'spherical',
};

/**
 * Clip modes
 * @enum {number}
 */
export const ClipMode = {
    SUBTRACT: 0,
    ADD: 1,
};

// ============================================================================
// VOLUME RENDERER EVENTS
// ============================================================================

/**
 * Volume renderer specific events
 * @enum {string}
 */
export const VolumeRendererEvents = {
    PROJECTION_CHANGE: 'volume:projectionChange',
    RENDER_MODE_CHANGE: 'volume:renderModeChange',
    CLIPPING_UPDATE: 'volume:clippingUpdate',
    TEXTURE_UPDATE: 'volume:textureUpdate',
};

// ============================================================================
// VOLUME RENDERER CLASS
// ============================================================================

/**
 * GPU-accelerated volume renderer
 * @extends BaseRenderer
 */
export class VolumeRenderer extends BaseRenderer {
    /**
     * Create a VolumeRenderer
     * @param {THREE.Scene} scene - Three.js scene
     * @param {Object} [options={}] - Configuration options
     * @param {string} [options.projection='planar'] - Initial projection mode
     * @param {number} [options.steps=300] - Raymarching steps
     * @param {number} [options.opacity=1.0] - Volume opacity
     * @param {boolean} [options.trilinear=false] - Use trilinear interpolation
     */
    constructor(scene, options = {}) {
        super('volume', scene, options);

        /**
         * Current projection mode
         * @type {ProjectionMode}
         */
        this.projection = options.projection || ProjectionMode.PLANAR;

        /**
         * Planar mesh
         * @type {THREE.Mesh|null}
         */
        this.meshPlanar = null;

        /**
         * Spherical mesh
         * @type {THREE.Mesh|null}
         */
        this.meshSpherical = null;

        /**
         * Planar material
         * @type {THREE.RawShaderMaterial|null}
         */
        this.materialPlanar = null;

        /**
         * Spherical material
         * @type {THREE.RawShaderMaterial|null}
         */
        this.materialSpherical = null;

        /**
         * Volume 3D texture (planar viewport subset)
         * @type {THREE.Data3DTexture|null}
         */
        this.volumeTexture = null;

        /**
         * Spherical 3D texture (full world data for spherical projection)
         * @type {THREE.Data3DTexture|null}
         */
        this.sphericalTexture = null;

        /**
         * Gradient color texture
         * @type {THREE.Texture|null}
         */
        this.gradientTexture = null;

        /**
         * Rendering parameters
         * @type {Object}
         */
        this.params = {
            steps: options.steps || 300,
            opacity: options.opacity || 1.0,
            rangeMin: 0.0,
            rangeMax: 1.0,
            trilinear: options.trilinear || false,
            renderMode: RenderMode.ISO_SURFACE,
            lightIntensity: 1.0,
            ambientLight: 0.3,
            lightingIntensity: options.lightingIntensity !== undefined ? options.lightingIntensity : 1.0,
        };

        /**
         * Clipping parameters
         * @type {Object}
         */
        this.clipping = {
            values: [0.0, 0.0, 0.0, 1.0, 1.0, 1.0], // minX, minY, minZ, maxX, maxY, maxZ
            rotation: [0.0, 0.0, 0.0], // rotation around X, Y, Z
        };

        /**
         * SDF clipping state
         * @type {Object}
         */
        this.sdfClip = {
            enabled: false,
            mode: ClipMode.SUBTRACT,
            vertices: [],
            planeNormal: null,
            planePoint: null,
            depthMin: 0.0,
            depthMax: 1.0,
        };

        /**
         * Camera reference for uniforms
         * @type {THREE.Camera|null}
         */
        this.camera = null;
    }

    // ========================================================================
    // INITIALIZATION
    // ========================================================================

    /**
     * Initialize renderer resources
     * @param {THREE.Camera} camera - Camera for raycasting
     */
    init(camera) {
        log.time('init');

        this.camera = camera;
        this.initBase();

        // Create geometries
        const boxGeometry = new THREE.BoxGeometry(1, 1, 1);
        const sphereGeometry = new THREE.SphereGeometry(1.0, 64, 64);

        // Create materials (shaders will be loaded separately)
        this.createMaterials();

        // Create meshes
        this.meshPlanar = new THREE.Mesh(boxGeometry, this.materialPlanar);
        this.meshPlanar.name = 'volume-planar';
        // Scale to match world_temp_v7.html: (1.0, 0.5, 0.5)
        // After rotation, this gives: X=1.0 (width), Z=0.5 (depth), Y=0.5 (height)
        this.meshPlanar.scale.set(1.0, 0.5, 0.5);
        // Rotate 90° around X-axis so depth layers (Z) become vertical (Y)
        // This orients the data as a horizontal slab with depth stacking vertically
        this.meshPlanar.rotation.x = Math.PI / 2.0;
        this.meshPlanar.visible = this.projection === ProjectionMode.PLANAR;

        this.meshSpherical = new THREE.Mesh(sphereGeometry, this.materialSpherical);
        this.meshSpherical.name = 'volume-spherical';
        this.meshSpherical.visible = this.projection === ProjectionMode.SPHERICAL;
        this.meshSpherical.frustumCulled = false;

        // Add to scene
        this.addToScene(this.meshPlanar);
        this.addToScene(this.meshSpherical);

        // Track for disposal
        this.trackDisposable(boxGeometry);
        this.trackDisposable(sphereGeometry);
        this.trackDisposable(this.materialPlanar);
        this.trackDisposable(this.materialSpherical);

        this.state = RendererState.READY;
        log.timeEnd('init');
        log.info('Volume renderer initialized', { projection: this.projection });
    }

    /**
     * Create shader materials
     * @private
     */
    createMaterials() {
        // Detect mobile for reduced uniform limits (mobile GPUs typically have 256 vec4 max)
        const isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
        this._sdfMaxVertices = isMobile ? 32 : 256;

        const commonUniforms = {
            map: { value: null },
            gradientMap: { value: null },
            modelMatrix: { value: new THREE.Matrix4() }, // For fragment shader local-to-world transform
            cameraPos: { value: new THREE.Vector3() },
            cameraDirection: { value: new THREE.Vector3(0, 0, -1) },
            isOrthographic: { value: false },
            rangeMin: { value: 0.0 },
            rangeMax: { value: 1.0 },
            thresholdToMaterial: { value: false }, // Remap gradient to threshold range
            steps: { value: this.params.steps },
            clippingValues: { value: this.clipping.values },
            rotationValues: { value: this.clipping.rotation },
            Trilinear: { value: this.params.trilinear },
            lightingIntensity: { value: this.params.lightingIntensity || 1.0 },
            raycastMode: { value: this.params.renderMode },
            // SDF clipping uniforms
            sdfClipEnabled: { value: false },
            sdfClipMode: { value: 0 }, // 0 = subtract, 1 = add (keep only inside)
            sdfClipVertices: {
                value: Array(this._sdfMaxVertices)
                    .fill(null)
                    .map(() => new THREE.Vector3()),
            },
            sdfClipCount: { value: 0 },
            sdfClipRealVertexCount: { value: 0 }, // Real vertex count (excludes virtual vertices)
            sdfClipPlaneNormal: { value: new THREE.Vector3() },
            sdfClipPlanePoint: { value: new THREE.Vector3() },
            sdfClipDepthMin: { value: 0.0 },
            sdfClipDepthMax: { value: 1.0 },
            sdfCameraPosition: { value: new THREE.Vector3() },
            simpleClipEnabled: { value: false },
            simpleClipPlaneNormal: { value: new THREE.Vector3() },
            simpleClipPlaneConstant: { value: 0.0 },
        };

        // Planar material with additional uniforms
        this.materialPlanar = new THREE.RawShaderMaterial({
            glslVersion: THREE.GLSL3,
            side: THREE.DoubleSide,
            transparent: true,
            uniforms: {
                ...commonUniforms,
                threshold: { value: 0.5 },
                opacity: { value: this.params.opacity },
                Depth_Map: { value: false },
            },
            vertexShader: this.getPlanarVertexShader(),
            fragmentShader: this.getPlanarFragmentShader(),
        });

        // Spherical material with additional uniforms
        this.materialSpherical = new THREE.RawShaderMaterial({
            glslVersion: THREE.GLSL3,
            side: THREE.DoubleSide,
            transparent: true,
            uniforms: {
                ...commonUniforms,
                opacity: { value: this.params.opacity },
                innerRadius: { value: INNER_RADIUS },
                outerRadius: { value: 1.0 },
                lightIntensity: { value: this.params.lightIntensity },
                ambientLight: { value: this.params.ambientLight },
            },
            vertexShader: this.getSphericalVertexShader(),
            fragmentShader: this.getSphericalFragmentShader(),
        });
    }

    // ========================================================================
    // SHADER GETTERS (simplified inline versions)
    // ========================================================================

    getPlanarVertexShader() {
        return `
            in vec3 position;
            uniform mat4 modelMatrix;
            uniform mat4 modelViewMatrix;
            uniform mat4 projectionMatrix;
            uniform vec3 cameraPos;
            uniform vec3 cameraDirection;
            uniform bool isOrthographic;
            out vec3 vOrigin;
            out vec3 vDirection;
            void main() {
                vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
                if (isOrthographic) {
                    vOrigin = position;
                    vDirection = vec3(inverse(modelMatrix) * vec4(normalize(cameraDirection), 0.0)).xyz;
                } else {
                    vOrigin = vec3(inverse(modelMatrix) * vec4(cameraPos, 1.0)).xyz;
                    vDirection = position - vOrigin;
                }
                gl_Position = projectionMatrix * mvPosition;
            }
        `;
    }

    getPlanarFragmentShader() {
        // Fragment shader with ISO-surface and MIP modes, plus trilinear interpolation and SDF clipping
        return `
            precision highp float;
            precision highp sampler3D;
            in vec3 vOrigin;
            in vec3 vDirection;
            out vec4 color;
            uniform sampler3D map;
            uniform sampler2D gradientMap;
            uniform float rangeMin;
            uniform float rangeMax;
            uniform bool thresholdToMaterial; // Remap gradient to threshold range
            uniform float steps;
            uniform float opacity;
            uniform int raycastMode; // 0 = ISO-surface, 1 = MIP
            uniform bool Trilinear;  // Enable manual trilinear interpolation
            uniform float lightingIntensity; // 0 = flat color, 1 = full lighting
            uniform mat4 modelMatrix; // For local-to-world transform in SDF clipping

            // ============================================================================
            // SDF-BASED CLIPPING UNIFORMS
            // ============================================================================
            uniform bool sdfClipEnabled;
            uniform int sdfClipMode; // 0 = subtract, 1 = add
            uniform vec3 sdfClipVertices[${this._sdfMaxVertices}];
            uniform int sdfClipCount;
            uniform int sdfClipRealVertexCount;
            uniform vec3 sdfClipPlaneNormal;
            uniform vec3 sdfClipPlanePoint;
            uniform float sdfClipDepthMin;
            uniform float sdfClipDepthMax;
            uniform vec3 sdfCameraPosition;

            // Simple clipping plane (for 2-vertex mode)
            uniform bool simpleClipEnabled;
            uniform vec3 simpleClipPlaneNormal;
            uniform float simpleClipPlaneConstant;

            // Geographic clipping (bounding box)
            uniform float clippingValues[6]; // minX, minY, minZ, maxX, maxY, maxZ
            uniform float rotationValues[3]; // rotation around X, Y, Z
            const float PI = 3.14159265359;

            // Rotation functions for clipping
            vec3 rotateX(vec3 p, float angle) {
                float s = sin(angle);
                float c = cos(angle);
                return vec3(p.x, c * p.y + s * p.z, -s * p.y + c * p.z);
            }

            vec3 rotateY(vec3 p, float angle) {
                float s = sin(angle);
                float c = cos(angle);
                return vec3(c * p.x + s * p.y, -s * p.x + c * p.y, p.z);
            }

            vec3 rotateZ(vec3 p, float angle) {
                float s = sin(angle);
                float c = cos(angle);
                return vec3(c * p.x - s * p.z, p.y, s * p.x + c * p.z);
            }

            // Check if coordinate is within clipping bounds
            bool isClipped(vec3 coord) {
                vec3 center = vec3(0.5, 0.5, 0.5);
                vec3 pc = coord - center;

                pc = rotateZ(pc, PI * rotationValues[2]);
                pc = rotateY(pc, PI * rotationValues[1]);
                pc = rotateX(pc, PI * rotationValues[0]);
                pc += center;

                return (pc.x < clippingValues[0] || pc.y < clippingValues[1] || pc.z < clippingValues[2] ||
                        pc.x > clippingValues[3] || pc.y > clippingValues[4] || pc.z > clippingValues[5]);
            }

            // ============================================================================
            // SDF CLIPPING - CACHED VALUES (computed once per fragment)
            // ============================================================================
            vec3 g_perpDir1;
            vec3 g_perpDir2;
            vec3 g_clipBBoxMin;
            vec3 g_clipBBoxMax;
            vec2 g_polygonCentroid2D;
            bool g_clippingInitialized = false;

            // Initialize clipping (call once at start of main())
            void initClipping() {
                if (g_clippingInitialized || !sdfClipEnabled || sdfClipCount < 3) return;
                g_clippingInitialized = true;

                // Create 2D coordinate system on plane (ONCE, not per sample!)
                vec3 arbitrary = abs(sdfClipPlaneNormal.x) > 0.9
                    ? vec3(0.0, 1.0, 0.0)
                    : vec3(1.0, 0.0, 0.0);
                g_perpDir1 = normalize(cross(sdfClipPlaneNormal, arbitrary));
                g_perpDir2 = normalize(cross(sdfClipPlaneNormal, g_perpDir1));

                // Compute 2D centroid of polygon for epsilon bias
                g_polygonCentroid2D = vec2(0.0);
                int centroidVertexCount = (sdfClipRealVertexCount > 0) ? sdfClipRealVertexCount : sdfClipCount;
                for (int i = 0; i < centroidVertexCount; i++) {
                    vec3 relativeVertex = sdfClipVertices[i] - sdfClipPlanePoint;
                    float x = dot(relativeVertex, g_perpDir1);
                    float y = dot(relativeVertex, g_perpDir2);
                    g_polygonCentroid2D += vec2(x, y);
                }
                g_polygonCentroid2D /= float(centroidVertexCount);

                // Compute 3D bounding box
                g_clipBBoxMin = vec3(1e10);
                g_clipBBoxMax = vec3(-1e10);
                for (int i = 0; i < sdfClipCount; i++) {
                    g_clipBBoxMin = min(g_clipBBoxMin, sdfClipVertices[i]);
                    g_clipBBoxMax = max(g_clipBBoxMax, sdfClipVertices[i]);
                }

                // Extend bbox based on normal orientation:
                // - Axis-aligned normal (planar mode): extend BOTH directions (volume may be on either side)
                // - Diagonal normal (spherical mode): extend DIRECTIONALLY (tighter bbox, better culling)
                float extentAlongNormal = max(sdfClipDepthMax, 2.0);

                // Check if normal is axis-aligned (any component > 0.95 means planar mode)
                bool isAxisAligned = (abs(sdfClipPlaneNormal.x) > 0.95 ||
                                      abs(sdfClipPlaneNormal.y) > 0.95 ||
                                      abs(sdfClipPlaneNormal.z) > 0.95);

                if (isAxisAligned) {
                    // Planar mode: symmetric extension in both directions
                    vec3 normalExtent = abs(sdfClipPlaneNormal) * extentAlongNormal;
                    g_clipBBoxMin -= normalExtent;
                    g_clipBBoxMax += normalExtent;
                } else {
                    // Spherical mode: directional extension only (tighter bbox)
                    vec3 positiveExtent = max(sdfClipPlaneNormal, 0.0) * extentAlongNormal;
                    vec3 negativeExtent = max(-sdfClipPlaneNormal, 0.0) * extentAlongNormal;
                    g_clipBBoxMin -= negativeExtent;
                    g_clipBBoxMax += positiveExtent;
                }
            }

            // Point-in-polygon test with depth culling
            bool isInsideClippingPolygon(vec3 worldPoint) {
                // Early out 1: 3D bounding box test (CHEAPEST - 6 comparisons)
                if (worldPoint.x < g_clipBBoxMin.x || worldPoint.x > g_clipBBoxMax.x ||
                    worldPoint.y < g_clipBBoxMin.y || worldPoint.y > g_clipBBoxMax.y ||
                    worldPoint.z < g_clipBBoxMin.z || worldPoint.z > g_clipBBoxMax.z) {
                    return false;
                }

                // Early out 2: depth test (cheap - 1 dot product)
                // Use abs(depth) to handle both directions (spherical: forward, planar top: backward)
                float depth = dot(worldPoint - sdfClipPlanePoint, sdfClipPlaneNormal);
                if (abs(depth) > sdfClipDepthMax) return false;

                // Project to 2D using CACHED basis
                vec3 relativePoint = worldPoint - sdfClipPlanePoint;
                float px = dot(relativePoint, g_perpDir1);
                float py = dot(relativePoint, g_perpDir2);

                // EPSILON BIAS: Pull test point slightly toward centroid
                const float EPSILON_BIAS = 0.15;
                vec2 testPoint = vec2(px, py);
                vec2 toCentroid = g_polygonCentroid2D - testPoint;
                testPoint += toCentroid * EPSILON_BIAS;
                px = testPoint.x;
                py = testPoint.y;

                // Winding number test
                int windingNumber = 0;
                for (int i = 0; i < sdfClipCount; i++) {
                    int j = (i + 1) % sdfClipCount;
                    vec3 relativeVertexI = sdfClipVertices[i] - sdfClipPlanePoint;
                    vec3 relativeVertexJ = sdfClipVertices[j] - sdfClipPlanePoint;
                    float xi = dot(relativeVertexI, g_perpDir1);
                    float yi = dot(relativeVertexI, g_perpDir2);
                    float xj = dot(relativeVertexJ, g_perpDir1);
                    float yj = dot(relativeVertexJ, g_perpDir2);

                    float cross_val = (xj - xi) * (py - yi) - (px - xi) * (yj - yi);

                    if (yi <= py && yj > py && cross_val > 0.0) {
                        windingNumber += 1;
                    } else if (yj <= py && yi > py && cross_val < 0.0) {
                        windingNumber -= 1;
                    }
                }

                return abs(windingNumber) > 0;
            }

            // Ray-bbox intersection to skip samples outside clipping region
            // Ray is in local space, bbox is in world space
            vec2 rayClipIntersection(vec3 rayOrigin, vec3 rayDir, vec2 rayBounds) {
                // Transform ray to world space for intersection with world-space bbox
                vec3 worldRayOrigin = (modelMatrix * vec4(rayOrigin, 1.0)).xyz;
                vec3 worldRayDir = normalize(mat3(modelMatrix) * rayDir);

                vec3 invDir = 1.0 / worldRayDir;
                vec3 tmin_tmp = (g_clipBBoxMin - worldRayOrigin) * invDir;
                vec3 tmax_tmp = (g_clipBBoxMax - worldRayOrigin) * invDir;
                vec3 tmin = min(tmin_tmp, tmax_tmp);
                vec3 tmax = max(tmin_tmp, tmax_tmp);
                float tEnter = max(max(tmin.x, tmin.y), tmin.z);
                float tExit = min(min(tmax.x, tmax.y), tmax.z);

                if (tEnter > tExit || tExit < rayBounds.x || tEnter > rayBounds.y) {
                    return vec2(-1.0);
                }
                return vec2(max(tEnter, rayBounds.x), min(tExit, rayBounds.y));
            }
            // ============================================================================

            // Get gradient position based on thresholdToMaterial mode
            float getGradientPosition(float d) {
                if (thresholdToMaterial) {
                    // Remap data value to 0-1 within the threshold range
                    return clamp((d - rangeMin) / (rangeMax - rangeMin), 0.0, 1.0);
                }
                return d; // Use raw data value
            }

            vec2 hitBox(vec3 orig, vec3 dir) {
                vec3 box_min = vec3(-0.5);
                vec3 box_max = vec3(0.5);
                vec3 inv_dir = 1.0 / dir;
                vec3 tmin_tmp = (box_min - orig) * inv_dir;
                vec3 tmax_tmp = (box_max - orig) * inv_dir;
                vec3 tmin = min(tmin_tmp, tmax_tmp);
                vec3 tmax = max(tmin_tmp, tmax_tmp);
                float t0 = max(tmin.x, max(tmin.y, tmin.z));
                float t1 = min(tmax.x, min(tmax.y, tmax.z));
                return vec2(t0, t1);
            }

            // Manual trilinear interpolation - 8-sample blend (matches world_temp_v7.html)
            float trilinearSample(vec3 coord) {
                vec3 texSize = vec3(textureSize(map, 0));
                vec3 texelCoord = coord * texSize - 0.5;
                vec3 base = floor(texelCoord);
                vec3 frac = texelCoord - base;
                // Sample at texel boundaries (GPU bilinear will smooth these)
                vec3 baseTex = base / texSize;
                vec3 nextTex = (base + vec3(1.0)) / texSize;

                // 8 corner samples (each already bilinearly interpolated by GPU)
                float c000 = texture(map, baseTex).r;
                float c100 = texture(map, vec3(nextTex.x, baseTex.y, baseTex.z)).r;
                float c010 = texture(map, vec3(baseTex.x, nextTex.y, baseTex.z)).r;
                float c110 = texture(map, vec3(nextTex.x, nextTex.y, baseTex.z)).r;
                float c001 = texture(map, vec3(baseTex.x, baseTex.y, nextTex.z)).r;
                float c101 = texture(map, vec3(nextTex.x, baseTex.y, nextTex.z)).r;
                float c011 = texture(map, vec3(baseTex.x, nextTex.y, nextTex.z)).r;
                float c111 = texture(map, nextTex).r;

                // Trilinear blend
                float c00 = mix(c000, c100, frac.x);
                float c10 = mix(c010, c110, frac.x);
                float c01 = mix(c001, c101, frac.x);
                float c11 = mix(c011, c111, frac.x);
                float c0 = mix(c00, c10, frac.y);
                float c1 = mix(c01, c11, frac.y);
                return mix(c0, c1, frac.z);
            }

            // Sample function - uses trilinear if enabled, otherwise hardware filtering
            // Applies geographic clipping bounds
            float sampleVolume(vec3 coord) {
                // Apply geographic clipping - return -1.0 to ensure it's outside threshold range
                if (isClipped(coord)) {
                    return -1.0;
                }
                if (Trilinear) {
                    return trilinearSample(coord);
                }
                return texture(map, coord).r;
            }

            // Compute gradient-based normal for lighting
            vec3 computeNormal(vec3 coord) {
                float step = 0.01;
                float x = sampleVolume(coord + vec3(-step, 0.0, 0.0)) - sampleVolume(coord + vec3(step, 0.0, 0.0));
                float y = sampleVolume(coord + vec3(0.0, -step, 0.0)) - sampleVolume(coord + vec3(0.0, step, 0.0));
                float z = sampleVolume(coord + vec3(0.0, 0.0, -step)) - sampleVolume(coord + vec3(0.0, 0.0, step));
                return normalize(vec3(x, y, z));
            }

            void main() {
                vec3 rayDir = normalize(vDirection);
                vec2 bounds = hitBox(vOrigin, rayDir);
                if (bounds.x > bounds.y) discard;
                bounds.x = max(bounds.x, 0.0);

                // Simple clipping plane test (for 2-vertex mode)
                if (simpleClipEnabled) {
                    float d1 = dot(vOrigin, simpleClipPlaneNormal) + simpleClipPlaneConstant;
                    vec3 endPoint = vOrigin + bounds.y * rayDir;
                    float d2 = dot(endPoint, simpleClipPlaneNormal) + simpleClipPlaneConstant;
                    if (d1 < 0.0 && d2 < 0.0) {
                        discard;
                    }
                }

                // Initialize SDF clipping system ONCE per fragment
                if (sdfClipEnabled && sdfClipCount >= 3) {
                    initClipping();
                }

                // Compute ray-clipping intersection region ONCE
                vec2 clipRegion = vec2(-1.0);
                if (sdfClipEnabled && sdfClipCount >= 3) {
                    clipRegion = rayClipIntersection(vOrigin, rayDir, bounds);
                }

                vec3 p = vOrigin + bounds.x * rayDir;
                float delta = 1.0 / steps;

                if (raycastMode == 0) {
                    // ISO-SURFACE mode with SDF clipping
                    for (float t = bounds.x; t < bounds.y; t += delta) {
                        // Check clipping - always test when enabled
                        bool shouldRender = true;
                        if (sdfClipEnabled && sdfClipCount >= 3) {
                            // Transform local position to world space for polygon test
                            vec3 worldP = (modelMatrix * vec4(p, 1.0)).xyz;
                            bool isInside = isInsideClippingPolygon(worldP);
                            // Subtract mode (0): render if NOT inside polygon
                            // Add mode (1): render ONLY if inside polygon
                            shouldRender = (sdfClipMode == 0) ? !isInside : isInside;
                        }

                        if (shouldRender) {
                            float d = sampleVolume(p + 0.5);
                            if (d >= rangeMin && d <= rangeMax) {
                                float gradPos = getGradientPosition(d);
                                vec3 gradColor = texture(gradientMap, vec2(gradPos, 0.5)).rgb;
                                // Compute normal and apply lighting
                                vec3 N = computeNormal(p + 0.5);
                                vec3 L1 = normalize(vec3(-0.577, 0.577, 0.577));
                                vec3 L2 = normalize(vec3(-0.577, -0.577, -0.577));
                                float diff1 = max(dot(N, L1), 0.2);
                                float diff2 = max(dot(N, L2), 0.2);
                                // Blend between flat color (0) and lit color (1) based on intensity
                                vec3 litColor = (diff1 + diff2) * gradColor;
                                vec3 finalColor = mix(gradColor, litColor, lightingIntensity);
                                color = vec4(finalColor, opacity);
                                return;
                            }
                        }
                        p += rayDir * delta;
                    }
                    discard;
                } else {
                    // MIP mode with SDF clipping
                    vec4 accColor = vec4(0.0);
                    for (float t = bounds.x; t < bounds.y; t += delta) {
                        if (accColor.a > 0.98) break;

                        // Check clipping - always test when enabled
                        bool shouldRender = true;
                        if (sdfClipEnabled && sdfClipCount >= 3) {
                            // Transform local position to world space for polygon test
                            vec3 worldP = (modelMatrix * vec4(p, 1.0)).xyz;
                            bool isInside = isInsideClippingPolygon(worldP);
                            // Subtract mode (0): render if NOT inside polygon
                            // Add mode (1): render ONLY if inside polygon
                            shouldRender = (sdfClipMode == 0) ? !isInside : isInside;
                        }

                        if (shouldRender) {
                            float d = sampleVolume(p + 0.5);
                            if (d >= rangeMin && d <= rangeMax) {
                                float gradPos = getGradientPosition(d);
                                vec3 gradColor = texture(gradientMap, vec2(gradPos, 0.5)).rgb;
                                float alpha = opacity * 0.1;
                                accColor.rgb += (1.0 - accColor.a) * alpha * gradColor;
                                accColor.a += (1.0 - accColor.a) * alpha;
                            }
                        }
                        p += rayDir * delta;
                    }
                    if (accColor.a < 0.01) discard;
                    color = accColor;
                }
            }
        `;
    }

    getSphericalVertexShader() {
        return `
            in vec3 position;
            uniform mat4 modelMatrix;
            uniform mat4 modelViewMatrix;
            uniform mat4 projectionMatrix;
            uniform vec3 cameraPos;
            uniform vec3 cameraDirection;
            uniform bool isOrthographic;
            out vec3 vOrigin;
            out vec3 vDirection;
            void main() {
                vec4 worldPos = modelMatrix * vec4(position, 1.0);
                if (isOrthographic) {
                    vOrigin = worldPos.xyz;
                    vDirection = normalize(cameraDirection);
                } else {
                    vOrigin = cameraPos;
                    vDirection = worldPos.xyz - cameraPos;
                }
                gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
            }
        `;
    }

    getSphericalFragmentShader() {
        // Fragment shader with ISO-surface and MIP modes for spherical projection with SDF clipping
        return `
            precision highp float;
            precision highp sampler3D;
            in vec3 vOrigin;
            in vec3 vDirection;
            out vec4 color;
            uniform sampler3D map;
            uniform sampler2D gradientMap;
            uniform float rangeMin;
            uniform float rangeMax;
            uniform bool thresholdToMaterial; // Remap gradient to threshold range
            uniform float steps;
            uniform float opacity;
            uniform float innerRadius;
            uniform float outerRadius;
            uniform int raycastMode; // 0 = ISO-surface, 1 = MIP
            uniform bool Trilinear;  // Enable manual trilinear interpolation
            uniform float lightingIntensity; // 0 = flat color, 1 = full lighting
            uniform mat4 modelMatrix; // For local-to-world transform in SDF clipping

            // ============================================================================
            // SDF-BASED CLIPPING UNIFORMS
            // ============================================================================
            uniform bool sdfClipEnabled;
            uniform int sdfClipMode; // 0 = subtract, 1 = add
            uniform vec3 sdfClipVertices[${this._sdfMaxVertices}];
            uniform int sdfClipCount;
            uniform int sdfClipRealVertexCount;
            uniform vec3 sdfClipPlaneNormal;
            uniform vec3 sdfClipPlanePoint;
            uniform float sdfClipDepthMin;
            uniform float sdfClipDepthMax;
            uniform vec3 sdfCameraPosition;

            // Simple clipping plane (for 2-vertex mode)
            uniform bool simpleClipEnabled;
            uniform vec3 simpleClipPlaneNormal;
            uniform float simpleClipPlaneConstant;

            // Geographic clipping (bounding box)
            uniform float clippingValues[6]; // minX, minY, minZ, maxX, maxY, maxZ
            uniform float rotationValues[3]; // rotation around X, Y, Z
            const float PI = 3.14159265359;

            // Rotation functions for clipping
            vec3 rotateX(vec3 p, float angle) {
                float s = sin(angle);
                float c = cos(angle);
                return vec3(p.x, c * p.y + s * p.z, -s * p.y + c * p.z);
            }

            vec3 rotateY(vec3 p, float angle) {
                float s = sin(angle);
                float c = cos(angle);
                return vec3(c * p.x + s * p.y, -s * p.x + c * p.y, p.z);
            }

            vec3 rotateZ(vec3 p, float angle) {
                float s = sin(angle);
                float c = cos(angle);
                return vec3(c * p.x - s * p.z, p.y, s * p.x + c * p.z);
            }

            // Check if coordinate is within clipping bounds
            bool isClipped(vec3 coord) {
                vec3 center = vec3(0.5, 0.5, 0.5);
                vec3 pc = coord - center;

                pc = rotateZ(pc, PI * rotationValues[2]);
                pc = rotateY(pc, PI * rotationValues[1]);
                pc = rotateX(pc, PI * rotationValues[0]);
                pc += center;

                return (pc.x < clippingValues[0] || pc.y < clippingValues[1] || pc.z < clippingValues[2] ||
                        pc.x > clippingValues[3] || pc.y > clippingValues[4] || pc.z > clippingValues[5]);
            }

            // ============================================================================
            // SDF CLIPPING - CACHED VALUES (computed once per fragment)
            // ============================================================================
            vec3 g_perpDir1;
            vec3 g_perpDir2;
            vec3 g_clipBBoxMin;
            vec3 g_clipBBoxMax;
            vec2 g_polygonCentroid2D;
            bool g_clippingInitialized = false;

            // Initialize clipping (call once at start of main())
            void initClipping() {
                if (g_clippingInitialized || !sdfClipEnabled || sdfClipCount < 3) return;
                g_clippingInitialized = true;

                // Create 2D coordinate system on plane (ONCE, not per sample!)
                vec3 arbitrary = abs(sdfClipPlaneNormal.x) > 0.9
                    ? vec3(0.0, 1.0, 0.0)
                    : vec3(1.0, 0.0, 0.0);
                g_perpDir1 = normalize(cross(sdfClipPlaneNormal, arbitrary));
                g_perpDir2 = normalize(cross(sdfClipPlaneNormal, g_perpDir1));

                // Compute 2D centroid of polygon for epsilon bias
                g_polygonCentroid2D = vec2(0.0);
                int centroidVertexCount = (sdfClipRealVertexCount > 0) ? sdfClipRealVertexCount : sdfClipCount;
                for (int i = 0; i < centroidVertexCount; i++) {
                    vec3 relativeVertex = sdfClipVertices[i] - sdfClipPlanePoint;
                    float x = dot(relativeVertex, g_perpDir1);
                    float y = dot(relativeVertex, g_perpDir2);
                    g_polygonCentroid2D += vec2(x, y);
                }
                g_polygonCentroid2D /= float(centroidVertexCount);

                // Compute 3D bounding box
                g_clipBBoxMin = vec3(1e10);
                g_clipBBoxMax = vec3(-1e10);
                for (int i = 0; i < sdfClipCount; i++) {
                    g_clipBBoxMin = min(g_clipBBoxMin, sdfClipVertices[i]);
                    g_clipBBoxMax = max(g_clipBBoxMax, sdfClipVertices[i]);
                }

                // Extend bbox based on normal orientation:
                // - Axis-aligned normal (planar mode): extend BOTH directions (volume may be on either side)
                // - Diagonal normal (spherical mode): extend DIRECTIONALLY (tighter bbox, better culling)
                float extentAlongNormal = max(sdfClipDepthMax, 2.0);

                // Check if normal is axis-aligned (any component > 0.95 means planar mode)
                bool isAxisAligned = (abs(sdfClipPlaneNormal.x) > 0.95 ||
                                      abs(sdfClipPlaneNormal.y) > 0.95 ||
                                      abs(sdfClipPlaneNormal.z) > 0.95);

                if (isAxisAligned) {
                    // Planar mode: symmetric extension in both directions
                    vec3 normalExtent = abs(sdfClipPlaneNormal) * extentAlongNormal;
                    g_clipBBoxMin -= normalExtent;
                    g_clipBBoxMax += normalExtent;
                } else {
                    // Spherical mode: directional extension only (tighter bbox)
                    vec3 positiveExtent = max(sdfClipPlaneNormal, 0.0) * extentAlongNormal;
                    vec3 negativeExtent = max(-sdfClipPlaneNormal, 0.0) * extentAlongNormal;
                    g_clipBBoxMin -= negativeExtent;
                    g_clipBBoxMax += positiveExtent;
                }
            }

            // Point-in-polygon test with depth culling
            bool isInsideClippingPolygon(vec3 worldPoint) {
                // Early out 1: 3D bounding box test (CHEAPEST - 6 comparisons)
                if (worldPoint.x < g_clipBBoxMin.x || worldPoint.x > g_clipBBoxMax.x ||
                    worldPoint.y < g_clipBBoxMin.y || worldPoint.y > g_clipBBoxMax.y ||
                    worldPoint.z < g_clipBBoxMin.z || worldPoint.z > g_clipBBoxMax.z) {
                    return false;
                }

                // Early out 2: depth test (cheap - 1 dot product)
                // Use abs(depth) to handle both directions (spherical: forward, planar top: backward)
                float depth = dot(worldPoint - sdfClipPlanePoint, sdfClipPlaneNormal);
                if (abs(depth) > sdfClipDepthMax) return false;

                // Project to 2D using CACHED basis
                vec3 relativePoint = worldPoint - sdfClipPlanePoint;
                float px = dot(relativePoint, g_perpDir1);
                float py = dot(relativePoint, g_perpDir2);

                // EPSILON BIAS: Pull test point slightly toward centroid
                const float EPSILON_BIAS = 0.15;
                vec2 testPoint = vec2(px, py);
                vec2 toCentroid = g_polygonCentroid2D - testPoint;
                testPoint += toCentroid * EPSILON_BIAS;
                px = testPoint.x;
                py = testPoint.y;

                // Winding number test
                int windingNumber = 0;
                for (int i = 0; i < sdfClipCount; i++) {
                    int j = (i + 1) % sdfClipCount;
                    vec3 relativeVertexI = sdfClipVertices[i] - sdfClipPlanePoint;
                    vec3 relativeVertexJ = sdfClipVertices[j] - sdfClipPlanePoint;
                    float xi = dot(relativeVertexI, g_perpDir1);
                    float yi = dot(relativeVertexI, g_perpDir2);
                    float xj = dot(relativeVertexJ, g_perpDir1);
                    float yj = dot(relativeVertexJ, g_perpDir2);

                    float cross_val = (xj - xi) * (py - yi) - (px - xi) * (yj - yi);

                    if (yi <= py && yj > py && cross_val > 0.0) {
                        windingNumber += 1;
                    } else if (yj <= py && yi > py && cross_val < 0.0) {
                        windingNumber -= 1;
                    }
                }

                return abs(windingNumber) > 0;
            }

            // Ray-bbox intersection to skip samples outside clipping region
            // For SPHERICAL projection: ray is ALREADY in world space (no transform needed)
            vec2 rayClipIntersection(vec3 rayOrigin, vec3 rayDir, vec2 rayBounds) {
                // Ray is already in world space for spherical projection
                vec3 nRayDir = normalize(rayDir);
                vec3 invDir = 1.0 / nRayDir;
                vec3 tmin_tmp = (g_clipBBoxMin - rayOrigin) * invDir;
                vec3 tmax_tmp = (g_clipBBoxMax - rayOrigin) * invDir;
                vec3 tmin = min(tmin_tmp, tmax_tmp);
                vec3 tmax = max(tmin_tmp, tmax_tmp);
                float tEnter = max(max(tmin.x, tmin.y), tmin.z);
                float tExit = min(min(tmax.x, tmax.y), tmax.z);

                if (tEnter > tExit || tExit < rayBounds.x || tEnter > rayBounds.y) {
                    return vec2(-1.0);
                }
                return vec2(max(tEnter, rayBounds.x), min(tExit, rayBounds.y));
            }
            // ============================================================================

            // Get gradient position based on thresholdToMaterial mode
            float getGradientPosition(float d) {
                if (thresholdToMaterial) {
                    // Remap data value to 0-1 within the threshold range
                    return clamp((d - rangeMin) / (rangeMax - rangeMin), 0.0, 1.0);
                }
                return d; // Use raw data value
            }

            vec2 intersectSphere(vec3 origin, vec3 direction, float radius) {
                float a = dot(direction, direction);
                float b = 2.0 * dot(origin, direction);
                float c = dot(origin, origin) - radius * radius;
                float discriminant = b * b - 4.0 * a * c;
                if (discriminant < 0.0) return vec2(-1.0, -1.0);
                float sqrtDisc = sqrt(discriminant);
                return vec2((-b - sqrtDisc) / (2.0 * a), (-b + sqrtDisc) / (2.0 * a));
            }

            // Manual trilinear interpolation - 8-sample blend (matches world_temp_v7.html)
            float trilinearSample(vec3 coord) {
                vec3 texSize = vec3(textureSize(map, 0));
                vec3 texelCoord = coord * texSize - 0.5;
                vec3 base = floor(texelCoord);
                vec3 frac = texelCoord - base;
                // Sample at texel boundaries (GPU bilinear will smooth these)
                vec3 baseTex = base / texSize;
                vec3 nextTex = (base + vec3(1.0)) / texSize;

                // 8 corner samples (each already bilinearly interpolated by GPU)
                float c000 = texture(map, baseTex).r;
                float c100 = texture(map, vec3(nextTex.x, baseTex.y, baseTex.z)).r;
                float c010 = texture(map, vec3(baseTex.x, nextTex.y, baseTex.z)).r;
                float c110 = texture(map, vec3(nextTex.x, nextTex.y, baseTex.z)).r;
                float c001 = texture(map, vec3(baseTex.x, baseTex.y, nextTex.z)).r;
                float c101 = texture(map, vec3(nextTex.x, baseTex.y, nextTex.z)).r;
                float c011 = texture(map, vec3(baseTex.x, nextTex.y, nextTex.z)).r;
                float c111 = texture(map, nextTex).r;

                // Trilinear blend
                float c00 = mix(c000, c100, frac.x);
                float c10 = mix(c010, c110, frac.x);
                float c01 = mix(c001, c101, frac.x);
                float c11 = mix(c011, c111, frac.x);
                float c0 = mix(c00, c10, frac.y);
                float c1 = mix(c01, c11, frac.y);
                return mix(c0, c1, frac.z);
            }

            // Sample function - uses trilinear if enabled, otherwise hardware filtering
            // Applies geographic clipping bounds
            float sampleVolume(vec3 coord) {
                // Apply geographic clipping - return -1.0 to ensure it's outside threshold range
                if (isClipped(coord)) {
                    return -1.0;
                }
                if (Trilinear) {
                    return trilinearSample(coord);
                }
                return texture(map, coord).r;
            }

            // Compute gradient-based normal for lighting
            vec3 computeNormal(vec3 coord) {
                float step = 0.01;
                float x = sampleVolume(coord + vec3(-step, 0.0, 0.0)) - sampleVolume(coord + vec3(step, 0.0, 0.0));
                float y = sampleVolume(coord + vec3(0.0, -step, 0.0)) - sampleVolume(coord + vec3(0.0, step, 0.0));
                float z = sampleVolume(coord + vec3(0.0, 0.0, -step)) - sampleVolume(coord + vec3(0.0, 0.0, step));
                return normalize(vec3(x, y, z));
            }

            // Sample the shell at a given position - converts to lat/lon/depth texture coords
            vec4 sampleShell(vec3 pos) {
                float r = length(pos);
                float lat = asin(pos.y / r);
                float lon = atan(pos.x, pos.z);
                float x = (lon + 3.14159) / 6.28318;
                float y = 0.5 - (lat / 3.14159);
                float z = (outerRadius - r) / (outerRadius - innerRadius);

                float d = sampleVolume(vec3(x, y, z));
                if (d >= rangeMin && d <= rangeMax) {
                    float gradPos = getGradientPosition(d);
                    vec3 gradColor = texture(gradientMap, vec2(gradPos, 0.5)).rgb;
                    return vec4(gradColor, d);
                }
                return vec4(0.0);
            }

            void main() {
                vec3 rayDir = normalize(vDirection);
                vec2 outerHit = intersectSphere(vOrigin, rayDir, outerRadius);
                vec2 innerHit = intersectSphere(vOrigin, rayDir, innerRadius);

                // Check if ray misses outer sphere entirely
                if (outerHit.x > outerHit.y || outerHit.y < 0.0) discard;

                // Simple clipping plane test (for 2-vertex mode)
                if (simpleClipEnabled) {
                    float d1 = dot(vOrigin, simpleClipPlaneNormal) + simpleClipPlaneConstant;
                    vec3 endPoint = vOrigin + outerHit.y * rayDir;
                    float d2 = dot(endPoint, simpleClipPlaneNormal) + simpleClipPlaneConstant;
                    if (d1 < 0.0 && d2 < 0.0) {
                        discard;
                    }
                }

                // Initialize SDF clipping system ONCE per fragment
                if (sdfClipEnabled && sdfClipCount >= 3) {
                    initClipping();
                }

                // Determine ray segments through the hollow shell
                // Segment 1: from outer sphere entry to inner sphere entry (or outer exit if no inner hit)
                // Segment 2: from inner sphere exit to outer sphere exit (only if ray passes through inner sphere)
                float seg1Start = max(outerHit.x, 0.0);
                float seg1End = outerHit.y;
                float seg2Start = -1.0;
                float seg2End = -1.0;

                // Check if ray intersects inner sphere (empty core)
                bool hitsInnerSphere = (innerHit.x >= 0.0 && innerHit.x <= outerHit.y);

                if (hitsInnerSphere) {
                    // Ray passes through inner sphere - split into two segments
                    seg1End = innerHit.x;    // Stop first segment at inner sphere entry
                    seg2Start = innerHit.y;  // Start second segment at inner sphere exit
                    seg2End = outerHit.y;    // End at outer sphere exit

                    // Validate segments
                    if (seg1Start >= seg1End) { seg1Start = -1.0; seg1End = -1.0; }
                    if (seg2Start >= seg2End || seg2Start < 0.0) { seg2Start = -1.0; seg2End = -1.0; }
                }

                // If both segments are invalid, discard
                if (seg1Start < 0.0 && seg2Start < 0.0) discard;

                // Calculate step size based on total shell distance
                float totalDistance = 0.0;
                if (seg1Start >= 0.0) totalDistance += (seg1End - seg1Start);
                if (seg2Start >= 0.0) totalDistance += (seg2End - seg2Start);
                float delta = totalDistance / steps;

                // Compute ray-clipping intersection region ONCE
                vec2 clipRegion = vec2(-1.0);
                if (sdfClipEnabled && sdfClipCount >= 3) {
                    clipRegion = rayClipIntersection(vOrigin, rayDir, vec2(seg1Start, seg2End > 0.0 ? seg2End : seg1End));
                }

                // OPTIMIZATION: For subtract mode, if ray doesn't intersect clip region at all,
                // skip all clipping tests (everything renders). clipRegion.x < 0 means no intersection.
                bool skipClipTest = (sdfClipEnabled && sdfClipCount >= 3 && sdfClipMode == 0 && clipRegion.x < 0.0);

                if (raycastMode == 0) {
                    // ISO-SURFACE mode with SDF clipping

                    // March through first segment (front of shell)
                    if (seg1Start >= 0.0) {
                        for (float t = seg1Start; t < seg1End; t += delta) {
                            vec3 pos = vOrigin + t * rayDir;

                            // Check clipping - use clipRegion to skip tests outside clip bbox
                            bool shouldRender = true;
                            if (sdfClipEnabled && sdfClipCount >= 3 && !skipClipTest) {
                                // For subtract mode: only test if t is within clip region
                                // For add mode: must always test
                                if (sdfClipMode == 0 && (t < clipRegion.x || t > clipRegion.y)) {
                                    // Outside clip region in subtract mode - definitely render
                                    shouldRender = true;
                                } else {
                                    // pos is already in world space for spherical projection
                                    bool isInside = isInsideClippingPolygon(pos);
                                    shouldRender = (sdfClipMode == 0) ? !isInside : isInside;
                                }
                            }

                            if (shouldRender) {
                                vec4 samp = sampleShell(pos);
                                if (samp.a > 0.0) {
                                    color = vec4(samp.rgb, opacity);
                                    return;
                                }
                            }
                        }
                    }

                    // March through second segment (back of shell, after skipping core)
                    if (seg2Start >= 0.0) {
                        for (float t = seg2Start; t < seg2End; t += delta) {
                            vec3 pos = vOrigin + t * rayDir;

                            // Check clipping - use clipRegion to skip tests outside clip bbox
                            bool shouldRender = true;
                            if (sdfClipEnabled && sdfClipCount >= 3 && !skipClipTest) {
                                if (sdfClipMode == 0 && (t < clipRegion.x || t > clipRegion.y)) {
                                    shouldRender = true;
                                } else {
                                    bool isInside = isInsideClippingPolygon(pos);
                                    shouldRender = (sdfClipMode == 0) ? !isInside : isInside;
                                }
                            }

                            if (shouldRender) {
                                vec4 samp = sampleShell(pos);
                                if (samp.a > 0.0) {
                                    color = vec4(samp.rgb, opacity);
                                    return;
                                }
                            }
                        }
                    }

                    discard;
                } else {
                    // MIP mode with SDF clipping
                    vec4 accColor = vec4(0.0);

                    // March through first segment
                    if (seg1Start >= 0.0) {
                        for (float t = seg1Start; t < seg1End; t += delta) {
                            if (accColor.a > 0.98) break;
                            vec3 pos = vOrigin + t * rayDir;

                            // Check clipping - use clipRegion to skip tests outside clip bbox
                            bool shouldRender = true;
                            if (sdfClipEnabled && sdfClipCount >= 3 && !skipClipTest) {
                                if (sdfClipMode == 0 && (t < clipRegion.x || t > clipRegion.y)) {
                                    shouldRender = true;
                                } else {
                                    bool isInside = isInsideClippingPolygon(pos);
                                    shouldRender = (sdfClipMode == 0) ? !isInside : isInside;
                                }
                            }

                            if (shouldRender) {
                                vec4 samp = sampleShell(pos);
                                if (samp.a > 0.0) {
                                    float alpha = 0.1;
                                    accColor.rgb += (1.0 - accColor.a) * alpha * samp.rgb;
                                    accColor.a += (1.0 - accColor.a) * alpha;
                                }
                            }
                        }
                    }

                    // March through second segment (skip empty core)
                    if (seg2Start >= 0.0) {
                        for (float t = seg2Start; t < seg2End; t += delta) {
                            if (accColor.a > 0.98) break;
                            vec3 pos = vOrigin + t * rayDir;

                            // Check clipping - use clipRegion to skip tests outside clip bbox
                            bool shouldRender = true;
                            if (sdfClipEnabled && sdfClipCount >= 3 && !skipClipTest) {
                                if (sdfClipMode == 0 && (t < clipRegion.x || t > clipRegion.y)) {
                                    shouldRender = true;
                                } else {
                                    bool isInside = isInsideClippingPolygon(pos);
                                    shouldRender = (sdfClipMode == 0) ? !isInside : isInside;
                                }
                            }

                            if (shouldRender) {
                                vec4 samp = sampleShell(pos);
                                if (samp.a > 0.0) {
                                    float alpha = 0.1;
                                    accColor.rgb += (1.0 - accColor.a) * alpha * samp.rgb;
                                    accColor.a += (1.0 - accColor.a) * alpha;
                                }
                            }
                        }
                    }

                    if (accColor.a < 0.01) discard;
                    color = vec4(accColor.rgb, accColor.a * opacity);
                }
            }
        `;
    }

    // ========================================================================
    // RENDERING
    // ========================================================================

    /**
     * Update renderer with new data
     * @param {THREE.Data3DTexture} volumeTexture - 3D volume texture
     * @param {Object} [options={}] - Update options
     */
    render(volumeTexture, options = {}) {
        if (volumeTexture) {
            this.setVolumeTexture(volumeTexture);
        }
        this.needsUpdate = true;
    }

    /**
     * Update per-frame uniforms
     * @param {number} deltaTime - Time since last frame
     */
    update(deltaTime) {
        if (!this.camera || !this.isReady()) return;

        // Update camera uniforms
        const cameraPos = this.camera.position;
        const cameraDir = new THREE.Vector3();
        this.camera.getWorldDirection(cameraDir);
        const isOrtho = this.camera.isOrthographicCamera;

        // Update both materials with their respective mesh's modelMatrix
        const meshMaterialPairs = [
            { mesh: this.meshPlanar, mat: this.materialPlanar },
            { mesh: this.meshSpherical, mat: this.materialSpherical },
        ];

        meshMaterialPairs.forEach(({ mesh, mat }) => {
            if (mat && mesh) {
                mat.uniforms.cameraPos.value.copy(cameraPos);
                mat.uniforms.cameraDirection.value.copy(cameraDir);
                mat.uniforms.isOrthographic.value = isOrtho;
                mat.uniforms.sdfCameraPosition.value.copy(cameraPos);
                // Update modelMatrix for fragment shader (for local-to-world transform in clipping)
                mesh.updateMatrixWorld(true);
                mat.uniforms.modelMatrix.value.copy(mesh.matrixWorld);
            }
        });
    }

    // ========================================================================
    // TEXTURE MANAGEMENT
    // ========================================================================

    /**
     * Create a Data3DTexture with standard volume settings.
     * @param {Float32Array} data - Raw float data
     * @param {number} width
     * @param {number} height
     * @param {number} depth
     * @returns {THREE.Data3DTexture}
     */
    static _create3DTexture(data, width, height, depth) {
        const tex = new THREE.Data3DTexture(data, width, height, depth);
        tex.format = THREE.RedFormat;
        tex.type = THREE.FloatType;
        tex.minFilter = THREE.LinearFilter;
        tex.magFilter = THREE.LinearFilter;
        tex.unpackAlignment = 1;
        tex.needsUpdate = true;
        return tex;
    }

    /**
     * Apply a texture to both materials without changing stored references.
     * @param {THREE.Data3DTexture} texture
     * @private
     */
    _applyTextureToMaterials(texture) {
        if (this.materialPlanar) {
            this.materialPlanar.uniforms.map.value = texture;
        }
        if (this.materialSpherical) {
            this.materialSpherical.uniforms.map.value = texture;
        }
        eventBus.emit(VolumeRendererEvents.TEXTURE_UPDATE, { type: 'volume' });
    }

    /**
     * Set volume 3D texture (stores as planar texture + applies to materials)
     * @param {THREE.Data3DTexture} texture - 3D texture
     */
    setVolumeTexture(texture) {
        this.volumeTexture = texture;
        this._applyTextureToMaterials(texture);
    }

    /**
     * Set the spherical 3D texture slot. Applies to materials only when the
     * current projection is spherical — in planar mode it stays parked so
     * switching projections picks it up via applyProjectionTexture().
     *
     * Symmetric to setVolumeTexture(). Used by the active-dataset handler
     * when swapping textures between volumetric datasets (Session 5).
     *
     * @param {THREE.Data3DTexture} texture
     */
    setSphericalTexture(texture) {
        this.sphericalTexture = texture;
        if (this.projection === ProjectionMode.SPHERICAL) {
            this._applyTextureToMaterials(texture);
        }
    }

    /**
     * Create and store the planar viewport texture. Also applies to materials.
     * @param {Float32Array} data - Viewport subset data
     * @param {number} width
     * @param {number} height
     * @param {number} depth
     * @returns {THREE.Data3DTexture}
     */
    createPlanarTexture(data, width, height, depth) {
        const tex = VolumeRenderer._create3DTexture(data, width, height, depth);
        this.setVolumeTexture(tex);
        return tex;
    }

    /**
     * Create and store the spherical (full-world) texture. Does NOT apply to materials.
     * @param {Float32Array} data - Full world data
     * @param {number} width
     * @param {number} height
     * @param {number} depth
     * @returns {THREE.Data3DTexture}
     */
    createSphericalTexture(data, width, height, depth) {
        this.sphericalTexture = VolumeRenderer._create3DTexture(data, width, height, depth);
        return this.sphericalTexture;
    }

    /**
     * Apply the correct stored texture for the given projection mode.
     * Does NOT change this.volumeTexture — only switches which texture is active on materials.
     * @param {string} mode - 'planar' or 'spherical'
     */
    applyProjectionTexture(mode) {
        if (mode === 'spherical' && this.sphericalTexture) {
            this._applyTextureToMaterials(this.sphericalTexture);
        } else if (mode === 'planar' && this.volumeTexture) {
            this._applyTextureToMaterials(this.volumeTexture);
        }
    }

    // ========================================================================
    // CONFIGURATION
    // ========================================================================

    /**
     * Set gradient color texture
     * @param {THREE.Texture} texture - 1D gradient texture
     */
    setGradientTexture(texture) {
        this.gradientTexture = texture;
        if (this.materialPlanar) {
            this.materialPlanar.uniforms.gradientMap.value = texture;
        }
        if (this.materialSpherical) {
            this.materialSpherical.uniforms.gradientMap.value = texture;
        }
        eventBus.emit(VolumeRendererEvents.TEXTURE_UPDATE, { type: 'gradient' });
    }

    /**
     * Set projection mode
     * @param {ProjectionMode} mode - Projection mode
     */
    /**
     * Set dataset visibility flag (called from app visibility handler)
     * @param {boolean} visible
     */
    setDatasetVisible(visible) {
        this._datasetVisible = visible;
        if (this.meshPlanar) {
            this.meshPlanar.visible = visible && this.projection === ProjectionMode.PLANAR;
        }
        if (this.meshSpherical) {
            this.meshSpherical.visible = visible && this.projection === ProjectionMode.SPHERICAL;
        }
    }

    setProjection(mode) {
        this.projection = mode;
        const vis = this._datasetVisible !== false; // default true if not set
        if (this.meshPlanar) {
            this.meshPlanar.visible = vis && mode === ProjectionMode.PLANAR;
        }
        if (this.meshSpherical) {
            this.meshSpherical.visible = vis && mode === ProjectionMode.SPHERICAL;
        }
        eventBus.emit(VolumeRendererEvents.PROJECTION_CHANGE, { mode });
        log.info('Projection changed', { mode });
    }

    /**
     * Set render mode
     * @param {RenderMode|string} mode - Render mode (0/'iso' or 1/'mip')
     */
    setRenderMode(mode) {
        const modeValue = typeof mode === 'string' ? (mode === 'iso' ? RenderMode.ISO_SURFACE : RenderMode.MIP) : mode;

        this.params.renderMode = modeValue;
        [this.materialPlanar, this.materialSpherical].forEach((mat) => {
            if (mat) mat.uniforms.raycastMode.value = modeValue;
        });
        eventBus.emit(VolumeRendererEvents.RENDER_MODE_CHANGE, { mode: modeValue });
    }

    /**
     * Set range minimum
     * @param {number} value - Minimum value (0-1)
     */
    setRangeMin(value) {
        this.params.rangeMin = value;
        [this.materialPlanar, this.materialSpherical].forEach((mat) => {
            if (mat) mat.uniforms.rangeMin.value = value;
        });
    }

    /**
     * Set range maximum
     * @param {number} value - Maximum value (0-1)
     */
    setRangeMax(value) {
        this.params.rangeMax = value;
        [this.materialPlanar, this.materialSpherical].forEach((mat) => {
            if (mat) mat.uniforms.rangeMax.value = value;
        });
    }

    /**
     * Set raymarching steps
     * @param {number} steps - Number of steps
     */
    setSteps(steps) {
        this.params.steps = steps;
        [this.materialPlanar, this.materialSpherical].forEach((mat) => {
            if (mat) mat.uniforms.steps.value = steps;
        });
    }

    /**
     * Enable/disable trilinear interpolation
     * @param {boolean} enabled - Whether to use trilinear
     */
    setTrilinear(enabled) {
        this.params.trilinear = enabled;
        [this.materialPlanar, this.materialSpherical].forEach((mat) => {
            if (mat) mat.uniforms.Trilinear.value = enabled;
        });
    }

    /**
     * Set lighting intensity for ISO-surface mode
     * @param {number} intensity - 0 = flat color, 1 = full lighting
     */
    setLightingIntensity(intensity) {
        this.params.lightingIntensity = intensity;
        [this.materialPlanar, this.materialSpherical].forEach((mat) => {
            if (mat) mat.uniforms.lightingIntensity.value = intensity;
        });
    }

    /**
     * Set threshold to material mode
     * When enabled, gradient is remapped to only cover the threshold range
     * @param {boolean} enabled - Whether to enable threshold to material mapping
     */
    setThresholdToMaterial(enabled) {
        this.params.thresholdToMaterial = enabled;
        [this.materialPlanar, this.materialSpherical].forEach((mat) => {
            if (mat) mat.uniforms.thresholdToMaterial.value = enabled;
        });
    }

    /**
     * Set interpolation mode
     * @param {string} mode - 'nearest', 'bilinear', or 'trilinear'
     * @param {THREE.Data3DTexture} [texture] - Optional texture to update (uses volumeTexture if not provided)
     */
    setInterpolation(mode, texture = null) {
        const tex = texture || this.volumeTexture;

        switch (mode) {
            case 'nearest':
                // Nearest neighbor - no interpolation
                if (tex) {
                    tex.minFilter = THREE.NearestFilter;
                    tex.magFilter = THREE.NearestFilter;
                    tex.needsUpdate = true;
                }
                this.setTrilinear(false);
                break;

            case 'bilinear':
                // Bilinear - GPU hardware filtering (linear in XY, nearest in Z)
                if (tex) {
                    tex.minFilter = THREE.LinearFilter;
                    tex.magFilter = THREE.LinearFilter;
                    tex.needsUpdate = true;
                }
                this.setTrilinear(false);
                break;

            case 'trilinear':
                // Trilinear - 8-sample interpolation via shader on top of GPU bilinear
                // Keep LinearFilter so each sample is bilinearly interpolated (matches world_temp_v7.html)
                if (tex) {
                    tex.minFilter = THREE.LinearFilter;
                    tex.magFilter = THREE.LinearFilter;
                    tex.needsUpdate = true;
                }
                this.setTrilinear(true);
                break;

            default:
                log.warn('Unknown interpolation mode:', mode);
        }

        log.info('Interpolation mode set to:', mode);
    }

    // ========================================================================
    // SDF CLIPPING
    // ========================================================================

    /**
     * Set SDF clipping polygon
     * @param {THREE.Vector3[]} vertices - Polygon vertices
     * @param {THREE.Vector3} planeNormal - Clipping plane normal
     * @param {THREE.Vector3} planePoint - Point on clipping plane
     * @param {number} depthMax - Maximum clipping depth
     * @param {number} realVertexCount - Number of real (user-drawn) vertices (excludes virtual vertices)
     */
    setSDFClipping(vertices, planeNormal, planePoint, depthMax = 1.0, realVertexCount = 0) {
        this.sdfClip.enabled = vertices && vertices.length >= 3;
        this.sdfClip.vertices = vertices || [];
        this.sdfClip.planeNormal = planeNormal;
        this.sdfClip.planePoint = planePoint;
        this.sdfClip.depthMax = depthMax;

        // Get the meshes and their associated materials
        const meshMaterialPairs = [
            { mesh: this.meshPlanar, mat: this.materialPlanar },
            { mesh: this.meshSpherical, mat: this.materialSpherical },
        ];

        meshMaterialPairs.forEach(({ mesh, mat }) => {
            if (!mat || !mesh) return;

            mat.uniforms.sdfClipEnabled.value = this.sdfClip.enabled;
            mat.uniforms.sdfClipCount.value = Math.min(this.sdfClip.vertices.length, this._sdfMaxVertices);
            mat.uniforms.sdfClipDepthMax.value = depthMax;
            // CRITICAL: Set real vertex count for proper centroid calculation in shader
            mat.uniforms.sdfClipRealVertexCount.value = realVertexCount;

            if (this.sdfClip.enabled) {
                // Ensure matrix is up to date
                mesh.updateMatrixWorld(true);

                // Pass world coordinates directly to shader
                // The shader will transform sample points to world space for polygon testing
                mat.uniforms.sdfClipPlanePoint.value.copy(planePoint);
                mat.uniforms.sdfClipPlaneNormal.value.copy(planeNormal);

                // Copy vertices to uniform array (in world space)
                const uniformVertices = mat.uniforms.sdfClipVertices.value;
                for (let i = 0; i < Math.min(vertices.length, this._sdfMaxVertices); i++) {
                    uniformVertices[i].copy(vertices[i]);
                }
            }
        });

        eventBus.emit(VolumeRendererEvents.CLIPPING_UPDATE, {
            enabled: this.sdfClip.enabled,
            vertexCount: this.sdfClip.vertices.length,
            realVertexCount: realVertexCount,
        });
    }

    /**
     * Set SDF clip mode
     * @param {ClipMode} mode - Clip mode (subtract or add)
     */
    setSDFClipMode(mode) {
        this.sdfClip.mode = mode;
        [this.materialPlanar, this.materialSpherical].forEach((mat) => {
            if (mat) mat.uniforms.sdfClipMode.value = mode;
        });
    }

    /**
     * Clear SDF clipping
     */
    clearSDFClipping() {
        this.sdfClip.enabled = false;
        [this.materialPlanar, this.materialSpherical].forEach((mat) => {
            if (mat) mat.uniforms.sdfClipEnabled.value = false;
        });
        eventBus.emit(VolumeRendererEvents.CLIPPING_UPDATE, { enabled: false });
    }

    /**
     * Apply clipping data from LassoTool
     * @param {Object|null} clipData - Clipping data from LassoTool.getClippingData()
     */
    applyLassoClipping(clipData) {
        if (!clipData || clipData.vertexCount < 3) {
            this.clearSDFClipping();
            return;
        }
        this.setSDFClipping(
            clipData.vertices,
            clipData.planeNormal,
            clipData.planePoint,
            clipData.depthMax,
            clipData.realVertexCount || 0 // Pass real vertex count for centroid calculation
        );
    }

    // ========================================================================
    // DISPOSAL
    // ========================================================================

    /**
     * Dispose of renderer resources
     */
    dispose() {
        this.volumeTexture = null;
        this.sphericalTexture = null;
        this.gradientTexture = null;
        this.camera = null;
        super.dispose();
        log.info('Volume renderer disposed');
    }
}

export default VolumeRenderer;
