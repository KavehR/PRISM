/**
 * @module TimeSeriesController
 * @description Controller for 4D time series animation of volumetric data
 *
 * Manages playback of time-varying 3D datasets with:
 * - Play/pause/stop controls
 * - Frame seeking
 * - Configurable FPS
 * - Loop modes
 * - Frame interpolation (optional)
 *
 * @maintainer AI-optimized - Key concepts:
 *   - Frame array: Pre-loaded 3D textures for each time step
 *   - Interpolation: Blend between frames for smooth animation
 *   - Events: Notify UI of frame changes
 *   - Performance: Minimal texture uploads during playback
 *
 * @example
 * import { TimeSeriesController } from './TimeSeriesController.js';
 *
 * const controller = new TimeSeriesController({
 *     fps: 10,
 *     loop: true
 * });
 *
 * // Load frames
 * controller.setFrames(frames, timestamps);
 *
 * // Control playback
 * controller.play();
 * controller.setFrame(5);
 * controller.pause();
 *
 * // Listen for frame changes
 * controller.on('frame', (frame, timestamp) => {
 *     volumeRenderer.setVolumeTexture(frame);
 *     updateTimestampLabel(timestamp);
 * });
 *
 * @license MIT
 */

import { eventBus } from '../../utils/EventBus.js';
import { createLogger } from '../../utils/Logger.js';

const log = createLogger('TimeSeriesController');

// ============================================================================
// CONSTANTS
// ============================================================================

/**
 * Playback states
 * @enum {string}
 */
export const PlaybackState = {
    STOPPED: 'stopped',
    PLAYING: 'playing',
    PAUSED: 'paused'
};

/**
 * Loop modes
 * @enum {string}
 */
export const LoopMode = {
    NONE: 'none',       // Stop at end
    LOOP: 'loop',       // Restart from beginning
    PING_PONG: 'pingpong'  // Reverse direction at ends
};

// ============================================================================
// EVENTS
// ============================================================================

/**
 * Time series events
 * @enum {string}
 */
export const TimeSeriesEvents = {
    FRAME_CHANGE: 'timeseries:frameChange',
    PLAYBACK_STATE_CHANGE: 'timeseries:playbackStateChange',
    FRAMES_LOADED: 'timeseries:framesLoaded',
    PLAYBACK_COMPLETE: 'timeseries:playbackComplete'
};

// ============================================================================
// TIME SERIES CONTROLLER
// ============================================================================

/**
 * Controller for 4D time series animation
 */
export class TimeSeriesController {
    /**
     * Create a TimeSeriesController
     * @param {Object} [options={}] - Configuration options
     * @param {number} [options.fps=10] - Frames per second
     * @param {LoopMode} [options.loop=LoopMode.LOOP] - Loop mode
     * @param {boolean} [options.interpolate=false] - Enable frame interpolation
     */
    constructor(options = {}) {
        /**
         * Configuration
         * @type {Object}
         */
        this.options = {
            fps: options.fps || 10,
            loop: options.loop || LoopMode.LOOP,
            interpolate: options.interpolate || false
        };

        /**
         * Frame data array
         * @type {Array}
         */
        this.frames = [];

        /**
         * Timestamp labels for each frame
         * @type {Array<string>}
         */
        this.timestamps = [];

        /**
         * Current frame index
         * @type {number}
         */
        this.currentFrame = 0;

        /**
         * Playback state
         * @type {PlaybackState}
         */
        this.state = PlaybackState.STOPPED;

        /**
         * Playback direction (1 = forward, -1 = backward)
         * @type {number}
         */
        this.direction = 1;

        /**
         * Animation frame ID
         * @type {number|null}
         * @private
         */
        this._animationId = null;

        /**
         * Last frame time
         * @type {number}
         * @private
         */
        this._lastFrameTime = 0;

        /**
         * Frame change callbacks
         * @type {Set<Function>}
         * @private
         */
        this._frameCallbacks = new Set();

        /**
         * Interpolation factor for blending
         * @type {number}
         */
        this.interpolationFactor = 0;
    }

