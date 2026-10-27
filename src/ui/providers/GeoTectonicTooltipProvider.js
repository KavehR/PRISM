/**
 * GeoTectonicTooltipProvider.js — Tooltip provider for geo-tectonic vector
 * features (faults, volcanoes, earthquakes, landslides, drill sites, etc.).
 *
 * Uses screen-space picking for seismicity Points (projects world positions
 * to screen pixels and finds the nearest to the cursor). Falls back to
 * standard Three.js raycasting for line/polygon features.
 *
 * Hovers the GeoTectonicRenderers it is given (a vector-features layer's own).
 * Emits `geotectonic:hover` / `geotectonic:hover:clear` via EventBus for Legend panel sync.
 */

import { eventBus } from '../../utils/EventBus.js';
import * as THREE from 'three';
import { quakeFields } from '../../data/featureStyles.js';

const SKIP_FIELDS = new Set(['Id', 'FID_1', 'Rowid_', 'Rowid_1', 'Rowid_12', 'Shape_Leng', 'SHAPE_len', 'Shape_Leng']);
const _v3 = new THREE.Vector3();
const LINE2_PICK_PX = 6; // CSS pixels around a thick line's width that still hit it

// Every vector-features layer has its own provider and each answers a pick:
// the Legend lights the nearest answer of the pointer's move, after the
// dispatcher cleared the one it had (the previous provider's onMiss)
let legendPick = null; // {event, distance, hover}

function lightLegend(event, distance, hover) {
    if (legendPick?.event !== event) {
        legendPick = { event, distance: Infinity, hover: null };
        queueMicrotask(() => {
            const pick = legendPick;
            legendPick = null;
            if (pick?.hover) eventBus.emit('geotectonic:hover', pick.hover);
        });
    }
    if (distance < legendPick.distance) {
        legendPick.distance = distance;
        legendPick.hover = hover;
    }
}

/**
 * Create a geo-tectonic tooltip provider.
 * @param {{camera: () => Object, canvas: () => Element}} screen - What the user
 *   sees through and the canvas drawn into (the layer host)
 * @param {() => Object[]} renderers - The GeoTectonicRenderers to hover
 * @returns {Object} Provider conforming to TooltipDispatcher contract
 */
export function createGeoTectonicTooltipProvider(screen, renderers) {
    /** The renderers given that draw something now. */
    const shownRenderers = () =>
        renderers().filter(
            (r) => r?.layers.size > 0 && (r._projection === 'planar' ? r.groupPlanar : r.groupSpherical).visible
        );

    let lastHit = null;
    const PICK_PAD = 3; // extra CSS pixels around the rendered dot
    const PICK_MIN = 6; // minimum pick radius in CSS pixels
    const LINE_SCREEN_MAX = 20; // max CSS-pixel distance for line hits
    const owner = new Map(); // raycast target → its renderer

    /**
     * Screen-space distance guard: geometry lives in lon/lat local space
     * where the group transform makes the 3D threshold (degrees) much
     * coarser than screen pixels. Project the hit point (closest point ON
     * the line segment) to screen: far from the cursor is no hit. Without
     * the host's camera and canvas, every hit counts.
     */
    function farFromCursor(point, event) {
        const cam = screen?.camera?.();
        const canvas = screen?.canvas?.();
        if (!cam || !canvas) return false;
        const rect = canvas.getBoundingClientRect();
        _v3.copy(point).project(cam);
        const sx = ((1 + _v3.x) * rect.width) / 2;
        const sy = ((1 - _v3.y) * rect.height) / 2;
        const mouseX = event.clientX - rect.left;
        const mouseY = event.clientY - rect.top;
        return (sx - mouseX) ** 2 + (sy - mouseY) ** 2 > LINE_SCREEN_MAX ** 2;
    }

    return {
        id: 'geotectonic',
        priority: 16, // after SOS (15), so station hits win

        isActive() {
            return shownRenderers().length > 0;
        },

        /**
         * Screen-space picking for Points (earthquakes, volcanoes, etc.).
         * Projects each point to screen coords and finds the nearest
         * within a per-point pick radius derived from rendered dot size.
         */
        onScreenPick(event, camera, rect) {
            let bestDist = Infinity;
            let bestRenderer = null;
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
            const shown = shownRenderers().flatMap((renderer) =>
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
                        bestRenderer = renderer;
                        bestLayer = layer;
                        bestFeatureIdx = featureIndices ? featureIndices[i] : i;
                        bestFeature = layer.data.features[bestFeatureIdx];
                    }
                }
            }

            if (!bestLayer || !bestFeature) return null;

            // Build tooltip HTML
            lastHit = { layer: bestLayer, feature: bestFeature, featureIndex: bestFeatureIdx, style: bestLayer.style };
            lightLegend(event, bestDist, {
                layerLabel: bestLayer.style.label || bestLayer.name,
                layerName: bestLayer.name,
            });
            return {
                html: featureTooltipHTML(bestRenderer, bestLayer, bestFeature, bestLayer.style),
                distance: bestDist,
            };
        },

        getTargets(raycaster, camDist) {
            owner.clear();
            const shown = shownRenderers();
            if (shown.length === 0) return [];
            // Every layer shares the view, so one group scale sets the threshold.
            const s = shown[0].groupPlanar.scale;
            const avgSc = Math.max(1e-6, (s.x + s.z) / 2);
            raycaster.params.Line.threshold = (0.008 * camDist) / avgSc;
            // Thick lines (dark styles) are hit within their width and a few pixels
            raycaster.params.Line2 = { threshold: LINE2_PICK_PX };
            const targets = [];
            for (const renderer of shown) {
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
            if (farFromCursor(hit.point, event)) return null;

            const resolved = renderer.resolveHit(hit);
            if (!resolved) return null;
            lastHit = resolved;

            const { layer, feature, style } = resolved;
            lightLegend(event, 0, { layerLabel: style.label || layer.name, layerName: layer.name });
            return featureTooltipHTML(renderer, layer, feature, style);
        },

        onMiss() {
            lastHit = null;
            eventBus.emit('geotectonic:hover:clear');
        },

        /** Raw Data row key of the feature its last answer described (vector-features rawData), or null. */
        key() {
            return lastHit ? `${lastHit.layer.name}:${lastHit.featureIndex}` : null;
        },
    };
}

