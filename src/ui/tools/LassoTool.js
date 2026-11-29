/**
 * @module LassoTool
 * @description Unified lasso selection tool with freehand and polygonal modes
 *
 * Provides interactive polygon/freehand drawing on 3D volumes with:
 * - Freehand mode: Draw continuous paths with mouse drag
 * - Polygonal mode: Click-to-place vertices with dragging support
 * - SDF-based GPU clipping for high-performance rendering
 * - Douglas-Peucker simplification for freehand paths
 * - Visual feedback with canvas overlay and 3D markers
 *
 * @maintainer AI-optimized - Key concepts:
 *   - Freehand: Screen-space drawing → raycast to 3D → simplify → clip
 *   - Polygonal: Click vertices → raycast each → connect → clip
 *   - SDF: Winding number algorithm for point-in-polygon on GPU
 *
 * @example
 * import { LassoTool } from './LassoTool.js';
 *
 * const lasso = new LassoTool(scene, camera, canvas, {
 *     onClippingUpdate: (clipData) => volumeLayer.setLasso(clipData)
 * });
 *
 * // Switch modes
 * lasso.setMode('freehand'); // or 'polygonal'
 *
 * // Start drawing
 * lasso.startDrawing();
 *
 * @license MIT
 */

import * as THREE from 'three';
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { eventBus } from '../../utils/EventBus.js';
import { createLogger } from '../../utils/Logger.js';
import { sphericalToCartesian } from '../../utils/CoordinateTransforms.js';
import { projectHistory } from '../../history/ProjectHistory.js';

const log = createLogger('LassoTool');

// ============================================================================
// CONSTANTS
// ============================================================================

/**
 * Lasso drawing modes
 * @enum {string}
 */
export const LassoMode = {
    FREEHAND: 'freehand',
    POLYGONAL: 'polygonal',
};

/**
 * Tool states
 * @enum {string}
 */
export const LassoState = {
    IDLE: 'idle',
    DRAWING: 'drawing',
    EDITING: 'editing',
    DRAGGING_VERTEX: 'draggingVertex',
    DRAGGING_SEGMENT: 'draggingSegment',
};

/**
 * Clip modes
 * @enum {number}
 */
export const ClipMode = {
    SUBTRACT: 0, // Remove inside polygon
    ADD: 1, // Keep only inside polygon
};

/**
 * Lasso tool events
 * @enum {string}
 */
export const LassoEvents = {
    STATE_CHANGE: 'lasso:stateChange',
    MODE_CHANGE: 'lasso:modeChange',
    VERTEX_ADDED: 'lasso:vertexAdded',
    VERTEX_MOVED: 'lasso:vertexMoved',
    VERTEX_REMOVED: 'lasso:vertexRemoved',
    PATH_UPDATED: 'lasso:pathUpdated',
    POLYGON_VALIDATED: 'lasso:polygonValidated',
    CLIPPING_UPDATE: 'lasso:clippingUpdate',
    CLEARED: 'lasso:cleared',
};

/**
 * Default options
 */
const DEFAULT_OPTIONS = {
    // Mode
    mode: LassoMode.POLYGONAL,
    clipMode: ClipMode.SUBTRACT,

    // Polygonal mode
    maxVertices: 8,
    vertexRadius: 6,
    hitThreshold: 15,
    segmentHitThreshold: 10,

    // Freehand mode
    pointDensity: 5, // Min pixels between points
    maxPoints: 500, // Max points in path
    simplifyEpsilon: 2.0, // Douglas-Peucker epsilon
    minSimplifiedPoints: 3,
    maxSimplifiedPoints: 8, // Default max vertices for freehand (matches UI)

    // Appearance
    lineColor: '#ff4444',
    lineColorAdd: '#44ff44',
    vertexColor: '#ff0000',
    highlightColor: '#ffff00',

    // Clipping
    depthPadding: 0.1,
    backPlaneMargin: 0.1,

    // Volume bounds for 2-vertex clipping
    // These should match or exceed the actual mesh half-extents in world space
    // Default is larger than typical use to ensure full coverage
    volumeHalfSize: new THREE.Vector3(1.0, 0.5, 0.5),

    // Geographic bounds for coordinate display (optional)
    // If provided, vertex labels will show lat/lon instead of world coords
    geoBounds: null, // { lonMin, lonMax, latMin, latMax }
};

// ============================================================================
// VERTEX CLASS
// ============================================================================

/**
 * Represents a lasso vertex (used in polygonal mode)
 */
export class LassoVertex {
    constructor(worldPos, geoCoords = {}) {
        this.worldPos = worldPos.clone();
        this.screenPos = { x: 0, y: 0 };
        this.lat = geoCoords.lat || 0;
        this.lon = geoCoords.lon || 0;
        this.depth = geoCoords.depth || 0;
        this.isVirtual = false;
    }

    updateScreenPos(camera, width, height) {
        const pos = this.worldPos.clone().project(camera);
        this.screenPos.x = ((pos.x + 1) * width) / 2;
        this.screenPos.y = ((-pos.y + 1) * height) / 2;
    }

    clone() {
        const v = new LassoVertex(this.worldPos, {
            lat: this.lat,
            lon: this.lon,
            depth: this.depth,
        });
        v.screenPos = { ...this.screenPos };
        v.isVirtual = this.isVirtual;
        return v;
    }
}

// ============================================================================
// LASSO TOOL CLASS
// ============================================================================

/**
 * Unified lasso selection tool
 */
export class LassoTool {
    /**
     * Create a LassoTool
     * @param {THREE.Scene} scene - Three.js scene
     * @param {THREE.Camera} camera - Three.js camera
     * @param {HTMLCanvasElement|Object} [renderCanvasOrOptions] - WebGL canvas OR options object
     * @param {Object} [options={}] - Configuration options (if 3rd param is canvas)
     */
    constructor(scene, camera, renderCanvasOrOptions, options = {}) {
        this.scene = scene;
        this.camera = camera;

        // Handle backward compatibility: can be (scene, camera, options) or (scene, camera, canvas, options)
        if (renderCanvasOrOptions instanceof HTMLCanvasElement) {
            this.renderCanvas = renderCanvasOrOptions;
            this.options = { ...DEFAULT_OPTIONS, ...options };
        } else {
            // renderCanvasOrOptions is actually the options object
            this.renderCanvas = document.querySelector('canvas') || document.body;
            this.options = { ...DEFAULT_OPTIONS, ...(renderCanvasOrOptions || {}) };
        }

        // State
        this.mode = this.options.mode;
        this.state = LassoState.IDLE;
        this.clipMode = this.options.clipMode;
        this.validated = false;

        // Polygonal mode data
        this.vertices = [];
        this.creationPlane = null;
        this.extrusionAxis = null;
        this._planarExtrusionAxis = null; // Stores planar axis when switching to spherical
        this.draggingVertexIndex = null;
        this.hoveredVertexIndex = null;
        this.draggingSegmentIndex = null;
        this.hoveredSegmentIndex = null;
        this.dragStartPos = { x: 0, y: 0 };
        this.dragBeforeState = null; // For history tracking during drag operations

        // Freehand mode data
        this.freehandPath = []; // Screen space points {x, y}
        this.freehand3DPath = []; // World space THREE.Vector3[]
        this.isDrawingFreehand = false;
        this.originalFreehandScreenPath = []; // Original screen path for preview display
        this.original3DPath = []; // Original 3D world positions for resampling (not screen coords)

        // Raycasting
        this.raycaster = new THREE.Raycaster();
        this.targetMesh = null;

        // Callbacks (use this.options which is properly merged)
        this.onClippingUpdate = this.options.onClippingUpdate || null;
        this.onValidated = this.options.onValidated || null;
        this.onDragStart = this.options.onDragStart || null; // Called when dragging vertex/segment starts
        this.onDragEnd = this.options.onDragEnd || null; // Called when dragging vertex/segment ends
        this.getExtrusionAxisForViewCallback = this.options.getExtrusionAxisForView || null;

        // View-dependent clipping
        this.currentView = 'persp'; // persp, top, bottom, front, rear, left, right
        this.creationView = null; // View when polygon was created (locked after first vertex)
        this.currentProjection = 'planar'; // 'planar' or 'spherical' - affects clipping calculation
        this.originalPathProjection = null; // Projection mode when original3DPath was stored

        // Create overlay canvas for freehand drawing
        this._createOverlayCanvas();

        // 3D visual elements
        this.visualsGroup = new THREE.Group();
        this.visualsGroup.name = 'lasso-visuals';
        this.scene.add(this.visualsGroup);
        this.vertexMarkers = [];
        this.vertexLabels = []; // CSS2D labels for vertices
        this.lineSegments = [];
        this.closingPreviewLine = null; // Dashed line showing polygon closure preview
        this.highlightMesh = null;
        this._createHighlightMesh();

        // Cursor preview label (shows coordinates before adding vertex)
        this.cursorLabel = null;
        this._createCursorLabel();

        // Raycast plane helper - invisible plane for capturing clicks in orthographic views
        this.raycastPlane = null;
        this._createRaycastPlane();

        // Bind event handlers
        this._onMouseDown = this._onMouseDown.bind(this);
        this._onMouseMove = this._onMouseMove.bind(this);
        this._onMouseUp = this._onMouseUp.bind(this);
        this._onKeyDown = this._onKeyDown.bind(this);

        log.info('LassoTool initialized', { mode: this.mode });
    }

    // ========================================================================
    // COORDINATE CONVERSION
    // ========================================================================

    /**
     * Convert world coordinates (X, Z) to geographic coordinates (lon, lat)
     * @param {THREE.Vector3} worldPos - World position
     * @returns {{lon: number, lat: number}} Geographic coordinates
     */
    _worldToGeo(worldPos) {
        const geoBounds = this.options.geoBounds;
        if (!geoBounds) {
            return { lon: 0, lat: 0 };
        }

        const halfSize = this.options.volumeHalfSize;

        // World X ranges from -halfSize.x to +halfSize.x → longitude from lonMin to lonMax
        const normalizedX = (worldPos.x + halfSize.x) / (2 * halfSize.x);
        const lon = geoBounds.lonMin + normalizedX * (geoBounds.lonMax - geoBounds.lonMin);

        // World Z ranges from -halfSize.z (north) to +halfSize.z (south) → lat from latMax to latMin
        const normalizedZ = (worldPos.z + halfSize.z) / (2 * halfSize.z);
        const lat = geoBounds.latMax - normalizedZ * (geoBounds.latMax - geoBounds.latMin);

        return { lon, lat };
    }

    /**
     * Convert geographic coordinates (lon, lat) back to planar world coordinates
     * Inverse of _worldToGeo()
     * @param {number} lon - Longitude in degrees
     * @param {number} lat - Latitude in degrees
     * @returns {THREE.Vector3} World position for planar mesh
     */
    _geoToWorldPlanar(lon, lat) {
        const geoBounds = this.options.geoBounds;
        const halfSize = this.options.volumeHalfSize;

        if (!geoBounds) {
            return new THREE.Vector3(0, halfSize.y, 0);
        }

        // Inverse of _worldToGeo:
        // lon = lonMin + normalizedX * (lonMax - lonMin)  → normalizedX = (lon - lonMin) / (lonMax - lonMin)
        // lat = latMax - normalizedZ * (latMax - latMin)  → normalizedZ = (latMax - lat) / (latMax - latMin)
        const normalizedX = (lon - geoBounds.lonMin) / (geoBounds.lonMax - geoBounds.lonMin);
        const normalizedZ = (geoBounds.latMax - lat) / (geoBounds.latMax - geoBounds.latMin);

        // normalizedX = (worldX + halfSize.x) / (2 * halfSize.x)  → worldX = normalizedX * 2 * halfSize.x - halfSize.x
        const worldX = normalizedX * 2 * halfSize.x - halfSize.x;
        const worldZ = normalizedZ * 2 * halfSize.z - halfSize.z;
        const worldY = halfSize.y; // Top of volume

        return new THREE.Vector3(worldX, worldY, worldZ);
    }

    /**
     * Convert spherical Cartesian coordinates (x, y, z) on the sphere to geographic (lon, lat)
     * Used when dragging vertices in spherical mode
     * @param {THREE.Vector3} worldPos - Position on the sphere surface
     * @returns {{lon: number, lat: number}} Geographic coordinates in degrees
     */
    _sphericalCartesianToGeo(worldPos) {
        const r = worldPos.length();
        if (r < 0.001) {
            return { lon: 0, lat: 0 };
        }

        // lon = atan2(x, z) in degrees
        const lon = Math.atan2(worldPos.x, worldPos.z) * (180 / Math.PI);
        // lat = asin(y / r) in degrees
        const lat = Math.asin(Math.max(-1, Math.min(1, worldPos.y / r))) * (180 / Math.PI);

        return { lon, lat };
    }