    // ========================================================================
    // FRAME MANAGEMENT
    // ========================================================================

    /**
     * Set frames for playback
     * @param {Array} frames - Array of frame data (typically THREE.Data3DTexture)
     * @param {Array<string>} [timestamps=[]] - Optional timestamp labels
     */
    setFrames(frames, timestamps = []) {
        this.frames = frames;
        this.timestamps = timestamps;
        this.currentFrame = 0;
        this.direction = 1;

        if (this.state === PlaybackState.PLAYING) {
            this.pause();
        }

        log.info('Frames loaded', { count: frames.length });
        eventBus.emit(TimeSeriesEvents.FRAMES_LOADED, {
            frameCount: frames.length,
            timestamps: timestamps
        });

        // Emit initial frame
        this._emitFrameChange();
    }

    /**
     * Get current frame data
     * @returns {any|null} Current frame or null
     */
    getCurrentFrame() {
        if (this.frames.length === 0) return null;
        return this.frames[this.currentFrame];
    }

    /**
     * Get current timestamp
     * @returns {string} Current timestamp or empty string
     */
    getCurrentTimestamp() {
        if (this.timestamps.length === 0) return '';
        return this.timestamps[this.currentFrame] || '';
    }

    /**
     * Get frame count
     * @returns {number}
     */
    getFrameCount() {
        return this.frames.length;
    }

    // ========================================================================
    // PLAYBACK CONTROL
    // ========================================================================

    /**
     * Start or resume playback
     */
    play() {
        if (this.frames.length === 0) {
            log.warn('Cannot play: no frames loaded');
            return;
        }

        if (this.state === PlaybackState.PLAYING) return;

        this.state = PlaybackState.PLAYING;
        this._lastFrameTime = performance.now();
        this._animate();

        log.debug('Playback started');
        eventBus.emit(TimeSeriesEvents.PLAYBACK_STATE_CHANGE, { state: this.state });
    }

    /**
     * Pause playback
     */
    pause() {
        if (this.state !== PlaybackState.PLAYING) return;

        this.state = PlaybackState.PAUSED;
        if (this._animationId !== null) {
            cancelAnimationFrame(this._animationId);
            this._animationId = null;
        }

        log.debug('Playback paused');
        eventBus.emit(TimeSeriesEvents.PLAYBACK_STATE_CHANGE, { state: this.state });
    }

    /**
     * Stop playback and reset to beginning
     */
    stop() {
        this.pause();
        this.state = PlaybackState.STOPPED;
        this.currentFrame = 0;
        this.direction = 1;
        this._emitFrameChange();

        log.debug('Playback stopped');
        eventBus.emit(TimeSeriesEvents.PLAYBACK_STATE_CHANGE, { state: this.state });
    }

    /**
     * Toggle play/pause
     */
    toggle() {
        if (this.state === PlaybackState.PLAYING) {
            this.pause();
        } else {
            this.play();
        }
    }

    /**
     * Step to next frame
     */
    stepForward() {
        this.pause();
        this._advanceFrame(1);
    }

    /**
     * Step to previous frame
     */
    stepBackward() {
        this.pause();
        this._advanceFrame(-1);
    }

    /**
     * Set current frame by index
     * @param {number} index - Frame index
     */
    setFrame(index) {
        if (this.frames.length === 0) return;

        this.currentFrame = Math.max(0, Math.min(index, this.frames.length - 1));
        this._emitFrameChange();
    }

    /**
     * Set playback FPS
     * @param {number} fps - Frames per second
     */
    setFPS(fps) {
        this.options.fps = Math.max(1, Math.min(60, fps));
    }

    /**
     * Set loop mode
     * @param {LoopMode} mode - Loop mode
     */
    setLoopMode(mode) {
        this.options.loop = mode;
    }

    // ========================================================================
    // CALLBACKS
    // ========================================================================

    /**
     * Register frame change callback
     * @param {string} event - Event name ('frame')
     * @param {Function} callback - Callback function (frame, timestamp, index)
     * @returns {Function} Unsubscribe function
     */
    on(event, callback) {
        if (event === 'frame') {
            this._frameCallbacks.add(callback);
            return () => this._frameCallbacks.delete(callback);
        }
        return () => {};
    }

