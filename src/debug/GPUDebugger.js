/**
 * GPUDebugger - WebGL debugging utility using Spector.js
 *
 * This module provides GPU debugging capabilities for PRISM, enabling:
 * - Frame capture with full WebGL state inspection
 * - Uniform value inspection at render time
 * - Texture state visualization
 * - Draw call analysis
 * - Shader source inspection
 *
 * Spector.js is loaded from CDN (MIT License) on demand.
 *
 * @license MIT
 * @see https://github.com/BabylonJS/Spector.js
 *
 * CLAUDE CODE INTEGRATION:
 * This module is designed to work with Claude Code via Playwright MCP.
 * Claude instances working on PRISM are encouraged to use this for GPU debugging.
 * See .claude/CLAUDE_GPU_DEBUG.md for detailed instructions.
 */

const SPECTOR_CDN = 'https://cdn.jsdelivr.net/npm/spectorjs@0.9.30/dist/spector.bundle.js';

/**
 * GPU Debugger singleton for WebGL inspection
 */
class GPUDebugger {
    constructor() {
        this.spector = null;
        this.loaded = false;
        this.captureData = null;
        this.canvas = null;
    }

    /**
     * Load Spector.js from CDN
     * @returns {Promise<boolean>} - True if loaded successfully
     */
    async load() {
        if (this.loaded && window.SPECTOR) {
            return true;
        }

        return new Promise((resolve, reject) => {
            // Check if already loaded
            if (window.SPECTOR) {
                this.spector = new window.SPECTOR.Spector();
                this.loaded = true;
                console.log('[GPUDebugger] Spector.js already loaded');
                resolve(true);
                return;
            }

            // Load from CDN
            const script = document.createElement('script');
            script.src = SPECTOR_CDN;
            script.onload = () => {
                if (window.SPECTOR) {
                    this.spector = new window.SPECTOR.Spector();
                    this.loaded = true;
                    console.log('[GPUDebugger] Spector.js loaded from CDN');
                    resolve(true);
                } else {
                    reject(new Error('Spector.js loaded but SPECTOR global not found'));
                }
            };
            script.onerror = () => {
                reject(new Error('Failed to load Spector.js from CDN'));
            };
            document.head.appendChild(script);
        });
    }

    /**
     * Initialize debugger with a canvas
     * @param {HTMLCanvasElement} canvas - The WebGL canvas to debug
     */
    async init(canvas) {
        await this.load();
        this.canvas = canvas || document.querySelector('canvas');

        if (!this.canvas) {
            throw new Error('No canvas found for GPU debugging');
        }

        console.log('[GPUDebugger] Initialized with canvas:', this.canvas.id || '(unnamed)');
        return this;
    }

    /**
     * Capture the next frame and extract debugging data
     * @returns {Promise<Object>} - Capture data including uniforms, textures, draw calls
     */
    async captureFrame() {
        if (!this.loaded || !this.spector) {
            await this.load();
        }

        return new Promise((resolve, reject) => {
            const timeout = setTimeout(() => {
                reject(new Error('Frame capture timeout (5s)'));
            }, 5000);

            this.spector.onCapture.add((capture) => {
                clearTimeout(timeout);
                this.captureData = capture;

                // Extract key debugging info
                const summary = this.extractCaptureSummary(capture);
                console.log('[GPUDebugger] Frame captured:', summary);
                resolve(summary);
            });

            this.spector.captureNextFrame(this.canvas);
        });
    }

    /**
     * Extract a summary of capture data for Claude Code analysis
     * @param {Object} capture - Raw Spector.js capture
     * @returns {Object} - Simplified summary for debugging
     */
    extractCaptureSummary(capture) {
        const summary = {
            timestamp: new Date().toISOString(),
            frameNumber: capture.frameMemory?.frameNumber || 0,
            commands: [],
            uniforms: {},
            textures: [],
            shaders: [],
            drawCalls: 0,
            errors: []
        };

        if (!capture.commands) {
            return summary;
        }

        // Process commands
        for (const cmd of capture.commands) {
            // Count draw calls
            if (cmd.name && cmd.name.startsWith('draw')) {
                summary.drawCalls++;
            }

            // Extract uniform values (floats, ints, and matrices)
            if (cmd.name && cmd.name.startsWith('uniform')) {
                const uniformInfo = this.extractUniformInfo(cmd);
                if (uniformInfo) {
                    summary.uniforms[uniformInfo.name] = uniformInfo.value;
                }
            }

            // Track shader programs
            if (cmd.name === 'useProgram' && cmd.result) {
                summary.shaders.push({
                    program: cmd.result.__SPECTOR_Object_TAG?.id || 'unknown'
                });
            }

            // Simplified command list
            summary.commands.push({
                name: cmd.name,
                commandId: cmd.commandId
            });
        }

        // Extract texture info
        if (capture.frameMemory?.textures) {
            for (const tex of capture.frameMemory.textures) {
                summary.textures.push({
                    id: tex.__SPECTOR_Object_TAG?.id || 'unknown',
                    width: tex.width,
                    height: tex.height,
                    format: tex.format
                });
            }
        }

        return summary;
    }

