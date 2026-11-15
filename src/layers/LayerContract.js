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
 * sun: registration `sunlit: true`. setSun(sun) with the globe's Sun
 * ({frame, direction}: the data viewport centre's frame, a quaternion, and the
 * Sun's direction from the reference terrain's light; GlobeViewport.js), null
 * on the plane (its own lights).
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
