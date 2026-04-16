/**
 * TrackingTooltipProvider.js — Tooltip provider for GPS tracking data.
 *
 * Handles both normal mode (Points) and arrow mode (LineSegments).
 * Registers with TooltipDispatcher.
 */

/**
 * Create a tracking tooltip provider.
 * @param {Object} app - APP global object
 * @returns {Object} Provider conforming to TooltipDispatcher contract
 */
export function createTrackingTooltipProvider(app) {
    let lastHoveredKey = null;
    let lastHoveredIndex = -1;

    function getVisiblePoints() {
        const tr = app.trackingRenderer;
        if (!tr?.dataLoaded || !tr.root?.visible) return [];
        const pts = [];
        for (const key in tr.positionDots) {
            const d = tr.positionDots[key];
            if (d.points.visible && d.geometry.drawRange.count > 0) {
                d.points.userData.individualKey = key;
                pts.push(d.points);
            }
        }
        return pts;
    }

    function formatRecord(individualKey, pointIndex) {
        const individual = app.trackingRenderer.dataLoader.dataByIndividual[individualKey];
        if (!individual || pointIndex >= individual.records.length) return null;

        const rec = individual.records[pointIndex];
        const color = app.trackingRenderer.dataLoader.individualColors[individualKey] || '#4fc3f7';

        let html = `
            <div style="color:${color}; font-weight:bold; margin-bottom:4px; font-size:13px;">
                ${individual.dataset} &mdash; ${individual.deviceId}
            </div>
            <div><span style="color:#4fc3f7">Time:</span> ${rec.datetime}</div>
            <div><span style="color:#4fc3f7">Lat:</span> ${rec.lat.toFixed(5)}\u00b0</div>
            <div><span style="color:#4fc3f7">Lon:</span> ${rec.lon.toFixed(5)}\u00b0</div>
            <div><span style="color:#4fc3f7">Alt:</span> ${rec.alt.toFixed(1)} m</div>
            <div><span style="color:#4fc3f7">Speed:</span> ${rec.speed.toFixed(1)} km/h</div>
            <div><span style="color:#4fc3f7">Dir:</span> ${rec.direction.toFixed(1)}\u00b0</div>
        `;
        if (rec.extra) {
            for (const [key, val] of Object.entries(rec.extra)) {
                html += `<div><span style="color:#666">${key}:</span> ${val}</div>`;
            }
        }
        return html;
    }

    return {
        id: 'tracking',
        priority: 20,

        isActive() {
            const tr = app.trackingRenderer;
            return !!(tr?.dataLoaded && tr.root?.visible);
        },

        getTargets(raycaster, camDist) {
            const tr = app.trackingRenderer;

            // Arrow mode: raycast against LineSegments
            if (tr?.arrowMode && tr._arrowMesh?.visible) {
                raycaster.params.Line.threshold = 0.005 * camDist;
                return [tr._arrowMesh];
            }

            // Normal mode: raycast against Points
            const pts = getVisiblePoints();
            if (pts.length > 0) {
                raycaster.params.Points.threshold = 0.004 * camDist;
            }
            return pts;
        },

        onHit(hit, event) {
            const tr = app.trackingRenderer;

            // Arrow mode
            if (tr?.arrowMode && tr._arrowMesh?.visible) {
                const info = tr.getArrowBirdInfo(hit.index);
                if (!info) return null;
                const recIdx = info.numPoints - 1;
                lastHoveredKey = info.key;
                lastHoveredIndex = recIdx;
                return formatRecord(info.key, recIdx);
            }

            // Normal mode
            const key = hit.object.userData.individualKey;
            const idx = hit.index;
            lastHoveredKey = key;
            lastHoveredIndex = idx;
            return formatRecord(key, idx);
        },

        onMiss() {
            lastHoveredKey = null;
            lastHoveredIndex = -1;
        },
    };
}
