/**
 * Measure.js - The scale ruler and the Measure tool at the 3-D view's bottom right, both projections (Kaveh 2026-11-27:
 * "a progressive small 3-steps ruler at the bottom-right of both projection views, with 3 dynamic values changing
 * depending the zoom value, like |0-----------500km-----------1000km| ... the value should always correspond to the
 * area directly beneath the ruler. Next the ruler, add a "measure" button, letting create 2 vertex and a segment
 * between them ... Escape, should erase the placed vertices and the segment between them").
 *
 * The ruler: the drawn ground under its two ends (CameraGround: the terrain as drawn, seabed included, else sea level),
 * the great-circle distance between them, a 1-2-5 length that fits, labelled 0, half and whole; hidden over no ground.
 * The Measure tool (his choices: "Map distance", "On the ground", "Stays, next click restarts"): a click (no drag)
 * places a vertex on the drawn ground; the second follows the pointer, its great-circle distance beside it; a second
 * click fixes it, the distance then beside it; the path laid on the ground along the great circle, drawn over
 * everything (the plane's view, the globe's near side); a click after starts a new measure; Escape erases it, Escape
 * again or the button turns Measure off. Drags still turn the view; clicks go to Measure alone while it is on.
 *
 * @license MIT
 */
import * as THREE from 'three';
import { drawnGround, globeGroundRadius, groundAlong, nearestGround, placeOf, planeGroundY } from './CameraGround.js';
import { GLOBE_R, lonLatToSphere } from '../utils/CoordinateTransforms.js';
import { grownRadius } from '../layers/grownGlobe.js';

/** The Earth's radius the distances are taken on, metres (the app's sphere) */
export const EARTH_RADIUS_M = 6_371_000;
/**
 * The ruler's widest, CSS pixels: its length the 1-2-5 value that fits, so never under 0.4 of it (90 px: room for its
 * labels, centred on their ticks)
 */
export const RULER_MAX_PX = 225;
/** A press moved less than this (CSS pixels) is a click */
const CLICK_PX = 5;
/** The path's points: one each this many degrees of arc, at most PATH_MAX segments */
const PATH_STEP_DEG = 0.25;
const PATH_MAX = 128;
/** Its colour: the view's buttons' when on */
export const MEASURE_COLOR = 0x4fc3f7;
const LINE_PX = 2;
const VERTEX_PX = 9;
const ORDER = 100001; // after every layer and the footprints
/** The ruler and the drawn path read the ground again this often while the camera stands (tiles come) */
const REREAD_MS = 400;
/** While the camera moves the ruler follows at most this often (two marches of the ground: ~1 ms) */
const RULER_FOLLOW_MS = 100;
const DEG = Math.PI / 180;

/**
 * @param {{lon: number, lat: number}} a - Degrees
 * @param {{lon: number, lat: number}} b
 * @returns {number} The great-circle distance between two places, metres (haversine on EARTH_RADIUS_M)
 */
export function greatCircleMetres(a, b) {
    const dLat = (b.lat - a.lat) * DEG;
    const dLon = (b.lon - a.lon) * DEG;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * DEG) * Math.cos(b.lat * DEG) * Math.sin(dLon / 2) ** 2;
    return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** @returns {number[]} A place's direction on the unit sphere (0°E towards +Z, north +Y) */
function unit({ lon, lat }) {
    const c = Math.cos(lat * DEG);
    return [c * Math.sin(lon * DEG), Math.sin(lat * DEG), c * Math.cos(lon * DEG)];
}

/**
 * The great circle from a to b: its places, a and b included, one each PATH_STEP_DEG of arc (at most PATH_MAX segments)
 * @returns {{lon: number, lat: number}[]}
 */
