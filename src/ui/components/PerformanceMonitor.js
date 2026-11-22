/**
 * @module PerformanceMonitor
 * @description Real-time performance monitoring panel for PRISM
 *
 * Features:
 * - FPS counter with graph
 * - Frame budget (ms) display
 * - Memory usage (JS Heap)
 * - Draggable and resizable from all edges
 * - Switchable display modes (click header)
 *
 * @license MIT
 */

import { createLogger } from '../../utils/Logger.js';

const log = createLogger('PerformanceMonitor');

export class PerformanceMonitor {
    constructor(options = {}) {
        this.options = {
            position: options.position || 'top-right',
            mode: options.mode || 'fps',
            width: options.width || 220,
            height: options.height || 200,
            excludeModes: options.excludeModes || [],
            frameLabel: options.frameLabel || 'Frame',
            renderLabel: options.renderLabel || 'Render',
            gpuUsageLabel: options.gpuUsageLabel || 'GPU Usage',
            showLines: !!options.showLines,
            showVRAM: options.showVRAM !== false,
            showGpuFallback: options.showGpuFallback !== false,
            potentialMode: options.potentialMode || 'legacy',
            gpuUsageTooltip: options.gpuUsageTooltip || '',
        };

        // Dockable panel interface
        this.panelId = 'perf-monitor';
        this.windowTitle = 'Performance Monitor';
        this.dockWidth = 250;
        this.dockHeight = 200;
        this.minWidth = 180;
        this.minHeight = 100;

        // Timing data
        this.frameStart = 0;
        this.frameTime = 0;
        this.fps = 0;
        this.fpsHistory = new Array(60).fill(0);
        this.frameTimeHistory = new Array(60).fill(0);
        this.historyIndex = 0;

        // Render timing (for potential FPS calculation)
        this.renderStart = 0;
        this.renderTime = 0;
        this.renderTimeHistory = new Array(60).fill(0);
        this.potentialFps = 0;
        this.potentialFpsHistory = new Array(60).fill(0);

        // Memory data
        this.jsHeapUsed = 0;
        this.jsHeapTotal = 0;
        this.jsHeapSupported = typeof performance !== 'undefined' && !!performance.memory;

        // System metrics
        this.cpuLoad = 0; // Estimated CPU load (0-100%)
        this.cpuLoadHistory = new Array(60).fill(0);
        this.vramEstimate = 0; // Tracked VRAM usage in MB
        this._vramTracked = new Map(); // id → bytes (manual GPU allocation tracking)
        this.gpuRenderer = ''; // GPU renderer string
        this.gpuVendor = ''; // GPU vendor string

        // Three.js renderer reference (for renderer.info stats)
        this.threeRenderer = null;

        // WebGL context reference (set via setWebGLContext)
        this.gl = null;

        // GPU timer query (for accurate GPU time measurement)
        this.gpuTimerExt = null; // EXT_disjoint_timer_query_webgl2 extension
        this.gpuQueries = []; // Pool of query objects
        this.gpuQueryPool = []; // Available queries
        this.pendingQueries = []; // Queries waiting for results
        this.currentGpuQuery = null; // Currently active query
        this.gpuTime = 0; // Actual GPU execution time in ms
        this.gpuTimeHistory = new Array(60).fill(0);
        this.gpuUsage = 0; // GPU usage as percentage of frame budget
        this.gpuUsageHistory = new Array(60).fill(0);
        this.gpuTimerSupported = false;

        // Potential FPS estimate state (estimate mode only)
        this._epoch = 0;             // incremented on reset — rejects stale queries
        this._potentialValid = false; // true once a valid paired sample arrives
        this._lastValidTime = 0;     // issuing-frame timestamp of last accepted estimate
        this._currentFramePQ = null;  // pending-query ref for cpuWork stamping

        // Frame counting
        this.frameCount = 0;
        this.lastFpsUpdate = performance.now();

        // DOM elements
        this.element = null;
        this.canvas = null;
        this.ctx = null;
        this.statsContainer = null;

        // Pending setTimeout handles (cancelled on dispose)
        this._mountTimer = 0;
        this._resizeTimer = 0;

        // Mode cycling (excludeModes removes entries from cycling and 'all' display)
        this.modes = ['fps', 'ms', 'potential', 'memory', 'gpu', 'all']
            .filter(m => !this.options.excludeModes.includes(m));
        this.currentModeIndex = Math.max(0, this.modes.indexOf(this.options.mode));

        this._createElement();
    }

