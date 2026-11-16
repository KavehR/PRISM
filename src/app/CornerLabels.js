/**
 * CornerLabels.js — Shared 3D CSS2DObject corner labels that show
 * geographic coordinates at the four corners of the volume box.
 *
 * Used by both prism-app.html and spin-off generated HTML.
 *
 * @license MIT
 */

import * as THREE from 'three';
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { GLOBE_R, lonLatToSphere } from '../utils/CoordinateTransforms.js';

// On the globe the labels stand this far from its centre: past the layers drawn above it (S-111 the outermost) and
// the relief at the default exaggeration (Everest at 40× rises 0.03 above the DEM globe)
const LABEL_R = GLOBE_R.s111 + 0.03;
const _dir = new THREE.Vector3();
const _p = new THREE.Vector3();
const _toCam = new THREE.Vector3();

export class CornerLabels {
    /**
     * @param {Object} APP - Global APP state
     * @param {Object} viewportManager - ViewportManager instance
     */
    constructor(APP, viewportManager) {
        this.APP = APP;
        this.vm = viewportManager;
        this.cornersVisible = true;
        this.centerVisible = true;
        this._centerLine = null;
        this._centerLabel = null;
        this._cornerLines = [];
        this._lastCenterLon = null;
        this._lastCenterLat = null;
        this._leaderMat = new THREE.LineBasicMaterial({ color: 0xffffff, opacity: 0.2, transparent: true, depthTest: false, depthWrite: false });
    }

    /**
     * Create 4 corner labels and add them to the scene.
     */
    create() {
        const APP = this.APP;
        APP.cornerLabels.forEach((label) => APP.scene.remove(label));
        APP.cornerLabels = [];

        ['TL', 'TR', 'BL', 'BR'].forEach((name) => {
            const div = document.createElement('div');
            div.className = 'corner-label';
            div.textContent = 'Loading...';
            const label = new CSS2DObject(div);
            label.userData.corner = name;
            APP.cornerLabels.push(label);
            APP.scene.add(label);
        });

        this._createCenter();
        this.update();
    }

