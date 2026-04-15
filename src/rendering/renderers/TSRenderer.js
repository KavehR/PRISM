/**
 * TSRenderer.js — Tropical Signals 4D Water Column DVR Renderer
 *
 * Extracted from prism-app.html (Operation UX Shield Phase 5, H9).
 * Manages multi-station TS registry, per-period DVR raymarching,
 * composite timeline (Operation Cascade Phase 3), and all TS-related state.
 *
 * @param {Object} app - The APP global object (dependency injection)
 */

import * as THREE from 'three';
import { createLogger } from '../../utils/Logger.js';
import { projectManager } from '../../project/ProjectManager.js';
import { Dataset, DataSpec } from '../../project/Dataset.js';

const log = createLogger('TSRenderer');

export class TSRenderer {
    constructor(app) {
        this._app = app;

        // Multi-station registry: { [datasetId]: { meta, periods, activePeriodIdx, mesh, material, texture, heightExag } }
        this._stations = {};
        this._activeId = null;

        // Active-station pointers (swapped by switchStation)
        this._meta = null;
        this._periods = [];
        this._activePeriodIdx = 0;
        this._mesh = null;
        this._material = null;
        this._texture = null;
        this._heightExag = 100;

        // Composite timeline state (Operation Cascade Phase 3)
        this._compositeActive = false;
        this._compositeAdapter = null;
    }

    // ── Public accessors ──────────────────────────────────────────────────
    get stations() {
        return this._stations;
    }
    get activeId() {
        return this._activeId;
    }
    get meta() {
        return this._meta;
    }
    get periods() {
        return this._periods;
    }
    get activePeriodIdx() {
        return this._activePeriodIdx;
    }
    get mesh() {
        return this._mesh;
    }
    get material() {
        return this._material;
    }
    get texture() {
        return this._texture;
    }
    get compositeActive() {
        return this._compositeActive;
    }

    // ══════════════════════════════════════════════════════════════════════
    // STATION SWITCHING
    // ══════════════════════════════════════════════════════════════════════

    switchStation(datasetId) {
        const st = this._stations[datasetId];
        if (!st) return;
        this._activeId = datasetId;
        this._meta = st.meta;
        this._periods = st.periods;
        this._activePeriodIdx = st.activePeriodIdx;
        this._mesh = st.mesh;
        this._material = st.material;
        this._texture = st.texture;
        this._heightExag = st.heightExag;

        // Sync APP properties for backward compatibility (ControlBridges, DataAnalysisPanel)
        const app = this._app;
        app.tsDatasetId = datasetId;
        app._tsMesh = st.mesh;
        app._tsMaterial = st.material;
        app._tsTexture = st.texture;
        app._tsMeta = st.meta;
        app._tsData = st.periods[st.activePeriodIdx]?.data || null;
        app._tsPeriods = st.periods;
    }

    // ══════════════════════════════════════════════════════════════════════
    // MESH INITIALIZATION (DVR raymarching shader)
    // ══════════════════════════════════════════════════════════════════════

