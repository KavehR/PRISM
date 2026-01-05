/**
 * @module EventBus
 * @description Global event bus for decoupled component communication
 *
 * Implements the publish-subscribe pattern to allow modules to communicate
 * without tight coupling. Useful for:
 * - Mode switching (Bio ↔ Geo)
 * - Data loading notifications
 * - UI updates
 * - Renderer synchronization
 *
 * @maintainer AI-optimized - Key concepts:
 *   - Pub/Sub pattern: Loose coupling between modules
 *   - Event payload: Data passed with events
 *   - Subscription cleanup: Prevent memory leaks
 *   - Wildcard listeners: Listen to all events (debugging)
 *
 * @example
 * // Subscribe to an event
 * import { eventBus } from './EventBus.js';
 *
 * const unsubscribe = eventBus.on('data:loaded', (data) => {
 *     console.log('Data loaded:', data);
 * });
 *
 * // Emit an event
 * eventBus.emit('data:loaded', { dataset: 'temperature', size: 1024 });
 *
 * // Unsubscribe
 * unsubscribe();
 *
 * @license MIT
 */

/**
 * EventBus class - Singleton pattern
 */
class EventBus {
    constructor() {
        /**
         * Event listeners map
         * Structure: { 'eventName': [listener1, listener2, ...] }
         * @private
         */
        this.events = {};

        /**
         * Wildcard listeners (listen to all events)
         * @private
         */
        this.wildcardListeners = [];

        /**
         * Debug mode - logs all events
         * @type {boolean}
         */
        this.debug = false;
    }

    /**
     * Subscribe to an event
     * @param {string} eventName - Name of the event to listen for
     * @param {Function} listener - Callback function
     * @returns {Function} Unsubscribe function
     */
    on(eventName, listener) {
        if (typeof listener !== 'function') {
            throw new Error('Listener must be a function');
        }

        // Initialize event array if it doesn't exist
        if (!this.events[eventName]) {
            this.events[eventName] = [];
        }

        // Add listener
        this.events[eventName].push(listener);

        // Return unsubscribe function
        return () => this.off(eventName, listener);
    }

    /**
     * Subscribe to an event (one-time only)
     * Automatically unsubscribes after first emission
     * @param {string} eventName - Name of the event
     * @param {Function} listener - Callback function
     * @returns {Function} Unsubscribe function
     */
    once(eventName, listener) {
        const onceWrapper = (...args) => {
            listener(...args);
            this.off(eventName, onceWrapper);
        };

        return this.on(eventName, onceWrapper);
    }

    /**
     * Unsubscribe from an event
     * @param {string} eventName - Name of the event
     * @param {Function} listener - Callback function to remove
     */
    off(eventName, listener) {
        if (!this.events[eventName]) return;

        this.events[eventName] = this.events[eventName].filter(l => l !== listener);

        // Clean up empty arrays
        if (this.events[eventName].length === 0) {
            delete this.events[eventName];
        }
    }

    /**
     * Emit an event with optional payload
     * @param {string} eventName - Name of the event
     * @param {...any} args - Arguments to pass to listeners
     */
    emit(eventName, ...args) {
        // Debug logging
        if (this.debug) {
            console.log(`[EventBus] ${eventName}`, ...args);
        }

        // Call event-specific listeners
        if (this.events[eventName]) {
            this.events[eventName].forEach(listener => {
                try {
                    listener(...args);
                } catch (error) {
                    console.error(`[EventBus] Error in listener for '${eventName}':`, error);
                }
            });
        }

        // Call wildcard listeners
        this.wildcardListeners.forEach(listener => {
            try {
                listener(eventName, ...args);
            } catch (error) {
                console.error(`[EventBus] Error in wildcard listener:`, error);
            }
        });
    }

    /**
     * Subscribe to all events (wildcard listener)
     * Useful for debugging or logging
     * @param {Function} listener - Callback receiving (eventName, ...args)
     * @returns {Function} Unsubscribe function
     */
    onAny(listener) {
        if (typeof listener !== 'function') {
            throw new Error('Listener must be a function');
        }

        this.wildcardListeners.push(listener);

        return () => {
            this.wildcardListeners = this.wildcardListeners.filter(l => l !== listener);
        };
    }

    /**
     * Remove all listeners for a specific event
     * @param {string} eventName - Name of the event
     */
    clearEvent(eventName) {
        delete this.events[eventName];
    }

    /**
     * Remove all event listeners
     */
    clearAll() {
        this.events = {};
        this.wildcardListeners = [];
    }

    /**
     * Get list of all registered events
     * @returns {string[]} Array of event names
     */
    getEvents() {
        return Object.keys(this.events);
    }

    /**
     * Get number of listeners for an event
     * @param {string} eventName - Name of the event
     * @returns {number} Number of listeners
     */
    listenerCount(eventName) {
        return this.events[eventName] ? this.events[eventName].length : 0;
    }

    /**
     * Enable debug mode (logs all events)
     */
    enableDebug() {
        this.debug = true;
        console.log('[EventBus] Debug mode enabled');
    }

    /**
     * Disable debug mode
     */
    disableDebug() {
        this.debug = false;
    }
}

// ============================================================================
// SINGLETON INSTANCE
// ============================================================================

/**
 * Global event bus instance (singleton)
 * Import this in any module to use the same event bus
 */
export const eventBus = new EventBus();