    _createElement() {
        this.element = document.createElement('div');
        this.element.className = 'prism-perf-monitor';

        // Initial position
        const positions = {
            'top-right': { top: 36, right: 8 },
            'top-left': { top: 36, left: 8 },
            'bottom-right': { bottom: 32, right: 8 },
            'bottom-left': { bottom: 32, left: 8 },
        };
        const pos = positions[this.options.position];

        this.element.style.cssText = `
            position: fixed;
            ${pos.top !== undefined ? `top: ${pos.top}px;` : ''}
            ${pos.bottom !== undefined ? `bottom: ${pos.bottom}px;` : ''}
            ${pos.left !== undefined ? `left: ${pos.left}px;` : ''}
            ${pos.right !== undefined ? `right: ${pos.right}px;` : ''}
            width: ${this.options.width}px;
            height: ${this.options.height}px;
            z-index: 9999;
            font-family: 'Play', monospace;
            font-size: 11px;
            user-select: none;
            background: rgba(15, 15, 25, 0.95);
            border: 1px solid #444466;
            border-radius: 6px;
            overflow: hidden;
            box-shadow: 0 4px 16px rgba(0, 0, 0, 0.5);
            display: flex;
            flex-direction: column;
        `;

        // Header (draggable)
        const header = document.createElement('div');
        header.className = 'prism-perf-header';
        header.style.cssText = `
            background: linear-gradient(180deg, rgba(60, 60, 80, 0.9) 0%, rgba(40, 40, 60, 0.9) 100%);
            padding: 6px 10px;
            display: flex;
            align-items: center;
            gap: 8px;
            cursor: move;
            border-bottom: 1px solid #444466;
            flex-shrink: 0;
        `;
        header.innerHTML = `
            <span style="color: #4fc3f7; font-weight: normal; letter-spacing: 0.5px; font-size: 11px;">PERFORMANCE</span>
            <span class="prism-perf-mode" style="color: #888; font-size: 10px; cursor: pointer;">${this.options.mode.toUpperCase()}</span>
            <button class="outliner-close-btn" title="Close" style="background:none;border:none;color:#888;cursor:pointer;font-size:16px;padding:0 2px;line-height:1;">&times;</button>
        `;
        this.element.appendChild(header);
        this.headerElement = header;

        // Graph canvas (flexible)
        this.canvas = document.createElement('canvas');
        this.canvas.style.cssText = `
            display: block;
            width: 100%;
            flex: 1;
            min-height: 30px;
        `;
        this.ctx = this.canvas.getContext('2d');
        this.element.appendChild(this.canvas);

        // Stats container
        this.statsContainer = document.createElement('div');
        this.statsContainer.className = 'prism-perf-stats';
        this.statsContainer.style.cssText = `
            padding: 6px 10px;
            display: grid;
            grid-template-columns: 1fr 1fr;
            gap: 2px 10px;
            border-top: 1px solid #333355;
            background: rgba(20, 20, 35, 0.5);
            flex-shrink: 0;
        `;
        this.element.appendChild(this.statsContainer);

        // Mode toggle on click
        header.querySelector('.prism-perf-mode').addEventListener('click', (e) => {
            e.stopPropagation();
            this._cycleMode();
        });

        // Close button
        header.querySelector('.outliner-close-btn').addEventListener('click', (e) => {
            e.stopPropagation();
            this.hide();
        });

        // Dockable panel references
        this.panelElement = this.element;

        // Resize canvas on dock state changes (cancel previous to stay bounded)
        this.onDockStateChanged = () => {
            clearTimeout(this._resizeTimer);
            this._resizeTimer = setTimeout(() => this._resizeCanvas(), 50);
        };

        this._updateDisplay();
    }

    _resizeCanvas() {
        if (!this.element || this.element.style.display === 'none') return;
        const rect = this.canvas.getBoundingClientRect();
        this.canvas.width = rect.width * window.devicePixelRatio;
        this.canvas.height = rect.height * window.devicePixelRatio;
        this.ctx.scale(window.devicePixelRatio, window.devicePixelRatio);
        this._drawGraph();
    }

    _cycleMode() {
        this.currentModeIndex = (this.currentModeIndex + 1) % this.modes.length;
        this.options.mode = this.modes[this.currentModeIndex];
        this._updateDisplay();

        const modeLabel = this.element.querySelector('.prism-perf-mode');
        if (modeLabel) {
            modeLabel.textContent = this.options.mode.toUpperCase();
        }
    }