    _initTSMesh(meta) {
        const nD = meta.numDepths;
        const app = this._app;

        // Data3DTexture: 1x1xnumDepths
        const texData = new Float32Array(1 * 1 * nD);
        const tex = new THREE.Data3DTexture(texData, 1, 1, nD);
        tex.format = THREE.RedFormat;
        tex.type = THREE.FloatType;
        tex.minFilter = THREE.NearestFilter;
        tex.magFilter = THREE.NearestFilter;
        tex.wrapS = tex.wrapT = tex.wrapR = THREE.ClampToEdgeWrapping;
        tex.needsUpdate = true;

        // ShaderMaterial: DVR raymarching
        const mat = new THREE.ShaderMaterial({
            transparent: true,
            depthWrite: false,
            side: THREE.DoubleSide,
            uniforms: {
                volumeTex: { value: tex },
                rampTexture: { value: app.gradientTexture },
                opacity: { value: 0.85 },
                raySteps: { value: 64 },
            },
            vertexShader: `
                varying vec3 vOrigin;
                varying vec3 vDirection;
                void main() {
                    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
                    vOrigin = (inverse(modelMatrix) * vec4(cameraPosition, 1.0)).xyz;
                    vDirection = position - vOrigin;
                    gl_Position = projectionMatrix * mvPos;
                }
            `,
            fragmentShader: `
                precision highp float;
                precision highp sampler3D;
                uniform sampler3D volumeTex;
                uniform sampler2D rampTexture;
                uniform float opacity;
                uniform float raySteps;
                varying vec3 vOrigin;
                varying vec3 vDirection;
                vec2 hitBox(vec3 orig, vec3 dir) {
                    vec3 invDir = 1.0 / dir;
                    vec3 t1 = min((vec3(-0.5) - orig) * invDir, (vec3(0.5) - orig) * invDir);
                    vec3 t2 = max((vec3(-0.5) - orig) * invDir, (vec3(0.5) - orig) * invDir);
                    return vec2(max(max(t1.x, t1.y), t1.z), min(min(t2.x, t2.y), t2.z));
                }
                void main() {
                    vec3 rayDir = normalize(vDirection);
                    vec2 bounds = hitBox(vOrigin, rayDir);
                    if (bounds.x > bounds.y) discard;
                    bounds.x = max(bounds.x, 0.0);
                    float dt = (bounds.y - bounds.x) / raySteps;
                    vec4 accum = vec4(0.0);
                    for (float i = 0.0; i < 128.0; i++) {
                        if (i >= raySteps) break;
                        vec3 pos = vOrigin + rayDir * (bounds.x + dt * (i + 0.5));
                        float val = texture(volumeTex, pos + 0.5).r;
                        vec4 color = texture(rampTexture, vec2(val, 0.5));
                        color.a *= opacity * dt * 10.0;
                        accum.rgb += (1.0 - accum.a) * color.rgb * color.a;
                        accum.a += (1.0 - accum.a) * color.a;
                        if (accum.a > 0.95) break;
                    }
                    gl_FragColor = accum;
                }
            `,
        });

        const geom = new THREE.BoxGeometry(1, 1, 1);
        const mesh = new THREE.Mesh(geom, mat);
        mesh.name = 'ts-water-column';
        mesh.frustumCulled = false;
        mesh.visible = false;
        app.scene.add(mesh);

        return { meta, mesh, material: mat, texture: tex, periods: [], activePeriodIdx: 0, heightExag: 100 };
    }

    // ══════════════════════════════════════════════════════════════════════
    // POSITION UPDATE (per-frame, viewport-reactive)
    // ══════════════════════════════════════════════════════════════════════

    _updateStationPosition(st) {
        if (!st.mesh || !st.meta) return;
        const app = this._app;
        const sr = app.sourceRegion;
        if (!sr || !app.xToLon || !app.yToLat) return;
        const lonMin = app.xToLon(sr.offsetX),
            lonMax = app.xToLon(sr.offsetX + sr.sizeX - 1);
        const latMax = app.yToLat(sr.offsetY),
            latMin = app.yToLat(sr.offsetY + sr.sizeY - 1);
        const lonRange = lonMax - lonMin,
            latRange = latMax - latMin;
        if (lonRange <= 0 || latRange <= 0) return;

        // Use actual mesh scale (geo-aspect-corrected), not constant VOLUME_SCALE
        const msX = app.volumeRenderer?.meshPlanar?.scale?.x || app.VOLUME_SCALE?.x || 1;
        const msZ = app.volumeRenderer?.meshPlanar?.scale?.y || app.VOLUME_SCALE?.z || 0.5;

        const normX = (st.meta.station.lon - lonMin) / lonRange;
        const normY = (latMax - st.meta.station.lat) / latRange;
        const sceneX = (normX - 0.5) * msX;
        const sceneZ = (normY - 0.5) * msZ;

        const volY = app.VOLUME_SCALE?.y || 0.5;
        const baseHeight = ((st.meta.station.seafloorDepth || 20.9) / 2815000) * volY;
        const colHeight = baseHeight * st.heightExag;
        const colWidth = 0.008;

        st.mesh.rotation.x = Math.PI / 2;
        st.mesh.scale.set(colWidth, colWidth, colHeight);
        st.mesh.position.set(sceneX, 0.251 - colHeight / 2, sceneZ);
    }

    updatePositions() {
        for (const id in this._stations) this._updateStationPosition(this._stations[id]);
    }

    // ══════════════════════════════════════════════════════════════════════
    // CONTROL METHODS (height exaggeration, interpolation, group fan-out)
    // ══════════════════════════════════════════════════════════════════════

    setHeightExaggeration(factor) {
        this._heightExag = factor;
        const st = this._stations[this._activeId];
        if (st) {
            st.heightExag = factor;
            this._updateStationPosition(st);
        }
        if (this._app.dataAnalysisPanel) this._app.dataAnalysisPanel.rebuildTSStings();
    }

