/**
 * Hover.js - What the pointer over the 3-D view reads: the tooltip
 * dispatcher (the layers that hover answer it), the hovered volume's voxel
 * (highlighted, read out in the status bar, its Raw Data row lit, its values
 * in a tooltip beside it unless Show Data details is off; a click pins it for
 * Raw Data export) and the selected DEM's surface point (read out, a cursor
 * label, a disc on the surface, its Raw Data row). The voxel pick also gives
 * the Prism orbits their pivot. A page without the status bar's readout or
 * the Raw Data panel goes without that part; without the Data Analysis panel
 * (and its Show Data details box) the tooltip stays on.
 */
import * as THREE from 'three';
import { demLayerOf, demLayers } from '../layers/DemLayer.js';
import { volumeLayerOf, volumeLayers } from '../layers/VolumeLayer.js';
import { DataSpec } from '../project/Dataset.js';
import { TooltipDispatcher } from '../ui/TooltipDispatcher.js';
import { eventBus } from '../utils/EventBus.js';
import { lonLatToSphere } from '../utils/CoordinateTransforms.js';
import { inGlobeBox } from '../layers/grownGlobe.js';

const DEG = 180 / Math.PI;

/**
 * The relief a DEM's globe is drawn with (its vertex shader's): the sphere's radius, the values' clamp (the
 * colour range) and the exaggerations above and below sea level.
 * @param {Object} dem - DEMTileRenderer
 * @returns {{radius: number, minZ: number, maxZ: number, up: number, down: number}}
 */
export function globeRelief(dem) {
    const u = dem.sphereMaterial.uniforms;
    const own = u.normMin.value !== 0 || u.normMax.value !== 0;
    const spread = u.stdDev_mult.value * u.stdDev.value;
    return {
        radius: u.sphereRadius.value,
        minZ: own ? u.normMin.value : u.mean.value - spread,
        maxZ: own ? u.normMax.value : u.mean.value + spread,
        up: u.rescaleYSurface.value,
        down: u.rescaleYDepth.value,
    };
}

/**
 * The globe's surface under a ray (Kaveh 2026-11-14: the position gizmo and its readout on the spherical
 * shell): where the ray meets the sphere raised by the relief there, found from sea level in a few steps (the
 * relief is a few hundredths of the radius); its longitude and latitude (0°E towards +Z, 90°E towards +X), its
 * value, and the surface's normal from the relief a step around it, as the globe's shader shades it.
 * @param {THREE.Ray} ray - World space
 * @param {THREE.Object3D} mesh - The DEM's sphere mesh: its frame
 * @param {{radius: number, minZ: number, maxZ: number, up: number, down: number}} relief - globeRelief
 * @param {(lon: number, lat: number) => number} valueAt - The value there, NaN where none
 * @param {number|((lon: number, lat: number) => number)} step - Degrees between the point and the neighbours its
 *   normal is taken from; or, given the point found, its own (the globe's quadtree: a pixel of the level drawn there)
 * @returns {{point: THREE.Vector3, normal: THREE.Vector3, lon: number, lat: number, value: number}|null} World
 *   space; null where the ray misses the globe or the point has no value
 */
export function globeSurfaceHit(ray, mesh, relief, valueAt, step) {
    const radiusAt = (value) => {
        const e = Math.min(relief.maxZ, Math.max(relief.minZ, value));
        return relief.radius + e * (e >= 0 ? relief.up : relief.down);
    };
    const toLocal = new THREE.Matrix4().copy(mesh.matrixWorld).invert();
    const local = ray.clone().applyMatrix4(toLocal);
    const sphere = new THREE.Sphere(new THREE.Vector3(), relief.radius);
    const p = new THREE.Vector3();
    let lon = 0;
    let lat = 0;
    let value = NaN;
    for (let i = 0; i < 6; i++) {
        if (!local.intersectSphere(sphere, p)) return null;
        lon = Math.atan2(p.x, p.z) * DEG;
        lat = Math.asin(Math.max(-1, Math.min(1, p.y / p.length()))) * DEG;
        value = valueAt(lon, lat);
        if (!Number.isFinite(value)) return null;
        const r = radiusAt(value);
        if (Math.abs(r - sphere.radius) < 1e-7) break;
        sphere.radius = r;
    }
    // The relief a step east, west, north and south: the surface's slope there
    if (typeof step === 'function') step = step(lon, lat);
    const around = (dLon, dLat) => {
        const la = Math.max(-90, Math.min(90, lat + dLat));
        const v = valueAt(lon + dLon, la);
        return new THREE.Vector3(...lonLatToSphere(lon + dLon, la, radiusAt(Number.isFinite(v) ? v : value)));
    };
    const east = around(step, 0).sub(around(-step, 0));
    const north = around(0, step).sub(around(0, -step));
    const normal = east.cross(north);
    if (!(normal.lengthSq() > 1e-20)) normal.copy(p);
    if (normal.dot(p) < 0) normal.negate();
    normal.normalize().transformDirection(mesh.matrixWorld);
    return { point: p.applyMatrix4(mesh.matrixWorld), normal, lon, lat, value };
}