// ============================================================================
// STANDARD EVENT NAMES (for consistency across modules)
// ============================================================================

/**
 * Standard event names used throughout PRISM
 * Using these constants prevents typos and makes refactoring easier
 */
export const Events = {
    // Application lifecycle
    APP_INIT: 'app:init',
    APP_READY: 'app:ready',
    APP_ERROR: 'app:error',

    // Mode switching
    MODE_CHANGED: 'mode:changed',           // payload: { from: 'bio', to: 'geo' }
    MODE_BIO_ACTIVATED: 'mode:bio:activated',
    MODE_GEO_ACTIVATED: 'mode:geo:activated',

    // Data loading
    DATA_LOAD_START: 'data:load:start',     // payload: { source, type }
    DATA_LOAD_PROGRESS: 'data:load:progress', // payload: { percent, loaded, total }
    DATA_LOADED: 'data:loaded',             // payload: { data, metadata }
    DATA_LOAD_ERROR: 'data:load:error',     // payload: { error, source }

    // Dataset management
    DATASET_ADDED: 'dataset:added',         // payload: { dataset }
    DATASET_REMOVED: 'dataset:removed',     // payload: { datasetId }
    DATASET_SELECTED: 'dataset:selected',   // payload: { datasetId }

    // Rendering
    RENDER_START: 'render:start',
    RENDER_COMPLETE: 'render:complete',
    RENDER_ERROR: 'render:error',           // payload: { error }

    // Camera & viewport
    CAMERA_MOVED: 'camera:moved',           // payload: { position, target }
    VIEWPORT_CHANGED: 'viewport:changed',   // payload: { width, height }
    PROJECTION_CHANGED: 'projection:changed', // payload: { type: 'planar' | 'spherical' }

    // Selection & tools
    SELECTION_CHANGED: 'selection:changed', // payload: { selection }
    LASSO_COMPLETE: 'lasso:complete',       // payload: { vertices }
    TOOL_ACTIVATED: 'tool:activated',       // payload: { toolName }

    // Time series
    TIMESERIES_PLAY: 'timeseries:play',
    TIMESERIES_PAUSE: 'timeseries:pause',
    TIMESERIES_FRAME_CHANGED: 'timeseries:frame:changed', // payload: { frame, timestamp }

    // UI
    UI_PANEL_OPENED: 'ui:panel:opened',     // payload: { panelName }
    UI_PANEL_CLOSED: 'ui:panel:closed',     // payload: { panelName }
    UI_DIALOG_OPENED: 'ui:dialog:opened',   // payload: { dialogName }
    UI_DIALOG_CLOSED: 'ui:dialog:closed',   // payload: { dialogName }

    // Settings
    SETTINGS_CHANGED: 'settings:changed',   // payload: { setting, value }

    // Errors & warnings
    WARNING: 'warning',                     // payload: { message }
    ERROR: 'error'                          // payload: { error }
};

// ============================================================================
// CONVENIENCE FUNCTIONS
// ============================================================================

/**
 * Create a namespaced event emitter
 * Useful for modules that emit many related events
 *
 * @param {string} namespace - Namespace prefix (e.g., 'renderer')
 * @returns {Object} Object with emit, on, off methods
 *
 * @example
 * const rendererEvents = createNamespacedEmitter('renderer');
 * rendererEvents.emit('complete'); // emits 'renderer:complete'
 */
export function createNamespacedEmitter(namespace) {
    return {
        emit: (eventName, ...args) => {
            eventBus.emit(`${namespace}:${eventName}`, ...args);
        },
        on: (eventName, listener) => {
            return eventBus.on(`${namespace}:${eventName}`, listener);
        },
        once: (eventName, listener) => {
            return eventBus.once(`${namespace}:${eventName}`, listener);
        },
        off: (eventName, listener) => {
            eventBus.off(`${namespace}:${eventName}`, listener);
        }
    };
}

// ============================================================================
// EXAMPLE USAGE
// ============================================================================

/*
// In a data loader module
import { eventBus, Events } from './EventBus.js';

export async function loadData(url) {
    eventBus.emit(Events.DATA_LOAD_START, { source: url });

    try {
        const response = await fetch(url);
        const data = await response.json();

        eventBus.emit(Events.DATA_LOADED, { data, source: url });
        return data;
    } catch (error) {
        eventBus.emit(Events.DATA_LOAD_ERROR, { error, source: url });
        throw error;
    }
}

// In a renderer module
import { eventBus, Events } from './EventBus.js';

export class VolumeRenderer {
    constructor() {
        // Subscribe to data loaded events
        this.unsubscribeData = eventBus.on(Events.DATA_LOADED, (payload) => {
            console.log('Renderer received data:', payload);
            this.updateTexture(payload.data);
        });
    }

    destroy() {
        // Clean up subscriptions to prevent memory leaks
        this.unsubscribeData();
    }
}

// In main app
import { eventBus, Events } from './EventBus.js';

// Enable debug mode during development
eventBus.enableDebug();

// Listen for mode changes
eventBus.on(Events.MODE_CHANGED, ({ from, to }) => {
    console.log(`Switched from ${from} mode to ${to} mode`);
});

// Using namespaced emitter
import { createNamespacedEmitter } from './EventBus.js';

const uiEvents = createNamespacedEmitter('ui');
uiEvents.emit('panel:opened', { panel: 'datasets' }); // emits 'ui:panel:opened'
*/
