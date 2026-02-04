/**
 * DEMTileRenderer.js - Tiled DEM streaming renderer
 *
 * Renders tiled Digital Elevation Model data with:
 * - Streaming tile loading via WorkerPool (LZ4 decompression)
 * - LRU cache for tile management
 * - Vertex displacement from elevation data
 * - Gradient colormap rendering
 * - Curtain comparison support
 */

import * as THREE from 'three';
import { BaseRenderer, RendererState } from './BaseRenderer.js';
import { WorkerPool } from '../../workers/WorkerPool.js';
import { LRUCache } from '../../data/cache/LRUCache.js';
import { eventBus } from '../../utils/EventBus.js';
import { createLogger } from '../../utils/Logger.js';
import {
    calculateVisibleTileRange,
    calculateValidTileBounds,
    latLonToMosaicPixel,
    mosaicPixelToLatLon
} from '../../utils/CoordinateTransforms.js';

const log = createLogger('DEMTileRenderer');

// Default tile size
const DEFAULT_TILE_SIZE = 256;
const DEFAULT_PLANE_SIZE = 1024;

/**
 * DEMTileRenderer - Streaming tiled DEM visualization
 */
export class DEMTileRenderer extends BaseRenderer {
    /**
     * Create a DEMTileRenderer
     * @param {THREE.Scene} scene - Three.js scene
     * @param {Object} options - Configuration options
     */
    constructor(scene, options = {}) {
        super('dem-tile', scene, options);

        // Configuration
        this.planeSize = options.planeSize || DEFAULT_PLANE_SIZE;
        this.tileSize = options.tileSize || DEFAULT_TILE_SIZE;
        this.maxZoom = options.maxZoom || 9;

        // Coordinate scale factor to align with VolumeRenderer
        // Default 1.0 keeps original coordinates, 1/planeSize normalizes to [-0.5, 0.5]
        this.coordinateScale = options.coordinateScale || 1.0;

        // State
        this.zoom = options.initialZoom || 3;
        this.offset = { x: 0, y: 0 };
        this.metadata = null;

        // Visualization settings
        this.settings = {
            wireframe: false,
            useGPU: true,
            rescaleY: 1.0,
            stdDevMult: 3.0,
            filter: 'linear',
            topography: true,
            bathymetry: true,
            opacity: 1.0,
            clipValue: 0.5,
            clipSide: 0,
            compareWith: null
        };

        // Gradient stops (default elevation colormap)
        this.gradientStops = [
            { position: 0, color: '#000080' },    // Deep ocean
            { position: 0.25, color: '#0066cc' }, // Shallow ocean
            { position: 0.5, color: '#00cc66' },  // Land low
            { position: 0.75, color: '#ffcc00' }, // Land mid
            { position: 1.0, color: '#ffffff' }   // Mountain peaks
        ];

        // Worker pool for tile decompression
        this.workerPool = null;

        // Tile cache
        this.tileCache = new LRUCache(1000, {
            onEvict: (key, tile) => {
                if (tile && tile.floatData) {
                    tile.floatData = null;
                }
            }
        });

        // Geometries and materials
        this.planeGeometry = null;
        this.planeMaterial = null;
        this.planeMesh = null;
        this.displacementTexture = null;
        this.gradientTexture = null;

        // Raw data buffer
        this.snapshotRawData = null;
        this.currentAssembledData = null;
        this.currentAssembledSize = 0;

        // Tile assembly origin (for proper sampling)
        this.assemblyOriginX = 0;
        this.assemblyOriginY = 0;

        // Manual alignment adjustment (in source pixels, positive = shift east/south)
        // Use for fine-tuning alignment with coastlines
        this.alignmentOffset = { x: 0, y: 0 };

        // Mini-map canvas
        this.miniMapCanvas = null;
        this.miniMapCtx = null;

        // Statistics
        this.minZ = 0;
        this.maxZ = 0;

        // Debounced render
        this._renderTilesDebounced = this._debounce(this._renderTilesInternal.bind(this), 16);

        log.info('DEMTileRenderer created');
    }