    /**
     * Constrain a world position to lie on the sphere surface (radius 1.0)
     * @param {THREE.Vector3} worldPos - Input position
     * @returns {THREE.Vector3} Position normalized to sphere surface
     */
    _constrainToSphere(worldPos) {
        const r = worldPos.length();
        if (r < 0.001) {
            // Avoid division by zero - return a default point on sphere
            return new THREE.Vector3(0, 1, 0);
        }
        // Normalize to radius 1.0 (sphere surface)
        return worldPos.clone().multiplyScalar(1.0 / r);
    }

    /**
     * Convert an array of 3D points from one projection mode to another
     * Used when resampling freehand paths after projection has changed
     * @param {THREE.Vector3[]} points - Array of 3D world positions
     * @param {string} fromProjection - Source projection mode ('planar' or 'spherical')
     * @param {string} toProjection - Target projection mode ('planar' or 'spherical')
     * @returns {THREE.Vector3[]} Array of converted 3D positions
     */
    _convertPathToProjection(points, fromProjection, toProjection) {
        return points.map((p) => {
            // Get lat/lon from the source projection
            const geo = fromProjection === 'spherical' ? this._sphericalCartesianToGeo(p) : this._worldToGeo(p);

            // Convert to target projection
            if (toProjection === 'spherical') {
                // Convert to spherical cartesian (unit sphere surface)
                const spherePos = sphericalToCartesian(geo.lon, geo.lat, 0);
                return new THREE.Vector3(spherePos.x, spherePos.y, spherePos.z);
            } else {
                // Convert to planar world coordinates
                return this._geoToWorldPlanar(geo.lon, geo.lat);
            }
        });
    }

    /**
     * Raycast against a unit sphere centered at origin
     * Used for vertex placement/dragging in spherical mode
     * @param {number} normalizedX - Normalized device coordinate X [-1, 1]
     * @param {number} normalizedY - Normalized device coordinate Y [-1, 1]
     * @returns {{point: THREE.Vector3}|null} Intersection point on sphere or null
     */
    _raycastSphere(normalizedX, normalizedY) {
        this.raycaster.setFromCamera({ x: normalizedX, y: normalizedY }, this.camera);

        const ray = this.raycaster.ray;
        const sphereCenter = new THREE.Vector3(0, 0, 0);
        const sphereRadius = 1.0;

        // Ray-sphere intersection
        // Solve: |origin + t*direction - center|^2 = radius^2
        const oc = ray.origin.clone().sub(sphereCenter);
        const a = ray.direction.dot(ray.direction);
        const b = 2.0 * oc.dot(ray.direction);
        const c = oc.dot(oc) - sphereRadius * sphereRadius;
        const discriminant = b * b - 4 * a * c;

        if (discriminant < 0) {
            return null; // No intersection
        }

        // Get the nearest intersection point (smallest positive t)
        const sqrtD = Math.sqrt(discriminant);
        let t = (-b - sqrtD) / (2 * a);
        if (t < 0) {
            t = (-b + sqrtD) / (2 * a);
        }
        if (t < 0) {
            return null; // Both intersections behind camera
        }

        const point = ray.origin.clone().add(ray.direction.clone().multiplyScalar(t));
        return { point };
    }

    /**
     * Update geographic bounds (called when viewport changes)
     * @param {{lonMin: number, lonMax: number, latMin: number, latMax: number}} bounds
     */
    setGeoBounds(bounds) {
        this.options.geoBounds = bounds;
        // Update existing vertices with new geo coordinates
        this.vertices.forEach((vertex) => {
            const geo = this._worldToGeo(vertex.worldPos);
            vertex.lon = geo.lon;
            vertex.lat = geo.lat;
        });
        this._updateVisuals();
    }

    /**
     * Reproject vertices when switching between planar and spherical projection.
     * Uses stored lat/lon to compute new world positions for the target projection.
     * @param {string} projection - 'planar' or 'spherical'
     */
    reprojectVertices(projection) {
        if (this.vertices.length === 0) return;

        log.info(`Reprojecting ${this.vertices.length} vertices to ${projection} mode`);

        // Update projection mode - affects clipping calculation
        this.currentProjection = projection;

        if (projection === 'spherical') {
            // Store the planar extrusion axis before overwriting
            if (this.extrusionAxis && !this._planarExtrusionAxis) {
                this._planarExtrusionAxis = this.extrusionAxis.clone();
            }

            // Convert to spherical coordinates using lat/lon
            // Depth of 0 puts vertices on the outer surface of the sphere (radius 1.0)
            this.vertices.forEach((vertex) => {
                const spherePos = sphericalToCartesian(vertex.lon, vertex.lat, 0);
                vertex.worldPos.set(spherePos.x, spherePos.y, spherePos.z);
                log.debug(
                    `Vertex reprojected to spherical: (${vertex.lon.toFixed(2)}°, ${vertex.lat.toFixed(2)}°) → (${spherePos.x.toFixed(3)}, ${spherePos.y.toFixed(3)}, ${spherePos.z.toFixed(3)})`
                );
            });

            // Recalculate extrusion axis to point towards Earth's center
            // For spherical mode, the "bullet" should go from surface towards origin (0,0,0)
            if (this.vertices.length >= 3) {
                const centroid = new THREE.Vector3();
                this.vertices.forEach((v) => centroid.add(v.worldPos));
                centroid.divideScalar(this.vertices.length);
                // Extrusion axis points from centroid towards origin (inward)
                this.extrusionAxis = centroid.clone().negate().normalize();
                log.debug(
                    'Spherical extrusion axis (towards center):',
                    `(${this.extrusionAxis.x.toFixed(3)}, ${this.extrusionAxis.y.toFixed(3)}, ${this.extrusionAxis.z.toFixed(3)})`
                );
            }
        } else {
            // Convert back to planar coordinates
            this.vertices.forEach((vertex) => {
                const planarPos = this._geoToWorldPlanar(vertex.lon, vertex.lat);
                vertex.worldPos.copy(planarPos);
                log.debug(
                    `Vertex reprojected to planar: (${vertex.lon.toFixed(2)}°, ${vertex.lat.toFixed(2)}°) → (${planarPos.x.toFixed(3)}, ${planarPos.y.toFixed(3)}, ${planarPos.z.toFixed(3)})`
                );
            });

            // Restore the original planar extrusion axis
            if (this._planarExtrusionAxis) {
                this.extrusionAxis = this._planarExtrusionAxis.clone();
                log.debug('Planar extrusion axis restored');
            }
        }

        // Also update original3DPath if it exists, so Max Vertices resampling stays consistent
        if (
            this.original3DPath &&
            this.original3DPath.length >= 3 &&
            this.originalPathProjection &&
            this.originalPathProjection !== projection
        ) {
            log.debug(`Converting original3DPath from ${this.originalPathProjection} to ${projection}`);
            this.original3DPath = this._convertPathToProjection(
                this.original3DPath,
                this.originalPathProjection,
                projection
            );
            this.originalPathProjection = projection;
        }

        this._updateVisuals();
        this._updateClipping();
    }

    // ========================================================================
    // SETUP
    // ========================================================================

    _createOverlayCanvas() {
        this.overlayCanvas = document.createElement('canvas');
        this.overlayCanvas.id = 'lasso-overlay-canvas';
        this.overlayCanvas.style.cssText = `
            position: absolute;
            top: 0;
            left: 0;
            width: 100%;
            height: 100%;
            pointer-events: none;
            z-index: 100;
        `;
        document.body.appendChild(this.overlayCanvas);
        this.overlayCtx = this.overlayCanvas.getContext('2d');
        this._resizeOverlay();

        window.addEventListener('resize', () => this._resizeOverlay());
    }

    _resizeOverlay() {
        this.overlayCanvas.width = window.innerWidth;
        this.overlayCanvas.height = window.innerHeight;
    }

    _createHighlightMesh() {
        const geometry = new THREE.SphereGeometry(0.02, 16, 16);
        const material = new THREE.MeshBasicMaterial({
            color: this.options.highlightColor,
            transparent: true,
            opacity: 0.6,
            depthTest: false,
        });
        this.highlightMesh = new THREE.Mesh(geometry, material);
        this.highlightMesh.visible = false;
        this.highlightMesh.renderOrder = 1000;
        this.visualsGroup.add(this.highlightMesh);
    }

    _createCursorLabel() {
        const div = document.createElement('div');
        div.className = 'lasso-cursor-label';
        div.style.cssText = `
            color: #00ff00;
            font-size: 12px;
            font-family: 'Play', sans-serif;
            background: rgba(0,0,0,0.8);
            padding: 3px 8px;
            border-radius: 4px;
            white-space: nowrap;
            pointer-events: none;
            border: 1px solid #00ff00;
        `;
        this.cursorLabel = new CSS2DObject(div);
        this.cursorLabel.center.set(0, -1.5); // Position below cursor
        this.cursorLabel.visible = false;
        this.visualsGroup.add(this.cursorLabel);
    }

    /**
     * Create an invisible plane for raycasting in all views.
     * This plane captures clicks and places them at appropriate world coordinates.
     * The plane orientation is updated based on currentView.
     */
    _createRaycastPlane() {
        // Create a large plane geometry (10x10 to cover extended areas beyond volume)
        const planeSize = 10.0;
        const geometry = new THREE.PlaneGeometry(planeSize, planeSize);

        // Transparent material - renders nothing but mesh is still raycastable
        const material = new THREE.MeshBasicMaterial({
            transparent: true,
            opacity: 0,
            side: THREE.DoubleSide,
            depthWrite: false,
        });

        this.raycastPlane = new THREE.Mesh(geometry, material);
        this.raycastPlane.name = 'lasso-raycast-plane';
        this.raycastPlane.renderOrder = -1000; // Render first (behind everything)

        // Initial orientation: horizontal (XZ plane) for top view
        this.raycastPlane.rotation.x = -Math.PI / 2;
        this.raycastPlane.position.set(0, 0, 0);

        // Add to scene - invisible but raycastable
        this.scene.add(this.raycastPlane);
    }

    /**
     * Update raycast plane orientation and position based on current view.
     * The plane is positioned at the SURFACE of the volume that the camera is looking at,
     * so that vertices are placed on the visible surface, not at the center.
     * @param {string} view - 'top', 'bottom', 'front', 'rear', 'left', 'right', 'persp'
     */
    _updateRaycastPlane(view) {
        if (!this.raycastPlane) return;

        // Reset rotation and position
        this.raycastPlane.rotation.set(0, 0, 0);
        this.raycastPlane.position.set(0, 0, 0);

        // volumeHalfSize now contains the actual world-space half-extents
        const halfX = this.options.volumeHalfSize.x;
        const halfY = this.options.volumeHalfSize.y;
        const halfZ = this.options.volumeHalfSize.z;

        // Position raycast plane at the VISIBLE SURFACE of the volume.
        // Since we're using world-space coordinates throughout (vertices stay in world space,
        // shader transforms sample points to world space for polygon testing), we can
        // position the plane at the actual surface the camera is looking at.

        switch (view) {
            case 'top':
                // Horizontal XZ plane at TOP surface of volume
                this.raycastPlane.rotation.x = -Math.PI / 2;
                this.raycastPlane.position.y = halfY; // Top surface
                break;
            case 'bottom':
                // Horizontal XZ plane at BOTTOM surface of volume
                this.raycastPlane.rotation.x = -Math.PI / 2;
                this.raycastPlane.position.y = -halfY; // Bottom surface
                break;
            case 'front':
                // Vertical XY plane at FRONT surface of volume
                // PlaneGeometry faces +Z by default, no rotation needed
                this.raycastPlane.position.z = halfZ; // Front surface
                break;
            case 'rear':
                // Vertical XY plane at REAR surface of volume
                this.raycastPlane.position.z = -halfZ; // Rear surface
                break;
            case 'left':
                // Vertical YZ plane at LEFT surface of volume
                this.raycastPlane.rotation.y = Math.PI / 2;
                this.raycastPlane.position.x = -halfX; // Left surface
                break;
            case 'right':
                // Vertical YZ plane at RIGHT surface of volume
                this.raycastPlane.rotation.y = Math.PI / 2;
                this.raycastPlane.position.x = halfX; // Right surface
                break;
            case 'persp':
            default:
                // Perspective view - plane perpendicular to camera at front of volume
                // This allows free placement of vertices in perspective mode
                if (this.camera) {
                    // Get camera direction
                    const camDir = new THREE.Vector3();
                    this.camera.getWorldDirection(camDir);

                    // Find the closest point on the volume bounds to the camera
                    const camPos = this.camera.position.clone();

                    // Calculate which face of the volume is closest to the camera
                    // by finding the volume surface point closest along the camera ray
                    let closestDist = Infinity;
                    let planePos = new THREE.Vector3(0, halfY, 0); // Default to top
                    let planeNormal = new THREE.Vector3(0, 1, 0);

                    // Check each face of the volume bounding box
                    const faces = [
                        { pos: new THREE.Vector3(0, halfY, 0), normal: new THREE.Vector3(0, 1, 0) }, // Top
                        { pos: new THREE.Vector3(0, -halfY, 0), normal: new THREE.Vector3(0, -1, 0) }, // Bottom
                        { pos: new THREE.Vector3(0, 0, halfZ), normal: new THREE.Vector3(0, 0, 1) }, // Front
                        { pos: new THREE.Vector3(0, 0, -halfZ), normal: new THREE.Vector3(0, 0, -1) }, // Back
                        { pos: new THREE.Vector3(-halfX, 0, 0), normal: new THREE.Vector3(-1, 0, 0) }, // Left
                        { pos: new THREE.Vector3(halfX, 0, 0), normal: new THREE.Vector3(1, 0, 0) }, // Right
                    ];

                    for (const face of faces) {
                        // Check if camera is "in front of" this face (normal pointing toward camera)
                        const toCamera = camPos.clone().sub(face.pos);
                        if (toCamera.dot(face.normal) > 0) {
                            const dist = camPos.distanceTo(face.pos);
                            if (dist < closestDist) {
                                closestDist = dist;
                                planePos = face.pos.clone();
                                planeNormal = face.normal.clone();
                            }
                        }
                    }

                    // Position plane at the closest visible face
                    this.raycastPlane.position.copy(planePos);

                    // Orient plane to face the camera (perpendicular to plane normal)
                    this.raycastPlane.lookAt(planePos.clone().add(planeNormal));
                }
                break;
        }

        log.debug('Raycast plane updated for view:', view, {
            rotation: this.raycastPlane.rotation.toArray(),
            position: this.raycastPlane.position.toArray(),
        });
    }

