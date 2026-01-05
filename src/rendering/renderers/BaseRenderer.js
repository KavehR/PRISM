/**
 * @module BaseRenderer
 * @description Abstract base class for all 3D renderers in PRISM
 *
 * Provides common interface and utilities for rendering various data types:
 * - VolumeRenderer: 3D/4D volumetric data (temperature, salinity)
 * - DEMRenderer: Digital Elevation Model tiles
 * - NetworkRenderer: Pathway/reaction networks
 * - CoastlineRenderer: Geographic overlays
 *
 * @maintainer AI-optimized - Key concepts:
 *   - Abstract class: Subclasses must implement render() method
 *   - Three.js integration: Works with scene, camera, renderer
 *   - Event integration: Emits visibility/update events
 *   - Lifecycle: init -> render -> update -> dispose pattern
 *
 * @example
 * // Extend BaseRenderer for specific visualization
 * import { BaseRenderer } from './BaseRenderer.js';
 * import * as THREE from 'three';
 *
 * class PointCloudRenderer extends BaseRenderer {
 *     constructor(scene, options) {
 *         super('pointcloud', scene, options);
 *     }
 *
 *     init() {
 *         this.geometry = new THREE.BufferGeometry();
 *         this.material = new THREE.PointsMaterial({ size: 0.1 });
 *         this.mesh = new THREE.Points(this.geometry, this.material);
 *         this.addToScene(this.mesh);
 *     }
 *
 *     render(data) {
 *         this.geometry.setAttribute('position',
 *             new THREE.Float32BufferAttribute(data.positions, 3));
 *         this.needsUpdate = true;
 *     }
 * }
 *
 * @license MIT
 */

import * as THREE from 'three';
import { eventBus } from '../../utils/EventBus.js';

// ============================================================================
// RENDERER STATES
// ============================================================================

/**
 * Renderer state constants
 * @enum {string}
 */
export const RendererState = {
    UNINITIALIZED: 'uninitialized',
    READY: 'ready',
    RENDERING: 'rendering',
    PAUSED: 'paused',
    DISPOSED: 'disposed'
};

// ============================================================================
// RENDERER EVENTS
// ============================================================================

/**
 * Standard renderer event names
 * @enum {string}
 */
export const RendererEvents = {
    INITIALIZED: 'renderer:initialized',
    VISIBILITY_CHANGE: 'renderer:visibilityChange',
    UPDATE: 'renderer:update',
    DISPOSED: 'renderer:disposed',
    ERROR: 'renderer:error'
};

// ============================================================================
// BASE RENDERER CLASS
// ============================================================================

/**
 * Abstract base class for 3D renderers
 * @abstract
 */