    /**
     * Initialize the renderer
     */
    init() {
        this.initBase();

        // Create plane geometry
        this._createPlaneGeometry();

        // Create shader material
        this._createMaterial();

        // Create mesh
        this.planeMesh = new THREE.Mesh(this.planeGeometry, this.planeMaterial);
        this.planeMesh.rotation.x = -Math.PI / 2;
        this.planeMesh.name = 'dem-plane';

        // Apply coordinate scale to align with other renderers (e.g., VolumeRenderer)
        if (this.coordinateScale !== 1.0) {
            this.planeMesh.scale.set(this.coordinateScale, this.coordinateScale, this.coordinateScale);
            log.info('DEM plane scaled by:', this.coordinateScale);
        }

        this.addToScene(this.planeMesh);

        // Initialize worker pool
        this._initWorkerPool();

        // Initialize raw data buffer
        this.snapshotRawData = new Float32Array(this.planeSize * this.planeSize);

        // Create gradient texture
        this._updateGradientTexture();

        this.state = RendererState.READY;
        log.info('DEMTileRenderer initialized');
    }

    /**
     * Initialize worker pool for tile decompression
     * @private
     */
    _initWorkerPool() {
        // Use root-level lz4Worker.js which has correct paths to LZ4 WASM bundle
        const workerUrl = new URL('../../../lz4Worker.js', import.meta.url).href;
        const threadCount = Math.min(16, navigator.hardwareConcurrency || 4);
        this.workerPool = new WorkerPool(workerUrl, threadCount);
        log.info(`WorkerPool initialized with ${threadCount} workers`);
    }

    /**
     * Create plane geometry
     * @private
     */
    _createPlaneGeometry() {
        this.planeGeometry = new THREE.PlaneGeometry(
            this.planeSize,
            this.planeSize,
            this.planeSize - 1,
            this.planeSize - 1
        );
        this.trackDisposable(this.planeGeometry);
    }

    /**
     * Create shader material for displacement rendering
     * @private
     */
    _createMaterial() {
        this.planeMaterial = new THREE.ShaderMaterial({
            uniforms: {
                displacementMap: { value: null },
                displacementMapSize: { value: new THREE.Vector2(this.planeSize, this.planeSize) },
                rampTexture: { value: null },
                mean: { value: 0 },
                stdDev: { value: 1 },
                stdDev_mult: { value: this.settings.stdDevMult },
                planeSize: { value: this.planeSize },
                sampleOffset: { value: new THREE.Vector2(0, 0) },
                rescaleY: { value: this.settings.rescaleY },
                opacity: { value: this.settings.opacity },
                clipThreshold: { value: 0.5 },
                clipSide: { value: 0 },
                debugLandWater: { value: 0 },  // 1 = show land in red, water in blue
                // Viewport clipping bounds (in world coordinates)
                viewportClipEnabled: { value: 0 },  // 0 = disabled, 1 = enabled
                viewportClipMin: { value: new THREE.Vector2(-1, -1) },  // min X, min Z
                viewportClipMax: { value: new THREE.Vector2(1, 1) }     // max X, max Z
            },
            vertexShader: this._getVertexShader(),
            fragmentShader: this._getFragmentShader(),
            side: THREE.DoubleSide,
            transparent: true,
            depthWrite: true
        });

        this.trackDisposable(this.planeMaterial);
    }

