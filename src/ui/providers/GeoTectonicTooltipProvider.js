/**
 * GeoTectonicTooltipProvider.js — Tooltip provider for geo-tectonic vector
 * features (faults, volcanoes, earthquakes, landslides, drill sites, etc.).
 *
 * Raycasts GeoTectonicRenderer line/point meshes, formats attribute data
 * from the original shapefile DBF records.
 *
 * Registers with TooltipDispatcher at priority 15 (between S-111=10 and Tracking=20).
 * Emits `geotectonic:hover` / `geotectonic:hover:clear` via EventBus for Legend panel sync.
 */

import { eventBus } from '../../utils/EventBus.js';

const SKIP_FIELDS = new Set(['Id', 'FID_1', 'Rowid_', 'Rowid_1', 'Rowid_12', 'Shape_Leng', 'SHAPE_len', 'Shape_Leng']);

/**
 * Create a geo-tectonic tooltip provider.
 * @param {Object} app - APP global
 * @param {import('../../rendering/renderers/GeoTectonicRenderer.js').GeoTectonicRenderer} renderer
 * @returns {Object} Provider conforming to TooltipDispatcher contract
 */
export function createGeoTectonicTooltipProvider(app, renderer) {
    let lastHit = null;

    return {
        id: 'geotectonic',
        priority: 15,

        isActive() {
            return renderer.layers.size > 0;
        },

        getTargets(raycaster, camDist) {
            // Geometry lives in lon/lat local space; groupPlanar scales it
            // down to scene units. Three.js raycast converts threshold to
            // local space dividing by mesh.scale (1), not the parent group
            // scale. Compensate so picking works in degree-space.
            const s = renderer.groupPlanar.scale;
            const avgSc = Math.max(1e-6, (s.x + s.z) / 2);
            raycaster.params.Line.threshold = (0.008 * camDist) / avgSc;
            raycaster.params.Points.threshold = (0.012 * camDist) / avgSc;
            return renderer.getRaycastTargets().map((t) => t.mesh);
        },

        onHit(hit, event) {
            if (!renderer.isPointInViewport(hit.point)) return null;
            const resolved = renderer.resolveHit(hit);
            if (!resolved) return null;
            lastHit = resolved;

            const { layer, feature, style } = resolved;
            const props = feature.properties || {};

            // Ensure tooltip title is readable: brighten dark colors
            const rawColor = style.color || 0xaaaaaa;
            const cr = (rawColor >> 16) & 0xff,
                cg = (rawColor >> 8) & 0xff,
                cb = rawColor & 0xff;
            const lum = (cr * 0.299 + cg * 0.587 + cb * 0.114) / 255;
            const colorHex =
                lum < 0.35
                    ? '#' +
                      Math.min(255, cr + 140)
                          .toString(16)
                          .padStart(2, '0') +
                      Math.min(255, cg + 140)
                          .toString(16)
                          .padStart(2, '0') +
                      Math.min(255, cb + 140)
                          .toString(16)
                          .padStart(2, '0')
                    : '#' + rawColor.toString(16).padStart(6, '0');

            // Notify Legend panel of hovered layer type
            eventBus.emit('geotectonic:hover', { layerLabel: style.label || layer.name, layerName: layer.name });

            let html = `<div style="font-size:12px;max-width:280px;">`;
            html += `<div style="font-weight:bold;color:${colorHex};margin-bottom:3px;">${style.label || layer.name}</div>`;

            // Coordinates
            const g = feature.geometry;
            if (g && g.type === 'Point' && g.coordinates) {
                const [lon, lat] = g.coordinates;
                html += `<div style="color:#aaa;font-size:11px;">${lat.toFixed(4)}\u00b0N, ${lon.toFixed(4)}\u00b0E</div>`;
                if (g.coordinates.length > 2) {
                    html += `<div style="color:#aaa;font-size:11px;">Depth: ${g.coordinates[2].toFixed(1)} km</div>`;
                }
            }

            // Attributes
            const entries = Object.entries(props).filter(([k, v]) => {
                if (SKIP_FIELDS.has(k)) return false;
                if (v === null || v === '' || v === 0) return false;
                return true;
            });

            if (entries.length > 0) {
                html += `<table style="margin-top:4px;border-collapse:collapse;font-size:11px;">`;
                for (const [key, val] of entries.slice(0, 10)) {
                    const label = _humanizeKey(key);
                    const display = typeof val === 'number' ? _formatNum(val) : String(val).substring(0, 60);
                    html += `<tr><td style="color:#888;padding:1px 6px 1px 0;white-space:nowrap;">${label}</td>`;
                    html += `<td style="color:#ddd;">${display}</td></tr>`;
                }
                if (entries.length > 10) {
                    html += `<tr><td colspan="2" style="color:#666;font-style:italic;">+${entries.length - 10} more fields</td></tr>`;
                }
                html += `</table>`;
            }

            html += `</div>`;
            return html;
        },

        onMiss() {
            lastHit = null;
            eventBus.emit('geotectonic:hover:clear');
        },
    };
}

function _humanizeKey(key) {
    return key
        .replace(/_/g, ' ')
        .replace(/([a-z])([A-Z])/g, '$1 $2')
        .replace(/\b\w/g, (c) => c.toUpperCase());
}

function _formatNum(n) {
    if (Number.isInteger(n)) return n.toLocaleString();
    return n.toFixed(n < 10 ? 4 : 2);
}