    _updateCursorLabel(worldPos) {
        if (!this.cursorLabel) return;

        // Only show cursor label in DRAWING state
        if (this.state !== LassoState.DRAWING) {
            this.cursorLabel.visible = false;
            return;
        }

        if (!worldPos) {
            this.cursorLabel.visible = false;
            return;
        }

        this.cursorLabel.position.copy(worldPos);
        this.cursorLabel.visible = true;

        // Format coordinates - use geographic if available, otherwise world coords
        let coordText;
        if (this.options.geoBounds || this.currentProjection === 'spherical') {
            const geo =
                this.currentProjection === 'spherical'
                    ? this._sphericalCartesianToGeo(worldPos)
                    : this._worldToGeo(worldPos);
            const latDir = geo.lat >= 0 ? 'N' : 'S';
            const lonDir = geo.lon >= 0 ? 'E' : 'W';
            coordText = `${Math.abs(geo.lat).toFixed(2)}°${latDir}, ${Math.abs(geo.lon).toFixed(2)}°${lonDir}`;
        } else {
            coordText = `(${worldPos.x.toFixed(2)}, ${worldPos.z.toFixed(2)})`;
        }

        // If there's already a vertex, show distance/angle from it
        if (this.vertices.length > 0) {
            const lastVertex = this.vertices[this.vertices.length - 1];
            const dx = worldPos.x - lastVertex.worldPos.x;
            const dz = worldPos.z - lastVertex.worldPos.z;
            const distance = Math.sqrt(dx * dx + dz * dz);
            const angle = (Math.atan2(dz, dx) * 180) / Math.PI;

            this.cursorLabel.element.textContent = `${coordText} [${distance.toFixed(2)} @ ${angle.toFixed(1)}°]`;
        } else {
            this.cursorLabel.element.textContent = coordText;
        }
    }

    // ========================================================================
    // MODE & STATE MANAGEMENT
    // ========================================================================

    setMode(mode) {
        if (mode !== LassoMode.FREEHAND && mode !== LassoMode.POLYGONAL) {
            log.warn('Invalid mode:', mode);
            return;
        }
        this.clear();
        this.mode = mode;
        eventBus.emit(LassoEvents.MODE_CHANGE, { mode });
        log.info('Mode changed to', mode);
    }

    getMode() {
        return this.mode;
    }

    _setState(newState) {
        const oldState = this.state;
        this.state = newState;
        eventBus.emit(LassoEvents.STATE_CHANGE, { oldState, newState });
    }

    isActive() {
        return this.state !== LassoState.IDLE;
    }

    setClipMode(mode, skipHistory = false) {
        if (this.clipMode === mode) return;

        const oldMode = this.clipMode;
        const actionName = `Clip mode: ${mode === ClipMode.SUBTRACT ? 'Subtract' : 'Add'}`;

        if (skipHistory) {
            this.clipMode = mode;
            this._updateClipping();
        } else {
            this._executeWithHistory(actionName, () => {
                this.clipMode = mode;
                this._updateClipping();
            });
        }

        log.debug('Clip mode set to', mode === ClipMode.SUBTRACT ? 'subtract' : 'add');
    }

    /**
     * Set maximum vertices for freehand mode and re-resample if needed
     * @param {number} count - Target vertex count (clamped to 3-64)
     */
    setMaxVertices(count) {
        // Clamp to valid range
        count = Math.max(3, Math.min(64, Math.round(count)));
        this.options.maxSimplifiedPoints = count;

        // If we have stored 3D world positions, resample from those (camera-independent)
        if (this.original3DPath && this.original3DPath.length >= 3) {
            log.debug(`Re-resampling 3D path to ${count} vertices`);

            // Check if projection has changed since the path was created
            let pathToResample = this.original3DPath;
            if (this.originalPathProjection && this.originalPathProjection !== this.currentProjection) {
                log.debug(`Converting path from ${this.originalPathProjection} to ${this.currentProjection}`);
                pathToResample = this._convertPathToProjection(
                    this.original3DPath,
                    this.originalPathProjection,
                    this.currentProjection
                );
            }

            // Resample the 3D path directly (no raycasting needed)
            let resampled3D = this._resample3DPath(pathToResample, count);

            // For spherical mode, linear interpolation creates points INSIDE the sphere,
            // so we need to normalize them back to the sphere surface.
            if (this.currentProjection === 'spherical') {
                resampled3D = resampled3D.map((p) => {
                    const len = p.length();
                    // Normalize to unit sphere (radius 1.0)
                    return len > 0.001 ? p.clone().multiplyScalar(1.0 / len) : p.clone();
                });
            }

            // Convert to vertices - _convert3DPathToVertices handles both planar and
            // spherical coordinate conversion based on this.currentProjection
            this._convert3DPathToVertices(resampled3D);

            // Update clipping
            this._updateClipping();

            log.debug(`Resampled to ${this.vertices.length} vertices`);
        }
    }

    // ========================================================================
    // DRAWING CONTROL
    // ========================================================================

    startDrawing() {
        if (this.mode === LassoMode.POLYGONAL && this.vertices.length >= this.options.maxVertices) {
            log.warn('Maximum vertices reached');
            return;
        }
        this._setState(LassoState.DRAWING);
        this.overlayCanvas.style.pointerEvents = 'auto';
        this.overlayCanvas.style.cursor = 'crosshair';
        this._attachEvents();
        log.debug('Drawing started', { mode: this.mode });
    }

    stopDrawing() {
        // Both modes now use vertices (freehand converts to vertices after drawing)
        this._setState(this.vertices.length > 0 ? LassoState.EDITING : LassoState.IDLE);
        this.overlayCanvas.style.pointerEvents = 'none';
        this.overlayCanvas.style.cursor = '';
        this.isDrawingFreehand = false;
        this.draggingVertexIndex = null;
        this.draggingSegmentIndex = null;
        if (this.highlightMesh) this.highlightMesh.visible = false;
        if (this.cursorLabel) this.cursorLabel.visible = false;
        log.debug('Drawing stopped');
    }

    validate() {
        // Both modes now use vertices array (freehand converts after drawing)
        if (this.vertices.length < 2) {
            log.warn('Need at least 2 vertices to validate');
            return false;
        }

        // Capture state before validation for history
        const beforeState = this.captureState();

        this.validated = true;
        if (!this.extrusionAxis) {
            this.extrusionAxis = this._getExtrusionAxisFromView();
        }

        this._setState(LassoState.EDITING);
        this._updateClipping();
        this.stopDrawing();

        // Create history command for validation
        const afterState = this.captureState();
        this._record('Validate lasso', beforeState, afterState);

        // Call validated callback (e.g., to re-enable orbit controls)
        if (this.onValidated) {
            this.onValidated();
        }

        eventBus.emit(LassoEvents.POLYGON_VALIDATED, {
            mode: this.mode,
            vertexCount: this.vertices.length,
        });

        log.info('Polygon validated');
        return true;
    }

    clear(skipHistory = false) {
        // Only track in history if we have vertices to clear
        if (!skipHistory && this.vertices.length > 0) {
            this._executeWithHistory('Clear lasso', () => {
                this._doClear();
            });
        } else {
            this._doClear();
        }
    }

    /**
     * Internal clear implementation (no history tracking)
     * @private
     */
    _doClear() {
        // Clear polygonal data
        this.vertices = [];
        this.creationPlane = null;
        this.extrusionAxis = null;
        this._planarExtrusionAxis = null;
        this.creationView = null; // Clear the locked creation view
        this.draggingVertexIndex = null;
        this.hoveredVertexIndex = null;
        this.draggingSegmentIndex = null;
        this.hoveredSegmentIndex = null;

        // Clear freehand data
        this.freehandPath = [];
        this.freehand3DPath = [];
        this.isDrawingFreehand = false;
        this.originalFreehandScreenPath = [];
        this.original3DPath = [];
        this.originalPathProjection = null;

        this.validated = false;
        this._clearVisuals();
        this._clearOverlay();
        this._setState(LassoState.IDLE);
        this._detachEvents();

        // Notify clipping cleared
        if (this.onClippingUpdate) {
            this.onClippingUpdate(null);
        }

        eventBus.emit(LassoEvents.CLEARED);
        log.info('Lasso cleared');
    }

    // ========================================================================
    // STATE SNAPSHOT (for undo/redo)
    // ========================================================================

    /**
     * Capture current lasso state as a snapshot for undo/redo
     * @returns {Object} State snapshot
     */
    captureState() {
        return {
            vertices: this.vertices.map((v) => v.clone()),
            clipMode: this.clipMode,
            validated: this.validated,
            state: this.state,
            creationPlane: this.creationPlane ? this.creationPlane.clone() : null,
            extrusionAxis: this.extrusionAxis ? this.extrusionAxis.clone() : null,
            creationView: this.creationView,
            currentProjection: this.currentProjection,
            original3DPath: this.original3DPath.map((p) => p.clone()),
            originalPathProjection: this.originalPathProjection,
            originalFreehandScreenPath: this.originalFreehandScreenPath.map((p) => ({ ...p })),
        };
    }

    /**
     * Restore lasso state from a snapshot (for undo/redo)
     * @param {Object} state - State snapshot to restore
     */
    restoreState(state) {
        if (!state) {
            this.clear();
            return;
        }

        // Restore vertices and state
        this.vertices = state.vertices.map((v) => v.clone());
        this.clipMode = state.clipMode;
        this.validated = state.validated;
        if (state.state !== undefined) {
            this._setState(state.state);
        }
        this.creationPlane = state.creationPlane ? state.creationPlane.clone() : null;
        this.extrusionAxis = state.extrusionAxis ? state.extrusionAxis.clone() : null;
        this.creationView = state.creationView;
        this.currentProjection = state.currentProjection;
        this.original3DPath = state.original3DPath ? state.original3DPath.map((p) => p.clone()) : [];
        this.originalPathProjection = state.originalPathProjection || null;
        this.originalFreehandScreenPath = state.originalFreehandScreenPath
            ? state.originalFreehandScreenPath.map((p) => ({ ...p }))
            : [];

        // Update visuals
        this._clearVisuals();
        this._updateVisuals();

        // Update clipping based on validation state
        if (this.validated && this.vertices.length >= 3) {
            this._updateClipping();
        } else if (this.onClippingUpdate) {
            // Clear clipping if not validated or insufficient vertices
            this.onClippingUpdate(null);
        }

        log.debug('Lasso state restored', { vertexCount: this.vertices.length, validated: this.validated });
    }

    /**
     * A change of the lasso: one step of the project's history (kind
     * 'lasso', put back by restoreState; not kept in a saved file), its state
     * after it shown as the old history's commands did.
     * @param {string} name - "Add vertex", "Move vertex"
     * @param {Object} beforeState - captureState() before it
     * @param {Object} afterState - captureState() after it
     */
    _record(name, beforeState, afterState) {
        this.restoreState(afterState);
        projectHistory.record({ kind: 'lasso', label: `Lasso: ${name}`, before: beforeState, after: afterState });
    }

