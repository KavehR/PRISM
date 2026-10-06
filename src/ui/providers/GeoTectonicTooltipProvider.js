/**
 * GeoTectonicTooltipProvider.js — Tooltip provider for geo-tectonic vector
 * features (faults, volcanoes, earthquakes, landslides, drill sites, etc.).
 *
 * Uses screen-space picking for seismicity Points (projects world positions
 * to screen pixels and finds the nearest to the cursor). Falls back to
 * standard Three.js raycasting for line/polygon features.
 *
 * Registers with TooltipDispatcher at priority 15 (between S-111=10 and Tracking=20).
 * Emits `geotectonic:hover` / `geotectonic:hover:clear` via EventBus for Legend panel sync.
 */

import { eventBus } from '../../utils/EventBus.js';
import { vectorFeatureLayers } from '../../layers/VectorFeaturesLayer.js';
import * as THREE from 'three';

const SKIP_FIELDS = new Set(['Id', 'FID_1', 'Rowid_', 'Rowid_1', 'Rowid_12', 'Shape_Leng', 'SHAPE_len', 'Shape_Leng']);
const _v3 = new THREE.Vector3();

/**
 * The GeoTectonicRenderers of the vector-features layers shown now.
 * @returns {Object[]}
 */
function shownRenderers(app) {
    return vectorFeatureLayers(app)
        .map((l) => l.renderer)
        .filter((r) => r?.layers.size > 0 && (r._projection === 'planar' ? r.groupPlanar : r.groupSpherical).visible);
}

/**
 * Create a geo-tectonic tooltip provider over every vector-features layer.
 * @param {Object} app - APP global
 * @returns {Object} Provider conforming to TooltipDispatcher contract
 */
