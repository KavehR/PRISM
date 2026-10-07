/**
 * S111TooltipProvider.js — Tooltip provider for vector-field arrows (S-111,
 * MEDSEA and streamed currents).
 *
 * Raycasts the shown arrow meshes, formats speed/direction/time/position.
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

/**
 * Create an S-111 tooltip provider.
 * @param {Object} app - APP global object
 * @param {() => Object[]} grids - The S111Renderer layers drawn now (every vector field's)
 * @returns {Object} Provider conforming to TooltipDispatcher contract
 */
export function createS111TooltipProvider(app, grids) {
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

        const spdKnots = (data.speed * 1.94384).toFixed(1);
        const spdMs = data.speed.toFixed(2);
        const compass = formatDir(data.direction);

        const headerLabel = Number.isFinite(data.depth) ? 'S-111 Current (3D)' : 'S-111 Surface Current';
        let html = `
            <div style="color:#4fc3f7;font-weight:bold;margin-bottom:4px;font-size:13px;">
                ${headerLabel}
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
            <div><span style="color:#4fc3f7">Speed:</span> ${spdMs} m/s (${spdKnots} kn)</div>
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
    };
}
