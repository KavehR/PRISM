/**
 * ViewportManager.js — Shared viewport state, texture creation, mesh scaling,
 * coordinate helpers, and keyboard navigation.
 *
 * Used by both prism-app.html and spin-off generated HTML so that viewport
 * logic is never duplicated.
 *
 * @license MIT
 */

import { createLogger } from '../utils/Logger.js';

const log = createLogger('ViewportManager');

export class ViewportManager {
    /**
     * @param {Object} APP - The global APP state object
     */
    constructor(APP) {
        this.APP = APP;

        // ── Viewport state (previously on APP, now owned here) ──
        this.sourceRegion = APP.sourceRegion || {
            offsetX: 0,
            offsetY: 0,
            offsetZ: 0,
            sizeX: 720,
            sizeY: 360,
            sizeZ: 29,
        };
        this.viewportSize = APP.viewportSize || { x: 720, y: 360, z: 29 };
        this.fractionalOffsetX = APP.fractionalOffsetX ?? 0.0;
        this.fractionalOffsetY = APP.fractionalOffsetY ?? 0.0;
        this.keys = APP.keys || {};
        this.moveSpeed = APP.moveSpeed ?? 0.5;
        this._zoomCenter = APP._zoomCenter ?? null;

        // ── Volume world data (normalized Float32Array, previously APP.worldData) ──
        this.worldData = null;

        // Expose coordinate helpers on APP for external access
        APP.xToLon = (x) => this.xToLon(x);
        APP.yToLat = (y) => this.yToLat(y);

        // Callback fired after recreateTexture completes.
        // Wired by the host (prism-app or spin-off) to sync dependent layers.
        this.onViewportChanged = null;
    }

    // ====================================================================
    // COORDINATE CONVERSION HELPERS
    // ====================================================================

    lonToX(lonDeg) {
        const { lonMin, lonMax } = this.APP.DATA_EXTENTS;
        const lonRange = lonMax - lonMin;
        const x = Math.floor(((lonDeg - lonMin) / lonRange) * this.APP.WORLD_SIZE.x);
        return Math.max(0, Math.min(this.APP.WORLD_SIZE.x - 1, x));
    }

    latToY(latDeg) {
        const { latMax, latMin } = this.APP.DATA_EXTENTS;
        const latRange = latMax - latMin;
        const y = Math.floor(((latMax - latDeg) / latRange) * this.APP.WORLD_SIZE.y);
        return Math.max(0, Math.min(this.APP.WORLD_SIZE.y - 1, y));
    }

    xToLon(x) {
        const { lonMin, lonMax } = this.APP.DATA_EXTENTS;
        const lonRange = lonMax - lonMin;
        return lonMin + (x + 0.5) * (lonRange / this.APP.WORLD_SIZE.x);
    }

    yToLat(y) {
        const { latMax, latMin } = this.APP.DATA_EXTENTS;
        const latRange = latMax - latMin;
        return latMax - (y + 0.5) * (latRange / this.APP.WORLD_SIZE.y);
    }

    // ====================================================================
    // VIEWPORT STATE
    // ====================================================================

    /**
     * Set viewport from geographic bounds. Resets fractional offsets.
     */
    setViewportFromGeo(lonMin, lonMax, latMin, latMax) {
        this.fractionalOffsetX = 0.0;
        this.fractionalOffsetY = 0.0;
        this._zoomCenter = null; // new viewport resets zoom center

        const x0 = this.lonToX(lonMin);
        const x1 = this.lonToX(lonMax);
        const yTop = this.latToY(latMax);
        const yBottom = this.latToY(latMin);
        const xMin = Math.min(x0, x1);
        const xMax = Math.max(x0, x1);
        const yMin = Math.min(yTop, yBottom);
        const yMax = Math.max(yTop, yBottom);

        this.sourceRegion.offsetX = xMin;
        this.sourceRegion.offsetY = yMin;
        this.sourceRegion.offsetZ = 0;
        this.sourceRegion.sizeX = Math.max(1, xMax - xMin);
        this.sourceRegion.sizeY = Math.max(1, yMax - yMin);
        this.sourceRegion.sizeZ = this.APP.WORLD_SIZE.z;

        this.viewportSize.x = this.sourceRegion.sizeX;
        this.viewportSize.y = this.sourceRegion.sizeY;
        this.viewportSize.z = this.sourceRegion.sizeZ;

        log.info('Viewport set:', {
            lon: [lonMin, lonMax],
            lat: [latMin, latMax],
            offset: [this.sourceRegion.offsetX, this.sourceRegion.offsetY],
            size: [this.viewportSize.x, this.viewportSize.y, this.viewportSize.z],
        });
    }

