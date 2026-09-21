/**
 * AutoLoaders.js — Dataset auto-load functions for IHO, GeoTectonic,
 * UU-P07 volume, and MEDSEA layers.
 *
 * Extracted from prism-app.html to reduce the god-module. All state
 * accessed through the constructor-injected APP reference.
 *
 * @license MIT
 */

import * as THREE from 'three';
import { Dataset, DataSpec } from '../project/Dataset.js';
import { VolumeRenderer } from '../rendering/renderers/VolumeRenderer.js';
import { loadS102 } from '../data/loaders/S102Loader.js';
import { loadS104 } from '../data/loaders/S104Loader.js';
import { loadMEDSEAMetadata, MEDSEAFrameCache } from '../data/loaders/MEDSEALoader.js';
import { PrismDialog } from '../ui/components/PrismDialog.js';
import { createLogger } from '../utils/Logger.js';

const log = createLogger('AutoLoaders');

/**
 * Layer categories for the Mascle geo-tectonic map.
 * Each entry: [filename (without extension), outliner sub-group].
 */
const MASCLE_LAYERS = {
    'Tectonic (Active)': [
        'TA_Failles_Normales',
        'TA_Failles_Inverses',
        'TA_Failles_Décrochantes',
        'TA_Chevauchements',
        'TA_Anticlinals',
        'TA_Synclinals',
    ],
    'Tectonic (Tertiary)': [
        'T_Failles_Normales',
        'T_Failles_Inverses',
        'T_Failles_Décrochantes',
        'T_Chevauchements',
        'T_Anticlinals',
        'T_Synclinals',
    ],
    'Tectonic (Sub-surface)': [
        'TS_Failles_Normales',
        'TS_Failles_Inverses',
        'TS_Failles_Décrochantes',
        'TS_Chevauchements',
        'TS_Anticlinals',
        'TS_Synclinals',
    ],
    'Geological Domains': ['Axe_accretion', 'Croute_Oceanique', 'Croute_Continentale_Amincie', 'Sel_Messinien'],
    Volcanism: [
        'mud_volcanoes',
        'Volcans_Arriere_Arc',
        'Volcans_d_Extension',
        'Diapirs_Saliferes',
        'Sorties_Fluides',
        'Brines',
    ],
    Geohazards: ['landslide_deposits', 'landslide_scart'],
    Seismicity: ['Seismes_M4_M8_1974_2011', 'Seismes_M5_M9_74_2011'],
    'Survey Data': ['Canyons_Chenaux', 'Sens_Mouvement', 'dsdpsites', 'odpsites'],
};

export class AutoLoaders {
    constructor(APP) {
        this.APP = APP;
    }

    // ================================================================
    // IHO S-100 (S-111 + S-102 + S-104)
    // ================================================================