    /**
     * Execute an action with history tracking
     * @param {string} actionName - Name for the history entry
     * @param {Function} action - Function that performs the action
     */
    _executeWithHistory(actionName, action) {
        const beforeState = this.captureState();
        action();
        const afterState = this.captureState();

        // Only add to history if state actually changed
        const changed =
            beforeState.vertices.length !== afterState.vertices.length ||
            beforeState.clipMode !== afterState.clipMode ||
            beforeState.validated !== afterState.validated ||
            JSON.stringify(beforeState.vertices.map((v) => [v.worldPos.x, v.worldPos.y, v.worldPos.z])) !==
                JSON.stringify(afterState.vertices.map((v) => [v.worldPos.x, v.worldPos.y, v.worldPos.z]));

        if (changed) {
            this._record(actionName, beforeState, afterState);
        }
    }

    // ========================================================================
    // EVENT ATTACHMENT
    // ========================================================================

    _attachEvents() {
        this.overlayCanvas.addEventListener('mousedown', this._onMouseDown);
        this.overlayCanvas.addEventListener('mousemove', this._onMouseMove);
        this.overlayCanvas.addEventListener('mouseup', this._onMouseUp);
        document.addEventListener('keydown', this._onKeyDown);
    }

    _detachEvents() {
        this.overlayCanvas.removeEventListener('mousedown', this._onMouseDown);
        this.overlayCanvas.removeEventListener('mousemove', this._onMouseMove);
        this.overlayCanvas.removeEventListener('mouseup', this._onMouseUp);
        document.removeEventListener('keydown', this._onKeyDown);
    }

    // ========================================================================
    // MOUSE EVENTS
    // ========================================================================

    _onMouseDown(event) {
        const mouseX = event.clientX;
        const mouseY = event.clientY;
        const normalized = this._getNormalizedCoords(mouseX, mouseY);

        // Freehand mode: only handle freehand drawing if no vertices exist yet
        // Once freehand is converted to vertices, allow editing like polygonal mode
        if (this.mode === LassoMode.FREEHAND && this.vertices.length === 0) {
            this._startFreehandDrawing(mouseX, mouseY);
            return;
        }

        // Polygonal mode OR freehand with converted vertices - handle editing
        this._refreshScreenPositions();
        const vertexIndex = this._hitTestVertex(mouseX, mouseY);
        if (vertexIndex !== null) {
            this.draggingVertexIndex = vertexIndex;
            this.dragStartPos = { x: mouseX, y: mouseY };
            this.dragBeforeState = this.captureState(); // Capture state for history
            this._setState(LassoState.DRAGGING_VERTEX);
            // Notify drag start (e.g., to disable orbit controls)
            if (this.onDragStart) this.onDragStart('vertex', vertexIndex);
            return;
        }

        const segmentIndex = this._hitTestSegment(mouseX, mouseY);
        if (segmentIndex !== null) {
            this.draggingSegmentIndex = segmentIndex;
            this.dragStartPos = { x: mouseX, y: mouseY };
            this.dragBeforeState = this.captureState(); // Capture state for history
            this._setState(LassoState.DRAGGING_SEGMENT);
            // Notify drag start (e.g., to disable orbit controls)
            if (this.onDragStart) this.onDragStart('segment', segmentIndex);
            return;
        }

        // Add new vertex (only in polygonal mode, freehand uses conversion)
        if (this.mode === LassoMode.POLYGONAL && this.state === LassoState.DRAWING) {
            const intersection =
                this.currentProjection === 'spherical'
                    ? this._raycastSphere(normalized.x, normalized.y)
                    : this._raycast(normalized.x, normalized.y);
            if (intersection) {
                this._executeWithHistory('Add vertex', () => {
                    this._addVertex(intersection.point);
                });
            }
        }
    }

    _onMouseMove(event) {
        const mouseX = event.clientX;
        const mouseY = event.clientY;
        const normalized = this._getNormalizedCoords(mouseX, mouseY);

        // Freehand mode: only continue freehand drawing if actively drawing
        // Once freehand is converted to vertices, allow editing like polygonal mode
        if (this.mode === LassoMode.FREEHAND && this.isDrawingFreehand) {
            this._continueFreehandDrawing(mouseX, mouseY);
            return;
        }

        // Polygonal mode OR freehand with converted vertices - handle editing
        if (this.state === LassoState.DRAGGING_VERTEX && this.draggingVertexIndex !== null) {
            // Use sphere raycast in spherical mode for proper surface constraint
            const intersection =
                this.currentProjection === 'spherical'
                    ? this._raycastSphere(normalized.x, normalized.y)
                    : this._raycast(normalized.x, normalized.y);
            if (intersection) {
                this._moveVertex(this.draggingVertexIndex, intersection.point);
            }
            return;
        }

        if (this.state === LassoState.DRAGGING_SEGMENT && this.draggingSegmentIndex !== null) {
            // Move segment (both vertices)
            this._moveSegment(this.draggingSegmentIndex, mouseX, mouseY);
            return;
        }

        // Update screen positions before hit testing
        this._refreshScreenPositions();

        // Update hover state
        this.hoveredVertexIndex = this._hitTestVertex(mouseX, mouseY);
        this.hoveredSegmentIndex = this.hoveredVertexIndex === null ? this._hitTestSegment(mouseX, mouseY) : null;

        // Update cursor
        if (this.hoveredVertexIndex !== null) {
            this.overlayCanvas.style.cursor = 'grab';
        } else if (this.hoveredSegmentIndex !== null) {
            this.overlayCanvas.style.cursor = 'move';
        } else {
            this.overlayCanvas.style.cursor = this.state === LassoState.DRAWING ? 'crosshair' : 'default';
        }

        // Update highlight and cursor label for drawing mode (polygonal only)
        if (this.mode === LassoMode.POLYGONAL && this.state === LassoState.DRAWING) {
            const intersection =
                this.currentProjection === 'spherical'
                    ? this._raycastSphere(normalized.x, normalized.y)
                    : this._raycast(normalized.x, normalized.y);
            if (intersection) {
                if (this.highlightMesh) {
                    this.highlightMesh.position.copy(intersection.point);
                    this.highlightMesh.visible = true;
                }
                this._updateCursorLabel(intersection.point);
            } else {
                if (this.highlightMesh) this.highlightMesh.visible = false;
                this._updateCursorLabel(null);
            }
        } else {
            this._updateCursorLabel(null);
        }

        this._updateVisuals();
    }

    _onMouseUp(event) {
        // Freehand mode: end freehand drawing if actively drawing
        if (this.mode === LassoMode.FREEHAND && this.isDrawingFreehand) {
            this._endFreehandDrawing();
            return;
        }

        // Polygonal mode OR freehand with converted vertices - handle drag end
        if (this.state === LassoState.DRAGGING_VERTEX) {
            // Create history command for vertex drag
            if (this.dragBeforeState) {
                const afterState = this.captureState();
                this._record('Move vertex', this.dragBeforeState, afterState);
                this.dragBeforeState = null;
            }
            this.draggingVertexIndex = null;
            this._setState(LassoState.EDITING);
            // Notify drag end (e.g., to re-enable orbit controls)
            if (this.onDragEnd) this.onDragEnd('vertex');
        }
        if (this.state === LassoState.DRAGGING_SEGMENT) {
            // Create history command for segment drag
            if (this.dragBeforeState) {
                const afterState = this.captureState();
                this._record('Move segment', this.dragBeforeState, afterState);
                this.dragBeforeState = null;
            }
            this.draggingSegmentIndex = null;
            this._setState(LassoState.EDITING);
            // Notify drag end (e.g., to re-enable orbit controls)
            if (this.onDragEnd) this.onDragEnd('segment');
        }
    }

    _onKeyDown(event) {
        if (event.key === 'Enter') {
            this.validate();
        } else if (event.key === 'Escape') {
            if (this.state === LassoState.DRAWING) {
                this.stopDrawing();
            } else {
                this.clear();
            }
        } else if (event.key === 'Delete' || event.key === 'Backspace') {
            // Allow vertex deletion for both modes when vertices exist
            if (this.vertices.length > 0 && this.hoveredVertexIndex !== null) {
                this._removeVertex(this.hoveredVertexIndex);
            }
        }
    }

    // ========================================================================
    // FREEHAND MODE
    // ========================================================================

    _startFreehandDrawing(x, y) {
        this.isDrawingFreehand = true;
        this.freehandPath = [{ x, y }];
        this._drawFreehandPath();
    }

    _continueFreehandDrawing(x, y) {
        if (!this.isDrawingFreehand) return;

        const lastPoint = this.freehandPath[this.freehandPath.length - 1];
        const dist = Math.sqrt((x - lastPoint.x) ** 2 + (y - lastPoint.y) ** 2);

        if (dist >= this.options.pointDensity && this.freehandPath.length < this.options.maxPoints) {
            this.freehandPath.push({ x, y });
            this._drawFreehandPath();
        }
    }

    _endFreehandDrawing() {
        if (!this.isDrawingFreehand) return;
        this.isDrawingFreehand = false;

        if (this.freehandPath.length < 3) {
            log.warn('Not enough points for freehand selection');
            this.freehandPath = [];
            this._clearOverlay();
            return;
        }

        // Capture state before for history
        const beforeState = this.captureState();

        // Store original screen path for preview display (before any modification)
        this.originalFreehandScreenPath = this.freehandPath.map((p) => ({ ...p }));

        // Close the path
        const first = this.freehandPath[0];
        const last = this.freehandPath[this.freehandPath.length - 1];
        const closeDist = Math.sqrt((first.x - last.x) ** 2 + (first.y - last.y) ** 2);
        if (closeDist > 10) {
            this.freehandPath.push({ ...first });
        }

        // Simplify path using Douglas-Peucker
        const simplified = this._douglasPeucker(this.freehandPath, this.options.simplifyEpsilon);
        log.debug(`Douglas-Peucker: ${this.freehandPath.length} → ${simplified.length} points`);

        // Convert simplified path to 3D first (raycast while camera is in original position)
        this._convertFreehandTo3D(simplified);

        // Store the 3D path for later resampling (these are world positions that won't change with camera)
        this.original3DPath = this.freehand3DPath.map((p) => p.clone());
        this.originalPathProjection = this.currentProjection; // Track which mode it was created in
        log.debug(`Stored ${this.original3DPath.length} original 3D positions in ${this.originalPathProjection} mode`);

        // Now resample the 3D path to target vertex count
        const targetCount = this.options.maxSimplifiedPoints;
        const resampled3D = this._resample3DPath(this.original3DPath, targetCount);

        // Convert resampled 3D points to vertices
        this._convert3DPathToVertices(resampled3D);

        // Update clipping
        this._updateClipping();

        // Add to history
        const afterState = this.captureState();
        if (afterState.vertices.length > 0) {
            this._record('Draw freehand shape', beforeState, afterState);
        }

        eventBus.emit(LassoEvents.PATH_UPDATED, { pointCount: this.vertices.length });
    }

    _convertFreehandTo3D(screenPoints) {
        this.freehand3DPath = [];
        let validHits = 0;

        // First pass: raycast all points
        // Use sphere raycast in spherical mode, planar raycast otherwise
        const rawResults = screenPoints.map((p) => {
            const normalized = this._getNormalizedCoords(p.x, p.y);
            const intersection =
                this.currentProjection === 'spherical'
                    ? this._raycastSphere(normalized.x, normalized.y)
                    : this._raycast(normalized.x, normalized.y);
            return intersection ? intersection.point.clone() : null;
        });

        // Count valid hits
        rawResults.forEach((r) => {
            if (r) validHits++;
        });

        if (validHits < 3) {
            log.warn('Not enough 3D intersections for freehand lasso');
            return;
        }

        // For missed points, interpolate from neighbors
        for (let i = 0; i < rawResults.length; i++) {
            if (rawResults[i]) {
                this.freehand3DPath.push(rawResults[i]);
            } else {
                // Find nearest valid neighbors
                let prevValid = null,
                    nextValid = null;
                for (let j = i - 1; j >= 0; j--) {
                    if (rawResults[j]) {
                        prevValid = rawResults[j];
                        break;
                    }
                }
                for (let j = i + 1; j < rawResults.length; j++) {
                    if (rawResults[j]) {
                        nextValid = rawResults[j];
                        break;
                    }
                }

                if (prevValid && nextValid) {
                    this.freehand3DPath.push(prevValid.clone().lerp(nextValid, 0.5));
                } else if (prevValid) {
                    this.freehand3DPath.push(prevValid.clone());
                } else if (nextValid) {
                    this.freehand3DPath.push(nextValid.clone());
                }
            }
        }

        // Store extrusion axis from view
        this.extrusionAxis = this._getExtrusionAxisFromView();

        log.debug(`Converted to ${this.freehand3DPath.length} 3D points`);
        // Note: Vertex conversion is now handled by caller (_endFreehandDrawing or setMaxVertices)
    }

