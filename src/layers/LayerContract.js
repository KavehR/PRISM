/**
 * LayerContract.js - What a dataset layer implements.
 *
 * A type's registration may define `createLayer(dataset, host)`, returning an
 * independent layer per call. The host drives layers only through these
 * methods and never asks which type a layer is. A layer whose data arrives
 * later may expose `ready`, a promise of true once its data is drawn (false
 * when it could not load); a host adding the dataset can await it.
 */

/** Required on every layer. */
export const LAYER_METHODS = Object.freeze([
    'setVisible', // (visible)
    'setProjection', // ('planar' | 'spherical')
    'setViewport', // ({lonMin, lonMax, latMin, latMax, scaleX, scaleZ}); nothing drawn outside it
    'setExaggeration', // (surface, depth)
    'setOpacity', // (0..1)
    'setRenderOrder', // (order)
    'getBounds', // () → {west, east, south, north, topM?, bottomM?} from the layer's own data
    'dispose', // () frees every GPU object, adapter and listener the layer holds
]);

/**
 * Optional capabilities. The registration declares one (`declaredBy` names
 * its field: a value, or a function of the dataset) and the layer implements
 * its methods; never one without the other. Method names firm up with each
 * capability's first reader.
 *
 * hover: registration `hover: {priority}` (lower is asked first; layers of
 * one priority answer together, the nearest wins). hoverTargets(raycaster,
 * camDist) → objects to raycast; hoverInfo(hit, event) → tooltip HTML or
 * null. A layer may add hoverPick(event, camera, rect) → {html, distance}
 * (screen-space picking, asked first), hoverRefresh() → HTML (live values),
 * hoverShown() (its last answer is the one shown: it reports the item,
 * host.hovered), hoverClicked() (its last answer was clicked, its tooltip
 * pinned) and hoverEnd() (the pointer left it).
 *
 * sun: registration `sunlit: true`. setSun(sun) with the scene's light, as the
 * reference terrain's Lighting Mode says ({frame, direction, view}: on the
 * globe the data viewport centre's frame, a quaternion, and the Sun's direction
 * from the terrain's light, GlobeViewport.js; `view` the light in the camera's
 * frame when it is "From Camera", else null), null on the plane in Sun mode
 * (their own lights).
 *
 * growth: registration `grows: true`. setGrowth(k) with how many times the
 * globe is grown under the camera (Kaveh 2026-11-15, "Globe grows, camera
 * stays": GlobeCamera.js draws it), at least 1: the layer divides its relief
 * and its lift above sea level by k on the globe, so that grown they keep the
 * plane's scale ("Like the plane": grownGlobe.js grownRadius); volumes and
 * earthquakes take the plane's depth scale once it is the shallower (Kaveh
 * 2026-11-16, "Like the plane": globePerMetre). Given when k changes on the
 * globe; a layer made later gets the last k and applies it on the globe only.
 *
 * globeBox: registration `globeBox: true`. setGlobeBox(box) with the globe's
 * data viewport box ({west, east, south, north}, degrees: its west past its
 * east across 180°, every longitude for a polar cap; GlobeViewport.box)
 * whenever it changes on the globe (again on each return to it): the layer
 * draws, hovers and labels only inside it (Kaveh 2026-11-16, "Inside the box
 * only": grownGlobe.js GlobeBoxClip); the terrain's patch draws the box alone
 * (Kaveh 2026-11-15, "A: patch over the box").
 *
 * globeView: registration `globeView: true`. setGlobeView(box) with what the
 * camera sees of the globe ({west, east, south, north}, degrees, as globeBox;
 * GlobeVisible.visibleBox; `height`: the camera's above sea level, in globe
 * radii, null for an orthographic camera; `pixel`: a screen pixel's size on
 * the ground under the camera, radians of arc; `size`: the whole globe's
 * diameter on screen over the 3-D view's height; `centre`: the ground in the
 * middle of the screen, {lon, lat} or null; `camera`: the camera the globe is
 * drawn with, its matrices current; `rows`: the canvas's rows in page pixels,
 * its pixel ratio out) whenever
 * it changes on the globe (again on each return to it): the terrain's patch
 * draws that, inside the data viewport box, so its level and mesh follow the
 * camera's distance (Kaveh 2026-11-18, "Globe Detail by Distance": A,
 * "Visible patch"); its quadtree chooses each node's level by its distance
 * from that camera (Kaveh 2026-11-20, "Globe Quadtree").
 *
 * planeView: registration `planeView: true`. setPlaneView({camera, rows})
 * with the camera the plane is drawn with (its matrices current) and the
 * canvas's rows in page pixels whenever it moves on the plane (again on each return to
 * it; a layer made later gets the last one): the terrain's quadtree laid flat
 * on the plane chooses each node's level by its distance from it (Kaveh
 * 2026-11-20, phase 5, "Quadtree on the plane too").
 *
 * highlight: registration `highlights: true`. highlight(on) while the
 * pointer is over the dataset's Outliner row (Kaveh 2026-11-26, "highlight
 * the extents of a layer when I hover it in the Outliner, with pulsing
 * shape's borders"): the layer shows where it has data (a terrain mosaic's
 * source: its data footprint, FootprintOutline.js), inside the data viewport;
 * select(on) while the dataset is selected, alone or in its group ("if the
 * layer is selected, keep a red outline on it").
 */