    setInterpolation(mode) {
        if (!this._texture) return;
        const filter = mode === 'nearest' ? THREE.NearestFilter : THREE.LinearFilter;
        this._texture.minFilter = filter;
        this._texture.magFilter = filter;
        this._texture.needsUpdate = true;
        const panel = this._app.dataAnalysisPanel;
        if (panel?._interpCheckbox) {
            panel._interpCheckbox.checked = mode === 'linear';
            panel._tsLinearInterp = mode === 'linear';
            panel._drawGraph();
        }
    }

    /** Apply a control value to ALL TS stations in a group (Operation Cascade Phase 2) */
    applyValueAll(childIds, controlId, value) {
        for (const id of childIds) {
            const st = this._stations[id];
            if (!st) continue;
            switch (controlId) {
                case 'ts_render_mode': {
                    const filter = value === 'nearest' ? THREE.NearestFilter : THREE.LinearFilter;
                    st.texture.minFilter = filter;
                    st.texture.magFilter = filter;
                    st.texture.needsUpdate = true;
                    break;
                }
                case 'ts_opacity':
                    st.material.uniforms.opacity.value = value;
                    break;
                case 'ts_height_exag':
                    st.heightExag = value;
                    this._updateStationPosition(st);
                    break;
            }
        }
        if (controlId === 'ts_height_exag' && this._app.dataAnalysisPanel) {
            this._app.dataAnalysisPanel.rebuildTSStings();
        }
        if (controlId === 'ts_render_mode' && this._app.dataAnalysisPanel?._interpCheckbox) {
            this._app.dataAnalysisPanel._interpCheckbox.checked = value === 'linear';
            this._app.dataAnalysisPanel._tsLinearInterp = value === 'linear';
            this._app.dataAnalysisPanel._drawGraph();
        }
    }

    // ══════════════════════════════════════════════════════════════════════
    // PERIOD / FRAME MANAGEMENT
    // ══════════════════════════════════════════════════════════════════════

    /** Switch to a specific period and frame within it */
    setPeriodFrame(periodIdx, frameIdx) {
        if (periodIdx < 0 || periodIdx >= this._periods.length) return;
        const period = this._periods[periodIdx];
        if (!period.data || !this._texture) return;
        this._activePeriodIdx = periodIdx;
        const nD = this._meta.numDepths;
        const offset = frameIdx * nD;
        if (offset + nD > period.data.length) return;
        this._texture.image.data.set(period.data.subarray(offset, offset + nD));
        this._texture.needsUpdate = true;
        if (this._app.dataAnalysisPanel) this._app.dataAnalysisPanel.resampleStings('TS Water Column');
    }

    /** Update a specific station's texture directly (bypasses active-station pointers) */
    _setStationPeriodFrame(stationId, periodIdx, frameIdx) {
        const st = this._stations[stationId];
        if (!st || !st.texture || periodIdx < 0 || periodIdx >= st.periods.length) return;
        const period = st.periods[periodIdx];
        if (!period.data) return;
        const nD = st.meta.numDepths;
        const offset = frameIdx * nD;
        if (offset + nD > period.data.length) return;
        st.texture.image.data.set(period.data.subarray(offset, offset + nD));
        st.texture.needsUpdate = true;
    }

    /** Expose active period data for sting probe CPU sampling */
    getActiveData() {
        const p = this._periods[this._activePeriodIdx];
        return p ? p.data : null;
    }

    // ══════════════════════════════════════════════════════════════════════
    // TIMELINE ADAPTERS
    // ══════════════════════════════════════════════════════════════════════

    createTimelineAdapter() {
        const self = this;
        return {
            id: 'ts-water-column',
            label: 'Tropical Signals \u2014 Water Column',
            setProgress(progress) {
                if (self._compositeActive) return; // Phase 3: composite handles group mode
                if (!self._mesh?.visible) return;
                const period = self._periods[self._activePeriodIdx];
                if (!period) return;
                const frame = Math.min(Math.floor(progress * period.meta.frameCount), period.meta.frameCount - 1);
                self.setPeriodFrame(self._activePeriodIdx, frame);
            },
        };
    }