    _updateDisplay() {
        const mode = this.options.mode;
        let html = '';

        if (mode === 'fps' || mode === 'all') {
            const fpsClass = this.fps >= 55 ? 'good' : this.fps >= 30 ? 'warn' : 'bad';
            html += `<div class="prism-perf-stat"><span class="label">FPS</span><span class="value ${fpsClass}">${Math.round(this.fps)}</span></div>`;
        }

        if (mode === 'ms' || mode === 'all') {
            const msClass = this.frameTime <= 16.67 ? 'good' : this.frameTime <= 33 ? 'warn' : 'bad';
            html += `<div class="prism-perf-stat"><span class="label">${this.options.frameLabel}</span><span class="value ${msClass}">${this.frameTime.toFixed(1)}ms</span></div>`;
            // Show CPU submission time in ms mode when potential mode is excluded
            if (this.options.excludeModes.includes('potential')) {
                const renderClass = this.renderTime <= 8 ? 'good' : this.renderTime <= 16 ? 'warn' : 'bad';
                html += `<div class="prism-perf-stat"><span class="label">${this.options.renderLabel}</span><span class="value ${renderClass}">${this.renderTime.toFixed(2)}ms</span></div>`;
            }
        }

        if ((mode === 'potential' || mode === 'all') && !this.options.excludeModes.includes('potential')) {
            if (this.options.potentialMode === 'estimate') {
                const tip = '1000 / max(CPU work, GPU time) from the same issuing frame. CPU work already includes submission. Values may differ from the current CPU/GPU rows, which show the latest sample independently.';
                if (this._potentialValid && this.potentialFps > 0 && isFinite(this.potentialFps)) {
                    const potClass = this.potentialFps >= 120 ? 'good' : this.potentialFps >= 60 ? 'warn' : 'bad';
                    html += `<div class="prism-perf-stat prism-perf-gpu-row"><span class="label" title="${tip}">Potential FPS (est.)</span><span class="value ${potClass}">${Math.round(this.potentialFps)}</span></div>`;
                } else {
                    html += `<div class="prism-perf-stat prism-perf-gpu-row"><span class="label" title="${tip}">Potential FPS (est.)</span><span class="value" style="color:#666;">N/A</span></div>`;
                }
            } else {
                const potClass = this.potentialFps >= 120 ? 'good' : this.potentialFps >= 60 ? 'warn' : 'bad';
                html += `<div class="prism-perf-stat"><span class="label">Potential</span><span class="value ${potClass}">${Math.round(this.potentialFps)} FPS</span></div>`;
            }
            const renderClass = this.renderTime <= 8 ? 'good' : this.renderTime <= 16 ? 'warn' : 'bad';
            html += `<div class="prism-perf-stat"><span class="label">${this.options.renderLabel}</span><span class="value ${renderClass}">${this.renderTime.toFixed(2)}ms</span></div>`;
        }

        if (mode === 'memory' || mode === 'all') {
            if (this.jsHeapSupported) {
                const heapMB = (this.jsHeapUsed / 1024 / 1024).toFixed(1);
                const heapPercent = this.jsHeapTotal > 0 ? (this.jsHeapUsed / this.jsHeapTotal) * 100 : 0;
                const memClass = heapPercent < 50 ? 'good' : heapPercent < 80 ? 'warn' : 'bad';
                html += `<div class="prism-perf-stat"><span class="label">JS Heap</span><span class="value ${memClass}">${heapMB}MB</span></div>`;
            } else {
                html += `<div class="prism-perf-stat"><span class="label">JS Heap</span><span class="value" style="color:#666;">N/A</span></div>`;
            }
        }

        if (mode === 'gpu' || mode === 'all') {
            // GPU Usage (from timer queries if supported, else from CPU load estimate)
            if (this.gpuTimerSupported && this.gpuTime > 0) {
                // Actual GPU usage from timer queries
                const gpuClass = this.gpuUsage < 50 ? 'good' : this.gpuUsage < 80 ? 'warn' : 'bad';
                const gpuTip = this.options.gpuUsageTooltip ? ` title="${this.options.gpuUsageTooltip}"` : '';
                html += `<div class="prism-perf-stat"><span class="label"${gpuTip}>${this.options.gpuUsageLabel}</span><span class="value ${gpuClass}">${this.gpuUsage.toFixed(1)}%</span></div>`;
                const gpuTimeClass = this.gpuTime <= 8 ? 'good' : this.gpuTime <= 16 ? 'warn' : 'bad';
                html += `<div class="prism-perf-stat"><span class="label">GPU Time</span><span class="value ${gpuTimeClass}">${this.gpuTime.toFixed(2)}ms</span></div>`;
            } else if (this.options.showGpuFallback) {
                // Fallback: CPU load estimate (based on render time vs frame budget)
                const cpuClass = this.cpuLoad < 50 ? 'good' : this.cpuLoad < 80 ? 'warn' : 'bad';
                html += `<div class="prism-perf-stat"><span class="label">CPU Load*</span><span class="value ${cpuClass}">${this.cpuLoad.toFixed(0)}%</span></div>`;
            } else {
                html += `<div class="prism-perf-stat"><span class="label">GPU</span><span class="value" style="color:#666;">N/A</span></div>`;
            }

            // VRAM (tracked allocations — N/A when tracking not wired)
            if (this.options.showVRAM) {
                const vramClass = this.vramEstimate < 500 ? 'good' : this.vramEstimate < 1000 ? 'warn' : 'bad';
                html += `<div class="prism-perf-stat"><span class="label">VRAM</span><span class="value ${vramClass}">${this.vramEstimate.toFixed(0)}MB</span></div>`;
            } else {
                html += `<div class="prism-perf-stat"><span class="label">VRAM</span><span class="value" style="color:#666;">N/A</span></div>`;
            }

            // Three.js renderer stats
            if (this.threeRenderer) {
                const info = this.threeRenderer.info;
                html += `<div class="prism-perf-stat"><span class="label">Draw Calls</span><span class="value">${info.render.calls}</span></div>`;
                html += `<div class="prism-perf-stat"><span class="label">Triangles</span><span class="value">${(info.render.triangles / 1000).toFixed(0)}K</span></div>`;
                if (this.options.showLines && info.render.lines > 0) {
                    html += `<div class="prism-perf-stat"><span class="label">Lines</span><span class="value">${(info.render.lines / 1000).toFixed(0)}K</span></div>`;
                }
                html += `<div class="prism-perf-stat"><span class="label">Textures</span><span class="value">${info.memory.textures}</span></div>`;
                html += `<div class="prism-perf-stat"><span class="label">Geometries</span><span class="value">${info.memory.geometries}</span></div>`;
            }

            // GPU renderer (full text, spans both columns)
            if (this.gpuRenderer) {
                html += `<div class="prism-perf-stat prism-perf-gpu-row"><span class="label">GPU</span><span class="value" style="font-size:9px; word-break:break-word;">${this.gpuRenderer}</span></div>`;
            }
        }

        this.statsContainer.innerHTML = html;

        // Apply inline styles to stats
        this.statsContainer.querySelectorAll('.prism-perf-stat').forEach((stat) => {
            stat.style.cssText = 'display: flex; justify-content: space-between; align-items: center;';
            if (stat.classList.contains('prism-perf-gpu-row')) {
                stat.style.gridColumn = 'span 2';
            }
            stat.querySelector('.label').style.cssText = 'color: #888; font-size: 10px; flex-shrink: 0;';
            const val = stat.querySelector('.value');
            val.style.cssText = 'font-family: Play, sans-serif; font-size: 12px;';
            if (val.classList.contains('good')) val.style.color = '#4caf50';
            else if (val.classList.contains('warn')) val.style.color = '#ff9800';
            else if (val.classList.contains('bad')) val.style.color = '#f44336';
            else val.style.color = '#e0e0e0';
        });
    }