export function greatCirclePath(a, b) {
    const p = unit(a);
    const q = unit(b);
    const dot = Math.max(-1, Math.min(1, p[0] * q[0] + p[1] * q[1] + p[2] * q[2]));
    const angle = Math.acos(dot);
    // (a rounding hair under: 10 degrees of arc read 10.000000000000002 are 40 steps)
    const n = Math.max(1, Math.min(PATH_MAX, Math.ceil(angle / DEG / PATH_STEP_DEG - 1e-9)));
    const s = Math.sin(angle);
    const out = [];
    for (let i = 0; i <= n; i++) {
        const t = i / n;
        // Slerp (a straight blend where the two are one place)
        const u = s > 1e-12 ? Math.sin((1 - t) * angle) / s : 1 - t;
        const v = s > 1e-12 ? Math.sin(t * angle) / s : t;
        const x = u * p[0] + v * q[0];
        const y = u * p[1] + v * q[1];
        const z = u * p[2] + v * q[2];
        const r = Math.hypot(x, y, z) || 1;
        out.push({ lon: Math.atan2(x, z) / DEG, lat: Math.asin(Math.max(-1, Math.min(1, y / r))) / DEG });
    }
    // The ends exactly as given (their longitudes as written: -180 stays -180)
    out[0] = { lon: a.lon, lat: a.lat };
    out[n] = { lon: b.lon, lat: b.lat };
    return out;
}

/** @returns {string} A number as the labels write it: thousands grouped, at most one decimal */
function number(v) {
    return v.toLocaleString('en-US', { maximumFractionDigits: 1 });
}

/**
 * @param {number} m - Metres
 * @returns {string} A measured distance: whole metres under a kilometre, then kilometres (two decimals under 10, one
 *   under 100, none past)
 */
export function formatDistance(m) {
    if (!(m >= 0)) return '';
    if (m < 1000) return `${Math.round(m)} m`;
    const km = m / 1000;
    const digits = km < 10 ? 2 : km < 100 ? 1 : 0;
    return `${km.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })} km`;
}

/**
 * The ruler for a length of ground across its widest: the longest 1, 2 or 5 times a power of ten that fits, its width,
 * its three labels (0, half, whole) in the whole's unit, written once after the last as map scale bars do
 * ("0  500  1,000 km")
 * @param {number} metres - The ground across RULER_MAX_PX (or `maxPx`)
 * @param {number} [maxPx]
 * @returns {{total: number, width: number, labels: string[]}|null} null for no length
 */
export function rulerFor(metres, maxPx = RULER_MAX_PX) {
    if (!(metres > 0) || !Number.isFinite(metres)) return null;
    const power = 10 ** Math.floor(Math.log10(metres));
    const total = [5, 2, 1].map((f) => f * power).find((t) => t <= metres * (1 + 1e-9)) ?? power;
    const km = total >= 1000;
    const div = km ? 1000 : 1;
    const unitName = km ? 'km' : 'm';
    return {
        total,
        width: (maxPx * total) / metres,
        labels: ['0', number(total / 2 / div), `${number(total / div)} ${unitName}`],
    };
}

/**
 * The scale ruler and the Measure tool, in the view's corner (#nav-overlay, before its buttons); none on a page without
 * that corner
 * @param {Object} app - renderer, camera, scene, layers (their terrain), viewportManager, currentProjection,
 *   globeCamera, requestRender
 * @returns {{tick: Function, toggle: Function, clear: Function, readonly state: Object, dispose: Function}|null}
 */
