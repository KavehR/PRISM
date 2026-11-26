/**
 * @module CoastlineRenderer
 * @description Renderer for coastline overlays on volume visualizations
 *
 * Supports:
 * - Planar projection with viewport-based clipping
 * - Spherical projection with view-dependent opacity
 * - Automatic caching for performance
 * - Visibility toggle and opacity control
 *
 * @maintainer AI-optimized - Key concepts:
 *   - Planar: 2D lines on XZ plane, clipped to viewport region
 *   - Spherical: 3D lines on sphere surface, custom shader for opacity
 *   - Caching: Planar cached by viewport and scale, made only while shown on the plane; Spherical cached once
 *   - GeoJSON: Expects MultiLineString format from coastlines.json
 *
 * @example
 * import { CoastlineRenderer } from './CoastlineRenderer.js';
 *
 * const coastlines = new CoastlineRenderer(scene, {
 *     color: 0xffffff,
 *     opacity: 0.8
 * });
 *
 * // Load and initialize
 * await coastlines.loadData('data/coastlines.json');
 * coastlines.init(camera);
 *
 * // Set projection mode
 * coastlines.setProjection('spherical');
 *
 * @license MIT
 */

import * as THREE from 'three';
import { BaseRenderer, RendererState } from './BaseRenderer.js';
import { eventBus } from '../../utils/EventBus.js';
import { createLogger } from '../../utils/Logger.js';
import { GLOBE_R, LEGACY_PLANAR_Y, lonLatToSphere } from '../../utils/CoordinateTransforms.js';

const log = createLogger('CoastlineRenderer');

// ============================================================================
// CONSTANTS
// ============================================================================

/**
 * Projection modes
 * @enum {string}
 */
export const ProjectionMode = {
    PLANAR: 'planar',
    SPHERICAL: 'spherical',
};

/**
 * The globe's coastlines lie on the terrain's sea level (GLOBE_R.coast: its coast; drawn over it without a depth test)
 */
const SPHERICAL_SURFACE_RADIUS = GLOBE_R.coast;

/**
 * Default render order (draw on top)
 */
const RENDER_ORDER = 999;

// ============================================================================
// COASTLINE RENDERER EVENTS
// ============================================================================

/**
 * Coastline renderer events
 * @enum {string}
 */
export const CoastlineRendererEvents = {
    DATA_LOADED: 'coastline:dataLoaded',
    PROJECTION_CHANGE: 'coastline:projectionChange',
    VISIBILITY_CHANGE: 'coastline:visibilityChange',
    REGENERATED: 'coastline:regenerated',
};

// ============================================================================
// COASTLINE RENDERER CLASS
// ============================================================================

/**
 * Renderer for coastline overlays
 * @extends BaseRenderer
 */
export class CoastlineRenderer extends BaseRenderer {
    /**
     * Create a CoastlineRenderer
     * @param {THREE.Scene} scene - Three.js scene
     * @param {Object} [options={}] - Configuration options
     * @param {number} [options.color=0xffffff] - Line color
     * @param {number} [options.opacity=0.8] - Line opacity
     * @param {string} [options.projection='planar'] - Initial projection mode
     * @param {Object} [options.globeClip] - GlobeBoxClip: on the globe only what lies inside its box is drawn
     */
    constructor(scene, options = {}) {
        super('coastline', scene, options);

        /**
         * Line color
         * @type {number}
         */
        this.color = options.color !== undefined ? options.color : 0xffffff;

        /**
         * Line opacity
         * @type {number}
         */
        this.opacity = options.opacity !== undefined ? options.opacity : 0.8;

        /**
         * Current projection mode
         * @type {ProjectionMode}
         */
        this.projection = options.projection || ProjectionMode.PLANAR;

        /**
         * Raw coastline data (MultiLineString array)
         * @type {Array|null}
         */
        this.coastlinesData = null;

        /**
         * Planar coastlines group
         * @type {THREE.Group|null}
         */
        this.groupPlanar = null;

        /**
         * Spherical coastlines group
         * @type {THREE.Group|null}
         */
        this.groupSpherical = null;

        /**
         * Cached viewport for planar coastlines
         * @type {Object|null}
         */
        this.cachedPlanarViewport = null;

        /**
         * Whether spherical coastlines are cached
         * @type {boolean}
         */
        this.sphericalCached = false;

        /**
         * Spherical shader material (shared)
         * @type {THREE.ShaderMaterial|null}
         */
        this.sphericalMaterial = null;

        /**
         * The layer's cut at the globe's data viewport box (GlobeBoxClip), or null
         * @type {Object|null}
         */
        this.globeClip = options.globeClip ?? null;

        /**
         * Camera reference
         * @type {THREE.Camera|null}
         */
        this.camera = null;

        /**
         * Current viewport/region for planar mode
         * @type {Object}
         */
        this.viewport = {
            lonMin: -180,
            lonMax: 180,
            latMin: -90,
            latMax: 90,
        };

        /**
         * Mesh scale for planar mode
         * @type {Object}
         */
        this.meshScale = { x: 1, z: 1 };

        /**
         * Y position offset for planar coastlines
         * @type {number}
         */
        this.planarYOffset = LEGACY_PLANAR_Y.volumeTop;
    }