    // ========================================================================
    // INTERPOLATION
    // ========================================================================

    /**
     * Get interpolated frame data (for smooth animation)
     * @returns {{frame1: any, frame2: any, factor: number}|null}
     */
    getInterpolatedFrames() {
        if (!this.options.interpolate || this.frames.length < 2) {
            return null;
        }

        const nextFrame = (this.currentFrame + this.direction + this.frames.length) % this.frames.length;

        return {
            frame1: this.frames[this.currentFrame],
            frame2: this.frames[nextFrame],
            factor: this.interpolationFactor
        };
    }

    // ========================================================================
    // PRIVATE METHODS
    // ========================================================================

    /**
     * Animation loop
     * @private
     */
    _animate() {
        if (this.state !== PlaybackState.PLAYING) return;

        const now = performance.now();
        const frameDuration = 1000 / this.options.fps;
        const elapsed = now - this._lastFrameTime;

        if (this.options.interpolate) {
            // Smooth interpolation
            this.interpolationFactor = Math.min(elapsed / frameDuration, 1);
        }

        if (elapsed >= frameDuration) {
            this._lastFrameTime = now - (elapsed % frameDuration);
            this._advanceFrame(this.direction);
            this.interpolationFactor = 0;
        }

        this._animationId = requestAnimationFrame(() => this._animate());
    }

    /**
     * Advance to next/previous frame
     * @param {number} step - Direction (+1 or -1)
     * @private
     */
    _advanceFrame(step) {
        const nextFrame = this.currentFrame + step;

        if (nextFrame >= this.frames.length) {
            switch (this.options.loop) {
                case LoopMode.LOOP:
                    this.currentFrame = 0;
                    break;
                case LoopMode.PING_PONG:
                    this.direction = -1;
                    this.currentFrame = this.frames.length - 2;
                    break;
                case LoopMode.NONE:
                default:
                    this.currentFrame = this.frames.length - 1;
                    this.pause();
                    eventBus.emit(TimeSeriesEvents.PLAYBACK_COMPLETE);
                    return;
            }
        } else if (nextFrame < 0) {
            switch (this.options.loop) {
                case LoopMode.LOOP:
                    this.currentFrame = this.frames.length - 1;
                    break;
                case LoopMode.PING_PONG:
                    this.direction = 1;
                    this.currentFrame = 1;
                    break;
                case LoopMode.NONE:
                default:
                    this.currentFrame = 0;
                    this.pause();
                    eventBus.emit(TimeSeriesEvents.PLAYBACK_COMPLETE);
                    return;
            }
        } else {
            this.currentFrame = nextFrame;
        }

        this._emitFrameChange();
    }

    /**
     * Emit frame change event
     * @private
     */
    _emitFrameChange() {
        const frame = this.getCurrentFrame();
        const timestamp = this.getCurrentTimestamp();

        // Call registered callbacks
        for (const callback of this._frameCallbacks) {
            try {
                callback(frame, timestamp, this.currentFrame);
            } catch (e) {
                log.error('Frame callback error', e);
            }
        }

        // Emit global event
        eventBus.emit(TimeSeriesEvents.FRAME_CHANGE, {
            frame,
            timestamp,
            index: this.currentFrame,
            total: this.frames.length
        });
    }

    // ========================================================================
    // UTILITIES
    // ========================================================================

    /**
     * Get playback info
     * @returns {Object}
     */
    getInfo() {
        return {
            state: this.state,
            currentFrame: this.currentFrame,
            frameCount: this.frames.length,
            fps: this.options.fps,
            loop: this.options.loop,
            direction: this.direction,
            timestamp: this.getCurrentTimestamp()
        };
    }

    /**
     * Dispose of controller
     */
    dispose() {
        this.stop();
        this.frames = [];
        this.timestamps = [];
        this._frameCallbacks.clear();
        log.info('TimeSeriesController disposed');
    }
}

export default TimeSeriesController;
