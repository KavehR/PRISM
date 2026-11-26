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
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { BaseRenderer, RendererState } from './BaseRenderer.js';
import { TrackingDataLoader, TRACK_COLOR_PALETTE } from '../../data/loaders/TrackingDataLoader.js';
import { resolveTrackProfile } from '../../data/import/trackProfiles.js';
import { eventBus } from '../../utils/EventBus.js';
import { createLogger } from '../../utils/Logger.js';
import { GLOBE_R, LEGACY_PLANAR_Y, lonLatToSphere } from '../../utils/CoordinateTransforms.js';
import { FEATURE_CAPS, PLAYBACK_DURATION_S } from '../../utils/EngineConfig.js';
import { FAT_LINE_POINT, boxCentre } from '../../layers/grownGlobe.js';

const log = createLogger('TrackingRenderer');

// Maximum points per trajectory line
const MAX_TRAJECTORY_POINTS = FEATURE_CAPS.trackPoints;

// On the globe: the terrain's sea level + the plane's 3 m (drawn over the terrain without a depth test; a shell 64 km
// above shifted the tracks off their place in a tilted view: Kaveh 2026-11-26, "Floating layers first")
const SPHERICAL_TRACKING_RADIUS = GLOBE_R.tracking;
const _xyz = [0, 0, 0]; // lonLatToSphere scratch

// Arrow mode constants (S-111 style arrows + motion trails)
const ARROW_TRAIL_SEGS = 100; // Trail segments (recent GPS waypoints)
const ARROW_VERTS = 4; // Arrow: shaft (2) + barb (2)
const VERTS_PER_BIRD = ARROW_VERTS + ARROW_TRAIL_SEGS * 2; // 204
const _DEG = Math.PI / 180;

