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
import { INNER_RADIUS } from '../../utils/CoordinateTransforms.js';

const log = createLogger('VolumeRenderer');

// ============================================================================
// CONSTANTS
// ============================================================================

/**
 * Earth parameters for spherical projection (defined in the scene-frame module)
 */
export { EARTH_RADIUS_KM, MAX_DEPTH_KM, INNER_RADIUS } from '../../utils/CoordinateTransforms.js';

/**
 * Render modes
 * @enum {number}
 */
export const RenderMode = {
    ISO_SURFACE: 0,
    MIP: 1,
    MIDA: 2,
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
     * @param {string} [options.interpolation='bilinear'] - Interpolation mode
     */
    constructor(scene, options = {}) {
        super('volume', scene, options);

        /**
         * Current projection mode
         * @type {ProjectionMode}
         */
        this.projection = options.projection || ProjectionMode.PLANAR;

        /**
         * Per-dataset slot pool. Every VOLUMETRIC_3D Dataset owns an entry
         * here with its own meshes + cloned materials so multiple volumes
         * coexist (S8.2). Top-level .meshPlanar / .materialPlanar / etc.
         * below mirror the active slot's fields for legacy compatibility.
         * @type {Map<string, Object>}
         */
        this._datasetSlots = new Map();

        /** Currently active slot id (drives the top-level pointers) */
        this._activeDatasetId = null;

        /**
         * Active-slot planar mesh. Re-pointed by setActiveDataset.
         * @type {THREE.Mesh|null}
         */
        this.meshPlanar = null;

        /**
         * Active-slot spherical mesh.
         * @type {THREE.Mesh|null}
         */
        this.meshSpherical = null;

        /**
         * Active-slot planar material (clone of template).
         * @type {THREE.RawShaderMaterial|null}
         */
        this.materialPlanar = null;

        /**
         * Active-slot spherical material (clone of template).
         * @type {THREE.RawShaderMaterial|null}
         */
        this.materialSpherical = null;

        /**
         * Active-slot planar 3D texture.
         * @type {THREE.Data3DTexture|null}
         */
        this.volumeTexture = null;

        /**
         * Active-slot spherical 3D texture.
         * @type {THREE.Data3DTexture|null}
         */
        this.sphericalTexture = null;

        /** Template materials (never rendered — slots clone from these) */
        this._templateMaterialPlanar = null;
        this._templateMaterialSpherical = null;

        /** Shared geometries (one instance, reused by every slot) */
        this._boxGeometry = null;
        this._sphereGeometry = null;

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
            interpMode: 0, // 0=GPU filter, 1=bilinear Z-snap, 2=tricubic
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

        /** Pre-allocated scratch vectors for update() — avoids per-frame allocation */
        this._scratchDir = new THREE.Vector3();
        this._lastCamX = NaN;
        this._lastCamY = NaN;
        this._lastCamZ = NaN;
        this._lastCamIsOrtho = false;

        /** Renderer-level flag for debug-voxel highlight */
        this._debugVoxelActive = false;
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

        // Create SHARED geometries — reused by every slot's mesh.
        // Three.js handles internal buffer sharing; one instance is enough.
        this._boxGeometry = new THREE.BoxGeometry(1, 1, 1);
        this._sphereGeometry = new THREE.SphereGeometry(1.0, 64, 64);

        // Build the TEMPLATE material pair. Slots clone these so each
        // volumetric dataset carries its own per-slot uniforms (map,
        // rangeMin/Max, opacity, gradient, steps, etc.) while global
        // uniforms (clippingValues, sdfClip*) are broadcast to every
        // slot by ClippingManager + setSDFClipping.
        this.createMaterials();

        // Slots own the meshes. No first mesh is created at init() — the
        // host (autoLoadTestData / _finalizeStream) registers a slot per
        // dataset, which adds the slot's meshes to the scene.

        this.trackDisposable(this._boxGeometry);
        this.trackDisposable(this._sphereGeometry);
        this.trackDisposable(this._templateMaterialPlanar);
        this.trackDisposable(this._templateMaterialSpherical);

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
            outThresholdPreview: { value: false }, // Show out-of-range at reduced opacity
            outThresholdOpacity: { value: 0.08 },  // 0-1 opacity for out-of-range voxels
            thresholdToMaterial: { value: false }, // Remap gradient to threshold range
            steps: { value: this.params.steps },
            clippingValues: { value: this.clipping.values },
            rotationValues: { value: this.clipping.rotation },
            interpMode: { value: this.params.interpMode },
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
            // Depth-level remap LUT (non-uniform → uniform depth mapping)
            depthRemapTex: { value: null },
            useDepthRemap: { value: false },
            // Local ambient occlusion
            aoEnabled: { value: false },
            // Debug: highlight hovered voxel with animated rainbow
            debugVoxelUVW: { value: new THREE.Vector3(-1, -1, -1) },
            debugVoxelEnabled: { value: false },
            debugVoxelTime: { value: 0.0 },
            // Earthquake ripple (progressive timeline)
            quakeMap: { value: null },
            quakeCount: { value: 0 },
            quakeRadius: { value: 50.0 },
            quakeMode: { value: 0 }, // 0 = radial, 1 = PREM, 2 = tomographic
            quakeLatExag: { value: 15.0 }, // lateral distortion multiplier (tomo only)
            quakeStrict: { value: 0 }, // 0 = pedagogical (opaque masks), 1 = physically strict
        };

        // TEMPLATE planar material — slots clone this.
        this._templateMaterialPlanar = new THREE.RawShaderMaterial({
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

        // TEMPLATE spherical material — slots clone this.
        this._templateMaterialSpherical = new THREE.RawShaderMaterial({
            glslVersion: THREE.GLSL3,
            side: THREE.DoubleSide,
            transparent: true,
            uniforms: {
                ...commonUniforms,
                opacity: { value: this.params.opacity },
                innerRadius: { value: INNER_RADIUS },
                outerRadius: { value: 1.0 },
                // Geographic bounds for regional volumes (radians).
                // Full-globe defaults so UU-P07 works unchanged.
                geoLonMin: { value: -Math.PI },
                geoLonMax: { value: Math.PI },
                geoLatMin: { value: -Math.PI / 2 },
                geoLatMax: { value: Math.PI / 2 },
                lightIntensity: { value: this.params.lightIntensity },
                ambientLight: { value: this.params.ambientLight },
            },
            vertexShader: this.getSphericalVertexShader(),
            fragmentShader: this.getSphericalFragmentShader(),
        });
    }

    // ========================================================================
    // DATASET SLOT POOL (S8.2)
    // ========================================================================

    /**
     * Clone a template material so every slot owns independent per-slot
     * uniforms (map, rangeMin/Max, opacity, gradient, etc.). The default
     * `.clone()` on RawShaderMaterial shares the uniforms object — we
     * deep-copy via THREE.UniformsUtils.clone() to break that sharing.
     * @param {THREE.RawShaderMaterial} template
     * @returns {THREE.RawShaderMaterial}
     * @private
     */
    _cloneTemplateMaterial(template) {
        const mat = template.clone();
        mat.uniforms = THREE.UniformsUtils.clone(template.uniforms);
        return mat;
    }

    /**
     * Register a new volumetric dataset slot. Creates cloned materials
     * (from the template pair) and meshes (sharing the cached geometries),
     * adds them to the scene, and stores the slot in _datasetSlots.
     *
     * Does NOT activate the slot — call setActiveDataset(id) separately.
     *
     * @param {string} datasetId
     * @param {Object} opts
     * @param {{topM:number,bottomM:number}} opts.altBounds — signed altitude
     *   metres for ViewportManager.updateMeshScale
     * @param {THREE.Data3DTexture} [opts.planarTex]
     * @param {THREE.Data3DTexture} [opts.sphericalTex]
     * @param {THREE.DataTexture} [opts.gradientTex] — per-slot 1D color ramp
     *   (Session 10). When provided, the slot owns this gradient texture
     *   independently; absent, it falls back to the renderer's current
     *   shared `this.gradientTexture` for a one-frame preview until the
     *   GradientManager attaches the dataset's own texture.
     * @param {boolean} [opts.visible=true]
     * @returns {Object} The created slot
     */
    registerDataset(datasetId, opts = {}) {
        if (!datasetId) {
            log.warn('registerDataset: missing datasetId');
            return null;
        }
        if (this._datasetSlots.has(datasetId)) {
            log.warn('registerDataset: slot already exists, replacing:', datasetId);
            this.unregisterDataset(datasetId);
        }

        const materialPlanar = this._cloneTemplateMaterial(this._templateMaterialPlanar);
        const materialSpherical = this._cloneTemplateMaterial(this._templateMaterialSpherical);

        // Per-slot clippingValues array (Session 11). Default: full extent
        // (no clipping). ClippingManager writes into this buffer directly
        // when pushing synced / independent / curtain state. Avoids every
        // slot sharing a reference to APP.clipping.values, which prevented
        // per-dataset clipping windows.
        const clipValuesArray = [0, 0, 0, 1, 1, 1];
        materialPlanar.uniforms.clippingValues.value = clipValuesArray;
        materialSpherical.uniforms.clippingValues.value = clipValuesArray;

        // Per-slot gradient (Session 10). Prefer the Dataset-owned texture
        // from opts; fall back to the renderer's current shared texture for
        // slots that register before their dataset has an assigned gradient.
        const initialGradientTex = opts.gradientTex || this.gradientTexture || null;
        if (initialGradientTex) {
            materialPlanar.uniforms.gradientMap.value = initialGradientTex;
            materialSpherical.uniforms.gradientMap.value = initialGradientTex;
        }

        // Apply textures
        if (opts.planarTex) {
            materialPlanar.uniforms.map.value = opts.planarTex;
            // Route to spherical too when no separate spherical texture —
            // mirrors legacy setVolumeTexture behaviour.
            if (!opts.sphericalTex) {
                materialSpherical.uniforms.map.value = opts.planarTex;
            }
        }
        if (opts.sphericalTex) {
            if (this.projection === ProjectionMode.SPHERICAL) {
                materialSpherical.uniforms.map.value = opts.sphericalTex;
            } else {
                // Park for projection switch; planar continues using planarTex
                materialSpherical.uniforms.map.value = opts.sphericalTex;
            }
        }

        const meshPlanar = new THREE.Mesh(this._boxGeometry, materialPlanar);
        meshPlanar.name = `volume-planar-${datasetId}`;
        meshPlanar.scale.set(1.0, 0.5, 0.5);
        meshPlanar.rotation.x = Math.PI / 2.0;
        meshPlanar.visible = opts.visible !== false && this.projection === ProjectionMode.PLANAR;

        const meshSpherical = new THREE.Mesh(this._sphereGeometry, materialSpherical);
        meshSpherical.name = `volume-spherical-${datasetId}`;
        meshSpherical.frustumCulled = false;
        meshSpherical.visible = opts.visible !== false && this.projection === ProjectionMode.SPHERICAL;

        const slot = {
            id: datasetId,
            meshPlanar,
            meshSpherical,
            materialPlanar,
            materialSpherical,
            planarTex: opts.planarTex || null,
            sphericalTex: opts.sphericalTex || null,
            gradientTex: opts.gradientTex || null,
            clipValues: clipValuesArray, // Session 11: per-slot clippingValues
            visible: opts.visible !== false,
            altBounds: opts.altBounds || { topM: -5_000, bottomM: -2_815_000 },
            // Fixed geographic extent for regional/streamed volumes.
            // updateMeshScale positions the mesh within the viewport
            // instead of filling it. null = fill the viewport (default).
            viewportGeo: opts.viewportGeo || null,
        };
        this._datasetSlots.set(datasetId, slot);

        this.addToScene(meshPlanar);
        this.addToScene(meshSpherical);
        this.trackDisposable(materialPlanar);
        this.trackDisposable(materialSpherical);

        // Apply depth-level remap if provided
        if (opts.depthLevels?.length > 1) {
            this.setSlotDepthRemap(datasetId, opts.depthLevels);
        }

        log.info('Slot registered:', datasetId, {
            altBounds: slot.altBounds,
            visible: slot.visible,
            slotCount: this._datasetSlots.size,
        });
        return slot;
    }

    /**
     * Build a 1D LUT texture that maps physical depth fraction [0,1] to
     * the correct texture z-coordinate [0,1], compensating for non-uniform
     * depth-level spacing in ocean models (MEDSEA, NCOM, HYCOM, etc.).
     *
     * @param {number[]} depthLevels — physical depth values per texture slice
     * @param {number} [lutSize=256] — LUT resolution
     * @returns {THREE.DataTexture|null}
     */
    static buildDepthRemapLUT(depthLevels, lutSize = 256) {
        const n = depthLevels.length;
        if (n <= 1) return null;

        const dMin = Math.min(depthLevels[0], depthLevels[n - 1]);
        const dMax = Math.max(depthLevels[0], depthLevels[n - 1]);
        const dRange = dMax - dMin;
        if (dRange <= 0) return null;

        // (normDepth, texZ) pairs sorted by physical depth
        const pairs = depthLevels.map((d, i) => ({
            nd: (d - dMin) / dRange,
            tz: i / (n - 1),
        }));
        pairs.sort((a, b) => a.nd - b.nd);

        // Check if already (nearly) uniform — skip remap if spacing is even
        let maxDeviation = 0;
        for (let i = 0; i < n; i++) {
            const expected = i / (n - 1);
            maxDeviation = Math.max(maxDeviation, Math.abs(pairs[i].nd - expected));
        }
        if (maxDeviation < 0.02) return null; // uniform enough

        const lutData = new Float32Array(lutSize);
        for (let i = 0; i < lutSize; i++) {
            const s = i / (lutSize - 1); // physical depth fraction
            let lo = 0;
            for (let j = 0; j < n - 1; j++) {
                if (pairs[j + 1].nd >= s) {
                    lo = j;
                    break;
                }
                lo = j;
            }
            const range = pairs[lo + 1].nd - pairs[lo].nd;
            const frac = range > 1e-12 ? (s - pairs[lo].nd) / range : 0;
            lutData[i] = pairs[lo].tz + frac * (pairs[lo + 1].tz - pairs[lo].tz);
        }

        const tex = new THREE.DataTexture(lutData, lutSize, 1, THREE.RedFormat, THREE.FloatType);
        tex.minFilter = THREE.LinearFilter;
        tex.magFilter = THREE.LinearFilter;
        tex.wrapS = THREE.ClampToEdgeWrapping;
        tex.wrapT = THREE.ClampToEdgeWrapping;
        tex.needsUpdate = true;
        return tex;
    }

    /**
     * Set depth-level remap on a dataset slot's materials. Builds a 1D LUT
     * from the physical depth levels so the shader correctly maps physical
     * depth to non-uniformly-spaced texture z-slices.
     *
     * @param {string} datasetId
     * @param {number[]} depthLevels — physical depth values per texture slice
     */
    setSlotDepthRemap(datasetId, depthLevels) {
        const slot = this._datasetSlots.get(datasetId);
        if (!slot) return;

        const lutTex = VolumeRenderer.buildDepthRemapLUT(depthLevels);
        if (!lutTex) {
            // Uniform spacing — disable remap
            slot.materialPlanar.uniforms.useDepthRemap.value = false;
            slot.materialSpherical.uniforms.useDepthRemap.value = false;
            return;
        }

        slot.depthRemapTex?.dispose?.();
        slot.depthRemapTex = lutTex;
        slot.materialPlanar.uniforms.depthRemapTex.value = lutTex;
        slot.materialPlanar.uniforms.useDepthRemap.value = true;
        slot.materialSpherical.uniforms.depthRemapTex.value = lutTex;
        slot.materialSpherical.uniforms.useDepthRemap.value = true;
        log.info('Depth remap set for', datasetId, `(${depthLevels.length} levels)`);
    }

    /**
     * Tear down a slot: remove meshes from scene, dispose cloned materials.
     * Does NOT dispose textures — the Dataset owns those.
     * @param {string} datasetId
     */
    unregisterDataset(datasetId) {
        const slot = this._datasetSlots.get(datasetId);
        if (!slot) return;

        if (slot.meshPlanar) {
            if (this.root) this.root.remove(slot.meshPlanar);
            if (slot.meshPlanar.parent) slot.meshPlanar.parent.remove(slot.meshPlanar);
        }
        if (slot.meshSpherical) {
            if (this.root) this.root.remove(slot.meshSpherical);
            if (slot.meshSpherical.parent) slot.meshSpherical.parent.remove(slot.meshSpherical);
        }
        slot.materialPlanar?.dispose?.();
        slot.materialSpherical?.dispose?.();
        slot.depthRemapTex?.dispose?.();

        this._datasetSlots.delete(datasetId);

        // If this was the active slot, clear the top-level pointers so
        // nothing stale reads through them until the next setActiveDataset.
        if (this._activeDatasetId === datasetId) {
            this._activeDatasetId = null;
            this.meshPlanar = null;
            this.meshSpherical = null;
            this.materialPlanar = null;
            this.materialSpherical = null;
            this.volumeTexture = null;
            this.sphericalTexture = null;
        }

        log.info('Slot unregistered:', datasetId, { slotCount: this._datasetSlots.size });
    }

    /**
     * Activate a slot — rebinds the top-level pointers (meshPlanar,
     * materialPlanar, volumeTexture, etc.) so legacy call sites reading
     * through `APP.volumeRenderer.meshPlanar` see the active slot's
     * fields. Does NOT change mesh visibility of other slots.
     *
     * @param {string} datasetId
     */
    setActiveDataset(datasetId) {
        const slot = this._datasetSlots.get(datasetId);
        if (!slot) {
            log.warn('setActiveDataset: no slot for', datasetId);
            return;
        }
        const prevActive = this._activeDatasetId;
        this._activeDatasetId = datasetId;
        this.meshPlanar = slot.meshPlanar;
        this.meshSpherical = slot.meshSpherical;
        this.materialPlanar = slot.materialPlanar;
        this.materialSpherical = slot.materialSpherical;
        this.volumeTexture = slot.planarTex;
        this.sphericalTexture = slot.sphericalTex;
        // Legacy top-level gradient pointer tracks the active slot's
        // per-slot texture so callers reading APP.volumeRenderer.gradientTexture
        // see whichever gradient is currently in focus.
        if (slot.gradientTex) this.gradientTexture = slot.gradientTex;

        // In spherical mode, only the active slot renders (full-world
        // textures overlap). Re-compute spherical mesh visibility for
        // BOTH the outgoing and incoming active slots.
        if (this.projection === ProjectionMode.SPHERICAL) {
            if (prevActive && prevActive !== datasetId) {
                const prev = this._datasetSlots.get(prevActive);
                if (prev?.meshSpherical) prev.meshSpherical.visible = false;
            }
            if (slot.meshSpherical) {
                slot.meshSpherical.visible = this._shouldSlotSphericalRender(slot);
            }
        }
        this._uniformsDirty = true;
    }

    /**
     * Update a specific slot's textures. Pass `undefined` to leave a
     * texture slot unchanged; pass `null` to clear.
     *
     * @param {string} datasetId
     * @param {THREE.Data3DTexture|null|undefined} planarTex
     * @param {THREE.Data3DTexture|null|undefined} sphericalTex
     */
    setDatasetTexture(datasetId, planarTex, sphericalTex) {
        const slot = this._datasetSlots.get(datasetId);
        if (!slot) return;

        if (planarTex !== undefined) {
            slot.planarTex = planarTex;
            if (slot.materialPlanar) slot.materialPlanar.uniforms.map.value = planarTex;
            // Mirror the legacy `setVolumeTexture` side effect: when no
            // separate spherical texture is stored, the spherical material
            // also tracks the planar texture so both projections render
            // the same data slab.
            if (slot.materialSpherical && !slot.sphericalTex && this.projection === ProjectionMode.PLANAR) {
                slot.materialSpherical.uniforms.map.value = planarTex;
            }
        }
        if (sphericalTex !== undefined) {
            slot.sphericalTex = sphericalTex;
            if (slot.materialSpherical && this.projection === ProjectionMode.SPHERICAL) {
                slot.materialSpherical.uniforms.map.value = sphericalTex;
            }
        }

        if (datasetId === this._activeDatasetId) {
            if (planarTex !== undefined) this.volumeTexture = planarTex;
            if (sphericalTex !== undefined) this.sphericalTexture = sphericalTex;
        }

        eventBus.emit(VolumeRendererEvents.TEXTURE_UPDATE, { type: 'volume', datasetId });
    }

    /**
     * Attach a per-slot gradient (1D color-ramp) texture to a specific
     * dataset's materials (Session 10). Called by GradientManager whenever
     * the active dataset switches or the user edits the ramp. Keeps the
     * renderer's `gradientTexture` pointer in sync for the active slot so
     * legacy reads through that alias continue to work.
     *
     * @param {string} datasetId
     * @param {THREE.DataTexture|null} texture
     */
    setDatasetGradient(datasetId, texture) {
        const slot = this._datasetSlots.get(datasetId);
        if (!slot) return;
        slot.gradientTex = texture || null;
        if (slot.materialPlanar) slot.materialPlanar.uniforms.gradientMap.value = texture;
        if (slot.materialSpherical) slot.materialSpherical.uniforms.gradientMap.value = texture;
        if (datasetId === this._activeDatasetId) {
            this.gradientTexture = texture;
        }
        eventBus.emit(VolumeRendererEvents.TEXTURE_UPDATE, { type: 'gradient', datasetId });
    }

    /**
     * Attach a per-slot clippingValues array (Session 11). Writes the 6
     * normalized [0,1] values into the slot's in-place Float-like array
     * (minX, minY, minZ, maxX, maxY, maxZ) and ensures both materials'
     * uniform.value points at that array. ClippingManager calls this on
     * slider drags, dataset switches, and viewport changes.
     *
     * @param {string} datasetId
     * @param {number[]|Float32Array} values — length 6
     */
    setDatasetClipping(datasetId, values) {
        const slot = this._datasetSlots.get(datasetId);
        if (!slot || !values || values.length < 6) return;
        const arr = slot.clipValues;
        arr[0] = values[0];
        arr[1] = values[1];
        arr[2] = values[2];
        arr[3] = values[3];
        arr[4] = values[4];
        arr[5] = values[5];
        // The uniform.value already points at this array (wired in
        // registerDataset), but re-assign defensively in case any caller
        // re-pointed it (ClippingManager's legacy broadcast path did this
        // pre-S11, so older code paths might still reach here).
        if (slot.materialPlanar) slot.materialPlanar.uniforms.clippingValues.value = arr;
        if (slot.materialSpherical) slot.materialSpherical.uniforms.clippingValues.value = arr;
    }

    /**
     * Helper to iterate every slot's material pair, e.g. to broadcast
     * global uniforms (clippingValues, SDF state).
     * @returns {Iterable<{mat: THREE.RawShaderMaterial, mesh: THREE.Mesh}>}
     * @private
     */
    *_iterMaterials() {
        for (const slot of this._datasetSlots.values()) {
            if (slot.materialPlanar) yield { mat: slot.materialPlanar, mesh: slot.meshPlanar };
            if (slot.materialSpherical) yield { mat: slot.materialSpherical, mesh: slot.meshSpherical };
        }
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
                    // Transform camera direction to local mesh space.
                    vec3 localDir = vec3(inverse(modelMatrix) * vec4(normalize(cameraDirection), 0.0)).xyz;
                    // Move origin BEHIND the box along the view direction so
                    // the ray enters the box cleanly — eliminates surface-
                    // origin edge artifacts that plague ortho rendering.
                    vOrigin = position - normalize(localDir) * 1.8;
                    vDirection = localDir;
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
            uniform bool outThresholdPreview;
            uniform float outThresholdOpacity;
            uniform bool thresholdToMaterial; // Remap gradient to threshold range
            uniform float steps;
            uniform float opacity;
            uniform int raycastMode; // 0 = ISO-surface, 1 = MIP
            uniform int interpMode;  // 0=GPU filter, 1=bilinear Z-snap, 2=tricubic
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

            // Depth-level remap LUT (non-uniform depth spacing correction)
            uniform sampler2D depthRemapTex;
            uniform bool useDepthRemap;

            // Local ambient occlusion
            uniform bool aoEnabled;

            // Debug: highlight hovered voxel with animated rainbow
            uniform vec3 debugVoxelUVW;
            uniform bool debugVoxelEnabled;
            uniform float debugVoxelTime;

            // Earthquake ripple — expanding P-wave shell
            uniform sampler2D quakeMap;  // Nx1 RGBA Float32: u, v, w, packed(mag+freshness)
            uniform int quakeCount;
            uniform float quakeRadius;   // max propagation extent (texel units)
            uniform int quakeMode;       // 0 = radial, 1 = PREM, 2 = tomographic
            uniform float quakeLatExag;  // lateral distortion multiplier (tomo mode)
            uniform int quakeStrict;     // 0 = pedagogical, 1 = physically strict

            const float PI = 3.14159265359;

            // HSV-to-RGB: hue in [0,1] → saturated rainbow
            vec3 hsv2rgb(float h) {
                return clamp(abs(mod(h * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
            }

            // Trilinear weight: 1.0 at debug voxel center, smooth
            // falloff to 0.0 at neighboring voxel centers.
            float debugVoxelWeight(vec3 coord) {
                if (!debugVoxelEnabled) return 0.0;
                vec3 texSz = vec3(textureSize(map, 0));
                vec3 cur = coord * texSz;
                vec3 dbgCenter = floor(debugVoxelUVW * texSz) + 0.5;
                vec3 d = abs(cur - dbgCenter);
                vec3 w = max(1.0 - d, 0.0);
                return w.x * w.y * w.z;
            }

            // PREM P-wave velocity approximation (Dziewonski & Anderson 1981).
            // depthFrac: texture z-fraction [0,1], 0=~5km, 1=~2815km.
            // Returns velocity in km/s. Captures Moho jump + 660 discontinuity.
            float premVelocity(float f) {
                float base = 8.1 + f * 5.6; // linear ramp 8.1→13.7
                float moho = mix(6.8, base, smoothstep(0.0, 0.03, f));
                return moho + smoothstep(0.18, 0.25, f) * 0.5; // 660 step
            }

            // Rainbow ramp: hue 0→0.83 (red→yellow→green→cyan→blue→purple).
            // Standalone HSV→RGB so both planar and spherical shaders have it.
            vec3 rainbowHue(float h) {
                return clamp(abs(mod(h * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
            }

            // Expanding P-wave shell: physically-motivated wavefront visualization.
            // The shell expands outward from the hypocenter over time (driven by
            // freshness), with shape governed by velocity structure:
            //   Mode 0 — Radial: isotropic spherical shell.
            //   Mode 1 — PREM: egg-shaped (faster downward, 6.8→13.7 km/s).
            //   Mode 2 — Tomographic: PREM + lateral warping from UU-P07 anomalies.
            // Opacity: fully opaque white for the first half of propagation,
            // then fades out linearly. Shell exits the volume naturally.
            vec4 quakeFlash(vec3 coord) {
                if (quakeCount <= 0) return vec4(0.0);
                vec3 texSz = vec3(textureSize(map, 0));
                float maxR = quakeRadius * (quakeMode > 0 ? 2.5 : 1.0);
                float intensityAcc = 0.0;
                for (int i = 0; i < quakeCount; i++) {
                    vec4 q = texelFetch(quakeMap, ivec2(i, 0), 0);
                    vec3 dv = (coord - q.xyz) * texSz;
                    vec3 adv = abs(dv);
                    if (adv.x > maxR || adv.y > maxR || adv.z > maxR) continue;

                    // Unpack: magnitude = integer part, freshness = fractional × 10
                    float mag = floor(q.w);
                    float freshness = clamp(fract(q.w) * 10.0, 0.0, 1.0);
                    if (freshness < 0.01) continue;

                    // Shell radius expands as freshness decays (1→0)
                    float shellR = (1.0 - freshness) * quakeRadius;
                    if (shellR < 0.3) continue; // too small to see

                    // Compute effective distance based on mode
                    float dist;
                    float thickMult = 1.0; // velocity-dependent thickness
                    if (quakeMode == 0) {
                        dist = length(dv);
                    } else {
                        // PREM: stretch vertically by velocity ratio
                        float vQ = premVelocity(q.z);
                        float vMid = premVelocity((q.z + coord.z) * 0.5);
                        float depthStretch = vMid / vQ;
                        float effRxy = 1.0;
                        float effRz = depthStretch;
                        thickMult = sqrt(depthStretch); // longer λ in faster media
                        if (quakeMode == 2) {
                            // Tomographic: lateral warping from volume data
                            vec3 mid = clamp((q.xyz + coord) * 0.5, 0.002, 0.998);
                            float volVal = texture(map, mid).r;
                            float latFactor = 1.0 + (0.5 - volVal) * quakeLatExag;
                            effRxy *= clamp(latFactor, 0.3, 3.0);
                        }
                        vec3 nDv = vec3(dv.x / effRxy, dv.y / effRxy, dv.z / effRz);
                        dist = length(nDv);
                    }

                    // Shell profile: Gaussian envelope with wave-train stripes.
                    // Physically represents the wave packet nature of a seismic
                    // pulse — multiple oscillation crests within a finite envelope.
                    float halfThick = max(shellR * 0.14, 0.6) * thickMult;
                    float envelope = exp(-pow((dist - shellR) / halfThick, 2.0));
                    if (envelope < 0.01) continue;
                    // Cosine modulation: ~4 concentric wavefronts within envelope
                    float wavePhase = (dist - shellR) / halfThick * 4.0 * PI;
                    float waves = 0.55 + 0.45 * cos(wavePhase);
                    float ring = envelope * waves;

                    // Smooth exit at volume boundaries (no hard cutoff)
                    float edge = min(
                        min(coord.x, 1.0 - coord.x),
                        min(min(coord.y, 1.0 - coord.y), min(coord.z, 1.0 - coord.z))
                    ) * 6.0;
                    edge = clamp(edge, 0.0, 1.0);

                    float fade, magScale;
                    if (quakeStrict == 0) {
                        // Pedagogical: fully opaque for first 2/3, then fade.
                        // Magnitude floor raised so small quakes stay visible.
                        fade = smoothstep(0.0, 0.67, freshness);
                        magScale = max((mag - 3.0) / 6.0, 0.4);
                    } else {
                        // Physically strict: geometric spreading (1/r decay),
                        // real magnitude scaling, earlier fade (first half opaque).
                        float spreading = 1.0 / (1.0 + shellR * 0.12);
                        fade = smoothstep(0.0, 0.5, freshness) * spreading;
                        magScale = (mag - 3.0) / 6.0;
                    }
                    float intensity = ring * fade * edge * magScale;
                    intensityAcc += intensity;
                }
                float totalI = clamp(intensityAcc, 0.0, 1.0);
                return vec4(vec3(1.0), totalI);
            }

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
                // Tiny inward nudge for winding-number edge stability.
                // Was 0.15 — caused visible gap + bent straight edges.
                const float EPSILON_BIAS = 0.001;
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

            // Tricubic B-spline interpolation via 8 hardware-filtered lookups.
            // Sigg & Hadwiger 2005, "Fast Third-Order Texture Filtering".
            // C2-continuous — produces smooth normals naturally from the data.
            float tricubicSample(vec3 coord) {
                vec3 texSize = vec3(textureSize(map, 0));
                vec3 invSize = 1.0 / texSize;
                vec3 tc = coord * texSize - 0.5;
                vec3 f = fract(tc);
                vec3 e = floor(tc);

                // Cubic B-spline weights (all non-negative, sum to 1)
                vec3 f2 = f * f;
                vec3 f3 = f2 * f;
                vec3 omf = 1.0 - f;
                vec3 w0 = omf * omf * omf / 6.0;
                vec3 w1 = (3.0 * f3 - 6.0 * f2 + 4.0) / 6.0;
                vec3 w2 = (-3.0 * f3 + 3.0 * f2 + 3.0 * f + 1.0) / 6.0;
                vec3 w3 = f3 / 6.0;

                // Grouped pair weights (always positive)
                vec3 s0 = w0 + w1;
                vec3 s1 = w2 + w3;

                // UV for each pair — GPU LinearFilter blends the two texels
                vec3 t0 = (e - 0.5 + w1 / s0) * invSize;
                vec3 t1 = (e + 1.5 + w3 / s1) * invSize;

                // 8 hardware-filtered lookups
                float c000 = texture(map, vec3(t0.x, t0.y, t0.z)).r;
                float c100 = texture(map, vec3(t1.x, t0.y, t0.z)).r;
                float c010 = texture(map, vec3(t0.x, t1.y, t0.z)).r;
                float c110 = texture(map, vec3(t1.x, t1.y, t0.z)).r;
                float c001 = texture(map, vec3(t0.x, t0.y, t1.z)).r;
                float c101 = texture(map, vec3(t1.x, t0.y, t1.z)).r;
                float c011 = texture(map, vec3(t0.x, t1.y, t1.z)).r;
                float c111 = texture(map, vec3(t1.x, t1.y, t1.z)).r;

                // Blend using s1 as mix weight (s0 + s1 = 1)
                float c00 = mix(c000, c100, s1.x);
                float c10 = mix(c010, c110, s1.x);
                float c01 = mix(c001, c101, s1.x);
                float c11 = mix(c011, c111, s1.x);
                float c0  = mix(c00, c10, s1.y);
                float c1  = mix(c01, c11, s1.y);
                return mix(c0, c1, s1.z);
            }

            // Sample function — interpMode: 0=GPU filter only (nearest or
            // trilinear depending on texture filter), 1=bilinear Z-snap,
            // 2=tricubic B-spline.
            float sampleVolume(vec3 coord) {
                if (isClipped(coord)) {
                    return -1.0;
                }
                coord = clamp(coord, vec3(0.002), vec3(0.998));
                vec3 tc = coord;
                if (useDepthRemap) tc.z = texture(depthRemapTex, vec2(clamp(coord.z, 0.0, 1.0), 0.5)).r;
                if (interpMode == 1) {
                    // Bilinear: snap Z to nearest texel center
                    float zSize = float(textureSize(map, 0).z);
                    tc.z = (clamp(floor(tc.z * zSize), 0.0, zSize - 1.0) + 0.5) / zSize;
                } else if (interpMode == 2) {
                    return tricubicSample(tc);
                }
                return texture(map, tc).r;
            }

            // Raw texture sample for normal computation — bypasses clipping
            // so the gradient at clip boundaries reflects the true data
            // surface, eliminating the lighting seam that appeared when
            // clipped neighbors were approximated.
            float sampleForNormal(vec3 coord) {
                vec3 tc = coord;
                if (useDepthRemap) tc.z = texture(depthRemapTex, vec2(clamp(coord.z, 0.0, 1.0), 0.5)).r;
                return texture(map, tc).r;
            }

            // Gradient-based normal. Uses the unclipped data so the normal
            // is continuous across clipping boundaries — clipping is a
            // visual cut, not a data modification.
            vec3 computeNormal(vec3 coord) {
                float h = 0.01;
                vec3 lo = max(coord - h, 0.001);
                vec3 hi = min(coord + h, 0.999);
                return normalize(vec3(
                    sampleForNormal(vec3(lo.x, coord.y, coord.z)) - sampleForNormal(vec3(hi.x, coord.y, coord.z)),
                    sampleForNormal(vec3(coord.x, lo.y, coord.z)) - sampleForNormal(vec3(coord.x, hi.y, coord.z)),
                    sampleForNormal(vec3(coord.x, coord.y, lo.z)) - sampleForNormal(vec3(coord.x, coord.y, hi.z))
                ));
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
                                // Seismic wave shell
                                vec4 qf = quakeFlash(p + 0.5);
                                if (quakeStrict == 0) { if (qf.a > 0.1) finalColor = vec3(1.0); }
                                else if (qf.a > 0.01) finalColor = mix(finalColor, vec3(1.0), qf.a * 0.7);
                                // Debug: trilinear rainbow blend on hovered voxel
                                float dbgW = debugVoxelWeight(p + 0.5);
                                if (dbgW > 0.0) {
                                    finalColor = mix(finalColor, hsv2rgb(debugVoxelTime), dbgW);
                                }
                                color = vec4(finalColor, opacity);
                                return;
                            }
                        }
                        p += rayDir * delta;
                    }
                    discard;
                } else if (raycastMode == 1) {
                    // MIP mode with depth cueing, gradient opacity + diffuse lighting
                    vec4 accColor = vec4(0.0);
                    float rayLen = bounds.y - bounds.x;
                    for (float t = bounds.x; t < bounds.y; t += delta) {
                        if (accColor.a > 0.98) break;

                        // Check clipping - always test when enabled
                        bool shouldRender = true;
                        if (sdfClipEnabled && sdfClipCount >= 3) {
                            vec3 worldP = (modelMatrix * vec4(p, 1.0)).xyz;
                            bool isInside = isInsideClippingPolygon(worldP);
                            shouldRender = (sdfClipMode == 0) ? !isInside : isInside;
                        }

                        if (shouldRender) {
                            float d = sampleVolume(p + 0.5);
                            bool inRange = d >= rangeMin && d <= rangeMax;
                            if (inRange || outThresholdPreview) {
                                float gradPos = getGradientPosition(d);
                                vec3 gradColor = texture(gradientMap, vec2(gradPos, 0.5)).rgb;
                                // Depth cueing: front samples stronger, back fades
                                float depthFade = 1.0 - (t - bounds.x) / rayLen * 0.5;
                                float alpha = opacity * 0.1 * depthFade;
                                // Out-of-threshold: render at user-controlled opacity
                                float otpFade = inRange ? 1.0 : outThresholdOpacity;

                                if (lightingIntensity > 0.0) {
                                    vec3 coord = p + 0.5;
                                    float h = 0.01;
                                    vec3 grad = vec3(
                                        sampleForNormal(coord + vec3(-h,0,0)) - sampleForNormal(coord + vec3(h,0,0)),
                                        sampleForNormal(coord + vec3(0,-h,0)) - sampleForNormal(coord + vec3(0,h,0)),
                                        sampleForNormal(coord + vec3(0,0,-h)) - sampleForNormal(coord + vec3(0,0,h))
                                    );
                                    float gradMag = length(grad);
                                    // Gradient-magnitude opacity: surfaces stand out
                                    alpha = opacity * 0.1 * (1.0 + gradMag * 20.0) * depthFade;
                                    alpha = min(alpha, 0.5);
                                    // Diffuse lighting on surfaces
                                    if (gradMag > 0.001) {
                                        vec3 N = grad / gradMag;
                                        vec3 L1 = normalize(vec3(-0.577, 0.577, 0.577));
                                        vec3 L2 = normalize(vec3(-0.577, -0.577, -0.577));
                                        float diff1 = max(dot(N, L1), 0.2);
                                        float diff2 = max(dot(N, L2), 0.2);
                                        vec3 litColor = (diff1 + diff2) * gradColor;
                                        gradColor = mix(gradColor, litColor, lightingIntensity);
                                    }
                                    // Local ambient occlusion
                                    if (aoEnabled) {
                                        vec3 texSz = vec3(textureSize(map, 0));
                                        vec3 aoR = 3.0 / texSz;
                                        float occ = 0.0;
                                        occ += step(rangeMin, sampleForNormal(coord + vec3(aoR.x, 0.0, 0.0)));
                                        occ += step(rangeMin, sampleForNormal(coord - vec3(aoR.x, 0.0, 0.0)));
                                        occ += step(rangeMin, sampleForNormal(coord + vec3(0.0, aoR.y, 0.0)));
                                        occ += step(rangeMin, sampleForNormal(coord - vec3(0.0, aoR.y, 0.0)));
                                        occ += step(rangeMin, sampleForNormal(coord + vec3(0.0, 0.0, aoR.z)));
                                        occ += step(rangeMin, sampleForNormal(coord - vec3(0.0, 0.0, aoR.z)));
                                        gradColor *= 1.0 - (occ / 6.0) * 0.5;
                                    }
                                }

                                // Seismic wave shell
                                vec4 qfm = quakeFlash(p + 0.5);
                                if (quakeStrict == 0) { if (qfm.a > 0.1) gradColor = vec3(1.0); }
                                else if (qfm.a > 0.01) gradColor = mix(gradColor, vec3(1.0), qfm.a * 0.7);

                                // Debug: trilinear rainbow blend on hovered voxel
                                float dbgW = debugVoxelWeight(p + 0.5);
                                if (dbgW > 0.0) {
                                    gradColor = mix(gradColor, hsv2rgb(debugVoxelTime), dbgW);
                                    alpha = mix(alpha, opacity, dbgW);
                                }

                                alpha *= otpFade;
                                accColor.rgb += (1.0 - accColor.a) * alpha * gradColor;
                                accColor.a += (1.0 - accColor.a) * alpha;
                            }
                        }
                        p += rayDir * delta;
                    }
                    if (accColor.a < 0.01) discard;
                    color = accColor;
                } else if (raycastMode == 2) {
                    // MIDA: Maximum Intensity Difference Accumulation
                    // (Bruckner & Gröller 2009) — tracks running max along ray;
                    // samples exceeding it get boosted opacity, preserving
                    // front-to-back depth order while emphasising local maxima.
                    vec4 accColor = vec4(0.0);
                    float rayLen = bounds.y - bounds.x;
                    float maxVal = 0.0;
                    for (float t = bounds.x; t < bounds.y; t += delta) {
                        if (accColor.a > 0.98) break;
                        bool shouldRender = true;
                        if (sdfClipEnabled && sdfClipCount >= 3) {
                            vec3 worldP = (modelMatrix * vec4(p, 1.0)).xyz;
                            bool isInside = isInsideClippingPolygon(worldP);
                            shouldRender = (sdfClipMode == 0) ? !isInside : isInside;
                        }
                        if (shouldRender) {
                            float d = sampleVolume(p + 0.5);
                            if (d >= rangeMin && d <= rangeMax) {
                                float gradPos = getGradientPosition(d);
                                vec3 gradColor = texture(gradientMap, vec2(gradPos, 0.5)).rgb;
                                float excess = max(d - maxVal, 0.0);
                                maxVal = max(maxVal, d);
                                float depthFade = 1.0 - (t - bounds.x) / rayLen * 0.5;
                                float alpha = opacity * (0.05 + excess * 2.0) * depthFade;
                                alpha = min(alpha, 0.8);
                                if (lightingIntensity > 0.0) {
                                    vec3 coord = p + 0.5;
                                    float h = 0.01;
                                    vec3 grad = vec3(
                                        sampleForNormal(coord + vec3(-h,0,0)) - sampleForNormal(coord + vec3(h,0,0)),
                                        sampleForNormal(coord + vec3(0,-h,0)) - sampleForNormal(coord + vec3(0,h,0)),
                                        sampleForNormal(coord + vec3(0,0,-h)) - sampleForNormal(coord + vec3(0,0,h))
                                    );
                                    float gradMag = length(grad);
                                    if (gradMag > 0.001) {
                                        vec3 N = grad / gradMag;
                                        vec3 L1 = normalize(vec3(-0.577, 0.577, 0.577));
                                        vec3 L2 = normalize(vec3(-0.577, -0.577, -0.577));
                                        float diff1 = max(dot(N, L1), 0.2);
                                        float diff2 = max(dot(N, L2), 0.2);
                                        vec3 litColor = (diff1 + diff2) * gradColor;
                                        gradColor = mix(gradColor, litColor, lightingIntensity);
                                    }
                                }
                                // Seismic wave shell
                                vec4 qf2 = quakeFlash(p + 0.5);
                                if (quakeStrict == 0) { if (qf2.a > 0.1) gradColor = vec3(1.0); }
                                else if (qf2.a > 0.01) gradColor = mix(gradColor, vec3(1.0), qf2.a * 0.7);
                                // Debug: trilinear rainbow blend on hovered voxel
                                float dbgW = debugVoxelWeight(p + 0.5);
                                if (dbgW > 0.0) {
                                    gradColor = mix(gradColor, hsv2rgb(debugVoxelTime), dbgW);
                                    alpha = mix(alpha, opacity, dbgW);
                                }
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
                    vec3 dir = normalize(cameraDirection);
                    // Move origin behind the mesh along view direction
                    // so rays enter cleanly (same fix as planar ortho).
                    vOrigin = worldPos.xyz - dir * 3.0;
                    vDirection = dir;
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
            uniform float geoLonMin;
            uniform float geoLonMax;
            uniform float geoLatMin;
            uniform float geoLatMax;
            uniform int raycastMode; // 0 = ISO-surface, 1 = MIP
            uniform int interpMode;  // 0=GPU filter, 1=bilinear Z-snap, 2=tricubic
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

            // Depth-level remap LUT (non-uniform depth spacing correction)
            uniform sampler2D depthRemapTex;
            uniform bool useDepthRemap;

            // Local ambient occlusion
            uniform bool aoEnabled;

            // Earthquake ripple + flash
            uniform sampler2D quakeMap;
            uniform int quakeCount;
            uniform float quakeRadius;
            uniform int quakeMode;       // 0 = radial, 1 = PREM, 2 = tomographic
            uniform float quakeLatExag;
            uniform int quakeStrict;     // 0 = pedagogical, 1 = physically strict

            // Out-threshold preview (shows out-of-range at reduced opacity)
            uniform bool outThresholdPreview;
            uniform float outThresholdOpacity;

            const float PI = 3.14159265359;

            // PREM P-wave velocity (same as planar shader)
            float premVelocity(float f) {
                float base = 8.1 + f * 5.6;
                float moho = mix(6.8, base, smoothstep(0.0, 0.03, f));
                return moho + smoothstep(0.18, 0.25, f) * 0.5;
            }

            // Earthquake flash — expanding P-wave shell (full planar shader version)
            vec4 quakeFlash(vec3 coord) {
                if (quakeCount <= 0) return vec4(0.0);
                vec3 texSz = vec3(textureSize(map, 0));
                float maxR = quakeRadius * (quakeMode > 0 ? 2.5 : 1.0);
                float intensityAcc = 0.0;
                for (int i = 0; i < quakeCount; i++) {
                    vec4 q = texelFetch(quakeMap, ivec2(i, 0), 0);
                    vec3 dv = (coord - q.xyz) * texSz;
                    vec3 adv = abs(dv);
                    if (adv.x > maxR || adv.y > maxR || adv.z > maxR) continue;
                    float mag = floor(q.w);
                    float freshness = clamp(fract(q.w) * 10.0, 0.0, 1.0);
                    if (freshness < 0.01) continue;
                    float shellR = (1.0 - freshness) * quakeRadius;
                    if (shellR < 0.3) continue;
                    float dist;
                    float thickMult = 1.0;
                    if (quakeMode == 0) {
                        dist = length(dv);
                    } else {
                        float vQ = premVelocity(q.z);
                        float vMid = premVelocity((q.z + coord.z) * 0.5);
                        float depthStretch = vMid / vQ;
                        float effRxy = 1.0;
                        float effRz = depthStretch;
                        thickMult = sqrt(depthStretch);
                        if (quakeMode == 2) {
                            vec3 mid = clamp((q.xyz + coord) * 0.5, 0.002, 0.998);
                            float volVal = texture(map, mid).r;
                            float latFactor = 1.0 + (0.5 - volVal) * quakeLatExag;
                            effRxy *= clamp(latFactor, 0.3, 3.0);
                        }
                        vec3 nDv = vec3(dv.x / effRxy, dv.y / effRxy, dv.z / effRz);
                        dist = length(nDv);
                    }
                    float halfThick = max(shellR * 0.14, 0.6) * thickMult;
                    float envelope = exp(-pow((dist - shellR) / halfThick, 2.0));
                    if (envelope < 0.01) continue;
                    float wavePhase = (dist - shellR) / halfThick * 4.0 * PI;
                    float waves = 0.55 + 0.45 * cos(wavePhase);
                    float ring = envelope * waves;
                    float edge = min(
                        min(coord.x, 1.0 - coord.x),
                        min(min(coord.y, 1.0 - coord.y), min(coord.z, 1.0 - coord.z))
                    ) * 6.0;
                    edge = clamp(edge, 0.0, 1.0);
                    float fade, magScale;
                    if (quakeStrict == 0) {
                        fade = smoothstep(0.0, 0.67, freshness);
                        magScale = max((mag - 3.0) / 6.0, 0.4);
                    } else {
                        float spreading = 1.0 / (1.0 + shellR * 0.12);
                        fade = smoothstep(0.0, 0.5, freshness) * spreading;
                        magScale = (mag - 3.0) / 6.0;
                    }
                    float intensity = ring * fade * edge * magScale;
                    intensityAcc += intensity;
                }
                float totalI = clamp(intensityAcc, 0.0, 1.0);
                return vec4(vec3(1.0), totalI);
            }

            // Earthquake ripple: radial sinusoidal displacement, 3-voxel diameter
            vec3 quakeRipple(vec3 coord) {
                if (quakeCount <= 0) return coord;
                vec3 texSz = vec3(textureSize(map, 0));
                vec3 invSz = 1.0 / texSz;
                vec3 total = vec3(0.0);
                for (int i = 0; i < quakeCount; i++) {
                    vec4 q = texelFetch(quakeMap, ivec2(i, 0), 0);
                    vec3 dv = (coord - q.xyz) * texSz;
                    vec3 adv = abs(dv);
                    if (adv.x > 1.5 || adv.y > 1.5 || adv.z > 1.5) continue;
                    float dist = length(dv);
                    if (dist < 0.001 || dist > 1.5) continue;
                    float wave = sin(dist / 1.5 * PI) * q.w;
                    total += normalize(dv) * wave * invSz;
                }
                return coord + total;
            }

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
                // Tiny inward nudge for winding-number edge stability.
                // Was 0.15 — caused visible gap + bent straight edges.
                const float EPSILON_BIAS = 0.001;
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

            // Tricubic B-spline interpolation via 8 hardware-filtered lookups.
            // Sigg & Hadwiger 2005, "Fast Third-Order Texture Filtering".
            // C2-continuous — produces smooth normals naturally from the data.
            float tricubicSample(vec3 coord) {
                vec3 texSize = vec3(textureSize(map, 0));
                vec3 invSize = 1.0 / texSize;
                vec3 tc = coord * texSize - 0.5;
                vec3 f = fract(tc);
                vec3 e = floor(tc);

                // Cubic B-spline weights (all non-negative, sum to 1)
                vec3 f2 = f * f;
                vec3 f3 = f2 * f;
                vec3 omf = 1.0 - f;
                vec3 w0 = omf * omf * omf / 6.0;
                vec3 w1 = (3.0 * f3 - 6.0 * f2 + 4.0) / 6.0;
                vec3 w2 = (-3.0 * f3 + 3.0 * f2 + 3.0 * f + 1.0) / 6.0;
                vec3 w3 = f3 / 6.0;

                // Grouped pair weights (always positive)
                vec3 s0 = w0 + w1;
                vec3 s1 = w2 + w3;

                // UV for each pair — GPU LinearFilter blends the two texels
                vec3 t0 = (e - 0.5 + w1 / s0) * invSize;
                vec3 t1 = (e + 1.5 + w3 / s1) * invSize;

                // 8 hardware-filtered lookups
                float c000 = texture(map, vec3(t0.x, t0.y, t0.z)).r;
                float c100 = texture(map, vec3(t1.x, t0.y, t0.z)).r;
                float c010 = texture(map, vec3(t0.x, t1.y, t0.z)).r;
                float c110 = texture(map, vec3(t1.x, t1.y, t0.z)).r;
                float c001 = texture(map, vec3(t0.x, t0.y, t1.z)).r;
                float c101 = texture(map, vec3(t1.x, t0.y, t1.z)).r;
                float c011 = texture(map, vec3(t0.x, t1.y, t1.z)).r;
                float c111 = texture(map, vec3(t1.x, t1.y, t1.z)).r;

                // Blend using s1 as mix weight (s0 + s1 = 1)
                float c00 = mix(c000, c100, s1.x);
                float c10 = mix(c010, c110, s1.x);
                float c01 = mix(c001, c101, s1.x);
                float c11 = mix(c011, c111, s1.x);
                float c0  = mix(c00, c10, s1.y);
                float c1  = mix(c01, c11, s1.y);
                return mix(c0, c1, s1.z);
            }

            // Sample function — interpMode: 0=GPU filter only (nearest or
            // trilinear depending on texture filter), 1=bilinear Z-snap,
            // 2=tricubic B-spline.
            float sampleVolume(vec3 coord) {
                if (isClipped(coord)) {
                    return -1.0;
                }
                coord = clamp(coord, vec3(0.002), vec3(0.998));
                vec3 tc = coord;
                if (useDepthRemap) tc.z = texture(depthRemapTex, vec2(clamp(coord.z, 0.0, 1.0), 0.5)).r;
                if (interpMode == 1) {
                    // Bilinear: snap Z to nearest texel center
                    float zSize = float(textureSize(map, 0).z);
                    tc.z = (clamp(floor(tc.z * zSize), 0.0, zSize - 1.0) + 0.5) / zSize;
                } else if (interpMode == 2) {
                    return tricubicSample(tc);
                }
                return texture(map, tc).r;
            }

            // Raw texture sample for normal computation — bypasses clipping
            // so the gradient at clip boundaries reflects the true data
            // surface, eliminating the lighting seam that appeared when
            // clipped neighbors were approximated.
            float sampleForNormal(vec3 coord) {
                vec3 tc = coord;
                if (useDepthRemap) tc.z = texture(depthRemapTex, vec2(clamp(coord.z, 0.0, 1.0), 0.5)).r;
                return texture(map, tc).r;
            }

            // Gradient-based normal. Uses the unclipped data so the normal
            // is continuous across clipping boundaries — clipping is a
            // visual cut, not a data modification.
            vec3 computeNormal(vec3 coord) {
                float h = 0.01;
                vec3 lo = max(coord - h, 0.001);
                vec3 hi = min(coord + h, 0.999);
                return normalize(vec3(
                    sampleForNormal(vec3(lo.x, coord.y, coord.z)) - sampleForNormal(vec3(hi.x, coord.y, coord.z)),
                    sampleForNormal(vec3(coord.x, lo.y, coord.z)) - sampleForNormal(vec3(coord.x, hi.y, coord.z)),
                    sampleForNormal(vec3(coord.x, coord.y, lo.z)) - sampleForNormal(vec3(coord.x, coord.y, hi.z))
                ));
            }

            // Sample the shell at a given position - converts to lat/lon/depth texture coords.
            // Uses geoLon/Lat bounds for regional volumes (full-globe defaults for UU-P07).
            vec4 sampleShell(vec3 pos) {
                float r = length(pos);
                float lat = asin(pos.y / r);
                float lon = atan(pos.x, pos.z);

                // Map to regional texture coords (0-1 within geo bounds)
                float x = (lon - geoLonMin) / (geoLonMax - geoLonMin);
                float y = (geoLatMax - lat) / (geoLatMax - geoLatMin);
                if (x < 0.0 || x > 1.0 || y < 0.0 || y > 1.0) return vec4(0.0);
                float z = (outerRadius - r) / (outerRadius - innerRadius);

                float d = sampleVolume(vec3(x, y, z));
                bool inRange = d >= rangeMin && d <= rangeMax;
                if (inRange || outThresholdPreview) {
                    float gradPos = getGradientPosition(d);
                    vec3 gradColor = texture(gradientMap, vec2(gradPos, 0.5)).rgb;
                    vec4 qfS = quakeFlash(vec3(x, y, z));
                    if (quakeStrict == 0) { if (qfS.a > 0.1) gradColor = vec3(1.0); }
                    else if (qfS.a > 0.01) gradColor = mix(gradColor, vec3(1.0), qfS.a * 0.7);
                    // Alpha = d (positive = in-range, negative = out-of-threshold)
                    return vec4(gradColor, inRange ? max(d, 0.001) : -max(d, 0.001));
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

                // Early-out for regional volumes: skip fragments whose ray
                // cannot intersect the geographic data bounds. Prevents GPU
                // hang from 300 empty raymarching steps on ~95% of pixels
                // when a regional volume (MEDSEA, streamed NCOM) uses the
                // full unit sphere mesh.
                float _geoLonSpan = geoLonMax - geoLonMin;
                float _geoLatSpan = geoLatMax - geoLatMin;
                if (_geoLonSpan < 6.2 || _geoLatSpan < 3.0) {
                    float endT = seg2End > 0.0 ? seg2End : seg1End;
                    vec3 pA = vOrigin + seg1Start * rayDir;
                    vec3 pB = vOrigin + endT * rayDir;
                    vec3 pM = vOrigin + ((seg1Start + endT) * 0.5) * rayDir;

                    float latA = asin(clamp(pA.y / length(pA), -1.0, 1.0));
                    float lonA = atan(pA.x, pA.z);
                    float latB = asin(clamp(pB.y / length(pB), -1.0, 1.0));
                    float lonB = atan(pB.x, pB.z);
                    float latM = asin(clamp(pM.y / length(pM), -1.0, 1.0));
                    float lonM = atan(pM.x, pM.z);

                    float rLatMin = min(min(latA, latB), latM);
                    float rLatMax = max(max(latA, latB), latM);
                    float rLonMin = min(min(lonA, lonB), lonM);
                    float rLonMax = max(max(lonA, lonB), lonM);

                    float margin = 0.12; // ~7 degrees safety for curved paths
                    if (rLatMax < geoLatMin - margin || rLatMin > geoLatMax + margin ||
                        rLonMax < geoLonMin - margin || rLonMin > geoLonMax + margin) {
                        discard;
                    }
                }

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
                                if (samp.a != 0.0) {
                                    float otpMult = samp.a > 0.0 ? 1.0 : outThresholdOpacity;
                                    color = vec4(samp.rgb, opacity * otpMult);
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
                                if (samp.a != 0.0) {
                                    float otpMult = samp.a > 0.0 ? 1.0 : outThresholdOpacity;
                                    color = vec4(samp.rgb, opacity * otpMult);
                                    return;
                                }
                            }
                        }
                    }

                    discard;
                } else if (raycastMode == 1) {
                    // MIP mode with depth cueing, gradient opacity + diffuse lighting
                    vec4 accColor = vec4(0.0);
                    float mipT0 = seg1Start >= 0.0 ? seg1Start : seg2Start;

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
                                if (samp.a != 0.0) {
                                    // Depth cueing: front samples stronger, back fades
                                    float otpMult = samp.a > 0.0 ? 1.0 : outThresholdOpacity;
                                    float depthFade = 1.0 - (t - mipT0) / totalDistance * 0.5;
                                    float alpha = 0.1 * depthFade * otpMult;
                                    vec3 mipColor = samp.rgb;

                                    if (lightingIntensity > 0.0) {
                                        float r = length(pos);
                                        float lat = asin(pos.y / r);
                                        float lon = atan(pos.x, pos.z);
                                        vec3 tc = vec3(
                                            (lon - geoLonMin) / (geoLonMax - geoLonMin),
                                            (geoLatMax - lat) / (geoLatMax - geoLatMin),
                                            (outerRadius - r) / (outerRadius - innerRadius)
                                        );
                                        float h = 0.01;
                                        vec3 grad = vec3(
                                            sampleForNormal(tc + vec3(-h,0,0)) - sampleForNormal(tc + vec3(h,0,0)),
                                            sampleForNormal(tc + vec3(0,-h,0)) - sampleForNormal(tc + vec3(0,h,0)),
                                            sampleForNormal(tc + vec3(0,0,-h)) - sampleForNormal(tc + vec3(0,0,h))
                                        );
                                        float gradMag = length(grad);
                                        alpha = 0.1 * (1.0 + gradMag * 20.0) * depthFade * otpMult;
                                        alpha = min(alpha, 0.5);
                                        if (gradMag > 0.001) {
                                            vec3 N = grad / gradMag;
                                            vec3 L1 = normalize(vec3(1.0, 1.0, 1.0));
                                            vec3 L2 = normalize(vec3(-1.0, 1.0, -1.0));
                                            float diff = max(dot(N, L1), 0.0) * 0.3 + max(dot(N, L2), 0.0) * 0.2 + 0.5;
                                            mipColor = samp.rgb * mix(1.0, diff, lightingIntensity);
                                        }
                                        // Local ambient occlusion
                                        if (aoEnabled) {
                                            vec3 texSz = vec3(textureSize(map, 0));
                                            vec3 aoR = 3.0 / texSz;
                                            float occ = 0.0;
                                            occ += step(rangeMin, sampleForNormal(tc + vec3(aoR.x, 0.0, 0.0)));
                                            occ += step(rangeMin, sampleForNormal(tc - vec3(aoR.x, 0.0, 0.0)));
                                            occ += step(rangeMin, sampleForNormal(tc + vec3(0.0, aoR.y, 0.0)));
                                            occ += step(rangeMin, sampleForNormal(tc - vec3(0.0, aoR.y, 0.0)));
                                            occ += step(rangeMin, sampleForNormal(tc + vec3(0.0, 0.0, aoR.z)));
                                            occ += step(rangeMin, sampleForNormal(tc - vec3(0.0, 0.0, aoR.z)));
                                            mipColor *= 1.0 - (occ / 6.0) * 0.5;
                                        }
                                    }

                                    accColor.rgb += (1.0 - accColor.a) * alpha * mipColor;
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
                                if (samp.a != 0.0) {
                                    // Depth cueing: front samples stronger, back fades
                                    float otpMult = samp.a > 0.0 ? 1.0 : outThresholdOpacity;
                                    float depthFade = 1.0 - (t - mipT0) / totalDistance * 0.5;
                                    float alpha = 0.1 * depthFade * otpMult;
                                    vec3 mipColor = samp.rgb;

                                    if (lightingIntensity > 0.0) {
                                        float r = length(pos);
                                        float lat = asin(pos.y / r);
                                        float lon = atan(pos.x, pos.z);
                                        vec3 tc = vec3(
                                            (lon - geoLonMin) / (geoLonMax - geoLonMin),
                                            (geoLatMax - lat) / (geoLatMax - geoLatMin),
                                            (outerRadius - r) / (outerRadius - innerRadius)
                                        );
                                        float h = 0.01;
                                        vec3 grad = vec3(
                                            sampleForNormal(tc + vec3(-h,0,0)) - sampleForNormal(tc + vec3(h,0,0)),
                                            sampleForNormal(tc + vec3(0,-h,0)) - sampleForNormal(tc + vec3(0,h,0)),
                                            sampleForNormal(tc + vec3(0,0,-h)) - sampleForNormal(tc + vec3(0,0,h))
                                        );
                                        float gradMag = length(grad);
                                        alpha = 0.1 * (1.0 + gradMag * 20.0) * depthFade * otpMult;
                                        alpha = min(alpha, 0.5);
                                        if (gradMag > 0.001) {
                                            vec3 N = grad / gradMag;
                                            vec3 L1 = normalize(vec3(1.0, 1.0, 1.0));
                                            vec3 L2 = normalize(vec3(-1.0, 1.0, -1.0));
                                            float diff = max(dot(N, L1), 0.0) * 0.3 + max(dot(N, L2), 0.0) * 0.2 + 0.5;
                                            mipColor = samp.rgb * mix(1.0, diff, lightingIntensity);
                                        }
                                        // Local ambient occlusion
                                        if (aoEnabled) {
                                            vec3 texSz = vec3(textureSize(map, 0));
                                            vec3 aoR = 3.0 / texSz;
                                            float occ = 0.0;
                                            occ += step(rangeMin, sampleForNormal(tc + vec3(aoR.x, 0.0, 0.0)));
                                            occ += step(rangeMin, sampleForNormal(tc - vec3(aoR.x, 0.0, 0.0)));
                                            occ += step(rangeMin, sampleForNormal(tc + vec3(0.0, aoR.y, 0.0)));
                                            occ += step(rangeMin, sampleForNormal(tc - vec3(0.0, aoR.y, 0.0)));
                                            occ += step(rangeMin, sampleForNormal(tc + vec3(0.0, 0.0, aoR.z)));
                                            occ += step(rangeMin, sampleForNormal(tc - vec3(0.0, 0.0, aoR.z)));
                                            mipColor *= 1.0 - (occ / 6.0) * 0.5;
                                        }
                                    }

                                    accColor.rgb += (1.0 - accColor.a) * alpha * mipColor;
                                    accColor.a += (1.0 - accColor.a) * alpha;
                                }
                            }
                        }
                    }

                    if (accColor.a < 0.01) discard;
                    color = vec4(accColor.rgb, accColor.a * opacity);
                } else if (raycastMode == 2) {
                    // MIDA: Maximum Intensity Difference Accumulation
                    vec4 accColor = vec4(0.0);
                    float mipT0 = seg1Start >= 0.0 ? seg1Start : seg2Start;
                    float maxVal = 0.0;

                    if (seg1Start >= 0.0) {
                        for (float t = seg1Start; t < seg1End; t += delta) {
                            if (accColor.a > 0.98) break;
                            vec3 pos = vOrigin + t * rayDir;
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
                                if (samp.a != 0.0) {
                                    float absD = abs(samp.a);
                                    float otpMult = samp.a > 0.0 ? 1.0 : outThresholdOpacity;
                                    float excess = max(absD - maxVal, 0.0);
                                    maxVal = max(maxVal, absD);
                                    float depthFade = 1.0 - (t - mipT0) / totalDistance * 0.5;
                                    float alpha = (0.05 + excess * 2.0) * depthFade * otpMult;
                                    alpha = min(alpha, 0.8);
                                    vec3 midaColor = samp.rgb;
                                    if (lightingIntensity > 0.0) {
                                        float r = length(pos);
                                        float lat = asin(pos.y / r);
                                        float lon = atan(pos.x, pos.z);
                                        vec3 tc = vec3(
                                            (lon - geoLonMin) / (geoLonMax - geoLonMin),
                                            (geoLatMax - lat) / (geoLatMax - geoLatMin),
                                            (outerRadius - r) / (outerRadius - innerRadius)
                                        );
                                        float h = 0.01;
                                        vec3 grad = vec3(
                                            sampleForNormal(tc + vec3(-h,0,0)) - sampleForNormal(tc + vec3(h,0,0)),
                                            sampleForNormal(tc + vec3(0,-h,0)) - sampleForNormal(tc + vec3(0,h,0)),
                                            sampleForNormal(tc + vec3(0,0,-h)) - sampleForNormal(tc + vec3(0,0,h))
                                        );
                                        float gradMag = length(grad);
                                        if (gradMag > 0.001) {
                                            vec3 N = grad / gradMag;
                                            vec3 L1 = normalize(vec3(1.0, 1.0, 1.0));
                                            vec3 L2 = normalize(vec3(-1.0, 1.0, -1.0));
                                            float diff = max(dot(N, L1), 0.0) * 0.3 + max(dot(N, L2), 0.0) * 0.2 + 0.5;
                                            midaColor = samp.rgb * mix(1.0, diff, lightingIntensity);
                                        }
                                    }
                                    accColor.rgb += (1.0 - accColor.a) * alpha * midaColor;
                                    accColor.a += (1.0 - accColor.a) * alpha;
                                }
                            }
                        }
                    }
                    if (seg2Start >= 0.0) {
                        for (float t = seg2Start; t < seg2End; t += delta) {
                            if (accColor.a > 0.98) break;
                            vec3 pos = vOrigin + t * rayDir;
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
                                if (samp.a != 0.0) {
                                    float absD = abs(samp.a);
                                    float otpMult = samp.a > 0.0 ? 1.0 : outThresholdOpacity;
                                    float excess = max(absD - maxVal, 0.0);
                                    maxVal = max(maxVal, absD);
                                    float depthFade = 1.0 - (t - mipT0) / totalDistance * 0.5;
                                    float alpha = (0.05 + excess * 2.0) * depthFade * otpMult;
                                    alpha = min(alpha, 0.8);
                                    vec3 midaColor = samp.rgb;
                                    if (lightingIntensity > 0.0) {
                                        float r = length(pos);
                                        float lat = asin(pos.y / r);
                                        float lon = atan(pos.x, pos.z);
                                        vec3 tc = vec3(
                                            (lon - geoLonMin) / (geoLonMax - geoLonMin),
                                            (geoLatMax - lat) / (geoLatMax - geoLatMin),
                                            (outerRadius - r) / (outerRadius - innerRadius)
                                        );
                                        float h = 0.01;
                                        vec3 grad = vec3(
                                            sampleForNormal(tc + vec3(-h,0,0)) - sampleForNormal(tc + vec3(h,0,0)),
                                            sampleForNormal(tc + vec3(0,-h,0)) - sampleForNormal(tc + vec3(0,h,0)),
                                            sampleForNormal(tc + vec3(0,0,-h)) - sampleForNormal(tc + vec3(0,0,h))
                                        );
                                        float gradMag = length(grad);
                                        if (gradMag > 0.001) {
                                            vec3 N = grad / gradMag;
                                            vec3 L1 = normalize(vec3(1.0, 1.0, 1.0));
                                            vec3 L2 = normalize(vec3(-1.0, 1.0, -1.0));
                                            float diff = max(dot(N, L1), 0.0) * 0.3 + max(dot(N, L2), 0.0) * 0.2 + 0.5;
                                            midaColor = samp.rgb * mix(1.0, diff, lightingIntensity);
                                        }
                                    }
                                    accColor.rgb += (1.0 - accColor.a) * alpha * midaColor;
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

        const cameraPos = this.camera.position;
        const isOrtho = this.camera.isOrthographicCamera;

        // Skip full uniform update when camera + meshes haven't changed.
        const cx = cameraPos.x,
            cy = cameraPos.y,
            cz = cameraPos.z;
        if (
            cx === this._lastCamX &&
            cy === this._lastCamY &&
            cz === this._lastCamZ &&
            isOrtho === this._lastCamIsOrtho &&
            !this._uniformsDirty
        ) {
            return;
        }
        this._lastCamX = cx;
        this._lastCamY = cy;
        this._lastCamZ = cz;
        this._lastCamIsOrtho = isOrtho;
        this._uniformsDirty = false;

        const cameraDir = this._scratchDir;
        this.camera.getWorldDirection(cameraDir);

        for (const { mesh, mat } of this._iterMaterials()) {
            if (!mat || !mesh) continue;
            mat.uniforms.cameraPos.value.copy(cameraPos);
            mat.uniforms.cameraDirection.value.copy(cameraDir);
            mat.uniforms.isOrthographic.value = isOrtho;
            mat.side = isOrtho ? THREE.BackSide : THREE.DoubleSide;
            mat.uniforms.sdfCameraPosition.value.copy(cameraPos);
            mesh.updateMatrixWorld(true);
            mat.uniforms.modelMatrix.value.copy(mesh.matrixWorld);
        }
    }

    /** Force the next update() to re-upload uniforms (call after mesh repositioning). */
    invalidateUniforms() {
        this._uniformsDirty = true;
    }

    /**
     * Set the debug-highlight voxel (UVW in [0,1]³ texture space).
     * Pass null to clear.
     */
    setDebugVoxel(uvw) {
        this._debugVoxelActive = !!uvw;
        for (const { mat } of this._iterMaterials()) {
            if (!mat) continue;
            if (uvw) {
                mat.uniforms.debugVoxelEnabled.value = true;
                mat.uniforms.debugVoxelUVW.value.set(uvw.x, uvw.y, uvw.z);
            } else {
                mat.uniforms.debugVoxelEnabled.value = false;
            }
        }
    }

    /**
     * Tick the debug-voxel rainbow animation clock.
     * Call once per frame from the animate loop.
     */
    tickDebugVoxelTime(timeSeconds) {
        if (!this._debugVoxelActive) return;
        const hue = (timeSeconds * 0.5) % 1.0; // cycle every 2s
        for (const { mat } of this._iterMaterials()) {
            if (!mat) continue;
            mat.uniforms.debugVoxelTime.value = hue;
        }
    }

    /**
     * Update earthquake ripple data for volume deformation.
     * @param {Float32Array} data - Packed RGBA: u,v,w,amplitude (4 floats per quake)
     * @param {number} count - Number of active quakes
     */
    setQuakeRipples(data, count) {
        for (const { mat } of this._iterMaterials()) {
            if (!mat) continue;
            mat.uniforms.quakeCount.value = count;
            if (count > 0) {
                let tex = mat.uniforms.quakeMap.value;
                const width = data.length / 4;
                if (!tex || tex.image.width !== width) {
                    tex?.dispose();
                    tex = new THREE.DataTexture(data, width, 1, THREE.RGBAFormat, THREE.FloatType);
                    tex.minFilter = THREE.NearestFilter;
                    tex.magFilter = THREE.NearestFilter;
                    mat.uniforms.quakeMap.value = tex;
                }
                tex.image.data.set(data);
                tex.needsUpdate = true;
            }
        }
    }

    setQuakeRadius(radius) {
        for (const { mat } of this._iterMaterials()) {
            if (!mat) continue;
            mat.uniforms.quakeRadius.value = radius;
        }
    }

    setQuakeMode(mode) {
        for (const { mat } of this._iterMaterials()) {
            if (!mat) continue;
            mat.uniforms.quakeMode.value = mode;
        }
    }

    setQuakeLatExag(value) {
        for (const { mat } of this._iterMaterials()) {
            if (!mat) continue;
            mat.uniforms.quakeLatExag.value = value;
        }
    }

    setQuakeStrict(enabled) {
        for (const { mat } of this._iterMaterials()) {
            if (!mat) continue;
            mat.uniforms.quakeStrict.value = enabled ? 1 : 0;
        }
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
     * Legacy API: set the ACTIVE slot's planar volume texture.
     * Routes to `setDatasetTexture(_activeDatasetId, ...)` so every caller
     * that still reaches through `APP.volumeRenderer.setVolumeTexture()`
     * (e.g. timeline-animation adapters that swap per-frame textures)
     * continues to work against the slot pool.
     *
     * @param {THREE.Data3DTexture} texture
     */
    setVolumeTexture(texture) {
        if (!this._activeDatasetId) {
            // No active slot yet — stash on top-level pointer so legacy
            // bootstrap paths (_createPlanarTexture in autoLoadTestData
            // before registerDataset fires) don't drop the reference.
            this.volumeTexture = texture;
            return;
        }
        this.setDatasetTexture(this._activeDatasetId, texture, undefined);
    }

    /**
     * Legacy API: set the ACTIVE slot's spherical 3D texture.
     * @param {THREE.Data3DTexture} texture
     */
    setSphericalTexture(texture) {
        if (!this._activeDatasetId) {
            this.sphericalTexture = texture;
            return;
        }
        this.setDatasetTexture(this._activeDatasetId, undefined, texture);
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
     * Create a detached spherical (full-world) Data3DTexture. Does not
     * route it into any material — caller typically attaches it to a
     * Dataset and/or passes it to registerDataset/setDatasetTexture.
     * @param {Float32Array} data
     * @param {number} width
     * @param {number} height
     * @param {number} depth
     * @returns {THREE.Data3DTexture}
     */
    createSphericalTexture(data, width, height, depth) {
        const tex = VolumeRenderer._create3DTexture(data, width, height, depth);
        if (!this._activeDatasetId) {
            // Legacy fallback: stash on top-level pointer for pre-register
            // bootstrap paths.
            this.sphericalTexture = tex;
        } else {
            this.setDatasetTexture(this._activeDatasetId, undefined, tex);
        }
        return tex;
    }

    /**
     * Re-point every slot's material `map` uniform to whichever stored
     * texture (planar or spherical) matches the requested projection. No
     * effect on slots missing the relevant texture.
     * @param {string} mode - 'planar' or 'spherical'
     */
    applyProjectionTexture(mode) {
        for (const slot of this._datasetSlots.values()) {
            if (mode === 'spherical') {
                const tex = slot.sphericalTex || slot.planarTex;
                if (tex) {
                    if (slot.materialPlanar) slot.materialPlanar.uniforms.map.value = tex;
                    if (slot.materialSpherical) slot.materialSpherical.uniforms.map.value = tex;
                }
            } else {
                // planar
                if (slot.planarTex) {
                    if (slot.materialPlanar) slot.materialPlanar.uniforms.map.value = slot.planarTex;
                    if (slot.materialSpherical) slot.materialSpherical.uniforms.map.value = slot.planarTex;
                }
            }
        }
    }

    // ========================================================================
    // CONFIGURATION
    // ========================================================================

    /**
     * Legacy API: set the ACTIVE slot's gradient texture (Session 10).
     * Routes through `setDatasetGradient` so per-slot storage stays consistent.
     * Pre-activation callers (bootstrap in initVolumeRenderer) still reach
     * here before any slot exists — in that case we only update the top-level
     * pointer so registerDataset can use it as a default for slots that
     * register before GradientManager attaches their per-dataset texture.
     * @param {THREE.Texture} texture - 1D gradient texture
     */
    setGradientTexture(texture) {
        this.gradientTexture = texture;
        if (this._activeDatasetId && this._datasetSlots.has(this._activeDatasetId)) {
            this.setDatasetGradient(this._activeDatasetId, texture);
            return;
        }
        // Pre-slot fallback: keep the top-level pointer so registerDataset
        // can prime new slots before GradientManager swaps in per-slot refs.
        eventBus.emit(VolumeRendererEvents.TEXTURE_UPDATE, { type: 'gradient' });
    }

    /**
     * Compute whether a slot's spherical mesh should currently be visible.
     * Spherical textures cover the full world, so overlapping spherical
     * meshes would self-z-fight. For S8.2, the spherical projection only
     * renders the ACTIVE slot's spherical mesh; inactive slots are hidden
     * in spherical mode regardless of their per-slot visibility flag.
     *
     * @param {Object} slot
     * @returns {boolean}
     * @private
     */
    _shouldSlotSphericalRender(slot) {
        if (this.projection !== ProjectionMode.SPHERICAL) return false;
        if (!slot.visible) return false;
        return slot.id === this._activeDatasetId;
    }

    /**
     * Set per-slot visibility. S8.2: if `datasetId` is provided, affects
     * only that slot — multiple slots can coexist with independent eye
     * toggles. Called without an id, treats the ACTIVE slot (legacy
     * single-volume semantics).
     *
     * @param {string|boolean} datasetIdOrVisible
     * @param {boolean} [visible]
     */
    setDatasetVisible(datasetIdOrVisible, visible) {
        let datasetId, vis;
        if (typeof datasetIdOrVisible === 'boolean') {
            datasetId = this._activeDatasetId;
            vis = datasetIdOrVisible;
        } else {
            datasetId = datasetIdOrVisible;
            vis = visible;
        }
        const slot = this._datasetSlots.get(datasetId);
        if (!slot) return;

        slot.visible = vis;
        if (slot.meshPlanar) {
            slot.meshPlanar.visible = vis && this.projection === ProjectionMode.PLANAR;
        }
        if (slot.meshSpherical) {
            slot.meshSpherical.visible = this._shouldSlotSphericalRender(slot);
        }
    }

    /**
     * Set projection mode. Every slot's planar mesh visibility follows
     * its per-slot `visible` flag. Spherical mesh visibility is gated to
     * the ACTIVE slot only (see `_shouldSlotSphericalRender` for the why).
     *
     * @param {ProjectionMode} mode
     */
    setProjection(mode) {
        this.projection = mode;
        for (const slot of this._datasetSlots.values()) {
            if (slot.meshPlanar) {
                slot.meshPlanar.visible = slot.visible && mode === ProjectionMode.PLANAR;
            }
            if (slot.meshSpherical) {
                slot.meshSpherical.visible = this._shouldSlotSphericalRender(slot);
            }
        }
        // Force uniform re-upload (modelMatrix differs between planar/spherical mesh)
        this._uniformsDirty = true;
        eventBus.emit(VolumeRendererEvents.PROJECTION_CHANGE, { mode });
        log.info('Projection changed', { mode });
    }

    /**
     * Set render mode
     * @param {RenderMode|string} mode - Render mode (0/'iso' or 1/'mip')
     */
    setRenderMode(mode) {
        // Normalize: the dropdown may pass labels ("ISO Surface") or values ("iso")
        if (typeof mode === 'string') {
            const lower = mode.toLowerCase();
            if (lower.startsWith('iso')) mode = 'iso';
            else if (lower === 'mip ao' || lower === 'mip_ao') mode = 'mip_ao';
            else if (lower === 'mip lit' || lower === 'mip_lit') mode = 'mip_lit';
            else if (lower === 'mip') mode = 'mip';
            else if (lower === 'mida') mode = 'mida';
        }
        this._renderModeString = typeof mode === 'string' ? mode : mode === 0 ? 'iso' : mode === 2 ? 'mida' : 'mip';
        const modeValue =
            mode === 'iso' || mode === 0
                ? RenderMode.ISO_SURFACE
                : mode === 'mida' || mode === 2
                  ? RenderMode.MIDA
                  : RenderMode.MIP;

        this.params.renderMode = modeValue;
        const aoOn = this._renderModeString === 'mip_ao';
        // Flat MIP: force lighting to 0; ISO/MIP Lit/AO: restore stored value
        const litVal = this._renderModeString === 'mip' ? 0 : (this.params.lightingIntensity ?? 1);
        // Update ALL slot materials, not just the active one — the active
        // pointers (this.materialPlanar/Spherical) may lag behind if
        // setActiveDataset hasn't re-synced yet.
        for (const slot of this._datasetSlots.values()) {
            for (const mat of [slot.materialPlanar, slot.materialSpherical]) {
                if (!mat) continue;
                mat.uniforms.raycastMode.value = modeValue;
                mat.uniforms.lightingIntensity.value = litVal;
                mat.uniforms.aoEnabled.value = aoOn;
            }
        }
        // Also update the top-level pointers (legacy / pre-slot callers)
        [this.materialPlanar, this.materialSpherical].forEach((mat) => {
            if (!mat) return;
            mat.uniforms.raycastMode.value = modeValue;
            mat.uniforms.lightingIntensity.value = litVal;
            mat.uniforms.aoEnabled.value = aoOn;
        });
        eventBus.emit(VolumeRendererEvents.RENDER_MODE_CHANGE, { mode: modeValue });
        log.info('Render mode set:', this._renderModeString, '→ raycastMode', modeValue);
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
     * Toggle out-of-threshold preview (ghostly rendering of out-of-range voxels)
     * @param {boolean} enabled
     */
    setOutThresholdPreview(enabled) {
        for (const { mat } of this._iterMaterials()) {
            if (mat) mat.uniforms.outThresholdPreview.value = !!enabled;
        }
    }

    setOutThresholdOpacity(value) {
        for (const { mat } of this._iterMaterials()) {
            if (mat) mat.uniforms.outThresholdOpacity.value = value;
        }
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
     * Set shader interpolation mode uniform.
     * @param {number} mode - 0=GPU filter only, 1=bilinear Z-snap, 2=tricubic
     */
    _setInterpMode(mode) {
        this.params.interpMode = mode;
        for (const slot of this._datasetSlots.values()) {
            for (const mat of [slot.materialPlanar, slot.materialSpherical]) {
                if (mat) mat.uniforms.interpMode.value = mode;
            }
        }
        [this.materialPlanar, this.materialSpherical].forEach((mat) => {
            if (mat) mat.uniforms.interpMode.value = mode;
        });
    }

    /**
     * Set lighting intensity for ISO-surface mode
     * @param {number} intensity - 0 = flat color, 1 = full lighting
     */
    setLightingIntensity(intensity) {
        this.params.lightingIntensity = intensity;
        // In flat MIP mode the uniform stays at 0 (lighting disabled)
        if (this._renderModeString === 'mip') return;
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
     * @param {string} mode - 'nearest', 'bilinear', 'trilinear', or 'tricubic'
     * @param {THREE.Data3DTexture} [texture] - Optional texture to update (uses volumeTexture if not provided)
     */
    setInterpolation(mode, texture = null) {
        const tex = texture || this.volumeTexture;

        switch (mode) {
            case 'nearest':
                if (tex) {
                    tex.minFilter = THREE.NearestFilter;
                    tex.magFilter = THREE.NearestFilter;
                    tex.needsUpdate = true;
                }
                this._setInterpMode(0);
                break;

            case 'bilinear':
                // GPU LinearFilter + shader Z-snap → smooth XY, discrete depth
                if (tex) {
                    tex.minFilter = THREE.LinearFilter;
                    tex.magFilter = THREE.LinearFilter;
                    tex.needsUpdate = true;
                }
                this._setInterpMode(1);
                break;

            case 'trilinear':
                // GPU native trilinear — smooth in all 3 dimensions
                if (tex) {
                    tex.minFilter = THREE.LinearFilter;
                    tex.magFilter = THREE.LinearFilter;
                    tex.needsUpdate = true;
                }
                this._setInterpMode(0);
                break;

            case 'tricubic':
                // Cubic B-spline via 8 hardware-filtered lookups (Sigg &
                // Hadwiger 2005). C2-continuous, smooth normals from data.
                if (tex) {
                    tex.minFilter = THREE.LinearFilter;
                    tex.magFilter = THREE.LinearFilter;
                    tex.needsUpdate = true;
                }
                this._setInterpMode(2);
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

        // SDF clipping is GLOBAL — broadcast to every slot's materials so
        // a lasso selection clips every visible volumetric dataset.
        for (const { mesh, mat } of this._iterMaterials()) {
            if (!mat || !mesh) continue;

            mat.uniforms.sdfClipEnabled.value = this.sdfClip.enabled;
            mat.uniforms.sdfClipCount.value = Math.min(this.sdfClip.vertices.length, this._sdfMaxVertices);
            // Force depthMax to cover any volume depth — guarantees full cut-through
            mat.uniforms.sdfClipDepthMax.value = Math.max(depthMax, 100.0);
            mat.uniforms.sdfClipRealVertexCount.value = realVertexCount;

            if (this.sdfClip.enabled) {
                mesh.updateMatrixWorld(true);
                mat.uniforms.sdfClipPlanePoint.value.copy(planePoint);
                mat.uniforms.sdfClipPlaneNormal.value.copy(planeNormal);
                const uniformVertices = mat.uniforms.sdfClipVertices.value;
                for (let i = 0; i < Math.min(vertices.length, this._sdfMaxVertices); i++) {
                    uniformVertices[i].copy(vertices[i]);
                }
            }
        }

        eventBus.emit(VolumeRendererEvents.CLIPPING_UPDATE, {
            enabled: this.sdfClip.enabled,
            vertexCount: this.sdfClip.vertices.length,
            realVertexCount: realVertexCount,
        });
    }

    /**
     * Set SDF clip mode — global, applied to every slot.
     * @param {ClipMode} mode - Clip mode (subtract or add)
     */
    setSDFClipMode(mode) {
        this.sdfClip.mode = mode;
        for (const { mat } of this._iterMaterials()) {
            if (mat) mat.uniforms.sdfClipMode.value = mode;
        }
    }

    /**
     * Clear SDF clipping — global, applied to every slot.
     */
    clearSDFClipping() {
        this.sdfClip.enabled = false;
        for (const { mat } of this._iterMaterials()) {
            if (mat) mat.uniforms.sdfClipEnabled.value = false;
        }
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
        // Tear down every slot's materials (geometries + templates are
        // handled by BaseRenderer.trackDisposable).
        for (const slot of this._datasetSlots.values()) {
            slot.materialPlanar?.dispose?.();
            slot.materialSpherical?.dispose?.();
        }
        this._datasetSlots.clear();
        this._activeDatasetId = null;

        this.volumeTexture = null;
        this.sphericalTexture = null;
        this.gradientTexture = null;
        this.meshPlanar = null;
        this.meshSpherical = null;
        this.materialPlanar = null;
        this.materialSpherical = null;
        this.camera = null;
        super.dispose();
        log.info('Volume renderer disposed');
    }
}

export default VolumeRenderer;