    /**
     * Extract the current viewport subset from full world data.
     * @returns {Float32Array|null}
     */
    extractViewportData() {
        if (!this.worldData) return null;

        const { offsetX, offsetY, offsetZ, sizeX, sizeY, sizeZ } = this.sourceRegion;
        const worldW = this.APP.WORLD_SIZE.x;
        const worldH = this.APP.WORLD_SIZE.y;
        const data = new Float32Array(sizeX * sizeY * sizeZ);

        for (let z = 0; z < sizeZ; z++) {
            for (let y = 0; y < sizeY; y++) {
                for (let x = 0; x < sizeX; x++) {
                    const srcX = offsetX + x;
                    const srcY = offsetY + y;
                    const srcZ = offsetZ + z;
                    const srcIdx = srcZ * worldW * worldH + srcY * worldW + srcX;
                    const dstIdx = z * sizeX * sizeY + y * sizeX + x;
                    data[dstIdx] = this.worldData[srcIdx] || 0;
                }
            }
        }

        return data;
    }

    // ====================================================================
    // TEXTURE CREATION
    // ====================================================================

    /**
     * Recreate the volume 3D texture from current viewport and sync all layers.
     */
    recreateTexture() {
        if (!this.worldData || !this.APP.volumeRenderer) return;

        const viewportData = this.extractViewportData();
        if (!viewportData) return;

        this.APP.volumeRenderer.createPlanarTexture(
            viewportData,
            this.viewportSize.x,
            this.viewportSize.y,
            this.viewportSize.z
        );

        // Scale volume mesh and sync dependent layers
        this.updateMeshScale();
        if (this.onViewportChanged) this.onViewportChanged();

        log.info('Texture recreated:', this.viewportSize);
    }

    // ====================================================================
    // MESH SCALE
    // ====================================================================

    /**
     * Scale volume mesh based on viewport geographic aspect ratio.
     *
     * Depth axis (world Y after the mesh's PI/2 X-rotation, passed as the
     * third arg of scale.set() = local Z) is derived from the active
     * dataset's dataMetadata.bounds.depth range — UU-P07's ~2820 km spans
     * APP.VOLUME_SCALE.y by convention; every other volumetric dataset gets
     * a proportional slice. NCOM's 0–5 km Mediterranean subset renders as a
     * thin surface slab instead of being stretched across Earth's mantle.
     */
    updateMeshScale() {
        const APP = this.APP;
        if (!APP.volumeRenderer || !APP.volumeRenderer.meshPlanar) return;

        const currentLonMin = this.xToLon(this.sourceRegion.offsetX);
        const currentLonMax = this.xToLon(this.sourceRegion.offsetX + this.sourceRegion.sizeX - 1);
        const currentLatMax = this.yToLat(this.sourceRegion.offsetY);
        const currentLatMin = this.yToLat(this.sourceRegion.offsetY + this.sourceRegion.sizeY - 1);
        const lonRangeDeg = currentLonMax - currentLonMin;
        const latRangeDeg = currentLatMax - currentLatMin;
        const geoAspectRatio = lonRangeDeg / latRangeDeg;
        const baseAspectRatio = APP.VOLUME_SCALE.x / APP.VOLUME_SCALE.z;

        let scaleX, scaleZ;
        if (geoAspectRatio > baseAspectRatio) {
            scaleX = APP.VOLUME_SCALE.x;
            scaleZ = scaleX / geoAspectRatio;
        } else {
            scaleZ = APP.VOLUME_SCALE.z;
            scaleX = scaleZ * geoAspectRatio;
        }

        APP.volumeRenderer.meshPlanar.scale.set(scaleX, scaleZ, this._depthScaleForActiveDataset());
    }