/**
 * The relief a DEM's quadtree laid flat on the plane is drawn with (Kaveh 2026-11-20, phase 5): sea level's world Y,
 * the values' clamp (the colour range), the plane's vertical rule above and below sea level (metres ×
 * WORLD_Y_PER_METER × exaggeration).
 * @param {Object} dem - DEMTileRenderer, its quadtree drawing the plane
 * @returns {{y0: number, minZ: number, maxZ: number, up: number, down: number}|null}
 */
export function planeRelief(dem) {
    const u = dem._globeQuadtree?.material?.uniforms;
    const place = dem.quadtreePlace?.();
    if (!u || !place) return null;
    const own = u.normMin.value !== 0 || u.normMax.value !== 0;
    const spread = u.stdDev_mult.value * u.stdDev.value;
    return {
        y0: place.y0,
        minZ: own ? u.normMin.value : u.mean.value - spread,
        maxZ: own ? u.normMax.value : u.mean.value + spread,
        up: u.rescaleYSurface.value,
        down: u.rescaleYDepth.value,
    };
}

/**
 * The plane's ground under a ray, under its quadtree (Kaveh 2026-11-20, phase 5: "hover by the ray's sea-level hit,
 * then levelAt"): where the ray meets sea level, its longitude and latitude in the data viewport's frame, its value at
 * the level drawn there; then, as the globe's, the ground raised by that value, a few steps (the plane's relief is a
 * few hundredths of its view); the normal from the relief a step around it.
 * @param {THREE.Ray} ray - World space
 * @param {{lon: number, lat: number, s: number}} place - The plane's frame (DEMTileRenderer.quadtreePlace)
 * @param {{y0: number, minZ: number, maxZ: number, up: number, down: number}} relief - planeRelief
 * @param {(lon: number, lat: number) => number} valueAt - The value there, NaN where none
 * @param {number|((lon: number, lat: number) => number)} step - Degrees between the point and the neighbours its
 *   normal is taken from, or given the point found its own (a pixel of the level drawn there)
 * @returns {{point: THREE.Vector3, normal: THREE.Vector3, lon: number, lat: number, value: number}|null} World
 *   space; null where the ray misses the ground or the point has no value
 */
export function planeSurfaceHit(ray, place, relief, valueAt, step) {
    const heightAt = (value) => {
        const e = Math.min(relief.maxZ, Math.max(relief.minZ, value));
        return relief.y0 + e * (e >= 0 ? relief.up : relief.down);
    };
    const o = ray.origin;
    const d = ray.direction;
    if (Math.abs(d.y) < 1e-12) return null;
    let y = relief.y0;
    let x = 0;
    let z = 0;
    let lon = 0;
    let lat = 0;
    let value = NaN;
    for (let i = 0; i < 6; i++) {
        const t = (y - o.y) / d.y;
        if (!(t > 0)) return null;
        x = o.x + t * d.x;
        z = o.z + t * d.z;
        lon = place.lon + x / place.s;
        lat = place.lat - z / place.s;
        value = valueAt(lon, lat);
        if (!Number.isFinite(value)) return null;
        const next = heightAt(value);
        if (Math.abs(next - y) < 1e-9) break;
        y = next;
    }
    // The relief a step east, west, north and south (Z grows south): the ground's slope there
    if (typeof step === 'function') step = step(lon, lat);
    const around = (dLon, dLat) => {
        const v = valueAt(lon + dLon, lat + dLat);
        return heightAt(Number.isFinite(v) ? v : value);
    };
    const run = 2 * step * place.s;
    const dYdX = (around(step, 0) - around(-step, 0)) / run;
    const dYdZ = -(around(0, step) - around(0, -step)) / run;
    const normal = new THREE.Vector3(-dYdX, 1, -dYdZ).normalize();
    return { point: new THREE.Vector3(x, heightAt(value), z), normal, lon, lat, value };
}

/** @returns {boolean} Whether a point lies in the plane's data viewport ({lonMin…latMax}) */
function inView(view, lon, lat) {
    return !!view && lon >= view.lonMin && lon <= view.lonMax && lat >= view.latMin && lat <= view.latMax;
}

/**
 * Create the hover: app.tooltipDispatcher, the voxel and DEM hover on the
 * 3-D view.
 * @param {Object} app - camera, controls, renderer, scene, layers,
 *   projectManager, viewportManager, xToLon, yToLat, currentProjection;
 *   volumeRenderer, rawDataPanel, showDataDetails, _gridFloor when the page
 *   has them
 * @returns {{pivot: Object, tick: Function}} The pivot finder of the Prism
 *   orbits (ControlFolders setOrbitMode), and tick(now) for every rendered
 *   frame
 */
