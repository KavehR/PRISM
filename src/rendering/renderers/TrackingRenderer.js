/**
 * TrackingRenderer.js - GPS tracking trajectory renderer
 *
 * Renders tracking data (bird migrations, vehicle paths, etc.) with:
 * - THREE.Line for standard trajectories
 * - Line2 (fat lines) for quality rendering
 * - THREE.Points for position dots
 * - CSS2DObject for animated markers with SVG icons
 * - Progressive animation support
 */

import * as THREE from 'three';
import { Line2 } from 'three/addons/lines/Line2.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { BaseRenderer, RendererState } from './BaseRenderer.js';
import { TrackingDataLoader, TRACK_COLOR_PALETTE } from '../../data/loaders/TrackingDataLoader.js';
import { eventBus } from '../../utils/EventBus.js';
import { createLogger } from '../../utils/Logger.js';

const log = createLogger('TrackingRenderer');

// Maximum points per trajectory line
const MAX_TRAJECTORY_POINTS = 10000;

// Spherical surface radius — slightly above coastlines (1.01) to avoid z-fighting
const SPHERICAL_TRACKING_RADIUS = 1.015;

/**
 * TrackingRenderer - GPS tracking visualization
 */
export class TrackingRenderer extends BaseRenderer {
    /**
     * Create a TrackingRenderer
     * @param {THREE.Scene} scene - Three.js scene
     * @param {Object} options - Configuration options
     */
    constructor(scene, options = {}) {
        super('tracking', scene, options);

        // Data loader
        this.dataLoader = new TrackingDataLoader(options.loaderOptions);

        // Viewport in geographic coordinates (synced from app)
        this.viewport = options.viewport || { lonMin: -180, lonMax: 180, latMin: -90, latMax: 90 };

        // Scene mesh scale matching volume/coastline scale
        this.meshScale = options.meshScale || { x: 0.5, z: 0.5 };

        // Y offset for tracking points (just above GEBCO DEM surface)
        this.yOffset = options.yOffset || 0.252;

        // Projection mode: 'planar' or 'spherical'
        this.projection = options.projection || 'planar';

        // Animation state
        this.currentProgress = 0;
        this.isPlaying = false;
        this.animationSpeed = 1.0;
        this.animationDuration = 45; // seconds
        this.animationStartTime = 0;
        this.showAllCampaigns = true; // Sync mode vs chronological

        // Rendering options
        this.useLine2 = false; // Use fat lines
        this.lineWidth = 2; // Line width for Line2
        this.showDots = true; // Show position dots
        this.dotSize = 6; // Dot size
        this.drawSmoothing = 5; // Max points per frame during animation

        // Skip smoothing flag for slider dragging
        this.skipSmoothing = false;

        // Render objects storage
        this.trajectoryLines = {}; // THREE.Line objects
        this.line2Objects = {}; // Line2 objects
        this.positionDots = {}; // THREE.Points objects
        this.markers = {}; // CSS2DObject markers

        // Visible points cache for smooth animation
        this.visiblePointsCache = {};

        // Data loaded flag
        this.dataLoaded = false;

        log.info('TrackingRenderer created');
    }

    /**
     * Initialize the renderer
     */
    init() {
        this.initBase();
        this.state = RendererState.READY;
        log.info('TrackingRenderer initialized');
    }

    /**
     * Load tracking data from CSV URL
     * @param {string} url - CSV file URL
     * @param {Object} [columnMapping] - Custom column mapping
     * @returns {Promise<boolean>}
     */
    async loadData(url, columnMapping = null) {
        if (columnMapping) {
            this.dataLoader.columnMapping = {
                ...this.dataLoader.columnMapping,
                ...columnMapping,
            };
        }

        const success = await this.dataLoader.load(url);

        if (success) {
            this.dataLoaded = true;
            this._createVisualizationObjects();
            log.info('Tracking data loaded and visualization created');
        }

        return success;
    }

