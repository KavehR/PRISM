/**
 * grownGlobe.js - What a globe layer needs on the grown globe (Digging the Globe, phase 4).
 *
 * On the globe + grows the globe k times under a still camera (GlobeCamera.js). A layer that grows with it
 * (LayerContract capability growth) keeps the plane's scale: its lift above sea level and its relief divided by k
 * (Kaveh 2026-11-15, "Like the plane": grownRadius); volumes and earthquakes keep true Earth depths until the plane's
 * scale is the shallower (Kaveh 2026-11-16, "Like the plane": globePerMetre). A layer told the globe's data viewport
 * box (capability globeBox) draws, hovers and labels only inside it, cut at its edges as the terrain's patch (Kaveh
 * 2026-11-16, "Inside the box only"): GlobeBoxClip in its shaders and picks.
 *
 * @license MIT
 */
import * as THREE from 'three';
import { EARTH_RADIUS_KM, WORLD_Y_PER_METER } from '../utils/CoordinateTransforms.js';

const EARTH_R_M = EARTH_RADIUS_KM * 1000;
const DEG = Math.PI / 180;

/**
 * A globe radius as the globe grows: its lift above the unit sphere (sea level) divided by the growth.
 * @param {number} r - The radius as drawn on the world view's globe (unit sphere = sea level)
 * @param {number} k - The globe's growth (GlobeCamera), at least 1
 * @returns {number}
 */
export function grownRadius(r, k) {
    return k > 1 ? 1 + (r - 1) / k : r;
}

/**
 * Globe radius units per metre for volumes and earthquakes: true Earth proportions while the plane's exaggerated
 * scale would reach deeper (it cannot fit inside the globe at the world view), the plane's (metres ×
 * WORLD_Y_PER_METER × exaggeration, over the growth) once it is the shallower, so that the deepest zoom matches the
 * plane.
 * @param {number} k - The globe's growth, at least 1
 * @param {number} exaggeration - The surface (above sea level) or depth (below) exaggeration
 * @returns {number}
 */
export function globePerMetre(k, exaggeration) {
    return Math.min(1 / EARTH_R_M, (WORLD_Y_PER_METER * exaggeration) / Math.max(1, k));
}

/** A fat line's (three's LineMaterial) vertex point: its segment's start or end */
export const FAT_LINE_POINT = '(position.y < 0.5 ? instanceStart : instanceEnd)';

/**
 * A call at most every `ms` milliseconds: the first at once, the last of a burst after it (held keys change the box
 * and the growth every frame).
 * @param {Function} fn
 * @param {number} [ms=100]
 * @returns {Function} The throttled call; `.cancel()` drops a pending one
 */
export function throttled(fn, ms = 100) {
    let last = -Infinity;
    let timer = null;
    const run = () => {
        timer = null;
        last = performance.now();
        fn();
    };
    const call = () => {
        if (timer) return;
        const wait = last + ms - performance.now();
        if (wait <= 0) run();
        else timer = setTimeout(run, wait);
    };
    call.cancel = () => {
        clearTimeout(timer);
        timer = null;
    };
    return call;
}

/**
 * The centre of a box (degrees), across 180° too.
 * @param {{west: number, east: number, south: number, north: number}} box
 * @returns {{lon: number, lat: number}}
 */
export function boxCentre(box) {
    const width = box.east - box.west + (box.west > box.east ? 360 : 0);
    const lon = box.west + width / 2;
    return { lon: lon > 180 ? lon - 360 : lon, lat: (box.south + box.north) / 2 };
}

/** @returns {boolean} Whether the box is the whole globe (or none) */
export function wholeGlobe(box) {
    return !box || (box.west <= -180 && box.east >= 180 && box.south <= -90 && box.north >= 90);
}

/**
 * @param {{west: number, east: number, south: number, north: number}|null} box - Degrees (GlobeViewport.box): west
 *   past east across 180°, every longitude for a polar cap; null: the whole globe
 * @param {number} lon - Degrees
 * @param {number} lat - Degrees
 * @returns {boolean} Whether (lon, lat) lies in the box
 */
export function inGlobeBox(box, lon, lat) {
    if (!box) return true;
    if (!(lat >= box.south && lat <= box.north)) return false;
    if (box.west <= -180 && box.east >= 180) return true;
    const l = ((((lon + 180) % 360) + 360) % 360) - 180;
    return box.west <= box.east ? l >= box.west && l <= box.east : l >= box.west || l <= box.east;
}

/**
 * @param {Object|null} box - As inGlobeBox
 * @param {number} x - A point of the globe's frame (lonLatToSphere's axes: lon 0 towards +z, north +y)
 * @param {number} y
 * @param {number} z
 * @returns {boolean} Whether the point lies over the box
 */
export function inGlobeBoxAt(box, x, y, z) {
    if (!box) return true;
    const r = Math.hypot(x, y, z);
    if (!(r > 0)) return false;
    return inGlobeBox(box, Math.atan2(x, z) / DEG, Math.asin(Math.max(-1, Math.min(1, y / r))) / DEG);
}