    /**
     * Get vertex shader source
     * @private
     */
    _getVertexShader() {
        return `
            uniform sampler2D displacementMap;
            uniform vec2 displacementMapSize;
            uniform float mean;
            uniform float stdDev;
            uniform float stdDev_mult;
            uniform float planeSize;
            uniform vec2 sampleOffset;
            uniform float rescaleY;

            varying vec2 vUv;
            varying float vElevation;
            varying float vRawElevation;  // Raw elevation in meters for land/water detection
            varying vec3 vNormal;
            varying vec3 vPosition;
            varying vec3 vWorldPosition;  // World position for viewport clipping

            void main() {
                vUv = uv;

                // Sample elevation from displacement map
                vec2 texCoord = uv;
                float elevation = texture2D(displacementMap, texCoord).r;

                // Store raw elevation for land/water detection (positive = land, negative = water)
                vRawElevation = elevation;

                // Clamp to statistical range
                float minZ = mean - (stdDev_mult * stdDev);
                float maxZ = mean + (stdDev_mult * stdDev);
                float clampedElevation = clamp(elevation, minZ, maxZ);

                // Apply vertical scaling
                float displacement = clampedElevation * rescaleY;

                // Normalize elevation for color mapping
                vElevation = (clampedElevation - minZ) / (maxZ - minZ);

                // Calculate displaced position
                vec3 displacedPosition = position;
                displacedPosition.z = displacement;

                vPosition = displacedPosition;

                // Calculate world position for viewport clipping
                vec4 worldPos = modelMatrix * vec4(displacedPosition, 1.0);
                vWorldPosition = worldPos.xyz;

                // Calculate normal from neighboring samples
                float texelSize = 1.0 / planeSize;
                float left = texture2D(displacementMap, texCoord - vec2(texelSize, 0.0)).r;
                float right = texture2D(displacementMap, texCoord + vec2(texelSize, 0.0)).r;
                float up = texture2D(displacementMap, texCoord - vec2(0.0, texelSize)).r;
                float down = texture2D(displacementMap, texCoord + vec2(0.0, texelSize)).r;

                vec3 normal = normalize(vec3(
                    (left - right) * rescaleY,
                    2.0,
                    (up - down) * rescaleY
                ));
                vNormal = normalMatrix * normal;

                gl_Position = projectionMatrix * modelViewMatrix * vec4(displacedPosition, 1.0);
            }
        `;
    }

    /**
     * Get fragment shader source
     * @private
     */
    _getFragmentShader() {
        return `
            uniform sampler2D rampTexture;
            uniform float opacity;
            uniform float clipThreshold;
            uniform float clipSide;
            uniform float debugLandWater;
            uniform float viewportClipEnabled;
            uniform vec2 viewportClipMin;
            uniform vec2 viewportClipMax;

            varying vec2 vUv;
            varying float vElevation;
            varying float vRawElevation;
            varying vec3 vNormal;
            varying vec3 vPosition;
            varying vec3 vWorldPosition;

            void main() {
                // Viewport clipping (in world coordinates)
                if (viewportClipEnabled > 0.5) {
                    if (vWorldPosition.x < viewportClipMin.x || vWorldPosition.x > viewportClipMax.x) discard;
                    if (vWorldPosition.z < viewportClipMin.y || vWorldPosition.z > viewportClipMax.y) discard;
                }

                // Curtain clipping
                if (clipSide < 0.0 && vPosition.x > clipThreshold * 1024.0 - 512.0) discard;
                if (clipSide > 0.0 && vPosition.x < clipThreshold * 1024.0 - 512.0) discard;

                vec4 color;

                if (debugLandWater > 0.5) {
                    // Debug mode: Land (elevation > 0) in red/orange, Water in blue
                    if (vRawElevation > 0.0) {
                        // Land: red to yellow based on elevation
                        float landIntensity = clamp(vRawElevation / 3000.0, 0.0, 1.0);
                        color = vec4(1.0, landIntensity * 0.7, 0.0, 1.0);
                    } else {
                        // Water: dark blue to light blue based on depth
                        float waterDepth = clamp(-vRawElevation / 5000.0, 0.0, 1.0);
                        color = vec4(0.0, 0.3 + (1.0 - waterDepth) * 0.4, 0.7 + (1.0 - waterDepth) * 0.3, 1.0);
                    }
                } else {
                    // Normal mode: use gradient ramp
                    color = texture2D(rampTexture, vec2(vElevation, 0.5));
                }

                // Simple lighting
                vec3 lightDir = normalize(vec3(0.5, 1.0, 0.3));
                float diffuse = max(dot(normalize(vNormal), lightDir), 0.0);
                float ambient = 0.3;
                float lighting = ambient + diffuse * 0.7;

                gl_FragColor = vec4(color.rgb * lighting, color.a * opacity);
            }
        `;
    }

