/**
 * TimelinePanel.js - Animation timeline control panel
 *
 * Fixed bottom panel with:
 * - Play/pause button
 * - Progress slider (0-1000 mapped to time)
 * - Time display (formatted datetime)
 * - Duration selector
 * - Speed multiplier
 * - Mode toggle: "All Sync" vs "Chronological"
 */

import { eventBus } from '../../utils/EventBus.js';
import { createLogger } from '../../utils/Logger.js';
import { PLAYBACK_DURATION_S } from '../../utils/EngineConfig.js';

const log = createLogger('TimelinePanel');

/**
 * Timeline Events
 */
export const TimelineEvents = {
    PLAY: 'timeline:play',
    PAUSE: 'timeline:pause',
    PROGRESS_CHANGE: 'timeline:progressChange',
    DURATION_CHANGE: 'timeline:durationChange',
    SPEED_CHANGE: 'timeline:speedChange',
    MODE_CHANGE: 'timeline:modeChange',
    RANGE_CHANGE: 'timeline:rangeChange',
};

/**
 * TimelinePanel class
 */
export class TimelinePanel {
    /**
     * Create a TimelinePanel
     * @param {HTMLElement} container - Container to append panel to
     * @param {Object} [options] - Configuration options
     */
    constructor(container, options = {}) {
        this.container = container;
        this.visible = false;

        // State
        this.isPlaying = false;
        this.progress = 0; // 0-1
        this.duration = options.duration || PLAYBACK_DURATION_S; // seconds
        this.speed = options.speed || 1.0;
        this.showAllCampaigns = true; // Sync mode

        // Time range (set by tracking renderer)
        this.timeRange = { min: 0, max: 0 };

        // DOM elements
        this.panel = null;
        this.playBtn = null;
        this.playIcon = null;
        this.slider = null;
        this.timeDisplay = null;
        this.durationSelect = null;
        this.speedSelect = null;
        this.modeToggle = null;

        // Callback for progress updates
        this.onProgressChange = options.onProgressChange || null;

        this._createPanel();
        this._injectStyles();
        this._bindEvents();

        log.info('TimelinePanel created');
    }