    /**
     * Create visualization objects for all individuals
     * @private
     */
    _createVisualizationObjects() {
        const individuals = this.dataLoader.getDataByIndividual();
        const colors = this.dataLoader.getIndividualColors();

        for (const key in individuals) {
            const color = colors[key];
            this._createTrajectoryLine(key, color);
            this._createPositionDots(key, color);
            this._createMarker(key, color);
        }
    }

    /**
     * Create trajectory line for an individual
     * @param {string} key - Individual key
     * @param {string} color - Hex color
     * @private
     */
    _createTrajectoryLine(key, color) {
        const individual = this.dataLoader.dataByIndividual[key];
        const maxPoints = Math.min(individual.records.length, MAX_TRAJECTORY_POINTS);

        // Standard THREE.Line — pre-fill with first record position to avoid (0,0,0) artifacts
        const geometry = new THREE.BufferGeometry();
        const positions = new Float32Array(maxPoints * 3);
        if (individual.records.length > 0) {
            const r = individual.records[0];
            const p = this._latLonToScene(r.lat, r.lon, r.alt);
            for (let i = 0; i < maxPoints; i++) {
                positions[i * 3] = p.x;
                positions[i * 3 + 1] = p.y;
                positions[i * 3 + 2] = p.z;
            }
        }
        geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        geometry.setDrawRange(0, 0);

        const material = new THREE.LineBasicMaterial({
            color: new THREE.Color(color),
            transparent: true,
            opacity: 0.8,
            depthWrite: false,
            depthTest: false,
        });

        const line = new THREE.Line(geometry, material);
        line.renderOrder = 10;
        line.visible = false;
        this.addToScene(line);

        this.trajectoryLines[key] = {
            line,
            geometry,
            material,
            positionAttribute: geometry.getAttribute('position'),
        };

        // Line2 (fat lines)
        const line2Geometry = new LineGeometry();
        const line2Material = new LineMaterial({
            color: new THREE.Color(color).getHex(),
            linewidth: this.lineWidth,
            transparent: true,
            opacity: 0.8,
            depthWrite: false,
            depthTest: false,
            worldUnits: false,
        });
        line2Material.resolution.set(window.innerWidth, window.innerHeight);

        const line2 = new Line2(line2Geometry, line2Material);
        // Note: computeLineDistances() is called in updatePositions() after positions are set
        line2.renderOrder = 10;
        line2.visible = false;
        this.addToScene(line2);

        this.line2Objects[key] = {
            line: line2,
            geometry: line2Geometry,
            material: line2Material,
        };

        this.trackDisposable(geometry);
        this.trackDisposable(material);
        this.trackDisposable(line2Geometry);
        this.trackDisposable(line2Material);
    }

    /**
     * Create position dots for an individual
     * @param {string} key - Individual key
     * @param {string} color - Hex color
     * @private
     */
    _createPositionDots(key, color) {
        const individual = this.dataLoader.dataByIndividual[key];
        const maxPoints = Math.min(individual.records.length, MAX_TRAJECTORY_POINTS);

        // Pre-fill with first record position to avoid (0,0,0) artifacts
        const geometry = new THREE.BufferGeometry();
        const positions = new Float32Array(maxPoints * 3);
        if (individual.records.length > 0) {
            const r = individual.records[0];
            const p = this._latLonToScene(r.lat, r.lon, r.alt);
            for (let i = 0; i < maxPoints; i++) {
                positions[i * 3] = p.x;
                positions[i * 3 + 1] = p.y;
                positions[i * 3 + 2] = p.z;
            }
        }
        geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        geometry.setDrawRange(0, 0);

        const material = new THREE.PointsMaterial({
            color: new THREE.Color(color),
            size: this.dotSize,
            transparent: true,
            opacity: 0.9,
            depthWrite: false,
            depthTest: false,
            sizeAttenuation: false,
        });

        const points = new THREE.Points(geometry, material);
        points.renderOrder = 11;
        points.visible = false;
        this.addToScene(points);

        this.positionDots[key] = {
            points,
            geometry,
            material,
            positionAttribute: geometry.getAttribute('position'),
        };

        this.trackDisposable(geometry);
        this.trackDisposable(material);
    }