export function createMeasure(app) {
    const overlay = document.getElementById('nav-overlay');
    const canvas = app.renderer?.domElement;
    if (!overlay || !canvas) return null;

    // ── The corner: the ruler, then the Measure button, before the pan and zoom buttons ──
    const group = document.createElement('div');
    group.className = 'nav-group nav-measure';
    const ruler = document.createElement('div');
    ruler.className = 'scale-ruler';
    ruler.title = 'Scale on the ground under the ruler';
    // Its bar and labels, as wide as the length shown (its right end held: the ground is read under its ends)
    const inner = document.createElement('div');
    inner.className = 'scale-inner';
    ruler.appendChild(inner);
    const labels = [0, 1, 2].map((i) => {
        const span = document.createElement('span');
        span.className = `scale-label scale-label-${i}`;
        inner.appendChild(span);
        return span;
    });
    const bar = document.createElement('div');
    bar.className = 'scale-bar';
    inner.appendChild(bar);
    const button = document.createElement('button');
    button.className = 'nav-measure-btn';
    button.type = 'button';
    button.title = 'Measure a distance: click two points on the ground (Esc erases, Esc again turns it off)';
    button.innerHTML =
        '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M1.5 11 11 1.5 14.5 5 5 14.5Z" ' +
        'fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M4.5 8l1.6 1.6M6.5 6l1.6 ' +
        '1.6M8.5 4l1.6 1.6" stroke="currentColor" stroke-width="1.2"/></svg>';
    group.append(ruler, button);
    overlay.insertBefore(group, overlay.firstChild);

    // The distance beside the pointer while the second vertex moves, then beside it
    const label = document.createElement('div');
    label.className = 'measure-label';
    label.style.display = 'none';
    document.body.appendChild(label);

    // ── State ──
    let active = false;
    let a = null; // {lon, lat}
    let b = null;
    let fixed = false;
    let pressAt = null;
    let pointer = null; // the last pointer position over the canvas (client px)
    const raycaster = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    let rulerKey = '';
    let rulerAt = 0;
    let placedKey = '';
    let placedAt = 0;
    let drawing = null; // the line and vertices, made at the first measure
    let making = null;

    /**
     * The drawn ground under a canvas point (client px); without a terrain, sea level in the view
     * @param {number} x
     * @param {number} y
     * @param {boolean} [extend] - Where the terrain draws nothing, sea level carried on past it (the ruler: the plane's
     *   map continued past its edge, the globe's sea level)
     * @returns {{lon: number, lat: number}|null}
     */
    function groundUnder(x, y, extend = false) {
        const rect = canvas.getBoundingClientRect();
        if (!(rect.width > 0 && rect.height > 0)) return null;
        ndc.set(((x - rect.left) / rect.width) * 2 - 1, -((y - rect.top) / rect.height) * 2 + 1);
        const camera = app.camera;
        if (!camera) return null;
        camera.updateMatrixWorld?.();
        raycaster.setFromCamera(ndc, camera);
        const { origin, direction } = raycaster.ray;
        const ground = drawnGround(app);
        if (ground) {
            // From half the nearest ground round the camera (no crossing nearer)
            const near = nearestGround(ground, origin);
            const from = Math.max(1e-12, near < Infinity ? near / 2 : 0);
            const t = groundAlong(ground, origin, direction, from, origin.length() + (ground.plane ? 8 : 4));
            if (t !== null) {
                const p = origin.clone().addScaledVector(direction, t);
                return placeOf(ground, p.x, p.y, p.z);
            }
            return extend ? seaUnder(origin, direction, true) : null;
        }
        return seaUnder(origin, direction, extend);
    }

    /**
     * The ray at sea level: the plane's Y 0 (inside its view; `extend`: anywhere short of the poles), the globe's terrain
     * sea level
     */
    function seaUnder(origin, direction, extend = false) {
        if (app.currentProjection === 'spherical') {
            const k = app.globeCamera?.growth?.() ?? 1;
            const sphere = new THREE.Sphere(new THREE.Vector3(), grownRadius(GLOBE_R.dem, k));
            const hit = new THREE.Ray(origin, direction).intersectSphere(sphere, new THREE.Vector3());
            if (!hit) return null;
            return {
                lon: Math.atan2(hit.x, hit.z) / DEG,
                lat: Math.asin(Math.max(-1, Math.min(1, hit.y / hit.length()))) / DEG,
            };
        }
        const view = app.viewportManager?.getSubRectDims?.();
        if (!view || Math.abs(direction.y) < 1e-12) return null;
        const t = -origin.y / direction.y;
        if (!(t > 0)) return null;
        const s = view.scaleX / (view.lonMax - view.lonMin);
        const lon = (view.lonMin + view.lonMax) / 2 + (origin.x + t * direction.x) / s;
        const lat = (view.latMin + view.latMax) / 2 - (origin.z + t * direction.z) / s;
        const inside = extend
            ? Math.abs(lat) <= 90
            : lon >= view.lonMin && lon <= view.lonMax && lat >= view.latMin && lat <= view.latMax;
        return inside ? { lon, lat } : null;
    }

    // ── The ruler ──
    function updateRuler(now) {
        const camera = app.camera;
        if (!camera) return;
        const rect = bar.getBoundingClientRect();
        const box = inner.getBoundingClientRect();
        const right = box.right;
        const y = rect.top + rect.height / 2;
        const e = camera.matrixWorld.elements;
        const p = camera.projectionMatrix.elements;
        const key = `${app.currentProjection} ${e.join(',')} ${p.join(',')} ${right} ${y} ${canvas.clientWidth}`;
        if (now - rulerAt < (key === rulerKey ? REREAD_MS : RULER_FOLLOW_MS)) return;
        rulerKey = key;
        rulerAt = now;
        const left = groundUnder(right - RULER_MAX_PX, y, true);
        const end = left && groundUnder(right, y, true);
        const fit = end ? rulerFor(greatCircleMetres(left, end)) : null;
        ruler.classList.toggle('scale-ruler-none', !fit);
        if (!fit) return;
        inner.style.width = `${Math.round(fit.width)}px`;
        fit.labels.forEach((text, i) => {
            if (labels[i].textContent !== text) labels[i].textContent = text;
        });
    }

    // ── The drawing: the path on the ground and its two vertices (three's fat lines, loaded at the first measure) ──
    async function makeDrawing() {
        const [{ LineSegments2 }, { LineSegmentsGeometry }, { LineMaterial }] = await Promise.all([
            import('three/addons/lines/LineSegments2.js'),
            import('three/addons/lines/LineSegmentsGeometry.js'),
            import('three/addons/lines/LineMaterial.js'),
        ]);
        // The plane's view edges (world units), the globe's near side (p·ĉ ≥ R²/|c|): set each frame
        const edges = [
            new THREE.Plane(new THREE.Vector3(1, 0, 0), 1),
            new THREE.Plane(new THREE.Vector3(-1, 0, 0), 1),
            new THREE.Plane(new THREE.Vector3(0, 0, 1), 1),
            new THREE.Plane(new THREE.Vector3(0, 0, -1), 1),
        ];
        const horizon = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
        const material = new LineMaterial({
            color: MEASURE_COLOR,
            linewidth: LINE_PX,
            transparent: true,
            depthTest: false,
            depthWrite: false,
        });
        // One buffer for the longest path, written in place (a pointer move places the path again)
        const geometry = new LineSegmentsGeometry();
        geometry.setPositions(new Float32Array(PATH_MAX * 6));
        const line = new LineSegments2(geometry, material);
        line.name = 'measure-path';
        line.frustumCulled = false;
        line.renderOrder = ORDER;
        const dots = new THREE.Points(
            new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3)),
            new THREE.PointsMaterial({
                color: MEASURE_COLOR,
                size: VERTEX_PX,
                sizeAttenuation: false,
                map: discTexture(),
                alphaTest: 0.5,
                transparent: true,
                depthTest: false,
                depthWrite: false,
            })
        );
        dots.name = 'measure-vertices';
        dots.frustumCulled = false;
        dots.renderOrder = ORDER + 1;
        const root = new THREE.Group();
        root.name = 'measure';
        root.add(line, dots);
        root.visible = false;
        app.scene?.add(root);
        return { root, line, geometry, material, dots, edges, horizon, globePlanes: [horizon] };
    }

    /**
     * A place on the drawn ground in the scene's frame (the plane's world, the globe's frame); where the terrain draws
     * none there (outside its box, cut, no terrain), at its sea level
     */
    function placed(place, out, ground = drawnGround(app)) {
        if (app.currentProjection === 'spherical') {
            const sea =
                ground && !ground.plane
                    ? ground.relief.radius
                    : grownRadius(GLOBE_R.dem, app.globeCamera?.growth?.() ?? 1);
            const r = ground && !ground.plane ? globeGroundRadius(ground, place.lon, place.lat) : NaN;
            lonLatToSphere(place.lon, place.lat, Number.isFinite(r) ? r : sea, out, 0);
            return out;
        }
        const view = app.viewportManager?.getSubRectDims?.();
        if (!view) return null;
        const s = view.scaleX / (view.lonMax - view.lonMin);
        out[0] = (place.lon - (view.lonMin + view.lonMax) / 2) * s;
        out[2] = ((view.latMin + view.latMax) / 2 - place.lat) * s;
        const y = ground?.plane ? planeGroundY(ground, out[0], out[2]) : NaN;
        out[1] = Number.isFinite(y) ? y : ground?.plane ? ground.relief.y0 : 0;
        return out;
    }

    /** The path and vertices placed again when the view, the projection or the ground changed */
    function placeDrawing(now) {
        const d = drawing;
        if (!d || !a) return;
        const view = app.viewportManager?.getSubRectDims?.();
        const ground = drawnGround(app);
        const r = ground?.relief;
        const key = [
            app.currentProjection,
            a.lon,
            a.lat,
            b?.lon,
            b?.lat,
            view?.lonMin,
            view?.lonMax,
            view?.latMin,
            view?.latMax,
            view?.scaleX,
            r?.y0,
            r?.radius,
            r?.up,
            r?.down,
            app.globeCamera?.growth?.() ?? 1,
        ].join(' ');
        if (key === placedKey && now - placedAt < REREAD_MS) return;
        placedKey = key;
        placedAt = now;
        const path = greatCirclePath(a, b ?? a);
        const buffer = d.geometry.attributes.instanceStart.data;
        const pos = buffer.array;
        const p = [0, 0, 0];
        const q = [0, 0, 0];
        let count = 0;
        for (let i = 1; i < path.length; i++) {
            if (!placed(path[i - 1], p, ground) || !placed(path[i], q, ground)) continue;
            pos.set(p, count * 6);
            pos.set(q, count * 6 + 3);
            count++;
        }
        buffer.needsUpdate = true;
        d.geometry.instanceCount = count;
        d.line.visible = count > 0;
        const dot = d.dots.geometry.attributes.position;
        if (placed(a, p, ground)) dot.array.set(p, 0);
        if (placed(b ?? a, q, ground)) dot.array.set(q, 3);
        dot.needsUpdate = true;
        d.dots.geometry.setDrawRange(0, b ? 2 : 1);
        app.requestRender?.(2);
    }

    /** The plane's view edges or the globe's near side, as the camera stands */
    function clipDrawing() {
        const d = drawing;
        if (!d) return;
        const globe = app.currentProjection === 'spherical';
        if (globe) {
            const c = app.camera?.position;
            const dist = c?.length() ?? 0;
            const R = grownRadius(GLOBE_R.dem, app.globeCamera?.growth?.() ?? 1);
            if (dist > R) {
                d.horizon.normal.copy(c).divideScalar(dist);
                d.horizon.constant = -(R * R) / dist;
            }
        } else {
            const view = app.viewportManager?.getSubRectDims?.();
            if (view) {
                d.edges[0].constant = d.edges[1].constant = view.scaleX / 2;
                d.edges[2].constant = d.edges[3].constant = view.scaleZ / 2;
            }
        }
        // The same arrays each frame (a new count of planes builds the shaders again: a projection switch only)
        const planes = globe ? d.globePlanes : d.edges;
        if (d.material.clippingPlanes !== planes) {
            d.material.clippingPlanes = planes;
            d.dots.material.clippingPlanes = planes;
        }
    }

    /** The fixed distance beside the second vertex (hidden where it is not seen) */
    function placeLabel() {
        if (!fixed || !b || !drawing) return;
        const at = placed(b, [0, 0, 0]);
        const camera = app.camera;
        if (!at || !camera) return;
        const v = new THREE.Vector3(...at);
        let seen = true;
        if (app.currentProjection === 'spherical') {
            const c = camera.position;
            const R = grownRadius(GLOBE_R.dem, app.globeCamera?.growth?.() ?? 1);
            seen = v.dot(c) >= (R * R * 0.999) / Math.max(1e-9, c.length()) || c.length() <= R;
        } else {
            const view = app.viewportManager?.getSubRectDims?.();
            seen = !!view && Math.abs(at[0]) <= view.scaleX / 2 && Math.abs(at[2]) <= view.scaleZ / 2;
        }
        v.project(camera);
        seen &&= v.z > -1 && v.z < 1 && Math.abs(v.x) <= 1 && Math.abs(v.y) <= 1;
        if (!seen) {
            label.style.display = 'none';
            return;
        }
        const rect = canvas.getBoundingClientRect();
        label.style.left = `${rect.left + ((v.x + 1) / 2) * rect.width + 10}px`;
        label.style.top = `${rect.top + ((1 - v.y) / 2) * rect.height - 26}px`;
        label.style.display = 'block';
    }

    function showDistance() {
        label.textContent = a && b ? formatDistance(greatCircleMetres(a, b)) : '';
    }

    async function ensureDrawing() {
        if (drawing) return drawing;
        making ??= makeDrawing();
        drawing = await making;
        return drawing;
    }

    // ── Input ──
    function clear() {
        a = b = null;
        fixed = false;
        placedKey = '';
        label.textContent = '';
        label.style.display = 'none';
        if (drawing) drawing.root.visible = false;
        app.requestRender?.(2);
    }

    function toggle(on = !active) {
        active = !!on;
        button.classList.toggle('active', active);
        if (!active) clear();
        canvas.style.cursor = active ? 'crosshair' : '';
    }

    const onButton = (e) => {
        e.preventDefault();
        toggle();
    };
    const onDown = (e) => {
        pressAt = e.button === 0 ? { x: e.clientX, y: e.clientY } : null;
    };
    const onClick = (e) => {
        if (!active) return;
        // Measure takes the view's clicks while it is on (no voxel pinned, no sting, no tooltip pinned)
        e.stopImmediatePropagation();
        if (!pressAt || Math.hypot(e.clientX - pressAt.x, e.clientY - pressAt.y) > CLICK_PX) return;
        const at = groundUnder(e.clientX, e.clientY);
        if (!at) return;
        if (!a || fixed) {
            // A first vertex (a fixed measure before it erased)
            a = at;
            b = at;
            fixed = false;
            label.style.left = `${e.clientX + 14}px`;
            label.style.top = `${e.clientY - 28}px`;
        } else {
            b = at;
            fixed = true;
        }
        showDistance();
        label.style.display = 'block';
        placedKey = '';
        ensureDrawing().then((d) => {
            d.root.visible = !!a;
            placedKey = '';
            placeDrawing(performance.now());
            clipDrawing();
            placeLabel();
        });
    };
    const onMove = (e) => {
        pointer = { x: e.clientX, y: e.clientY };
        if (!active) return;
        canvas.style.cursor = 'crosshair';
        // The second vertex follows the pointer (not while a drag turns the view)
        if (!a || fixed || e.buttons) return;
        const at = groundUnder(e.clientX, e.clientY);
        if (!at) return;
        b = at;
        showDistance();
        label.style.left = `${e.clientX + 14}px`;
        label.style.top = `${e.clientY - 28}px`;
        label.style.display = 'block';
        placedKey = '';
        app.requestRender?.(2);
    };
    const onKey = (e) => {
        if (!active || e.key !== 'Escape') return;
        const tag = document.activeElement?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
        // Escape: the measure erased; again (nothing left), Measure off
        if (a) clear();
        else toggle(false);
    };
    button.addEventListener('click', onButton);
    canvas.addEventListener('pointerdown', onDown, true);
    canvas.addEventListener('click', onClick, true);
    canvas.addEventListener('pointermove', onMove);
    document.addEventListener('keydown', onKey);

    /** Each frame: the ruler as the camera stands, the measure on the ground, its distance beside it */
    function tick(now = performance.now()) {
        updateRuler(now);
        if (drawing && a) {
            drawing.root.visible = true;
            placeDrawing(now);
            clipDrawing();
            placeLabel();
        }
    }

    function dispose() {
        button.removeEventListener('click', onButton);
        canvas.removeEventListener('pointerdown', onDown, true);
        canvas.removeEventListener('click', onClick, true);
        canvas.removeEventListener('pointermove', onMove);
        document.removeEventListener('keydown', onKey);
        group.remove();
        label.remove();
        if (drawing) {
            drawing.root.parent?.remove(drawing.root);
            drawing.geometry.dispose();
            drawing.material.dispose();
            drawing.dots.geometry.dispose();
            drawing.dots.material.map?.dispose();
            drawing.dots.material.dispose();
        }
    }

    return {
        tick,
        toggle,
        clear,
        /** @returns {{active: boolean, a: Object|null, b: Object|null, fixed: boolean, text: string}} */
        get state() {
            return { active, a, b, fixed, text: label.textContent, pointer };
        },
        groundUnder,
        dispose,
    };
}

/** @returns {THREE.Texture} A round dot (the vertices: points drawn as discs) */
function discTexture() {
    const size = 32;
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const g = c.getContext('2d');
    g.fillStyle = '#ffffff';
    g.beginPath();
    g.arc(size / 2, size / 2, size / 2 - 1, 0, 2 * Math.PI);
    g.fill();
    g.strokeStyle = 'rgba(0, 0, 0, 0.6)';
    g.lineWidth = 3;
    g.stroke();
    const texture = new THREE.CanvasTexture(c);
    texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
}
