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
    let lastKey = null; // the fix its last answer described: 'individual:record'

    function shown() {
        return renderers().filter((tr) => tr.dataLoaded && tr.root?.visible);
    }

    function formatRecord(tr, individualKey, pointIndex) {
        const individual = tr.dataLoader.dataByIndividual[individualKey];
        if (!individual || pointIndex >= individual.records.length) return null;

        const rec = individual.records[pointIndex];
        const color = tr.dataLoader.individualColors[individualKey] || '#4fc3f7';
        // Its group (the table's group column, else the profile's), its id
        const title = [individual.dataset || tr.dataLoader.profile?.group, individual.deviceId].filter(Boolean);
        // The fix's instant in UTC, like S-111; values the table does not give are left out
        const time = new Date(rec.timestamp)
            .toISOString()
            .replace('T', ' ')
            .replace(/\.\d+Z$/, ' UTC');
        const row = (label, text) => `<div><span style="color:#4fc3f7">${label}:</span> ${text}</div>`;
        // Units as the import profile names them; none known, none shown
        const units = tr.dataLoader.profile?.units || {};
        const value = (v, unit) => (unit ? `${v.toFixed(1)} ${unit}` : v.toFixed(1));

        let html = `
            <div style="color:${color}; font-weight:bold; margin-bottom:4px; font-size:13px;">
                ${title.join(' &mdash; ')}
            </div>
            ${row('Time', time)}
            ${row('Lat', `${rec.lat.toFixed(5)}\u00b0`)}
            ${row('Lon', `${rec.lon.toFixed(5)}\u00b0`)}
        `;
        if (rec.alt != null) html += row('Alt', value(rec.alt, units.altitude));
        if (rec.speed != null) html += row('Speed', value(rec.speed, units.speed));
        if (rec.direction != null) html += row('Dir', `${rec.direction.toFixed(1)}\u00b0`);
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
            const fix =
                hit.object === tr._arrowMesh
                    ? tr.getArrowBirdInfo(hit.index)
                    : { key: hit.object.userData.individualKey, recordIndex: hit.index };
            const html = fix ? formatRecord(tr, fix.key, fix.recordIndex) : null;
            lastKey = html ? `${fix.key}:${fix.recordIndex}` : null;
            return html;
        },

        onMiss() {
            lastKey = null;
        },

        /** Raw Data row key of the fix its last answer described (tracks rawData), or null. */
        key() {
            return lastKey;
        },
    };
}