    async loadIHO(ihoConfig) {
        const APP = this.APP;
        const BASE = ihoConfig?.basePath || 'data/IHO/converted/';
        const s111Files = ihoConfig?.s111 || [];
        const s104Files = ihoConfig?.s104 || [];
        const s102Name = ihoConfig?.s102 || 's102_bathy';
        const s111Renderer = APP.s111Renderer;
        const ihoMgr = APP.ihoSurfaceManager;
        log.info(`Auto-loading IHO S-100: ${s111Files.length} S-111, 1 S-102, ${s104Files.length} S-104`);
        APP.loading.show('Loading IHO S-100 datasets...');

        // S-111 Surface Currents (load in parallel batches of 10)
        try {
            s111Renderer.clearLayers();
            APP.loading.update('Loading S-111 surface currents...');
            const BATCH = 10;
            for (let i = 0; i < s111Files.length; i += BATCH) {
                const batch = s111Files.slice(i, i + BATCH);
                const results = await Promise.all(
                    batch.map(async (f) => {
                        const [meta, buf] = await Promise.all([
                            fetch(BASE + f + '.json').then((r) => r.json()),
                            fetch(BASE + f + '.bin').then((r) => r.arrayBuffer()),
                        ]);
                        const f32 = new Float32Array(buf);
                        const frameSize = meta.grid.nLon * meta.grid.nLat;
                        const steps = meta.time.steps;
                        return {
                            meta,
                            speed: f32.subarray(0, steps * frameSize),
                            direction: f32.subarray(steps * frameSize),
                            name: f,
                        };
                    })
                );
                for (const r of results) s111Renderer.visualize(r.meta, r.speed, r.direction, r.name);
            }
            s111Renderer.finalizeImport(
                s111Renderer.layers.map((l) => ({
                    meta: l.meta,
                    speed: null,
                    direction: null,
                    candidate: { name: l.candidateName },
                }))
            );
            APP.navigationHelpers?.updateGoToBar();
            log.info(`S-111 auto-loaded: ${s111Renderer.layers.length} layers`);
        } catch (e) {
            log.warn('S-111 autoload failed:', e.message, e);
        }

        // S-102 Bathymetry
        try {
            APP.loading.update('Loading S-102 bathymetry...');
            const s102 = await loadS102({ jsonUrl: BASE + s102Name + '.json' });
            ihoMgr.visualizeS102(s102.meta, s102.data);
            ihoMgr.finalizeS102Import(s102.meta);
            log.info('S-102 auto-loaded');
        } catch (e) {
            log.warn('S-102 autoload failed:', e.message, e);
        }

        // S-104 Water Level
        try {
            APP.loading.update('Loading S-104 water level...');
            ihoMgr.clearS104Layers();
            for (const f of s104Files) {
                const result = await loadS104({ jsonUrl: BASE + f + '.json' });
                ihoMgr.visualizeS104(result.meta, result.data, f);
            }
            ihoMgr.finalizeS104Import();
            log.info(`S-104 auto-loaded: ${ihoMgr.s104Layers.length} layers`);
        } catch (e) {
            log.warn('S-104 autoload failed:', e.message, e);
        }

        APP.loading.hide();
    }

    // ================================================================
    // Geo-Tectonic (Mascle Mediterranean Map)
    // ================================================================

    async loadGeoTectonic() {
        const APP = this.APP;
        const BASE = 'data/Mascle/Sauvegarde SIG 20octobre2011/Bd_Geologique_2010/';
        const geoTectonicRenderer = APP.geoTectonicRenderer;
        const viewportManager = APP.viewportManager;
        const projectManager = APP.projectManager;
        log.info('Auto-loading Mascle geo-tectonic layers...');
        APP.loading.show('Loading Mascle Geo-Tectonic Map...');

        geoTectonicRenderer.addToScene(APP.scene);
        geoTectonicRenderer.setProjection(APP.currentProjection || 'planar');

        if (viewportManager) {
            const { scaleX, scaleZ, lonRange, latRange } = viewportManager.getSubRectDims();
            const center = viewportManager.getStableGeoCenter();
            geoTectonicRenderer.setViewport(
                center.lon - lonRange / 2,
                center.lon + lonRange / 2,
                center.lat - latRange / 2,
                center.lat + latRange / 2,
                new THREE.Vector3(scaleX, 1, scaleZ)
            );
        }

        APP._geoTectonicLayerMap = {};
        let loaded = 0;
        const allLayerNames = Object.values(MASCLE_LAYERS).flat();
        const total = allLayerNames.length;

        for (const [category, names] of Object.entries(MASCLE_LAYERS)) {
            for (const name of names) {
                try {
                    APP.loading.update(`Geo-tectonic: ${name} (${loaded + 1}/${total})`);
                    const layer = await geoTectonicRenderer.loadLayer(name, {
                        shp: BASE + name + '.shp',
                        dbf: BASE + name + '.dbf',
                        prj: BASE + name + '.prj',
                    });

                    const dsId = 'mascle-' + name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
                    const dsMeta = {
                        group: 'CIESM Geosciences',
                        subgroup: category,
                        description: `${layer.data.features.length} features — ${layer.data.geomType}`,
                        bounds: layer.data.bbox,
                        layerColor: '#' + (layer.style.color || 0x888888).toString(16).padStart(6, '0'),
                    };
                    if (layer.style.seismicity) dsMeta.colorQuantified = true;
                    const ds = new Dataset({
                        id: dsId,
                        name: layer.style.label || name,
                        dataSpec: DataSpec.GEO_TECTONIC,
                        dataSource: { type: 'local', path: BASE + name + '.shp' },
                        dataMetadata: dsMeta,
                    });
                    projectManager.addDataset(ds);
                    APP._geoTectonicLayerMap[dsId] = name;
                    loaded++;
                } catch (e) {
                    log.warn(`Geo-tectonic layer "${name}" failed:`, e.message);
                }
            }
        }

        log.info(`Geo-tectonic: loaded ${loaded}/${total} layers in ${Object.keys(MASCLE_LAYERS).length} categories`);
        geoTectonicRenderer.drapeOnDEM();

        APP.navigationHelpers?.navigateToGeoBounds(-6, 42, 28, 47);
        setTimeout(() => {
            const { scaleX, scaleZ } = viewportManager.getSubRectDims();
            APP.navigationHelpers?.frameCameraOnTarget(new THREE.Vector3(0, 0, 0), Math.max(scaleX, scaleZ) * 0.4);
        }, 300);

        if (APP.demRendererGEBCO) {
            APP.demRendererGEBCO.setShadingModel('blinn-phong');
            APP.demRendererGEBCO.setDiffuseIntensity(1.0);
            APP.demRendererGEBCO.setAmbient(0.0);
            APP.demRendererGEBCO.setSpecularIntensity(0.66);
            APP.demRendererGEBCO.setGlossiness(0.19);
            APP.demRendererGEBCO.setFresnelBoost(0.25);
        }

        APP.setSurfaceExaggeration(103);
        APP.setDepthExaggeration(250);

        APP.loading.hide();
    }