    _createCenter() {
        const APP = this.APP;
        // Remove old
        if (this._centerLine) APP.scene.remove(this._centerLine);
        if (this._centerLabel) APP.scene.remove(this._centerLabel);
        this._cornerLines.forEach(l => APP.scene.remove(l));
        this._cornerLines = [];

        // Shared leader material (very transparent)
        const mat = this._leaderMat;

        // Corner leaders (4 vertical segments)
        for (let i = 0; i < 4; i++) {
            const geo = new THREE.BufferGeometry();
            geo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 0, 1, 0], 3));
            const line = new THREE.Line(geo, mat);
            line.renderOrder = 9998;
            this._cornerLines.push(line);
            APP.scene.add(line);
        }

        // Center leader
        const cGeo = new THREE.BufferGeometry();
        cGeo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 0, 1, 0], 3));
        this._centerLine = new THREE.Line(cGeo, mat);
        this._centerLine.renderOrder = 9998;
        APP.scene.add(this._centerLine);

        // Center label
        const div = document.createElement('div');
        div.className = 'center-label';
        this._centerLabel = new CSS2DObject(div);
        APP.scene.add(this._centerLabel);
    }

    /**
     * Update corner label positions and text based on current viewport: on the
     * plane the view's, on the globe its data viewport's (_updateGlobe).
     */
    update() {
        const APP = this.APP;
        if (APP.cornerLabels.length === 0) return;

        if (APP.currentProjection === 'spherical' && this.vm.globe) return this._updateGlobe();

        // Corners + their leaders, unless toggled off
        const showCorners = this.cornersVisible;
        APP.cornerLabels.forEach((l) => (l.visible = showCorners));
        this._cornerLines.forEach((l) => (l.visible = showCorners));

        // Center, unless toggled off
        const showCenter = this.centerVisible;
        if (this._centerLine) this._centerLine.visible = showCenter;
        if (this._centerLabel) this._centerLabel.visible = showCenter;

        // The view's edges (Kaveh 2026-11-14, "Strike the frame": the whole world 180°W to 180°E, 90°S to 90°N; they
        // were its edge cells' centres, 179.50°), slid by the sub-cell pan as the layers are (getStableGeoCenter:
        // rows run south)
        const edges = this.vm.getViewEdges();
        const cellLon = (APP.DATA_EXTENTS.lonMax - APP.DATA_EXTENTS.lonMin) / APP.WORLD_SIZE.x;
        const cellLat = (APP.DATA_EXTENTS.latMax - APP.DATA_EXTENTS.latMin) / APP.WORLD_SIZE.y;
        const displayedLonMin = edges.lonMin + this.vm.fractionalOffsetX * cellLon;
        const displayedLonMax = edges.lonMax + this.vm.fractionalOffsetX * cellLon;
        const displayedLatMin = edges.latMin - this.vm.fractionalOffsetY * cellLat;
        const displayedLatMax = edges.latMax - this.vm.fractionalOffsetY * cellLat;

        // Mesh scaling — sub-rect (aspect-preserved fit in grid)
        const { scaleX, scaleZ } = this.vm.getSubRectDims();

        // Above sea level and above the top of every shown volume
        let topY = 0;
        for (const layer of APP.layers?.values() || []) {
            const mesh = layer.slot?.meshPlanar;
            if (mesh?.visible) topY = Math.max(topY, mesh.position.y + mesh.scale.z / 2);
        }

        // Leader tip: small offset above topY so labels float clear
        const labelY = topY + Math.max(0.02, topY * 0.15);

        // Corner labels + leaders (from Y=0 up to label)
        if (this.cornersVisible) {
            const corners = [
                { c: 'TL', lon: displayedLonMin, lat: displayedLatMax, x: -scaleX / 2, z: -scaleZ / 2 },
                { c: 'TR', lon: displayedLonMax, lat: displayedLatMax, x:  scaleX / 2, z: -scaleZ / 2 },
                { c: 'BL', lon: displayedLonMin, lat: displayedLatMin, x: -scaleX / 2, z:  scaleZ / 2 },
                { c: 'BR', lon: displayedLonMax, lat: displayedLatMin, x:  scaleX / 2, z:  scaleZ / 2 },
            ];
            APP.cornerLabels.forEach((label, i) => {
                const { lon, lat, x, z } = corners[i];
                label.position.set(x, labelY, z);
                label.element.textContent = `${this._fmtLat(lat)}, ${this._fmtLon(lon)}`;
                if (this._cornerLines[i]) {
                    const arr = this._cornerLines[i].geometry.attributes.position.array;
                    arr[0] = x; arr[1] = 0;      arr[2] = z;
                    arr[3] = x; arr[4] = labelY;  arr[5] = z;
                    this._cornerLines[i].geometry.attributes.position.needsUpdate = true;
                }
            });
        }

        // Center marker (from Y=0 up to label)
        const centerLon = (displayedLonMin + displayedLonMax) / 2;
        const centerLat = (displayedLatMin + displayedLatMax) / 2;
        this._lastCenterLon = centerLon;
        this._lastCenterLat = centerLat;

        if (this.centerVisible && this._centerLine) {
            const posArr = this._centerLine.geometry.attributes.position.array;
            posArr[0] = 0; posArr[1] = 0;      posArr[2] = 0;
            posArr[3] = 0; posArr[4] = labelY;  posArr[5] = 0;
            this._centerLine.geometry.attributes.position.needsUpdate = true;
            this._centerLabel.position.set(0, labelY, 0);
            this._centerLabel.element.textContent = `${this._fmtLat(centerLat)}, ${this._fmtLon(centerLon)}`;
        }

        return { displayedLonMin, displayedLonMax, displayedLatMin, displayedLatMax,
                 centerLon, centerLat };
    }

    /**
     * On the globe (Kaveh 2026-11-14: "we should have the data viewport
     * geographic position tooltip like in planar mode"): the centre's label on
     * a leader standing on the surface at the globe's data viewport centre; the
     * corners at its box's corners while the box is regional (the shared
     * clipping box: GlobeViewport); each hidden on the globe's far side.
     * @returns {{centerLon: number, centerLat: number, globe: true}}
     */
    _updateGlobe() {
        const APP = this.APP;
        const globe = this.vm.globe;
        const camera = APP.camera;
        const { lon, lat } = globe.centre();
        this._lastCenterLon = lon;
        this._lastCenterLat = lat;
        // Their lifts above sea level kept as the globe grows under the camera (GlobeCamera.js)
        const k = APP.globeCamera?.growth() ?? 1;
        const groundR = 1 + (GLOBE_R.dem - 1) / k;
        const labelR = 1 + (LABEL_R - 1) / k;

        // A leader from the surface out past the relief, its label at the tip, on the side facing the camera (the one
        // the globe is drawn with)
        const place = (line, label, lonDeg, latDeg, shown) => {
            const dir = _dir.set(...lonLatToSphere(lonDeg, latDeg, 1));
            const ground = _p.copy(dir).multiplyScalar(groundR);
            const visible = shown && !!camera && _toCam.copy(camera.position).sub(ground).dot(dir) > 0;
            line.visible = visible;
            label.visible = visible;
            if (!visible) return;
            const arr = line.geometry.attributes.position.array;
            arr[0] = dir.x * groundR; arr[1] = dir.y * groundR; arr[2] = dir.z * groundR;
            arr[3] = dir.x * labelR;  arr[4] = dir.y * labelR;  arr[5] = dir.z * labelR;
            line.geometry.attributes.position.needsUpdate = true;
            line.geometry.computeBoundingSphere();
            label.position.copy(dir).multiplyScalar(labelR);
            const text = `${this._fmtLat(latDeg)}, ${this._fmtLon(lonDeg)}`;
            if (label.element.textContent !== text) label.element.textContent = text;
        };

        if (this._centerLine) place(this._centerLine, this._centerLabel, lon, lat, this.centerVisible);

        // Corners of a regional box: none for the whole globe or a polar cap (every longitude), none on a pole
        const c = APP.clipping;
        const regional = !!c && !(c.west <= -180 && c.east >= 180);
        const corners = c ? [[c.west, c.north], [c.east, c.north], [c.west, c.south], [c.east, c.south]] : [];
        APP.cornerLabels.forEach((label, i) => {
            const [cLon, cLat] = corners[i] ?? [0, 0];
            const shown = this.cornersVisible && regional && Math.abs(cLat) < 90;
            place(this._cornerLines[i], label, cLon, cLat, shown);
        });

        return { centerLon: lon, centerLat: lat, globe: true };
    }

    _fmtLon(v) {
        return v >= 0 ? `${v.toFixed(2)}\u00B0E` : `${Math.abs(v).toFixed(2)}\u00B0W`;
    }
    _fmtLat(v) {
        return v >= 0 ? `${v.toFixed(2)}\u00B0N` : `${Math.abs(v).toFixed(2)}\u00B0S`;
    }
}