    _drawGraph() {
        const ctx = this.ctx;
        const rect = this.canvas.getBoundingClientRect();
        const w = rect.width;
        const h = rect.height;

        if (w <= 0 || h <= 0) return;

        // Clear
        ctx.clearRect(0, 0, w, h);
        ctx.fillStyle = 'rgba(15, 15, 25, 0.3)';
        ctx.fillRect(0, 0, w, h);

        // Determine graph parameters based on mode
        let history, maxVal, targetVal, lineColor, fillColor;
        const mode = this.options.mode;

        if (mode === 'ms') {
            history = this.frameTimeHistory;
            maxVal = 50;
            targetVal = 16.67;
            lineColor = '#ff9800';
            fillColor = 'rgba(255, 152, 0, 0.15)';
        } else if (mode === 'potential') {
            history = this.potentialFpsHistory;
            maxVal = 500; // High ceiling for potential FPS
            targetVal = 144; // Target for high refresh displays
            lineColor = '#e040fb'; // Purple for potential
            fillColor = 'rgba(224, 64, 251, 0.15)';
        } else if (mode === 'gpu') {
            // Use GPU usage history if timer queries are supported, else CPU load
            if (this.gpuTimerSupported && this.gpuTime > 0) {
                history = this.gpuUsageHistory;
            } else if (this.options.showGpuFallback) {
                history = this.cpuLoadHistory;
            }
            // When showGpuFallback is false and no GPU timer, history stays
            // undefined and the graph is skipped (no misleading CPU curve).
            if (history) {
                maxVal = 100; // 0-100%
                targetVal = 50; // Target 50% load
                lineColor = '#00bcd4'; // Cyan for CPU/GPU
                fillColor = 'rgba(0, 188, 212, 0.15)';
            }
        } else {
            history = this.fpsHistory;
            maxVal = 120;
            targetVal = 60;
            lineColor = '#4caf50';
            fillColor = 'rgba(76, 175, 80, 0.15)';
        }

        // Skip graph when no history is available (e.g. GPU mode with
        // timer unsupported and fallback suppressed)
        if (!history) return;

        // Draw target line
        ctx.strokeStyle = 'rgba(79, 195, 247, 0.3)';
        ctx.setLineDash([2, 2]);
        ctx.beginPath();
        const targetY = h - (targetVal / maxVal) * h;
        ctx.moveTo(0, targetY);
        ctx.lineTo(w, targetY);
        ctx.stroke();
        ctx.setLineDash([]);

        // Draw graph line
        ctx.beginPath();
        ctx.strokeStyle = lineColor;
        ctx.lineWidth = 1.5;

        for (let i = 0; i < history.length; i++) {
            const idx = (this.historyIndex + i + 1) % history.length;
            const val = Math.min(history[idx], maxVal);
            const x = (i / (history.length - 1)) * w;
            const y = h - (val / maxVal) * h;

            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
        }
        ctx.stroke();

        // Fill under curve
        ctx.lineTo(w, h);
        ctx.lineTo(0, h);
        ctx.closePath();
        ctx.fillStyle = fillColor;
        ctx.fill();
    }