    /**
     * Load metadata for a tiled DEM dataset
     * @param {string} metadataUrl - URL to metadata JSON
     * @returns {Promise<Object>}
     */
    async loadMetadata(metadataUrl) {
        try {
            const response = await fetch(metadataUrl);
            if (!response.ok) {
                throw new Error(`HTTP ${response.status}`);
            }

            this.metadata = await response.json();

            // Update settings from metadata
            if (this.metadata.Mean !== undefined) {
                this.settings.mean = this.metadata.Mean;
            }
            if (this.metadata.StdDev !== undefined) {
                this.settings.stdDev = this.metadata.StdDev;
            }
            if (this.metadata.rescaleY !== undefined) {
                this.settings.rescaleY = this.metadata.rescaleY;
            }
            if (this.metadata.stopColors) {
                this.gradientStops = this.metadata.stopColors;
                this._updateGradientTexture();
            }

            // Update material uniforms
            this._updateMaterialUniforms();

            log.info(`Metadata loaded: ${this.metadata.width}x${this.metadata.height}`);
            return this.metadata;
        } catch (error) {
            log.error('Failed to load metadata:', error);
            throw error;
        }
    }

    /**
     * Update material uniforms from settings
     * @private
     */
    _updateMaterialUniforms() {
        if (!this.planeMaterial) return;

        const uniforms = this.planeMaterial.uniforms;
        uniforms.mean.value = this.settings.mean || 0;
        uniforms.stdDev.value = this.settings.stdDev || 1;
        uniforms.stdDev_mult.value = this.settings.stdDevMult;
        uniforms.rescaleY.value = this.settings.rescaleY;
        uniforms.opacity.value = this.settings.opacity;
        uniforms.clipThreshold.value = this.settings.clipValue;
        uniforms.clipSide.value = this.settings.clipSide;
    }

    /**
     * Set zoom level
     * @param {number} level - Zoom level (0 to maxZoom)
     */
    setZoom(level) {
        this.zoom = Math.max(0, Math.min(this.maxZoom, level));
        this.renderTiles();
    }

    /**
     * Set pan offset
     * @param {Object} offset - { x, y } offset
     */
    setOffset(offset) {
        this.offset = { ...offset };
        this.renderTiles();
    }

    /**
     * Center the DEM view on specific geographic coordinates
     * @param {number} lat - Latitude in degrees
     * @param {number} lon - Longitude in degrees
     * @param {number} [zoom] - Optional zoom level to set
     */
    centerOnLatLon(lat, lon, zoom = null) {
        if (!this.metadata) {
            log.warn('Cannot center on lat/lon: metadata not loaded');
            return;
        }

        if (zoom !== null) {
            this.zoom = Math.max(0, Math.min(this.maxZoom, zoom));
        }

        const origW = this.metadata.width;
        const origH = this.metadata.height;
        const mosaicSize = this.tileSize * Math.pow(2, this.zoom);

        const scale = mosaicSize / origW;
        const scaledH = origH * scale;
        const offsetY = (mosaicSize - scaledH) / 2;

        // Convert lat/lon to dataset-space indices
        let col = (lon - this.metadata.minX) / this.metadata.resX;
        let row = (lat - this.metadata.maxY) / this.metadata.resY;

        // Wrap indices
        col = this._mod(col, origW);
        row = this._mod(row, origH);

        // Convert to mosaic pixel coordinates
        const pixelX = col * scale;
        const pixelY = row * scale + offsetY;

        // Calculate offset to center this pixel on the plane
        const halfPlane = this.planeSize / 2;
        this.offset = {
            x: halfPlane - pixelX,
            y: halfPlane - pixelY
        };

        log.info(`Centered on lat=${lat}, lon=${lon}, zoom=${this.zoom}, offset=`, this.offset);
        this.renderTiles();
    }

    /**
     * Set manual alignment offset for fine-tuning position
     * @param {number} x - X offset in source pixels (positive = shift east)
     * @param {number} y - Y offset in source pixels (positive = shift south)
     */
    setAlignmentOffset(x, y) {
        this.alignmentOffset = { x: x || 0, y: y || 0 };
        log.info(`Alignment offset set to: x=${x}, y=${y}`);
        this.renderTiles();
    }

    /**
     * Toggle debug land/water coloring mode
     * @param {boolean} enabled - Whether to show land in red, water in blue
     */
    setDebugLandWater(enabled) {
        if (this.planeMaterial) {
            this.planeMaterial.uniforms.debugLandWater.value = enabled ? 1 : 0;
            log.info(`Debug land/water mode: ${enabled ? 'ON (land=red, water=blue)' : 'OFF'}`);
        }
    }

