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
 *     onClippingUpdate: (clipData) => volumeRenderer.applyLassoClipping(clipData)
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
import { eventBus } from '../../utils/EventBus.js';
import { createLogger } from '../../utils/Logger.js';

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
    POLYGONAL: 'polygonal'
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
    DRAGGING_SEGMENT: 'draggingSegment'
};

/**
 * Clip modes
 * @enum {number}
 */
export const ClipMode = {
    SUBTRACT: 0,  // Remove inside polygon
    ADD: 1        // Keep only inside polygon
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
    CLEARED: 'lasso:cleared'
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
    pointDensity: 5,        // Min pixels between points
    maxPoints: 500,         // Max points in path
    simplifyEpsilon: 2.0,   // Douglas-Peucker epsilon
    minSimplifiedPoints: 10,
    maxSimplifiedPoints: 64,

    // Appearance
    lineColor: '#ff4444',
    lineColorAdd: '#44ff44',
    vertexColor: '#ff0000',
    highlightColor: '#ffff00',

    // Clipping
    depthPadding: 0.1,
    backPlaneMargin: 0.05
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
        this.screenPos.x = (pos.x + 1) * width / 2;
        this.screenPos.y = (-pos.y + 1) * height / 2;
    }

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
        this.draggingVertexIndex = null;
        this.hoveredVertexIndex = null;
        this.draggingSegmentIndex = null;
        this.hoveredSegmentIndex = null;
        this.dragStartPos = { x: 0, y: 0 };

        // Freehand mode data
        this.freehandPath = [];      // Screen space points {x, y}
        this.freehand3DPath = [];    // World space THREE.Vector3[]
        this.isDrawingFreehand = false;

        // Raycasting
        this.raycaster = new THREE.Raycaster();
        this.targetMesh = null;

        // Callbacks
        this.onClippingUpdate = options.onClippingUpdate || null;

        // Create overlay canvas for freehand drawing
        this._createOverlayCanvas();

        // 3D visual elements
        this.visualsGroup = new THREE.Group();
        this.visualsGroup.name = 'lasso-visuals';
        this.scene.add(this.visualsGroup);
        this.vertexMarkers = [];
        this.lineSegments = [];
        this.highlightMesh = null;
        this._createHighlightMesh();

        // Bind event handlers
        this._onMouseDown = this._onMouseDown.bind(this);
        this._onMouseMove = this._onMouseMove.bind(this);
        this._onMouseUp = this._onMouseUp.bind(this);
        this._onKeyDown = this._onKeyDown.bind(this);

        log.info('LassoTool initialized', { mode: this.mode });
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
            depthTest: false
        });
        this.highlightMesh = new THREE.Mesh(geometry, material);
        this.highlightMesh.visible = false;
        this.highlightMesh.renderOrder = 1000;
        this.visualsGroup.add(this.highlightMesh);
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

    setClipMode(mode) {
        this.clipMode = mode;
        this._updateClipping();
        log.debug('Clip mode set to', mode === ClipMode.SUBTRACT ? 'subtract' : 'add');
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
        this._setState(this.vertices.length > 0 || this.freehand3DPath.length > 0
            ? LassoState.EDITING
            : LassoState.IDLE);
        this.overlayCanvas.style.pointerEvents = 'none';
        this.overlayCanvas.style.cursor = '';
        this.isDrawingFreehand = false;
        this.draggingVertexIndex = null;
        this.draggingSegmentIndex = null;
        if (this.highlightMesh) this.highlightMesh.visible = false;
        log.debug('Drawing stopped');
    }

    validate() {
        if (this.mode === LassoMode.POLYGONAL) {
            if (this.vertices.length < 2) {
                log.warn('Need at least 2 vertices to validate');
                return false;
            }
        } else {
            if (this.freehand3DPath.length < 3) {
                log.warn('Need at least 3 points to validate');
                return false;
            }
        }

        this.validated = true;
        if (!this.extrusionAxis) {
            this.extrusionAxis = this._getExtrusionAxisFromView();
        }

        this._setState(LassoState.EDITING);
        this._updateClipping();
        this.stopDrawing();

        eventBus.emit(LassoEvents.POLYGON_VALIDATED, {
            mode: this.mode,
            vertexCount: this.mode === LassoMode.POLYGONAL
                ? this.vertices.length
                : this.freehand3DPath.length
        });

        log.info('Polygon validated');
        return true;
    }

    clear() {
        // Clear polygonal data
        this.vertices = [];
        this.creationPlane = null;
        this.extrusionAxis = null;
        this.draggingVertexIndex = null;
        this.hoveredVertexIndex = null;
        this.draggingSegmentIndex = null;
        this.hoveredSegmentIndex = null;

        // Clear freehand data
        this.freehandPath = [];
        this.freehand3DPath = [];
        this.isDrawingFreehand = false;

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

        if (this.mode === LassoMode.FREEHAND) {
            this._startFreehandDrawing(mouseX, mouseY);
        } else {
            // Polygonal mode
            const vertexIndex = this._hitTestVertex(mouseX, mouseY);
            if (vertexIndex !== null) {
                this.draggingVertexIndex = vertexIndex;
                this.dragStartPos = { x: mouseX, y: mouseY };
                this._setState(LassoState.DRAGGING_VERTEX);
                return;
            }

            const segmentIndex = this._hitTestSegment(mouseX, mouseY);
            if (segmentIndex !== null) {
                this.draggingSegmentIndex = segmentIndex;
                this.dragStartPos = { x: mouseX, y: mouseY };
                this._setState(LassoState.DRAGGING_SEGMENT);
                return;
            }

            // Add new vertex
            if (this.state === LassoState.DRAWING) {
                const intersection = this._raycast(normalized.x, normalized.y);
                if (intersection) {
                    this._addVertex(intersection.point);
                }
            }
        }
    }

    _onMouseMove(event) {
        const mouseX = event.clientX;
        const mouseY = event.clientY;
        const normalized = this._getNormalizedCoords(mouseX, mouseY);

        if (this.mode === LassoMode.FREEHAND) {
            if (this.isDrawingFreehand) {
                this._continueFreehandDrawing(mouseX, mouseY);
            }
        } else {
            // Polygonal mode
            if (this.state === LassoState.DRAGGING_VERTEX && this.draggingVertexIndex !== null) {
                const intersection = this._raycast(normalized.x, normalized.y);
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

            // Update hover state
            this.hoveredVertexIndex = this._hitTestVertex(mouseX, mouseY);
            this.hoveredSegmentIndex = this.hoveredVertexIndex === null
                ? this._hitTestSegment(mouseX, mouseY)
                : null;

            // Update cursor
            if (this.hoveredVertexIndex !== null) {
                this.overlayCanvas.style.cursor = 'grab';
            } else if (this.hoveredSegmentIndex !== null) {
                this.overlayCanvas.style.cursor = 'move';
            } else {
                this.overlayCanvas.style.cursor = this.state === LassoState.DRAWING ? 'crosshair' : 'default';
            }

            // Update highlight for drawing mode
            if (this.state === LassoState.DRAWING && this.highlightMesh) {
                const intersection = this._raycast(normalized.x, normalized.y);
                if (intersection) {
                    this.highlightMesh.position.copy(intersection.point);
                    this.highlightMesh.visible = true;
                } else {
                    this.highlightMesh.visible = false;
                }
            }

            this._updateVisuals();
        }
    }

    _onMouseUp(event) {
        if (this.mode === LassoMode.FREEHAND) {
            this._endFreehandDrawing();
        } else {
            if (this.state === LassoState.DRAGGING_VERTEX) {
                this.draggingVertexIndex = null;
                this._setState(LassoState.EDITING);
            }
            if (this.state === LassoState.DRAGGING_SEGMENT) {
                this.draggingSegmentIndex = null;
                this._setState(LassoState.EDITING);
            }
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
            if (this.mode === LassoMode.POLYGONAL && this.hoveredVertexIndex !== null) {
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

        // Close the path
        const first = this.freehandPath[0];
        const last = this.freehandPath[this.freehandPath.length - 1];
        const closeDist = Math.sqrt((first.x - last.x) ** 2 + (first.y - last.y) ** 2);
        if (closeDist > 10) {
            this.freehandPath.push({ ...first });
        }

        // Simplify path
        const simplified = this._douglasPeucker(this.freehandPath, this.options.simplifyEpsilon);
        log.debug(`Simplified from ${this.freehandPath.length} to ${simplified.length} points`);

        // Convert to 3D
        this._convertFreehandTo3D(simplified);

        // Update clipping
        this._updateClipping();

        eventBus.emit(LassoEvents.PATH_UPDATED, { pointCount: this.freehand3DPath.length });
    }

    _convertFreehandTo3D(screenPoints) {
        this.freehand3DPath = [];
        let validHits = 0;

        // First pass: raycast all points
        const rawResults = screenPoints.map(p => {
            const normalized = this._getNormalizedCoords(p.x, p.y);
            const intersection = this._raycast(normalized.x, normalized.y);
            return intersection ? intersection.point.clone() : null;
        });

        // Count valid hits
        rawResults.forEach(r => { if (r) validHits++; });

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
                let prevValid = null, nextValid = null;
                for (let j = i - 1; j >= 0; j--) {
                    if (rawResults[j]) { prevValid = rawResults[j]; break; }
                }
                for (let j = i + 1; j < rawResults.length; j++) {
                    if (rawResults[j]) { nextValid = rawResults[j]; break; }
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
    }

    _drawFreehandPath() {
        this._clearOverlay();
        if (this.freehandPath.length < 2) return;

        const ctx = this.overlayCtx;
        ctx.beginPath();
        ctx.strokeStyle = this.clipMode === ClipMode.SUBTRACT
            ? this.options.lineColor
            : this.options.lineColorAdd;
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

    // ========================================================================
    // POLYGONAL MODE - VERTEX MANAGEMENT
    // ========================================================================

    _addVertex(worldPos, geoCoords = {}) {
        if (this.vertices.length >= this.options.maxVertices) {
            log.warn('Maximum vertices reached');
            return -1;
        }

        const vertex = new LassoVertex(worldPos, geoCoords);
        this.vertices.push(vertex);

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

    _moveVertex(index, worldPos, geoCoords) {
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

    _moveSegment(segmentIndex, mouseX, mouseY) {
        // TODO: Implement proper segment dragging with world-space offset
        // For now, just update the visual feedback
        this.dragStartPos = { x: mouseX, y: mouseY };
    }

    _removeVertex(index) {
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

        const numSegments = this.validated
            ? this.vertices.length
            : this.vertices.length - 1;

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
        if (!this.targetMesh) return null;

        this.raycaster.setFromCamera({ x: normalizedX, y: normalizedY }, this.camera);
        const intersects = this.raycaster.intersectObject(this.targetMesh, false);
        return intersects.length > 0 ? intersects[0] : null;
    }

    _getNormalizedCoords(screenX, screenY) {
        const rect = this.renderCanvas.getBoundingClientRect();
        return {
            x: ((screenX - rect.left) / rect.width) * 2 - 1,
            y: -((screenY - rect.top) / rect.height) * 2 + 1
        };
    }

    setTargetMesh(mesh) {
        this.targetMesh = mesh;
    }

    // ========================================================================
    // CLIPPING DATA
    // ========================================================================

    getClippingData() {
        const worldPositions = this.mode === LassoMode.POLYGONAL
            ? this.vertices.map(v => v.worldPos.clone())
            : this.freehand3DPath.map(p => p.clone());

        if (worldPositions.length < 2) return null;

        // Calculate average point
        const avgPoint = new THREE.Vector3();
        worldPositions.forEach(p => avgPoint.add(p));
        avgPoint.divideScalar(worldPositions.length);

        // Get plane normal
        const planeNormal = this.extrusionAxis
            ? this.extrusionAxis.clone()
            : this._getExtrusionAxisFromView();

        // Calculate depth range
        let minDepth = Infinity, maxDepth = -Infinity;
        worldPositions.forEach(p => {
            const depth = p.clone().sub(avgPoint).dot(planeNormal);
            minDepth = Math.min(minDepth, depth);
            maxDepth = Math.max(maxDepth, depth);
        });

        const depthRange = maxDepth - minDepth;
        const depthPadding = depthRange * 0.5 + this.options.backPlaneMargin;

        return {
            vertices: worldPositions,
            planeNormal: planeNormal,
            planePoint: avgPoint,
            depthMin: 0.0,
            depthMax: depthPadding,
            vertexCount: worldPositions.length,
            clipMode: this.clipMode,
            mode: this.mode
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

    updateScreenPositions(width, height) {
        this.vertices.forEach(v => {
            v.updateScreenPos(this.camera, width, height);
        });
    }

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

        this.vertices.forEach((vertex, i) => {
            const marker = this.vertexMarkers[i];
            marker.position.copy(vertex.worldPos);

            if (i === this.hoveredVertexIndex || i === this.draggingVertexIndex) {
                marker.material.color.setHex(0xffff00);
                marker.scale.setScalar(1.5);
            } else {
                marker.material.color.set(this.options.vertexColor);
                marker.scale.setScalar(1.0);
            }
        });

        this._updateLineSegments();
    }

    _updateLineSegments() {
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
                color: this.clipMode === ClipMode.SUBTRACT
                    ? this.options.lineColor
                    : this.options.lineColorAdd,
                linewidth: 2,
                depthTest: false
            });
            const line = new THREE.Line(geometry, material);
            line.renderOrder = 999;

            this.visualsGroup.add(line);
            this.lineSegments.push(line);
        }
    }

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

    _getExtrusionAxisFromView() {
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

    // ========================================================================
    // PUBLIC API
    // ========================================================================

    /**
     * Get vertex count
     */
    getVertexCount() {
        return this.mode === LassoMode.POLYGONAL
            ? this.vertices.length
            : this.freehand3DPath.length;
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

        if (this.mode === LassoMode.FREEHAND) {
            this._startFreehandDrawing(mouseX, mouseY);
        } else {
            // Polygonal mode - check for vertex/segment hit first
            const vertexIndex = this._hitTestVertex(mouseX, mouseY);
            if (vertexIndex !== null) {
                this.draggingVertexIndex = vertexIndex;
                this.dragStartPos = { x: mouseX, y: mouseY };
                this._setState(LassoState.DRAGGING_VERTEX);
                return;
            }

            const segmentIndex = this._hitTestSegment(mouseX, mouseY);
            if (segmentIndex !== null) {
                this.draggingSegmentIndex = segmentIndex;
                this.dragStartPos = { x: mouseX, y: mouseY };
                this._setState(LassoState.DRAGGING_SEGMENT);
                return;
            }

            // Add new vertex
            const intersection = this._raycast(normalizedX, normalizedY);
            if (intersection) {
                this._addVertex(intersection.point);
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

        if (this.mode === LassoMode.FREEHAND) {
            if (this.isDrawingFreehand) {
                this._continueFreehandDrawing(mouseX, mouseY);
            }
        } else {
            // Polygonal mode
            if (this.state === LassoState.DRAGGING_VERTEX && this.draggingVertexIndex !== null) {
                const intersection = this._raycast(normalizedX, normalizedY);
                if (intersection) {
                    this._moveVertex(this.draggingVertexIndex, intersection.point);
                }
                return;
            }

            // Update hover state and highlight
            this.hoveredVertexIndex = this._hitTestVertex(mouseX, mouseY);

            if (this.state === LassoState.DRAWING && this.highlightMesh) {
                const intersection = this._raycast(normalizedX, normalizedY);
                if (intersection) {
                    this.highlightMesh.position.copy(intersection.point);
                    this.highlightMesh.visible = true;
                } else {
                    this.highlightMesh.visible = false;
                }
            }

            this._updateVisuals();
        }
    }

    /**
     * Handle mouse up (called from external event listener)
     * @param {MouseEvent} event - Mouse event
     */
    onMouseUp(event) {
        if (this.mode === LassoMode.FREEHAND) {
            this._endFreehandDrawing();
        } else {
            if (this.state === LassoState.DRAGGING_VERTEX) {
                this.draggingVertexIndex = null;
                this._setState(LassoState.EDITING);
            }
            if (this.state === LassoState.DRAGGING_SEGMENT) {
                this.draggingSegmentIndex = null;
                this._setState(LassoState.EDITING);
            }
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

        this.scene.remove(this.visualsGroup);

        if (this.overlayCanvas && this.overlayCanvas.parentNode) {
            this.overlayCanvas.parentNode.removeChild(this.overlayCanvas);
        }

        log.info('LassoTool disposed');
    }
}

export default LassoTool;