    // ========================================================================
    // DATA LOADING
    // ========================================================================

    /**
     * Load coastline data from JSON file
     * @param {string} url - URL to coastlines.json
     * @returns {Promise<boolean>} Success status
     */
    async loadData(url) {
        log.time('loadData');
        try {
            const response = await fetch(url);
            if (!response.ok) {
                throw new Error(`HTTP ${response.status}: ${response.statusText}`);
            }
            this.coastlinesData = await response.json();
            log.timeEnd('loadData');
            log.info('Coastlines loaded', {
                multiLineStrings: this.coastlinesData.length,
            });
            eventBus.emit(CoastlineRendererEvents.DATA_LOADED, {
                count: this.coastlinesData.length,
            });
            return true;
        } catch (error) {
            log.error('Failed to load coastlines', error);
            return false;
        }
    }

    /**
     * Set coastline data directly
     * @param {Array} data - MultiLineString array
     */
    setData(data) {
        this.coastlinesData = data;
        // Invalidate caches
        this.cachedPlanarViewport = null;
        this.sphericalCached = false;
        eventBus.emit(CoastlineRendererEvents.DATA_LOADED, {
            count: data.length,
        });
    }

    // ========================================================================
    // INITIALIZATION
    // ========================================================================

    /**
     * Initialize renderer
     * @param {THREE.Camera} camera - Camera reference
     */
    init(camera) {
        log.time('init');
        this.camera = camera;
        this.initBase();

        // Create groups
        this.groupPlanar = new THREE.Group();
        this.groupPlanar.name = 'coastlines-planar';
        this.groupPlanar.renderOrder = RENDER_ORDER;

        this.groupSpherical = new THREE.Group();
        this.groupSpherical.name = 'coastlines-spherical';
        this.groupSpherical.renderOrder = RENDER_ORDER;

        // Add to scene
        this.addToScene(this.groupPlanar);
        this.addToScene(this.groupSpherical);

        // Create geometries if data is loaded
        if (this.coastlinesData) {
            this.createGeometries();
        }

        // Set initial visibility
        this._updateVisibility();

        this.state = RendererState.READY;
        log.timeEnd('init');
        log.info('CoastlineRenderer initialized', { projection: this.projection });
    }

    // ========================================================================
    // GEOMETRY CREATION
    // ========================================================================

    /**
     * Create both planar and spherical geometries
     */
    createGeometries() {
        if (!this.coastlinesData) {
            log.warn('No coastline data loaded');
            return;
        }
        this.createPlanarCoastlines();
        this.createSphericalCoastlines();
    }