export function createHover(app) {
    // One tooltip for every layer that hovers: a single mousemove, a single raycaster
    app.tooltipDispatcher = new TooltipDispatcher(app, 'prism-tooltip');

    // Surface-pivot raycast targets (orbit pivot + zoom-toward-surface).
    // Returns visible data meshes; grid floor is always-on fallback.
    const getRaycastTargets = () => {
        const t = [];
        // (not the plane's mesh under the plane's quadtree: hidden, its last place; the ground plane falls back)
        for (const layer of demLayers(app)) {
            const r = layer.renderer;
            if (r.planeMesh && !r.quadtreePlace?.()) t.push(r.planeMesh);
        }
        for (const layer of volumeLayers(app)) if (layer.slot.meshPlanar.visible) t.push(layer.slot.meshPlanar);
        if (app._gridFloor) t.push(app._gridFloor);
        return t;
    };

    // Volume-aware pivot: march the nearest shown volume to its first
    // visible voxel (threshold-filtered iso-surface), just like
    // DataAnalysisPanel's sting ray. Falls back to mesh surface.
    const pivotRaycaster = new THREE.Raycaster();
    const pivotNdc = new THREE.Vector2(0, 0);
    let lastPivot = null; // {layer, uvw}: the voxel last found by a volume march
    let dbgVoxelLocked = false; // true while left button is down
    // Tooltip avoidance — tracks the voxel's screen-projected position
    // so the tooltip smoothly dodges the highlighted voxel during rotation.
    const voxProj = new THREE.Vector3();
    let voxTipX = 0,
        voxTipY = 0; // current lerped position
    let voxTipQuad = 0; // sticky quadrant (0=BR,1=BL,2=TR,3=TL)

    /** The first clearly visible voxel the ray meets in the nearest shown volume, with its layer. */
    function pickVoxel(raycaster) {
        let best = null;
        for (const layer of volumeLayers(app)) {
            const hit = layer.voxelAt(raycaster);
            if (hit && (!best || hit.distance < best.distance)) best = { ...hit, layer };
        }
        return best;
    }

    /** On the globe, the same in the volumes' shells (the orbit's pivot only) */
    function pickGlobeVoxel(raycaster) {
        let best = null;
        for (const layer of volumeLayers(app)) {
            const hit = layer.globeVoxelAt?.(raycaster);
            if (hit && (!best || hit.distance < best.distance)) best = { ...hit, layer };
        }
        return best;
    }

    const findPivot = (camera, ndc) => {
        // Always lock hover detection during rotation — even if no
        // volume voxel is found, the debug highlight must not keep
        // cycling candidates while the user drags.
        dbgVoxelLocked = true;

        // Free mode: skip pivot search entirely — orbit around current target
        if (app.controls.focusMode === 'free') {
            app.controls._convActive = false;
            return null;
        }

        // On the globe the volumes' shells (Kaveh 2026-11-15: Auto-Center there as on the plane), picked with the
        // camera the globe is drawn with (its frame: GlobeCamera.js); the orbit's pivot in the user's frame
        const globe = app.currentProjection === 'spherical';
        pivotRaycaster.setFromCamera(ndc || pivotNdc, globe ? app.camera : camera);
        const found = globe ? pickGlobeVoxel(pivotRaycaster) : pickVoxel(pivotRaycaster);
        if (found) {
            if (!globe) {
                lastPivot = { layer: found.layer, uvw: found.uvw };
                app.volumeRenderer?.setDebugVoxel(found.uvw, found.layer.dataset.id);
            }
            const point = found.point.clone();
            if (globe) app.globeCamera?.toUser(point);
            // Start rotation-driven convergence: target
            // stays put now, slides toward the voxel as
            // the user drags (~30° for full convergence).
            app.controls._convStart.copy(app.controls.target);
            app.controls._convEnd.copy(point);
            app.controls._convProgress = 0;
            app.controls._convCamVoxelDist = camera.position.distanceTo(point);
            app.controls._convActive = true;
            // Auto-Center XZ: lock camera + target Y for entire drag
            if (app.controls.focusMode === 'auto-center-xz') {
                app.controls._lockedCamY = camera.position.y;
                app.controls._lockedTgtY = app.controls.target.y;
            }
            return null;
        }

        // Click landed outside volume data — keep the current orbit
        // target as-is. No repositioning avoids degenerate cases
        // (near-horizontal view → infinite depth) and eliminates jumps.
        app.volumeRenderer?.setDebugVoxel(null);
        app.controls._convActive = false;
        return null;
    };

    // =================================================================
    // Pinned voxels — click-to-select for Raw Data export
    // =================================================================
    const pinnedVoxels = new Map(); // "datasetId:iz_iy_ix" → {layer, ix,iy,iz,W,H,D,u,v,w}
    const pinnedMeshes = []; // THREE.Points of pinned voxel markers, one per volume
    let lastHoverVoxel = null; // cached from mousemove for click handler
    let voxClickDownX = 0,
        voxClickDownY = 0;

    function updatePinnedMesh() {
        for (const m of pinnedMeshes) {
            m.geometry.dispose();
            m.material.dispose();
            m.parent?.remove(m);
        }
        pinnedMeshes.length = 0;
        const byLayer = new Map();
        for (const [key, v] of pinnedVoxels) {
            if (app.layers.get(v.layer.dataset.id) !== v.layer) {
                pinnedVoxels.delete(key); // its volume is gone
                continue;
            }
            if (!byLayer.has(v.layer)) byLayer.set(v.layer, []);
            // UVW → volume local coords (-0.5 to 0.5)
            byLayer.get(v.layer).push(v.u - 0.5, v.v - 0.5, v.w - 0.5);
        }
        for (const [layer, verts] of byLayer) {
            const geom = new THREE.BufferGeometry();
            geom.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
            const mat = new THREE.ShaderMaterial({
                uniforms: { uTime: { value: 0 } },
                vertexShader: `
                    uniform float uTime;
                    void main() {
                        vec4 mv = modelViewMatrix * vec4(position, 1.0);
                        float pulse = 8.0 + 4.0 * sin(uTime * 4.0);
                        gl_PointSize = pulse;
                        gl_Position = projectionMatrix * mv;
                    }
                `,
                fragmentShader: `
                    uniform float uTime;
                    void main() {
                        float r = length(gl_PointCoord - vec2(0.5));
                        if (r > 0.5) discard;
                        float ring = smoothstep(0.50, 0.42, r);
                        float inner = smoothstep(0.36, 0.26, r);
                        float pulse = 0.7 + 0.3 * sin(uTime * 4.0);
                        vec3 col = mix(vec3(1.0), vec3(0.3, 0.9, 1.0), inner);
                        gl_FragColor = vec4(col, ring * pulse);
                    }
                `,
                transparent: true,
                depthTest: false,
                depthWrite: false,
            });
            const points = new THREE.Points(geom, mat);
            points.renderOrder = 9998;
            points.frustumCulled = false;
            // Parent to the volume mesh so it inherits its transform
            layer.slot.meshPlanar.add(points);
            pinnedMeshes.push(points);
        }
    }

    // Listen for voxel relocation from Raw Data panel edits
    eventBus.on('rawdata:voxel:moved', ({ oldId, newId }) => {
        // Raw Data edits the selected volume; update its pins
        const layer = volumeLayerOf(app, app.projectManager.activeDatasetId);
        const volTex = layer?.planarTex;
        if (!volTex) return;
        const W = volTex.image.width,
            H = volTex.image.height,
            D = volTex.image.depth;

        // Find by old index and re-key
        for (const [key, v] of pinnedVoxels) {
            if (v.layer !== layer) continue;
            const flatIdx = v.iz * v.W * v.H + v.iy * v.W + v.ix;
            if (flatIdx === oldId) {
                pinnedVoxels.delete(key);
                // Compute new grid coords
                const nix = newId % W;
                const niy = Math.floor(newId / W) % H;
                const niz = Math.floor(newId / (W * H));
                const nv = {
                    ...v,
                    ix: nix,
                    iy: niy,
                    iz: niz,
                    u: (nix + 0.5) / W,
                    v: (niy + 0.5) / H,
                    w: (niz + 0.5) / D,
                };
                pinnedVoxels.set(`${layer.dataset.id}:${niz}_${niy}_${nix}`, nv);
                updatePinnedMesh();
                break;
            }
        }
    });

    // =================================================================
    // Debug: highlight hovered pivot-candidate voxel with rainbow
    // =================================================================
    const dbgRaycaster = new THREE.Raycaster();
    const dbgNdc = new THREE.Vector2();
    {
        const canvas = document.getElementById('canvas-container');
        canvas.addEventListener('mousemove', (e) => {
            // While rotating, keep the locked voxel highlighted
            if (dbgVoxelLocked) return;
            if (!volumeLayers(app).some((l) => l.slot.meshPlanar.visible)) {
                app.volumeRenderer?.setDebugVoxel(null);
                return;
            }

            const rect = app.renderer.domElement.getBoundingClientRect();
            dbgNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
            dbgNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
            dbgRaycaster.setFromCamera(dbgNdc, app.camera);

            const hit = pickVoxel(dbgRaycaster);
            if (hit) {
                const { layer, ix, iy, iz, W, H, D, u, v, w, norm } = hit;
                app.volumeRenderer.setDebugVoxel({ x: u, y: v, z: w }, layer.dataset.id);
                // Pivot UVW at the voxel centre (as the pivot march)
                lastPivot = { layer, uvw: hit.uvw };
                lastHoverVoxel = { layer, ix, iy, iz, W, H, D, u, v, w };
                updateStatusGeo(layer, u, v, w);
                // Yield tooltip to dispatcher providers (earthquakes, etc.)
                if (!app.tooltipDispatcher?._activeProvider) {
                    showVoxelTooltip(e, layer, ix, iy, iz, W, H, D, u, v, w, norm);
                }
                // Its Raw Data row: the voxel's index
                app.layers.host.hovered({ datasetId: layer.dataset.id, key: iz * W * H + iy * W + ix });
                return;
            }
            app.volumeRenderer.setDebugVoxel(null);
            // Only the voxel's row goes dark (another layer's item may be lit)
            if (lastHoverVoxel) app.layers.host.hovered({ datasetId: lastHoverVoxel.layer.dataset.id, key: null });
            lastHoverVoxel = null;
            hideVoxelTooltip();
            clearStatusGeo();
        });
        canvas.addEventListener('mouseleave', () => {
            if (!dbgVoxelLocked) app.volumeRenderer?.setDebugVoxel(null);
            hideVoxelTooltip();
            lastHoverVoxel = null;
            clearStatusGeo();
            hideDemDisc();
            app.layers.host.hovered(null);
        });
        // Track mousedown for click-vs-drag detection
        canvas.addEventListener('mousedown', (e) => {
            voxClickDownX = e.clientX;
            voxClickDownY = e.clientY;
        });
        // Click-to-pin: toggle voxel selection for export
        canvas.addEventListener('click', (e) => {
            const dx = e.clientX - voxClickDownX;
            const dy = e.clientY - voxClickDownY;
            if (dx * dx + dy * dy > 25) return; // was a drag, not a click
            // Pins are picked for Raw Data export: none without the panel
            if (!lastHoverVoxel || !app.rawDataPanel) return;

            const v = lastHoverVoxel;
            const key = `${v.layer.dataset.id}:${v.iz}_${v.iy}_${v.ix}`;
            if (pinnedVoxels.has(key)) {
                pinnedVoxels.delete(key);
            } else {
                pinnedVoxels.set(key, v);
            }
            app.rawDataPanel.pinVoxel(v.ix, v.iy, v.iz, v.W, v.H, v.layer.dataset.id);
            updatePinnedMesh();
        });
        // Unlock the debug voxel on mouseup (window-level so it
        // fires even if the pointer drifts outside the canvas)
        window.addEventListener('mouseup', (e) => {
            if (e.button === 0 && dbgVoxelLocked) {
                dbgVoxelLocked = false;
                hideVoxelTooltip();
            }
        });
    }

    // Status bar geo readout — updated on voxel and DEM hover (a page without one skips it)
    const statusGeo = document.getElementById('status-geo');
    const statusLat = document.getElementById('status-lat');
    const statusLon = document.getElementById('status-lon');
    const statusDepth = document.getElementById('status-depth');
    const statusDepthLabel = document.getElementById('status-depth-label');

    /** Position, then depth (or the value, as its label says) */
    function showStatusGeo(lat, lon, label, value) {
        if (!statusGeo) return;
        statusLat.textContent = lat.toFixed(2) + '\u00b0';
        statusLon.textContent = lon.toFixed(2) + '\u00b0';
        statusDepthLabel.textContent = label;
        statusDepth.textContent = value;
        statusGeo.style.display = '';
    }

    // Position and depth of the hovered voxel, in its volume's own frame and depth levels
    function updateStatusGeo(layer, u, v, w) {
        const { lon, lat, depthKm } = layer.geoAtUVW(u, v, w);
        showStatusGeo(lat, lon, 'Depth', depthKm.toFixed(1) + ' km');
    }
    function clearStatusGeo() {
        if (statusGeo) statusGeo.style.display = 'none';
        demCursorLabel.style.display = 'none';
    }

    // =================================================================
    // DEM hover — disc gizmo + Raw Data + status bar geo
    // =================================================================
    const demRaycaster = new THREE.Raycaster();
    const demNdc = new THREE.Vector2();
    let demDiscMesh = null;

    let demNormalLine = null;
    function ensureDemDisc() {
        if (demDiscMesh) return demDiscMesh;
        const geom = new THREE.CircleGeometry(1.0, 32);
        const mat = new THREE.MeshBasicMaterial({
            color: 0x44ccff,
            transparent: true,
            opacity: 0.55,
            side: THREE.DoubleSide,
            depthTest: false,
            depthWrite: false,
        });
        demDiscMesh = new THREE.Mesh(geom, mat);
        demDiscMesh.renderOrder = 9999;
        demDiscMesh.visible = false;
        app.scene.add(demDiscMesh);

        // Normal line — unit length along local +Z, scaled with disc
        const lineGeom = new THREE.BufferGeometry().setFromPoints([
            new THREE.Vector3(0, 0, 0),
            new THREE.Vector3(0, 0, 1.5),
        ]);
        const lineMat = new THREE.LineBasicMaterial({
            color: 0x44ccff,
            depthTest: false,
            depthWrite: false,
        });
        demNormalLine = new THREE.Line(lineGeom, lineMat);
        demNormalLine.renderOrder = 10000;
        demDiscMesh.add(demNormalLine); // child of disc — inherits transform + scale

        return demDiscMesh;
    }

    // Cursor-following geo label
    const demCursorLabel = document.createElement('div');
    demCursorLabel.style.cssText =
        'position:fixed;pointer-events:none;z-index:10001;display:none;' +
        'background:rgba(0,0,0,0.75);color:#8cf;font:9px Play,sans-serif;padding:3px 5px;' +
        'border-radius:3px;line-height:1.3;white-space:nowrap;';
    document.body.appendChild(demCursorLabel);

    const demHitPt = new THREE.Vector3();
    {
        const canvas = document.getElementById('canvas-container');
        canvas.addEventListener('mousemove', (e) => {
            // Only when a DEM dataset is active
            const pm = app.projectManager;
            const dsId = pm?.activeDatasetId;
            const ds = dsId ? pm.getDataset(dsId) : null;
            if (!ds || ds.dataSpec !== DataSpec.DEM_TILED) return;

            const demLayer = demLayerOf(app, dsId);
            const dem = demLayer?.renderer;
            if (!dem) return;
            // On the globe its sphere (the globe's frame) whether the whole sphere, its patch or its quadtree draws it;
            // on the plane its mesh, or its quadtree laid flat (Kaveh 2026-11-20, phase 5)
            const onGlobe = app.currentProjection === 'spherical';
            const flat = !onGlobe && !!dem.quadtreePlace?.();
            const demMesh = onGlobe ? dem.sphereMesh : dem.planeMesh;
            const shown = onGlobe ? dem.globeShown() : flat ? dem.quadtreeShown() : demMesh?.visible;
            if (!demMesh || !shown) {
                hideDemDisc();
                return;
            }

            const rect = app.renderer.domElement.getBoundingClientRect();
            demNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
            demNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
            demRaycaster.setFromCamera(demNdc, app.camera);

            // On the globe: its displaced sphere under the pointer
            if (app.currentProjection === 'spherical') {
                hoverGlobe(e, demLayer, dem, demMesh, dsId);
                return;
            }
            // The plane's quadtree: the ray's sea-level hit, then the level drawn there
            if (flat) {
                hoverPlaneQuadtree(e, demLayer, dem, dsId);
                return;
            }

            // O(1) ray–plane intersection at Y=0 instead of raycasting 4M triangles
            const ray = demRaycaster.ray;
            if (Math.abs(ray.direction.y) < 1e-8) {
                hideDemDisc();
                return;
            }
            const t = -ray.origin.y / ray.direction.y;
            if (t < 0) {
                hideDemDisc();
                return;
            }
            demHitPt.copy(ray.direction).multiplyScalar(t).add(ray.origin);
            const worldX = demHitPt.x,
                worldZ = demHitPt.z;

            // World coords → UV via mesh transform
            const mu = dem.planeMaterial.uniforms;
            const ps = mu.planeSize.value;
            const sc = demMesh.scale?.x || dem.coordinateScale;
            const u = (worldX / sc + ps / 2) / ps;
            const v = (-worldZ / sc + ps / 2) / ps;
            if (u < 0 || u > 1 || v < 0 || v > 1) {
                hideDemDisc();
                return;
            }

            // Sample elevation
            const ox = mu.mosaicOrigin.value.x;
            const oy = mu.mosaicOrigin.value.y;
            const elev = dem.sampleAtMosaic(ox + u * ps, oy + (1 - v) * ps);
            if (elev == null || isNaN(elev)) {
                hideDemDisc();
                return;
            }

            // Geo coords from viewport source region
            const view = viewBounds();
            let lon = 0,
                lat = 0;
            if (view) {
                lon = view.lonMin + u * (view.lonMax - view.lonMin);
                lat = view.latMax - (1 - v) * (view.latMax - view.latMin);
            }
            showDemReading(e, demLayer, lat, lon, elev);

            // Its Raw Data row: the cell of the 256×256 grid (DEM rawData, GPU atlas path)
            const demCol = Math.max(0, Math.min(RAW_GRID - 1, Math.floor(u * RAW_GRID)));
            const demRow = Math.max(0, Math.min(RAW_GRID - 1, Math.floor((1 - v) * RAW_GRID)));
            app.layers.host.hovered({ datasetId: dsId, key: demRow * RAW_GRID + demCol });

            // Disc gizmo at displaced surface point
            const ry = dem.settings.rescaleY;
            demHitPt.set(worldX, elev * ry, worldZ);

            // Surface normal from elevation gradient (3-point central difference)
            const eps = 0.002;
            const eR = dem.sampleAtMosaic(ox + (u + eps) * ps, oy + (1 - v) * ps) || elev;
            const eU = dem.sampleAtMosaic(ox + u * ps, oy + (1 - (v + eps)) * ps) || elev;
            const hStep = eps * ps * sc; // world-space horizontal step
            const dYdx = ((eR - elev) * ry) / hStep;
            const dYdz = ((eU - elev) * ry) / hStep;
            placeDemDisc(demHitPt, new THREE.Vector3(-dYdx, 1, -dYdz).normalize());
        });
    }

    /** The Raw Data table's grid a side (types/dem.js: the DEM's values over the planar view) */
    const RAW_GRID = 256;

    /** The planar view's longitudes and latitudes (the viewport's source region), else null */
    function viewBounds() {
        const sr = app.viewportManager?.sourceRegion;
        if (!sr || !app.xToLon) return null;
        return {
            lonMin: app.xToLon(sr.offsetX),
            lonMax: app.xToLon(sr.offsetX + sr.sizeX - 1),
            latMax: app.yToLat(sr.offsetY),
            latMin: app.yToLat(sr.offsetY + sr.sizeY - 1),
        };
    }

    /** The point's position and value: the status bar, the label beside the cursor */
    function showDemReading(e, demLayer, lat, lon, elev) {
        // Metres read as depth; other values by their unit
        const word = demLayer.isElevation ? 'Depth' : 'Value';
        const value = elev.toFixed(1) + (demLayer.unit ? ' ' + demLayer.unit : '');
        showStatusGeo(lat, lon, word, value);
        demCursorLabel.innerHTML = `Lat ${lat.toFixed(4)}\u00b0<br>Lon ${lon.toFixed(4)}\u00b0<br>${word} ${value}`;
        demCursorLabel.style.left = e.clientX + 14 + 'px';
        demCursorLabel.style.top = e.clientY + 14 + 'px';
        demCursorLabel.style.display = 'block';
    }

    /** The disc on the surface (world space), facing along its normal, a constant size on screen */
    function placeDemDisc(point, normal) {
        const disc = ensureDemDisc();
        disc.position.copy(point);
        disc.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal);
        const s = app.camera.position.distanceTo(disc.position) * 0.01;
        disc.scale.set(s, s, s);
        disc.visible = true;
    }

    /**
     * On the globe (Kaveh 2026-11-14): the displaced sphere under the pointer, the readout of its longitude,
     * latitude and value, the disc along its relief; its Raw Data row where the point lies in the table's grid
     * (the planar view's), none elsewhere.
     */
    function hoverGlobe(e, demLayer, dem, demMesh, dsId) {
        // Its value at the level drawn there, its normal from a pixel of it around (the quadtree's at the point, the
        // patch's mosaic pixel, else the whole sphere's texture's)
        const hit = globeSurfaceHit(
            demRaycaster.ray,
            demMesh,
            globeRelief(dem),
            (lon, lat) => demLayer.elevationAt(lon, lat),
            (lon, lat) => dem.globeStepAt(lon, lat)
        );
        // Only inside the globe's data viewport box, where the terrain is drawn (Kaveh 2026-11-16)
        if (!hit || !inGlobeBox(app.viewportManager?.globe?.box?.() ?? null, hit.lon, hit.lat)) {
            hideDemDisc();
            return;
        }
        showDemReading(e, demLayer, hit.lat, hit.lon, hit.value);
        const view = viewBounds();
        let key = null;
        if (view) {
            const u = (hit.lon - view.lonMin) / (view.lonMax - view.lonMin);
            const t = (view.latMax - hit.lat) / (view.latMax - view.latMin);
            if (u >= 0 && u <= 1 && t >= 0 && t <= 1) {
                key =
                    Math.min(RAW_GRID - 1, Math.floor(t * RAW_GRID)) * RAW_GRID +
                    Math.min(RAW_GRID - 1, Math.floor(u * RAW_GRID));
            }
        }
        app.layers.host.hovered({ datasetId: dsId, key });
        placeDemDisc(hit.point, hit.normal);
    }

    /**
     * On the plane's quadtree (Kaveh 2026-11-20, phase 5): the ground under the pointer from the ray's sea-level hit,
     * its value at the level drawn there, the disc along its relief; nothing outside the data viewport (Kaveh's
     * permanent rule); its Raw Data row where the point lies in the table's grid.
     */
    function hoverPlaneQuadtree(e, demLayer, dem, dsId) {
        const place = dem.quadtreePlace();
        const relief = planeRelief(dem);
        const hit =
            place &&
            relief &&
            planeSurfaceHit(
                demRaycaster.ray,
                place,
                relief,
                (lon, lat) => demLayer.elevationAt(lon, lat),
                (lon, lat) => dem.globeStepAt(lon, lat)
            );
        const box = dem._globeQuadtree?.box;
        const view = box && { lonMin: box.west, lonMax: box.east, latMin: box.south, latMax: box.north };
        if (!hit || !inView(view, hit.lon, hit.lat)) {
            hideDemDisc();
            return;
        }
        showDemReading(e, demLayer, hit.lat, hit.lon, hit.value);
        const grid = viewBounds();
        let key = null;
        if (grid) {
            const u = (hit.lon - grid.lonMin) / (grid.lonMax - grid.lonMin);
            const t = (grid.latMax - hit.lat) / (grid.latMax - grid.latMin);
            if (u >= 0 && u <= 1 && t >= 0 && t <= 1) {
                key =
                    Math.min(RAW_GRID - 1, Math.floor(t * RAW_GRID)) * RAW_GRID +
                    Math.min(RAW_GRID - 1, Math.floor(u * RAW_GRID));
            }
        }
        app.layers.host.hovered({ datasetId: dsId, key });
        placeDemDisc(hit.point, hit.normal);
    }

    function hideDemDisc() {
        if (demDiscMesh) demDiscMesh.visible = false;
        demCursorLabel.style.display = 'none';
    }

    // Voxel data tooltip (off when the Data Analysis panel's "Show Data details" box is unticked)
    const voxTip = document.getElementById('prism-tooltip');
    function showVoxelTooltip(e, layer, ix, iy, iz, W, H, D, u, v, w, norm) {
        if (app.showDataDetails === false) {
            hideVoxelTooltip();
            return;
        }
        // Physical value, in the hovered volume's own range (raw 0..1 without one)
        const ds = layer.dataset;
        const meta = ds?.dataMetadata;
        const vMin = meta?.valueRange?.min ?? 0;
        const vMax = meta?.valueRange?.max ?? 1;
        const unit = meta?.unit || '';
        const phys = vMin + norm * (vMax - vMin);
        // The voxel's centre and level, as its Raw Data row
        const { lon, lat, depthKm } = layer.geoAtVoxel(ix, iy, iz);
        const dsName = ds?.name ?? 'Volume';
        // Header color from the volume's own ramp
        let hdrColor = '#4fc3f7';
        const gt = layer.gradientTexture;
        if (gt?.image?.data) {
            const gw = gt.image.width;
            const gi = Math.max(0, Math.min(gw - 1, Math.round(norm * (gw - 1)))) * 4;
            const r = gt.image.data[gi],
                g = gt.image.data[gi + 1],
                b = gt.image.data[gi + 2];
            hdrColor = `rgb(${r},${g},${b})`;
        }
        const html =
            `<div style="color:${hdrColor};font-weight:bold;margin-bottom:4px">${dsName}</div>` +
            `<b>Voxel</b> [${ix}, ${iy}, ${iz}] <span style="color:#888">of ${W}&times;${H}&times;${D}</span><br>` +
            `<b>UVW</b> ${u.toFixed(4)}, ${v.toFixed(4)}, ${w.toFixed(4)}<br>` +
            `<b>Value</b> ${phys.toFixed(1)} ${unit} <span style="color:#888">(norm ${norm.toFixed(4)})</span><br>` +
            `<b>Lon</b> ${lon.toFixed(4)}° <b>Lat</b> ${lat.toFixed(4)}°<br>` +
            `<b>Depth</b> ${depthKm.toFixed(1)} km`;
        voxTip.innerHTML = html;
        const wasHidden = voxTip.style.display === 'none';
        voxTip.style.display = 'block';
        voxTip.dataset.voxelLock = '1';
        // Position is handled by tickVoxelTooltip (projects voxel to screen).
        // On first show, snap immediately so the tooltip doesn't fly from (0,0).
        if (wasHidden) tickVoxelTooltip(true);
    }
    // Compute tooltip position that avoids the voxel screen point.
    // Sticky quadrant: prefers the last-used quadrant to prevent zigzag.
    function placeVoxelTooltip(vx, vy) {
        const PAD = 24;
        const tw = voxTip.offsetWidth,
            th = voxTip.offsetHeight;
        const ww = window.innerWidth,
            wh = window.innerHeight;
        const quads = [
            { x: vx + PAD, y: vy + PAD }, // 0 BR
            { x: vx - tw - PAD, y: vy + PAD }, // 1 BL
            { x: vx + PAD, y: vy - th - PAD }, // 2 TR
            { x: vx - tw - PAD, y: vy - th - PAD }, // 3 TL
        ];
        const fits = (c) => c.x >= 0 && c.x + tw <= ww && c.y >= 0 && c.y + th <= wh;
        // Prefer current quadrant — only switch when it no longer fits
        if (fits(quads[voxTipQuad])) return quads[voxTipQuad];
        for (let i = 0; i < 4; i++) {
            if (fits(quads[i])) {
                voxTipQuad = i;
                return quads[i];
            }
        }
        return { x: Math.max(0, Math.min(vx + PAD, ww - tw)), y: Math.max(0, Math.min(vy + PAD, wh - th)) };
    }
    // Called from the animate loop AND on first-show (snap=true).
    // Projects the voxel to screen and smoothly positions the tooltip
    // next to it — works identically for hover and rotation.
    function tickVoxelTooltip(snap) {
        if (!voxTip || voxTip.style.display === 'none') return;
        if (!lastPivot) return;
        const mesh = lastPivot.layer.slot.meshPlanar;
        // Project voxel UVW → screen
        const uvw = lastPivot.uvw;
        voxProj.set(uvw.x - 0.5, uvw.y - 0.5, uvw.z - 0.5);
        voxProj.applyMatrix4(mesh.matrixWorld);
        voxProj.project(app.camera);
        const rect = app.renderer.domElement.getBoundingClientRect();
        const sx = ((voxProj.x + 1) / 2) * rect.width + rect.left;
        const sy = ((-voxProj.y + 1) / 2) * rect.height + rect.top;
        const tgt = placeVoxelTooltip(sx, sy);
        if (snap) {
            voxTipX = tgt.x;
            voxTipY = tgt.y;
        } else {
            voxTipX += (tgt.x - voxTipX) * 0.18;
            voxTipY += (tgt.y - voxTipY) * 0.18;
        }
        voxTip.style.left = Math.round(voxTipX) + 'px';
        voxTip.style.top = Math.round(voxTipY) + 'px';
    }
    function hideVoxelTooltip() {
        if (voxTip) {
            delete voxTip.dataset.voxelLock;
            if (voxTip.style.display !== 'none' && !app.tooltipDispatcher?._activeProvider) {
                voxTip.style.display = 'none';
            }
        }
    }

    // The pivot finder every Prism orbit gets (Orbit Mode); the projection
    // switch keeps its ground plane (planar only)
    const pivot = { pivotOnGroundPlane: true, getRaycastTargets, findPivot };

    /** A rendered frame: the highlighted voxel's colours, the pins' pulse, the voxel tooltip's place */
    function tick(now) {
        if (!app.volumeRenderer) return;
        app.volumeRenderer.tickDebugVoxelTime(now * 0.001);
        for (const m of pinnedMeshes) m.material.uniforms.uTime.value = now * 0.001;
        tickVoxelTooltip();
    }

    return { pivot, tick };
}