    /**
     * Compute the mesh's local-Z scale (world-Y after rotation) based on
     * the active dataset's bounds.depth. Falls back to APP.VOLUME_SCALE.y
     * — UU-P07's reference depth — when no active dataset has depth bounds.
     *
     * @returns {number}
     * @private
     */
    _depthScaleForActiveDataset() {
        const APP = this.APP;
        const fallback = APP.VOLUME_SCALE.y;
        const pm = APP.projectManager;
        if (!pm) return fallback;

        // Prefer the currently active dataset; fall back to the registered
        // volume dataset so initialisation paths (before setActiveDataset)
        // still scale correctly.
        const ds =
            (pm.activeDatasetId && pm.getDataset(pm.activeDatasetId)) ||
            (pm.volumeDatasetId && pm.getDataset(pm.volumeDatasetId)) ||
            null;
        const depth = ds?.dataMetadata?.bounds?.depth;
        if (!Array.isArray(depth) || depth.length !== 2) return fallback;

        const dsRange = Math.abs(depth[1] - depth[0]);
        if (!(dsRange > 0)) return fallback;

        // Reference range: UU-P07 spans MAX_DEPTH_KM (2815.5) + ~5 km surface
        // pad. Any dataset with a shorter depth range shrinks proportionally.
        const referenceRange = APP.REFERENCE_DEPTH_KM || 2820;
        return fallback * (dsRange / referenceRange);
    }

    // ====================================================================
    // ZOOM
    // ====================================================================

    /**
     * Zoom the viewport by a factor (< 1 = zoom in, > 1 = zoom out).
     */
    zoomViewport(factor) {
        const APP = this.APP;

        // Use stored zoom center if available (survives offset clamping),
        // otherwise compute from current viewport. Panning resets this.
        if (!this._zoomCenter) {
            this._zoomCenter = {
                x: this.sourceRegion.offsetX + this.sourceRegion.sizeX / 2,
                y: this.sourceRegion.offsetY + this.sourceRegion.sizeY / 2,
            };
        }
        const cx = this._zoomCenter.x;
        const cy = this._zoomCenter.y;

        // Preserve current aspect ratio through zoom
        const aspect = this.sourceRegion.sizeX / this.sourceRegion.sizeY;

        let newSizeX = Math.round(this.sourceRegion.sizeX * factor);
        let newSizeY = Math.round(this.sourceRegion.sizeY * factor);

        // Clamp both axes
        newSizeX = Math.max(8, Math.min(APP.WORLD_SIZE.x, newSizeX));
        newSizeY = Math.max(8, Math.min(APP.WORLD_SIZE.y, newSizeY));

        // Re-enforce aspect ratio after clamping (let the tighter clamp win)
        const actualAspect = newSizeX / newSizeY;
        if (Math.abs(actualAspect - aspect) > 0.01) {
            if (actualAspect > aspect) {
                newSizeX = Math.round(newSizeY * aspect);
            } else {
                newSizeY = Math.round(newSizeX / aspect);
            }
        }

        // Center on the stored zoom center, then clamp offset to world bounds
        let newOffsetX = Math.round(cx - newSizeX / 2);
        let newOffsetY = Math.round(cy - newSizeY / 2);

        newOffsetX = Math.max(0, Math.min(APP.WORLD_SIZE.x - newSizeX, newOffsetX));
        newOffsetY = Math.max(0, Math.min(APP.WORLD_SIZE.y - newSizeY, newOffsetY));

        this.sourceRegion.offsetX = newOffsetX;
        this.sourceRegion.offsetY = newOffsetY;
        this.sourceRegion.sizeX = newSizeX;
        this.sourceRegion.sizeY = newSizeY;
        this.viewportSize.x = newSizeX;
        this.viewportSize.y = newSizeY;

        this.fractionalOffsetX = 0;
        this.fractionalOffsetY = 0;

        log.info('Zoom applied:', { factor, size: [newSizeX, newSizeY], aspect: aspect.toFixed(2) });
    }

