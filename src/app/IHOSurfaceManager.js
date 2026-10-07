/**
 * IHOSurfaceManager.js — Manages S-104 Water Level displacement surfaces
 * (planar + spherical twins). S-102 bathymetry is a 2-D field layer.
 *
 * Extracted from prism-app.html to reduce the god-module. Owns all IHO
 * surface state (meshes, materials, textures, layers) and exposes the
 * same public API the rest of the app relied on.
 *
 * @license MIT
 */

import * as THREE from 'three';
import { Dataset, DataSpec } from '../project/Dataset.js';
import { createLogger } from '../utils/Logger.js';
import { createGradientAdapter, makeIHOSphereGeom, IHO_SPHERE_R } from './IHOHelpers.js';

const log = createLogger('IHOSurfaceManager');
const DEG_TO_RAD = Math.PI / 180;

export class IHOSurfaceManager {
    constructor(APP) {
        this.APP = APP;

        // ── S-104 state ──
        this._s104Layers = [];
        this._s104GradientTex = null;

        // ── Shared IHO shaders (loaded once) ──
        this._vertShader = null;
        this._fragShader = null;
        this._sphereVertShader = null;

        // ── Gradient adapter ──
        this.s104GradientAdapter = createGradientAdapter(S104_DEFAULT_STOPS, 1, 12, () =>
            this._s104Layers.flatMap((l) => [l.material, l.sphereMaterial])
        );
    }

    // ====================================================================
    // Shader loading
    // ====================================================================

    async ensureShaders() {
        if (this._vertShader) return;
        const [vert, frag, sphereVert] = await Promise.all([
            fetch('src/rendering/shaders/iho/surface.vert.glsl?v=2').then((r) => r.text()),
            fetch('src/rendering/shaders/iho/surface.frag.glsl?v=2').then((r) => r.text()),
            fetch('src/rendering/shaders/iho/surface-sphere.vert.glsl?v=2').then((r) => r.text()),
        ]);
        this._vertShader = vert;
        this._fragShader = frag;
        this._sphereVertShader = sphereVert;
    }

    // ====================================================================
    // Shared helpers
    // ====================================================================

    _sphericalRescaleY() {
        const gebco = this.APP.demRendererGEBCO;
        if (gebco?.settings?.sphericalRescaleY) return gebco.settings.sphericalRescaleY;
        return this.APP.WORLD_Y_PER_METER * this.APP.elevationExaggerationDepth;
    }

    _matchedRescaleY(meshScaleZ, exagMult) {
        const gebco = this.APP.demRendererGEBCO;
        if (gebco?.planeMesh && meshScaleZ > 0) {
            const gRescale = gebco.settings?.rescaleY || 0.005;
            const gScaleZ = gebco.planeMesh.scale.z || 1;
            return ((gRescale * gScaleZ) / meshScaleZ) * exagMult;
        }
        return 0.0001 * exagMult;
    }

    _s111() {
        return this.APP.s111Renderer;
    }

    // ====================================================================
    // Elevation exaggeration
    // ====================================================================

    setElevationExaggeration() {
        this.updateS104Positions();
        const sRY = this._sphericalRescaleY();
        for (const layer of this._s104Layers) {
            if (layer.sphereMaterial) setLegacyLift(layer.sphereMaterial, sRY);
        }
    }

    // ====================================================================
    // S-104 Water Level
    // ====================================================================

    get s104Layers() {
        return this._s104Layers;
    }

