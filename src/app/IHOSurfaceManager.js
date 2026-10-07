/**
 * IHOSurfaceManager.js — Manages S-102 Bathymetry and S-104 Water Level
 * displacement surfaces (planar + spherical twins).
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

        // ── S-102 state ──
        this._s102Mesh = null;
        this._s102SphereMesh = null;
        this._s102Meta = null;
        this._s102Material = null;
        this._s102SphereMaterial = null;
        this._s102GradientTex = null;

        // ── S-104 state ──
        this._s104Layers = [];
        this._s104GradientTex = null;

        // ── Shared IHO shaders (loaded once) ──
        this._vertShader = null;
        this._fragShader = null;
        this._sphereVertShader = null;

        // ── Gradient adapters ──
        this.s102GradientAdapter = createGradientAdapter(S102_DEFAULT_STOPS, -14, 25, () => [
            this._s102Material,
            this._s102SphereMaterial,
        ]);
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
    // Elevation exaggeration (fans out to both S-102 + S-104)
    // ====================================================================

    setElevationExaggeration() {
        this.updateS102Position();
        this.updateS104Positions();
        const sRY = this._sphericalRescaleY();
        if (this._s102SphereMaterial) setLegacyLift(this._s102SphereMaterial, sRY);
        for (const layer of this._s104Layers) {
            if (layer.sphereMaterial) setLegacyLift(layer.sphereMaterial, sRY);
        }
    }

    // ====================================================================
    // S-102 Bathymetry
    // ====================================================================

    /**
     * @param {Object} meta
     * @param {Float32Array} data
     * @param {Function} ramp - Builds the colour-ramp texture (first surface only)
     */
    visualizeS102(meta, data, ramp) {
        const APP = this.APP;
        const { nLon, nLat } = meta.grid;
        const noData = meta.noDataValue;
        log.info(`Visualizing S-102: ${nLon}×${nLat}, depth [${meta.depth.min}, ${meta.depth.max}]m`);

        // Remove previous
        if (this._s102Mesh) {
            APP.scene.remove(this._s102Mesh);
            this._s102Mesh.geometry?.dispose();
        }
        if (this._s102SphereMesh) {
            APP.scene.remove(this._s102SphereMesh);
            this._s102SphereMesh.geometry?.dispose();
        }
        if (this._s102Material) {
            this._s102Material.uniforms.elevationMap?.value?.dispose();
            this._s102Material.dispose();
        }
        if (this._s102SphereMaterial) {
            this._s102SphereMaterial.dispose();
            this._s102SphereMaterial = null;
        }
        this._s102Meta = meta;

        const elevTex = new THREE.DataTexture(data, nLon, nLat, THREE.RedFormat, THREE.FloatType);
        elevTex.minFilter = THREE.LinearFilter;
        elevTex.magFilter = THREE.LinearFilter;
        elevTex.wrapS = THREE.ClampToEdgeWrapping;
        elevTex.wrapT = THREE.ClampToEdgeWrapping;
        elevTex.needsUpdate = true;

        if (!this._s102GradientTex) this._s102GradientTex = ramp();

        this._s102Material = new THREE.ShaderMaterial({
            uniforms: {
                elevationMap: { value: elevTex },
                rampTexture: { value: this._s102GradientTex },
                elevMin: { value: meta.depth.min },
                elevMax: { value: meta.depth.max },
                ...legacyLift(0.02),
                noDataValue: { value: noData },
                texSize: { value: new THREE.Vector2(nLon, nLat) },
                alphaMultiplier: { value: 1.0 },
            },
            vertexShader: this._vertShader,
            fragmentShader: this._fragShader,
            side: THREE.DoubleSide,
            transparent: true,
            depthWrite: true,
        });

        const segs = 512;
        const aspect = nLon / nLat;
        const hSegs = Math.round(segs / aspect);
        const geom = new THREE.PlaneGeometry(1, 1, segs, hSegs);

        this._s102Mesh = new THREE.Mesh(geom, this._s102Material);
        this._s102Mesh.rotation.x = -Math.PI / 2;
        this._s102Mesh.position.y = APP.metersToWorldY(0);
        this._s102Mesh.frustumCulled = false;
        this._s102Mesh.visible = false;
        this._s102Mesh.name = 's102-bathymetry';
        APP.scene.add(this._s102Mesh);

        // Spherical twin
        const { west, east, south, north } = meta.bounds;
        const sphereGeom = makeIHOSphereGeom(west, east, south, north, segs, hSegs, IHO_SPHERE_R);
        this._s102SphereMaterial = new THREE.ShaderMaterial({
            uniforms: {
                elevationMap: { value: elevTex },
                rampTexture: { value: this._s102GradientTex },
                elevMin: { value: meta.depth.min },
                elevMax: { value: meta.depth.max },
                ...legacyLift(this._sphericalRescaleY()),
                noDataValue: { value: noData },
                texSize: { value: new THREE.Vector2(nLon, nLat) },
                alphaMultiplier: { value: 1.0 },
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
        this._s102SphereMesh = new THREE.Mesh(sphereGeom, this._s102SphereMaterial);
        this._s102SphereMesh.frustumCulled = false;
        this._s102SphereMesh.visible = false;
        this._s102SphereMesh.name = 's102-bathymetry-sphere';
        APP.scene.add(this._s102SphereMesh);

        // Expose on APP for external access (DataAnalysisPanel, visibility handlers)
        APP._s102Mesh = this._s102Mesh;
        APP._s102SphereMesh = this._s102SphereMesh;
        APP._s102Meta = this._s102Meta;
        APP._s102Material = this._s102Material;
        APP._s102SphereMaterial = this._s102SphereMaterial;

        this.updateS102Position();
        this._s102Mesh.visible = false;
        this._s102SphereMesh.visible = false;
        log.info('S-102 bathymetry 3D surface added (planar + spherical)');
    }

    updateS102Position() {
        if (!this._s102Mesh || !this._s102Meta) return;
        const { west, east, south, north } = this._s102Meta.bounds;
        const s111 = this._s111();
        if (!s111) return;
        s111.refreshScale();
        const x1 = s111.lonToSceneX(west);
        const x2 = s111.lonToSceneX(east);
        const z1 = s111.latToSceneZ(north);
        const z2 = s111.latToSceneZ(south);
        const w = Math.abs(x2 - x1);
        const h = Math.abs(z2 - z1);
        this._s102Mesh.position.x = (x1 + x2) / 2;
        this._s102Mesh.position.z = (z1 + z2) / 2;
        this._s102Mesh.scale.set(w, h, w);
        if (this._s102Material && w > 0) {
            setLegacyLift(this._s102Material, this._matchedRescaleY(w, this.APP.elevationExaggerationDepth));
        }
    }

    clearS102() {
        const APP = this.APP;
        if (this._s102Mesh) {
            APP.scene.remove(this._s102Mesh);
            this._s102Mesh.geometry?.dispose();
            this._s102Mesh = null;
        }
        if (this._s102SphereMesh) {
            APP.scene.remove(this._s102SphereMesh);
            this._s102SphereMesh.geometry?.dispose();
            this._s102SphereMesh = null;
        }
        if (this._s102Material) {
            this._s102Material.uniforms.elevationMap?.value?.dispose();
            this._s102Material.dispose();
            this._s102Material = null;
        }
        if (this._s102SphereMaterial) {
            this._s102SphereMaterial.dispose();
            this._s102SphereMaterial = null;
        }
        this._s102Meta = null;
        APP._s102Mesh = null;
        APP._s102SphereMesh = null;
        APP._s102Meta = null;
        APP._s102Material = null;
        APP._s102SphereMaterial = null;
        if (APP.s102DatasetId) {
            APP.projectManager.removeDataset(APP.s102DatasetId);
            APP.s102DatasetId = null;
        }
    }

    /**
     * Register the S-102 Dataset. Defaults describe the bundled auto-load;
     * a local import passes its own name, source and `visible: true`.
     * @param {Object} meta
     * @param {{name?: string, dataSource?: Object, description?: string, visible?: boolean}} [opts]
     */
    finalizeS102Import(meta, opts = {}) {
        const ds = new Dataset({
            name: opts.name || 'S-102 Bathymetry',
            dataSpec: DataSpec.S102_BATHYMETRY,
            dataSource: opts.dataSource || { type: 'iho-s102', jsonUrl: 'data/IHO/converted/s102_bathy.json' },
            dataMetadata: {
                group: 'IHO S-102',
                description: opts.description || `Brittany coast, ${meta.grid.nLon}×${meta.grid.nLat}`,
            },
            visualization: { visible: !!opts.visible },
            s102Metadata: { bounds: meta.bounds, depth: meta.depth },
        });
        // Id first: addDataset fires VISIBILITY_CHANGED for a visible dataset.
        this.APP.s102DatasetId = ds.id;
        this.APP.projectManager.addDataset(ds);
        log.info('S-102 Dataset created:', ds.id);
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

const S102_DEFAULT_STOPS = [
    { position: 0.0, color: '#0a143c' },
    { position: 0.15, color: '#143278' },
    { position: 0.3, color: '#1e50a0' },
    { position: 0.45, color: '#3278be' },
    { position: 0.55, color: '#50a0d2' },
    { position: 0.65, color: '#78c3e1' },
    { position: 0.72, color: '#b4dcc8' },
    { position: 0.8, color: '#c8c38c' },
    { position: 0.9, color: '#b4a064' },
    { position: 1.0, color: '#968250' },
];

const S104_DEFAULT_STOPS = [
    { position: 0.0, color: '#0a1e64' },
    { position: 0.2, color: '#143c96' },
    { position: 0.4, color: '#2864be' },
    { position: 0.6, color: '#4696d2' },
    { position: 0.8, color: '#6ebee6' },
    { position: 1.0, color: '#a0dcfa' },
];
