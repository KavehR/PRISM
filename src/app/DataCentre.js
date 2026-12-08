/**
 * DataCentre.js - View > Orbit Mode "Data Centre" (Kaveh 2026-11-27: "a data visualizer should be orbiting at least
 * around the current user-defined study position ... If the target is 180 km under the surface, well, finally that's
 * the user that decided it"; his choices "New mode first", "Pivot locked, gaze free", "Turn the head", "Its whole
 * view", "Glides over 2 s", "The view stays", "Scene follows mouse", "Re-placed quietly").
 *
 * The pivot: the orbit turns the camera and its gaze together about it (PrismOrbitControls.pivot), wherever the camera
 * looks. It stands on the vertical through the study position, the data viewport's centre (the plane: x = z = 0; the
 * globe: the user's frame's Z axis, from the planet's centre (0, 0, 1 − k) out through the front point), at the
 * barycenter of the box around the shown volumes and grids (the types declaring `dataCentre`: each layer's box from
 * getBounds, as far as the data viewport, the globe's box and its clipping keep it, its altitudes through its own
 * exaggeration), as it is: the planet's centre for a layer over the whole globe; with none shown, the data viewport
 * mesh's own (the plane's centre at sea level, the planet's centre). An Outliner eye click glides it there over 2 s,
 * the camera and its gaze carried (the view slides along the vertical); anything else that moves the barycenter
 * (layers loading, an exaggeration, the view moved, the projection switched) re-places it at once, the camera left
 * where it is.
 *
 * The views kept per Outliner row (this mode only, for the session): leaving a row (a dataset or a group) keeps its
 * whole view in the projection shown (the camera from the pivot, its gaze and horizon, its lens: field of view,
 * orthographic zoom; the plane's centre and width, or the globe's turn: its centre and heading); selecting it again
 * flies back there over 2 s while the Outliner's "On select go to" is ticked (unticked at every start and in every new
 * project: the view stays); a row never left in that projection moves nothing. The exception to "the Outliner never
 * moves the camera", which holds in every other mode and with the box unticked. A press or the wheel ends a flight
 * where it stands; a camera move of the page's own (Go to layer, a named view, the projection switch) ends a glide or
 * a flight.
 *
 * @license MIT
 */
import * as THREE from 'three';
import { declares } from '../layers/LayerContract.js';
import { globePerMetre, inGlobeBox } from '../layers/grownGlobe.js';
import { ProjectEvents } from '../project/ProjectManager.js';
import { typeRegistry } from '../types/TypeRegistry.js';
import { lonLatToSphere, WORLD_Y_PER_METER } from '../utils/CoordinateTransforms.js';
import { eventBus } from '../utils/EventBus.js';

/** An Outliner eye click's glide of the pivot (Kaveh 2026-11-27, "Glides over 2 s") */
export const GLIDE_MS = 2000;
/** A row's view flown back to (Kaveh 2026-11-27, his "2 second ease animation between layers selections") */
export const FLIGHT_MS = 2000;

// A layer's box on the globe read at SAMPLES × SAMPLES points over its area, at its top and its bottom
const SAMPLES = 8;
// The user's frame's six directions: a shell's farthest points that way, where its area reaches them
const AXES = [
    [1, 0, 0],
    [-1, 0, 0],
    [0, 1, 0],
    [0, -1, 0],
    [0, 0, 1],
    [0, 0, -1],
].map((a) => new THREE.Vector3(...a));
const DEG = Math.PI / 180;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const lerp = (a, b, t) => a + (b - a) * t;
/** Ease in and out, as the camera's other moves (CameraMotion) */
const ease = (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);

/** @returns {number} An altitude's world Y on the plane, through a layer's exaggeration (above or below sea level) */
const worldY = (m, pair) => m * WORLD_Y_PER_METER * (m >= 0 ? pair.surface : pair.depth);

/** @returns {boolean} Whether a box of degrees overlaps another's (the plane's: no side past 180°) */
const overlaps = (b, west, east, south, north) => b.east > west && b.west < east && b.north > south && b.south < north;