    /**
     * Create planar coastline geometries
     * Uses viewport clipping and caching
     */
    createPlanarCoastlines() {
        if (!this.coastlinesData) return;

        // Made only while they can show (shown, on the plane): hidden or on the globe, the next view's are made once
        // they show (_updateVisibility). Before, every view change rebuilt them, twice (the viewport, then the
        // scale), hidden too: about 45 % of a pan's CPU (Kaveh 2026-11-22, "Fix the issues you found")
        if (!this.groupPlanar || !this._planarShown()) {
            this._planarPending = true;
            return;
        }
        this._planarPending = false;

        // Check if the viewport or the scale changed
        const currentViewport = { ...this.viewport, scaleX: this.meshScale.x, scaleZ: this.meshScale.z };
        if (this._viewportsEqual(this.cachedPlanarViewport, currentViewport) && this.groupPlanar.children.length > 0) {
            return; // Use cached
        }

        log.time('createPlanarCoastlines');

        // Clear existing
        this._clearGroup(this.groupPlanar);

        // Create material
        const material = new THREE.LineBasicMaterial({
            color: this.color,
            transparent: true,
            opacity: this.opacity,
            depthTest: false,
            depthWrite: false,
        });
        this.trackDisposable(material);

        // Calculate scale based on viewport aspect ratio
        const lonRange = this.viewport.lonMax - this.viewport.lonMin;
        const latRange = this.viewport.latMax - this.viewport.latMin;
        const geoAspect = lonRange / latRange;
        const meshAspect = this.meshScale.x / this.meshScale.z;

        let scaleX, scaleZ;
        if (geoAspect > meshAspect) {
            scaleX = this.meshScale.x;
            scaleZ = scaleX / geoAspect;
        } else {
            scaleZ = this.meshScale.z;
            scaleX = scaleZ * geoAspect;
        }

        // Create line segments — split into separate THREE.Line objects when
        // points leave and re-enter the viewport to avoid diagonal artifacts.
        let lineCount = 0;
        const epsilon = 0.0001;
        const addSegment = (pts) => {
            if (pts.length < 2) return;
            const geometry = new THREE.BufferGeometry().setFromPoints(pts);
            const line = new THREE.Line(geometry, material);
            line.renderOrder = RENDER_ORDER;
            this.groupPlanar.add(line);
            this.trackDisposable(geometry);
            lineCount++;
        };

        this.coastlinesData.forEach((multiLineString) => {
            multiLineString.forEach((lineString) => {
                let segment = [];
                for (let i = 0; i < lineString.length; i++) {
                    const [lon, lat] = lineString[i];
                    const norm = this._geoToNormalized(lon, lat);

                    if (norm.x >= -epsilon && norm.x <= 1 + epsilon && norm.y >= -epsilon && norm.y <= 1 + epsilon) {
                        const x = (norm.x - 0.5) * scaleX;
                        const z = (norm.y - 0.5) * scaleZ;
                        segment.push(new THREE.Vector3(x, 0, z));
                    } else {
                        // Point outside viewport — flush current segment, start fresh
                        addSegment(segment);
                        segment = [];
                    }
                }
                addSegment(segment);
            });
        });

        // Set position
        this.groupPlanar.position.y = this.planarYOffset;

        // Cache viewport
        this.cachedPlanarViewport = currentViewport;

        log.timeEnd('createPlanarCoastlines');
        log.debug('Planar coastlines created', { lineCount });
        eventBus.emit(CoastlineRendererEvents.REGENERATED, {
            mode: 'planar',
            lineCount,
        });
    }

    /**
     * Create spherical coastline geometries
     * Uses view-dependent shader and permanent caching
     */
    createSphericalCoastlines() {
        if (!this.coastlinesData) return;

        // Spherical coastlines are cached permanently
        if (this.sphericalCached && this.groupSpherical.children.length > 0) {
            return;
        }

        log.time('createSphericalCoastlines');

        // Clear existing
        this._clearGroup(this.groupSpherical);

        // Create shader material for view-dependent opacity. cameraPosition is three's own (the camera drawn with):
        // a uniform of that name here would hold the camera where it was at the start and win over it.
        this.sphericalMaterial = new THREE.ShaderMaterial({
            uniforms: {
                color: { value: new THREE.Color(this.color) },
                baseOpacity: { value: this.opacity },
            },
            vertexShader: this._getSphericalVertexShader(),
            fragmentShader: this._getSphericalFragmentShader(),
            transparent: true,
            depthTest: false,
            depthWrite: false,
        });
        // Only inside the globe's data viewport box (the layer's cut)
        this.globeClip?.patch(this.sphericalMaterial);
        this.trackDisposable(this.sphericalMaterial);

        // Create line segments
        let lineCount = 0;
        this.coastlinesData.forEach((multiLineString) => {
            multiLineString.forEach((lineString) => {
                const points = [];
                for (let i = 0; i < lineString.length; i++) {
                    const [lon, lat] = lineString[i];
                    points.push(new THREE.Vector3().fromArray(lonLatToSphere(lon, lat, SPHERICAL_SURFACE_RADIUS)));
                }

                if (points.length >= 2) {
                    const geometry = new THREE.BufferGeometry().setFromPoints(points);
                    const line = new THREE.Line(geometry, this.sphericalMaterial);
                    line.renderOrder = RENDER_ORDER;
                    this.groupSpherical.add(line);
                    this.trackDisposable(geometry);
                    lineCount++;
                }
            });
        });

        // Mark as cached
        this.sphericalCached = true;

        log.timeEnd('createSphericalCoastlines');
        log.debug('Spherical coastlines created', { lineCount });
        eventBus.emit(CoastlineRendererEvents.REGENERATED, {
            mode: 'spherical',
            lineCount,
        });
    }