    begin() {
        this.frameStart = performance.now();
        this._currentFramePQ = null;
    }

    /**
     * Mark the start of CPU render submission (call before renderer.render()).
     * Measures CPU time spent issuing draw calls.  Driver-level blocking
     * (buffer flushes, state validation) is included.  Does not measure
     * GPU execution, which runs asynchronously on the GPU timeline and
     * is sampled separately via timer queries when supported.
     */
    beginRender() {
        this.renderStart = performance.now();
    }

    /**
     * Mark the end of CPU render submission (call after renderer.render()).
     * The resulting renderTime is CPU-side submission cost.  GPU uploads,
     * buffer creation, and other GPU work outside the beginRender/endRender
     * bracket are not captured by this measurement or by the GPU timer
     * query (which scopes only the render call).
     */
    endRender() {
        if (this.renderStart > 0) {
            this.renderTime = performance.now() - this.renderStart;
            this.renderTimeHistory[this.historyIndex] = this.renderTime;

            // Legacy: potential FPS from CPU render time alone
            // Estimate mode computes potential in _processGpuQueries instead
            if (this.options.potentialMode !== 'estimate' && this.renderTime > 0) {
                this.potentialFps = 1000 / this.renderTime;
                this.potentialFpsHistory[this.historyIndex] = this.potentialFps;
            }
        }
    }

    /**
     * Start GPU timer query (call before renderer.render())
     * Uses EXT_disjoint_timer_query_webgl2 for accurate GPU timing
     */
    beginGpuTimer() {
        if (!this.gpuTimerSupported || !this.gl || this.gpuQueryPool.length === 0) {
            return;
        }

        // Get a query from the pool
        const query = this.gpuQueryPool.pop();
        if (!query) return;

        // Check for disjoint before starting
        const disjoint = this.gl.getParameter(this.gpuTimerExt.GPU_DISJOINT_EXT);
        if (disjoint) {
            // GPU timing was disrupted, return query to pool and skip
            this.gpuQueryPool.push(query);
            return;
        }

        // Begin the query
        this.gl.beginQuery(this.gpuTimerExt.TIME_ELAPSED_EXT, query);
        this.currentGpuQuery = query;
    }

    /**
     * End GPU timer query (call after renderer.render())
     * Results are async and will be processed in _processGpuQueries()
     */
    endGpuTimer() {
        if (!this.gpuTimerSupported || !this.gl || !this.currentGpuQuery) {
            return;
        }

        // End the current query
        this.gl.endQuery(this.gpuTimerExt.TIME_ELAPSED_EXT);

        // Add to pending queries for later result retrieval
        const pq = {
            query: this.currentGpuQuery,
            timestamp: performance.now(),
            cpuWork: 0,       // stamped by end() with actual frameTime
            epoch: this._epoch,
        };
        this.pendingQueries.push(pq);
        this._currentFramePQ = pq;

        this.currentGpuQuery = null;
    }

    /**
     * Clear estimate and GPU display values.  Called on disjoint, stale
     * expiry, invalid samples, unsupported timer, and epoch transitions.
     * @private
     */
    _invalidateEstimate() {
        this._potentialValid = false;
        this.potentialFps = 0;
        this.gpuTime = 0;
        this.gpuUsage = 0;
    }