    /**
     * Create a composite timeline adapter for a TS group (Operation Cascade Phase 3).
     * Fans out setProgress to ALL stations, mapping global timestamp to per-station frames.
     */
    _createCompositeAdapter(childIds, globalMinSec, globalMaxSec) {
        const self = this;
        const range = globalMaxSec - globalMinSec;
        return {
            id: 'ts-composite',
            setProgress(progress) {
                if (!self._compositeActive) return;
                const timestamp = globalMinSec + progress * range;
                for (const id of childIds) {
                    const st = self._stations[id];
                    if (!st || !st.mesh?.visible) continue;
                    // Find which period contains this timestamp
                    for (let pi = 0; pi < st.periods.length; pi++) {
                        const pm = st.periods[pi].meta;
                        if (timestamp >= pm.firstEpoch && timestamp <= pm.lastEpoch) {
                            const periodRange = pm.lastEpoch - pm.firstEpoch;
                            const periodProgress = periodRange > 0 ? (timestamp - pm.firstEpoch) / periodRange : 0;
                            const frameIdx = Math.min(Math.floor(periodProgress * pm.frameCount), pm.frameCount - 1);
                            self._setStationPeriodFrame(id, pi, frameIdx);
                            break;
                        }
                    }
                }
            },
        };
    }

    activateCompositeTimeline(childIds, globalMinSec, globalMaxSec) {
        this.deactivateCompositeTimeline();
        this._compositeAdapter = this._createCompositeAdapter(childIds, globalMinSec, globalMaxSec);
        if (this._app.timelineAnimator) {
            this._app.timelineAnimator.registerRenderer(this._compositeAdapter);
        }
        this._compositeActive = true;
    }

    deactivateCompositeTimeline() {
        if (this._compositeAdapter && this._app.timelineAnimator) {
            this._app.timelineAnimator.unregisterRenderer(this._compositeAdapter);
        }
        this._compositeAdapter = null;
        this._compositeActive = false;
    }

    // ══════════════════════════════════════════════════════════════════════
    // UTILITY
    // ══════════════════════════════════════════════════════════════════════