    /**
     * Convert freehand 3D path to editable LassoVertex objects
     * This makes freehand shapes behave like polygonal shapes after drawing
     */
    _convertFreehandToVertices() {
        if (this.freehand3DPath.length < 3) return;

        // Clear existing vertices
        this.vertices = [];

        // Set up creation plane from first point (like polygonal mode)
        const firstPoint = this.freehand3DPath[0];
        if (!this.creationPlane) {
            this.creationPlane = this._getPlaneForCurrentView(firstPoint);
            this.creationView = this.currentView;
            log.debug('Freehand creation view locked to:', this.creationView);
        }

        // Convert each 3D point to a LassoVertex
        // Skip the last point if it's a duplicate of the first (closed path)
        const lastIdx = this.freehand3DPath.length - 1;
        const firstPos = this.freehand3DPath[0];
        const lastPos = this.freehand3DPath[lastIdx];
        const isClosed = firstPos.distanceTo(lastPos) < 0.001;
        const endIdx = isClosed ? lastIdx : this.freehand3DPath.length;

        for (let i = 0; i < endIdx; i++) {
            const worldPos = this.freehand3DPath[i];

            // Compute geographic coordinates
            let geoCoords = {};
            if (this.options.geoBounds) {
                const geo =
                    this.currentProjection === 'spherical'
                        ? this._sphericalCartesianToGeo(worldPos)
                        : this._worldToGeo(worldPos);
                geoCoords = { lon: geo.lon, lat: geo.lat };
            }

            const vertex = new LassoVertex(worldPos, geoCoords);
            this.vertices.push(vertex);
        }

        // Clear freehand data - we now use vertices array
        this.freehand3DPath = [];
        this.freehandPath = [];
        this._clearOverlay();

        // Mark as validated (closed polygon ready for clipping)
        this.validated = true;

        // Update visuals to show vertex markers
        this._updateVisuals();

        log.info(`Freehand converted to ${this.vertices.length} editable vertices`);
    }

    /**
     * Resample a 3D path to a target number of evenly-distributed points
     * Works directly with world positions, no raycasting needed
     */
    _resample3DPath(points, targetCount) {
        if (points.length < 2) return points.map((p) => p.clone());
        if (points.length <= targetCount) return points.map((p) => p.clone());

        // Calculate cumulative distances along the 3D path
        const distances = [0];
        for (let i = 1; i < points.length; i++) {
            distances.push(distances[i - 1] + points[i].distanceTo(points[i - 1]));
        }
        const totalLength = distances[distances.length - 1];

        if (totalLength === 0) return points.map((p) => p.clone());

        // Generate evenly-spaced points
        const result = [];
        const segmentLength = totalLength / (targetCount - 1);

        for (let i = 0; i < targetCount; i++) {
            const targetDist = i * segmentLength;

            // Find the segment containing this distance
            let segIdx = 0;
            while (segIdx < distances.length - 1 && distances[segIdx + 1] < targetDist) {
                segIdx++;
            }

            if (segIdx >= points.length - 1) {
                result.push(points[points.length - 1].clone());
            } else {
                // Interpolate between points[segIdx] and points[segIdx + 1]
                const segStart = distances[segIdx];
                const segEnd = distances[segIdx + 1];
                const t = segEnd > segStart ? (targetDist - segStart) / (segEnd - segStart) : 0;
                result.push(points[segIdx].clone().lerp(points[segIdx + 1], t));
            }
        }

        return result;
    }

    /**
     * Convert an array of 3D world positions to LassoVertex objects
     * Used for resampling without re-raycasting
     */
    _convert3DPathToVertices(worldPoints) {
        if (worldPoints.length < 3) return;

        // Clear existing visuals and vertices
        this._clearVisuals();
        this.vertices = [];

        // Set up creation plane from first point if not set
        const firstPoint = worldPoints[0];
        if (!this.creationPlane) {
            this.creationPlane = this._getPlaneForCurrentView(firstPoint);
            this.creationView = this.currentView;
            log.debug('Creation view locked to:', this.creationView);
        }

        // Skip the last point if it's a duplicate of the first (closed path)
        const lastIdx = worldPoints.length - 1;
        const isClosed = worldPoints[0].distanceTo(worldPoints[lastIdx]) < 0.001;
        const endIdx = isClosed ? lastIdx : worldPoints.length;

        for (let i = 0; i < endIdx; i++) {
            const worldPos = worldPoints[i];

            // Compute geographic coordinates
            let geoCoords = {};
            if (this.options.geoBounds) {
                const geo =
                    this.currentProjection === 'spherical'
                        ? this._sphericalCartesianToGeo(worldPos)
                        : this._worldToGeo(worldPos);
                geoCoords = { lon: geo.lon, lat: geo.lat };
            }

            const vertex = new LassoVertex(worldPos.clone(), geoCoords);
            this.vertices.push(vertex);
        }

        // Clear freehand drawing data - we now use vertices array
        this.freehand3DPath = [];
        this.freehandPath = [];
        this._clearOverlay();

        // Mark as validated
        this.validated = true;

        // Update visuals to show vertex markers
        this._updateVisuals();

        log.debug(`Converted ${this.vertices.length} 3D points to vertices`);
    }

    /**
     * Show or hide the original freehand path preview on the overlay
     * Used when dragging the max vertices slider
     */
    showOriginalFreehandPreview(show) {
        if (show && this.originalFreehandScreenPath.length >= 3) {
            this._drawOriginalFreehandPreview();
        } else {
            this._clearOverlay();
        }
    }