    /**
     * @param {Object} meta
     * @param {Float32Array} data - All height frames
     * @param {string} candidateName
     * @param {Function} ramp - Builds the colour-ramp texture (first layer only)
     */
    visualizeS104(meta, data, candidateName, ramp) {
        const APP = this.APP;
        const { nLon, nLat } = meta.grid;
        const steps = meta.time.steps;
        const frameSize = nLon * nLat;
        const { west, east, south, north } = meta.bounds;
        const noData = meta.noDataValue;
        const hMin = meta.height.min;
        const hMax = meta.height.max;

        log.info(`Visualizing S-104: ${nLon}×${nLat}, ${steps} steps, height [${hMin}, ${hMax}]m — ${candidateName}`);

        if (!this._s104GradientTex) this._s104GradientTex = ramp();

        const frame0 = new Float32Array(frameSize);
        frame0.set(data.subarray(0, frameSize));
        const elevTex = new THREE.DataTexture(frame0, nLon, nLat, THREE.RedFormat, THREE.FloatType);
        elevTex.minFilter = THREE.LinearFilter;
        elevTex.magFilter = THREE.LinearFilter;
        elevTex.wrapS = THREE.ClampToEdgeWrapping;
        elevTex.wrapT = THREE.ClampToEdgeWrapping;
        elevTex.needsUpdate = true;

        const material = new THREE.ShaderMaterial({
            uniforms: {
                elevationMap: { value: elevTex },
                rampTexture: { value: this._s104GradientTex },
                elevMin: { value: hMin },
                elevMax: { value: hMax },
                ...legacyLift(0.02),
                noDataValue: { value: noData },
                texSize: { value: new THREE.Vector2(nLon, nLat) },
                alphaMultiplier: { value: 0.85 },
            },
            vertexShader: this._vertShader,
            fragmentShader: this._fragShader,
            side: THREE.DoubleSide,
            transparent: true,
            depthWrite: true,
        });

        const geom = new THREE.PlaneGeometry(1, 1, nLon, nLat);
        const mesh = new THREE.Mesh(geom, material);
        mesh.rotation.x = -Math.PI / 2;
        mesh.position.y = APP.metersToWorldY(0);
        mesh.frustumCulled = false;
        mesh.visible = false;
        APP.scene.add(mesh);

        // Spherical twin
        const sphereGeom = makeIHOSphereGeom(west, east, south, north, nLon, nLat, IHO_SPHERE_R);
        const sphereMaterial = new THREE.ShaderMaterial({
            uniforms: {
                elevationMap: { value: elevTex },
                rampTexture: { value: this._s104GradientTex },
                elevMin: { value: hMin },
                elevMax: { value: hMax },
                ...legacyLift(this._sphericalRescaleY()),
                noDataValue: { value: noData },
                texSize: { value: new THREE.Vector2(nLon, nLat) },
                alphaMultiplier: { value: 0.85 },
                sphereRadius: { value: IHO_SPHERE_R },
                lonStart: { value: west * DEG_TO_RAD },
                lonLength: { value: (east - west) * DEG_TO_RAD },
                latStart: { value: south * DEG_TO_RAD },
                latLength: { value: (north - south) * DEG_TO_RAD },
            },
            vertexShader: this._sphereVertShader,
            fragmentShader: this._fragShader,
            side: THREE.DoubleSide,
            transparent: true,
            depthWrite: true,
        });
        const sphereMesh = new THREE.Mesh(sphereGeom, sphereMaterial);
        sphereMesh.frustumCulled = false;
        sphereMesh.visible = false;
        APP.scene.add(sphereMesh);

        const self = this;
        const layerIndex = this._s104Layers.length;
        this._s104Layers.push({
            mesh,
            material,
            elevTex,
            data,
            meta,
            steps,
            frameSize,
            sphereMesh,
            sphereMaterial,
            currentStep: 0,
            candidateName: candidateName || '',
            geoBounds: { west, east, south, north },
            layerIndex,
            reposition() {
                const s111 = self._s111();
                if (!s111) return;
                s111.refreshScale();
                const x1 = s111.lonToSceneX(west);
                const x2 = s111.lonToSceneX(east);
                const z1 = s111.latToSceneZ(north);
                const z2 = s111.latToSceneZ(south);
                const w = Math.abs(x2 - x1);
                const h = Math.abs(z2 - z1);
                mesh.position.x = (x1 + x2) / 2;
                mesh.position.z = (z1 + z2) / 2;
                mesh.scale.set(w, h, w);
                if (material && w > 0) {
                    setLegacyLift(material, self._matchedRescaleY(w, APP.elevationExaggerationSurface));
                }
            },
            setStep(step) {
                if (step === this.currentStep) return;
                this.currentStep = step;
                const off = step * frameSize;
                frame0.set(data.subarray(off, off + frameSize));
                elevTex.needsUpdate = true;
            },
        });

        this._s104Layers[layerIndex].reposition();
        mesh.visible = false;
        sphereMesh.visible = false;
    }

    updateS104Positions() {
        for (const layer of this._s104Layers) {
            if (layer.mesh.visible) layer.reposition();
        }
    }

    clearS104Layers() {
        const APP = this.APP;
        for (const layer of this._s104Layers) {
            APP.scene.remove(layer.mesh);
            layer.mesh.geometry?.dispose();
            layer.material?.dispose();
            if (layer.sphereMesh) {
                APP.scene.remove(layer.sphereMesh);
                layer.sphereMesh.geometry?.dispose();
            }
            layer.sphereMaterial?.dispose();
            layer.elevTex?.dispose();
        }
        this._s104Layers.length = 0;
        if (APP.s104DatasetId) {
            APP.projectManager.removeDataset(APP.s104DatasetId);
            APP.s104DatasetId = null;
        }
        if (APP._s104TimelineAdapter) {
            APP.timelineAnimator?.unregisterRenderer(APP._s104TimelineAdapter);
            APP._s104TimelineAdapter = null;
        }
    }