    /**
     * Create panel DOM structure
     * @private
     */
    _createPanel() {
        this.panel = document.createElement('div');
        this.panel.className = 'timeline-panel';
        this.panel.id = 'timeline-panel';
        this.panel.style.cssText = `
            position: fixed;
            bottom: 0;
            left: 0;
            right: 0;
            background: linear-gradient(180deg, #1a1a2e 0%, #16213e 100%);
            display: none;
            flex-direction: column;
            box-sizing: border-box;
            z-index: 1000;
            border: 1px solid #333355;
        `;

        // ── Header (drag handle + title + minimize/close) ──
        const header = document.createElement('div');
        header.className = 'timeline-panel-header';
        header.style.cssText = `
            display: flex;
            align-items: center;
            padding: 6px 15px;
            background: rgba(30, 30, 50, 0.8);
            border-bottom: 1px solid #333355;
            font-size: 12px;
            color: #4fc3f7;
            cursor: move;
            user-select: none;
            flex-shrink: 0;
        `;
        this._headerTitle = document.createElement('span');
        this._headerTitle.style.flex = '1';
        this._headerTitle.textContent = 'Timeline';
        header.appendChild(this._headerTitle);

        const btnStyle =
            'background:none;border:none;color:#888;cursor:pointer;font-size:14px;padding:0 4px;line-height:1;margin-left:4px;';
        const closeBtn = document.createElement('button');
        closeBtn.className = 'outliner-close-btn';
        closeBtn.innerHTML = '&times;';
        closeBtn.title = 'Close';
        closeBtn.style.cssText = btnStyle;
        closeBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            this.hide();
        });
        header.appendChild(closeBtn);
        this.panel.appendChild(header);
        this.headerElement = header;
        this._closeBtn = closeBtn;

        // ── Controls row ──
        const controlsRow = document.createElement('div');
        controlsRow.style.cssText = `
            display: flex;
            align-items: center;
            padding: 8px 20px;
            flex: 1;
        `;

        // Play/Pause button
        this.playBtn = document.createElement('button');
        this.playBtn.className = 'timeline-play-btn';
        this.playBtn.title = 'Play/Pause';
        this.playBtn.innerHTML = '<span class="play-icon">&#9658;</span>';
        this.playBtn.style.cssText = `
            width: 40px;
            height: 40px;
            border: none;
            border-radius: 50%;
            background: #4fc3f7;
            color: white;
            font-size: 16px;
            cursor: pointer;
            margin-right: 15px;
            display: flex;
            align-items: center;
            justify-content: center;
            transition: background 0.3s;
        `;
        this.playIcon = this.playBtn.querySelector('.play-icon');
        controlsRow.appendChild(this.playBtn);

        // Slider container (for positioning the date label above the thumb)
        this.sliderContainer = document.createElement('div');
        this.sliderContainer.style.cssText = `
            flex: 1;
            position: relative;
        `;

        // Progress slider
        this.slider = document.createElement('input');
        this.slider.type = 'range';
        this.slider.min = '0';
        this.slider.max = '1000';
        this.slider.value = '0';
        this.slider.className = 'timeline-slider';
        this.slider.style.cssText = `
            width: 100%;
            height: 8px;
            -webkit-appearance: none;
            background: #394867;
            border-radius: 4px;
            outline: none;
        `;
        this.sliderContainer.appendChild(this.slider);

        // Playhead date label (floating above thumb)
        this.playheadLabel = document.createElement('div');
        this.playheadLabel.className = 'timeline-playhead-label';
        this.playheadLabel.style.cssText = `
            position: absolute;
            bottom: 100%;
            margin-bottom: 6px;
            background: rgba(12, 12, 29, 0.92);
            border: 1px solid #4fc3f7;
            border-radius: 4px;
            padding: 3px 8px;
            color: #4fc3f7;
            font-size: 11px;
            font-family: 'Play', monospace;
            white-space: nowrap;
            pointer-events: none;
            transform: translateX(-50%);
            display: none;
        `;
        this.sliderContainer.appendChild(this.playheadLabel);

        controlsRow.appendChild(this.sliderContainer);

        // Time display
        this.timeDisplay = document.createElement('span');
        this.timeDisplay.className = 'timeline-time-display';
        this.timeDisplay.textContent = '--';
        this.timeDisplay.style.cssText = `
            color: white;
            margin-left: 15px;
            font-size: 12px;
            min-width: 150px;
            text-align: right;
            font-family: 'Play', monospace;
        `;
        controlsRow.appendChild(this.timeDisplay);

        // Duration selector
        this.durationSelect = document.createElement('select');
        this.durationSelect.className = 'timeline-duration-select';
        this.durationSelect.title = 'Animation Duration';
        this.durationSelect.innerHTML = `
            <option value="15">15 sec</option>
            <option value="30">30 sec</option>
            <option value="45" selected>45 sec</option>
            <option value="60">60 sec</option>
            <option value="90">90 sec</option>
            <option value="120">2 min</option>
        `;
        this.durationSelect.style.cssText = `
            margin-left: 15px;
            padding: 5px;
            border-radius: 4px;
            border: none;
            background: #394867;
            color: white;
            cursor: pointer;
        `;
        controlsRow.appendChild(this.durationSelect);

        // Custom duration button
        this.customDurationBtn = document.createElement('button');
        this.customDurationBtn.className = 'timeline-custom-duration-btn';
        this.customDurationBtn.title = 'Set custom duration';
        this.customDurationBtn.textContent = '⏱';
        this.customDurationBtn.style.cssText = `
            margin-left: 4px;
            padding: 4px 7px;
            border-radius: 4px;
            border: 1px solid #4fc3f7;
            background: transparent;
            color: #4fc3f7;
            cursor: pointer;
            font-size: 12px;
            line-height: 1;
        `;
        controlsRow.appendChild(this.customDurationBtn);

        // Speed selector
        this.speedSelect = document.createElement('select');
        this.speedSelect.className = 'timeline-speed-select';
        this.speedSelect.title = 'Playback Speed';
        this.speedSelect.innerHTML = `
            <option value="0.25">0.25x</option>
            <option value="0.5">0.5x</option>
            <option value="1" selected>1x</option>
            <option value="1.5">1.5x</option>
            <option value="2">2x</option>
            <option value="3">3x</option>
        `;
        this.speedSelect.style.cssText = `
            margin-left: 10px;
            padding: 5px;
            border-radius: 4px;
            border: none;
            background: #394867;
            color: white;
            cursor: pointer;
        `;
        controlsRow.appendChild(this.speedSelect);

        // Mode toggle button
        this.modeToggle = document.createElement('button');
        this.modeToggle.className = 'timeline-mode-toggle';
        this.modeToggle.textContent = 'Sync';
        this.modeToggle.title = 'Toggle: Sync all campaigns / Chronological';
        this.modeToggle.style.cssText = `
            margin-left: 15px;
            padding: 5px 10px;
            border-radius: 4px;
            border: 1px solid #4fc3f7;
            background: transparent;
            color: #4fc3f7;
            cursor: pointer;
            font-size: 12px;
            transition: all 0.2s;
        `;
        controlsRow.appendChild(this.modeToggle);

        // Loop toggle button
        this.loopBtn = document.createElement('button');
        this.loopBtn.className = 'timeline-loop-btn';
        this.loopBtn.title = 'Loop animation';
        this.loopBtn.textContent = '\u21BB'; // ↻
        this.loopBtn.style.cssText = `
            margin-left: 8px;
            width: 28px;
            height: 28px;
            border-radius: 50%;
            border: 1px solid #555;
            background: transparent;
            color: #888;
            cursor: pointer;
            font-size: 14px;
            display: flex;
            align-items: center;
            justify-content: center;
            transition: all 0.2s;
        `;
        this._loopActive = true; // loop by default
        this.loopBtn.style.borderColor = '#4fc3f7';
        this.loopBtn.style.color = '#4fc3f7';
        controlsRow.appendChild(this.loopBtn);

        this.panel.appendChild(controlsRow);
        this.container.appendChild(this.panel);

        // Dockable panel interface
        this.panelId = 'timeline-panel';
        this.panelElement = this.panel;
        // headerElement set above
        // The selected data shows and hides it: a minimized timeline stays so through that
        this.followsSelection = true;
        this.dockWidth = 600;
        this.dockHeight = 140;
        this.minWidth = 400;
        this.minHeight = 70;
    }

    /**
     * Inject CSS styles for slider thumb
     * @private
     */
    _injectStyles() {
        if (document.getElementById('timeline-panel-styles')) return;

        const style = document.createElement('style');
        style.id = 'timeline-panel-styles';
        style.textContent = `
            .timeline-slider::-webkit-slider-thumb {
                -webkit-appearance: none;
                width: 20px;
                height: 20px;
                border-radius: 50%;
                background: #00d4ff;
                cursor: pointer;
                box-shadow: 0 0 10px rgba(0, 212, 255, 0.5);
            }

            .timeline-slider::-moz-range-thumb {
                width: 20px;
                height: 20px;
                border-radius: 50%;
                background: #00d4ff;
                cursor: pointer;
                border: none;
                box-shadow: 0 0 10px rgba(0, 212, 255, 0.5);
            }

            .timeline-play-btn:hover {
                background: #45a049;
            }

            .timeline-play-btn.playing {
                background: #f44336;
            }

            .timeline-play-btn.playing:hover {
                background: #d32f2f;
            }

            .timeline-mode-toggle:hover {
                background: rgba(79, 195, 247, 0.2);
            }

            .timeline-mode-toggle.chronological {
                background: #4fc3f7;
                color: #16213e;
            }

            /* Full-width sliders inside timeline header controls */
            #s111-trail-slider,
            #s111-particle-toggle,
            #s111-smoke-toggle,
            #s111-physics-toggles {
                flex-basis: 100% !important;
                flex-wrap: wrap;
            }
            #s111-particle-toggle .particle-sliders,
            #s111-smoke-toggle .smoke-sliders {
                flex-basis: 100%;
                flex-wrap: wrap;
            }
            #s111-particle-toggle .particle-sliders > span,
            #s111-smoke-toggle .smoke-sliders > span,
            #s111-trail-slider > span,
            #s111-physics-toggles > span {
                flex: 1;
                min-width: 120px;
            }
            #s111-trail-slider input[type="range"],
            #s111-particle-toggle input[type="range"],
            #s111-smoke-toggle input[type="range"],
            #s111-physics-toggles input[type="range"] {
                flex: 1;
                min-width: 60px;
            }
        `;
        document.head.appendChild(style);
    }

    /**
     * Bind event handlers
     * @private
     */
    _bindEvents() {
        // Play/Pause button
        this.playBtn.addEventListener('click', () => {
            this.togglePlay();
        });

        // The handle's date shows while the pointer is over the slider (at its start too)
        const hovering = (over) => {
            this._overSlider = over;
            this._updatePlayheadLabel();
        };
        this.slider.addEventListener('pointerenter', () => hovering(true));
        this.slider.addEventListener('pointerleave', () => hovering(false));

        // Slider input
        this.slider.addEventListener('input', (e) => {
            this.progress = e.target.value / 1000;
            this._updateTimeDisplay();

            if (this.onProgressChange) {
                this.onProgressChange(this.progress, true); // true = manual slider drag
            }

            eventBus.emit(TimelineEvents.PROGRESS_CHANGE, {
                progress: this.progress,
                isManual: true,
            });
        });

        // Duration select
        this.durationSelect.addEventListener('change', (e) => {
            this.duration = parseInt(e.target.value);
            eventBus.emit(TimelineEvents.DURATION_CHANGE, { duration: this.duration });
        });

        // Custom duration button
        this.customDurationBtn.addEventListener('click', () => {
            const input = prompt('Enter animation duration in seconds:', String(this.duration));
            if (input === null) return;
            const val = parseInt(input);
            if (isNaN(val) || val < 1) return;
            this.duration = val;
            // Add as option if not already present, or select matching
            const existing = this.durationSelect.querySelector(`option[value="${val}"]`);
            if (existing) {
                this.durationSelect.value = String(val);
            } else {
                const opt = document.createElement('option');
                opt.value = String(val);
                opt.textContent =
                    val >= 60 ? `${Math.floor(val / 60)}m${val % 60 ? (val % 60) + 's' : ''}` : `${val} sec`;
                opt.selected = true;
                this.durationSelect.appendChild(opt);
            }
            eventBus.emit(TimelineEvents.DURATION_CHANGE, { duration: this.duration });
        });

        // Speed select
        this.speedSelect.addEventListener('change', (e) => {
            this.speed = parseFloat(e.target.value);
            eventBus.emit(TimelineEvents.SPEED_CHANGE, { speed: this.speed });
        });

        // Mode toggle
        this.modeToggle.addEventListener('click', () => {
            this.showAllCampaigns = !this.showAllCampaigns;
            this.modeToggle.textContent = this.showAllCampaigns ? 'Sync' : 'Chrono';
            this.modeToggle.classList.toggle('chronological', !this.showAllCampaigns);

            // Reset progress when switching modes
            this.progress = 0;
            this.slider.value = '0';
            this._updateTimeDisplay();

            eventBus.emit(TimelineEvents.MODE_CHANGE, { showAllCampaigns: this.showAllCampaigns });
        });

        // Loop toggle
        this.loopBtn.addEventListener('click', () => {
            this._loopActive = !this._loopActive;
            this.loopBtn.style.borderColor = this._loopActive ? '#4fc3f7' : '#555';
            this.loopBtn.style.color = this._loopActive ? '#4fc3f7' : '#888';
            eventBus.emit('timeline:loopChange', { loop: this._loopActive });
        });
    }

    /**
     * Toggle play/pause state
     */
    togglePlay() {
        this.isPlaying = !this.isPlaying;

        if (this.isPlaying) {
            this.playBtn.classList.add('playing');
            this.playIcon.innerHTML = '&#10074;&#10074;';
            eventBus.emit(TimelineEvents.PLAY, { progress: this.progress });
        } else {
            this.playBtn.classList.remove('playing');
            this.playIcon.innerHTML = '&#9658;';
            eventBus.emit(TimelineEvents.PAUSE, { progress: this.progress });
        }
    }

    /**
     * Set playing state
     * @param {boolean} playing
     */
    setPlaying(playing) {
        if (this.isPlaying === playing) return;
        this.togglePlay();
    }

    /**
     * Set progress (0-1)
     * @param {number} progress
     */
    setProgress(progress) {
        this.progress = Math.max(0, Math.min(1, progress));
        this.slider.value = Math.round(this.progress * 1000);
        this._updateTimeDisplay();
    }

    /**
     * Set time range for chronological display
     * @param {{min: number, max: number}} range - Unix timestamps in milliseconds
     * @param {Object} [opts]
     * @param {boolean} [opts.snapToHour=false] - Snap displayed time to hour boundary (HH:00)
     * @param {Function} [opts.clock] - (epoch ms) → the text shown instead of the date
     *   (e.g. "12.5 days before the bloom")
     */
    setTimeRange(range, opts) {
        this.timeRange = range;
        this.snapToHour = !!(opts && opts.snapToHour);
        this.clock = typeof opts?.clock === 'function' ? opts.clock : null;
        this._updateTimeDisplay();
        eventBus.emit(TimelineEvents.RANGE_CHANGE, { range });
    }

    /**
     * Update time display
     * @private
     */
    _updateTimeDisplay() {
        if (this.showAllCampaigns) {
            this.timeDisplay.textContent = `Progress: ${(this.progress * 100).toFixed(1)}%`;
        } else {
            const rawTime = this.timeRange.min + this.progress * (this.timeRange.max - this.timeRange.min);
            const currentTime = this.snapToHour ? Math.floor(rawTime / 3600000) * 3600000 : rawTime;

            if (this.clock) {
                this.timeDisplay.textContent = this.clock(currentTime);
            } else if (currentTime > 0) {
                const date = new Date(currentTime);
                this.timeDisplay.textContent =
                    date.toLocaleDateString() +
                    ' ' +
                    date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
            } else {
                this.timeDisplay.textContent = '--';
            }
        }

        // Update playhead date label above slider thumb
        this._updatePlayheadLabel();
    }

    /**
     * Update the floating date label above the slider thumb
     * @private
     */
    _updatePlayheadLabel() {
        // No range yet: no date (dates before 1970 are dates too)
        if (!this.playheadLabel || !(this.timeRange?.max > this.timeRange?.min)) {
            if (this.playheadLabel) this.playheadLabel.style.display = 'none';
            return;
        }

        const rawTime = this.timeRange.min + this.progress * (this.timeRange.max - this.timeRange.min);
        const currentTime = this.snapToHour ? Math.floor(rawTime / 3600000) * 3600000 : rawTime;
        // An idle timeline at its start shows no date, unless the pointer is over the slider
        if (this.progress <= 0 && !this._overSlider) {
            this.playheadLabel.style.display = 'none';
            return;
        }

        const date = new Date(currentTime);
        const dateStr = date.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
        const timeStr = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
        this.playheadLabel.textContent = this.clock ? this.clock(currentTime) : `${dateStr} ${timeStr}`;
        this.playheadLabel.style.display = 'block';

        // Position horizontally over the thumb
        const sliderRect = this.slider.getBoundingClientRect();
        const containerRect = this.sliderContainer.getBoundingClientRect();
        const thumbX = this.progress * sliderRect.width;
        this.playheadLabel.style.left = thumbX + 'px';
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
            showAllCampaigns: this.showAllCampaigns,
        };
    }

    /**
     * Set the header title (e.g. "Timeline: IHO - S-111 Surface Currents - Jun 1-4")
     * @param {string} title
     */
    setTitle(title) {
        if (this._headerTitle) this._headerTitle.textContent = title || 'Timeline';
    }

    /**
     * Show the panel
     */
    show() {
        this.panel.style.display = 'flex';
        this.visible = true;
        if (window.APP && APP.dockManager) APP.dockManager.recalculateLayout();
        log.info('TimelinePanel shown');
    }

    /**
     * Hide the panel
     */
    hide() {
        this.panel.style.display = 'none';
        this.visible = false;

        // Pause if playing
        if (this.isPlaying) {
            this.togglePlay();
        }

        if (window.APP && APP.dockManager) APP.dockManager.recalculateLayout();
        log.info('TimelinePanel hidden');
    }

    /**
     * Toggle panel visibility
     * @returns {boolean} New visibility state
     */
    toggle() {
        if (this.visible) {
            this.hide();
        } else {
            this.show();
        }
        return this.visible;
    }

    /**
     * Check if panel is visible
     * @returns {boolean}
     */
    isVisible() {
        return this.visible;
    }

    /**
     * Dispose of resources
     */
    dispose() {
        if (this.panel && this.panel.parentNode) {
            this.panel.parentNode.removeChild(this.panel);
        }
        log.info('TimelinePanel disposed');
    }
}

export default TimelinePanel;