export function createGeoTectonicTooltipProvider(app) {
    let lastHit = null;
    const PICK_PAD = 3; // extra CSS pixels around the rendered dot
    const PICK_MIN = 6; // minimum pick radius in CSS pixels
    const LINE_SCREEN_MAX = 20; // max CSS-pixel distance for line hits
    const owner = new Map(); // raycast target → its renderer

    return {
        id: 'geotectonic',
        priority: 16, // after SOS (15), so station hits win

        isActive() {
            return shownRenderers(app).length > 0;
        },

        /**
         * Screen-space picking for Points (earthquakes, volcanoes, etc.).
         * Projects each point to screen coords and finds the nearest
         * within a per-point pick radius derived from rendered dot size.
         */
        onScreenPick(event, camera, rect) {
            let bestDist = Infinity;
            let bestLayer = null;
            let bestFeatureIdx = -1;
            let bestFeature = null;

            const mouseX = event.clientX - rect.left;
            const mouseY = event.clientY - rect.top;
            const halfW = rect.width / 2;
            const halfH = rect.height / 2;
            const dpr = window.devicePixelRatio || 1;

            // Ensure camera matrices are current (may have moved since last render)
            camera.updateMatrixWorld();

            // Every shown layer's points
            const shown = shownRenderers(app).flatMap((renderer) =>
                [...renderer.layers.values()].map((layer) => ({ renderer, layer }))
            );
            for (const { renderer, layer } of shown) {
                if (!layer.visible) continue;
                const mesh = layer[(renderer._projection === 'planar' ? 'mesh' : 'sphere') + 'Points'];
                if (!mesh || !mesh.visible) continue;
                const pos = mesh.geometry.attributes.position;
                if (!pos) continue;

                // Ensure mesh matrixWorld is current (parent group may have moved)
                mesh.updateMatrixWorld();

                const featureIndices = mesh.userData?.featureIndices;
                const sizeAttr = mesh.geometry.attributes.pointSize;
                const uniformSize = mesh.material?.uniforms?.uSize?.value;
                // Timeline reveal: only pick dots whose timeNorm ≤ threshold
                const timeNormAttr = mesh.geometry.attributes.timeNorm;
                const timeThreshold = mesh.material?.uniforms?.u_timeThreshold?.value;

                for (let i = 0; i < pos.count; i++) {
                    if (timeNormAttr && timeThreshold != null && timeNormAttr.getX(i) > timeThreshold) continue;
                    _v3.set(pos.getX(i), pos.getY(i), pos.getZ(i));
                    _v3.applyMatrix4(mesh.matrixWorld);
                    // Skip points outside the data viewport
                    if (!renderer.isPointInViewport(_v3)) continue;
                    _v3.project(camera);
                    // Outside frustum (NDC z: -1 = near, +1 = far)
                    if (_v3.z < -1 || _v3.z > 1) continue;
                    // NDC → pixel
                    const sx = (1 + _v3.x) * halfW;
                    const sy = (1 - _v3.y) * halfH;
                    const dx = sx - mouseX;
                    const dy = sy - mouseY;
                    const dist = Math.sqrt(dx * dx + dy * dy);
                    // Per-point pick radius: dot's CSS radius + padding
                    const ptSize = sizeAttr ? sizeAttr.getX(i) : uniformSize || 4;
                    const pickR = Math.max(PICK_MIN, ptSize / (2 * dpr) + PICK_PAD);
                    if (dist < pickR && dist < bestDist) {
                        bestDist = dist;
                        bestLayer = layer;
                        bestFeatureIdx = featureIndices ? featureIndices[i] : i;
                        bestFeature = layer.data.features[bestFeatureIdx];
                    }
                }
            }

            if (!bestLayer || !bestFeature) return null;

            // Build tooltip HTML
            lastHit = { layer: bestLayer, feature: bestFeature, featureIndex: bestFeatureIdx, style: bestLayer.style };
            eventBus.emit('geotectonic:hover', {
                layerLabel: bestLayer.style.label || bestLayer.name,
                layerName: bestLayer.name,
            });
            return _buildTooltipHTML(bestLayer, bestFeature, bestLayer.style);
        },

        getTargets(raycaster, camDist) {
            owner.clear();
            const renderers = shownRenderers(app);
            if (renderers.length === 0) return [];
            // Every layer shares the view, so one group scale sets the threshold.
            const s = renderers[0].groupPlanar.scale;
            const avgSc = Math.max(1e-6, (s.x + s.z) / 2);
            raycaster.params.Line.threshold = (0.008 * camDist) / avgSc;
            const targets = [];
            for (const renderer of renderers) {
                for (const { mesh } of renderer.getRaycastTargets()) {
                    owner.set(mesh, renderer);
                    targets.push(mesh);
                }
            }
            return targets;
        },

        onHit(hit, event) {
            const renderer = owner.get(hit.object);
            if (!renderer || !renderer.isPointInViewport(hit.point)) return null;
            // Screen-space distance guard: geometry lives in lon/lat local
            // space where the group transform makes the 3D threshold
            // (degrees) much coarser than screen pixels. Project the
            // hit point (closest point ON the line segment) to screen
            // and reject if it is far from the cursor.
            const cam = app.camera;
            const rect = app.renderer.domElement.getBoundingClientRect();
            _v3.copy(hit.point).project(cam);
            const sx = ((1 + _v3.x) * rect.width) / 2;
            const sy = ((1 - _v3.y) * rect.height) / 2;
            const mouseX = event.clientX - rect.left;
            const mouseY = event.clientY - rect.top;
            if ((sx - mouseX) ** 2 + (sy - mouseY) ** 2 > LINE_SCREEN_MAX ** 2) return null;

            const resolved = renderer.resolveHit(hit);
            if (!resolved) return null;
            lastHit = resolved;

            const { layer, feature, style } = resolved;
            eventBus.emit('geotectonic:hover', { layerLabel: style.label || layer.name, layerName: layer.name });
            return _buildTooltipHTML(layer, feature, style);
        },

        onMiss() {
            lastHit = null;
            eventBus.emit('geotectonic:hover:clear');
        },
    };
}

// Magnitude → RGB color ramp (must match GeoTectonicRenderer's MAG_COLORS)
const _MAG_COLORS = [
    [4.0, 0.3, 0.8, 0.3], // M4 — green
    [5.0, 1.0, 1.0, 0.2], // M5 — yellow
    [6.0, 1.0, 0.7, 0.1], // M6 — orange
    [7.0, 1.0, 0.3, 0.1], // M7 — red-orange
    [8.0, 0.9, 0.1, 0.1], // M8 — red
    [9.0, 0.6, 0.0, 0.1], // M9 — dark red
];