export class BaseRenderer {
    /**
     * Create a BaseRenderer instance
     * @param {string} type - Renderer type identifier (e.g., 'volume', 'dem', 'network')
     * @param {THREE.Scene} scene - Three.js scene to render into
     * @param {Object} [options={}] - Configuration options
     * @param {boolean} [options.visible=true] - Initial visibility
     * @param {number} [options.renderOrder=0] - Render order for sorting
     * @param {string} [options.name=''] - Display name for UI
     * @param {boolean} [options.castShadow=false] - Enable shadow casting
     * @param {boolean} [options.receiveShadow=false] - Enable shadow receiving
     */
    constructor(type, scene, options = {}) {
        if (new.target === BaseRenderer) {
            throw new Error('BaseRenderer is abstract and cannot be instantiated directly');
        }

        /**
         * Renderer type identifier
         * @type {string}
         */
        this.type = type;

        /**
         * Unique renderer instance ID
         * @type {string}
         */
        this.id = `${type}-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;

        /**
         * Three.js scene reference
         * @type {THREE.Scene}
         */
        this.scene = scene;

        /**
         * Current renderer state
         * @type {RendererState}
         */
        this.state = RendererState.UNINITIALIZED;

        /**
         * Configuration options
         * @type {Object}
         */
        this.options = {
            visible: true,
            renderOrder: 0,
            name: type,
            castShadow: false,
            receiveShadow: false,
            ...options
        };

        /**
         * Root object containing all renderer meshes
         * @type {THREE.Group}
         */
        this.root = null;

        /**
         * Flag indicating if render update is needed
         * @type {boolean}
         */
        this.needsUpdate = false;

        /**
         * Visibility state
         * @type {boolean}
         * @private
         */
        this._visible = this.options.visible;

        /**
         * Collection of disposable resources
         * @type {Array}
         * @private
         */
        this._disposables = [];
    }

    // ========================================================================
    // ABSTRACT METHODS (must be implemented by subclasses)
    // ========================================================================

    /**
     * Initialize renderer resources - MUST be implemented by subclasses
     * @abstract
     * @returns {void}
     * @throws {Error} If not implemented by subclass
     */
    init() {
        throw new Error(`init() must be implemented by ${this.constructor.name}`);
    }

    /**
     * Render/update with new data - MUST be implemented by subclasses
     * @abstract
     * @param {any} data - Data to render
     * @param {Object} [options={}] - Render options
     * @returns {void}
     * @throws {Error} If not implemented by subclass
     */
    render(data, options = {}) {
        throw new Error(`render() must be implemented by ${this.constructor.name}`);
    }

    // ========================================================================
    // LIFECYCLE METHODS
    // ========================================================================

    /**
     * Initialize the renderer and create root group
     * Call this in subclass init() after setting up resources
     * @protected
     */
    initBase() {
        // Create root group if not already created
        if (!this.root) {
            this.root = new THREE.Group();
            this.root.name = `${this.type}-root`;
            this.root.visible = this._visible;
            this.root.renderOrder = this.options.renderOrder;
            this.scene.add(this.root);
        }

        this.state = RendererState.READY;

        eventBus.emit(RendererEvents.INITIALIZED, {
            rendererId: this.id,
            rendererType: this.type
        });
    }

    /**
     * Update renderer on each frame
     * Override in subclasses for animation/interaction updates
     * @param {number} deltaTime - Time since last frame in seconds
     * @param {number} elapsedTime - Total elapsed time in seconds
     */
    update(deltaTime, elapsedTime) {
        // Override in subclasses for per-frame updates
    }

    /**
     * Dispose of all renderer resources
     * Subclasses should call super.dispose() after cleaning up
     */
    dispose() {
        // Remove root from scene
        if (this.root && this.scene) {
            this.scene.remove(this.root);
        }

        // Dispose all tracked resources
        for (const resource of this._disposables) {
            if (resource.dispose) {
                resource.dispose();
            }
        }
        this._disposables = [];

        // Recursively dispose root group
        if (this.root) {
            this.disposeObject(this.root);
            this.root = null;
        }

        this.state = RendererState.DISPOSED;

        eventBus.emit(RendererEvents.DISPOSED, {
            rendererId: this.id,
            rendererType: this.type
        });
    }

    // ========================================================================
    // PROTECTED METHODS (for use by subclasses)
    // ========================================================================

    /**
     * Add object to root group
     * @protected
     * @param {THREE.Object3D} object - Object to add
     */
    addToScene(object) {
        if (!this.root) {
            this.initBase();
        }
        this.root.add(object);
    }

    /**
     * Remove object from root group
     * @protected
     * @param {THREE.Object3D} object - Object to remove
     */
    removeFromScene(object) {
        if (this.root) {
            this.root.remove(object);
        }
    }

    /**
     * Track a resource for automatic disposal
     * @protected
     * @param {Object} resource - Resource with dispose() method
     */
    trackDisposable(resource) {
        if (resource && typeof resource.dispose === 'function') {
            this._disposables.push(resource);
        }
    }

    /**
     * Recursively dispose a Three.js object and its children
     * @protected
     * @param {THREE.Object3D} object - Object to dispose
     */
    disposeObject(object) {
        if (!object) return;

        // Dispose children first
        while (object.children.length > 0) {
            this.disposeObject(object.children[0]);
            object.remove(object.children[0]);
        }

        // Dispose geometry
        if (object.geometry) {
            object.geometry.dispose();
        }

        // Dispose material(s)
        if (object.material) {
            if (Array.isArray(object.material)) {
                object.material.forEach(mat => this.disposeMaterial(mat));
            } else {
                this.disposeMaterial(object.material);
            }
        }
    }

    /**
     * Dispose a material and its textures
     * @protected
     * @param {THREE.Material} material - Material to dispose
     */
    disposeMaterial(material) {
        if (!material) return;

        // Dispose textures
        const textureProps = [
            'map', 'alphaMap', 'aoMap', 'bumpMap', 'displacementMap',
            'emissiveMap', 'envMap', 'lightMap', 'metalnessMap',
            'normalMap', 'roughnessMap', 'specularMap'
        ];

        for (const prop of textureProps) {
            if (material[prop]) {
                material[prop].dispose();
            }
        }

        material.dispose();
    }

    /**
     * Emit error event
     * @protected
     * @param {Error} error - Error object
     * @param {Object} [context={}] - Error context
     */
    emitError(error, context = {}) {
        eventBus.emit(RendererEvents.ERROR, {
            rendererId: this.id,
            rendererType: this.type,
            error: error.message,
            stack: error.stack,
            context
        });
    }

    // ========================================================================
    // PUBLIC METHODS
    // ========================================================================

    /**
     * Get visibility state
     * @returns {boolean}
     */
    get visible() {
        return this._visible;
    }

    /**
     * Set visibility state
     * @param {boolean} value
     */
    set visible(value) {
        if (this._visible !== value) {
            this._visible = value;

            if (this.root) {
                this.root.visible = value;
            }

            eventBus.emit(RendererEvents.VISIBILITY_CHANGE, {
                rendererId: this.id,
                rendererType: this.type,
                visible: value
            });
        }
    }

    /**
     * Toggle visibility
     * @returns {boolean} New visibility state
     */
    toggleVisibility() {
        this.visible = !this.visible;
        return this.visible;
    }

    /**
     * Set render order for depth sorting
     * @param {number} order - Render order value
     */
    setRenderOrder(order) {
        this.options.renderOrder = order;
        if (this.root) {
            this.root.renderOrder = order;
            this.root.traverse(child => {
                child.renderOrder = order;
            });
        }
    }

    /**
     * Get bounding box of rendered content
     * @returns {THREE.Box3|null} Bounding box or null
     */
    getBoundingBox() {
        if (!this.root) return null;

        const box = new THREE.Box3();
        box.setFromObject(this.root);
        return box;
    }

    /**
     * Get renderer info
     * @returns {Object} Renderer information
     */
    getInfo() {
        return {
            id: this.id,
            type: this.type,
            name: this.options.name,
            state: this.state,
            visible: this._visible,
            renderOrder: this.options.renderOrder,
            childCount: this.root ? this.root.children.length : 0
        };
    }

    /**
     * Check if renderer is ready
     * @returns {boolean}
     */
    isReady() {
        return this.state === RendererState.READY || this.state === RendererState.RENDERING;
    }

    /**
     * Pause rendering updates
     */
    pause() {
        this.state = RendererState.PAUSED;
    }

    /**
     * Resume rendering updates
     */
    resume() {
        if (this.state === RendererState.PAUSED) {
            this.state = RendererState.READY;
        }
    }
}

// ============================================================================
// UTILITY FUNCTIONS
// ============================================================================

/**
 * Create a simple bounding box helper
 * @param {THREE.Box3} box - Bounding box
 * @param {number} [color=0xffff00] - Line color
 * @returns {THREE.Box3Helper}
 */
export function createBoundingBoxHelper(box, color = 0xffff00) {
    return new THREE.Box3Helper(box, color);
}

/**
 * Create axes helper for debugging
 * @param {number} [size=1] - Size of axes
 * @returns {THREE.AxesHelper}
 */
export function createAxesHelper(size = 1) {
    return new THREE.AxesHelper(size);
}

/**
 * Calculate mesh memory usage estimate
 * @param {THREE.Mesh} mesh - Mesh to analyze
 * @returns {Object} Memory usage info
 */
export function estimateMeshMemory(mesh) {
    let vertices = 0;
    let indices = 0;

    if (mesh.geometry) {
        const posAttr = mesh.geometry.getAttribute('position');
        if (posAttr) {
            vertices = posAttr.count;
        }

        const indexAttr = mesh.geometry.getIndex();
        if (indexAttr) {
            indices = indexAttr.count;
        }
    }

    return {
        vertices,
        indices,
        triangles: indices > 0 ? indices / 3 : vertices / 3,
        estimatedBytes: vertices * 12 + indices * 4 // 3 floats per vertex, 1 int per index
    };
}

export default BaseRenderer;