    /**
     * Set viewport clipping bounds (in world coordinates)
     * @param {boolean} enabled - Whether viewport clipping is enabled
     * @param {number} minX - Minimum X bound (west)
     * @param {number} maxX - Maximum X bound (east)
     * @param {number} minZ - Minimum Z bound (south)
     * @param {number} maxZ - Maximum Z bound (north)
     */
    setViewportClipping(enabled, minX = -1, maxX = 1, minZ = -1, maxZ = 1) {
        if (this.planeMaterial) {
            this.planeMaterial.uniforms.viewportClipEnabled.value = enabled ? 1 : 0;
            this.planeMaterial.uniforms.viewportClipMin.value.set(minX, minZ);
            this.planeMaterial.uniforms.viewportClipMax.value.set(maxX, maxZ);
            log.info(`Viewport clipping: ${enabled ? 'ON' : 'OFF'}`, { minX, maxX, minZ, maxZ });
        }
    }

    /**
     * Set gradient stops for colormap
     * @param {Array<{position: number, color: string}>} stops
     */
    setGradientStops(stops) {
        this.gradientStops = stops;
        this._updateGradientTexture();
    }

    /**
     * Update gradient texture from stops
     * @private
     */
    _updateGradientTexture() {
        const width = 256;
        const data = new Uint8Array(width * 4);

        for (let i = 0; i < width; i++) {
            const t = i / (width - 1);
            const color = this._sampleGradient(t);
            data[i * 4] = color.r;
            data[i * 4 + 1] = color.g;
            data[i * 4 + 2] = color.b;
            data[i * 4 + 3] = 255;
        }

        if (this.gradientTexture) {
            this.gradientTexture.dispose();
        }

        this.gradientTexture = new THREE.DataTexture(data, width, 1, THREE.RGBAFormat);
        this.gradientTexture.minFilter = THREE.LinearFilter;
        this.gradientTexture.magFilter = THREE.LinearFilter;
        this.gradientTexture.needsUpdate = true;

        if (this.planeMaterial) {
            this.planeMaterial.uniforms.rampTexture.value = this.gradientTexture;
        }

        this.trackDisposable(this.gradientTexture);
    }

    /**
     * Sample gradient color at position
     * @param {number} t - Position 0-1
     * @returns {{r: number, g: number, b: number}}
     * @private
     */
    _sampleGradient(t) {
        if (this.gradientStops.length === 0) {
            return { r: 128, g: 128, b: 128 };
        }

        if (this.gradientStops.length === 1) {
            return this._parseColor(this.gradientStops[0].color);
        }

        // Find surrounding stops
        let lower = this.gradientStops[0];
        let upper = this.gradientStops[this.gradientStops.length - 1];

        for (let i = 0; i < this.gradientStops.length - 1; i++) {
            if (t >= this.gradientStops[i].position && t <= this.gradientStops[i + 1].position) {
                lower = this.gradientStops[i];
                upper = this.gradientStops[i + 1];
                break;
            }
        }

        // Interpolate
        const range = upper.position - lower.position;
        const localT = range > 0 ? (t - lower.position) / range : 0;

        const c1 = this._parseColor(lower.color);
        const c2 = this._parseColor(upper.color);

        return {
            r: Math.round(c1.r + (c2.r - c1.r) * localT),
            g: Math.round(c1.g + (c2.g - c1.g) * localT),
            b: Math.round(c1.b + (c2.b - c1.b) * localT)
        };
    }

    /**
     * Parse color string to RGB
     * @param {string} color - Hex or rgb color
     * @returns {{r: number, g: number, b: number}}
     * @private
     */
    _parseColor(color) {
        if (color.startsWith('#')) {
            const hex = color.slice(1);
            return {
                r: parseInt(hex.substr(0, 2), 16),
                g: parseInt(hex.substr(2, 2), 16),
                b: parseInt(hex.substr(4, 2), 16)
            };
        }
        // Default fallback
        return { r: 128, g: 128, b: 128 };
    }

    /**
     * Render tiles - public debounced method
     */
    renderTiles() {
        this._renderTilesDebounced();
    }