    // ================================================================
    // UU-P07 Volume (sat_world.bin)
    // ================================================================

    async loadTestData(volumePath) {
        const APP = this.APP;
        const viewportManager = APP.viewportManager;
        const projectManager = APP.projectManager;
        const binPath = volumePath || 'data/sat_world.bin';
        log.info('Auto-loading test data:', binPath);
        document.getElementById('data-value').textContent = 'Loading...';
        APP.loading.show('Loading volume data...');

        try {
            const response = await fetch(binPath);
            if (!response.ok) {
                throw new Error(`HTTP ${response.status}: ${response.statusText}`);
            }

            const arrayBuffer = await response.arrayBuffer();
            log.info('Binary loaded, bytes:', arrayBuffer.byteLength);

            const headerView = new DataView(arrayBuffer);
            const dataCount = headerView.getUint32(0, true);
            log.info('Binary header - data count:', dataCount);

            const data = new Float32Array(arrayBuffer, 4);
            log.info('Data array created, length:', data.length);

            let min = Infinity,
                max = -Infinity,
                sum = 0;
            for (let i = 0; i < data.length; i++) {
                if (data[i] < min) min = data[i];
                if (data[i] > max) max = data[i];
                sum += data[i];
            }
            log.info('Data stats:', { min, max, mean: sum / data.length });

            const range = max - min;
            const normalizedData = new Float32Array(data.length);
            if (range > 0.001) {
                for (let i = 0; i < data.length; i++) {
                    normalizedData[i] = (data[i] - min) / range;
                }
                log.info('Data re-normalized from', { originalMin: min, originalMax: max }, 'to 0-1 range');
            } else {
                normalizedData.set(data);
                log.warn('Data has near-zero range, using as-is');
            }

            viewportManager.worldData = normalizedData;
            log.info('World data stored on ViewportManager');

            viewportManager.setViewportFromGeo(-6, 42, 28, 47);

            const viewportData = viewportManager.extractViewportData();
            const dims = {
                x: viewportManager.viewportSize.x,
                y: viewportManager.viewportSize.y,
                z: viewportManager.viewportSize.z,
            };
            log.info('Viewport dimensions:', dims);

            const planarTex = VolumeRenderer._create3DTexture(viewportData, dims.x, dims.y, dims.z);
            log.info('Planar texture created:', {
                format: planarTex.format,
                type: planarTex.type,
                width: planarTex.image.width,
                height: planarTex.image.height,
                depth: planarTex.image.depth,
            });

            const sphericalTex = VolumeRenderer._create3DTexture(
                viewportManager.worldData,
                APP.WORLD_SIZE.x,
                APP.WORLD_SIZE.y,
                APP.WORLD_SIZE.z
            );
            log.info('Spherical texture created (full world):', {
                width: APP.WORLD_SIZE.x,
                height: APP.WORLD_SIZE.y,
                depth: APP.WORLD_SIZE.z,
            });

            if (APP.volumeRenderer?.root) APP.volumeRenderer.root.visible = true;

            document.getElementById('data-value').textContent = `sat_world.bin (${dims.x}x${dims.y}x${dims.z})`;

            const UUP07_DEPTH_LEVELS_KM = [
                5, 15, 27.5, 52.5, 90, 135, 185, 235, 285, 335, 385, 440, 500, 562.5, 627.5, 710, 810, 920, 1040, 1175,
                1325, 1500, 1700, 1900, 2100, 2300, 2480, 2650, 2815.5,
            ];

            const volumeDataset = new Dataset({
                name: 'UU-P07 - Mantle Temperature Anomalies',
                dataSpec: DataSpec.VOLUMETRIC_3D,
                dataSource: {
                    type: 'file',
                    path: 'data/sat_world.bin',
                    format: 'binary',
                },
                dataMetadata: {
                    dimensions: { x: APP.WORLD_SIZE.x, y: APP.WORLD_SIZE.y, z: APP.WORLD_SIZE.z },
                    bounds: {
                        lon: [APP.DATA_EXTENTS.lonMin, APP.DATA_EXTENTS.lonMax],
                        lat: [APP.DATA_EXTENTS.latMin, APP.DATA_EXTENTS.latMax],
                        depth: [-5_000, -2_815_000],
                    },
                    valueRange: { min: -400, max: 400 },
                    unit: 'K',
                    description:
                        'Prof. Wim Spakman — Mantle temperature anomalies derived from P-wave seismic tomography model UU-P07 (Utrecht University). Temperature conversion provides more intuitive visualization of thermal structure than raw velocity perturbations.',
                    group: 'CIESM C1',
                },
                visualization: {
                    visible: true,
                    projection: APP.volumeRenderer?.projection || 'planar',
                    renderMode: APP.volumeRenderer?.currentMode || 'iso',
                    thresholdMin: APP.volumeRenderer?.params?.rangeMin ?? 0.0,
                    thresholdMax: APP.volumeRenderer?.params?.rangeMax ?? 1.0,
                    opacity: APP.volumeRenderer?.materialPlanar?.uniforms?.opacity?.value ?? 0.8,
                    lighting: APP.volumeRenderer?.params?.lightingIntensity ?? 1.0,
                    raySteps: APP.volumeRenderer?.params?.steps ?? 300,
                },
            });

            volumeDataset.setVolumeData(viewportManager.worldData, planarTex);
            volumeDataset.setSphericalVolumeTexture(sphericalTex);

            if (APP.defaultVolumeGradient) {
                volumeDataset.setGradientStopsCss(APP.defaultVolumeGradient);
            }

            volumeDataset._depthLevels = UUP07_DEPTH_LEVELS_KM;
            volumeDataset._viewportGeo = { lon: [29, 37], lat: [32, 37] };

            projectManager.volumeDatasetId = volumeDataset.id;
            projectManager.addDataset(volumeDataset);
            projectManager.setProjectName('UU-P07 Sample');

            projectManager.setActiveDataset(volumeDataset.id);

            APP.clippingManager?.setPlanarClippingToViewport();

            log.info('Volume Dataset created:', volumeDataset.name, 'id:', volumeDataset.id);
            log.info('Test data loaded successfully');

            APP.updateDEMTrackingPosition?.();
            if (APP._createDepthRuler) APP._createDepthRuler();
        } catch (error) {
            log.error('Failed to load test data:', error);
            document.getElementById('data-value').textContent = 'Error: ' + error.message;
            PrismDialog.show({
                title: 'Failed to Load Data',
                message: error.message,
                buttons: [{ label: 'OK', value: null, primary: true }],
            });
        } finally {
            APP.loading.hide();
        }
    }

