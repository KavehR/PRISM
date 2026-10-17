/**
 * S111TooltipProvider.js — Tooltip provider for vector-field arrows (S-111,
 * MEDSEA and streamed currents).
 *
 * Raycasts the shown arrow meshes, formats speed (in the dataset's own
 * unit)/direction/time/position under the dataset's name.
 * Supports 200ms live-refresh for updating values during timeline animation.
 * Registers with TooltipDispatcher.
 */

const COMPASS_DIRS = [
    'N',
    'NNE',
    'NE',
    'ENE',
    'E',
    'ESE',
    'SE',
    'SSE',
    'S',
    'SSW',
    'SW',
    'WSW',
    'W',
    'WNW',
    'NW',
    'NNW',
];

function formatTime(d) {
    if (!d) return '\u2014';
    return d
        .toISOString()
        .replace('T', ' ')
        .replace(/\.\d+Z$/, ' UTC');
}

function formatDir(deg) {
    return COMPASS_DIRS[Math.round(deg / 22.5) % 16];
}

const KNOTS_PER_MS = 1.94384;
// How data write metres per second and knots
const METRES_PER_SECOND = /^(m\/s|m s-1|m\.s-1|m s\^-1|m\/sec|meters? per second|metres? per second|meter second-1)$/i;
const KNOTS = /^(kn|kt|kts|knots?)$/i;

/** 'm/s' or 'kn' for the ways data write those units, else the unit as written. */
function speedUnit(unit) {
    const u = String(unit || '').trim();
    if (METRES_PER_SECOND.test(u)) return 'm/s';
    if (KNOTS.test(u)) return 'kn';
    return u;
}

/** A speed in its own unit; m/s and knots also in the other. */
function formatSpeed(speed, unit) {
    const u = speedUnit(unit);
    if (u === 'm/s') return `${speed.toFixed(2)} m/s (${(speed * KNOTS_PER_MS).toFixed(1)} kn)`;
    if (u === 'kn') return `${speed.toFixed(2)} kn (${(speed / KNOTS_PER_MS).toFixed(2)} m/s)`;
    return u ? `${speed.toFixed(2)} ${u}` : speed.toFixed(2);
}

/**
 * Create an S-111 tooltip provider.
 * @param {Object} app - APP global object
 * @param {() => Object[]} grids - The S111Renderer layers drawn now (every vector field's)
 * @param {Object} [dataset] - The vector field: its name heads the tooltip, its unit (dataMetadata.unit) the speeds
 * @returns {Object} Provider conforming to TooltipDispatcher contract
 */
export function createS111TooltipProvider(app, grids, dataset = null) {
    let lastGrid = null;
    let lastHitVertex = -1;
    const byMesh = new Map();

    function getVisibleMeshes() {
        byMesh.clear();
        for (const grid of grids()) {
            if (grid.mesh.visible) byMesh.set(grid.mesh, grid);
        }
        return [...byMesh.keys()];
    }

    function formatHit(layer, vertexIndex) {
        const data = layer.getArrowData(vertexIndex);
        if (!data) return null;

        const compass = formatDir(data.direction);

        let html = `
            <div style="color:#4fc3f7;font-weight:bold;margin-bottom:4px;font-size:13px;">
                ${dataset?.name || 'Currents'}
            </div>
            <div><span style="color:#4fc3f7">Time:</span> ${formatTime(data.time)}</div>
            <div><span style="color:#4fc3f7">Step:</span> ${data.step + 1} / ${data.totalSteps}</div>
            <div><span style="color:#4fc3f7">Lat:</span> ${data.lat.toFixed(4)}\u00b0</div>
            <div><span style="color:#4fc3f7">Lon:</span> ${data.lon.toFixed(4)}\u00b0</div>
        `;
        if (Number.isFinite(data.depth)) {
            html += `<div><span style="color:#4fc3f7">Depth:</span> ${data.depth.toFixed(1)} m</div>`;
        }
        html += `
            <div><span style="color:#4fc3f7">Speed:</span> ${formatSpeed(data.speed, dataset?.dataMetadata?.unit)}</div>
            <div><span style="color:#4fc3f7">Direction:</span> ${data.direction.toFixed(1)}\u00b0 ${compass}</div>
        `;
        if (data.org) html += `<div><span style="color:#666">Source:</span> ${data.org}</div>`;
        if (data.period) html += `<div><span style="color:#666">Period:</span> ${data.period}</div>`;
        return html;
    }

    return {
        id: 's111',
        priority: 10,

        isActive() {
            return grids().length > 0;
        },

        getTargets(raycaster, camDist) {
            raycaster.params.Line.threshold = 0.005 * camDist;
            return getVisibleMeshes();
        },

        onHit(hit, _event) {
            const grid = byMesh.get(hit.object);
            if (!grid) return null;

            lastGrid = grid;
            lastHitVertex = hit.index;
            return formatHit(grid, hit.index);
        },

        onMiss() {
            lastGrid = null;
            lastHitVertex = -1;
        },

        /** Live-refresh: return updated HTML for the same cell during animation. */
        onRefresh() {
            if (lastHitVertex < 0 || !lastGrid?.mesh.visible) return null;
            return formatHit(lastGrid, lastHitVertex);
        },

        /** Raw Data row key of the cell its last answer described (vector-field rawData), or null. */
        key() {
            return lastHitVertex < 0 ? null : (lastGrid?.getArrowData(lastHitVertex)?.key ?? null);
        },
    };
}