    /**
     * Create CSS2D marker for an individual
     * @param {string} key - Individual key
     * @param {string} color - Hex color
     * @private
     */
    _createMarker(key, color) {
        const individual = this.dataLoader.dataByIndividual[key];

        const div = document.createElement('div');
        div.className = 'tracking-marker';
        div.innerHTML = `
            <svg viewBox="0 0 24 24" width="24" height="24" style="pointer-events:none;">
                <path fill="${color}" d="M23,11.5L19.95,10.37C19.69,9.22 19.04,8.56 19.04,8.56C17.4,6.92 14.82,6.92 13.17,8.56L12,9.73L10.83,8.56C9.18,6.92 6.6,6.92 4.96,8.56C4.96,8.56 4.31,9.22 4.05,10.37L1,11.5L4.05,12.63C4.31,13.78 4.96,14.44 4.96,14.44C6.6,16.08 9.18,16.08 10.83,14.44L12,13.27L13.17,14.44C14.82,16.08 17.4,16.08 19.04,14.44C19.04,14.44 19.69,13.78 19.95,12.63L23,11.5Z"/>
            </svg>
        `;
        div.style.cssText = 'pointer-events: none;';

        const marker = new CSS2DObject(div);
        marker.visible = false;
        // Pre-position at first record to avoid flash at (0,0,0)
        if (individual.records.length > 0) {
            const r = individual.records[0];
            const pos = this._latLonToScene(r.lat, r.lon, r.alt);
            marker.position.copy(pos);
        }
        this.addToScene(marker);

        this.markers[key] = {
            marker,
            element: div,
            individual,
        };
    }

    /**
     * Set viewport in geographic coordinates (synced from app on viewport change)
     * @param {number} lonMin
     * @param {number} lonMax
     * @param {number} latMin
     * @param {number} latMax
     */
    setViewport(lonMin, lonMax, latMin, latMax) {
        this.viewport = { lonMin, lonMax, latMin, latMax };
    }

    /**
     * Set mesh scale matching volume/coastline scale
     * @param {number} x
     * @param {number} z
     */
    setMeshScale(x, z) {
        this.meshScale = { x, z };
    }

    /**
     * Set Y offset for tracking points
     * @param {number} y
     */
    setYOffset(y) {
        this.yOffset = y;
    }

    /**
     * Set projection mode and recompute all positions
     * @param {string} mode - 'planar' or 'spherical'
     */
    setProjection(mode) {
        this.projection = mode;
        if (this.dataLoaded) {
            this.updatePositions();
        }
    }

    /**
     * Convert lat/lon to scene position.
     * Planar: viewport-relative [0,1] → scene scale (same as CoastlineRenderer planar)
     * Spherical: lat/lon → sphere surface (same as CoastlineRenderer spherical)
     * @param {number} lat
     * @param {number} lon
     * @param {number} altitude - altitude in meters (unused for now, birds at surface)
     * @returns {THREE.Vector3}
     * @private
     */
    _latLonToScene(lat, lon, altitude) {
        if (this.projection === 'spherical') {
            const lonRad = (lon * Math.PI) / 180;
            const latRad = (lat * Math.PI) / 180;
            const R = SPHERICAL_TRACKING_RADIUS;
            const x = R * Math.cos(latRad) * Math.sin(lonRad);
            const y = R * Math.sin(latRad);
            const z = R * Math.cos(latRad) * Math.cos(lonRad);
            return new THREE.Vector3(x, y, z);
        }

        // Planar: viewport-relative mapping
        const vp = this.viewport;
        const lonRange = vp.lonMax - vp.lonMin;
        const latRange = vp.latMax - vp.latMin;

        const normX = (lon - vp.lonMin) / lonRange;
        const normY = (vp.latMax - lat) / latRange;

        const x = (normX - 0.5) * this.meshScale.x;
        const z = (normY - 0.5) * this.meshScale.z;
        const y = this.yOffset;

        return new THREE.Vector3(x, y, z);
    }