    // ================================================================
    // MEDSEA (CMEMS Mediterranean Sea 3D temperature)
    // ================================================================

    async loadMEDSEA() {
        await this._loadMEDSEALayer({
            basePath: 'data/MEDSEA/converted',
            jsonFile: 'medsea_temperature.json',
            name: 'MEDSEA Monthly Temperature',
            stateKey: '_medsea',
            setViewport: true,
            marineHeatwave: {
                applicable: true,
                eligible: true,
                ready: false,
                variable: 'thetao',
                units: 'degC',
                source: 'MEDSEA_MULTIYEAR_PHY_006_004',
                temporalResolution: 'P1M-m',
                reason: 'Monthly temporal resolution: daily persistence (>=5 consecutive days) cannot be inferred from monthly means. Seasonal climatological baseline absent.',
            },
        });
    }

    async loadMEDSEADaily() {
        await this._loadMEDSEALayer({
            basePath: 'data/MEDSEA/converted_daily',
            jsonFile: 'medsea_temperature.json',
            name: 'MEDSEA Daily Temperature (2024-2025)',
            stateKey: '_medseaDaily',
            setViewport: !this.APP._medseaDatasetId,
            marineHeatwave: {
                applicable: true,
                eligible: true,
                ready: false,
                variable: 'thetao',
                units: 'degC',
                source: 'MEDSEA_MULTIYEAR_PHY_006_004',
                temporalResolution: 'P1D-m',
                reason: 'Absent aligned seasonal baseline and local temperature series. Metadata subProduct incorrectly remains P1M-m (provenance inconsistency). Rendering cache uses normalized fill-to-0/valid-to-[.02,1]/flipsY â€” not a local observational series.',
            },
        });
    }