    /**
     * Reset all sampling state for a clean transition (show, hide, mode
     * change, surface switch).  Increments the epoch so in-flight queries
     * from the previous session are rejected.
     */
    resetSampling() {
        this._epoch++;
        this._invalidateEstimate();
        this._lastValidTime = 0;
        this._currentFramePQ = null;
        // End and recycle any active query so it cannot be re-tagged
        // with the new epoch by a subsequent endGpuTimer call
        if (this.currentGpuQuery && this.gl && this.gpuTimerSupported) {
            try { this.gl.endQuery(this.gpuTimerExt.TIME_ELAPSED_EXT); } catch (_) { /* context lost */ }
            this.gpuQueryPool.push(this.currentGpuQuery);
            this.currentGpuQuery = null;
        }
        this.potentialFpsHistory.fill(0);
        this.gpuTimeHistory.fill(0);
        this.gpuUsageHistory.fill(0);
        for (const pq of this.pendingQueries) this.gpuQueryPool.push(pq.query);
        this.pendingQueries = [];
        this.frameCount = 0;
        this.lastFpsUpdate = performance.now();
        // Immediate DOM refresh when visible so N/A shows without
        // waiting for the next 100ms tick; skip when hidden.
        if (this.element && this.element.style.display !== 'none') {
            this._updateDisplay();
        }
    }

    /**
     * Process pending GPU queries and update GPU time/usage metrics.
     * Called during end() to retrieve async query results.
     *
     * In estimate mode, pairs each GPU result with the CPU work (frameTime)
     * from its issuing frame to compute:
     *   Potential FPS (est.) = 1000 / max(cpuWork, gpuTime)
     *
     * This assumes ideal CPU/GPU pipeline overlap — the bottleneck is
     * whichever stage takes longer.  Omits work outside the measured
     * frame boundaries and future display/scheduling overhead.  CPU
     * work and submit are wall-clock durations that include any driver
     * stalls or descheduling within the interval.  GPU timer scopes
     * renderer.render(); texture uploads, buffer creation, and other
     * GPU work outside that bracket are not captured.
     * @private
     */
    _processGpuQueries() {
        const isEstimate = this.options.potentialMode === 'estimate';
        const now = performance.now();

        if (!this.gpuTimerSupported || !this.gl) {
            if (isEstimate && this._potentialValid) this._invalidateEstimate();
            return;
        }

        // Disjoint — all pending results are invalid
        const disjoint = this.gl.getParameter(this.gpuTimerExt.GPU_DISJOINT_EXT);
        if (disjoint) {
            for (const pq of this.pendingQueries) this.gpuQueryPool.push(pq.query);
            this.pendingQueries = [];
            if (isEstimate) this._invalidateEstimate();
            return;
        }

        // Expire displayed estimate if last valid sample is >500ms old
        if (isEstimate && this._potentialValid && now - this._lastValidTime > 500) {
            this._invalidateEstimate();
        }

        const stillPending = [];
        for (const pq of this.pendingQueries) {
            // Age check BEFORE accepting — reject stale queries early
            if (now - pq.timestamp >= 500) {
                this.gpuQueryPool.push(pq.query);
                continue;
            }

            // Epoch mismatch — query from a previous mode/session
            if (isEstimate && pq.epoch !== this._epoch) {
                this.gpuQueryPool.push(pq.query);
                continue;
            }

            const available = this.gl.getQueryParameter(pq.query, this.gl.QUERY_RESULT_AVAILABLE);
            if (!available) {
                stillPending.push(pq);
                continue;
            }

            const gpuTimeNs = this.gl.getQueryParameter(pq.query, this.gl.QUERY_RESULT);
            const gpuTimeMs = gpuTimeNs / 1000000;
            this.gpuQueryPool.push(pq.query);

            // Reject nonpositive / nonfinite GPU results
            if (!(gpuTimeMs > 0) || !isFinite(gpuTimeMs)) {
                if (isEstimate) this._invalidateEstimate();
                continue;
            }

            // Accept GPU time for display (both modes)
            this.gpuTime = gpuTimeMs;
            this.gpuTimeHistory[this.historyIndex] = this.gpuTime;

            const targetFrameTime = 1000 / 60;
            this.gpuUsage = Math.min(100, (this.gpuTime / targetFrameTime) * 100);
            this.gpuUsageHistory[this.historyIndex] = this.gpuUsage;

            // Estimate mode: pair GPU result with issuing frame's CPU work
            if (isEstimate) {
                const cpu = pq.cpuWork;
                if (!(cpu > 0) || !isFinite(cpu)) {
                    this._invalidateEstimate();
                    continue;
                }
                const bottleneck = Math.max(cpu, gpuTimeMs);
                const estimate = 1000 / bottleneck;
                if (!(estimate > 0) || !isFinite(estimate)) {
                    this._invalidateEstimate();
                    continue;
                }
                this.potentialFps = estimate;
                this.potentialFpsHistory[this.historyIndex] = this.potentialFps;
                this._potentialValid = true;
                this._lastValidTime = pq.timestamp; // issuing frame, not retrieval
            }
        }

        this.pendingQueries = stillPending;
    }

