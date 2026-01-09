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
            width: options.width || 180,
            height: options.height || 120,
            minWidth: 140,
            minHeight: 80,
            maxWidth: 400,
            maxHeight: 300
        };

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

        // System metrics
        this.cpuLoad = 0;  // Estimated CPU load (0-100%)
        this.cpuLoadHistory = new Array(60).fill(0);
        this.deviceMemory = navigator.deviceMemory || 0;  // Approximate device RAM in GB
        this.vramEstimate = 0;  // Estimated VRAM usage in MB
        this.gpuRenderer = '';  // GPU renderer string
        this.gpuVendor = '';    // GPU vendor string

        // WebGL context reference (set via setWebGLContext)
        this.gl = null;

        // GPU timer query (for accurate GPU time measurement)
        this.gpuTimerExt = null;  // EXT_disjoint_timer_query_webgl2 extension
        this.gpuQueries = [];     // Pool of query objects
        this.gpuQueryPool = [];   // Available queries
        this.pendingQueries = []; // Queries waiting for results
        this.currentGpuQuery = null;  // Currently active query
        this.gpuTime = 0;         // Actual GPU execution time in ms
        this.gpuTimeHistory = new Array(60).fill(0);
        this.gpuUsage = 0;        // GPU usage as percentage of frame budget
        this.gpuUsageHistory = new Array(60).fill(0);
        this.gpuTimerSupported = false;

        // Frame counting
        this.frameCount = 0;
        this.lastFpsUpdate = performance.now();

        // DOM elements
        this.element = null;
        this.canvas = null;
        this.ctx = null;
        this.statsContainer = null;

        // Drag state
        this.isDragging = false;
        this.isResizing = false;
        this.resizeEdge = null;
        this.dragStartX = 0;
        this.dragStartY = 0;
        this.startLeft = 0;
        this.startTop = 0;
        this.startWidth = 0;
        this.startHeight = 0;

        // Mode cycling
        this.modes = ['fps', 'ms', 'potential', 'memory', 'gpu', 'all'];
        this.currentModeIndex = this.modes.indexOf(this.options.mode);

        this._createElement();
        this._setupDragResize();
    }

    _createElement() {
        this.element = document.createElement('div');
        this.element.className = 'prism-perf-monitor';

        // Initial position
        const positions = {
            'top-right': { top: 36, right: 8 },
            'top-left': { top: 36, left: 8 },
            'bottom-right': { bottom: 32, right: 8 },
            'bottom-left': { bottom: 32, left: 8 }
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
            justify-content: space-between;
            align-items: center;
            cursor: move;
            border-bottom: 1px solid #444466;
            flex-shrink: 0;
        `;
        header.innerHTML = `
            <span style="color: #4fc3f7; font-weight: normal; letter-spacing: 0.5px; font-size: 11px;">PERFORMANCE</span>
            <span class="prism-perf-mode" style="color: #888; font-size: 10px; cursor: pointer;">FPS</span>
        `;
        this.element.appendChild(header);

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

        // Resize handles (8 edges/corners)
        this._createResizeHandles();

        // Mode toggle on click
        header.querySelector('.prism-perf-mode').addEventListener('click', (e) => {
            e.stopPropagation();
            this._cycleMode();
        });

        this._updateDisplay();
    }

    _createResizeHandles() {
        const edges = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];
        const cursors = {
            n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize',
            ne: 'nesw-resize', nw: 'nwse-resize', se: 'nwse-resize', sw: 'nesw-resize'
        };

        edges.forEach(edge => {
            const handle = document.createElement('div');
            handle.className = `prism-perf-resize prism-perf-resize-${edge}`;
            handle.dataset.edge = edge;

            let style = `position: absolute; z-index: 10; cursor: ${cursors[edge]};`;

            if (edge === 'n') style += 'top: -3px; left: 6px; right: 6px; height: 6px;';
            else if (edge === 's') style += 'bottom: -3px; left: 6px; right: 6px; height: 6px;';
            else if (edge === 'e') style += 'right: -3px; top: 6px; bottom: 6px; width: 6px;';
            else if (edge === 'w') style += 'left: -3px; top: 6px; bottom: 6px; width: 6px;';
            else if (edge === 'ne') style += 'top: -3px; right: -3px; width: 10px; height: 10px;';
            else if (edge === 'nw') style += 'top: -3px; left: -3px; width: 10px; height: 10px;';
            else if (edge === 'se') style += 'bottom: -3px; right: -3px; width: 10px; height: 10px;';
            else if (edge === 'sw') style += 'bottom: -3px; left: -3px; width: 10px; height: 10px;';

            handle.style.cssText = style;
            this.element.appendChild(handle);
        });
    }

    _setupDragResize() {
        const header = this.element.querySelector('.prism-perf-header');

        // Drag start
        header.addEventListener('mousedown', (e) => {
            if (e.target.classList.contains('prism-perf-mode')) return;
            this.isDragging = true;
            this.dragStartX = e.clientX;
            this.dragStartY = e.clientY;
            const rect = this.element.getBoundingClientRect();
            this.startLeft = rect.left;
            this.startTop = rect.top;
            e.preventDefault();
        });

        // Resize start
        this.element.querySelectorAll('.prism-perf-resize').forEach(handle => {
            handle.addEventListener('mousedown', (e) => {
                this.isResizing = true;
                this.resizeEdge = e.target.dataset.edge;
                this.dragStartX = e.clientX;
                this.dragStartY = e.clientY;
                const rect = this.element.getBoundingClientRect();
                this.startLeft = rect.left;
                this.startTop = rect.top;
                this.startWidth = rect.width;
                this.startHeight = rect.height;
                e.preventDefault();
                e.stopPropagation();
            });
        });

        // Mouse move
        document.addEventListener('mousemove', (e) => {
            if (this.isDragging) {
                const dx = e.clientX - this.dragStartX;
                const dy = e.clientY - this.dragStartY;

                // Clear right/bottom positioning and use left/top
                this.element.style.right = 'auto';
                this.element.style.bottom = 'auto';
                this.element.style.left = `${this.startLeft + dx}px`;
                this.element.style.top = `${this.startTop + dy}px`;
            }

            if (this.isResizing) {
                this._handleResize(e);
            }
        });

        // Mouse up
        document.addEventListener('mouseup', () => {
            this.isDragging = false;
            this.isResizing = false;
            this.resizeEdge = null;
        });
    }

    _handleResize(e) {
        const dx = e.clientX - this.dragStartX;
        const dy = e.clientY - this.dragStartY;
        const edge = this.resizeEdge;

        let newWidth = this.startWidth;
        let newHeight = this.startHeight;
        let newLeft = this.startLeft;
        let newTop = this.startTop;

        // Handle width changes
        if (edge.includes('e')) {
            newWidth = Math.min(this.options.maxWidth, Math.max(this.options.minWidth, this.startWidth + dx));
        }
        if (edge.includes('w')) {
            const maxDx = this.startWidth - this.options.minWidth;
            const actualDx = Math.max(-maxDx, Math.min(this.startWidth - this.options.minWidth, dx));
            newWidth = Math.min(this.options.maxWidth, Math.max(this.options.minWidth, this.startWidth - actualDx));
            newLeft = this.startLeft + (this.startWidth - newWidth);
        }

        // Handle height changes
        if (edge.includes('s')) {
            newHeight = Math.min(this.options.maxHeight, Math.max(this.options.minHeight, this.startHeight + dy));
        }
        if (edge.includes('n')) {
            const maxDy = this.startHeight - this.options.minHeight;
            const actualDy = Math.max(-maxDy, Math.min(this.startHeight - this.options.minHeight, dy));
            newHeight = Math.min(this.options.maxHeight, Math.max(this.options.minHeight, this.startHeight - actualDy));
            newTop = this.startTop + (this.startHeight - newHeight);
        }

        // Apply new dimensions
        this.element.style.right = 'auto';
        this.element.style.bottom = 'auto';
        this.element.style.left = `${newLeft}px`;
        this.element.style.top = `${newTop}px`;
        this.element.style.width = `${newWidth}px`;
        this.element.style.height = `${newHeight}px`;

        // Resize canvas
        this._resizeCanvas();
    }

    _resizeCanvas() {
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
            html += `<div class="prism-perf-stat"><span class="label">Frame</span><span class="value ${msClass}">${this.frameTime.toFixed(1)}ms</span></div>`;
        }

        if (mode === 'potential' || mode === 'all') {
            // Potential FPS based on actual render time (ignoring VSync wait)
            const potClass = this.potentialFps >= 120 ? 'good' : this.potentialFps >= 60 ? 'warn' : 'bad';
            html += `<div class="prism-perf-stat"><span class="label">Potential</span><span class="value ${potClass}">${Math.round(this.potentialFps)} FPS</span></div>`;
            const renderClass = this.renderTime <= 8 ? 'good' : this.renderTime <= 16 ? 'warn' : 'bad';
            html += `<div class="prism-perf-stat"><span class="label">Render</span><span class="value ${renderClass}">${this.renderTime.toFixed(2)}ms</span></div>`;
        }

        if (mode === 'memory' || mode === 'all') {
            const heapMB = (this.jsHeapUsed / 1024 / 1024).toFixed(1);
            const heapPercent = this.jsHeapTotal > 0 ? (this.jsHeapUsed / this.jsHeapTotal * 100) : 0;
            const memClass = heapPercent < 50 ? 'good' : heapPercent < 80 ? 'warn' : 'bad';
            html += `<div class="prism-perf-stat"><span class="label">JS Heap</span><span class="value ${memClass}">${heapMB}MB</span></div>`;

            // Device RAM (if available)
            if (this.deviceMemory > 0) {
                html += `<div class="prism-perf-stat"><span class="label">Device RAM</span><span class="value">${this.deviceMemory}GB</span></div>`;
            }
        }

        if (mode === 'gpu' || mode === 'all') {
            // GPU Usage (from timer queries if supported, else from CPU load estimate)
            if (this.gpuTimerSupported && this.gpuTime > 0) {
                // Actual GPU usage from timer queries
                const gpuClass = this.gpuUsage < 50 ? 'good' : this.gpuUsage < 80 ? 'warn' : 'bad';
                html += `<div class="prism-perf-stat"><span class="label">GPU Usage</span><span class="value ${gpuClass}">${this.gpuUsage.toFixed(1)}%</span></div>`;
                const gpuTimeClass = this.gpuTime <= 8 ? 'good' : this.gpuTime <= 16 ? 'warn' : 'bad';
                html += `<div class="prism-perf-stat"><span class="label">GPU Time</span><span class="value ${gpuTimeClass}">${this.gpuTime.toFixed(2)}ms</span></div>`;
            } else {
                // Fallback: CPU load estimate (based on render time vs frame budget)
                const cpuClass = this.cpuLoad < 50 ? 'good' : this.cpuLoad < 80 ? 'warn' : 'bad';
                html += `<div class="prism-perf-stat"><span class="label">CPU Load*</span><span class="value ${cpuClass}">${this.cpuLoad.toFixed(0)}%</span></div>`;
            }

            // VRAM estimate
            if (this.vramEstimate > 0) {
                const vramClass = this.vramEstimate < 500 ? 'good' : this.vramEstimate < 1000 ? 'warn' : 'bad';
                html += `<div class="prism-perf-stat"><span class="label">VRAM*</span><span class="value ${vramClass}">${this.vramEstimate.toFixed(0)}MB</span></div>`;
            }

            // GPU renderer (shortened)
            if (this.gpuRenderer) {
                const shortRenderer = this.gpuRenderer.length > 20
                    ? this.gpuRenderer.substring(0, 20) + '...'
                    : this.gpuRenderer;
                html += `<div class="prism-perf-stat"><span class="label">GPU</span><span class="value" style="font-size:9px;">${shortRenderer}</span></div>`;
            }
        }

        this.statsContainer.innerHTML = html;

        // Apply inline styles to stats
        this.statsContainer.querySelectorAll('.prism-perf-stat').forEach(stat => {
            stat.style.cssText = 'display: flex; justify-content: space-between; align-items: center;';
            stat.querySelector('.label').style.cssText = 'color: #888; font-size: 10px;';
            const val = stat.querySelector('.value');
            val.style.cssText = 'font-family: monospace; font-size: 12px;';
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
            history = (this.gpuTimerSupported && this.gpuTime > 0) ? this.gpuUsageHistory : this.cpuLoadHistory;
            maxVal = 100; // 0-100%
            targetVal = 50; // Target 50% load
            lineColor = '#00bcd4'; // Cyan for CPU/GPU
            fillColor = 'rgba(0, 188, 212, 0.15)';
        } else {
            history = this.fpsHistory;
            maxVal = 120;
            targetVal = 60;
            lineColor = '#4caf50';
            fillColor = 'rgba(76, 175, 80, 0.15)';
        }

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
    }

    /**
     * Mark the start of actual rendering work (call before renderer.render())
     * This measures only GPU/CPU work time, excluding VSync wait
     */
    beginRender() {
        this.renderStart = performance.now();
    }

    /**
     * Mark the end of actual rendering work (call after renderer.render())
     * This gives us the true render time without VSync blocking
     */
    endRender() {
        if (this.renderStart > 0) {
            this.renderTime = performance.now() - this.renderStart;
            this.renderTimeHistory[this.historyIndex] = this.renderTime;

            // Calculate potential FPS based on render time
            // This is what FPS could be without VSync limiting
            if (this.renderTime > 0) {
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
        this.pendingQueries.push({
            query: this.currentGpuQuery,
            timestamp: performance.now()
        });

        this.currentGpuQuery = null;
    }

    /**
     * Process pending GPU queries and update GPU time/usage metrics
     * Called during end() to retrieve async query results
     * @private
     */
    _processGpuQueries() {
        if (!this.gpuTimerSupported || !this.gl) {
            return;
        }

        // Check for disjoint - if true, all pending results are invalid
        const disjoint = this.gl.getParameter(this.gpuTimerExt.GPU_DISJOINT_EXT);
        if (disjoint) {
            // Return all pending queries to pool and clear
            this.pendingQueries.forEach(pq => {
                this.gpuQueryPool.push(pq.query);
            });
            this.pendingQueries = [];
            return;
        }

        // Process pending queries
        const stillPending = [];
        for (const pq of this.pendingQueries) {
            // Check if result is available
            const available = this.gl.getQueryParameter(
                pq.query,
                this.gl.QUERY_RESULT_AVAILABLE
            );

            if (available) {
                // Get the GPU time in nanoseconds
                const gpuTimeNs = this.gl.getQueryParameter(
                    pq.query,
                    this.gl.QUERY_RESULT
                );

                // Convert nanoseconds to milliseconds
                this.gpuTime = gpuTimeNs / 1000000;
                this.gpuTimeHistory[this.historyIndex] = this.gpuTime;

                // Calculate GPU usage as percentage of frame budget (16.67ms for 60 FPS)
                const targetFrameTime = 1000 / 60;
                this.gpuUsage = Math.min(100, (this.gpuTime / targetFrameTime) * 100);
                this.gpuUsageHistory[this.historyIndex] = this.gpuUsage;

                // Return query to pool for reuse
                this.gpuQueryPool.push(pq.query);
            } else {
                // Query not ready yet, keep it pending (but drop if too old)
                if (performance.now() - pq.timestamp < 500) {
                    stillPending.push(pq);
                } else {
                    // Too old, return to pool
                    this.gpuQueryPool.push(pq.query);
                }
            }
        }

        this.pendingQueries = stillPending;
    }

    end() {
        const now = performance.now();
        this.frameTime = now - this.frameStart;
        this.frameCount++;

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
            const targetFrameTime = 1000 / 60;  // 16.67ms for 60 FPS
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
        setTimeout(() => this._resizeCanvas(), 0);
        log.info('PerformanceMonitor mounted');
    }

    show() {
        this.element.style.display = 'flex';
    }

    hide() {
        this.element.style.display = 'none';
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
     * Set the WebGL context for GPU metrics
     * @param {WebGLRenderingContext|WebGL2RenderingContext} gl - WebGL context
     */
    setWebGLContext(gl) {
        this.gl = gl;

        // Get GPU info via debug extension
        const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
        if (debugInfo) {
            this.gpuVendor = gl.getParameter(debugInfo.UNMASKED_VENDOR_WEBGL) || 'Unknown';
            this.gpuRenderer = gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) || 'Unknown';
        } else {
            this.gpuVendor = gl.getParameter(gl.VENDOR) || 'Unknown';
            this.gpuRenderer = gl.getParameter(gl.RENDERER) || 'Unknown';
        }

        // Initialize GPU timer query extension for accurate GPU timing
        // Try WebGL2 extension first, then WebGL1
        this.gpuTimerExt = gl.getExtension('EXT_disjoint_timer_query_webgl2') ||
                          gl.getExtension('EXT_disjoint_timer_query');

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
            log.warn('GPU timer queries not supported - GPU usage will be estimated from render time');
        }

        log.info('GPU detected:', { vendor: this.gpuVendor, renderer: this.gpuRenderer });
    }

    /**
     * Update VRAM usage estimate
     * Note: This is an approximation based on tracked resources
     * @private
     */
    _updateVRAMEstimate() {
        if (!this.gl) return;

        // Try to get memory info from WebGL extension (WEBGL_memory_info - non-standard)
        const memInfo = this.gl.getExtension('WEBGL_memory_info');
        if (memInfo) {
            // This extension provides actual GPU memory info (mainly on Chrome)
            const totalMemory = this.gl.getParameter(memInfo.GPU_MEMORY_INFO_TOTAL_AVAILABLE_MEMORY_NVX);
            const currentMemory = this.gl.getParameter(memInfo.GPU_MEMORY_INFO_CURRENT_AVAILABLE_VIDMEM_NVX);
            if (totalMemory && currentMemory) {
                this.vramEstimate = (totalMemory - currentMemory) / 1024;  // Convert KB to MB
                return;
            }
        }

        // Fallback: estimate based on canvas size and typical texture allocations
        // This is very rough - actual VRAM usage depends on textures, buffers, etc.
        const canvas = this.gl.canvas;
        if (canvas) {
            // Estimate: canvas buffer (RGBA * 2 for front/back) + depth buffer
            const canvasMemory = canvas.width * canvas.height * 4 * 2;
            const depthBuffer = canvas.width * canvas.height * 4;
            this.vramEstimate = (canvasMemory + depthBuffer) / (1024 * 1024);  // Convert to MB
        }
    }

    /**
     * Manually set VRAM estimate (call from VolumeRenderer after creating textures)
     * @param {number} megabytes - Estimated VRAM usage in MB
     */
    setVRAMEstimate(megabytes) {
        this.vramEstimate = megabytes;
    }

    /**
     * Get GPU information
     * @returns {Object} GPU vendor and renderer info
     */
    getGPUInfo() {
        return {
            vendor: this.gpuVendor,
            renderer: this.gpuRenderer,
            deviceMemory: this.deviceMemory
        };
    }

    dispose() {
        if (this.element && this.element.parentNode) {
            this.element.parentNode.removeChild(this.element);
        }
        this.element = null;
        log.info('PerformanceMonitor disposed');
    }
}

export default PerformanceMonitor;