    /**
     * Set animation progress (0-1)
     * @param {number} progress
     */
    setProgress(progress) {
        this.currentProgress = Math.max(0, Math.min(1, progress));
        this._updateVisualization();
    }

    /**
     * Update all positions (call when map pans/zooms)
     */
    updatePositions() {
        if (!this.dataLoaded) return;
        this._updateVisualization();
    }

    /**
     * Update visualization based on current progress
     * @private
     */
    _updateVisualization() {
        if (this.showAllCampaigns) {
            this._updateAllCampaignsSynced();
        } else {
            this._updateChronological();
        }
    }

    /**
     * Update with all campaigns synced (same progress)
     * @private
     */
    _updateAllCampaignsSynced() {
        const individuals = this.dataLoader.dataByIndividual;

        // Stagger budget: max new individuals that can start drawing per frame
        let newStartBudget = this.skipSmoothing ? Infinity : this.drawSmoothing;

        for (const key in individuals) {
            const individual = individuals[key];
            const records = individual.records;
            const trajData = this.trajectoryLines[key];
            const markerData = this.markers[key];

            if (!trajData || !markerData || records.length === 0) continue;

            // Hide if not visible
            if (!individual.visible) {
                trajData.line.visible = false;
                if (this.line2Objects[key]) {
                    this.line2Objects[key].line.visible = false;
                }
                markerData.marker.visible = false;
                this._hidePositionDots(key);
                this.visiblePointsCache[key] = 0;
                continue;
            }

            // Calculate target points based on progress (0 at start = nothing visible)
            const targetPoints =
                this.currentProgress <= 0 ? 0 : Math.max(1, Math.floor(this.currentProgress * records.length));

            // Apply smoothing
            let numPoints;
            const currentVisible = this.visiblePointsCache[key] || 0;
            if (this.skipSmoothing) {
                numPoints = targetPoints;
            } else {
                // Stagger: if this individual hasn't started yet, consume budget
                if (currentVisible === 0 && targetPoints > 0) {
                    if (newStartBudget <= 0) {
                        numPoints = 0; // defer to next frame
                    } else {
                        numPoints = Math.min(targetPoints, this.drawSmoothing);
                        newStartBudget--;
                    }
                } else {
                    numPoints = Math.min(targetPoints, currentVisible + this.drawSmoothing);
                }
            }
            this.visiblePointsCache[key] = numPoints;

            // Calculate visible points
            const visiblePoints = [];
            for (let i = 0; i < numPoints; i++) {
                visiblePoints.push(this._latLonToScene(records[i].lat, records[i].lon, records[i].alt));
            }

            // Update line geometry
            this._updateLineGeometry(key, visiblePoints);

            // Update position dots
            this._updatePositionDots(key, visiblePoints);

            // Update marker position
            if (numPoints > 0) {
                const lastRecord = records[numPoints - 1];
                const pos = this._latLonToScene(lastRecord.lat, lastRecord.lon, lastRecord.alt);
                markerData.marker.position.copy(pos);
                markerData.marker.visible = true;

                // Rotate marker based on direction
                const rotation = -lastRecord.direction * (Math.PI / 180);
                markerData.element.style.transform = `rotate(${rotation}rad)`;
            } else {
                markerData.marker.visible = false;
                this._hidePositionDots(key);
            }
        }
    }