    end() {
        const now = performance.now();
        this.frameTime = now - this.frameStart;
        this.frameCount++;

        // Stamp actual begin-to-end CPU work on this frame's pending query
        if (this._currentFramePQ) {
            this._currentFramePQ.cpuWork = this.frameTime;
            this._currentFramePQ = null;
        }

        this.frameTimeHistory[this.historyIndex] = this.frameTime;

        // Update stats every 100ms
        if (now - this.lastFpsUpdate >= 100) {
            const elapsed = now - this.lastFpsUpdate;
            this.fps = (this.frameCount * 1000) / elapsed;
            this.fpsHistory[this.historyIndex] = this.fps;
            this.frameCount = 0;
            this.lastFpsUpdate = now;

            if (performance.memory) {
                this.jsHeapUsed = performance.memory.usedJSHeapSize;
                this.jsHeapTotal = performance.memory.jsHeapSizeLimit;
            }

            // Calculate CPU load estimate based on render time vs target frame time
            // If rendering takes 8ms of a 16.67ms frame budget, CPU load ≈ 48%
            const targetFrameTime = 1000 / 60; // 16.67ms for 60 FPS
            this.cpuLoad = Math.min(100, (this.renderTime / targetFrameTime) * 100);
            this.cpuLoadHistory[this.historyIndex] = this.cpuLoad;

            // Update VRAM estimate if WebGL context is available
            if (this.gl) {
                this._updateVRAMEstimate();
            }

            // Process GPU timer queries and update GPU usage
            this._processGpuQueries();

            this._updateDisplay();
            this._resizeCanvas();
        }

        this.historyIndex = (this.historyIndex + 1) % 60;
    }

    mount(container) {
        container.appendChild(this.element);
        this._mountTimer = setTimeout(() => this._resizeCanvas(), 0);
        log.info('PerformanceMonitor mounted');
    }

    show() {
        this.element.style.display = 'flex';
        if (this.options.potentialMode === 'estimate') this.resetSampling();
    }

    hide() {
        // Undock first so DockManager reclaims the space
        if (this._dockMixin && this._dockMixin.dockState !== 'floating') {
            this._dockManager?.undockPanel(this);
        }
        this.element.style.display = 'none';
        if (this.options.potentialMode === 'estimate') this.resetSampling();
    }

    toggle() {
        if (this.element.style.display === 'none') {
            this.show();
        } else {
            this.hide();
        }
    }

    isVisible() {
        return this.element.style.display !== 'none';
    }

    setMode(mode) {
        const idx = this.modes.indexOf(mode);
        if (idx >= 0) {
            this.currentModeIndex = idx;
            this.options.mode = mode;
            this._updateDisplay();
            const modeLabel = this.element.querySelector('.prism-perf-mode');
            if (modeLabel) modeLabel.textContent = mode.toUpperCase();
        }
    }

    /**
     * Set the WebGL context for GPU metrics.
     * @param {WebGLRenderingContext|WebGL2RenderingContext} gl
     * @param {THREE.WebGLRenderer} [threeRenderer] — optional Three.js renderer for info stats
     */
    setWebGLContext(gl, threeRenderer) {
        this.gl = gl;
        if (threeRenderer) this.threeRenderer = threeRenderer;

        // Get GPU info: Firefox names it in RENDERER (its debug extension is deprecated there), others via the extension
        const debugInfo =
            gl.getParameter(gl.RENDERER) === 'WebKit WebGL' && gl.getExtension('WEBGL_debug_renderer_info');
        if (debugInfo) {
            this.gpuVendor = gl.getParameter(debugInfo.UNMASKED_VENDOR_WEBGL) || 'Unknown';
            this.gpuRenderer = gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) || 'Unknown';
        } else {
            this.gpuVendor = gl.getParameter(gl.VENDOR) || 'Unknown';
            this.gpuRenderer = gl.getParameter(gl.RENDERER) || 'Unknown';
        }

        // A context loss takes the timer's extension and queries with it: dropped then, asked for again once it is
        // restored (Kaveh 2026-11-22, "Fix the four new issues": kept, they drew a warning every frame for good)
        const canvas = gl.canvas;
        if (canvas?.addEventListener && canvas !== this._canvas) {
            this._unlistenContext?.();
            const lost = () => this._dropGpuTimer();
            const restored = () => {
                if (this.gl) this._initGpuTimer(this.gl);
            };
            canvas.addEventListener('webglcontextlost', lost);
            canvas.addEventListener('webglcontextrestored', restored);
            this._canvas = canvas;
            this._unlistenContext = () => {
                canvas.removeEventListener('webglcontextlost', lost);
                canvas.removeEventListener('webglcontextrestored', restored);
                this._canvas = null;
            };
        }
        this._initGpuTimer(gl);