    /**
     * Extract uniform info from a command
     * @param {Object} cmd - Spector command object
     * @returns {Object|null} - Uniform name and value
     */
    extractUniformInfo(cmd) {
        // Spector.js uses 'commandArguments', not 'args'
        const args = cmd.commandArguments;
        if (!args || args.length < 2) return null;

        const location = args[0];
        const name = location?.__SPECTOR_Object_TAG?.displayText ||
                     location?.__SPECTOR_Metadata?.name ||
                     `uniform_${location?.__SPECTOR_Object_TAG?.id || 'unknown'}`;

        // Get value(s)
        let value;
        if (cmd.name.includes('Matrix')) {
            value = this._extractArrayValue(args[2]);
        } else if (cmd.name.endsWith('v')) {
            value = this._extractArrayValue(args[1]);
        } else {
            value = args.slice(1);
        }

        return { name, value };
    }

    /**
     * Extract array value, handling Spector.js "Array Length: X" optimization
     * @param {*} arg - The argument to extract
     * @returns {Array|string} - Array of values or description string
     */
    _extractArrayValue(arg) {
        if (!arg) return [];

        // If it's a string like "Array Length: 768", return as description
        if (typeof arg === 'string') {
            return arg; // Keep as descriptive string
        }

        // If it's already an array with numeric values, return it
        if (Array.isArray(arg) && (arg.length === 0 || typeof arg[0] === 'number')) {
            return arg;
        }

        // Try Array.from for typed arrays
        try {
            const arr = Array.from(arg);
            // Check if result looks like character array from string conversion
            if (arr.length > 0 && typeof arr[0] === 'string' && arr[0].length === 1) {
                // This was a string split into chars, rejoin it
                return arr.join('');
            }
            return arr;
        } catch (e) {
            return [arg];
        }
    }

    /**
     * Get specific uniform values (for Claude Code debugging)
     * @param {string[]} uniformNames - Names of uniforms to find
     * @returns {Object} - Map of uniform names to values
     */
    getUniformValues(uniformNames) {
        if (!this.captureData) {
            console.warn('[GPUDebugger] No capture data. Call captureFrame() first.');
            return {};
        }

        const result = {};
        const targetNames = new Set(uniformNames);

        for (const [name, value] of Object.entries(this.captureData.uniforms || {})) {
            if (targetNames.has(name)) {
                result[name] = value;
            }
        }

        return result;
    }

    /**
     * Display Spector.js UI for manual inspection
     */
    showUI() {
        if (!this.spector) {
            console.error('[GPUDebugger] Not loaded. Call init() first.');
            return;
        }
        this.spector.displayUI();
    }

    /**
     * Get capture data as JSON string (for Playwright extraction)
     * @returns {string} - JSON string of last capture
     */
    getCaptureJSON() {
        if (!this.captureData) {
            return JSON.stringify({ error: 'No capture data available' });
        }
        return JSON.stringify(this.captureData, null, 2);
    }

    /**
     * Quick debug: Capture frame and log clipping uniforms
     * Specifically designed for debugging geographic clipping issues
     */
    async debugClipping() {
        const summary = await this.captureFrame();

        const clippingUniforms = {};
        for (const [name, value] of Object.entries(summary.uniforms)) {
            if (name.includes('clip') || name.includes('Clip') ||
                name.includes('range') || name.includes('Range')) {
                clippingUniforms[name] = value;
            }
        }

        console.log('[GPUDebugger] Clipping-related uniforms:', clippingUniforms);
        return clippingUniforms;
    }

    /**
     * Quick debug: Capture frame and log all volume rendering uniforms
     */
    async debugVolumeUniforms() {
        const summary = await this.captureFrame();

        const volumeUniforms = {};
        const volumeRelated = ['map', 'cmap', 'threshold', 'range', 'opacity',
                               'clip', 'scale', 'transform', 'resolution'];

        for (const [name, value] of Object.entries(summary.uniforms)) {
            const lowerName = name.toLowerCase();
            if (volumeRelated.some(term => lowerName.includes(term))) {
                volumeUniforms[name] = value;
            }
        }

        console.log('[GPUDebugger] Volume rendering uniforms:', volumeUniforms);
        return volumeUniforms;
    }
}

// Singleton instance
const gpuDebugger = new GPUDebugger();

// Expose globally for console and Playwright access
window.GPUDebugger = gpuDebugger;

export { GPUDebugger, gpuDebugger };
export default gpuDebugger;