    /**
     * Internal tile rendering implementation
     * @private
     */
    async _renderTilesInternal() {
        if (!this.metadata || !this.workerPool) {
            log.warn('Cannot render tiles: metadata or worker pool not ready');
            return;
        }

        const { startX, endX, startY, endY, numTiles } = calculateVisibleTileRange(
            this.zoom, this.offset, this.planeSize, this.tileSize
        );

        const { validTxMin, validTxMax, validTyMin, validTyMax, dataExists } = calculateValidTileBounds(
            this.metadata, this.zoom, this.maxZoom, this.tileSize
        );

        const tilesToFetch = [];
        const assembledSize = (endX - startX + 1) * this.tileSize;

        // Store assembly origin for proper sampling
        this.assemblyOriginX = startX * this.tileSize;
        this.assemblyOriginY = startY * this.tileSize;

        // Prepare assembled data buffer
        if (!this.currentAssembledData || this.currentAssembledSize !== assembledSize) {
            this.currentAssembledData = new Float32Array(assembledSize * assembledSize);
            this.currentAssembledSize = assembledSize;
        }
        this.currentAssembledData.fill(NaN);

        for (let i = startX; i <= endX; i++) {
            const tileX = this._mod(i, numTiles);
            const localX = (i - startX) * this.tileSize;

            for (let j = startY; j <= endY; j++) {
                const tileY = this._mod(j, numTiles);
                const localY = (j - startY) * this.tileSize;

                const cacheKey = `${this.options.folder || 'dem'}/${this.zoom}/${tileX}/${tileY}`;

                const tileShouldExist = dataExists &&
                    tileX >= validTxMin && tileX <= validTxMax &&
                    tileY >= validTyMin && tileY <= validTyMax;

                if (!tileShouldExist) {
                    // Fill with NaN for blank tiles
                    continue;
                }

                if (this.tileCache.has(cacheKey)) {
                    // Use cached tile
                    const cached = this.tileCache.get(cacheKey);
                    if (cached && cached.floatData) {
                        this._copyTileToAssembled(cached.floatData, localX, localY);
                    }
                } else {
                    // Queue for fetching
                    tilesToFetch.push({
                        key: cacheKey,
                        url: `${this.options.folder}/${this.zoom}/${tileX}/${tileY}.lz4`,
                        localX,
                        localY
                    });
                }
            }
        }

        // Fetch missing tiles
        if (tilesToFetch.length > 0) {
            try {
                const result = await this.workerPool.post({ batch: tilesToFetch });
                const { decompressedTiles } = result;

                for (const tileInfo of tilesToFetch) {
                    const buffer = decompressedTiles[tileInfo.key];
                    if (buffer && buffer.byteLength === this.tileSize * this.tileSize * 4) {
                        const floatData = new Float32Array(buffer);
                        this.tileCache.set(tileInfo.key, { floatData });
                        this._copyTileToAssembled(floatData, tileInfo.localX, tileInfo.localY);
                    }
                }
            } catch (error) {
                log.error('Tile fetch error:', error);
            }
        }

        // Sample assembled data to snapshot buffer
        this._sampleToSnapshot();

        // Update displacement texture
        this._updateDisplacementTexture();

        this.needsUpdate = true;
    }

    /**
     * Copy tile data to assembled buffer
     * @private
     */
    _copyTileToAssembled(floatData, localX, localY) {
        for (let row = 0; row < this.tileSize; row++) {
            const srcOffset = row * this.tileSize;
            const dstOffset = (localY + row) * this.currentAssembledSize + localX;
            for (let col = 0; col < this.tileSize; col++) {
                this.currentAssembledData[dstOffset + col] = floatData[srcOffset + col];
            }
        }
    }

