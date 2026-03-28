/**
 * CoastlineTileRenderer.js — Tiled HD coastline renderer.
 *
 * Loads coastline tiles on demand based on the current viewport.
 * Tile scheme: data/CoastlinesHD/tiles/{z}/{x}/{y}.json
 * Each tile is a JSON array of linestrings: [[[lon,lat], ...], ...]
 *
 * Uses the same rendering approach as CoastlineRenderer (THREE.Line objects
 * in a group, viewport clipping with segment splitting).
 *
 * @license MIT
 */

import * as THREE from 'three';
import { createLogger } from '../../utils/Logger.js';

const log = createLogger('CoastlineTileRenderer');

const TILE_BASE_URL = 'data/CoastlinesHD/tiles';

/**
 * Determine the best tile zoom for a given viewport longitude range.
 * Tiles at zoom z cover 360/2^z degrees of longitude each.
 * We pick the zoom where ~4-8 tiles span the viewport width.
 */
function zoomForViewport(lonRange) {
    // Target: each tile covers roughly 1/5 of the viewport width
    for (let z = 9; z >= 0; z--) {
        const tileLonSpan = 360 / 2 ** z;
        if (tileLonSpan >= lonRange / 6) return z;
    }
    return 0;
}

/**
 * CoastlineTileRenderer
 */
export class CoastlineTileRenderer {
    constructor(scene) {
        this.scene = scene;
        this.group = new THREE.Group();
        this.group.name = 'coastlines-hd';
        this.scene.add(this.group);

        this.visible = false;
        this.opacity = 0.9;
        this.color = 0xffffff;
        this.planarYOffset = 0.251;

        // Viewport state
        this.viewport = { lonMin: -180, lonMax: 180, latMin: -90, latMax: 90 };
        this.meshScale = { x: 1, z: 1 };

        // Tile cache: "z/x/y" -> { lines: [...], fetching: bool }
        this._tileCache = new Map();
        this._loadedTileKeys = new Set(); // tiles currently rendered
        this._currentZoom = 0;
        this._material = null;
        this._disposables = [];

        // Debounce viewport updates
        this._updateTimer = null;

        log.info('CoastlineTileRenderer created');
    }

    // ====================================================================
    // VIEWPORT & RENDERING
    // ====================================================================

    setViewport(lonMin, lonMax, latMin, latMax) {
        this.viewport = { lonMin, lonMax, latMin, latMax };
        // Debounce tile loading (viewport changes rapidly during pan)
        clearTimeout(this._updateTimer);
        this._updateTimer = setTimeout(() => this._loadVisibleTiles(), 100);
    }

    setMeshScale(x, z) {
        this.meshScale = { x, z };
        this._rebuildGeometry();
    }

    setPlanarYOffset(offset) {
        this.planarYOffset = offset;
        this.group.position.y = offset;
    }

    setVisible(visible) {
        this.visible = visible;
        this.group.visible = visible;
        if (visible) this._loadVisibleTiles();
    }

    setOpacity(opacity) {
        this.opacity = opacity;
        if (this._material) this._material.opacity = opacity;
    }

    setColor(color) {
        this.color = color;
        if (this._material) this._material.color.set(color);
    }

    // ====================================================================
    // TILE LOADING
    // ====================================================================

    _loadVisibleTiles() {
        if (!this.visible) return;

        const { lonMin, lonMax, latMin, latMax } = this.viewport;
        const lonRange = lonMax - lonMin;

        // Skip HD tiles for very wide viewports — too many tiles, use base coastlines
        if (lonRange > 90) {
            this._clearRendered();
            return;
        }

        const z = Math.max(3, zoomForViewport(lonRange)); // min z=3 for HD
        this._currentZoom = z;

        // Compute which tiles overlap the viewport
        const nx = 2 ** z;
        const ny = 2 ** (z - 1);
        const txMin = Math.max(0, Math.floor(((lonMin + 180) / 360) * nx));
        const txMax = Math.min(nx - 1, Math.floor(((lonMax + 180) / 360) * nx));
        const tyMin = Math.max(0, Math.floor(((90 - latMax) / 180) * ny));
        const tyMax = Math.min(ny - 1, Math.floor(((90 - latMin) / 180) * ny));

        const neededKeys = new Set();
        for (let tx = txMin; tx <= txMax; tx++) {
            for (let ty = tyMin; ty <= tyMax; ty++) {
                neededKeys.add(`${z}/${tx}/${ty}`);
            }
        }

        // Remove tiles that are no longer needed
        for (const key of this._loadedTileKeys) {
            if (!neededKeys.has(key)) {
                this._loadedTileKeys.delete(key);
            }
        }

        // Fetch missing tiles
        for (const key of neededKeys) {
            if (this._tileCache.has(key)) {
                // Already cached — just make sure it's rendered
                if (!this._loadedTileKeys.has(key)) {
                    this._loadedTileKeys.add(key);
                }
            } else {
                this._fetchTile(key);
            }
        }

        // Rebuild geometry from all loaded tiles
        this._rebuildGeometry();
    }

