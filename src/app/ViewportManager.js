/**
 * ViewportManager.js — Shared viewport state, texture creation, mesh scaling,
 * coordinate helpers, and keyboard navigation.
 *
 * Used by both prism-app.html and spin-off generated HTML so that viewport
 * logic is never duplicated.
 *
 * @license MIT
 */

import * as THREE from 'three';
import { createLogger } from '../utils/Logger.js';

const log = createLogger('ViewportManager');

export class ViewportManager {
    /**
     * @param {Object} APP - The global APP state object
     */
    constructor(APP) {
        this.APP = APP;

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
        const APP = this.APP;
        APP.fractionalOffsetX = 0.0;
        APP.fractionalOffsetY = 0.0;
        APP._zoomCenter = null; // new viewport resets zoom center

        const x0 = this.lonToX(lonMin);
        const x1 = this.lonToX(lonMax);
        const yTop = this.latToY(latMax);
        const yBottom = this.latToY(latMin);
        const xMin = Math.min(x0, x1);
        const xMax = Math.max(x0, x1);
        const yMin = Math.min(yTop, yBottom);
        const yMax = Math.max(yTop, yBottom);

        APP.sourceRegion.offsetX = xMin;
        APP.sourceRegion.offsetY = yMin;
        APP.sourceRegion.offsetZ = 0;
        APP.sourceRegion.sizeX = Math.max(1, xMax - xMin);
        APP.sourceRegion.sizeY = Math.max(1, yMax - yMin);
        APP.sourceRegion.sizeZ = APP.WORLD_SIZE.z;

        APP.viewportSize.x = APP.sourceRegion.sizeX;
        APP.viewportSize.y = APP.sourceRegion.sizeY;
        APP.viewportSize.z = APP.sourceRegion.sizeZ;

        log.info('Viewport set:', {
            lon: [lonMin, lonMax],
            lat: [latMin, latMax],
            offset: [APP.sourceRegion.offsetX, APP.sourceRegion.offsetY],
            size: [APP.viewportSize.x, APP.viewportSize.y, APP.viewportSize.z],
        });
    }