    // ========================================================================
    // SHADERS
    // ========================================================================

    /**
     * Get spherical vertex shader
     * @returns {string}
     * @private
     */
    _getSphericalVertexShader() {
        return `
            varying vec3 vPosition;
            varying vec3 vViewDirection;

            void main() {
                vPosition = position;
                vec4 worldPosition = modelMatrix * vec4(position, 1.0);
                vViewDirection = normalize(cameraPosition - worldPosition.xyz);
                gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
            }
        `;
    }

    /**
     * Get spherical fragment shader
     * @returns {string}
     * @private
     */
    _getSphericalFragmentShader() {
        return `
            uniform vec3 color;
            uniform float baseOpacity;

            varying vec3 vPosition;
            varying vec3 vViewDirection;

            void main() {
                // Calculate the normal at this point (radial direction from sphere center)
                vec3 normal = normalize(vPosition);

                // Calculate how much this point faces the camera
                float facing = dot(normal, vViewDirection);

                // Map facing from [-1, 1] to opacity range
                // facing = 1.0 (front): full opacity
                // facing = 0.0 (side): medium opacity
                // facing = -1.0 (back): very low opacity
                float opacity = mix(0.05, baseOpacity, smoothstep(-1.0, 0.5, facing));

                gl_FragColor = vec4(color, opacity);
            }
        `;
    }

    // ========================================================================
    // UPDATES
    // ========================================================================

    /**
     * Kept for older pages: the globe's shader reads three's own cameraPosition (the camera drawn with), so nothing
     * needs updating per frame.
     * @param {THREE.Camera} [camera]
     */
    update(camera) {
        if (camera) this.camera = camera;
    }

    /**
     * Set viewport for planar mode
     * @param {number} lonMin - Minimum longitude
     * @param {number} lonMax - Maximum longitude
     * @param {number} latMin - Minimum latitude
     * @param {number} latMax - Maximum latitude
     */
    setViewport(lonMin, lonMax, latMin, latMax) {
        this.viewport = { lonMin, lonMax, latMin, latMax };
        // Regenerate planar coastlines with new viewport
        if (this.coastlinesData) {
            this.createPlanarCoastlines();
        }
    }

    /**
     * Set mesh scale for planar mode
     * @param {number} x - X scale
     * @param {number} z - Z scale
     */
    setMeshScale(x, z) {
        // The same scale (a pan): nothing to make again
        if (this.meshScale.x === x && this.meshScale.z === z) return;
        this.meshScale = { x, z };
        if (this.coastlinesData) {
            this.createPlanarCoastlines();
        }
    }

    /**
     * The planar view and its scale at once: one rebuild for a view change that changes both (a zoom)
     * @param {number} lonMin
     * @param {number} lonMax
     * @param {number} latMin
     * @param {number} latMax
     * @param {number} x - X scale
     * @param {number} z - Z scale
     */
    setView(lonMin, lonMax, latMin, latMax, x, z) {
        this.viewport = { lonMin, lonMax, latMin, latMax };
        this.meshScale = { x, z };
        if (this.coastlinesData) this.createPlanarCoastlines();
    }

    /**
     * Set Y offset for planar coastlines
     * @param {number} offset - Y offset value
     */
    setPlanarYOffset(offset) {
        this.planarYOffset = offset;
        if (this.groupPlanar) {
            this.groupPlanar.position.y = offset;
        }
    }

    // ========================================================================
    // CONFIGURATION
    // ========================================================================

