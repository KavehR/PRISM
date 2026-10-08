/**
 * TimelineAnimator.js - Animation controller for timeline-based visualization
 *
 * Integrates with render loop to control:
 * - TrackingRenderer progress updates
 * - Timeline panel synchronization
 * - Playback state management
 */

import { eventBus } from '../../utils/EventBus.js';
import { TimelineEvents } from '../../ui/panels/TimelinePanel.js';
import { createLogger } from '../../utils/Logger.js';
import { PLAYBACK_DURATION_S } from '../../utils/EngineConfig.js';

const log = createLogger('TimelineAnimator');

/**
 * Animator Events
 */
export const AnimatorEvents = {
    PROGRESS_UPDATE: 'animator:progressUpdate',
    PLAYBACK_START: 'animator:playbackStart',
    PLAYBACK_STOP: 'animator:playbackStop',
    PLAYBACK_COMPLETE: 'animator:playbackComplete',
};

/**
 * TimelineAnimator class
 */
export class TimelineAnimator {
    /**
     * Create a TimelineAnimator
     * @param {Object} [options] - Configuration options
     */
    constructor(options = {}) {
        // Playback state
        this.isPlaying = false;
        this.progress = 0; // 0-1
        this.duration = options.duration || PLAYBACK_DURATION_S; // seconds
        this.speed = options.speed || 1.0;

        // Animation timing
        this.startTime = 0;
        this.pauseTime = 0;

        // Loop mode
        this.loop = options.loop !== false; // loop by default

        // Registered renderers to update
        this.renderers = new Set();

        // Timeline panel reference
        this.timelinePanel = null;

        // Callback for progress updates
        this.onProgress = options.onProgress || null;

        // Animation frame ID
        this._animationFrameId = null;
        this._boundUpdate = this._update.bind(this);

        // Subscribe to timeline events
        this._subscribeToEvents();

        log.info('TimelineAnimator created');
    }

    /**
     * Subscribe to timeline panel events
     * @private
     */
    _subscribeToEvents() {
        eventBus.on(TimelineEvents.PLAY, ({ progress }) => {
            this.play(progress);
        });

        eventBus.on(TimelineEvents.PAUSE, () => {
            this.pause();
        });

        eventBus.on(TimelineEvents.PROGRESS_CHANGE, ({ progress, isManual }) => {
            if (isManual) {
                this.setProgress(progress, true);
            }
        });

        eventBus.on(TimelineEvents.DURATION_CHANGE, ({ duration }) => {
            this.setDuration(duration);
        });

        eventBus.on(TimelineEvents.SPEED_CHANGE, ({ speed }) => {
            this.setSpeed(speed);
        });

        eventBus.on(TimelineEvents.MODE_CHANGE, ({ showAllCampaigns }) => {
            // Reset progress when mode changes
            this.setProgress(0, true);
        });

        // A new shown range: layers that follow the shown date place it again
        eventBus.on(TimelineEvents.RANGE_CHANGE, () => this._updateRenderers(true));

        eventBus.on('timeline:loopChange', ({ loop }) => {
            this.loop = loop;
            log.info(`Loop mode: ${loop ? 'ON' : 'OFF'}`);
        });
    }

    /**
     * Register a renderer to receive progress updates
     * @param {Object} renderer - Renderer with setProgress method
     */
    registerRenderer(renderer) {
        if (renderer && typeof renderer.setProgress === 'function') {
            this.renderers.add(renderer);
            log.info('Renderer registered with TimelineAnimator');
        } else {
            log.warn('Renderer does not have setProgress method');
        }
    }

    /**
     * Unregister a renderer
     * @param {Object} renderer
     */
    unregisterRenderer(renderer) {
        this.renderers.delete(renderer);
    }

    /**
     * Set timeline panel reference
     * @param {TimelinePanel} panel
     */
    setTimelinePanel(panel) {
        this.timelinePanel = panel;
    }

    /**
     * Start playback
     * @param {number} [fromProgress] - Starting progress (0-1)
     */
    play(fromProgress = null) {
        if (fromProgress !== null) {
            this.progress = fromProgress;
        } else if (this.progress >= 1) {
            // Auto-restart from beginning when at end (non-loop mode)
            this.progress = 0;
        }

        this.isPlaying = true;
        this.startTime = performance.now() - this.progress * this.duration * 1000;

        // Start animation loop if not already running
        if (!this._animationFrameId) {
            this._animationFrameId = requestAnimationFrame(this._boundUpdate);
        }

        eventBus.emit(AnimatorEvents.PLAYBACK_START, { progress: this.progress });
        log.info(`Playback started at ${(this.progress * 100).toFixed(1)}%`);
    }