    async _fetchTile(key) {
        if (this._tileCache.has(key)) return;

        // Mark as fetching (prevent duplicate requests)
        this._tileCache.set(key, { lines: null, fetching: true });

        const url = `${TILE_BASE_URL}/${key}.json`;
        try {
            const resp = await fetch(url);
            if (!resp.ok) {
                // Tile doesn't exist (empty ocean area) — cache as empty
                this._tileCache.set(key, { lines: [], fetching: false });
                return;
            }
            const lines = await resp.json();
            this._tileCache.set(key, { lines, fetching: false });
            this._loadedTileKeys.add(key);
            // Rebuild if this tile's zoom matches current zoom
            if (key.startsWith(`${this._currentZoom}/`)) {
                this._rebuildGeometry();
            }
        } catch (err) {
            log.warn(`Failed to fetch tile ${key}:`, err.message);
            this._tileCache.set(key, { lines: [], fetching: false });
        }
    }

    // ====================================================================
    // GEOMETRY
    // ====================================================================

    _rebuildGeometry() {
        // Clear existing
        this._clearRendered();

        if (!this.visible) return;

        // Ensure material exists
        if (!this._material) {
            this._material = new THREE.LineBasicMaterial({
                color: this.color,
                transparent: true,
                opacity: this.opacity,
                depthTest: false,
                depthWrite: false,
            });
        }

        const { lonMin, lonMax, latMin, latMax } = this.viewport;
        const lonRange = lonMax - lonMin;
        const latRange = latMax - latMin;
        const geoAspect = lonRange / latRange;
        const meshAspect = this.meshScale.x / this.meshScale.z;

        let scaleX, scaleZ;
        if (geoAspect > meshAspect) {
            scaleX = this.meshScale.x;
            scaleZ = scaleX / geoAspect;
        } else {
            scaleZ = this.meshScale.z;
            scaleX = scaleZ * geoAspect;
        }

        const epsilon = 0.001;
        let lineCount = 0;

        for (const key of this._loadedTileKeys) {
            const cached = this._tileCache.get(key);
            if (!cached || !cached.lines || cached.fetching) continue;

            for (const lineString of cached.lines) {
                let segment = [];
                for (const [lon, lat] of lineString) {
                    // Normalize to viewport
                    const normX = (lon - lonMin) / lonRange;
                    const normY = (latMax - lat) / latRange;

                    if (normX >= -epsilon && normX <= 1 + epsilon && normY >= -epsilon && normY <= 1 + epsilon) {
                        const x = (normX - 0.5) * scaleX;
                        const z = (normY - 0.5) * scaleZ;
                        segment.push(new THREE.Vector3(x, 0, z));
                    } else {
                        // Outside viewport — flush segment
                        if (segment.length >= 2) {
                            const geom = new THREE.BufferGeometry().setFromPoints(segment);
                            const line = new THREE.Line(geom, this._material);
                            line.renderOrder = 10;
                            this.group.add(line);
                            lineCount++;
                        }
                        segment = [];
                    }
                }
                if (segment.length >= 2) {
                    const geom = new THREE.BufferGeometry().setFromPoints(segment);
                    const line = new THREE.Line(geom, this._material);
                    line.renderOrder = 10;
                    this.group.add(line);
                    lineCount++;
                }
            }
        }

        this.group.position.y = this.planarYOffset;
        if (lineCount > 0) {
            log.info(
                `HD coastlines: ${lineCount} segments from ${this._loadedTileKeys.size} tiles (z${this._currentZoom})`
            );
        }
    }

    _clearRendered() {
        while (this.group.children.length > 0) {
            const child = this.group.children[0];
            child.geometry?.dispose();
            this.group.remove(child);
        }
    }

    // ====================================================================
    // CLEANUP
    // ====================================================================

    dispose() {
        this._clearRendered();
        if (this._material) {
            this._material.dispose();
            this._material = null;
        }
        this._tileCache.clear();
        this._loadedTileKeys.clear();
        if (this.group.parent) this.group.parent.remove(this.group);
        clearTimeout(this._updateTimer);
        log.info('CoastlineTileRenderer disposed');
    }
}

export default CoastlineTileRenderer;