/**
 * The Data Centre orbit's pivot and the views kept per Outliner row (app.dataCentre: made by the View folder,
 * ControlFolders.js; its Orbit Mode turns it on and off, setOrbitMode; CameraMotion.update ticks it every frame)
 * @param {Object} app - controls, userCamera (else camera), layers, projectManager, viewportManager (its globe),
 *   clippingManager, currentProjection, exaggerationOf, requestRender, outlinerPanel (goToOnSelect) when the page has
 *   them
 * @param {{motion?: Object}} [parts] - The page's camera moves (CameraMotion.js): theirs end a glide or a flight
 * @returns {{setActive: Function, tick: Function, barycentre: Function, pivot: THREE.Vector3, active: boolean,
 *   gliding: boolean, flying: boolean}}
 */
export function createDataCentre(app, { motion = null } = {}) {
    let active = false;
    const pivot = new THREE.Vector3();
    // An eye click's glide: its goal (read again each frame), when it began, how far it has eased; null when none
    let glide = null;
    // A row's view flown back to: the camera and its place from and to; null when none
    let flight = null;
    // Each row's views as left, by projection: row → {planar?, spherical?}
    const views = new Map();
    // The selected row (dataset:<id>, group:<key>), null when none
    let row = null;
    // The orbit whose presses and wheel end a flight
    let heard = null;

    const box = new THREE.Box3();
    const point = new THREE.Vector3();
    const sphere = [0, 0, 0];
    const toUser = new THREE.Matrix4();
    const turned = new THREE.Vector3();
    const step = new THREE.Vector3();
    const goal = new THREE.Vector3();
    const position = new THREE.Vector3();
    const target = new THREE.Vector3();
    const right = new THREE.Vector3();
    const frame = new THREE.Quaternion();

    const camera = () => app.userCamera ?? app.camera;
    const globeOf = () => (app.currentProjection === 'spherical' ? (app.viewportManager?.globe ?? null) : null);
    const mine = () => active && app.controls?.focusMode === 'data-centre';

    /** @returns {string|null} The selected Outliner row: a group, else a dataset */
    function rowKey() {
        const pm = app.projectManager;
        if (pm?.activeGroupId) return `group:${pm.activeGroupId}`;
        return pm?.activeDatasetId ? `dataset:${pm.activeDatasetId}` : null;
    }

    /**
     * A shell's points on the globe into the box (the user's frame): its area (its own box, what the globe's box and its
     * clipping keep) at its top and its bottom, and its farthest points along the user's axes
     */
    function addShell(b, top, bottom, pair, region, clip, globe) {
        const k = globe.growth();
        const rTop = 1 + top * globePerMetre(k, top >= 0 ? pair.surface : pair.depth);
        const rBottom = 1 + bottom * globePerMetre(k, bottom >= 0 ? pair.surface : pair.depth);
        const west = b.west;
        const east = b.east < b.west ? b.east + 360 : b.east;
        const south = clamp(b.south, -90, 90);
        const north = clamp(b.north, -90, 90);
        const keeps = (lon, lat) => inGlobeBox(region, lon, lat) && (!clip || inGlobeBox(clip, lon, lat));
        const add = (lon, lat, r) =>
            box.expandByPoint(point.fromArray(lonLatToSphere(lon, lat, r, sphere)).applyMatrix4(toUser));
        for (let i = 0; i <= SAMPLES; i++) {
            const lon = west + ((east - west) * i) / SAMPLES;
            for (let j = 0; j <= SAMPLES; j++) {
                const lat = south + ((north - south) * j) / SAMPLES;
                if (!keeps(lon, lat)) continue;
                add(lon, lat, rTop);
                add(lon, lat, rBottom);
            }
        }
        for (const axis of AXES) {
            // The user's direction in the globe's frame (W turns the globe's frame by the inverse of its centre's)
            turned.copy(axis).applyQuaternion(globe.frame);
            const lon = Math.atan2(turned.x, turned.z) / DEG;
            const lat = Math.asin(clamp(turned.y, -1, 1)) / DEG;
            if (inGlobeBox(b, lon, lat) && keeps(lon, lat)) add(lon, lat, Math.max(rTop, rBottom));
        }
    }

    /**
     * The barycenter of the box around the shown volumes and grids, on the vertical through the study position, as
     * it is (the user's frame): the plane's (0, y, 0), the globe's (0, 0, z); none shown, the data viewport mesh's own
     * (the plane's centre at sea level, the planet's centre)
     * @param {THREE.Vector3} [out]
     * @returns {THREE.Vector3}
     */
    function barycentre(out = new THREE.Vector3()) {
        const globe = globeOf();
        const mode = globe ? 'spherical' : 'planar';
        const view = globe ? null : (app.viewportManager?.getSubRectDims?.() ?? null);
        let low = Infinity;
        let high = -Infinity;
        box.makeEmpty();
        if (globe) globe.matrix(toUser);
        for (const [id, layer] of app.layers ?? []) {
            const ds = app.projectManager?.getDataset?.(id);
            const type = ds ? typeRegistry.get(ds.dataSpec) : null;
            if (!type?.dataCentre || ds.visualization?.visible === false) continue;
            if (!(type.projections ?? []).some((p) => p.value === mode)) continue;
            const b = layer.getBounds?.();
            if (!b) continue;
            const clip = declares(type, 'clipping', ds) ? (app.clippingManager?.boxOf?.(ds) ?? null) : null;
            let top = Number.isFinite(b.topM) ? b.topM : 0;
            let bottom = Number.isFinite(b.bottomM) ? b.bottomM : 0;
            // Its Top / Bottom clipping (km down)
            if (clip && type.clipsDepth) {
                if (Number.isFinite(clip.topDepth)) top = Math.min(top, -clip.topDepth * 1000);
                if (Number.isFinite(clip.bottomDepth)) bottom = Math.max(bottom, -clip.bottomDepth * 1000);
                if (top < bottom) continue;
            }
            const pair = app.exaggerationOf?.(id) ?? { surface: 1, depth: 1 };
            if (globe) {
                addShell(b, top, bottom, pair, declares(type, 'globeBox', ds) ? globe.box() : null, clip, globe);
                continue;
            }
            // The plane: in the data viewport and its clipping, its heights alone count (the pivot stands on x = z = 0)
            if (!view || !overlaps(b, view.lonMin, view.lonMax, view.latMin, view.latMax)) continue;
            if (clip && !overlaps(b, clip.west, clip.east, clip.south, clip.north)) continue;
            high = Math.max(high, worldY(top, pair));
            low = Math.min(low, worldY(bottom, pair));
        }
        if (!globe) return out.set(0, low <= high ? (low + high) / 2 : 0, 0);
        if (box.isEmpty()) return out.set(0, 0, 1 - globe.growth());
        return out.set(0, 0, (box.min.z + box.max.z) / 2);
    }

    /** The camera and its gaze moved by `d` with the pivot (an eye click's glide) */
    function carry(d) {
        const cam = camera();
        if (!cam || !(d.lengthSq() > 0)) return;
        cam.position.add(d);
        app.controls.target.add(d);
        // Back on the plane, its view takes what the globe shows now (GlobeViewport.moved)
        globeOf()?.cameraMoved();
        app.requestRender?.(2);
    }

    /** An eye click's glide this frame: the pivot eased towards the barycenter as it stands, the camera carried */
    function slide(now) {
        barycentre(glide.goal);
        // Timed from its first frame: the click's own work (the layer shown, its controls) may hold the page first
        glide.start ??= now;
        const t = clamp((now - glide.start) / GLIDE_MS, 0, 1);
        const done = ease(glide.t);
        // The share of what is left that the ease covers now: a goal that moved meanwhile is reached on time, unjolted
        const share = done < 1 ? (ease(t) - done) / (1 - done) : 1;
        glide.t = t;
        step.subVectors(glide.goal, pivot).multiplyScalar(share);
        pivot.add(step);
        carry(step);
        if (t >= 1) glide = null;
    }

    /** @returns {THREE.Vector3} A camera's right (its horizon) */
    const rightOf = (cam, out = new THREE.Vector3()) => out.set(1, 0, 0).applyQuaternion(cam.quaternion);

    /**
     * The row's view as left now, in the projection shown: the camera from the pivot, its gaze, its right, its lens;
     * its place (the plane's centre and width, the globe's turn)
     */
    function keep(key) {
        const cam = camera();
        const c = app.controls;
        if (!cam || !c?.target) return;
        const globe = globeOf();
        const plane = globe ? null : app.viewportManager?.planeView?.();
        if (!globe && !plane) return;
        const kept = views.get(key) ?? {};
        kept[globe ? 'spherical' : 'planar'] = {
            offset: cam.position.clone().sub(pivot),
            gaze: c.target.clone().sub(pivot),
            right: rightOf(cam),
            ortho: !!cam.isOrthographicCamera,
            fov: cam.isPerspectiveCamera ? cam.fov : null,
            zoom: cam.zoom ?? 1,
            tall: cam.isOrthographicCamera ? cam.top - cam.bottom : null,
            place: globe ? { frame: globe.frame.clone() } : { lon: plane.lon, lat: plane.lat, width: plane.width },
        };
        views.set(key, kept);
    }

    /** A flight back to a row's view (over FLIGHT_MS): the camera from the pivot as it stands, its place, its lens */
    function flyTo(view) {
        const cam = camera();
        const c = app.controls;
        if (!cam || typeof c?.setPose !== 'function') return;
        // A glide under way lands at once: the flight places the camera itself
        if (glide) pivot.copy(glide.goal);
        glide = null;
        const globe = globeOf();
        const plane = globe ? null : app.viewportManager?.planeView?.();
        if (!globe && !plane) return;
        const same = view.ortho === !!cam.isOrthographicCamera;
        flight = {
            // Timed from its first frame (fly): the selection's own work (its controls built) may hold the page first
            start: null,
            from: { position: cam.position.clone(), target: c.target.clone(), right: rightOf(cam) },
            to: {
                position: pivot.clone().add(view.offset),
                target: pivot.clone().add(view.gaze),
                right: view.right.clone(),
            },
            fov: same && cam.isPerspectiveCamera && Number.isFinite(view.fov) ? [cam.fov, view.fov] : null,
            zoom: same && cam.isOrthographicCamera && view.zoom > 0 ? [cam.zoom, view.zoom] : null,
            tall: same && cam.isOrthographicCamera && view.tall > 0 ? [cam.top - cam.bottom, view.tall] : null,
            frame: globe ? [globe.frame.clone(), view.place.frame.clone()] : null,
            plane: globe ? null : [{ lon: plane.lon, lat: plane.lat, width: plane.width }, view.place],
        };
    }

    /** A flight's frame: its place first (the layers follow), then the camera over it */
    function fly(now) {
        const f = flight;
        const cam = camera();
        const c = app.controls;
        f.start ??= now;
        const t = clamp((now - f.start) / FLIGHT_MS, 0, 1);
        const e = ease(t);
        const globe = globeOf();
        if (f.frame && globe) {
            const before = globe.box();
            globe.setFrame(frame.slerpQuaternions(f.frame[0], f.frame[1], e));
            const after = globe.box();
            if (['west', 'east', 'south', 'north'].some((side) => after[side] !== before[side])) {
                app.clippingManager?.setGlobeClippingToViewport?.(after);
            }
        } else if (f.plane && !globe) {
            const [a, b] = f.plane;
            // The centre straight across, the width by the same factor each moment (as + and − zoom)
            app.viewportManager?.setView?.(
                lerp(a.lon, b.lon, e),
                lerp(a.lat, b.lat, e),
                a.width * (b.width / a.width) ** e
            );
            app.clippingManager?.setPlanarClippingToViewport?.();
        }
        if (cam && typeof c?.setPose === 'function') {
            if (f.fov) {
                cam.fov = lerp(f.fov[0], f.fov[1], e);
                cam.updateProjectionMatrix();
            }
            if (f.tall) motion?.orthoFrustum?.(lerp(f.tall[0], f.tall[1], e));
            if (f.zoom) {
                cam.zoom = f.zoom[0] * (f.zoom[1] / f.zoom[0]) ** e;
                cam.updateProjectionMatrix();
            }
            position.lerpVectors(f.from.position, f.to.position, e);
            target.lerpVectors(f.from.target, f.to.target, e);
            right.lerpVectors(f.from.right, f.to.right, e);
            if (!(right.lengthSq() > 1e-12)) right.copy(f.to.right);
            c.setPose(position, target, right);
        }
        app.requestRender?.(2);
        if (t < 1) return;
        flight = null;
        // Landed: the terrain asks for its tiles at once (a pan let go)
        if (!globe) app.viewportManager?.onResetDEMThrottle?.();
    }

    /** A press or the wheel on the orbit: a flight stops where it stands, the user's from there */
    function interrupt() {
        flight = null;
    }

    /** The orbit heard: its presses and wheel end a flight */
    function listen(c) {
        heard?.removeEventListener?.('start', interrupt);
        heard = c;
        c.addEventListener?.('start', interrupt);
    }

    /**
     * Every frame, before the orbit moves the camera (CameraMotion.update): the orbit given the pivot; a camera move of
     * the page's own ends a glide or a flight; else a flight or a glide goes on, or the pivot is re-placed quietly at
     * the barycenter as it stands
     * @param {number} [now] - performance.now()
     */
    function tick(now = performance.now()) {
        if (!mine()) return;
        const c = app.controls;
        if (c.pivot !== pivot) c.pivot = pivot;
        if (heard !== c) listen(c);
        if (motion?.moving) {
            if (glide) pivot.copy(glide.goal);
            glide = null;
            flight = null;
            return;
        }
        if (flight) fly(now);
        else if (glide) slide(now);
        else barycentre(pivot);
    }

    /**
     * The Orbit Mode is Data Centre (on) or another (off): on, the pivot at the barycenter now, nothing moved; off, the
     * orbit turns about its target again. The views kept stay for the session.
     * @param {boolean} on
     */
    function setActive(on) {
        active = !!on;
        glide = null;
        flight = null;
        row = rowKey();
        const c = app.controls;
        if (active) {
            barycentre(pivot);
            if (c && 'pivot' in c) c.pivot = pivot;
        } else if (c && c.pivot === pivot) {
            c.pivot = null;
        }
    }

    /**
     * Another Outliner row selected (a dataset or a group): this mode keeps the view left on the row before and, while
     * the Outliner's "On select go to" is ticked, flies back to the new row's own, when it has one in the projection
     * shown (unticked, the camera stays: the views kept meanwhile are the ones a tick flies to). A dataset removed (its
     * place taken by another) keeps nothing and flies nowhere.
     */
    function selected(event) {
        const key = rowKey();
        if (key === row) return;
        const left = row;
        row = key;
        if (!mine()) return;
        const gone = !!event?.previousDatasetId && !app.projectManager?.getDataset?.(event.previousDatasetId);
        if (gone) return;
        if (left) keep(left);
        if (app.outlinerPanel?.goToOnSelect !== true) return;
        const view = key ? views.get(key)?.[globeOf() ? 'spherical' : 'planar'] : null;
        if (view) flyTo(view);
    }

    /** An Outliner eye click: the pivot glides to the barycenter it leaves, the camera carried (over GLIDE_MS) */
    function eyeClicked() {
        if (!mine() || flight || motion?.moving) return;
        glide = { goal: barycentre(goal.clone()), start: null, t: 0 };
    }

    eventBus.on(ProjectEvents.ACTIVE_DATASET_CHANGED, selected);
    eventBus.on(ProjectEvents.ACTIVE_GROUP_CHANGED, selected);
    eventBus.on('dataset:outliner-eye', eyeClicked);
    eventBus.on(ProjectEvents.NEW_PROJECT, () => {
        views.clear();
        row = null;
        glide = null;
        flight = null;
    });
    eventBus.on(ProjectEvents.DATASET_REMOVED, ({ datasetId } = {}) => views.delete(`dataset:${datasetId}`));

    return {
        setActive,
        tick,
        barycentre,
        pivot,
        /**
         * A load ended (the page's start, an example, a project opened: Data Centre from the start since Kaveh
         * 2026-11-28): the views kept for the rows it selected as it loaded are forgotten, the row shown now its own;
         * a user's first visit to any row moves nothing ("The view stays")
         */
        forget() {
            views.clear();
            row = rowKey();
        },
        /** Whether the Orbit Mode is Data Centre */
        get active() {
            return active;
        },
        /** Whether an eye click's glide is under way */
        get gliding() {
            return !!glide;
        },
        /** Whether a row's view is being flown back to (the page's frames drawn, no tiles asked: CameraMotion.busy) */
        get flying() {
            return !!flight;
        },
        /** The views kept, row → {planar?, spherical?} (tests) */
        views,
    };
}
