/**
 * CornerLabels.js — Shared 3D CSS2DObject corner labels that show
 * geographic coordinates at the four corners of the volume box.
 *
 * Used by both prism-app.html and spin-off generated HTML.
 *
 * @license MIT
 */

import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';

export class CornerLabels {
    /**
     * @param {Object} APP - Global APP state
     * @param {Object} viewportManager - ViewportManager instance
     */
    constructor(APP, viewportManager) {
        this.APP = APP;
        this.vm = viewportManager;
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

        this.update();
    }

    /**
     * Update corner label positions and text based on current viewport.
     * Hides labels in spherical mode.
     */
    update() {
        const APP = this.APP;
        if (APP.cornerLabels.length === 0) return;

        // Hide in spherical mode
        if (APP.volumeRenderer && APP.volumeRenderer.projection === 'spherical') {
            APP.cornerLabels.forEach((l) => (l.visible = false));
            return;
        }
        APP.cornerLabels.forEach((l) => (l.visible = true));

        // Viewport geographic bounds
        const viewportLonMin = this.vm.xToLon(this.vm.sourceRegion.offsetX);
        const viewportLonMax = this.vm.xToLon(this.vm.sourceRegion.offsetX + this.vm.sourceRegion.sizeX - 1);
        const viewportLatMax = this.vm.yToLat(this.vm.sourceRegion.offsetY);
        const viewportLatMin = this.vm.yToLat(this.vm.sourceRegion.offsetY + this.vm.sourceRegion.sizeY - 1);

        const lonRangeDeg = viewportLonMax - viewportLonMin;
        const latRangeDeg = viewportLatMax - viewportLatMin;
        const pixelSizeLon = lonRangeDeg / this.vm.sourceRegion.sizeX;
        const pixelSizeLat = latRangeDeg / this.vm.sourceRegion.sizeY;

        const displayedLonMin = viewportLonMin + this.vm.fractionalOffsetX * pixelSizeLon;
        const displayedLonMax = viewportLonMax + this.vm.fractionalOffsetX * pixelSizeLon;
        const displayedLatMin = viewportLatMin + this.vm.fractionalOffsetY * pixelSizeLat;
        const displayedLatMax = viewportLatMax + this.vm.fractionalOffsetY * pixelSizeLat;

        // Mesh scaling
        const geoAR = lonRangeDeg / latRangeDeg;
        const meshAR = APP.VOLUME_SCALE.x / APP.VOLUME_SCALE.z;
        let scaleX, scaleZ;
        if (geoAR > meshAR) {
            scaleX = APP.VOLUME_SCALE.x;
            scaleZ = scaleX / geoAR;
        } else {
            scaleZ = APP.VOLUME_SCALE.z;
            scaleX = scaleZ * geoAR;
        }

        // Follow the active mesh's top Y (world-space). Since Operation
        // Sea Level Datum (S8), the mesh is centered at a non-zero Y
        // position (midAlt * WORLD_Y_PER_METER) so the top is at
        // position.y + scale.z/2 (scale.z is the altitude-range in world
        // units). For UU-P07, top ≈ 0 (sea level); for NCOM ≈ 0 (sea
        // level again — both are bounded by sea level on top).
        const mesh = APP.volumeRenderer?.meshPlanar;
        const meshZ = mesh?.scale?.z;
        const meshPosY = mesh?.position?.y ?? 0;
        const topY = (typeof meshZ === 'number' ? meshZ : APP.VOLUME_SCALE.y) / 2 + meshPosY;

        APP.cornerLabels.forEach((label) => {
            const c = label.userData.corner;
            let lon, lat, x, z;
            if (c === 'TL') {
                lon = displayedLonMin;
                lat = displayedLatMax;
                x = -scaleX / 2;
                z = -scaleZ / 2;
            } else if (c === 'TR') {
                lon = displayedLonMax;
                lat = displayedLatMax;
                x = scaleX / 2;
                z = -scaleZ / 2;
            } else if (c === 'BL') {
                lon = displayedLonMin;
                lat = displayedLatMin;
                x = -scaleX / 2;
                z = scaleZ / 2;
            } else {
                lon = displayedLonMax;
                lat = displayedLatMin;
                x = scaleX / 2;
                z = scaleZ / 2;
            }

            label.position.set(x, topY, z);
            const lonStr = lon >= 0 ? `${lon.toFixed(2)}\u00B0E` : `${Math.abs(lon).toFixed(2)}\u00B0W`;
            const latStr = lat >= 0 ? `${lat.toFixed(2)}\u00B0N` : `${Math.abs(lat).toFixed(2)}\u00B0S`;
            label.element.textContent = `${latStr}, ${lonStr}`;
        });

        // Return displayed bounds for app-specific use (e.g., LassoTool)
        return { displayedLonMin, displayedLonMax, displayedLatMin, displayedLatMax };
    }
}