export const LAYER_CAPABILITIES = Object.freeze({
    timeline: { declaredBy: 'supportsTimeline', methods: ['setProgress'] },
    hover: { declaredBy: 'hover', methods: ['hoverTargets', 'hoverInfo'] },
    clipping: { declaredBy: 'supportsClipping', methods: ['setClipping'] },
    lasso: { declaredBy: 'supportsLasso', methods: ['setLasso'] },
    sampleAt: { declaredBy: 'probe', methods: ['sampleAt'] },
    tick: { declaredBy: 'tick', methods: ['tick'] },
    gpuBytes: { declaredBy: 'gpuBytes', methods: ['gpuBytes'] },
    sun: { declaredBy: 'sunlit', methods: ['setSun'] },
    growth: { declaredBy: 'grows', methods: ['setGrowth'] },
    globeBox: { declaredBy: 'globeBox', methods: ['setGlobeBox'] },
    globeView: { declaredBy: 'globeView', methods: ['setGlobeView'] },
    planeView: { declaredBy: 'planeView', methods: ['setPlaneView'] },
    highlight: { declaredBy: 'highlights', methods: ['highlight', 'select'] },
});

/**
 * @param {Object} type - Registration
 * @param {string} capability - Key of LAYER_CAPABILITIES
 * @param {Object} dataset
 * @returns {boolean} Whether the type declares the capability for this dataset
 */
export function declares(type, capability, dataset) {
    return !!declaration(type, capability, dataset);
}

/**
 * @param {Object} type - Registration
 * @param {string} capability - Key of LAYER_CAPABILITIES
 * @param {Object} dataset
 * @returns {*} The registration's declaration for this dataset (the field, or its function's result)
 */
export function declaration(type, capability, dataset) {
    const value = type?.[LAYER_CAPABILITIES[capability].declaredBy];
    return typeof value === 'function' ? value(dataset) : value;
}

/**
 * @param {Object} layer
 * @param {Object} type - The dataset type's registration
 * @param {Object} dataset
 * @returns {string[]} Contract problems; empty when the layer conforms
 */
export function layerProblems(layer, type, dataset) {
    const has = (m) => typeof layer?.[m] === 'function';
    const problems = LAYER_METHODS.filter((m) => !has(m)).map((m) => `missing ${m}()`);
    for (const [name, cap] of Object.entries(LAYER_CAPABILITIES)) {
        const present = cap.methods.filter(has);
        if (declares(type, name, dataset)) {
            if (present.length < cap.methods.length) problems.push(`declares ${name} but lacks some of ${cap.methods}`);
        } else if (present.length > 0) {
            problems.push(`implements ${present} without declaring ${cap.declaredBy}`);
        }
    }
    return problems;
}