    /**
     * Set projection mode
     * @param {ProjectionMode|string} mode - Projection mode
     */
    setProjection(mode) {
        this.projection = mode;
        this._updateVisibility();
        eventBus.emit(CoastlineRendererEvents.PROJECTION_CHANGE, { mode });
        log.debug('Projection changed', { mode });
    }

    /**
     * Set visibility
     * @param {boolean} visible - Whether coastlines are visible
     */
    setVisible(visible) {
        this.visible = visible;
        this._updateVisibility();
        eventBus.emit(CoastlineRendererEvents.VISIBILITY_CHANGE, { visible });
    }

    /**
     * Set line color
     * @param {number|THREE.Color} color - Line color
     */
    setColor(color) {
        this.color = color instanceof THREE.Color ? color.getHex() : color;

        // Update planar material
        if (this.groupPlanar) {
            this.groupPlanar.traverse((child) => {
                if (child.material && child.material.color) {
                    child.material.color.setHex(this.color);
                }
            });
        }

        // Update spherical material
        if (this.sphericalMaterial) {
            this.sphericalMaterial.uniforms.color.value.setHex(this.color);
        }
    }

    /**
     * Set line opacity
     * @param {number} opacity - Opacity (0-1)
     */
    setOpacity(opacity) {
        this.opacity = opacity;

        // Update planar material
        if (this.groupPlanar) {
            this.groupPlanar.traverse((child) => {
                if (child.material && child.material.opacity !== undefined) {
                    child.material.opacity = opacity;
                }
            });
        }

        // Update spherical material
        if (this.sphericalMaterial) {
            this.sphericalMaterial.uniforms.baseOpacity.value = opacity;
        }
    }

    // ========================================================================
    // PRIVATE METHODS
    // ========================================================================

    /**
     * Update visibility based on projection and visible flag
     * @private
     */
    _updateVisibility() {
        if (this.groupPlanar) {
            this.groupPlanar.visible = this.visible && this.projection === ProjectionMode.PLANAR;
        }
        if (this.groupSpherical) {
            this.groupSpherical.visible = this.visible && this.projection === ProjectionMode.SPHERICAL;
        }
        // Shown on the plane again: its lines for the view now (none made while they could not show)
        if (this._planarPending && this._planarShown()) this.createPlanarCoastlines();
    }

    /**
     * @returns {boolean} Whether its planar lines can show: shown, on the plane
     * @private
     */
    _planarShown() {
        return this.visible !== false && this.projection === ProjectionMode.PLANAR;
    }

    /**
     * Convert geo coordinates to normalized viewport coordinates
     * @param {number} lon - Longitude
     * @param {number} lat - Latitude
     * @returns {{x: number, y: number}} Normalized coordinates (0-1)
     * @private
     */
    _geoToNormalized(lon, lat) {
        const x = (lon - this.viewport.lonMin) / (this.viewport.lonMax - this.viewport.lonMin);
        const y = (this.viewport.latMax - lat) / (this.viewport.latMax - this.viewport.latMin);
        return { x, y };
    }

    /**
     * Check if two viewports are equal
     * @param {Object} a - First viewport
     * @param {Object} b - Second viewport
     * @returns {boolean}
     * @private
     */
    _viewportsEqual(a, b) {
        if (!a || !b) return false;
        return (
            a.lonMin === b.lonMin &&
            a.lonMax === b.lonMax &&
            a.latMin === b.latMin &&
            a.latMax === b.latMax &&
            a.scaleX === b.scaleX &&
            a.scaleZ === b.scaleZ
        );
    }

    /**
     * Clear all children from a group
     * @param {THREE.Group} group - Group to clear
     * @private
     */
    _clearGroup(group) {
        while (group.children.length > 0) {
            const child = group.children[0];
            group.remove(child);
            if (child.geometry) child.geometry.dispose();
            // Material is shared, disposed separately
        }
    }

    // ========================================================================
    // DISPOSAL
    // ========================================================================

    /**
     * Dispose of renderer resources
     */
    dispose() {
        this._clearGroup(this.groupPlanar);
        this._clearGroup(this.groupSpherical);
        this.coastlinesData = null;
        this.cachedPlanarViewport = null;
        this.sphericalCached = false;
        this.sphericalMaterial = null;
        this.camera = null;
        super.dispose();
        log.info('CoastlineRenderer disposed');
    }
}

export default CoastlineRenderer;
