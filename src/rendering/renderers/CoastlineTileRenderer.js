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
const SPHERE_RADIUS = 1.01; // Slightly above unit sphere, matches CoastlineRenderer

export class CoastlineTileRenderer {
    constructor(scene) {
        this.scene = scene;

        // Planar group
        this.groupPlanar = new THREE.Group();
        this.groupPlanar.name = 'coastlines-hd-planar';
        this.scene.add(this.groupPlanar);

        // Spherical group
        this.groupSpherical = new THREE.Group();
        this.groupSpherical.name = 'coastlines-hd-spherical';
        this.groupSpherical.visible = false;
        this.scene.add(this.groupSpherical);

        this.visible = false;
        this.projection = 'planar';
        this.opacity = 0.9;
        this.color = 0xffffff;
        this.planarYOffset = 0.251;
        this.camera = null;

        // Viewport state
        this.viewport = { lonMin: -180, lonMax: 180, latMin: -90, latMax: 90 };
        this.meshScale = { x: 1, z: 1 };

        // Tile cache: "z/x/y" -> { lines: [...], fetching: bool }
        this._tileCache = new Map();
        this._loadedTileKeys = new Set(); // tiles currently rendered
        this._currentZoom = 0;
        this._planarMaterial = null;
        this._sphericalMaterial = null;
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
        this.groupPlanar.position.y = offset;
    }

    setProjection(mode) {
        this.projection = mode;
        this._updateVisibility();
        if (this.visible) this._loadVisibleTiles();
    }

    setCamera(camera) {
        this.camera = camera;
    }

    setVisible(visible) {
        this.visible = visible;
        this._updateVisibility();
        if (visible) this._loadVisibleTiles();
    }

    _updateVisibility() {
        this.groupPlanar.visible = this.visible && this.projection === 'planar';
        this.groupSpherical.visible = this.visible && this.projection === 'spherical';
    }

    setOpacity(opacity) {
        this.opacity = opacity;
        if (this._planarMaterial) this._planarMaterial.opacity = opacity;
        if (this._sphericalMaterial) this._sphericalMaterial.uniforms.baseOpacity.value = opacity;
    }

    setColor(color) {
        this.color = color;
        if (this._planarMaterial) this._planarMaterial.color.set(color);
        if (this._sphericalMaterial) this._sphericalMaterial.uniforms.color.value.set(color);
    }

    // ====================================================================
    // TILE LOADING
    // ====================================================================

    _loadVisibleTiles() {
        if (!this.visible) return;

        const { lonMin, lonMax, latMin, latMax } = this.viewport;
        const lonRange = lonMax - lonMin;

        // For spherical mode: use z=3 for the whole globe
        // For planar mode: skip HD tiles for very wide viewports
        if (this.projection === 'planar' && lonRange > 90) {
            this._clearRendered();
            return;
        }

        const z =
            this.projection === 'spherical'
                ? 3 // fixed z3 for spherical (32 tiles, simplified — keeps WebGL manageable)
                : Math.max(3, zoomForViewport(lonRange));
        this._currentZoom = z;

        // Compute which tiles overlap the viewport (or all tiles for spherical)
        const nx = 2 ** z;
        const ny = 2 ** (z - 1);
        let txMin, txMax, tyMin, tyMax;
        if (this.projection === 'spherical') {
            // Load all tiles for the globe
            txMin = 0;
            txMax = nx - 1;
            tyMin = 0;
            tyMax = ny - 1;
        } else {
            txMin = Math.max(0, Math.floor(((lonMin + 180) / 360) * nx));
            txMax = Math.min(nx - 1, Math.floor(((lonMax + 180) / 360) * nx));
            tyMin = Math.max(0, Math.floor(((90 - latMax) / 180) * ny));
            tyMax = Math.min(ny - 1, Math.floor(((90 - latMin) / 180) * ny));
        }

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
        this._clearRendered();
        if (!this.visible) return;

        if (this.projection === 'spherical') {
            this._rebuildSpherical();
        } else {
            this._rebuildPlanar();
        }
    }