    /**
     * Sample assembled data to snapshot buffer for rendering
     * @private
     */
    _sampleToSnapshot() {
        // Calculate the offset from assembled buffer origin to visible plane origin
        // The visible plane displays mosaic pixels starting at (-offset.x, -offset.y)
        // The assembled buffer stores mosaic pixels starting at (assemblyOriginX, assemblyOriginY)
        // The alignment offset allows fine-tuning the position (in mosaic pixels at current zoom)
        const mosaicScale = this.metadata ? (this.tileSize * Math.pow(2, this.zoom)) / this.metadata.width : 1;
        const alignX = Math.round(this.alignmentOffset.x * mosaicScale);
        const alignY = Math.round(this.alignmentOffset.y * mosaicScale);

        const sampleOffsetX = Math.round(-this.offset.x) - this.assemblyOriginX + alignX;
        const sampleOffsetY = Math.round(-this.offset.y) - this.assemblyOriginY + alignY;

        for (let i = 0; i < this.planeSize; i++) {
            // Flip Y axis: DEM tiles have north at top (row 0), but texture UV Y=0 is at bottom
            // So we need to sample from the bottom of the source to the top of the destination
            const srcY = sampleOffsetY + (this.planeSize - 1 - i);

            // Clamp to buffer bounds (don't wrap - that causes discontinuities)
            if (srcY < 0 || srcY >= this.currentAssembledSize) {
                // Fill with NaN for out-of-bounds rows
                for (let j = 0; j < this.planeSize; j++) {
                    this.snapshotRawData[i * this.planeSize + j] = NaN;
                }
                continue;
            }
            const rowOffset = srcY * this.currentAssembledSize;

            for (let j = 0; j < this.planeSize; j++) {
                const srcX = sampleOffsetX + j;
                if (srcX < 0 || srcX >= this.currentAssembledSize) {
                    this.snapshotRawData[i * this.planeSize + j] = NaN;
                } else {
                    this.snapshotRawData[i * this.planeSize + j] = this.currentAssembledData[rowOffset + srcX];
                }
            }
        }
    }

    /**
     * Update displacement texture from snapshot data
     * @private
     */
    _updateDisplacementTexture() {
        if (!this.displacementTexture ||
            this.displacementTexture.image.width !== this.planeSize) {

            if (this.displacementTexture) {
                this.displacementTexture.dispose();
            }

            this.displacementTexture = new THREE.DataTexture(
                this.snapshotRawData,
                this.planeSize,
                this.planeSize,
                THREE.RedFormat,
                THREE.FloatType
            );

            const filter = this.settings.filter === 'nearest'
                ? THREE.NearestFilter
                : THREE.LinearFilter;

            this.displacementTexture.minFilter = filter;
            this.displacementTexture.magFilter = filter;
            this.displacementTexture.needsUpdate = true;

            this.planeMaterial.uniforms.displacementMap.value = this.displacementTexture;
            this.planeMaterial.uniforms.displacementMapSize.value.set(this.planeSize, this.planeSize);

            this.trackDisposable(this.displacementTexture);
        } else {
            this.displacementTexture.image.data = this.snapshotRawData;
            this.displacementTexture.needsUpdate = true;
        }

        this._updateMaterialUniforms();
    }

    /**
     * Update clipping for curtain comparison
     */
    updateClipping() {
        if (!this.planeMaterial) return;

        this.planeMaterial.uniforms.clipThreshold.value = this.settings.clipValue;
        this.planeMaterial.uniforms.clipSide.value = this.settings.clipSide;
    }

    /**
     * Set plane size and recreate geometry
     * @param {number} size - New plane size
     */
    setPlaneSize(size) {
        if (size === this.planeSize) return;

        this.planeSize = size;
        this.snapshotRawData = new Float32Array(size * size);

        // Recreate geometry
        if (this.planeMesh) {
            this.root.remove(this.planeMesh);
            this.planeGeometry.dispose();
        }

        this._createPlaneGeometry();

        this.planeMesh = new THREE.Mesh(this.planeGeometry, this.planeMaterial);
        this.planeMesh.rotation.x = -Math.PI / 2;
        this.planeMesh.name = 'dem-plane';
        this.addToScene(this.planeMesh);

        // Force re-render
        this.renderTiles();
    }

    /**
     * Modulo operation that handles negative numbers
     * @private
     */
    _mod(n, m) {
        return ((n % m) + m) % m;
    }

    /**
     * Debounce utility
     * @private
     */
    _debounce(fn, delay) {
        let timer = null;
        return (...args) => {
            clearTimeout(timer);
            timer = setTimeout(() => fn.apply(this, args), delay);
        };
    }

