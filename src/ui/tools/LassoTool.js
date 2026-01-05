/**
 * @module LassoTool
 * @description Polygon lasso selection tool for volume clipping
 *
 * Provides interactive polygon drawing on 3D volumes with:
 * - Click-to-place vertex mode
 * - Vertex dragging and repositioning
 * - Segment dragging (move two adjacent vertices together)
 * - Visual feedback with CSS2D labels and lines
 * - SDF clipping data generation for shaders
 *
 * @maintainer AI-optimized - Key concepts:
 *   - Vertices: Array of {worldPos, screenPos, lat, lon, depth}
 *   - Plane: All vertices lie on a plane for consistent clipping
 *   - Extrusion: Clipping extends along view direction
 *   - SDF: Signed distance field for GPU clipping
 *
 * @example
 * import { LassoTool } from './LassoTool.js';
 *
 * const lasso = new LassoTool(scene, camera, {
 *     maxVertices: 8,
 *     onClippingUpdate: (clipData) => {
 *         volumeRenderer.setSDFClipping(
 *             clipData.vertices,
 *             clipData.planeNormal,
 *             clipData.planePoint,
 *             clipData.depthMax
 *         );
 *     }
 * });
 *
 * // Activate drawing mode
 * lasso.startDrawing();
 *
 * // Clear all vertices
 * lasso.clear();
 *
 * @license MIT
 */

import * as THREE from 'three';
import { eventBus } from '../../utils/EventBus.js';
import { createLogger } from '../../utils/Logger.js';

const log = createLogger('LassoTool');

// ============================================================================
// CONSTANTS
// ============================================================================

/**
 * Tool states
 * @enum {string}
 */
export const LassoState = {
    IDLE: 'idle',
    DRAWING: 'drawing',
    EDITING: 'editing',
    DRAGGING_VERTEX: 'draggingVertex',
    DRAGGING_SEGMENT: 'draggingSegment'
};

/**
 * Lasso tool events
 * @enum {string}
 */
export const LassoEvents = {
    STATE_CHANGE: 'lasso:stateChange',
    VERTEX_ADDED: 'lasso:vertexAdded',
    VERTEX_MOVED: 'lasso:vertexMoved',
    VERTEX_REMOVED: 'lasso:vertexRemoved',
    POLYGON_VALIDATED: 'lasso:polygonValidated',
    CLIPPING_UPDATE: 'lasso:clippingUpdate',
    CLEARED: 'lasso:cleared'
};

/**
 * Default options
 */
const DEFAULT_OPTIONS = {
    maxVertices: 8,
    vertexRadius: 6,
    lineColor: '#ff4444',
    vertexColor: '#ff0000',
    highlightColor: '#ffff00',
    hitThreshold: 15,
    segmentHitThreshold: 10
};

// ============================================================================
// VERTEX CLASS
// ============================================================================

/**
 * Represents a lasso vertex
 */
export class LassoVertex {
    /**
     * Create a vertex
     * @param {THREE.Vector3} worldPos - World position
     * @param {Object} geoCoords - Geographic coordinates {lat, lon, depth}
     */
    constructor(worldPos, geoCoords = {}) {
        this.worldPos = worldPos.clone();
        this.screenPos = { x: 0, y: 0 };
        this.lat = geoCoords.lat || 0;
        this.lon = geoCoords.lon || 0;
        this.depth = geoCoords.depth || 0;
        this.isVirtual = false; // True for auto-generated vertices
    }

    /**
     * Update screen position from world position
     * @param {THREE.Camera} camera
     * @param {number} width - Viewport width
     * @param {number} height - Viewport height
     */
    updateScreenPos(camera, width, height) {
        const pos = this.worldPos.clone().project(camera);
        this.screenPos.x = (pos.x + 1) * width / 2;
        this.screenPos.y = (-pos.y + 1) * height / 2;
    }