    createS104TimelineAdapter() {
        const layers = this._s104Layers;
        return {
            setProgress(progress) {
                for (const layer of layers) {
                    if (!layer.mesh.visible && !layer.sphereMesh?.visible) continue;
                    const step = Math.min(Math.floor(progress * layer.steps), layer.steps - 1);
                    layer.setStep(step);
                }
            },
        };
    }

    /**
     * Register one S-104 Dataset for all loaded layers. Defaults describe
     * the bundled auto-load; a local import passes its own source and
     * `visible: true`.
     * @param {{name?: string, dataSource?: Object, visible?: boolean}} [opts]
     */
    finalizeS104Import(opts = {}) {
        if (this._s104Layers.length === 0) return;
        const APP = this.APP;

        let tMin = Infinity,
            tMax = -Infinity;
        for (const layer of this._s104Layers) {
            const t = layer.meta.time;
            if (t.first) {
                const v = _parseTimestamp(t.first);
                if (!isNaN(v)) tMin = Math.min(tMin, v);
            }
            if (t.last) {
                const v = _parseTimestamp(t.last);
                if (!isNaN(v)) tMax = Math.max(tMax, v);
            }
        }

        const hierarchy = {};
        for (const layer of this._s104Layers) {
            const parts = layer.candidateName.split('_');
            const areaCode = parts[3] || 'unknown';
            const periodStr = parts[2] || '';
            const dash = periodStr.indexOf('-');
            let periodKey = periodStr,
                periodLabel = periodStr;
            if (dash > 0) {
                const sDay = parseInt(periodStr.slice(6, 8));
                const eDay = parseInt(periodStr.slice(dash + 7, dash + 9));
                const mon = parseInt(periodStr.slice(4, 6));
                const names = ['', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
                periodLabel = `${names[mon]} ${sDay}-${eDay}`;
            }
            if (!hierarchy[periodKey]) hierarchy[periodKey] = { label: periodLabel, layers: [] };
            hierarchy[periodKey].layers.push({
                layerIndex: layer.layerIndex,
                name: areaCode,
                visible: true,
            });
        }

        const ds = new Dataset({
            name: opts.name || 'S-104 Water Level',
            dataSpec: DataSpec.S104_WATER_LEVEL,
            dataSource: opts.dataSource || {
                type: 'iho-s104',
                basePath: 'data/IHO/converted/',
                files: this._s104Layers.map((l) => l.candidateName),
            },
            dataMetadata: {
                group: 'IHO S-104',
                description: `${this._s104Layers.length} layers, tidal prediction`,
            },
            visualization: { visible: !!opts.visible },
            s104Metadata: {
                hierarchy,
                timeRange: { min: tMin, max: tMax },
                layerCount: this._s104Layers.length,
            },
        });
        // Id first: addDataset fires VISIBILITY_CHANGED for a visible dataset.
        APP.s104DatasetId = ds.id;
        APP.projectManager.addDataset(ds);

        if (APP.timelineAnimator) {
            APP._s104TimelineAdapter = this.createS104TimelineAdapter();
            APP.timelineAnimator.registerRenderer(APP._s104TimelineAdapter);
        }

        log.info(`S-104 import complete: ${this._s104Layers.length} layers, dataset ${ds.id}`);
    }
}

// ============================================================================
// Module-private helpers
// ============================================================================

// Vertical uniforms of the surface shaders: values drawn as heights at one scale.
function legacyLift(rescale) {
    return {
        valueSign: { value: 1 },
        rescaleUp: { value: rescale },
        rescaleDown: { value: rescale },
        uvOffset: { value: new THREE.Vector2(0, 0) },
        uvScale: { value: new THREE.Vector2(1, 1) },
    };
}

function setLegacyLift(material, rescale) {
    material.uniforms.rescaleUp.value = rescale;
    material.uniforms.rescaleDown.value = rescale;
}

function _parseTimestamp(ts) {
    const m = ts.match(/(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z/);
    return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : NaN;
}

const S104_DEFAULT_STOPS = [
    { position: 0.0, color: '#0a1e64' },
    { position: 0.2, color: '#143c96' },
    { position: 0.4, color: '#2864be' },
    { position: 0.6, color: '#4696d2' },
    { position: 0.8, color: '#6ebee6' },
    { position: 1.0, color: '#a0dcfa' },
];