const MAIN = /void\s+main\s*\(\s*(?:void)?\s*\)\s*\{/;
const VARYING = 'varying vec3 vGlobeBoxPoint;\n';
const FRAGMENT_PARS = `${VARYING}uniform vec4 globeBox;
uniform float globeBoxOn;
bool outsideGlobeBox() {
    if (globeBoxOn < 0.5) return false;
    vec3 p = vGlobeBoxPoint;
    float r = length(p);
    if (r <= 0.0) return false;
    float lat = asin(clamp(p.y / r, -1.0, 1.0));
    if (lat < globeBox.z || lat > globeBox.w) return true;
    float lon = atan(p.x, p.z);
    return globeBox.x <= globeBox.y ? (lon < globeBox.x || lon > globeBox.y) : (lon < globeBox.x && lon > globeBox.y);
}
`;
// three's built-in vertex shaders: the vertex as placed (instancing included), after begin_vertex
const BUILT_IN_POINT = `#include <begin_vertex>
{
    vec4 globeBoxPoint = vec4(transformed, 1.0);
#ifdef USE_INSTANCING
    globeBoxPoint = instanceMatrix * globeBoxPoint;
#endif
    vGlobeBoxPoint = (modelMatrix * globeBoxPoint).xyz;
}`;

/** Materials cut, and by which clip */
const CUT = new WeakMap();

function addVarying(source) {
    return source.replace(MAIN, (main) => `${VARYING}${main}`);
}

/**
 * The vertex shader with the varying its fragments are cut by.
 * @param {string} source
 * @param {string|null} point - GLSL of the vertex's point in the object's frame, or null
 */
function cutVertex(source, point) {
    if (!point && source.includes('#include <begin_vertex>')) {
        return addVarying(source).replace('#include <begin_vertex>', BUILT_IN_POINT);
    }
    const set = `vGlobeBoxPoint = (modelMatrix * vec4(${point || 'position'}, 1.0)).xyz;`;
    return addVarying(source).replace(MAIN, (main) => `${main}\n    ${set}`);
}

function cutFragment(source) {
    return source.replace(MAIN, (main) => `${FRAGMENT_PARS}${main}\n    if (outsideGlobeBox()) discard;`);
}

/**
 * One layer's cut at the globe's data viewport box: the uniforms its materials share, the box it was last given and
 * whether it cuts (on the globe, a box narrower than the whole globe).
 */
export class GlobeBoxClip {
    constructor() {
        this.box = null;
        this.uniforms = {
            globeBox: { value: new THREE.Vector4(-Math.PI, Math.PI, -Math.PI / 2, Math.PI / 2) },
            globeBoxOn: { value: 0 },
        };
    }

    /**
     * @param {Object|null} box - The globe's box (degrees: GlobeViewport.box), null: none
     * @param {boolean} onGlobe - Whether the layer draws the globe now (nothing is cut on the plane)
     */
    set(box, onGlobe) {
        this.box = box ?? null;
        this.uniforms.globeBoxOn.value = onGlobe && !wholeGlobe(box) ? 1 : 0;
        if (box) this.uniforms.globeBox.value.set(box.west * DEG, box.east * DEG, box.south * DEG, box.north * DEG);
    }

    /** @returns {Object|null} The box that cuts now: null on the plane and for the whole globe */
    get cutting() {
        return this.uniforms.globeBoxOn.value ? this.box : null;
    }

    /** @returns {boolean} Whether (lon, lat) in degrees shows */
    has(lon, lat) {
        return inGlobeBox(this.cutting, lon, lat);
    }

    /** @returns {boolean} Whether a point of the globe's frame shows */
    hasAt(x, y, z) {
        return inGlobeBoxAt(this.cutting, x, y, z);
    }

    /**
     * Cut a material at the box: its fragments outside it are discarded (a point sprite or a label's anchor whole).
     * Built-in materials and shader materials alike (onBeforeCompile, wrapping one the material has: patch after
     * setting it).
     * @param {THREE.Material} material
     * @param {string} [point] - GLSL of the vertex's point in the object's frame: by default three's placed vertex
     *   (built-in materials), else `position`; a fat line's `(position.y < 0.5 ? instanceStart : instanceEnd)`
     * @returns {THREE.Material} The material
     */
    patch(material, point = null) {
        if (!material || CUT.has(material)) return material;
        CUT.set(material, this);
        const uniforms = this.uniforms;
        const before = material.onBeforeCompile;
        const keyBefore = material.customProgramCacheKey;
        // three's own key is the onBeforeCompile's source: the one replaced here (a material's own shader changes)
        const ownKey = keyBefore === THREE.Material.prototype.customProgramCacheKey ? before.toString() : null;
        material.onBeforeCompile = function (shader, renderer) {
            before.call(this, shader, renderer);
            shader.uniforms.globeBox = uniforms.globeBox;
            shader.uniforms.globeBoxOn = uniforms.globeBoxOn;
            shader.vertexShader = cutVertex(shader.vertexShader, point);
            shader.fragmentShader = cutFragment(shader.fragmentShader);
        };
        material.customProgramCacheKey = function () {
            return `${ownKey ?? keyBefore.call(this)}|globeBox:${point ?? ''}`;
        };
        material.needsUpdate = true;
        return material;
    }
}