    /**
     * Extract the current viewport subset from full world data.
     * @returns {Float32Array|null}
     */
    extractViewportData() {
        const APP = this.APP;
        if (!APP.worldData) return null;

        const { offsetX, offsetY, offsetZ, sizeX, sizeY, sizeZ } = APP.sourceRegion;
        const data = new Float32Array(sizeX * sizeY * sizeZ);

        for (let z = 0; z < sizeZ; z++) {
            for (let y = 0; y < sizeY; y++) {
                for (let x = 0; x < sizeX; x++) {
                    const srcX = offsetX + x;
                    const srcY = offsetY + y;
                    const srcZ = offsetZ + z;
                    const srcIdx = srcZ * APP.WORLD_SIZE.x * APP.WORLD_SIZE.y + srcY * APP.WORLD_SIZE.x + srcX;
                    const dstIdx = z * sizeX * sizeY + y * sizeX + x;
                    data[dstIdx] = APP.worldData[srcIdx] || 0;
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
        const APP = this.APP;
        if (!APP.worldData || !APP.volumeRenderer) return;

        const viewportData = this.extractViewportData();
        if (!viewportData) return;

        APP.volumeTexture = new THREE.Data3DTexture(
            viewportData,
            APP.viewportSize.x,
            APP.viewportSize.y,
            APP.viewportSize.z
        );
        APP.volumeTexture.format = THREE.RedFormat;
        APP.volumeTexture.type = THREE.FloatType;
        APP.volumeTexture.minFilter = THREE.LinearFilter;
        APP.volumeTexture.magFilter = THREE.LinearFilter;
        APP.volumeTexture.unpackAlignment = 1;
        APP.volumeTexture.needsUpdate = true;

        APP.volumeRenderer.setVolumeTexture(APP.volumeTexture);

        // Scale volume mesh and sync dependent layers
        this.updateMeshScale();
        if (this.onViewportChanged) this.onViewportChanged();

        log.info('Texture recreated:', APP.viewportSize);
    }

    // ====================================================================
    // MESH SCALE
    // ====================================================================

    /**
     * Scale volume mesh based on viewport geographic aspect ratio.
     */
    updateMeshScale() {
        const APP = this.APP;
        if (!APP.volumeRenderer || !APP.volumeRenderer.meshPlanar) return;

        const currentLonMin = this.xToLon(APP.sourceRegion.offsetX);
        const currentLonMax = this.xToLon(APP.sourceRegion.offsetX + APP.sourceRegion.sizeX - 1);
        const currentLatMax = this.yToLat(APP.sourceRegion.offsetY);
        const currentLatMin = this.yToLat(APP.sourceRegion.offsetY + APP.sourceRegion.sizeY - 1);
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

        APP.volumeRenderer.meshPlanar.scale.set(scaleX, scaleZ, APP.VOLUME_SCALE.y);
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
        if (!APP._zoomCenter) {
            APP._zoomCenter = {
                x: APP.sourceRegion.offsetX + APP.sourceRegion.sizeX / 2,
                y: APP.sourceRegion.offsetY + APP.sourceRegion.sizeY / 2,
            };
        }
        const cx = APP._zoomCenter.x;
        const cy = APP._zoomCenter.y;

        // Preserve current aspect ratio through zoom
        const aspect = APP.sourceRegion.sizeX / APP.sourceRegion.sizeY;

        let newSizeX = Math.round(APP.sourceRegion.sizeX * factor);
        let newSizeY = Math.round(APP.sourceRegion.sizeY * factor);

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

        APP.sourceRegion.offsetX = newOffsetX;
        APP.sourceRegion.offsetY = newOffsetY;
        APP.sourceRegion.sizeX = newSizeX;
        APP.sourceRegion.sizeY = newSizeY;
        APP.viewportSize.x = newSizeX;
        APP.viewportSize.y = newSizeY;

        APP.fractionalOffsetX = 0;
        APP.fractionalOffsetY = 0;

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
            this.APP.keys[e.key] = true;
        });
        document.addEventListener('keyup', (e) => {
            this.APP.keys[e.key] = false;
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

        if (APP.keys['ArrowRight']) {
            APP.fractionalOffsetX += APP.moveSpeed;
            APP.keys['ArrowRight'] = false;
            APP._zoomCenter = null; // panning resets zoom center
        }
        if (APP.keys['ArrowLeft']) {
            APP.fractionalOffsetX -= APP.moveSpeed;
            APP.keys['ArrowLeft'] = false;
            APP._zoomCenter = null;
        }
        if (APP.keys['ArrowUp']) {
            APP.fractionalOffsetY += APP.moveSpeed;
            APP.keys['ArrowUp'] = false;
            APP._zoomCenter = null;
        }
        if (APP.keys['ArrowDown']) {
            APP.fractionalOffsetY -= APP.moveSpeed;
            APP.keys['ArrowDown'] = false;
            APP._zoomCenter = null;
        }

        if (Math.abs(APP.fractionalOffsetX) >= 1.0) {
            const integerOffset = Math.floor(Math.abs(APP.fractionalOffsetX)) * Math.sign(APP.fractionalOffsetX);
            APP.sourceRegion.offsetX = Math.max(
                0,
                Math.min(APP.WORLD_SIZE.x - APP.sourceRegion.sizeX, APP.sourceRegion.offsetX + integerOffset)
            );
            APP.fractionalOffsetX -= integerOffset;
            needsUpdate = true;
        }

        if (Math.abs(APP.fractionalOffsetY) >= 1.0) {
            const integerOffset = Math.floor(Math.abs(APP.fractionalOffsetY)) * Math.sign(APP.fractionalOffsetY);
            APP.sourceRegion.offsetY = Math.max(
                0,
                Math.min(APP.WORLD_SIZE.y - APP.sourceRegion.sizeY, APP.sourceRegion.offsetY + integerOffset)
            );
            APP.fractionalOffsetY -= integerOffset;
            needsUpdate = true;
        }

        if (APP.keys['+'] || APP.keys['='] || APP.keys['NumpadAdd']) {
            this.zoomViewport(0.8);
            APP.keys['+'] = APP.keys['='] = APP.keys['NumpadAdd'] = false;
            needsUpdate = true;
        }
        if (APP.keys['-'] || APP.keys['_'] || APP.keys['NumpadSubtract']) {
            this.zoomViewport(1.25);
            APP.keys['-'] = APP.keys['_'] = APP.keys['NumpadSubtract'] = false;
            needsUpdate = true;
        }

        if (needsUpdate) {
            this.recreateTexture();
            if (onNavUpdate) onNavUpdate();
        }
    }
}