    /**
     * Update chronologically (global time-based)
     * @private
     */
    _updateChronological() {
        const timeRange = this.dataLoader.getTimeRange();
        const currentTime = timeRange.min + this.currentProgress * (timeRange.max - timeRange.min);
        const individuals = this.dataLoader.dataByIndividual;

        for (const key in individuals) {
            const individual = individuals[key];
            const records = individual.records;
            const trajData = this.trajectoryLines[key];
            const markerData = this.markers[key];

            if (!trajData || !markerData || records.length === 0) continue;

            // Hide if not visible
            if (!individual.visible) {
                trajData.line.visible = false;
                if (this.line2Objects[key]) {
                    this.line2Objects[key].line.visible = false;
                }
                markerData.marker.visible = false;
                this._hidePositionDots(key);
                this.visiblePointsCache[key] = 0;
                continue;
            }

            // Find points visible up to current time
            let targetPoints = 0;
            for (let i = 0; i < records.length; i++) {
                if (records[i].timestamp <= currentTime) {
                    targetPoints = i + 1;
                } else {
                    break;
                }
            }

            // Apply smoothing
            let numPoints;
            if (this.skipSmoothing) {
                numPoints = targetPoints;
            } else {
                const currentVisible = this.visiblePointsCache[key] || 0;
                numPoints = Math.min(targetPoints, currentVisible + this.drawSmoothing);
            }
            this.visiblePointsCache[key] = numPoints;

            if (numPoints > 0) {
                // Calculate visible points
                const visiblePoints = [];
                for (let i = 0; i < numPoints; i++) {
                    visiblePoints.push(this._latLonToScene(records[i].lat, records[i].lon, records[i].alt));
                }

                // Update line geometry
                this._updateLineGeometry(key, visiblePoints);

                // Update position dots
                this._updatePositionDots(key, visiblePoints);

                // Update marker
                const lastRecord = records[numPoints - 1];
                const pos = this._latLonToScene(lastRecord.lat, lastRecord.lon, lastRecord.alt);
                markerData.marker.position.copy(pos);
                markerData.marker.visible = true;

                const rotation = -lastRecord.direction * (Math.PI / 180);
                markerData.element.style.transform = `rotate(${rotation}rad)`;
            } else {
                // No points visible yet
                trajData.line.visible = false;
                if (this.line2Objects[key]) {
                    this.line2Objects[key].line.visible = false;
                }
                markerData.marker.visible = false;
                this._hidePositionDots(key);
            }
        }
    }

    /**
     * Update line geometry with new points
     * @param {string} key
     * @param {THREE.Vector3[]} points
     * @private
     */
    _updateLineGeometry(key, points) {
        const trajData = this.trajectoryLines[key];
        const line2Data = this.line2Objects[key];

        if (points.length < 2) {
            trajData.line.visible = false;
            if (line2Data) line2Data.line.visible = false;
            return;
        }

        // Update standard THREE.Line
        const positions = trajData.positionAttribute.array;
        for (let i = 0; i < points.length; i++) {
            positions[i * 3] = points[i].x;
            positions[i * 3 + 1] = points[i].y;
            positions[i * 3 + 2] = points[i].z;
        }
        trajData.positionAttribute.needsUpdate = true;
        trajData.geometry.setDrawRange(0, points.length);
        trajData.geometry.computeBoundingSphere();
        trajData.line.visible = !this.useLine2;

        // Update Line2 (fat lines)
        if (line2Data) {
            const line2Positions = [];
            for (let i = 0; i < points.length; i++) {
                line2Positions.push(points[i].x, points[i].y, points[i].z);
            }
            line2Data.geometry.setPositions(line2Positions);
            line2Data.line.computeLineDistances();
            line2Data.line.visible = this.useLine2;
            line2Data.material.resolution.set(window.innerWidth, window.innerHeight);
        }
    }

    /**
     * Update position dots
     * @param {string} key
     * @param {THREE.Vector3[]} points
     * @private
     */
    _updatePositionDots(key, points) {
        const dotData = this.positionDots[key];
        if (!dotData || !this.showDots) {
            if (dotData) dotData.points.visible = false;
            return;
        }

        const positions = dotData.positionAttribute.array;
        for (let i = 0; i < points.length; i++) {
            positions[i * 3] = points[i].x;
            positions[i * 3 + 1] = points[i].y;
            positions[i * 3 + 2] = points[i].z;
        }
        dotData.positionAttribute.needsUpdate = true;
        dotData.geometry.setDrawRange(0, points.length);
        dotData.geometry.computeBoundingSphere();
        dotData.points.visible = points.length > 0;
    }

