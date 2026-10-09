/**
 * SOSTooltipProvider.js — Tooltip provider for SOS station points.
 *
 * Raycasts the visible station meshes it is given (an SOS layer's own) and
 * formats `{stationName, observedProperty, value@currentTime, unit,
 * timestamp}` per hit. Supports 200ms live-refresh so the tooltip follows
 * the timeline scrub.
 *
 * @license MIT
 */

function _formatTime(ms) {
    if (!Number.isFinite(ms)) return '—';
    try {
        return new Date(ms)
            .toISOString()
            .replace('T', ' ')
            .replace(/\.\d+Z$/, ' UTC');
    } catch {
        return '—';
    }
}

function _formatValue(v, uom) {
    if (!Number.isFinite(v)) return 'no data';
    // Adaptive precision — small magnitudes get more decimals.
    const abs = Math.abs(v);
    const prec = abs >= 100 ? 1 : abs >= 1 ? 2 : 4;
    return `${v.toFixed(prec)}${uom ? ' ' + uom : ''}`;
}

/**
 * Build a tooltip provider for SOS stations.
 * @param {Object} app - APP global object
 * @param {() => {dataset: Object, renderer: Object}[]} stations - The SOS datasets to hover, with their renderers
 * @returns {Object} Provider conforming to TooltipDispatcher contract
 */
export function createSOSTooltipProvider(app, stations) {
    let lastDatasetId = null;
    let lastVertex = -1;

    /** datasetId → SOSStationRenderer of the stations given. */
    function _getRenderers() {
        return new Map(stations().map(({ dataset, renderer }) => [dataset.id, renderer]));
    }

    function _dataset(datasetId) {
        return stations().find(({ dataset }) => dataset.id === datasetId)?.dataset;
    }

    function _getLabel(datasetId) {
        return _dataset(datasetId)?.name || 'SOS Station';
    }

    function _getPropertyLabel(datasetId) {
        const prop = _dataset(datasetId)?.sosMetadata?.observedProperty || '';
        if (!prop) return '';
        const m = prop.match(/\/([^/]+)\/?$/);
        return m ? decodeURIComponent(m[1]) : prop;
    }

    function formatHit(datasetId, renderer, vertexIndex) {
        const data = renderer.getStationData(vertexIndex);
        if (!data) return null;
        const label = _getLabel(datasetId);
        const propLabel = _getPropertyLabel(datasetId);
        const uom = data.uom || '';

        let html = `
            <div style="color:#4fc3f7;font-weight:bold;margin-bottom:4px;font-size:13px;">
                ${label}
            </div>`;
        if (propLabel) {
            html += `<div><span style="color:#4fc3f7">Property:</span> ${propLabel}</div>`;
        }
        html += `
            <div><span style="color:#4fc3f7">Station:</span> ${data.name}</div>
            <div><span style="color:#4fc3f7">Lat:</span> ${data.lat.toFixed(4)}°</div>
            <div><span style="color:#4fc3f7">Lon:</span> ${data.lon.toFixed(4)}°</div>
            <div><span style="color:#4fc3f7">Value:</span> ${_formatValue(data.value, uom)}</div>
            <div><span style="color:#4fc3f7">Time:</span> ${_formatTime(data.time)}</div>
        `;
        if (data.totalSamples > 0 && data.idx >= 0) {
            html += `<div><span style="color:#666">Sample:</span> ${data.idx + 1} / ${data.totalSamples}</div>`;
        }
        return html;
    }

    return {
        id: 'sos',
        priority: 15,

        isActive() {
            const map = _getRenderers();
            return !!(map && map.size > 0);
        },

        getTargets(raycaster, camDist) {
            // Slightly looser Points threshold than default to make the
            // fixed-pixel-size stations hoverable at arm's length. 0.004×
            // camera distance gives roughly-pixel-accurate picking at
            // typical orbit distances.
            raycaster.params.Points.threshold = 0.004 * camDist;
            const targets = [];
            const map = _getRenderers();
            if (!map) return targets;
            for (const [datasetId, renderer] of map.entries()) {
                const mesh = renderer.getVisibleMesh?.();
                if (!mesh || !mesh.visible) continue;
                mesh.userData._sosDatasetId = datasetId;
                targets.push(mesh);
            }
            return targets;
        },

        onHit(hit, _event) {
            const datasetId = hit.object.userData._sosDatasetId;
            const map = _getRenderers();
            const renderer = map ? map.get(datasetId) : null;
            if (!renderer) return null;
            lastDatasetId = datasetId;
            lastVertex = hit.index;
            return formatHit(datasetId, renderer, hit.index);
        },

        onMiss() {
            lastDatasetId = null;
            lastVertex = -1;
        },

        onRefresh() {
            if (lastVertex < 0 || !lastDatasetId) return null;
            const map = _getRenderers();
            const renderer = map ? map.get(lastDatasetId) : null;
            if (!renderer) return null;
            return formatHit(lastDatasetId, renderer, lastVertex);
        },
    };
}