    /**
     * Pause playback
     */
    pause() {
        this.isPlaying = false;
        this.pauseTime = performance.now();

        eventBus.emit(AnimatorEvents.PLAYBACK_STOP, { progress: this.progress });
        log.info(`Playback paused at ${(this.progress * 100).toFixed(1)}%`);
    }

    /**
     * Stop playback and reset to beginning
     */
    stop() {
        this.pause();
        this.setProgress(0, true);
    }

    /**
     * Toggle play/pause
     */
    toggle() {
        if (this.isPlaying) {
            this.pause();
        } else {
            this.play();
        }
    }

    /**
     * Set progress manually
     * @param {number} progress - Progress 0-1
     * @param {boolean} [updateRenderers=true] - Whether to update renderers
     */
    setProgress(progress, updateRenderers = true) {
        this.progress = Math.max(0, Math.min(1, progress));

        if (this.isPlaying) {
            // Adjust start time to maintain smooth playback
            this.startTime = performance.now() - this.progress * this.duration * 1000;
        }

        if (updateRenderers) {
            this._updateRenderers(true); // skipSmoothing = true for manual changes
        }

        if (this.timelinePanel) {
            this.timelinePanel.setProgress(this.progress);
        }

        eventBus.emit(AnimatorEvents.PROGRESS_UPDATE, { progress: this.progress });
    }

    /**
     * Set animation duration
     * @param {number} duration - Duration in seconds
     */
    setDuration(duration) {
        const wasPlaying = this.isPlaying;

        if (wasPlaying) {
            this.pause();
        }

        this.duration = duration;

        if (wasPlaying) {
            this.play(this.progress);
        }
    }

    /**
     * Set playback speed
     * @param {number} speed - Speed multiplier
     */
    setSpeed(speed) {
        const wasPlaying = this.isPlaying;

        if (wasPlaying) {
            this.pause();
        }

        this.speed = speed;

        if (wasPlaying) {
            this.play(this.progress);
        }
    }

    /**
     * Animation update loop
     * @private
     */
    _update() {
        if (!this.isPlaying) {
            this._animationFrameId = null;
            return;
        }

        const elapsed = (performance.now() - this.startTime) / 1000;
        this.progress = (elapsed * this.speed) / this.duration;

        if (this.progress >= 1) {
            if (this.loop) {
                // Loop back to beginning
                this.progress = 0;
                this.startTime = performance.now();
            } else {
                // Stop at end
                this.progress = 1;
                this.isPlaying = false;

                if (this.timelinePanel) {
                    this.timelinePanel.setPlaying(false);
                }

                eventBus.emit(AnimatorEvents.PLAYBACK_COMPLETE);
                log.info('Playback complete');
            }
        }

        // Update renderers
        this._updateRenderers(false);

        // Update timeline panel
        if (this.timelinePanel) {
            this.timelinePanel.setProgress(this.progress);
        }

        // Call custom callback
        if (this.onProgress) {
            this.onProgress(this.progress);
        }

        // Continue animation loop
        if (this.isPlaying) {
            this._animationFrameId = requestAnimationFrame(this._boundUpdate);
        } else {
            this._animationFrameId = null;
        }
    }

    /**
     * Update all registered renderers
     * @param {boolean} skipSmoothing - Whether to skip animation smoothing
     * @private
     */
    _updateRenderers(skipSmoothing) {
        for (const renderer of this.renderers) {
            if (renderer.skipSmoothing !== undefined) {
                renderer.skipSmoothing = skipSmoothing;
            }
            renderer.setProgress(this.progress);
            if (renderer.skipSmoothing !== undefined) {
                renderer.skipSmoothing = false;
            }
        }
    }

    /**
     * Get current state
     * @returns {Object}
     */
    getState() {
        return {
            isPlaying: this.isPlaying,
            progress: this.progress,
            duration: this.duration,
            speed: this.speed,
            loop: this.loop,
        };
    }

    /**
     * Call this from main render loop if not using internal animation
     * @param {number} deltaTime - Time since last frame in seconds
     */
    tick(deltaTime) {
        // Can be used for external animation loop integration
        // Currently, internal requestAnimationFrame is used
    }

    /**
     * Dispose of resources
     */
    dispose() {
        if (this._animationFrameId) {
            cancelAnimationFrame(this._animationFrameId);
            this._animationFrameId = null;
        }

        this.renderers.clear();
        this.timelinePanel = null;

        log.info('TimelineAnimator disposed');
    }
}

export default TimelineAnimator;