    /**
     * Hide position dots for an individual
     * @param {string} key
     * @private
     */
    _hidePositionDots(key) {
        const dotData = this.positionDots[key];
        if (dotData) {
            dotData.points.visible = false;
            dotData.geometry.setDrawRange(0, 0);
        }
    }

    /**
     * Set individual visibility
     * @param {string} key
     * @param {boolean} visible
     */
    setIndividualVisible(key, visible) {
        this.dataLoader.setIndividualVisible(key, visible);
        this._updateVisualization();
    }

    /**
     * Set opacity for all tracking visuals (lines, dots, markers)
     * @param {number} value - Opacity 0-1
     */
    setOpacity(value) {
        for (const key in this.trajectoryLines) {
            const d = this.trajectoryLines[key];
            if (d.material) d.material.opacity = value;
        }
        for (const key in this.line2Objects) {
            const d = this.line2Objects[key];
            if (d.material) d.material.opacity = value;
        }
        for (const key in this.positionDots) {
            const d = this.positionDots[key];
            if (d.material) d.material.opacity = value;
        }
        for (const key in this.markers) {
            const m = this.markers[key];
            if (m.element) m.element.style.opacity = value;
        }
    }

    /**
     * Set line width for Line2 rendering
     * @param {number} width
     */
    setLineWidth(width) {
        this.lineWidth = width;
        for (const key in this.line2Objects) {
            const line2Data = this.line2Objects[key];
            if (line2Data && line2Data.material) {
                line2Data.material.linewidth = width;
                line2Data.material.needsUpdate = true;
            }
        }
    }

    /**
     * Set dot size
     * @param {number} size
     */
    setDotSize(size) {
        this.dotSize = size;
        for (const key in this.positionDots) {
            const dotData = this.positionDots[key];
            if (dotData && dotData.material) {
                dotData.material.size = size;
                dotData.material.needsUpdate = true;
            }
        }
    }

    /**
     * Toggle between Line and Line2 rendering
     * @param {boolean} useLine2
     */
    setUseLine2(useLine2) {
        this.useLine2 = useLine2;
        this._updateVisualization();
    }

    /**
     * Get data loader for access to loaded data
     * @returns {TrackingDataLoader}
     */
    getDataLoader() {
        return this.dataLoader;
    }

    /**
     * Render method (called each frame)
     */
    render(data, options = {}) {
        // No per-frame parameter updates needed — viewport/scale synced via setViewport/setMeshScale
    }

    /**
     * Update on each frame (for animation)
     * @param {number} deltaTime
     * @param {number} elapsedTime
     */
    update(deltaTime, elapsedTime) {
        if (!this.dataLoaded || !this.isPlaying) return;

        const elapsed = (performance.now() - this.animationStartTime) / 1000;
        this.currentProgress = (elapsed * this.animationSpeed) / this.animationDuration;

        if (this.currentProgress >= 1) {
            this.currentProgress = 1;
            this.isPlaying = false;
        }

        this._updateVisualization();
    }

    /**
     * Start animation playback
     */
    play() {
        this.isPlaying = true;
        this.animationStartTime = performance.now() - this.currentProgress * this.animationDuration * 1000;
    }

    /**
     * Pause animation playback
     */
    pause() {
        this.isPlaying = false;
    }

    /**
     * Reset animation to beginning
     */
    reset() {
        this.currentProgress = 0;
        this.visiblePointsCache = {};
        this._updateVisualization();
    }

    /**
     * Dispose of all resources
     */
    dispose() {
        this.dataLoader.clear();
        this.trajectoryLines = {};
        this.line2Objects = {};
        this.positionDots = {};
        this.markers = {};
        this.visiblePointsCache = {};

        super.dispose();
        log.info('TrackingRenderer disposed');
    }
}

export default TrackingRenderer;