    async loadMEDSEADailySalinity() {
        await this._loadMEDSEALayer({
            basePath: 'data/MEDSEA/converted_daily_sal',
            jsonFile: 'medsea_so.json',
            name: 'MEDSEA Daily Salinity (2024-2025)',
            stateKey: '_medseaDailySal',
            setViewport: !this.APP._medseaDatasetId && !this.APP._medseaDailyDatasetId,
            marineHeatwave: { applicable: false, reason: 'Salinity (so) â€” not a temperature variable' },
        });
    }

    async loadMEDSEADailyCurrents() {
        await this._loadMEDSEALayer({
            basePath: 'data/MEDSEA/converted_daily_cur',
            jsonFile: 'medsea_speed.json',
            name: 'MEDSEA Daily Currents (2024-2025)',
            stateKey: '_medseaDailyCur',
            setViewport:
                !this.APP._medseaDatasetId && !this.APP._medseaDailyDatasetId && !this.APP._medseaDailySalDatasetId,
            marineHeatwave: { applicable: false, reason: 'Ocean currents (speed) â€” not a temperature variable' },
        });
    }

    async _loadMEDSEALayer(cfg) {
        const APP = this.APP;
        const viewportManager = APP.viewportManager;
        const projectManager = APP.projectManager;
        const basePath = cfg.basePath;
        const jsonPath = basePath + '/' + cfg.jsonFile;
        const key = cfg.stateKey;

        try {
            const meta = await loadMEDSEAMetadata(jsonPath);
            log.info(`${cfg.name} metadata:`, meta.totalFrames, 'frames,', meta.grid);

            const { nx, ny, nz } = meta.grid;
            const gb = meta.geoBounds;

            const cache = new MEDSEAFrameCache(basePath, meta);
            const firstFrame = await cache.ensureFrame(0);

            const planarTex = VolumeRenderer._create3DTexture(firstFrame, nx, ny, nz);
            if (APP.volumeRenderer?.root) APP.volumeRenderer.root.visible = true;

            const first = meta.frames[0].timeISO.slice(0, 10);
            const last = meta.frames[meta.frames.length - 1].timeISO.slice(0, 10);

            const ds = new Dataset({
                name: cfg.name,
                dataSpec: DataSpec.VOLUMETRIC_3D,
                dataSource: { type: 'tiled-binary', path: basePath, format: 'medsea-converted' },
                dataMetadata: {
                    dimensions: { x: nx, y: ny, z: nz },
                    bounds: {
                        lon: [gb.lonMin, gb.lonMax],
                        lat: [gb.latMin, gb.latMax],
                        depth: [100, -Math.round(gb.depthMax)],
                    },
                    valueRange: meta.valueRange,
                    unit: meta.units || 'degC',
                    description: `CMEMS ${meta.product} ${meta.variableLong || meta.variable || ''} (${first} to ${last})`,
                    group: 'CIESM C2',
                    supportsTimeline: true,
                    marineHeatwave: cfg.marineHeatwave || null,
                },
                visualization: {
                    visible: true,
                    projection: APP.volumeRenderer?.projection || 'planar',
                    renderMode: 'mip',
                    thresholdMin: 0.01,
                    thresholdMax: 1.0,
                    opacity: 0.8,
                },
            });

            ds.setVolumeData(firstFrame, planarTex);
            if (meta.depthLevels?.length > 1) ds._depthLevels = meta.depthLevels;

            APP[key + 'Cache'] = cache;
            APP[key + 'Meta'] = meta;
            APP[key + 'DatasetId'] = ds.id;
            APP[key + 'Texture'] = planarTex;

            this._setupMEDSEATimeline(ds, meta, cache, planarTex);

            ds._viewportGeo = { lon: [gb.lonMin, gb.lonMax], lat: [gb.latMin, gb.latMax] };
            if (cfg.setViewport !== false) this._setMediterraneanViewport(gb);
            projectManager.addDataset(ds);
            projectManager.setActiveDataset(ds.id);
            if (cfg.setViewport !== false) APP.updateDEMTrackingPosition?.();

            cache.prefetch(0, 3);
            log.info(`${cfg.name} loaded:`, ds.id);
        } catch (err) {
            log.error(`${cfg.name} load failed:`, err);
            PrismDialog.show({
                title: `${cfg.name} Load Failed`,
                message: err.message || String(err),
                buttons: [{ label: 'OK', value: null, primary: true }],
            });
        }
    }

