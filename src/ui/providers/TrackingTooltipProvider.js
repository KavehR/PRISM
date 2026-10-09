/**
 * TrackingTooltipProvider.js — Tooltip provider for GPS tracking data.
 *
 * Hovers the TrackingRenderers it is given (a tracks layer's own; a
 * spin-off page: its single renderer), in normal mode (Points) and arrow
 * mode (LineSegments). Positions outside the data viewport are not hovered.
 */

/**
 * Create a tracking tooltip provider.
 * @param {Object} app - APP global object
 * @param {() => Object[]} [renderers] - TrackingRenderers to hover (default: the page's APP.trackingRenderer)
 * @returns {Object} Provider conforming to TooltipDispatcher contract
 */
export function createTrackingTooltipProvider(
    app,
    renderers = () => (app?.trackingRenderer ? [app.trackingRenderer] : [])
) {
    const owner = new Map(); // hover target → its TrackingRenderer

    function shown() {
        return renderers().filter((tr) => tr.dataLoaded && tr.root?.visible);
    }

    function formatRecord(tr, individualKey, pointIndex) {
        const individual = tr.dataLoader.dataByIndividual[individualKey];
        if (!individual || pointIndex >= individual.records.length) return null;

        const rec = individual.records[pointIndex];
        const color = tr.dataLoader.individualColors[individualKey] || '#4fc3f7';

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
            return shown().length > 0;
        },

        getTargets(raycaster, camDist) {
            owner.clear();
            const targets = [];
            for (const tr of shown()) {
                // Arrow mode: the LineSegments of all arrows
                if (tr.arrowMode && tr._arrowMesh?.visible) {
                    raycaster.params.Line.threshold = 0.005 * camDist;
                    owner.set(tr._arrowMesh, tr);
                    targets.push(tr._arrowMesh);
                    continue;
                }
                // Normal mode: each individual's Points
                for (const key in tr.positionDots) {
                    const d = tr.positionDots[key];
                    if (d.points.visible && d.geometry.drawRange.count > 0) {
                        raycaster.params.Points.threshold = 0.004 * camDist;
                        d.points.userData.individualKey = key;
                        owner.set(d.points, tr);
                        targets.push(d.points);
                    }
                }
            }
            return targets;
        },

        onHit(hit) {
            const tr = owner.get(hit.object);
            if (!tr || !tr.inFrame(hit.point)) return null;
            if (hit.object === tr._arrowMesh) {
                const info = tr.getArrowBirdInfo(hit.index);
                return info ? formatRecord(tr, info.key, info.recordIndex) : null;
            }
            return formatRecord(tr, hit.object.userData.individualKey, hit.index);
        },

        onMiss() {},
    };
}