    /**
     * Render method (called each frame)
     */
    render(data, options = {}) {
        // Update from dataset if provided
        if (data && data.metadata) {
            this.metadata = data.metadata;
        }

        if (options.zoom !== undefined) {
            this.zoom = options.zoom;
        }

        if (options.offset) {
            this.offset = { ...options.offset };
        }

        if (this.needsUpdate) {
            this.needsUpdate = false;
        }
    }

    /**
     * Update on each frame
     */
    update(deltaTime, elapsedTime) {
        // No per-frame updates needed unless animating
    }

    /**
     * Get diagnostic info about current coordinate mapping
     * Useful for debugging alignment issues with coastlines
     * @returns {Object} Diagnostic information
     */
    getDiagnostics() {
        if (!this.metadata) {
            return { error: 'No metadata loaded' };
        }

        const origW = this.metadata.width;
        const origH = this.metadata.height;
        const mosaicSize = this.tileSize * Math.pow(2, this.zoom);
        const scale = mosaicSize / origW;
        const scaledH = origH * scale;
        const offsetY = (mosaicSize - scaledH) / 2;

        // Calculate what geographic bounds the texture center represents
        const halfPlane = this.planeSize / 2;

        // Mosaic pixels at plane corners (before Y-flip in sampling)
        const mosaicLeft = Math.round(-this.offset.x);
        const mosaicTop = Math.round(-this.offset.y);
        const mosaicRight = mosaicLeft + this.planeSize - 1;
        const mosaicBottom = mosaicTop + this.planeSize - 1;
        const mosaicCenterX = mosaicLeft + halfPlane;
        const mosaicCenterY = mosaicTop + halfPlane;

        // Convert mosaic pixels to lat/lon
        const mosaicToLatLon = (px, py) => {
            const col = px / scale;
            const row = (py - offsetY) / scale;
            const lon = this.metadata.minX + col * this.metadata.resX;
            const lat = this.metadata.maxY + row * this.metadata.resY;
            return { lat, lon };
        };

        // Geographic bounds of displayed data
        // Note: mosaicTop is actually south after Y-flip in texture
        const geoTopLeft = mosaicToLatLon(mosaicLeft, mosaicTop);
        const geoBottomRight = mosaicToLatLon(mosaicRight, mosaicBottom);
        const geoCenter = mosaicToLatLon(mosaicCenterX, mosaicCenterY);

        // After Y-flip in _sampleToSnapshot:
        // Texture row 0 = assembled row (sampleOffsetY + planeSize - 1) = south
        // Texture row max = assembled row sampleOffsetY = north
        const displayedBounds = {
            west: geoTopLeft.lon,
            east: geoBottomRight.lon,
            // Flip north/south because of the Y-flip in sampling
            north: geoTopLeft.lat,  // mosaicTop row = north after sampling flip
            south: geoBottomRight.lat   // mosaicBottom row = south after sampling flip
        };

        return {
            zoom: this.zoom,
            offset: { x: this.offset.x, y: this.offset.y },
            planeSize: this.planeSize,
            mosaicSize,
            scale,
            scaledH,
            offsetY,
            mosaicBounds: {
                left: mosaicLeft,
                right: mosaicRight,
                top: mosaicTop,
                bottom: mosaicBottom,
                centerX: mosaicCenterX,
                centerY: mosaicCenterY
            },
            displayedGeo: {
                center: geoCenter,
                bounds: displayedBounds,
                lonRange: displayedBounds.east - displayedBounds.west,
                latRange: displayedBounds.north - displayedBounds.south
            },
            assemblyOrigin: {
                x: this.assemblyOriginX,
                y: this.assemblyOriginY
            },
            alignmentOffset: { ...this.alignmentOffset }
        };
    }

    /**
     * Dispose of all resources
     */
    dispose() {
        if (this.workerPool) {
            this.workerPool.dispose();
            this.workerPool = null;
        }

        this.tileCache.clear();

        if (this.displacementTexture) {
            this.displacementTexture.dispose();
        }

        if (this.gradientTexture) {
            this.gradientTexture.dispose();
        }

        this.snapshotRawData = null;
        this.currentAssembledData = null;

        super.dispose();
        log.info('DEMTileRenderer disposed');
    }
}

export default DEMTileRenderer;
