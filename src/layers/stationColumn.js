/**
 * stationColumn.js - A station's water column, shared by the station layers
 * (Tropical Signals, GEOTRACES): a 1 × 1 × 1 box rotated so its local z runs
 * from the top down, ray-marched through a 1 × 1 × depth texture; it stands
 * at the station's place in the planar view, its footprint one size on
 * screen (px) at its distance from the camera.
 */
import * as THREE from 'three';

/** Ray origin and direction in the box's frame. */
export const COLUMN_VERTEX_SHADER = `
    varying vec3 vOrigin;
    varying vec3 vDirection;
    void main() {
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vOrigin = (inverse(modelMatrix) * vec4(cameraPosition, 1.0)).xyz;
        vDirection = position - vOrigin;
        gl_Position = projectionMatrix * mvPos;
    }
`;

/** GLSL: where a ray enters and leaves the unit box (t near, t far). */
export const COLUMN_HIT_BOX = `
    vec2 hitBox(vec3 orig, vec3 dir) {
        vec3 invDir = 1.0 / dir;
        vec3 t1 = min((vec3(-0.5) - orig) * invDir, (vec3(0.5) - orig) * invDir);
        vec3 t2 = max((vec3(-0.5) - orig) * invDir, (vec3(0.5) - orig) * invDir);
        return vec2(max(max(t1.x, t1.y), t1.z), min(min(t2.x, t2.y), t2.z));
    }
`;

const _at = new THREE.Vector3();

/**
 * The column's box: its texture depth (local z) runs from the top down.
 * @param {THREE.Material} material
 * @param {string} name
 * @returns {THREE.Mesh}
 */
export function columnMesh(material, name) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), material);
    mesh.name = name;
    mesh.frustumCulled = false;
    mesh.rotation.x = Math.PI / 2;
    return mesh;
}

/**
 * Where a station stands in the planar view.
 * @param {{lon: number, lat: number}} station
 * @param {{lonMin: number, lonMax: number, latMin: number, latMax: number, scaleX: number, scaleZ: number}} view
 * @returns {{x: number, z: number, inView: boolean}|null} Null for a view without extent
 */
export function planarSpot(station, view) {
    const lonRange = view.lonMax - view.lonMin;
    const latRange = view.latMax - view.latMin;
    if (!(lonRange > 0 && latRange > 0)) return null;
    return {
        x: ((station.lon - view.lonMin) / lonRange - 0.5) * view.scaleX,
        z: ((view.latMax - station.lat) / latRange - 0.5) * view.scaleZ,
        inView:
            station.lon >= view.lonMin &&
            station.lon <= view.lonMax &&
            station.lat >= view.latMin &&
            station.lat <= view.latMax,
    };
}

/**
 * World units one screen pixel spans at the mesh: the frustum's width per
 * pixel (orthographic), else at the mesh's distance from the camera.
 * @param {Object} host - LayerList host (camera(), canvas())
 * @param {THREE.Object3D} mesh
 * @param {number} fallback - Without a camera to measure by
 */
export function worldPerPx(host, mesh, fallback) {
    const cam = host.camera?.();
    const canvas = host.canvas?.();
    if (cam?.isOrthographicCamera && canvas?.clientWidth) {
        return (cam.right - cam.left) / (cam.zoom * canvas.clientWidth);
    }
    if (cam?.isPerspectiveCamera && canvas?.clientHeight) {
        const dist = cam.position.distanceTo(mesh.getWorldPosition(_at));
        return (2 * dist * Math.tan((cam.fov * Math.PI) / 360)) / canvas.clientHeight;
    }
    return fallback;
}