    /** Format epoch seconds to human-readable date for timeline */
    static epochToDateStr(epoch) {
        const d = new Date(epoch * 1000);
        const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        return `${d.getUTCDate()} ${months[d.getUTCMonth()]} ${d.getUTCFullYear()} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
    }

    // ══════════════════════════════════════════════════════════════════════
    // STATION LOADING
    // ══════════════════════════════════════════════════════════════════════

    /**
     * Load a single TS station from its JSON metadata file.
     * Creates mesh, loads periods, registers dataset, stores in registry.
     * @param {string} jsonFile - Filename in the converted directory (e.g. 'la_spezia_wc.json')
     * @param {string} [defaultCountry] - Fallback country if not in JSON
     */
    async loadStation(jsonFile, defaultCountry) {
        const BASE = 'data/TS/converted/';
        const app = this._app;
        try {
            log.info(`Loading TS station: ${jsonFile}...`);
            const metaRes = await fetch(BASE + jsonFile);
            if (!metaRes.ok) throw new Error(`Failed: ${metaRes.status}`);
            const meta = await metaRes.json();

            const st = this._initTSMesh(meta);

            // Load all period binaries in parallel
            const loadPromises = meta.periods.map(async (pm) => {
                const res = await fetch(BASE + pm.binFile);
                if (!res.ok) {
                    log.warn(`Failed to load ${pm.binFile}`);
                    return null;
                }
                const buf = await res.arrayBuffer();
                return { data: new Float32Array(buf), meta: pm };
            });
            const results = await Promise.all(loadPromises);
            for (const r of results) {
                if (r) st.periods.push(r);
            }

            // Build Outliner hierarchy
            const hierarchy = {};
            st.periods.forEach((p, idx) => {
                hierarchy[p.meta.periodCode] = {
                    label: p.meta.label,
                    layerIndex: idx,
                    visible: true,
                    frameCount: p.meta.frameCount,
                    firstEpoch: p.meta.firstEpoch,
                    lastEpoch: p.meta.lastEpoch,
                };
            });

            // Initialize texture with first frame
            if (st.periods.length > 0) {
                const nD = meta.numDepths;
                const firstData = st.periods[0].data;
                if (firstData && st.texture) {
                    st.texture.image.data.set(firstData.subarray(0, nD));
                    st.texture.needsUpdate = true;
                }
            }

            // Register dataset in ProjectManager
            const firstEpoch = st.periods[0]?.meta.firstEpoch || 0;
            const lastEpoch = st.periods[st.periods.length - 1]?.meta.lastEpoch || 0;
            const ds = new Dataset({
                name: meta.station.name,
                dataSpec: DataSpec.TS_WATER_COLUMN,
                dataSource: { type: 'ts-station', jsonFile, basePath: 'data/TS/converted/' },
                dataMetadata: {
                    group: meta.group || 'CIESM Tropical Signals',
                    subgroup: meta.subgroup || null,
                    country: meta.country || defaultCountry || 'Unknown',
                    ribbonStation: !!meta.ribbonStation,
                    description: `${meta.station.location}, ${meta.numDepths} depths, ${meta.temperature.unit}`,
                },
                visualization: { visible: false },
                tsMetadata: {
                    station: meta.station,
                    depths: meta.depths,
                    temperature: meta.temperature,
                    hierarchy,
                    periodCount: st.periods.length,
                    timeRange: { min: firstEpoch * 1000, max: lastEpoch * 1000 },
                },
            });
            projectManager.addDataset(ds);

            // Store in registry
            this._stations[ds.id] = st;

            // Make the first loaded station the default active one
            if (!this._activeId) {
                this.switchStation(ds.id);
                // Wire shared timeline adapter (once)
                if (app.timelineAnimator) {
                    app._tsTimelineAdapter = this.createTimelineAdapter();
                    app.timelineAnimator.registerRenderer(app._tsTimelineAdapter);
                }
            }

            // Position this station's mesh
            this._updateStationPosition(st);

            log.info(`TS ${meta.station.name}: ${st.periods.length} periods, ${meta.totalFrames} frames`);
            return ds.id;
        } catch (e) {
            log.warn(`TS load failed (${jsonFile}):`, e.message, e);
            return null;
        }
    }

    // ══════════════════════════════════════════════════════════════════════
    // AUTO-LOAD ALL STATIONS
    // ══════════════════════════════════════════════════════════════════════

    async autoLoad() {
        const app = this._app;
        app.loading.show('Loading Tropical Signals stations...');
        const stations = [
            ['la_spezia_wc.json', 'Italy'],
            ['cavo_greco_wc.json', 'Cyprus'],
            ['qawra_wc.json', 'Malta'],
            ['marsalforn_wc.json', 'Malta'],
            ['qbajjar_wc.json', 'Malta'],
            ['ayvalik_wc.json', 'Turkey'],
            ['bodrum_wc.json', 'Turkey'],
            ['gokceada_wc.json', 'Turkey'],
            ['keldag_wc.json', 'Turkey'],
            ['saros_wc.json', 'Turkey'],
            // Projection stations — coastal virtual sites sampled from CMEMS
            // reanalysis (now grouped under CIESM TS > Projections > country)
            ['medes_wc.json', 'Spain'],
            ['scandola_wc.json', 'France'],
            ['mljet_wc.json', 'Croatia'],
            ['columbretes_wc.json', 'Spain'],
            ['marseille_wc.json', 'France'],
            ['zakynthos_wc.json', 'Greece'],
            ['alexandria_wc.json', 'Egypt'],
            ['constanta_wc.json', 'Romania'],
            ['burgas_wc.json', 'Bulgaria'],
            ['sinop_wc.json', 'Turkey'],
            // Ribbon Projections — CMEMS monthly reanalysis sampled along
            // Mediterranean + Black Sea coastlines (75 waypoints). Subgroup
            // under CIESM Tropical Signals labelled "Projections".
            // Western Mediterranean
            ['gibraltar_wc.json', 'Spain'],
            ['malaga_wc.json', 'Spain'],
            ['almeria_wc.json', 'Spain'],
            ['cartagena_wc.json', 'Spain'],
            ['alicante_wc.json', 'Spain'],
            ['valencia_wc.json', 'Spain'],
            ['barcelona_wc.json', 'Spain'],
            ['roussillon_wc.json', 'France'],
            ['montpellier_wc.json', 'France'],
            ['toulon_wc.json', 'France'],
            ['nice_wc.json', 'France'],
            ['genova_wc.json', 'Italy'],
            ['livorno_wc.json', 'Italy'],
            ['civitavecchia_wc.json', 'Italy'],
            ['naples_wc.json', 'Italy'],
            // Sicily + Ionian
            ['calabria_wc.json', 'Italy'],
            ['palermo_wc.json', 'Italy'],
            ['messina_wc.json', 'Italy'],
            ['syracuse_wc.json', 'Italy'],
            ['malta_south_wc.json', 'Malta'],
            ['otranto_wc.json', 'Italy'],
            ['corfu_wc.json', 'Greece'],
            ['patras_wc.json', 'Greece'],
            ['kalamata_wc.json', 'Greece'],
            ['kithira_wc.json', 'Greece'],
            // Aegean
            ['crete_chania_wc.json', 'Greece'],
            ['crete_heraklion_wc.json', 'Greece'],
            ['santorini_wc.json', 'Greece'],
            ['mykonos_wc.json', 'Greece'],
            ['lesvos_wc.json', 'Greece'],
            ['limnos_wc.json', 'Greece'],
            ['dardanelles_wc.json', 'Turkey'],
            ['izmir_wc.json', 'Turkey'],
            ['marmaris_wc.json', 'Turkey'],
            ['antalya_wc.json', 'Turkey'],
            // Levantine
            ['cyprus_south_wc.json', 'Cyprus'],
            ['cyprus_east_wc.json', 'Cyprus'],
            ['beirut_wc.json', 'Lebanon'],
            ['haifa_wc.json', 'Israel'],
            ['tel_aviv_wc.json', 'Israel'],
            ['gaza_wc.json', 'Palestine'],
            ['port_said_wc.json', 'Egypt'],
            ['damietta_wc.json', 'Egypt'],
            ['alex_west_wc.json', 'Egypt'],
            ['marsa_matruh_wc.json', 'Egypt'],
            ['tobruk_wc.json', 'Libya'],
            ['benghazi_wc.json', 'Libya'],
            ['sirte_wc.json', 'Libya'],
            ['tripoli_wc.json', 'Libya'],
            ['gabes_wc.json', 'Tunisia'],
            ['sfax_wc.json', 'Tunisia'],
            ['tunis_wc.json', 'Tunisia'],
            ['bizerte_wc.json', 'Tunisia'],
            // N Africa back to Gibraltar
            ['annaba_wc.json', 'Algeria'],
            ['algiers_wc.json', 'Algeria'],
            ['oran_wc.json', 'Algeria'],
            ['al_hoceima_wc.json', 'Morocco'],
            // Adriatic
            ['bari_wc.json', 'Italy'],
            ['ancona_wc.json', 'Italy'],
            ['venice_wc.json', 'Italy'],
            ['split_wc.json', 'Croatia'],
            ['dubrovnik_wc.json', 'Croatia'],
            ['durres_wc.json', 'Albania'],
            // Black Sea
            ['bosphorus_wc.json', 'Turkey'],
            ['zonguldak_wc.json', 'Turkey'],
            ['samsun_wc.json', 'Turkey'],
            ['trabzon_wc.json', 'Turkey'],
            ['batumi_wc.json', 'Georgia'],
            ['sukhumi_wc.json', 'Georgia'],
            ['sochi_wc.json', 'Russia'],
            ['novorossiysk_wc.json', 'Russia'],
            ['kerch_wc.json', 'Russia'],
            ['yalta_wc.json', 'Ukraine'],
            ['sevastopol_wc.json', 'Ukraine'],
            ['odessa_wc.json', 'Ukraine'],
            ['mangalia_wc.json', 'Romania'],
            ['varna_wc.json', 'Bulgaria'],
            ['sozopol_wc.json', 'Bulgaria'],
        ];
        for (let i = 0; i < stations.length; i++) {
            app.loading.update(`Loading TS station ${i + 1}/${stations.length}...`);
            await this.loadStation(stations[i][0], stations[i][1]);
        }

        // Trigger MHW graph for the active station
        if (app.dataAnalysisPanel) app.dataAnalysisPanel.updateMHW();

        app._tsLoadComplete = true;
        app.loading.hide();
    }

    // ══════════════════════════════════════════════════════════════════════
    // ACTIVE PERIOD SWITCHING (called from Outliner click or timeline)
    // ══════════════════════════════════════════════════════════════════════

    setActivePeriod(datasetId, periodIdx) {
        // Switch station if needed
        if (datasetId && this._stations[datasetId] && datasetId !== this._activeId) {
            this.switchStation(datasetId);
        }
        if (periodIdx < 0 || periodIdx >= this._periods.length) return;
        this._activePeriodIdx = periodIdx;
        const st = this._stations[this._activeId];
        if (st) st.activePeriodIdx = periodIdx;
        this._app._tsData = this._periods[periodIdx].data;
        this.setPeriodFrame(periodIdx, 0);
        // Update timeline range to this period's dates
        const pm = this._periods[periodIdx].meta;
        if (this._app.timelinePanel) {
            this._app.timelinePanel.setTimeRange(
                { min: pm.firstEpoch * 1000, max: pm.lastEpoch * 1000 },
                { snapToHour: true }
            );
            this._app.timelinePanel.setTitle(`Timeline: TS \u2014 ${pm.label}`);
        }
        log.info(`TS active period: ${pm.label}`);
    }
}