        log.info('GPU detected:', { vendor: this.gpuVendor, renderer: this.gpuRenderer });
    }

    /**
     * The GPU timer: its extension and a pool of queries (several, for results that come frames later)
     * @param {WebGLRenderingContext|WebGL2RenderingContext} gl
     * @private
     */
    _initGpuTimer(gl) {
        this._dropGpuTimer();
        // Try WebGL2 extension first, then WebGL1
        this.gpuTimerExt =
            gl.getExtension('EXT_disjoint_timer_query_webgl2') || gl.getExtension('EXT_disjoint_timer_query');

        if (this.gpuTimerExt) {
            this.gpuTimerSupported = true;
            // Pre-allocate query pool (need multiple for async results)
            for (let i = 0; i < 5; i++) {
                const query = gl.createQuery();
                if (query) {
                    this.gpuQueryPool.push(query);
                    this.gpuQueries.push(query);
                }
            }
            log.info('GPU timer queries enabled:', { queryPoolSize: this.gpuQueryPool.length });
        } else {
            this.gpuTimerSupported = false;
            // Not a fault: Firefox, for one, doesn't offer them
            log.info('GPU timer queries not supported - GPU usage will be estimated from render time');
        }
    }

    /**
     * No GPU timer: its extension and queries forgotten, none ended nor deleted (after a context loss they belong to
     * no context), the GPU figures cleared until a new one measures
     * @private
     */
    _dropGpuTimer() {
        this.gpuTimerSupported = false;
        this.gpuTimerExt = null;
        this.gpuQueries = [];
        this.gpuQueryPool = [];
        this.pendingQueries = [];
        this.currentGpuQuery = null;
        this._currentFramePQ = null;
        this._invalidateEstimate();
    }

    /**
     * Update VRAM usage from tracked allocations + canvas buffers.
     * If a vramCallback is set, calls it first to refresh tracked allocations.
     * @private
     */
    _updateVRAMEstimate() {
        // Let the host app refresh tracked allocations
        if (this._vramCallback) this._vramCallback();

        let totalBytes = 0;

        // Canvas buffers (front + back RGBA + depth)
        if (this.gl) {
            const canvas = this.gl.canvas;
            if (canvas) {
                totalBytes += canvas.width * canvas.height * 4 * 2; // front + back
                totalBytes += canvas.width * canvas.height * 4; // depth/stencil
            }
        }

        // Sum all tracked GPU allocations
        for (const bytes of this._vramTracked.values()) {
            totalBytes += bytes;
        }

        this.vramEstimate = totalBytes / (1024 * 1024);
    }

    /**
     * Report a GPU allocation for VRAM tracking.
     * Call when creating textures, geometry buffers, etc.
     * @param {string} id — unique identifier (e.g. 'dem-atlas', 'volume-planar')
     * @param {number} bytes — size in bytes (0 to clear)
     */
    reportVRAM(id, bytes) {
        if (bytes <= 0) {
            this._vramTracked.delete(id);
        } else {
            this._vramTracked.set(id, bytes);
        }
    }

    /**
     * Clear a tracked VRAM allocation.
     * @param {string} id
     */
    clearVRAM(id) {
        this._vramTracked.delete(id);
    }

    /**
     * Get GPU information
     * @returns {Object} GPU vendor and renderer info
     */
    getGPUInfo() {
        return {
            vendor: this.gpuVendor,
            renderer: this.gpuRenderer,
        };
    }

    dispose() {
        // Cancel pending timers
        clearTimeout(this._mountTimer);
        clearTimeout(this._resizeTimer);
        this._unlistenContext?.();

        // Release GPU query objects
        if (this.gl && this.gpuTimerSupported) {
            if (this.currentGpuQuery) {
                try { this.gl.endQuery(this.gpuTimerExt.TIME_ELAPSED_EXT); } catch (e) { /* context lost */ }
                this.currentGpuQuery = null;
            }
            for (const q of this.gpuQueries) {
                try { this.gl.deleteQuery(q); } catch (e) { /* context lost */ }
            }
            this.gpuQueries = [];
            this.gpuQueryPool = [];
            this.pendingQueries = [];
        }
        this.gl = null;
        this.threeRenderer = null;

        if (this.element && this.element.parentNode) {
            this.element.parentNode.removeChild(this.element);
        }
        this.element = null;
        log.info('PerformanceMonitor disposed');
    }
}

export default PerformanceMonitor;