function _magnitudeColorHex(mag) {
    const m = Math.max(4, mag || 4);
    let r = 0.3,
        g = 0.8,
        b = 0.3;
    for (let i = _MAG_COLORS.length - 1; i >= 0; i--) {
        if (m >= _MAG_COLORS[i][0]) {
            const lo = _MAG_COLORS[i];
            const hi = _MAG_COLORS[i + 1] || lo;
            if (lo !== hi) {
                const t = Math.min(1, (m - lo[0]) / (hi[0] - lo[0]));
                r = lo[1] + (hi[1] - lo[1]) * t;
                g = lo[2] + (hi[2] - lo[2]) * t;
                b = lo[3] + (hi[3] - lo[3]) * t;
            } else {
                r = lo[1];
                g = lo[2];
                b = lo[3];
            }
            break;
        }
    }
    const toHex = (v) =>
        Math.round(v * 255)
            .toString(16)
            .padStart(2, '0');
    return '#' + toHex(r) + toHex(g) + toHex(b);
}

function _buildTooltipHTML(layer, feature, style) {
    const props = feature.properties || {};
    const g = feature.geometry;

    // For seismicity features, use magnitude-based color matching the
    // rendered dot color (GeoTectonicRenderer's MAG_COLORS ramp).
    let colorHex;
    const mag = style.seismicity ? props.mag || props.Magnitude : null;
    if (mag != null) {
        colorHex = _magnitudeColorHex(mag);
    } else {
        const rawColor = style.color || 0xaaaaaa;
        const cr = (rawColor >> 16) & 0xff,
            cg = (rawColor >> 8) & 0xff,
            cb = rawColor & 0xff;
        const lum = (cr * 0.299 + cg * 0.587 + cb * 0.114) / 255;
        colorHex =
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
    }

    // Magnitude in header for seismicity (reuses mag from color lookup above)
    const title = mag != null ? `${style.label || layer.name} (M${Number(mag).toFixed(1)})` : style.label || layer.name;

    let html = `<div style="font-size:12px;max-width:280px;">`;
    html += `<div style="font-weight:bold;color:${colorHex};margin-bottom:3px;">${title}</div>`;

    if (g && g.type === 'Point' && g.coordinates) {
        const [lon, lat] = g.coordinates;
        html += `<div style="color:#aaa;font-size:11px;">${lat.toFixed(4)}\u00b0N, ${lon.toFixed(4)}\u00b0E</div>`;
        if (g.coordinates.length > 2) {
            html += `<div style="color:#aaa;font-size:11px;">Depth: ${g.coordinates[2].toFixed(1)} km</div>`;
        }
    }

    const entries = Object.entries(props).filter(([k, v]) => {
        if (SKIP_FIELDS.has(k)) return false;
        if (v === null || v === '' || v === 0) return false;
        return true;
    });

    if (entries.length > 0) {
        html += `<table style="margin-top:4px;border-collapse:collapse;font-size:11px;">`;
        for (const [key, val] of entries.slice(0, 10)) {
            const label = _humanizeKey(key);
            const raw = _isTimestamp(key, val)
                ? _formatTimestamp(val)
                : typeof val === 'number'
                  ? _formatNum(val)
                  : String(val).substring(0, 120);
            const isUrl = typeof val === 'string' && /^https?:\/\//.test(val);
            const display = isUrl
                ? `<a href="${raw}" target="_blank" rel="noopener" style="color:#4fc3f7;word-break:break-all;">${raw}</a>`
                : raw;
            html += `<tr><td style="color:#888;padding:1px 6px 1px 0;white-space:nowrap;vertical-align:top;">${label}</td>`;
            html += `<td style="color:#ddd;word-break:break-all;">${display}</td></tr>`;
        }
        if (entries.length > 10) {
            html += `<tr><td colspan="2" style="color:#666;font-style:italic;">+${entries.length - 10} more fields</td></tr>`;
        }
        html += `</table>`;
    }

    html += `</div>`;
    return html;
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

const _TIME_KEYS = /^(time|updated|date|created|modified|timestamp|start|end)$/i;

function _isTimestamp(key, val) {
    return typeof val === 'number' && _TIME_KEYS.test(key) && val > 1e11 && val < 1e14;
}

function _formatTimestamp(ms) {
    const d = new Date(ms);
    if (isNaN(d.getTime())) return String(ms);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}Z`;
}
