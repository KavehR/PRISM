/**
 * S111TooltipProvider.js — Tooltip provider for S-111 surface current arrows.
 *
 * Raycasts visible S-111 layer meshes, formats speed/direction/time/position.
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
 * @param {Object} s111Renderer - S111Renderer instance
 * @returns {Object} Provider conforming to TooltipDispatcher contract
 */
export function createS111TooltipProvider(app, s111Renderer) {
    let lastLayerIdx = -1;
    let lastHitVertex = -1;

    function getVisibleMeshes() {
        const meshes = [];
        for (const layer of s111Renderer.layers) {
            if (layer.mesh.visible) {
                layer.mesh.userData._s111LayerIdx = layer.layerIndex;
                meshes.push(layer.mesh);
            }
        }
        return meshes;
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
            return s111Renderer.layers.length > 0;
        },

        getTargets(raycaster, camDist) {
            raycaster.params.Line.threshold = 0.005 * camDist;
            return getVisibleMeshes();
        },

        onHit(hit, _event) {
            const layerIdx = hit.object.userData._s111LayerIdx;
            const layer = s111Renderer.layers.find((l) => l.layerIndex === layerIdx);
            if (!layer) return null;

            lastLayerIdx = layerIdx;
            lastHitVertex = hit.index;
            return formatHit(layer, hit.index);
        },

        onMiss() {
            lastLayerIdx = -1;
            lastHitVertex = -1;
        },

        /** Live-refresh: return updated HTML for the same cell during animation. */
        onRefresh() {
            if (lastHitVertex < 0) return null;
            const layer = s111Renderer.layers.find((l) => l.layerIndex === lastLayerIdx);
            if (!layer) return null;
            return formatHit(layer, lastHitVertex);
        },
    };
}