// Clip-plane distance that clips nothing (finite: three transforms the planes).
const NO_CLIP = 1e6;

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
        this.yOffset = options.yOffset || LEGACY_PLANAR_Y.tracking;

        // Projection mode: 'planar' or 'spherical'
        this.projection = options.projection || 'planar';

        // The layer's cut at the globe's data viewport box (GlobeBoxClip): on the globe every material draws only
        // inside it, markers and tooltips too (Kaveh 2026-11-16, "Inside the box only")
        this.globeClip = options.globeClip ?? null;

        // Animation state
        this.currentProgress = 0;
        this.isPlaying = false;
        this.animationSpeed = 1.0;
        this.animationDuration = PLAYBACK_DURATION_S; // seconds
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

        // Arrow mode (S-111 style arrows + motion trails)
        this.arrowMode = false;
        this._arrowMesh = null;
        this._arrowGeom = null;
        this._camera = null;
        this._canvas = null;
        this._birdKeys = [];
        this._birdRGB = []; // cached {r,g,b} per bird
        this._trailLength = ARROW_TRAIL_SEGS; // visible trail segments (0 = off)
        this._arrowScale = 1.0; // arrow size multiplier
        this._trailWidth = 2; // trail thickness in px (LineSegments2)
        this._trailMesh = null; // LineSegments2 for fat trails
        this._trailMat = null; // LineMaterial for trail width

        // Planar: every material clips at the frame edges (no data drawn
        // outside the data viewport). Constants follow meshScale/projection.
        this._clipPlanes = [
            new THREE.Plane(new THREE.Vector3(1, 0, 0), 0),
            new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0),
            new THREE.Plane(new THREE.Vector3(0, 0, 1), 0),
            new THREE.Plane(new THREE.Vector3(0, 0, -1), 0),
        ];
        this._updateClipPlanes();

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
     * @param {Object} [importOptions] - profile (object or data/import-profiles/ key), qualityFlagColumns,
     *   qualityFilterEnabled, qualityFilterPattern
     * @returns {Promise<boolean>}
     */
    async loadData(url, columnMapping = null, importOptions = null) {
        await this._applyLoaderConfig(columnMapping, importOptions);

        if (this.dataLoaded) this._disposeVisualizations();

        const success = await this.dataLoader.load(url);
        if (this.state === RendererState.DISPOSED) return false;

        if (success) {
            this.dataLoaded = true;
            this._createVisualizationObjects();
            log.info('Tracking data loaded and visualization created');
        }

        return success;
    }

    /**
     * Load tracking data from a user-picked CSV File / Blob. Replaces any
     * currently loaded dataset (Yelkouan auto-load or a previous import).
     * @param {File|Blob} file
     * @param {Object} [columnMapping]
     * @param {Object} [importOptions] - V2: qualityFlagColumns, qualityFilterEnabled, qualityFilterPattern
     * @returns {Promise<boolean>}
     */
    async loadFromFile(file, columnMapping = null, importOptions = null) {
        await this._applyLoaderConfig(columnMapping, importOptions);

        if (this.dataLoaded) this._disposeVisualizations();

        const success = await this.dataLoader.loadFromFile(file);
        if (this.state === RendererState.DISPOSED) return false;

        if (success) {
            this.dataLoaded = true;
            this._createVisualizationObjects();
            log.info('Tracking data loaded from file and visualization created');
        }

        return success;
    }

    /**
     * Load tracking data from pre-parsed rows (XLSX path via SheetJS). Same
     * contract as loadFromFile but skips the CSV text round-trip.
     * @param {Array<Array<*>>} rows
     * @param {string[]} headers
     * @param {Object} [columnMapping]
     * @param {Object} [importOptions]
     * @returns {Promise<boolean>}
     */
    async loadFromRows(rows, headers, columnMapping = null, importOptions = null) {
        await this._applyLoaderConfig(columnMapping, importOptions);

        if (this.dataLoaded) this._disposeVisualizations();

        const success = this.dataLoader.loadFromRows(rows, headers);

        if (success) {
            this.dataLoaded = true;
            this._createVisualizationObjects();
            log.info('Tracking data loaded from rows and visualization created');
        }

        return success;
    }

    /**
     * Apply the import profile (an object or a key under data/import-profiles/,
     * importOptions.profile), the column mapping over it and the QF filtering
     * config to the underlying loader. Shared by every load path.
     * @private
     */
    async _applyLoaderConfig(columnMapping, importOptions) {
        if (importOptions?.profile !== undefined) {
            this.dataLoader.setProfile(await resolveTrackProfile(importOptions.profile));
        }
        if (columnMapping) {
            this.dataLoader.columnMapping = {
                ...this.dataLoader.columnMapping,
                ...columnMapping,
            };
        }
        if (importOptions) {
            if (Array.isArray(importOptions.qualityFlagColumns)) {
                this.dataLoader.qualityFlagColumns = importOptions.qualityFlagColumns.slice();
            }
            if (typeof importOptions.qualityFilterEnabled === 'boolean') {
                this.dataLoader.qualityFilterEnabled = importOptions.qualityFilterEnabled;
            }
            if (importOptions.qualityFilterPattern instanceof RegExp) {
                this.dataLoader.qualityFilterPattern = importOptions.qualityFilterPattern;
            }
        }
    }

    /**
     * Tear down per-individual scene objects so a fresh dataset can be loaded.
     * Removes lines / fat lines / dots / markers from the scene root and
     * clears the dictionaries that index them, plus the arrow-mode mesh.
     * @private
     */
    _disposeVisualizations() {
        const removeAll = (dict, key) => {
            for (const k in dict) {
                const obj = dict[k]?.[key];
                if (obj) this.removeFromScene(obj);
            }
        };
        removeAll(this.trajectoryLines, 'line');
        removeAll(this.line2Objects, 'line');
        removeAll(this.positionDots, 'points');

        for (const k in this.markers) {
            const obj = this.markers[k]?.marker;
            if (obj) this.removeFromScene(obj);
        }

        if (this._arrowMesh) {
            this.removeFromScene(this._arrowMesh);
            this._arrowMesh = null;
            this._arrowGeom = null;
        }
        if (this._trailMesh) {
            this.removeFromScene(this._trailMesh);
            this._trailMesh = null;
            this._trailMat = null;
        }

        this.trajectoryLines = {};
        this.line2Objects = {};
        this.positionDots = {};
        this.markers = {};
        this.visiblePointsCache = {};
        this._birdKeys = [];
        this._birdRGB = [];
        this.dataLoaded = false;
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
            clippingPlanes: this._clipPlanes,
        });
        this.globeClip?.patch(material);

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
            clippingPlanes: this._clipPlanes,
        });
        line2Material.resolution.set(window.innerWidth, window.innerHeight);
        this.globeClip?.patch(line2Material, FAT_LINE_POINT);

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
            clippingPlanes: this._clipPlanes,
        });
        this.globeClip?.patch(material);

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
        this._updateClipPlanes();
    }

    /** Clip at the planar frame (±meshScale/2); nothing clipped on the globe. */
    _updateClipPlanes() {
        const open = this.projection === 'spherical';
        const hx = open ? NO_CLIP : this.meshScale.x / 2;
        const hz = open ? NO_CLIP : this.meshScale.z / 2;
        const [east, west, south, north] = this._clipPlanes;
        east.constant = hx;
        west.constant = hx;
        south.constant = hz;
        north.constant = hz;
    }

    /**
     * @param {THREE.Vector3} p - Scene position
     * @returns {boolean} Whether `p` lies in the data viewport (on the globe: its box)
     */
    inFrame(p) {
        if (this.projection === 'spherical') return this.globeClip ? this.globeClip.hasAt(p.x, p.y, p.z) : true;
        return Math.abs(p.x) <= this.meshScale.x / 2 && Math.abs(p.z) <= this.meshScale.z / 2;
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
        this._updateClipPlanes();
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
            return new THREE.Vector3().fromArray(lonLatToSphere(lon, lat, SPHERICAL_TRACKING_RADIUS));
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
        if (this.arrowMode) {
            this._renderArrows();
            return;
        }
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
                markerData.marker.visible = this.inFrame(pos);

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
                markerData.marker.visible = this.inFrame(pos);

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

    // ========== Arrow Mode (S-111 style arrows + motion trails) ==========

    /**
     * Toggle arrow mode (arrows + fading trail of recent positions)
     * @param {boolean} enabled
     */
    setArrowMode(enabled) {
        this.arrowMode = enabled;
        this.visiblePointsCache = {}; // Reset so normal mode rebuilds on return
        if (enabled) {
            // Hide normal mode objects
            for (const key in this.trajectoryLines) this.trajectoryLines[key].line.visible = false;
            for (const key in this.line2Objects) this.line2Objects[key].line.visible = false;
            for (const key in this.positionDots) this.positionDots[key].points.visible = false;
            for (const key in this.markers) this.markers[key].marker.visible = false;
        } else {
            if (this._arrowMesh) this._arrowMesh.visible = false;
            if (this._trailMesh) this._trailMesh.visible = false;
        }
        this._updateVisualization();
    }

    /**
     * Store camera + canvas references for screen-space arrow sizing
     * @param {THREE.Camera} camera
     * @param {HTMLCanvasElement} canvas
     */
    setArrowCamera(camera, canvas) {
        this._camera = camera;
        this._canvas = canvas;
    }

    /**
     * Set visible trail length (0 = off, max = ARROW_TRAIL_SEGS)
     * @param {number} n
     */
    setTrailLength(n) {
        this._trailLength = Math.max(0, Math.min(ARROW_TRAIL_SEGS, n));
        if (this.arrowMode) this._updateVisualization();
    }

    /**
     * Set trail line width in pixels (LineSegments2 / LineMaterial).
     * @param {number} px - Width in pixels (1-10)
     */
    setTrailWidth(px) {
        this._trailWidth = Math.max(1, Math.min(20, px));
        if (this._trailMat) {
            this._trailMat.linewidth = this._trailWidth;
        }
    }

    /**
     * Set arrow size multiplier (1.0 = default 15px screen-space)
     * @param {number} s
     */
    setArrowScale(s) {
        this._arrowScale = Math.max(0.1, s);
        if (this.arrowMode) this._updateVisualization();
    }

    /** @returns {{arrowMode: boolean, trailLength: number, arrowScale: number, trailWidth: number}} */
    getArrowSettings() {
        return {
            arrowMode: this.arrowMode,
            trailLength: this._trailLength,
            arrowScale: this._arrowScale,
            trailWidth: this._trailWidth,
        };
    }

    /**
     * Map a LineSegments vertex index to bird info (for tooltip).
     * Returns { key, individual, record, color, numPoints } or null.
     * @param {number} vertexIndex
     */
    getArrowBirdInfo(vertexIndex) {
        if (!this.dataLoaded || !this._birdKeys.length) return null;
        const birdIdx = Math.floor(vertexIndex / VERTS_PER_BIRD);
        if (birdIdx >= this._birdKeys.length) return null;

        const key = this._birdKeys[birdIdx];
        const individual = this.dataLoader.dataByIndividual[key];
        const records = individual.records;
        if (!individual.visible || records.length === 0 || this.currentProgress <= 0) return null;

        let numPoints;
        if (this.showAllCampaigns) {
            numPoints = Math.max(1, Math.floor(this.currentProgress * records.length));
        } else {
            const timeRange = this.dataLoader.getTimeRange();
            const curTime = timeRange.min + this.currentProgress * (timeRange.max - timeRange.min);
            numPoints = 0;
            for (let i = 0; i < records.length; i++) {
                if (records[i].timestamp <= curTime) numPoints = i + 1;
                else break;
            }
        }
        if (numPoints === 0) return null;

        // Map vertex to the specific trail record (not just the latest)
        const localVert = vertexIndex % VERTS_PER_BIRD;
        let recordIndex = numPoints - 1; // default: arrow head → latest
        if (localVert >= ARROW_VERTS) {
            const segIdx = Math.floor((localVert - ARROW_VERTS) / 2);
            if (segIdx >= this._trailLength) return null; // disabled segment
            const vtxInSeg = (localVert - ARROW_VERTS) % 2;
            recordIndex = numPoints - 1 - segIdx - vtxInSeg;
            if (recordIndex < 0) return null;
        }

        return {
            key,
            individual,
            record: records[recordIndex],
            color: this.dataLoader.individualColors[key] || '#4fc3f7',
            numPoints,
            recordIndex,
        };
    }

    /**
     * Per-frame call: recompute arrow sizing for camera changes
     */
    refreshArrows() {
        if (!this.arrowMode || !this.dataLoaded) return;
        this._renderArrows();
    }

    /**
     * Create the shared LineSegments mesh for all bird arrows + trails
     * @private
     */
    _initArrowMesh() {
        const individuals = this.dataLoader.dataByIndividual;
        this._birdKeys = Object.keys(individuals);
        const totalVerts = this._birdKeys.length * VERTS_PER_BIRD;

        const positions = new Float32Array(totalVerts * 3);
        const colors = new Float32Array(totalVerts * 3);
        const alphas = new Float32Array(totalVerts);

        const geom = new THREE.BufferGeometry();
        geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
        geom.setAttribute('alpha', new THREE.BufferAttribute(alphas, 1));

        const mat = new THREE.ShaderMaterial({
            transparent: true,
            depthWrite: false,
            depthTest: false,
            clipping: true,
            clippingPlanes: this._clipPlanes,
            vertexShader: `
                #include <clipping_planes_pars_vertex>
                attribute vec3 color;
                attribute float alpha;
                varying vec3 vColor;
                varying float vAlpha;
                void main() {
                    vColor = color;
                    vAlpha = alpha;
                    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
                    gl_Position = projectionMatrix * mvPosition;
                    #include <clipping_planes_vertex>
                }
            `,
            fragmentShader: `
                #include <clipping_planes_pars_fragment>
                varying vec3 vColor;
                varying float vAlpha;
                void main() {
                    #include <clipping_planes_fragment>
                    gl_FragColor = vec4(vColor, vAlpha);
                }
            `,
        });

        this.globeClip?.patch(mat);
        this._arrowMesh = new THREE.LineSegments(geom, mat);
        this._arrowMesh.renderOrder = 999;
        this._arrowMesh.visible = this.arrowMode;
        this.addToScene(this._arrowMesh);
        this._arrowGeom = geom;

        // Fat-line trail mesh (LineSegments2 + LineMaterial for variable width)
        const trailSegs = this._birdKeys.length * ARROW_TRAIL_SEGS;
        const trailGeom = new LineSegmentsGeometry();
        // Pre-allocate with dummy data; _renderArrows will fill real positions
        trailGeom.setPositions(new Float32Array(trailSegs * 6));
        trailGeom.setColors(new Float32Array(trailSegs * 6));
        // Per-instance alpha (2 floats per segment: start + end)
        this._trailAlphas = new Float32Array(trailSegs * 2);
        const alphaAttr = new THREE.InstancedBufferAttribute(this._trailAlphas, 2);
        trailGeom.setAttribute('instanceAlpha', alphaAttr);

        const trailMat = new LineMaterial({
            vertexColors: true,
            transparent: true,
            opacity: 1.0,
            linewidth: this._trailWidth,
            depthTest: false,
            depthWrite: false,
            clippingPlanes: this._clipPlanes,
        });
        // Inject per-instance alpha into LineMaterial shader.
        // LineMaterial has NO #include <color_vertex> — it uses inline
        // #ifdef USE_COLOR, so we inject the assignment right after
        // void main() { where position.y is already available.
        trailMat.onBeforeCompile = (shader) => {
            shader.vertexShader = shader.vertexShader.replace(
                'void main() {',
                'attribute vec2 instanceAlpha;\nvarying float vInstanceAlpha;\nvoid main() {\nvInstanceAlpha = ( position.y < 0.5 ) ? instanceAlpha.x : instanceAlpha.y;'
            );
            shader.fragmentShader = shader.fragmentShader.replace(
                'uniform float opacity;',
                'uniform float opacity;\nvarying float vInstanceAlpha;'
            );
            shader.fragmentShader = shader.fragmentShader.replace(
                'gl_FragColor = vec4( diffuseColor.rgb, alpha );',
                'gl_FragColor = vec4( diffuseColor.rgb, alpha * vInstanceAlpha );'
            );
        };
        trailMat.resolution.set(window.innerWidth, window.innerHeight);
        this.globeClip?.patch(trailMat, FAT_LINE_POINT);
        this._trailMat = trailMat;
        this._trailMesh = new LineSegments2(trailGeom, trailMat);
        this._trailMesh.renderOrder = 998; // below arrows (999)
        this._trailMesh.visible = this.arrowMode;
        this.addToScene(this._trailMesh);

        // Pre-parse bird colors to avoid per-frame THREE.Color allocation
        const birdColors = this.dataLoader.getIndividualColors();
        this._birdRGB = this._birdKeys.map((key) => {
            const c = new THREE.Color(birdColors[key]);
            return { r: c.r, g: c.g, b: c.b };
        });

        this.trackDisposable(geom);
        this.trackDisposable(mat);
        this.trackDisposable(trailGeom);
        this.trackDisposable(trailMat);
    }

    /**
     * Compute world-space size of one screen pixel at the tracking data center
     * @returns {number}
     * @private
     */
    _computeWorldPerPx() {
        const cam = this._camera;
        const canvas = this._canvas;
        if (!cam || !canvas) return 0.001;

        if (cam.isOrthographicCamera) {
            return (cam.right - cam.left) / (cam.zoom * canvas.clientWidth);
        }

        // Perspective: distance from camera to center of tracking data (on the globe, cut to its box: the box's
        // centre, where the arrows shown are; at the radius drawn, the layer's growth scaling the root)
        let rx, ry, rz;
        const b = this.dataLoader.bounds;
        if (b) {
            const midLat = (b.latMin + b.latMax) / 2;
            const midLon = (b.lonMin + b.lonMax) / 2;
            if (this.projection === 'spherical') {
                const box = this.globeClip?.cutting;
                const at = box ? boxCentre(box) : { lon: midLon, lat: midLat };
                [rx, ry, rz] = lonLatToSphere(at.lon, at.lat, SPHERICAL_TRACKING_RADIUS * (this.root?.scale.x ?? 1));
            } else {
                const vp = this.viewport;
                rx = ((midLon - vp.lonMin) / (vp.lonMax - vp.lonMin) - 0.5) * this.meshScale.x;
                ry = this.yOffset;
                rz = ((vp.latMax - midLat) / (vp.latMax - vp.latMin) - 0.5) * this.meshScale.z;
            }
        } else {
            rx = 0;
            ry = this.yOffset;
            rz = 0;
        }

        const dx = cam.position.x - rx,
            dy = cam.position.y - ry,
            dz = cam.position.z - rz;
        const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
        return (2 * dist * Math.tan((cam.fov * _DEG) / 2)) / canvas.clientHeight;
    }

    /**
     * Render arrows + trails for all visible birds.
     * Called per-frame (refreshArrows) and on progress change.
     * Zero-allocation inner loop — writes directly to Float32Arrays.
     * @private
     */
    _renderArrows() {
        if (!this.dataLoaded) return;
        if (!this._arrowMesh) this._initArrowMesh();

        const individuals = this.dataLoader.dataByIndividual;
        const worldPerPx = this._computeWorldPerPx();
        const arrowLen = 15 * worldPerPx * this._arrowScale;
        const trailLen = this._trailLength;
        const isSph = this.projection === 'spherical';

        const posArr = this._arrowGeom.attributes.position.array;
        const colArr = this._arrowGeom.attributes.color.array;
        const alpArr = this._arrowGeom.attributes.alpha.array;

        // Cache viewport for planar fast-path
        const vpLMin = this.viewport.lonMin,
            vpLMax = this.viewport.lonMax;
        const vpAMax = this.viewport.latMax;
        const lonRange = vpLMax - vpLMin;
        const latRange = vpAMax - this.viewport.latMin;
        const msX = this.meshScale.x,
            msZ = this.meshScale.z,
            yOff = this.yOffset;

        // Pre-compute chronological time if needed
        const timeRange = !this.showAllCampaigns ? this.dataLoader.getTimeRange() : null;
        const curTime = timeRange ? timeRange.min + this.currentProgress * (timeRange.max - timeRange.min) : 0;

        for (let bi = 0; bi < this._birdKeys.length; bi++) {
            const key = this._birdKeys[bi];
            const individual = individuals[key];
            const records = individual.records;
            const bv = bi * VERTS_PER_BIRD; // base vertex index

            // ── Compute numPoints ──
            let numPoints = 0;
            if (individual.visible && this.currentProgress > 0 && records.length > 0) {
                if (this.showAllCampaigns) {
                    numPoints = Math.max(1, Math.floor(this.currentProgress * records.length));
                } else {
                    for (let i = 0; i < records.length; i++) {
                        if (records[i].timestamp <= curTime) numPoints = i + 1;
                        else break;
                    }
                }
            }

            if (numPoints === 0) {
                // Zero alpha → invisible
                for (let v = 0; v < VERTS_PER_BIRD; v++) alpArr[bv + v] = 0;
                continue;
            }

            const rec = records[numPoints - 1];
            const rgb = this._birdRGB[bi];
            const cr = rgb.r,
                cg = rgb.g,
                cb = rgb.b;

            // Direction: use record.direction, fallback to computed bearing
            let dir = rec.direction || 0;
            if (dir === 0 && numPoints > 1) {
                const prev = records[numPoints - 2];
                const dLon = (rec.lon - prev.lon) * _DEG;
                const lat1 = prev.lat * _DEG,
                    lat2 = rec.lat * _DEG;
                const sy = Math.sin(dLon) * Math.cos(lat2);
                const sx = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
                dir = (Math.atan2(sy, sx) / _DEG + 360) % 360;
            }
            const rad = (90 - dir) * _DEG;

            // Current position in scene coords (inline, no Vector3 alloc)
            let px, py, pz;
            if (isSph) {
                lonLatToSphere(rec.lon, rec.lat, SPHERICAL_TRACKING_RADIUS, _xyz);
                px = _xyz[0];
                py = _xyz[1];
                pz = _xyz[2];
            } else {
                px = ((rec.lon - vpLMin) / lonRange - 0.5) * msX;
                py = yOff;
                pz = ((vpAMax - rec.lat) / latRange - 0.5) * msZ;
            }

            const pi = bv * 3; // base position-array index

            // ─── Arrow (4 vertices: shaft + barb) ───
            if (isSph) {
                const lonR = rec.lon * _DEG,
                    latR = rec.lat * _DEG;
                const cLon = Math.cos(lonR),
                    sLon = Math.sin(lonR);
                const cLat = Math.cos(latR),
                    sLat = Math.sin(latR);
                // East tangent
                const ex = cLon,
                    ey = 0,
                    ez = -sLon;
                // North tangent
                const nx = -sLat * sLon,
                    ny = cLat,
                    nz = -sLat * cLon;
                const cosR = Math.cos(rad),
                    sinR = Math.sin(rad);
                const adx = (ex * cosR + nx * sinR) * arrowLen;
                const ady = (ey * cosR + ny * sinR) * arrowLen;
                const adz = (ez * cosR + nz * sinR) * arrowLen;
                // Shaft
                posArr[pi] = px - adx * 0.5;
                posArr[pi + 1] = py - ady * 0.5;
                posArr[pi + 2] = pz - adz * 0.5;
                posArr[pi + 3] = px + adx * 0.5;
                posArr[pi + 4] = py + ady * 0.5;
                posArr[pi + 5] = pz + adz * 0.5;
                // Barb
                const bRad = rad + Math.PI * 0.8,
                    bLen = arrowLen * 0.3;
                const cosB = Math.cos(bRad),
                    sinB = Math.sin(bRad);
                const bx = (ex * cosB + nx * sinB) * bLen;
                const by = (ey * cosB + ny * sinB) * bLen;
                const bz = (ez * cosB + nz * sinB) * bLen;
                posArr[pi + 6] = px + adx * 0.5;
                posArr[pi + 7] = py + ady * 0.5;
                posArr[pi + 8] = pz + adz * 0.5;
                posArr[pi + 9] = px + adx * 0.5 + bx;
                posArr[pi + 10] = py + ady * 0.5 + by;
                posArr[pi + 11] = pz + adz * 0.5 + bz;
            } else {
                // Planar
                const adx = Math.cos(rad) * arrowLen;
                const adz = -Math.sin(rad) * arrowLen;
                // Shaft
                posArr[pi] = px - adx * 0.5;
                posArr[pi + 1] = py;
                posArr[pi + 2] = pz - adz * 0.5;
                posArr[pi + 3] = px + adx * 0.5;
                posArr[pi + 4] = py;
                posArr[pi + 5] = pz + adz * 0.5;
                // Barb
                const barbRad = rad + Math.PI * 0.8,
                    barbLen = arrowLen * 0.3;
                posArr[pi + 6] = px + adx * 0.5;
                posArr[pi + 7] = py;
                posArr[pi + 8] = pz + adz * 0.5;
                posArr[pi + 9] = px + adx * 0.5 + Math.cos(barbRad) * barbLen;
                posArr[pi + 10] = py;
                posArr[pi + 11] = pz + adz * 0.5 - Math.sin(barbRad) * barbLen;
            }

            // Arrow color + alpha
            for (let v = 0; v < ARROW_VERTS; v++) {
                colArr[(bv + v) * 3] = cr;
                colArr[(bv + v) * 3 + 1] = cg;
                colArr[(bv + v) * 3 + 2] = cb;
                alpArr[bv + v] = 0.85;
            }

            // ─── Trail (ARROW_TRAIL_SEGS segments of actual GPS path) ───
            for (let s = 0; s < ARROW_TRAIL_SEGS; s++) {
                const ri = numPoints - 1 - s;
                const prevI = ri - 1;
                const tv = bv + ARROW_VERTS + s * 2; // vertex index
                const tp = tv * 3; // position-array index

                if (s >= trailLen || prevI < 0) {
                    // Beyond trail length or not enough history — zero alpha
                    posArr[tp] = posArr[tp + 1] = posArr[tp + 2] = 0;
                    posArr[tp + 3] = posArr[tp + 4] = posArr[tp + 5] = 0;
                    alpArr[tv] = 0;
                    alpArr[tv + 1] = 0;
                } else {
                    const r1 = records[ri],
                        r0 = records[prevI];
                    if (isSph) {
                        lonLatToSphere(r1.lon, r1.lat, SPHERICAL_TRACKING_RADIUS, posArr, tp);
                        lonLatToSphere(r0.lon, r0.lat, SPHERICAL_TRACKING_RADIUS, posArr, tp + 3);
                    } else {
                        posArr[tp] = ((r1.lon - vpLMin) / lonRange - 0.5) * msX;
                        posArr[tp + 1] = yOff;
                        posArr[tp + 2] = ((vpAMax - r1.lat) / latRange - 0.5) * msZ;
                        posArr[tp + 3] = ((r0.lon - vpLMin) / lonRange - 0.5) * msX;
                        posArr[tp + 4] = yOff;
                        posArr[tp + 5] = ((vpAMax - r0.lat) / latRange - 0.5) * msZ;
                    }
                    alpArr[tv] = 0.7 * (1 - s / trailLen);
                    alpArr[tv + 1] = 0.7 * (1 - (s + 1) / trailLen);
                }

                // Trail color = bird color
                colArr[tp] = cr;
                colArr[tp + 1] = cg;
                colArr[tp + 2] = cb;
                colArr[tp + 3] = cr;
                colArr[tp + 4] = cg;
                colArr[tp + 5] = cb;
            }
        }

        // Mark arrow GPU buffers dirty
        this._arrowGeom.attributes.position.needsUpdate = true;
        this._arrowGeom.attributes.color.needsUpdate = true;
        this._arrowGeom.attributes.alpha.needsUpdate = true;
        this._arrowGeom.computeBoundingSphere();
        this._arrowMesh.visible = true;

        // Update fat-line trail mesh (LineSegments2)
        if (this._trailMesh && this._trailAlphas) {
            const totalTrailSegs = this._birdKeys.length * ARROW_TRAIL_SEGS;
            const tPos = new Float32Array(totalTrailSegs * 6);
            const tCol = new Float32Array(totalTrailSegs * 6);
            const tAlp = this._trailAlphas;
            for (let bi = 0; bi < this._birdKeys.length; bi++) {
                const bv = bi * VERTS_PER_BIRD;
                const rgb = this._birdRGB[bi];
                for (let s = 0; s < ARROW_TRAIL_SEGS; s++) {
                    const tv = bv + ARROW_VERTS + s * 2;
                    const si = (bi * ARROW_TRAIL_SEGS + s) * 6;
                    const ai = (bi * ARROW_TRAIL_SEGS + s) * 2;
                    const sp = tv * 3;
                    // Copy positions from arrow geom
                    tPos[si] = posArr[sp];
                    tPos[si + 1] = posArr[sp + 1];
                    tPos[si + 2] = posArr[sp + 2];
                    tPos[si + 3] = posArr[sp + 3];
                    tPos[si + 4] = posArr[sp + 4];
                    tPos[si + 5] = posArr[sp + 5];
                    // Full bird color (true alpha via instanceAlpha attribute)
                    tCol[si] = rgb.r;
                    tCol[si + 1] = rgb.g;
                    tCol[si + 2] = rgb.b;
                    tCol[si + 3] = rgb.r;
                    tCol[si + 4] = rgb.g;
                    tCol[si + 5] = rgb.b;
                    // Per-instance alpha (start, end of segment)
                    tAlp[ai] = alpArr[tv];
                    tAlp[ai + 1] = alpArr[tv + 1];
                    // Zero thin-line trail in arrow mesh (fat-line mesh owns trails)
                    alpArr[tv] = 0;
                    alpArr[tv + 1] = 0;
                }
            }
            this._arrowGeom.attributes.alpha.needsUpdate = true;
            this._trailMesh.geometry.setPositions(tPos);
            this._trailMesh.geometry.setColors(tCol);
            this._trailMesh.geometry.attributes.instanceAlpha.needsUpdate = true;
            this._trailMesh.computeLineDistances();
            this._trailMesh.visible = true;
            // Keep resolution up to date
            if (this._trailMat) {
                this._trailMat.resolution.set(window.innerWidth, window.innerHeight);
            }
        }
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
        this._arrowMesh = null;
        this._arrowGeom = null;
        this._birdKeys = [];
        this._birdRGB = [];

        super.dispose();
        log.info('TrackingRenderer disposed');
    }
}

export default TrackingRenderer;