    /**
     * Draw the original freehand screen path as a dashed preview
     */
    _drawOriginalFreehandPreview() {
        this._clearOverlay();
        if (this.originalFreehandScreenPath.length < 2) return;

        const ctx = this.overlayCtx;
        ctx.beginPath();
        ctx.strokeStyle = '#ffff00'; // Yellow for preview
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 4]);

        ctx.moveTo(this.originalFreehandScreenPath[0].x, this.originalFreehandScreenPath[0].y);
        for (let i = 1; i < this.originalFreehandScreenPath.length; i++) {
            ctx.lineTo(this.originalFreehandScreenPath[i].x, this.originalFreehandScreenPath[i].y);
        }
        // Close the path
        ctx.lineTo(this.originalFreehandScreenPath[0].x, this.originalFreehandScreenPath[0].y);
        ctx.stroke();
    }

    _drawFreehandPath() {
        this._clearOverlay();
        if (this.freehandPath.length < 2) return;

        const ctx = this.overlayCtx;
        ctx.beginPath();
        ctx.strokeStyle = this.clipMode === ClipMode.SUBTRACT ? this.options.lineColor : this.options.lineColorAdd;
        ctx.lineWidth = 2;
        ctx.setLineDash([5, 5]);

        ctx.moveTo(this.freehandPath[0].x, this.freehandPath[0].y);
        for (let i = 1; i < this.freehandPath.length; i++) {
            ctx.lineTo(this.freehandPath[i].x, this.freehandPath[i].y);
        }
        ctx.stroke();

        // Draw start point
        ctx.fillStyle = '#00ff00';
        ctx.beginPath();
        ctx.arc(this.freehandPath[0].x, this.freehandPath[0].y, 5, 0, 2 * Math.PI);
        ctx.fill();
    }

    _clearOverlay() {
        this.overlayCtx.clearRect(0, 0, this.overlayCanvas.width, this.overlayCanvas.height);
    }

    // ========================================================================
    // DOUGLAS-PEUCKER SIMPLIFICATION
    // ========================================================================

    _douglasPeucker(points, epsilon) {
        if (points.length <= 2) return points;

        // Find point with max distance from line
        let maxDist = 0;
        let maxIndex = 0;
        const first = points[0];
        const last = points[points.length - 1];

        for (let i = 1; i < points.length - 1; i++) {
            const dist = this._pointToLineDist(points[i], first, last);
            if (dist > maxDist) {
                maxDist = dist;
                maxIndex = i;
            }
        }

        if (maxDist > epsilon) {
            const left = this._douglasPeucker(points.slice(0, maxIndex + 1), epsilon);
            const right = this._douglasPeucker(points.slice(maxIndex), epsilon);
            return left.slice(0, -1).concat(right);
        } else {
            return [first, last];
        }
    }

    _pointToLineDist(point, lineStart, lineEnd) {
        const dx = lineEnd.x - lineStart.x;
        const dy = lineEnd.y - lineStart.y;
        const lenSq = dx * dx + dy * dy;

        if (lenSq === 0) {
            return Math.sqrt((point.x - lineStart.x) ** 2 + (point.y - lineStart.y) ** 2);
        }

        let t = ((point.x - lineStart.x) * dx + (point.y - lineStart.y) * dy) / lenSq;
        t = Math.max(0, Math.min(1, t));

        const projX = lineStart.x + t * dx;
        const projY = lineStart.y + t * dy;
        return Math.sqrt((point.x - projX) ** 2 + (point.y - projY) ** 2);
    }

    /**
     * Resample a path to have exactly targetCount vertices, evenly distributed
     * @param {Array<{x: number, y: number}>} points - Input path points
     * @param {number} targetCount - Desired number of output vertices
     * @returns {Array<{x: number, y: number}>} Resampled path
     */
    _resamplePath(points, targetCount) {
        if (points.length <= 2 || targetCount <= 2) {
            return points.slice(0, Math.min(points.length, targetCount));
        }

        // Calculate cumulative distances along the path
        const distances = [0];
        for (let i = 1; i < points.length; i++) {
            const dx = points[i].x - points[i - 1].x;
            const dy = points[i].y - points[i - 1].y;
            distances.push(distances[i - 1] + Math.sqrt(dx * dx + dy * dy));
        }
        const totalLength = distances[distances.length - 1];

        if (totalLength === 0) {
            return [points[0]];
        }

        // Generate evenly-spaced points
        const result = [{ ...points[0] }]; // Always include first point
        const segmentLength = totalLength / (targetCount - 1);

        let currentDist = segmentLength;
        let segmentIdx = 0;

        for (let i = 1; i < targetCount - 1; i++) {
            // Find which segment contains this distance
            while (segmentIdx < distances.length - 1 && distances[segmentIdx + 1] < currentDist) {
                segmentIdx++;
            }

            // Interpolate within the segment
            const segStart = distances[segmentIdx];
            const segEnd = distances[segmentIdx + 1];
            const t = (currentDist - segStart) / (segEnd - segStart);

            const p0 = points[segmentIdx];
            const p1 = points[segmentIdx + 1];
            result.push({
                x: p0.x + t * (p1.x - p0.x),
                y: p0.y + t * (p1.y - p0.y),
            });

            currentDist += segmentLength;
        }

        result.push({ ...points[points.length - 1] }); // Always include last point
        return result;
    }

    // ========================================================================
    // POLYGONAL MODE - VERTEX MANAGEMENT
    // ========================================================================

    _addVertex(worldPos, geoCoords = {}) {
        if (this.vertices.length >= this.options.maxVertices) {
            log.warn('Maximum vertices reached');
            return -1;
        }

        // In spherical mode, constrain position to sphere surface
        let constrainedPos = worldPos;
        if (this.currentProjection === 'spherical') {
            constrainedPos = this._constrainToSphere(worldPos);
        }

        // Compute geographic coordinates if not provided and geoBounds is available
        if (!geoCoords.lat && !geoCoords.lon && this.options.geoBounds) {
            const geo =
                this.currentProjection === 'spherical'
                    ? this._sphericalCartesianToGeo(constrainedPos)
                    : this._worldToGeo(constrainedPos);
            geoCoords = { ...geoCoords, lon: geo.lon, lat: geo.lat };
        }

        const vertex = new LassoVertex(constrainedPos, geoCoords);
        this.vertices.push(vertex);

        if (this.vertices.length === 1 && !this.creationPlane) {
            this.creationPlane = this._getPlaneForCurrentView(worldPos);
            this.extrusionAxis = this._getExtrusionAxisFromView();
            // Lock the creation view - this determines clipping orientation for all future operations
            this.creationView = this.currentView;
            log.debug('Creation view locked to:', this.creationView);
        }

        this._updateVisuals();
        this._updateClipping();

        eventBus.emit(LassoEvents.VERTEX_ADDED, {
            index: this.vertices.length - 1,
            vertex: vertex,
        });

        log.debug('Vertex added', { index: this.vertices.length - 1 });
        return this.vertices.length - 1;
    }

    _moveVertex(index, worldPos, geoCoords) {
        if (index < 0 || index >= this.vertices.length) return;

        const vertex = this.vertices[index];

        // In spherical mode, constrain vertex to sphere surface and update lat/lon
        if (this.currentProjection === 'spherical') {
            const constrainedPos = this._constrainToSphere(worldPos);
            vertex.worldPos.copy(constrainedPos);

            // Update geographic coordinates from spherical position
            const geo = this._sphericalCartesianToGeo(constrainedPos);
            vertex.lon = geo.lon;
            vertex.lat = geo.lat;

            log.debug('Vertex moved (spherical)', {
                index,
                worldPos: `(${constrainedPos.x.toFixed(3)}, ${constrainedPos.y.toFixed(3)}, ${constrainedPos.z.toFixed(3)})`,
                geo: `(${geo.lon.toFixed(2)}°, ${geo.lat.toFixed(2)}°)`,
            });
        } else {
            // Planar mode - standard behavior
            vertex.worldPos.copy(worldPos);
            if (geoCoords) {
                vertex.lat = geoCoords.lat;
                vertex.lon = geoCoords.lon;
                vertex.depth = geoCoords.depth;
            } else {
                // Update geo from planar position
                const geo = this._worldToGeo(worldPos);
                vertex.lon = geo.lon;
                vertex.lat = geo.lat;
            }
        }

        this._updateVisuals();
        this._updateClipping();

        eventBus.emit(LassoEvents.VERTEX_MOVED, { index, vertex });
    }

    _moveSegment(segmentIndex, mouseX, mouseY) {
        if (!this.dragStartPos) {
            log.debug('_moveSegment: no dragStartPos');
            return;
        }

        // Calculate mouse delta
        const deltaX = mouseX - this.dragStartPos.x;
        const deltaY = mouseY - this.dragStartPos.y;

        // Get both vertices of the segment
        const startIdx = segmentIndex;
        const endIdx = (segmentIndex + 1) % this.vertices.length;
        const startVertex = this.vertices[startIdx];
        const endVertex = this.vertices[endIdx];

        // Update screen positions based on camera projection using canvas bounds
        const rect = this.renderCanvas.getBoundingClientRect();
        [startVertex, endVertex].forEach((v) => {
            const pos = v.worldPos.clone().project(this.camera);
            v.screenPos.x = rect.left + ((pos.x + 1) * rect.width) / 2;
            v.screenPos.y = rect.top + ((-pos.y + 1) * rect.height) / 2;
        });

        // Calculate new screen positions
        const newStartScreenX = startVertex.screenPos.x + deltaX;
        const newStartScreenY = startVertex.screenPos.y + deltaY;
        const newEndScreenX = endVertex.screenPos.x + deltaX;
        const newEndScreenY = endVertex.screenPos.y + deltaY;

        log.debug('_moveSegment', {
            deltaX,
            deltaY,
            newStartScreen: { x: newStartScreenX, y: newStartScreenY },
        });

        // Convert screen positions to normalized coordinates and raycast
        const updateVertexFromScreen = (vertex, screenX, screenY, idx) => {
            const normalized = this._getNormalizedCoords(screenX, screenY);

            // Use sphere raycast in spherical mode, plane raycast in planar mode
            let intersection;
            if (this.currentProjection === 'spherical') {
                intersection = this._raycastSphere(normalized.x, normalized.y);
            } else {
                intersection = this._raycast(normalized.x, normalized.y);
            }

            log.debug('updateVertexFromScreen', { idx, normalized, hasIntersection: !!intersection });

            if (intersection) {
                if (this.currentProjection === 'spherical') {
                    // Constrain to sphere surface and update geo coords
                    const constrainedPos = this._constrainToSphere(intersection.point);
                    vertex.worldPos.copy(constrainedPos);
                    const geo = this._sphericalCartesianToGeo(constrainedPos);
                    vertex.lon = geo.lon;
                    vertex.lat = geo.lat;
                } else {
                    vertex.worldPos.copy(intersection.point);
                    // Update geo from planar position
                    const geo = this._worldToGeo(intersection.point);
                    vertex.lon = geo.lon;
                    vertex.lat = geo.lat;
                }
                vertex.screenPos.x = screenX;
                vertex.screenPos.y = screenY;
            }
        };

        updateVertexFromScreen(startVertex, newStartScreenX, newStartScreenY, startIdx);
        updateVertexFromScreen(endVertex, newEndScreenX, newEndScreenY, endIdx);

        // Update drag start position for next delta calculation
        this.dragStartPos = { x: mouseX, y: mouseY };

        this._updateVisuals();
        this._updateClipping();
    }

    _removeVertex(index, skipHistory = false) {
        if (index < 0 || index >= this.vertices.length) return;

        if (skipHistory) {
            this._doRemoveVertex(index);
        } else {
            this._executeWithHistory('Remove vertex', () => {
                this._doRemoveVertex(index);
            });
        }
    }

    _doRemoveVertex(index) {
        this.vertices.splice(index, 1);
        if (this.vertices.length < 2) {
            this.validated = false;
        }

        this._updateVisuals();
        this._updateClipping();

        eventBus.emit(LassoEvents.VERTEX_REMOVED, { index });
        log.debug('Vertex removed', { index });
    }

    // ========================================================================
    // HIT TESTING
    // ========================================================================

    _hitTestVertex(mouseX, mouseY) {
        const threshold = this.options.hitThreshold;
        for (let i = 0; i < this.vertices.length; i++) {
            const vertex = this.vertices[i];
            const dx = mouseX - vertex.screenPos.x;
            const dy = mouseY - vertex.screenPos.y;
            if (Math.sqrt(dx * dx + dy * dy) < threshold) {
                return i;
            }
        }
        return null;
    }

    _hitTestSegment(mouseX, mouseY) {
        const threshold = this.options.segmentHitThreshold;
        if (this.vertices.length < 2) return null;

        const numSegments = this.validated ? this.vertices.length : this.vertices.length - 1;

        for (let i = 0; i < numSegments; i++) {
            const nextI = (i + 1) % this.vertices.length;
            const v1 = this.vertices[i].screenPos;
            const v2 = this.vertices[nextI].screenPos;

            const dist = this._pointToLineDist({ x: mouseX, y: mouseY }, v1, v2);
            if (dist < threshold) {
                return i;
            }
        }
        return null;
    }

    // ========================================================================
    // RAYCASTING
    // ========================================================================

    _raycast(normalizedX, normalizedY) {
        this.raycaster.setFromCamera({ x: normalizedX, y: normalizedY }, this.camera);
        const half = this.options.volumeHalfSize;

        // If creationPlane exists, raycast against the plane for constrained movement
        // This ensures all subsequent vertices stay on the same plane as the first vertex
        // NOTE: Don't clamp here - vertices can extend beyond volume bounds for clipping
        // The clipping polygon can be larger than the volume, which is correct behavior
        if (this.creationPlane) {
            const intersectionPoint = new THREE.Vector3();
            const hit = this.raycaster.ray.intersectPlane(this.creationPlane, intersectionPoint);
            if (hit) {
                log.debug('Creation plane hit', {
                    point:
                        intersectionPoint.x.toFixed(3) +
                        ', ' +
                        intersectionPoint.y.toFixed(3) +
                        ', ' +
                        intersectionPoint.z.toFixed(3),
                });
                return { point: intersectionPoint };
            }
        }

        // For ALL views with NO creationPlane (first vertex):
        // Use raycast plane for FREE vertex placement anywhere on the screen.
        // This allows drawing vertices beyond the volume bounds for flexible clipping.
        // For perspective view, update the raycast plane to face the camera first.
        if (this.currentView === 'persp') {
            this._updateRaycastPlane('persp');
        }

        // Use raycast plane for free placement (no clamping to volume bounds)
        if (this.raycastPlane) {
            const intersects = this.raycaster.intersectObject(this.raycastPlane, false);
            if (intersects.length > 0) {
                const point = intersects[0].point;
                log.debug('First vertex: raycast plane hit (free placement)', {
                    view: this.currentView,
                    point: point.x.toFixed(3) + ', ' + point.y.toFixed(3) + ', ' + point.z.toFixed(3),
                });
                return { point: point };
            }
        }

        // Fall back to mesh intersection if raycast plane fails
        if (this.targetMesh) {
            const meshIntersects = this.raycaster.intersectObject(this.targetMesh, false);
            if (meshIntersects.length > 0) {
                log.debug('First vertex: mesh intersection hit (fallback)');
                return meshIntersects[0];
            }
        }

        return null;
    }

    _getNormalizedCoords(screenX, screenY) {
        const rect = this.renderCanvas.getBoundingClientRect();
        return {
            x: ((screenX - rect.left) / rect.width) * 2 - 1,
            y: -((screenY - rect.top) / rect.height) * 2 + 1,
        };
    }

    setTargetMesh(mesh) {
        this.targetMesh = mesh;
    }

    // ========================================================================
    // CLIPPING DATA
    // ========================================================================

    getClippingData() {
        // Both polygonal and freehand modes now use vertices array
        // (freehand is converted to vertices after drawing completes)
        let worldPositions = this.vertices.map((v) => v.worldPos.clone());

        // Fallback to freehand3DPath if vertices is empty (during freehand drawing)
        if (worldPositions.length === 0 && this.freehand3DPath.length > 0) {
            worldPositions = this.freehand3DPath.map((p) => p.clone());
        }

        if (worldPositions.length < 2) return null;

        // Get plane normal (extrusion axis)
        const planeNormal = this.extrusionAxis ? this.extrusionAxis.clone() : this._getExtrusionAxisFromView();

        // 2-vertex mode: Create virtual vertices at volume bounds to form a proper half-plane clip
        // Uses view-dependent logic to place virtual vertices at volume corners
        // IMPORTANT: Use creationView (locked when first vertex added) not currentView
        if (worldPositions.length === 2) {
            const v0 = worldPositions[0];
            const v1 = worldPositions[1];
            const edge = new THREE.Vector3().subVectors(v1, v0);

            // Get volume bounds
            const volumeHalfSize = this.options.volumeHalfSize.clone();

            // Use the view that was active when the polygon was CREATED
            // This ensures clipping orientation is preserved when switching views
            const effectiveView = this.creationView || this.currentView;

            // Determine edge direction based on view
            // For top/bottom view: check X delta (left-to-right vs right-to-left)
            // For front/rear view: check X delta
            // For left/right view: check Z delta
            let isPositiveDirection;
            let clipDirection;
            let targetBoundary;

            if (effectiveView === 'top' || effectiveView === 'bottom') {
                // Top/bottom view: Create a half-plane clipping polygon
                // Uses same approach as world_temp_v7.html: virtual vertices at volume boundaries
                // This ensures the clipping polygon covers the full volume width

                // Check if drawing left-to-right or right-to-left based on X delta
                const deltaX = v1.x - v0.x;
                isPositiveDirection = deltaX > 0;

                // RULE for subtract mode in top view:
                // - Left-to-right (deltaX > 0): clip SOUTH (place virtual vertices at +Z = south boundary)
                // - Right-to-left (deltaX < 0): clip NORTH (place virtual vertices at -Z = north boundary)
                const targetZ = isPositiveDirection ? volumeHalfSize.z : -volumeHalfSize.z;

                // clipDirection points from the edge toward the virtual vertices
                clipDirection = new THREE.Vector3(0, 0, targetZ > 0 ? 1 : -1);

                // Virtual vertices EXTENDED BEYOND volume boundaries for complete coverage
                // When the line is diagonal, using exact volume bounds leaves gaps
                // Extend by 3x to ensure the clipping polygon covers everything behind the line
                const extendedX = volumeHalfSize.x * 3;
                const leftY = isPositiveDirection ? v0.y : v1.y;
                const rightY = isPositiveDirection ? v1.y : v0.y;
                const virtualV0 = new THREE.Vector3(-extendedX, leftY, targetZ); // Extended left corner
                const virtualV1 = new THREE.Vector3(extendedX, rightY, targetZ); // Extended right corner

                // Add virtual vertices in correct order to form a proper rectangle
                // Left-to-right: v0(left) → v1(right) → virtualV1(right) → virtualV0(left)
                // Right-to-left: v0(right) → v1(left) → virtualV0(left) → virtualV1(right)
                if (isPositiveDirection) {
                    worldPositions = [v0, v1, virtualV1, virtualV0];
                } else {
                    worldPositions = [v0, v1, virtualV0, virtualV1];
                }

                // CRITICAL: planeNormal should be the polygon's actual plane normal, not the clip direction
                // For top/bottom view, polygon is in XZ plane (Y=0), so normal is (0, 1, 0)
                // This is used for 2D projection in the winding number algorithm
                planeNormal.set(0, 1, 0);
            } else if (effectiveView === 'front' || effectiveView === 'rear') {
                // Front/rear view: X is horizontal, Y is vertical on screen
                // planeNormal remains as Z axis (extrusion direction) - DO NOT CHANGE IT
                const deltaX = v1.x - v0.x;
                isPositiveDirection = deltaX > 0;

                targetBoundary = isPositiveDirection ? -volumeHalfSize.y : volumeHalfSize.y;
                clipDirection = new THREE.Vector3(0, isPositiveDirection ? -1 : 1, 0);

                // Extend beyond volume bounds for complete coverage with diagonal lines
                const extendedX = volumeHalfSize.x * 3;
                const leftZ = isPositiveDirection ? v0.z : v1.z;
                const rightZ = isPositiveDirection ? v1.z : v0.z;
                const virtualV0 = new THREE.Vector3(-extendedX, targetBoundary, leftZ);
                const virtualV1 = new THREE.Vector3(extendedX, targetBoundary, rightZ);

                if (isPositiveDirection) {
                    worldPositions = [v0, v1, virtualV1, virtualV0];
                } else {
                    worldPositions = [v0, v1, virtualV0, virtualV1];
                }

                // For front/rear view, polygon is in XY plane (Z=const), so normal is (0, 0, 1)
                planeNormal.set(0, 0, 1);
            } else if (effectiveView === 'left' || effectiveView === 'right') {
                // Left/right view: Z is horizontal, Y is vertical on screen
                // planeNormal remains as X axis (extrusion direction) - DO NOT CHANGE IT
                const deltaZ = v1.z - v0.z;
                isPositiveDirection = deltaZ > 0;

                targetBoundary = isPositiveDirection ? volumeHalfSize.y : -volumeHalfSize.y;
                clipDirection = new THREE.Vector3(0, isPositiveDirection ? 1 : -1, 0);

                // Extend beyond volume bounds for complete coverage with diagonal lines
                const extendedZ = volumeHalfSize.z * 3;
                const frontX = isPositiveDirection ? v0.x : v1.x;
                const backX = isPositiveDirection ? v1.x : v0.x;
                const virtualV0 = new THREE.Vector3(frontX, targetBoundary, -extendedZ);
                const virtualV1 = new THREE.Vector3(backX, targetBoundary, extendedZ);

                if (isPositiveDirection) {
                    worldPositions = [v0, v1, virtualV1, virtualV0];
                } else {
                    worldPositions = [v0, v1, virtualV0, virtualV1];
                }

                // For left/right view, polygon is in YZ plane (X=const), so normal is (1, 0, 0)
                planeNormal.set(1, 0, 0);
            } else {
                // Perspective or unknown view: use perpendicular extension (fallback)
                const perpendicular = new THREE.Vector3().crossVectors(planeNormal, edge).normalize();
                if (perpendicular.lengthSq() < 0.001) {
                    const arbitrary =
                        Math.abs(planeNormal.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
                    perpendicular.crossVectors(planeNormal, arbitrary).normalize();
                }

                const farDistance = 10.0;
                const virtualVertex2 = v1.clone().add(perpendicular.clone().multiplyScalar(farDistance));
                const virtualVertex3 = v0.clone().add(perpendicular.clone().multiplyScalar(farDistance));
                worldPositions = [v0, v1, virtualVertex2, virtualVertex3];
            }

            log.debug(`2-vertex mode: Created quad with virtual vertices`, {
                view: effectiveView,
                v0: `(${worldPositions[0].x.toFixed(2)}, ${worldPositions[0].y.toFixed(2)}, ${worldPositions[0].z.toFixed(2)})`,
                v1: `(${worldPositions[1].x.toFixed(2)}, ${worldPositions[1].y.toFixed(2)}, ${worldPositions[1].z.toFixed(2)})`,
                v2: `(${worldPositions[2].x.toFixed(2)}, ${worldPositions[2].y.toFixed(2)}, ${worldPositions[2].z.toFixed(2)})`,
                v3: `(${worldPositions[3].x.toFixed(2)}, ${worldPositions[3].y.toFixed(2)}, ${worldPositions[3].z.toFixed(2)})`,
            });
        }

        // CRITICAL: For 2-vertex mode (4 vertices = 2 real + 2 virtual),
        // use only the first 2 REAL vertices for avgPoint calculation.
        // This prevents offsetting the clipping plane away from the user-drawn line.
        const realVertexCount = this.vertices.length; // Original vertex count before virtual vertices
        const numVerticesForAvg = worldPositions.length === 4 && realVertexCount === 2 ? 2 : worldPositions.length;

        const avgPoint = new THREE.Vector3();
        for (let i = 0; i < numVerticesForAvg; i++) {
            avgPoint.add(worldPositions[i]);
        }
        avgPoint.divideScalar(numVerticesForAvg);

        log.debug(`Clipping avgPoint calculated from ${numVerticesForAvg} vertices`, {
            avgPoint: `(${avgPoint.x.toFixed(3)}, ${avgPoint.y.toFixed(3)}, ${avgPoint.z.toFixed(3)})`,
        });

        // Calculate depth range from vertex positions
        let minDepth = Infinity,
            maxDepth = -Infinity;
        worldPositions.forEach((p) => {
            const depth = p.clone().sub(avgPoint).dot(planeNormal);
            minDepth = Math.min(minDepth, depth);
            maxDepth = Math.max(maxDepth, depth);
        });

        const depthRange = maxDepth - minDepth;
        let depthPadding = depthRange * 0.5 + this.options.backPlaneMargin;

        // CRITICAL FIX: For coplanar vertices (like 2-vertex mode), the depth range is ~0.
        // The clipping plane must extend through the FULL volume depth along the normal axis.
        // Calculate minimum required depth based on volumeHalfSize and plane normal direction.
        const volumeHalfSize = this.options.volumeHalfSize;
        const volumeDepthAlongNormal =
            Math.abs(planeNormal.x) * volumeHalfSize.x * 2 +
            Math.abs(planeNormal.y) * volumeHalfSize.y * 2 +
            Math.abs(planeNormal.z) * volumeHalfSize.z * 2;

        // Ensure depthMax covers the full volume extent with generous margin.
        // Use 2x the volume depth to guarantee complete cut-through even
        // with floating-point imprecision in the model matrix transform.
        const minRequiredDepth = volumeDepthAlongNormal * 2 + this.options.backPlaneMargin;
        depthPadding = Math.max(depthPadding, minRequiredDepth);

        log.debug('Clipping depth calculation:', {
            depthRange: depthRange.toFixed(4),
            volumeDepthAlongNormal: volumeDepthAlongNormal.toFixed(4),
            finalDepthMax: depthPadding.toFixed(4),
        });

        // ================================================================
        // SPHERICAL MODE: View-aligned clipping ("bullet hole" style)
        // ================================================================
        if (this.currentProjection === 'spherical' && worldPositions.length >= 3) {
            // Use the stored extrusion axis (camera direction at time of drawing)
            // This creates "bullet hole" style clipping perpendicular to the original view
            // The hole stays fixed even if the camera orbits after drawing
            if (this.extrusionAxis) {
                planeNormal.copy(this.extrusionAxis);
            } else {
                // Fallback to current camera direction if no extrusion axis stored
                this.camera.getWorldDirection(planeNormal);
            }

            // Depth covers the ENTIRE sphere diameter to carve through both sides
            // For a unit sphere (radius=1.0), diameter=2.0
            // Add margin to ensure complete coverage through antipodal side
            depthPadding = 2.5; // Full sphere diameter plus margin

            log.debug('Spherical clipping - view-aligned mode:', {
                extrusionAxis: `(${planeNormal.x.toFixed(3)}, ${planeNormal.y.toFixed(3)}, ${planeNormal.z.toFixed(3)})`,
                depthMax: depthPadding.toFixed(3),
            });
        }

        return {
            vertices: worldPositions,
            planeNormal: planeNormal,
            planePoint: avgPoint,
            depthMin: 0.0,
            depthMax: depthPadding,
            vertexCount: worldPositions.length,
            realVertexCount: realVertexCount, // Number of real (user-drawn) vertices
            clipMode: this.clipMode,
            mode: this.mode,
        };
    }

    _updateClipping() {
        const clipData = this.getClippingData();

        if (this.onClippingUpdate) {
            this.onClippingUpdate(clipData);
        }

        eventBus.emit(LassoEvents.CLIPPING_UPDATE, clipData);
    }

    // ========================================================================
    // VISUAL UPDATES
    // ========================================================================

    /**
     * Refresh screen positions for all vertices using current camera
     * Called before hit testing to ensure positions are up-to-date
     * Uses canvas bounds to correctly map 3D positions to screen coordinates
     */
    _refreshScreenPositions() {
        const rect = this.renderCanvas.getBoundingClientRect();
        this.vertices.forEach((v) => {
            // Project world position to NDC (-1 to 1)
            const pos = v.worldPos.clone().project(this.camera);
            // Convert NDC to screen coordinates relative to canvas
            v.screenPos.x = rect.left + ((pos.x + 1) * rect.width) / 2;
            v.screenPos.y = rect.top + ((-pos.y + 1) * rect.height) / 2;
        });
    }

    updateScreenPositions(width, height) {
        this.vertices.forEach((v) => {
            v.updateScreenPos(this.camera, width, height);
        });
    }

    _updateVisuals() {
        // Update vertex markers
        while (this.vertexMarkers.length < this.vertices.length) {
            const geometry = new THREE.SphereGeometry(0.005, 12, 12);
            const material = new THREE.MeshBasicMaterial({
                color: this.options.vertexColor,
                transparent: true,
                opacity: 1.0,
                depthTest: false,
                depthWrite: false,
            });
            const marker = new THREE.Mesh(geometry, material);
            marker.renderOrder = 10000; // Higher than lines (9999)
            this.visualsGroup.add(marker);
            this.vertexMarkers.push(marker);
        }

        while (this.vertexMarkers.length > this.vertices.length) {
            const marker = this.vertexMarkers.pop();
            this.visualsGroup.remove(marker);
            marker.geometry.dispose();
            marker.material.dispose();
        }

        // Update vertex labels (CSS2D)
        while (this.vertexLabels.length < this.vertices.length) {
            const div = document.createElement('div');
            div.className = 'lasso-vertex-label';
            div.style.cssText = `
                color: white;
                font-size: 11px;
                font-family: 'Play', sans-serif;
                background: rgba(0,0,0,0.7);
                padding: 2px 5px;
                border-radius: 3px;
                white-space: nowrap;
                pointer-events: none;
            `;
            const label = new CSS2DObject(div);
            label.center.set(0, -0.5); // Position above the vertex
            this.visualsGroup.add(label);
            this.vertexLabels.push(label);
        }

        while (this.vertexLabels.length > this.vertices.length) {
            const label = this.vertexLabels.pop();
            this.visualsGroup.remove(label);
        }

        this.vertices.forEach((vertex, i) => {
            const marker = this.vertexMarkers[i];
            marker.position.copy(vertex.worldPos);

            const isHoveredOrDragging = i === this.hoveredVertexIndex || i === this.draggingVertexIndex;

            if (isHoveredOrDragging) {
                marker.material.color.setHex(0xffff00);
                marker.scale.setScalar(1.5);
            } else {
                marker.material.color.set(this.options.vertexColor);
                marker.scale.setScalar(1.0);
            }

            // Update label - only visible when vertex is hovered or being dragged
            const label = this.vertexLabels[i];
            label.visible = isHoveredOrDragging;

            if (isHoveredOrDragging) {
                label.position.copy(vertex.worldPos);
                label.position.y += 0.02; // Offset above vertex

                // Format coordinates (use lat/lon if available, otherwise world pos)
                let coordText;
                if (vertex.lat !== 0 || vertex.lon !== 0) {
                    const latDir = vertex.lat >= 0 ? 'N' : 'S';
                    const lonDir = vertex.lon >= 0 ? 'E' : 'W';
                    coordText = `${Math.abs(vertex.lat).toFixed(2)}°${latDir}, ${Math.abs(vertex.lon).toFixed(2)}°${lonDir}`;
                } else {
                    coordText = `(${vertex.worldPos.x.toFixed(2)}, ${vertex.worldPos.z.toFixed(2)})`;
                }
                label.element.textContent = `V${i + 1}: ${coordText}`;
            }
        });

        this._updateLineSegments();
    }

    _updateLineSegments() {
        this.lineSegments.forEach((line) => {
            this.visualsGroup.remove(line);
            line.geometry.dispose();
            line.material.dispose();
        });
        this.lineSegments = [];

        // Clean up existing closing preview line
        if (this.closingPreviewLine) {
            this.visualsGroup.remove(this.closingPreviewLine);
            this.closingPreviewLine.geometry.dispose();
            this.closingPreviewLine.material.dispose();
            this.closingPreviewLine = null;
        }

        if (this.vertices.length < 2) return;

        const numSegments = this.validated ? this.vertices.length : this.vertices.length - 1;

        for (let i = 0; i < numSegments; i++) {
            const nextI = (i + 1) % this.vertices.length;
            const points = [this.vertices[i].worldPos, this.vertices[nextI].worldPos];

            const geometry = new THREE.BufferGeometry().setFromPoints(points);
            const material = new THREE.LineBasicMaterial({
                color: this.clipMode === ClipMode.SUBTRACT ? this.options.lineColor : this.options.lineColorAdd,
                linewidth: 2,
                transparent: true,
                opacity: 0.9,
                depthTest: false,
                depthWrite: false,
            });
            const line = new THREE.Line(geometry, material);
            line.renderOrder = 9999; // Higher than volume (which is typically 0)

            this.visualsGroup.add(line);
            this.lineSegments.push(line);
        }

        // Add dashed closing preview line when 3+ vertices and not validated
        if (this.vertices.length >= 3 && !this.validated) {
            const firstVertex = this.vertices[0].worldPos;
            const lastVertex = this.vertices[this.vertices.length - 1].worldPos;
            const closingPoints = [lastVertex, firstVertex];

            const closingGeometry = new THREE.BufferGeometry().setFromPoints(closingPoints);
            const closingMaterial = new THREE.LineDashedMaterial({
                color: this.clipMode === ClipMode.SUBTRACT ? this.options.lineColor : this.options.lineColorAdd,
                linewidth: 2,
                transparent: true,
                opacity: 0.6,
                depthTest: false,
                depthWrite: false,
                dashSize: 0.03,
                gapSize: 0.02,
            });

            this.closingPreviewLine = new THREE.Line(closingGeometry, closingMaterial);
            this.closingPreviewLine.computeLineDistances(); // Required for dashed lines
            this.closingPreviewLine.renderOrder = 9998; // Slightly below solid lines

            this.visualsGroup.add(this.closingPreviewLine);
        }
    }

    _clearVisuals() {
        this.vertexMarkers.forEach((marker) => {
            this.visualsGroup.remove(marker);
            marker.geometry.dispose();
            marker.material.dispose();
        });
        this.vertexMarkers = [];

        // Clean up CSS2D labels
        this.vertexLabels.forEach((label) => {
            this.visualsGroup.remove(label);
        });
        this.vertexLabels = [];

        this.lineSegments.forEach((line) => {
            this.visualsGroup.remove(line);
            line.geometry.dispose();
            line.material.dispose();
        });
        this.lineSegments = [];

        // Clean up closing preview line
        if (this.closingPreviewLine) {
            this.visualsGroup.remove(this.closingPreviewLine);
            this.closingPreviewLine.geometry.dispose();
            this.closingPreviewLine.material.dispose();
            this.closingPreviewLine = null;
        }
    }

    // ========================================================================
    // HELPER METHODS
    // ========================================================================

    /**
     * Get the extrusion axis based on current view.
     * Uses the callback from options if provided (view-dependent clipping),
     * otherwise falls back to camera direction (perspective-style clipping).
     */
    _getExtrusionAxisFromView() {
        // Use callback if provided (view-dependent clipping)
        if (this.getExtrusionAxisForViewCallback) {
            return this.getExtrusionAxisForViewCallback();
        }

        // Fallback: use camera direction (works for perspective view)
        const dir = new THREE.Vector3();
        this.camera.getWorldDirection(dir);
        return dir.normalize();
    }

    _getPlaneForCurrentView(point) {
        const normal = this._getExtrusionAxisFromView();
        const plane = new THREE.Plane();
        plane.setFromNormalAndCoplanarPoint(normal, point);
        return plane;
    }

    /**
     * Set the current camera view (for view-dependent clipping).
     * @param {string} view - View name: persp, top, bottom, front, rear, left, right
     */
    setCurrentView(view) {
        this.currentView = view;
        this._updateRaycastPlane(view);
        log.debug(`LassoTool view set to: ${view}`);
    }

    /**
     * Update the volume half-size used for virtual vertex generation and raycast plane positioning.
     * Call this after the mesh scale changes (e.g., after data loading).
     * @param {THREE.Vector3} volumeHalfSize - World-space half-extents of the volume
     */
    setVolumeHalfSize(volumeHalfSize) {
        this.options.volumeHalfSize = volumeHalfSize.clone();
        // Update raycast plane position for current view
        this._updateRaycastPlane(this.currentView);
        log.info('LassoTool volumeHalfSize updated:', volumeHalfSize.toArray());
    }

    // ========================================================================
    // PUBLIC API
    // ========================================================================

    /**
     * Get vertex count
     */
    getVertexCount() {
        // Both modes now use vertices (freehand converts after drawing)
        return this.vertices.length;
    }

    /**
     * Check if validated
     */
    isValidated() {
        return this.validated;
    }

    // ========================================================================
    // PUBLIC EVENT HANDLERS (for external integration)
    // ========================================================================

    /**
     * Handle mouse down (called from external event listener)
     * @param {MouseEvent} event - Mouse event
     * @param {number} normalizedX - Normalized X (-1 to 1)
     * @param {number} normalizedY - Normalized Y (-1 to 1)
     */
    onMouseDown(event, normalizedX, normalizedY) {
        if (this.state === LassoState.IDLE) return;

        const mouseX = event.clientX;
        const mouseY = event.clientY;

        // Freehand mode: only handle freehand drawing if no vertices exist yet
        // Once freehand is converted to vertices, allow editing like polygonal mode
        if (this.mode === LassoMode.FREEHAND && this.vertices.length === 0) {
            if (this.state === LassoState.DRAWING) {
                this._startFreehandDrawing(mouseX, mouseY);
            }
            return;
        }

        // Polygonal mode OR freehand with converted vertices - handle editing
        this._refreshScreenPositions();

        // Check for vertex/segment hit first (allow editing in EDITING state)
        const vertexIndex = this._hitTestVertex(mouseX, mouseY);
        if (vertexIndex !== null) {
            this.draggingVertexIndex = vertexIndex;
            this.dragStartPos = { x: mouseX, y: mouseY };
            this.dragBeforeState = this.captureState(); // Capture state for history
            this._setState(LassoState.DRAGGING_VERTEX);
            // Notify drag start (e.g., to disable orbit controls)
            if (this.onDragStart) this.onDragStart('vertex', vertexIndex);
            return;
        }

        const segmentIndex = this._hitTestSegment(mouseX, mouseY);
        if (segmentIndex !== null) {
            this.draggingSegmentIndex = segmentIndex;
            this.dragStartPos = { x: mouseX, y: mouseY };
            this.dragBeforeState = this.captureState(); // Capture state for history
            this._setState(LassoState.DRAGGING_SEGMENT);
            // Notify drag start (e.g., to disable orbit controls)
            if (this.onDragStart) this.onDragStart('segment', segmentIndex);
            return;
        }

        // Add new vertex ONLY in DRAWING state and polygonal mode (not after validation)
        if (this.mode === LassoMode.POLYGONAL && this.state === LassoState.DRAWING) {
            const intersection =
                this.currentProjection === 'spherical'
                    ? this._raycastSphere(normalizedX, normalizedY)
                    : this._raycast(normalizedX, normalizedY);
            if (intersection) {
                this._executeWithHistory('Add vertex', () => {
                    this._addVertex(intersection.point);
                });
            }
        }
    }

    /**
     * Handle mouse move (called from external event listener)
     * @param {MouseEvent} event - Mouse event
     * @param {number} normalizedX - Normalized X (-1 to 1)
     * @param {number} normalizedY - Normalized Y (-1 to 1)
     */
    onMouseMove(event, normalizedX, normalizedY) {
        if (this.state === LassoState.IDLE) return;

        const mouseX = event.clientX;
        const mouseY = event.clientY;

        // Freehand mode: only continue freehand drawing if actively drawing
        // Once freehand is converted to vertices, allow editing like polygonal mode
        if (this.mode === LassoMode.FREEHAND && this.isDrawingFreehand) {
            this._continueFreehandDrawing(mouseX, mouseY);
            return;
        }

        // Polygonal mode OR freehand with converted vertices - handle vertex/segment dragging
        if (this.state === LassoState.DRAGGING_VERTEX && this.draggingVertexIndex !== null) {
            // Use sphere raycast in spherical mode for proper surface constraint
            const intersection =
                this.currentProjection === 'spherical'
                    ? this._raycastSphere(normalizedX, normalizedY)
                    : this._raycast(normalizedX, normalizedY);
            if (intersection) {
                this._moveVertex(this.draggingVertexIndex, intersection.point);
            }
            return;
        }

        // Handle segment dragging
        if (this.state === LassoState.DRAGGING_SEGMENT && this.draggingSegmentIndex !== null) {
            this._moveSegment(this.draggingSegmentIndex, mouseX, mouseY);
            return;
        }

        // Update screen positions before hit testing
        this._refreshScreenPositions();

        // Update hover state
        this.hoveredVertexIndex = this._hitTestVertex(mouseX, mouseY);
        this.hoveredSegmentIndex = this.hoveredVertexIndex === null ? this._hitTestSegment(mouseX, mouseY) : null;

        // Update cursor
        if (this.hoveredVertexIndex !== null) {
            document.body.style.cursor = 'grab';
        } else if (this.hoveredSegmentIndex !== null) {
            document.body.style.cursor = 'move';
        } else {
            document.body.style.cursor = this.state === LassoState.DRAWING ? 'crosshair' : 'default';
        }

        // Update highlight and cursor label for drawing mode (polygonal only)
        if (this.mode === LassoMode.POLYGONAL && this.state === LassoState.DRAWING) {
            const intersection =
                this.currentProjection === 'spherical'
                    ? this._raycastSphere(normalizedX, normalizedY)
                    : this._raycast(normalizedX, normalizedY);
            if (intersection) {
                if (this.highlightMesh) {
                    this.highlightMesh.position.copy(intersection.point);
                    this.highlightMesh.visible = true;
                }
                this._updateCursorLabel(intersection.point);
            } else {
                if (this.highlightMesh) this.highlightMesh.visible = false;
                this._updateCursorLabel(null);
            }
        } else {
            this._updateCursorLabel(null);
        }

        this._updateVisuals();
    }

    /**
     * Handle mouse up (called from external event listener)
     * @param {MouseEvent} event - Mouse event
     */
    onMouseUp(event) {
        // Freehand mode: end freehand drawing if actively drawing
        if (this.mode === LassoMode.FREEHAND && this.isDrawingFreehand) {
            this._endFreehandDrawing();
            return;
        }

        // Polygonal mode OR freehand with converted vertices - handle drag end
        if (this.state === LassoState.DRAGGING_VERTEX) {
            // Create history command for vertex drag
            if (this.dragBeforeState) {
                const afterState = this.captureState();
                this._record('Move vertex', this.dragBeforeState, afterState);
                this.dragBeforeState = null;
            }
            this.draggingVertexIndex = null;
            this._setState(LassoState.EDITING);
            // Notify drag end (e.g., to re-enable orbit controls)
            if (this.onDragEnd) this.onDragEnd('vertex');
        }
        if (this.state === LassoState.DRAGGING_SEGMENT) {
            // Create history command for segment drag
            if (this.dragBeforeState) {
                const afterState = this.captureState();
                this._record('Move segment', this.dragBeforeState, afterState);
                this.dragBeforeState = null;
            }
            this.draggingSegmentIndex = null;
            this._setState(LassoState.EDITING);
            // Notify drag end (e.g., to re-enable orbit controls)
            if (this.onDragEnd) this.onDragEnd('segment');
        }
    }

    /**
     * Handle key down (called from external event listener)
     * @param {KeyboardEvent} event - Keyboard event
     */
    onKeyDown(event) {
        if (event.key === 'Enter') {
            this.validate();
        } else if (event.key === 'Escape') {
            if (this.state === LassoState.DRAWING) {
                this.stopDrawing();
            } else {
                this.clear();
            }
        } else if (event.key === 'Delete' || event.key === 'Backspace') {
            if (this.mode === LassoMode.POLYGONAL && this.hoveredVertexIndex !== null) {
                this._removeVertex(this.hoveredVertexIndex);
            }
        }
    }

    // ========================================================================
    // DISPOSAL
    // ========================================================================

    dispose() {
        this.clear();
        this._detachEvents();

        if (this.highlightMesh) {
            this.visualsGroup.remove(this.highlightMesh);
            this.highlightMesh.geometry.dispose();
            this.highlightMesh.material.dispose();
            this.highlightMesh = null;
        }

        if (this.cursorLabel) {
            this.visualsGroup.remove(this.cursorLabel);
            this.cursorLabel = null;
        }

        this.scene.remove(this.visualsGroup);

        if (this.overlayCanvas && this.overlayCanvas.parentNode) {
            this.overlayCanvas.parentNode.removeChild(this.overlayCanvas);
        }

        log.info('LassoTool disposed');
    }
}

export default LassoTool;