/** '#rrggbb' of an [r, g, b] (0..1) colour */
function _hex(rgb) {
    return (
        '#' +
        rgb
            .map((v) =>
                Math.round(v * 255)
                    .toString(16)
                    .padStart(2, '0')
            )
            .join('')
    );
}

/** Text made safe for HTML */
function _esc(text) {
    return String(text).replace(
        /[&<>"']/g,
        (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
    );
}

/** A web address to link to (http or https), else null */
function _webAddress(value) {
    return typeof value === 'string' && /^https?:\/\/[^\s"'<>]+$/.test(value) ? value : null;
}

/** A picture (https only) and its credit: author · licence · source, linked to its page */
function _pictureHTML(picture) {
    const url = _webAddress(picture?.url);
    if (!url?.startsWith('https://')) return '';
    const credit = [picture.credit, picture.licence, picture.source].filter(Boolean).map(_esc).join(' \u00b7 ');
    const page = _webAddress(picture.page);
    const caption = page
        ? `<a href="${_esc(page)}" target="_blank" rel="noopener" style="color:#7fa7b8;">${credit}</a>`
        : credit;
    return (
        `<img src="${_esc(url)}" alt="" style="display:block;width:240px;height:160px;object-fit:contain;` +
        `background:#0a0a14;border-radius:3px;margin:4px 0 2px;">` +
        `<div style="color:#888;font-size:10px;margin-bottom:4px;">${caption}</div>`
    );
}

/**
 * A feature's tooltip: its layer's name (an earthquake's magnitude), its
 * picture and credit (its own `_picture`, else its layer's), its place and
 * height, its fields (those starting with "_" kept out); every value shown
 * as text, a web address as a link.
 */
export function featureTooltipHTML(renderer, layer, feature, style) {
    const props = feature.properties || {};
    const g = feature.geometry;

    // Earthquakes: the colour of their dot (the dataset's own magnitude ramp)
    let colorHex;
    const mag = style.seismicity ? props[quakeFields(style).magnitude] : null;
    if (mag != null) {
        colorHex = _hex(renderer.magnitudeColor(mag));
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
    html += `<div style="font-weight:bold;color:${colorHex};margin-bottom:3px;">${_esc(title)}</div>`;
    html += _pictureHTML(props._picture ?? style.picture);

    if (g && g.type === 'Point' && g.coordinates) {
        const [lon, lat, z] = g.coordinates;
        html += `<div style="color:#aaa;font-size:11px;">${lat.toFixed(4)}\u00b0N, ${lon.toFixed(4)}\u00b0E</div>`;
        if (Number.isFinite(z)) {
            // Points with their own altitude (style.ownHeights) give it in metres; earthquakes their depth in km
            const height = !style.ownHeights
                ? `Depth: ${z.toFixed(1)} km`
                : z < 0
                  ? `Depth: ${+(-z).toFixed(1)} m`
                  : `Altitude: ${+z.toFixed(1)} m`;
            html += `<div style="color:#aaa;font-size:11px;">${height}</div>`;
        }
    }

    const entries = Object.entries(props).filter(([k, v]) => {
        if (SKIP_FIELDS.has(k) || k.startsWith('_')) return false;
        if (v === null || v === '' || v === 0) return false;
        return true;
    });

    if (entries.length > 0) {
        html += `<table style="margin-top:4px;border-collapse:collapse;font-size:11px;">`;
        for (const [key, val] of entries.slice(0, 10)) {
            const label = _esc(_humanizeKey(key));
            const raw = _isTimestamp(key, val)
                ? _formatTimestamp(val)
                : typeof val === 'number'
                  ? _formatNum(val)
                  : String(val).substring(0, 120);
            const link = _webAddress(val);
            const display = link
                ? `<a href="${_esc(link)}" target="_blank" rel="noopener" style="color:#4fc3f7;word-break:break-all;">${_esc(raw)}</a>`
                : _esc(raw);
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