    _setMediterraneanViewport(gb) {
        const APP = this.APP;
        const de = APP.DATA_EXTENTS;
        const W = APP.WORLD_SIZE.x;
        const H = APP.WORLD_SIZE.y;
        const lonRange = de.lonMax - de.lonMin || 1;
        const latRange = de.latMax - de.latMin || 1;

        const xMin = Math.max(0, Math.floor(((gb.lonMin - de.lonMin) / lonRange) * W));
        const xMax = Math.min(W, Math.ceil(((gb.lonMax - de.lonMin) / lonRange) * W));
        const yMin = Math.max(0, Math.floor(((de.latMax - gb.latMax) / latRange) * H));
        const yMax = Math.min(H, Math.ceil(((de.latMax - gb.latMin) / latRange) * H));

        const vm = APP.viewportManager;
        vm.fractionalOffsetX = 0;
        vm.fractionalOffsetY = 0;
        vm._zoomCenter = null;
        vm.sourceRegion.offsetX = xMin;
        vm.sourceRegion.offsetY = yMin;
        vm.sourceRegion.offsetZ = 0;
        vm.sourceRegion.sizeX = xMax - xMin;
        vm.sourceRegion.sizeY = yMax - yMin;
        vm.sourceRegion.sizeZ = APP.WORLD_SIZE.z;
        vm.viewportSize.x = xMax - xMin;
        vm.viewportSize.y = yMax - yMin;
        vm.viewportSize.z = APP.WORLD_SIZE.z;

        log.info('Mediterranean viewport set:', {
            lon: [gb.lonMin, gb.lonMax],
            lat: [gb.latMin, gb.latMax],
            pixels: [xMax - xMin, yMax - yMin],
        });
    }

    _setupMEDSEATimeline(dataset, meta, cache, texture) {
        const tMin = meta.frames[0].timeMs;
        const tMax = meta.frames[meta.frames.length - 1].timeMs;
        const total = meta.totalFrames;
        const tex = texture;
        let _lastIdx = 0;

        const adapter = {
            setProgress(progress) {
                if (!tex) return;
                let idx = Math.floor(progress * total);
                if (idx < 0) idx = 0;
                else if (idx >= total) idx = total - 1;
                if (idx === _lastIdx && cache.has(idx)) return;
                _lastIdx = idx;

                const frame = cache.getFrame(idx);
                if (frame) {
                    tex.image.data.set(frame);
                    tex.needsUpdate = true;
                } else {
                    cache.ensureFrame(idx).then((f) => {
                        if (_lastIdx === idx) {
                            tex.image.data.set(f);
                            tex.needsUpdate = true;
                        }
                    });
                }
                cache.prefetch(idx, 2);
            },
        };

        const frameSummary = meta.frames.map((f) => ({ timeMs: f.timeMs }));
        dataset.setStreamedFrames(frameSummary, { min: tMin, max: tMax }, adapter);
    }
}