    /**
     * Clone this vertex
     * @returns {LassoVertex}
     */
    clone() {
        const v = new LassoVertex(this.worldPos, {
            lat: this.lat,
            lon: this.lon,
            depth: this.depth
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
 * Interactive polygon lasso selection tool
 */
export class LassoTool {
    /**
     * Create a LassoTool
     * @param {THREE.Scene} scene - Three.js scene
     * @param {THREE.Camera} camera - Three.js camera
     * @param {Object} [options={}] - Configuration options
     */
    constructor(scene, camera, options = {}) {
        this.scene = scene;
        this.camera = camera;
        this.options = { ...DEFAULT_OPTIONS, ...options };

        /**
         * Current tool state
         * @type {LassoState}
         */
        this.state = LassoState.IDLE;

        /**
         * Vertex array
         * @type {LassoVertex[]}
         */
        this.vertices = [];

        /**
         * Whether polygon is validated (closed)
         * @type {boolean}
         */
        this.validated = false;

        /**
         * Plane on which vertices are created
         * @type {THREE.Plane|null}
         */
        this.creationPlane = null;

        /**
         * Extrusion/clipping direction
         * @type {THREE.Vector3|null}
         */
        this.extrusionAxis = null;

        /**
         * Currently dragged vertex index
         * @type {number|null}
         */
        this.draggingVertexIndex = null;

        /**
         * Currently hovered vertex index
         * @type {number|null}
         */
        this.hoveredVertexIndex = null;

        /**
         * Currently dragged segment start index
         * @type {number|null}
         */
        this.draggingSegmentIndex = null;

        /**
         * Currently hovered segment start index
         * @type {number|null}
         */
        this.hoveredSegmentIndex = null;

        /**
         * Drag start position
         * @type {{x: number, y: number}}
         */
        this.dragStartPos = { x: 0, y: 0 };

        /**
         * Raycaster for hit testing
         * @type {THREE.Raycaster}
         */
        this.raycaster = new THREE.Raycaster();

        /**
         * Target mesh for raycasting
         * @type {THREE.Mesh|null}
         */
        this.targetMesh = null;

        /**
         * Clipping update callback
         * @type {Function|null}
         */
        this.onClippingUpdate = options.onClippingUpdate || null;

        /**
         * Visual elements container
         * @type {THREE.Group}
         */
        this.visualsGroup = new THREE.Group();
        this.visualsGroup.name = 'lasso-visuals';
        this.scene.add(this.visualsGroup);

        /**
         * Vertex marker meshes
         * @type {THREE.Mesh[]}
         */
        this.vertexMarkers = [];

        /**
         * Line segments
         * @type {THREE.Line[]}
         */
        this.lineSegments = [];

        /**
         * Highlight mesh for cursor position
         * @type {THREE.Mesh|null}
         */
        this.highlightMesh = null;

        this._createHighlightMesh();

        log.info('LassoTool initialized');
    }

    // ========================================================================
    // STATE MANAGEMENT
    // ========================================================================

    /**
     * Set tool state
     * @param {LassoState} newState
     * @private
     */
    _setState(newState) {
        const oldState = this.state;
        this.state = newState;
        eventBus.emit(LassoEvents.STATE_CHANGE, { oldState, newState });
    }

    /**
     * Check if tool is active (drawing or editing)
     * @returns {boolean}
     */
    isActive() {
        return this.state !== LassoState.IDLE;
    }

    /**
     * Start drawing mode
     */
    startDrawing() {
        if (this.vertices.length >= this.options.maxVertices) {
            log.warn('Maximum vertices reached');
            return;
        }
        this._setState(LassoState.DRAWING);
        log.debug('Drawing started');
    }

    /**
     * Stop drawing mode
     */
    stopDrawing() {
        if (this.state === LassoState.DRAWING) {
            this._setState(this.vertices.length > 0 ? LassoState.EDITING : LassoState.IDLE);
        }
        this.draggingVertexIndex = null;
        this.draggingSegmentIndex = null;
        this.hoveredVertexIndex = null;
        this.hoveredSegmentIndex = null;
        if (this.highlightMesh) {
            this.highlightMesh.visible = false;
        }
        log.debug('Drawing stopped');
    }

    /**
     * Validate (close) the polygon
     */
    validate() {
        if (this.vertices.length < 2) {
            log.warn('Need at least 2 vertices to validate');
            return false;
        }

        this.validated = true;

        // Store current extrusion axis
        if (!this.extrusionAxis) {
            this.extrusionAxis = this._getExtrusionAxisFromView();
        }

        this._setState(LassoState.EDITING);
        this._updateClipping();

        eventBus.emit(LassoEvents.POLYGON_VALIDATED, {
            vertexCount: this.vertices.length
        });

        log.info('Polygon validated', { vertices: this.vertices.length });
        return true;
    }

    /**
     * Clear all vertices and reset
     */
    clear() {
        this.vertices = [];
        this.validated = false;
        this.creationPlane = null;
        this.extrusionAxis = null;
        this.draggingVertexIndex = null;
        this.hoveredVertexIndex = null;
        this.draggingSegmentIndex = null;
        this.hoveredSegmentIndex = null;

        this._clearVisuals();
        this._setState(LassoState.IDLE);

        // Notify clipping cleared
        if (this.onClippingUpdate) {
            this.onClippingUpdate(null);
        }

        eventBus.emit(LassoEvents.CLEARED);
        log.info('Lasso cleared');
    }

    // ========================================================================
    // VERTEX MANAGEMENT
    // ========================================================================

    /**
     * Add a vertex at world position
     * @param {THREE.Vector3} worldPos - World position
     * @param {Object} [geoCoords={}] - Geographic coordinates
     * @returns {number} Index of added vertex
     */
    addVertex(worldPos, geoCoords = {}) {
        if (this.vertices.length >= this.options.maxVertices) {
            log.warn('Maximum vertices reached');
            return -1;
        }

        const vertex = new LassoVertex(worldPos, geoCoords);
        this.vertices.push(vertex);

        // Store creation plane from first vertex
        if (this.vertices.length === 1 && !this.creationPlane) {
            this.creationPlane = this._getPlaneForCurrentView(worldPos);
            this.extrusionAxis = this._getExtrusionAxisFromView();
        }

        this._updateVisuals();
        this._updateClipping();

        eventBus.emit(LassoEvents.VERTEX_ADDED, {
            index: this.vertices.length - 1,
            vertex: vertex
        });

        log.debug('Vertex added', { index: this.vertices.length - 1 });
        return this.vertices.length - 1;
    }

    /**
     * Move a vertex to a new position
     * @param {number} index - Vertex index
     * @param {THREE.Vector3} worldPos - New world position
     * @param {Object} [geoCoords] - New geographic coordinates
     */
    moveVertex(index, worldPos, geoCoords) {
        if (index < 0 || index >= this.vertices.length) return;

        const vertex = this.vertices[index];
        vertex.worldPos.copy(worldPos);
        if (geoCoords) {
            vertex.lat = geoCoords.lat;
            vertex.lon = geoCoords.lon;
            vertex.depth = geoCoords.depth;
        }

        this._updateVisuals();
        this._updateClipping();

        eventBus.emit(LassoEvents.VERTEX_MOVED, { index, vertex });
    }

    /**
     * Remove a vertex
     * @param {number} index - Vertex index
     */
    removeVertex(index) {
        if (index < 0 || index >= this.vertices.length) return;

        this.vertices.splice(index, 1);

        if (this.vertices.length < 2) {
            this.validated = false;
        }

        this._updateVisuals();
        this._updateClipping();

        eventBus.emit(LassoEvents.VERTEX_REMOVED, { index });
        log.debug('Vertex removed', { index });
    }

    /**
     * Get vertex count
     * @returns {number}
     */
    getVertexCount() {
        return this.vertices.length;
    }

    // ========================================================================
    // HIT TESTING
    // ========================================================================

    /**
     * Check if mouse is over a vertex
     * @param {number} mouseX - Mouse X in screen coords
     * @param {number} mouseY - Mouse Y in screen coords
     * @returns {number|null} Vertex index or null
     */
    hitTestVertex(mouseX, mouseY) {
        const threshold = this.options.hitThreshold;

        for (let i = 0; i < this.vertices.length; i++) {
            const vertex = this.vertices[i];
            const dx = mouseX - vertex.screenPos.x;
            const dy = mouseY - vertex.screenPos.y;
            const dist = Math.sqrt(dx * dx + dy * dy);

            if (dist < threshold) {
                return i;
            }
        }
        return null;
    }

    /**
     * Check if mouse is over a segment
     * @param {number} mouseX - Mouse X in screen coords
     * @param {number} mouseY - Mouse Y in screen coords
     * @returns {number|null} Segment start index or null
     */
    hitTestSegment(mouseX, mouseY) {
        const threshold = this.options.segmentHitThreshold;

        if (this.vertices.length < 2) return null;

        const numSegments = this.validated
            ? this.vertices.length
            : this.vertices.length - 1;

        for (let i = 0; i < numSegments; i++) {
            const nextI = (i + 1) % this.vertices.length;
            const v1 = this.vertices[i].screenPos;
            const v2 = this.vertices[nextI].screenPos;

            // Point to line segment distance
            const dx = v2.x - v1.x;
            const dy = v2.y - v1.y;
            const lengthSq = dx * dx + dy * dy;

            if (lengthSq === 0) continue;

            let t = ((mouseX - v1.x) * dx + (mouseY - v1.y) * dy) / lengthSq;
            t = Math.max(0, Math.min(1, t));

            const closestX = v1.x + t * dx;
            const closestY = v1.y + t * dy;
            const distX = mouseX - closestX;
            const distY = mouseY - closestY;
            const distance = Math.sqrt(distX * distX + distY * distY);

            if (distance < threshold) {
                return i;
            }
        }
        return null;
    }

    /**
     * Raycast against target mesh
     * @param {number} mouseX - Normalized mouse X (-1 to 1)
     * @param {number} mouseY - Normalized mouse Y (-1 to 1)
     * @returns {THREE.Intersection|null}
     */
    raycast(mouseX, mouseY) {
        if (!this.targetMesh) return null;

        this.raycaster.setFromCamera({ x: mouseX, y: mouseY }, this.camera);
        const intersects = this.raycaster.intersectObject(this.targetMesh, false);

        return intersects.length > 0 ? intersects[0] : null;
    }

    /**
     * Set target mesh for raycasting
     * @param {THREE.Mesh} mesh
     */
    setTargetMesh(mesh) {
        this.targetMesh = mesh;
    }

    // ========================================================================
    // MOUSE EVENT HANDLERS
    // ========================================================================

    /**
     * Handle mouse down
     * @param {MouseEvent} event
     * @param {number} normalizedX - Normalized X (-1 to 1)
     * @param {number} normalizedY - Normalized Y (-1 to 1)
     */
    onMouseDown(event, normalizedX, normalizedY) {
        const mouseX = event.clientX;
        const mouseY = event.clientY;

        // Check for vertex hit
        const vertexIndex = this.hitTestVertex(mouseX, mouseY);
        if (vertexIndex !== null) {
            this.draggingVertexIndex = vertexIndex;
            this.dragStartPos = { x: mouseX, y: mouseY };
            this._setState(LassoState.DRAGGING_VERTEX);
            return;
        }

        // Check for segment hit
        const segmentIndex = this.hitTestSegment(mouseX, mouseY);
        if (segmentIndex !== null) {
            this.draggingSegmentIndex = segmentIndex;
            this.dragStartPos = { x: mouseX, y: mouseY };
            this._setState(LassoState.DRAGGING_SEGMENT);
            return;
        }

        // Add new vertex if in drawing mode
        if (this.state === LassoState.DRAWING) {
            const intersection = this.raycast(normalizedX, normalizedY);
            if (intersection) {
                this.addVertex(intersection.point);
            }
        }
    }

    /**
     * Handle mouse move
     * @param {MouseEvent} event
     * @param {number} normalizedX - Normalized X (-1 to 1)
     * @param {number} normalizedY - Normalized Y (-1 to 1)
     */
    onMouseMove(event, normalizedX, normalizedY) {
        const mouseX = event.clientX;
        const mouseY = event.clientY;

        // Handle vertex dragging
        if (this.state === LassoState.DRAGGING_VERTEX && this.draggingVertexIndex !== null) {
            const intersection = this.raycast(normalizedX, normalizedY);
            if (intersection) {
                this.moveVertex(this.draggingVertexIndex, intersection.point);
            }
            return;
        }

        // Handle segment dragging
        if (this.state === LassoState.DRAGGING_SEGMENT && this.draggingSegmentIndex !== null) {
            // Move both vertices of the segment
            const dx = mouseX - this.dragStartPos.x;
            const dy = mouseY - this.dragStartPos.y;

            // TODO: Implement proper segment dragging with world-space offset
            this.dragStartPos = { x: mouseX, y: mouseY };
            return;
        }

        // Update hover state
        this.hoveredVertexIndex = this.hitTestVertex(mouseX, mouseY);
        this.hoveredSegmentIndex = this.hoveredVertexIndex === null
            ? this.hitTestSegment(mouseX, mouseY)
            : null;

        // Update highlight for drawing mode
        if (this.state === LassoState.DRAWING && this.highlightMesh) {
            const intersection = this.raycast(normalizedX, normalizedY);
            if (intersection) {
                this.highlightMesh.position.copy(intersection.point);
                this.highlightMesh.visible = true;
            } else {
                this.highlightMesh.visible = false;
            }
        }

        this._updateVisuals();
    }

    /**
     * Handle mouse up
     * @param {MouseEvent} event
     */
    onMouseUp(event) {
        if (this.state === LassoState.DRAGGING_VERTEX) {
            this.draggingVertexIndex = null;
            this._setState(LassoState.EDITING);
        }

        if (this.state === LassoState.DRAGGING_SEGMENT) {
            this.draggingSegmentIndex = null;
            this._setState(LassoState.EDITING);
        }
    }

    /**
     * Handle key down
     * @param {KeyboardEvent} event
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
            if (this.hoveredVertexIndex !== null) {
                this.removeVertex(this.hoveredVertexIndex);
            } else if (this.vertices.length > 0) {
                this.removeVertex(this.vertices.length - 1);
            }
        }
    }

    // ========================================================================
    // CLIPPING DATA
    // ========================================================================

    /**
     * Get SDF clipping data for shaders
     * @returns {Object|null} Clipping data or null
     */
    getClippingData() {
        if (this.vertices.length < 2) return null;

        const worldPositions = this.vertices.map(v => v.worldPos.clone());

        // Calculate average point
        const avgPoint = new THREE.Vector3();
        worldPositions.forEach(p => avgPoint.add(p));
        avgPoint.divideScalar(worldPositions.length);

        // Get plane normal (extrusion axis)
        const planeNormal = this.extrusionAxis
            ? this.extrusionAxis.clone()
            : this._getExtrusionAxisFromView();

        return {
            vertices: worldPositions,
            planeNormal: planeNormal,
            planePoint: avgPoint,
            depthMin: 0.0,
            depthMax: 1.0,
            vertexCount: worldPositions.length
        };
    }

    /**
     * Update clipping on renderer
     * @private
     */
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
     * Update screen positions of all vertices
     * @param {number} width - Viewport width
     * @param {number} height - Viewport height
     */
    updateScreenPositions(width, height) {
        this.vertices.forEach(v => {
            v.updateScreenPos(this.camera, width, height);
        });
    }

    /**
     * Create highlight mesh
     * @private
     */
    _createHighlightMesh() {
        const geometry = new THREE.SphereGeometry(0.02, 16, 16);
        const material = new THREE.MeshBasicMaterial({
            color: this.options.highlightColor,
            transparent: true,
            opacity: 0.6,
            depthTest: false
        });
        this.highlightMesh = new THREE.Mesh(geometry, material);
        this.highlightMesh.visible = false;
        this.highlightMesh.renderOrder = 1000;
        this.visualsGroup.add(this.highlightMesh);
    }

    /**
     * Update visual elements
     * @private
     */
    _updateVisuals() {
        // Update vertex markers
        while (this.vertexMarkers.length < this.vertices.length) {
            const geometry = new THREE.SphereGeometry(0.015, 16, 16);
            const material = new THREE.MeshBasicMaterial({
                color: this.options.vertexColor,
                depthTest: false
            });
            const marker = new THREE.Mesh(geometry, material);
            marker.renderOrder = 1001;
            this.visualsGroup.add(marker);
            this.vertexMarkers.push(marker);
        }

        while (this.vertexMarkers.length > this.vertices.length) {
            const marker = this.vertexMarkers.pop();
            this.visualsGroup.remove(marker);
            marker.geometry.dispose();
            marker.material.dispose();
        }

        // Update marker positions and colors
        this.vertices.forEach((vertex, i) => {
            const marker = this.vertexMarkers[i];
            marker.position.copy(vertex.worldPos);

            // Highlight hovered vertex
            if (i === this.hoveredVertexIndex || i === this.draggingVertexIndex) {
                marker.material.color.setHex(0xffff00);
                marker.scale.setScalar(1.5);
            } else {
                marker.material.color.set(this.options.vertexColor);
                marker.scale.setScalar(1.0);
            }
        });

        // Update line segments
        this._updateLineSegments();
    }

    /**
     * Update line segments
     * @private
     */
    _updateLineSegments() {
        // Clear existing lines
        this.lineSegments.forEach(line => {
            this.visualsGroup.remove(line);
            line.geometry.dispose();
            line.material.dispose();
        });
        this.lineSegments = [];

        if (this.vertices.length < 2) return;

        const numSegments = this.validated
            ? this.vertices.length
            : this.vertices.length - 1;

        for (let i = 0; i < numSegments; i++) {
            const nextI = (i + 1) % this.vertices.length;
            const points = [
                this.vertices[i].worldPos,
                this.vertices[nextI].worldPos
            ];

            const geometry = new THREE.BufferGeometry().setFromPoints(points);
            const material = new THREE.LineBasicMaterial({
                color: this.options.lineColor,
                linewidth: 2,
                depthTest: false
            });
            const line = new THREE.Line(geometry, material);
            line.renderOrder = 999;

            this.visualsGroup.add(line);
            this.lineSegments.push(line);
        }
    }

    /**
     * Clear all visual elements
     * @private
     */
    _clearVisuals() {
        this.vertexMarkers.forEach(marker => {
            this.visualsGroup.remove(marker);
            marker.geometry.dispose();
            marker.material.dispose();
        });
        this.vertexMarkers = [];

        this.lineSegments.forEach(line => {
            this.visualsGroup.remove(line);
            line.geometry.dispose();
            line.material.dispose();
        });
        this.lineSegments = [];
    }

    // ========================================================================
    // HELPER METHODS
    // ========================================================================

    /**
     * Get extrusion axis from current camera view
     * @returns {THREE.Vector3}
     * @private
     */
    _getExtrusionAxisFromView() {
        const dir = new THREE.Vector3();
        this.camera.getWorldDirection(dir);
        return dir.normalize();
    }

    /**
     * Get creation plane for current view
     * @param {THREE.Vector3} point - Point on plane
     * @returns {THREE.Plane}
     * @private
     */
    _getPlaneForCurrentView(point) {
        const normal = this._getExtrusionAxisFromView();
        const plane = new THREE.Plane();
        plane.setFromNormalAndCoplanarPoint(normal, point);
        return plane;
    }

    // ========================================================================
    // DISPOSAL
    // ========================================================================

    /**
     * Dispose of tool resources
     */
    dispose() {
        this.clear();

        if (this.highlightMesh) {
            this.visualsGroup.remove(this.highlightMesh);
            this.highlightMesh.geometry.dispose();
            this.highlightMesh.material.dispose();
            this.highlightMesh = null;
        }

        this.scene.remove(this.visualsGroup);
        log.info('LassoTool disposed');
    }
}

export default LassoTool;