    _rebuildPlanar() {
        if (!this._planarMaterial) {
            this._planarMaterial = new THREE.LineBasicMaterial({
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
                    const normX = (lon - lonMin) / lonRange;
                    const normY = (latMax - lat) / latRange;

                    if (normX >= -epsilon && normX <= 1 + epsilon && normY >= -epsilon && normY <= 1 + epsilon) {
                        segment.push(new THREE.Vector3((normX - 0.5) * scaleX, 0, (normY - 0.5) * scaleZ));
                    } else {
                        if (segment.length >= 2) {
                            const geom = new THREE.BufferGeometry().setFromPoints(segment);
                            this.groupPlanar.add(new THREE.Line(geom, this._planarMaterial));
                            lineCount++;
                        }
                        segment = [];
                    }
                }
                if (segment.length >= 2) {
                    const geom = new THREE.BufferGeometry().setFromPoints(segment);
                    this.groupPlanar.add(new THREE.Line(geom, this._planarMaterial));
                    lineCount++;
                }
            }
        }

        this.groupPlanar.position.y = this.planarYOffset;
        if (lineCount > 0) log.info(`HD planar: ${lineCount} segments (z${this._currentZoom})`);
    }

    _rebuildSpherical() {
        if (!this._sphericalMaterial) {
            this._sphericalMaterial = new THREE.ShaderMaterial({
                uniforms: {
                    color: { value: new THREE.Color(this.color) },
                    baseOpacity: { value: this.opacity },
                    cameraPosition: { value: this.camera ? this.camera.position.clone() : new THREE.Vector3() },
                },
                vertexShader: `
                    varying vec3 vPosition;
                    varying vec3 vViewDirection;
                    void main() {
                        vPosition = position;
                        vec4 wp = modelMatrix * vec4(position, 1.0);
                        vViewDirection = normalize(cameraPosition - wp.xyz);
                        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
                    }
                `,
                fragmentShader: `
                    uniform vec3 color;
                    uniform float baseOpacity;
                    varying vec3 vPosition;
                    varying vec3 vViewDirection;
                    void main() {
                        vec3 normal = normalize(vPosition);
                        float facing = dot(normal, vViewDirection);
                        float opacity = mix(0.05, baseOpacity, smoothstep(-1.0, 0.5, facing));
                        gl_FragColor = vec4(color, opacity);
                    }
                `,
                transparent: true,
                depthTest: false,
                depthWrite: false,
            });
        }

        let lineCount = 0;
        const DEG2RAD = Math.PI / 180;

        for (const key of this._loadedTileKeys) {
            const cached = this._tileCache.get(key);
            if (!cached || !cached.lines || cached.fetching) continue;

            for (const lineString of cached.lines) {
                const points = [];
                for (const [lon, lat] of lineString) {
                    const lonRad = lon * DEG2RAD;
                    const latRad = lat * DEG2RAD;
                    points.push(
                        new THREE.Vector3(
                            SPHERE_RADIUS * Math.cos(latRad) * Math.sin(lonRad),
                            SPHERE_RADIUS * Math.sin(latRad),
                            SPHERE_RADIUS * Math.cos(latRad) * Math.cos(lonRad)
                        )
                    );
                }
                if (points.length >= 2) {
                    const geom = new THREE.BufferGeometry().setFromPoints(points);
                    this.groupSpherical.add(new THREE.Line(geom, this._sphericalMaterial));
                    lineCount++;
                }
            }
        }

        if (lineCount > 0) log.info(`HD spherical: ${lineCount} segments (z${this._currentZoom})`);
    }

    _clearRendered() {
        for (const grp of [this.groupPlanar, this.groupSpherical]) {
            while (grp.children.length > 0) {
                const child = grp.children[0];
                child.geometry?.dispose();
                grp.remove(child);
            }
        }
    }

    // ====================================================================
    // CLEANUP
    // ====================================================================

    dispose() {
        this._clearRendered();
        if (this._planarMaterial) {
            this._planarMaterial.dispose();
            this._planarMaterial = null;
        }
        if (this._sphericalMaterial) {
            this._sphericalMaterial.dispose();
            this._sphericalMaterial = null;
        }
        this._tileCache.clear();
        this._loadedTileKeys.clear();
        if (this.groupPlanar.parent) this.groupPlanar.parent.remove(this.groupPlanar);
        if (this.groupSpherical.parent) this.groupSpherical.parent.remove(this.groupSpherical);
        clearTimeout(this._updateTimer);
        log.info('CoastlineTileRenderer disposed');
    }
}

export default CoastlineTileRenderer;