    // ====================================================================
    // KEYBOARD NAVIGATION
    // ====================================================================

    /**
     * Register keydown/keyup listeners for arrow-key panning and +/- zoom.
     */
    setupKeyboardControls() {
        document.addEventListener('keydown', (e) => {
            // Suppress geographic navigation when a UI control has focus
            // (prevents arrow keys from simultaneously navigating dropdowns AND panning)
            const tag = document.activeElement?.tagName;
            if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || document.activeElement?.isContentEditable)
                return;
            this.keys[e.key] = true;
        });
        document.addEventListener('keyup', (e) => {
            this.keys[e.key] = false;
        });
    }

    /**
     * Called every frame. Processes arrow keys and zoom keys,
     * triggers recreateTexture when viewport changes.
     * @param {Function} [onNavUpdate] - Optional extra callback after navigation update
     */
    processKeyboardInput(onNavUpdate) {
        const APP = this.APP;
        let needsUpdate = false;

        if (this.keys['ArrowRight']) {
            this.fractionalOffsetX += this.moveSpeed;
            this.keys['ArrowRight'] = false;
            this._zoomCenter = null; // panning resets zoom center
        }
        if (this.keys['ArrowLeft']) {
            this.fractionalOffsetX -= this.moveSpeed;
            this.keys['ArrowLeft'] = false;
            this._zoomCenter = null;
        }
        if (this.keys['ArrowUp']) {
            this.fractionalOffsetY += this.moveSpeed;
            this.keys['ArrowUp'] = false;
            this._zoomCenter = null;
        }
        if (this.keys['ArrowDown']) {
            this.fractionalOffsetY -= this.moveSpeed;
            this.keys['ArrowDown'] = false;
            this._zoomCenter = null;
        }

        if (Math.abs(this.fractionalOffsetX) >= 1.0) {
            const integerOffset = Math.floor(Math.abs(this.fractionalOffsetX)) * Math.sign(this.fractionalOffsetX);
            this.sourceRegion.offsetX = Math.max(
                0,
                Math.min(APP.WORLD_SIZE.x - this.sourceRegion.sizeX, this.sourceRegion.offsetX + integerOffset)
            );
            this.fractionalOffsetX -= integerOffset;
            needsUpdate = true;
        }

        if (Math.abs(this.fractionalOffsetY) >= 1.0) {
            const integerOffset = Math.floor(Math.abs(this.fractionalOffsetY)) * Math.sign(this.fractionalOffsetY);
            this.sourceRegion.offsetY = Math.max(
                0,
                Math.min(APP.WORLD_SIZE.y - this.sourceRegion.sizeY, this.sourceRegion.offsetY + integerOffset)
            );
            this.fractionalOffsetY -= integerOffset;
            needsUpdate = true;
        }

        if (this.keys['+'] || this.keys['='] || this.keys['NumpadAdd']) {
            this.zoomViewport(0.8);
            this.keys['+'] = this.keys['='] = this.keys['NumpadAdd'] = false;
            needsUpdate = true;
        }
        if (this.keys['-'] || this.keys['_'] || this.keys['NumpadSubtract']) {
            this.zoomViewport(1.25);
            this.keys['-'] = this.keys['_'] = this.keys['NumpadSubtract'] = false;
            needsUpdate = true;
        }

        if (needsUpdate) {
            this.recreateTexture();
            if (onNavUpdate) onNavUpdate();
        }
    }
}
