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
import { loadMEDSEAMetadata } from '../data/loaders/MEDSEALoader.js';
import { PrismDialog } from '../ui/components/PrismDialog.js';
import { createLogger } from '../utils/Logger.js';
import { DEPTH_VALUES_KM } from '../utils/CoordinateTransforms.js';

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
    // Geo-Tectonic (Mascle Mediterranean Map)
    // ================================================================

    async loadGeoTectonic() {
        const APP = this.APP;
        const BASE = 'data/Mascle/Sauvegarde SIG 20octobre2011/Bd_Geologique_2010/';
        const viewportManager = APP.viewportManager;
        const projectManager = APP.projectManager;
        log.info('Auto-loading Mascle geo-tectonic layers...');
        APP.loading.show('Loading Mascle Geo-Tectonic Map...');

        let loaded = 0;
        const allLayerNames = Object.values(MASCLE_LAYERS).flat();
        const total = allLayerNames.length;

        // One dataset and layer per shapefile; each is listed once drawn.
        for (const [category, names] of Object.entries(MASCLE_LAYERS)) {
            for (const name of names) {
                APP.loading.update(`Geo-tectonic: ${name} (${loaded + 1}/${total})`);
                const ds = new Dataset({
                    id: 'mascle-' + name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
                    name,
                    dataSpec: DataSpec.GEO_TECTONIC,
                    dataSource: { type: 'local', path: BASE + name + '.shp' },
                    dataMetadata: {
                        group: 'CIESM Geosciences',
                        subgroup: category,
                        geoTectonicLayer: name,
                        // Earthquake catalogues: magnitude colours, revealed over time
                        colorQuantified: category === 'Seismicity',
                    },
                    // Geology lies on the terrain, sea floor included; earthquakes at their depth
                    ...(category !== 'Seismicity' && { visualization: { placement: 'seabed' } }),
                });
                if (!(await APP.layers.create(ds).ready)) {
                    APP.layers.remove(ds.id);
                    log.warn(`Geo-tectonic layer "${name}" failed to load`);
                    continue;
                }
                projectManager.addDataset(ds);
                loaded++;
            }
        }

        log.info(`Geo-tectonic: loaded ${loaded}/${total} layers in ${Object.keys(MASCLE_LAYERS).length} categories`);

        APP.navigationHelpers?.navigateToGeoBounds(-6, 42, 28, 47);
        setTimeout(() => {
            const { scaleX, scaleZ } = viewportManager.getSubRectDims();
            APP.navigationHelpers?.frameCameraOnTarget(new THREE.Vector3(0, 0, 0), Math.max(scaleX, scaleZ) * 0.4);
        }, 300);

        // Mascle's terrain look on the bundled GEBCO, through its dataset
        const gebco = APP.projectManager.getDataset(APP.projectManager.gebcoDatasetId);
        if (gebco) {
            Object.assign(gebco.visualization, {
                shadingModel: 'blinn-phong',
                diffuseIntensity: 1.0,
                ambient: 0.0,
                specularIntensity: 0.66,
                glossiness: 0.19,
                fresnelBoost: 0.25,
            });
            APP.layers.get(gebco.id)?.applyVisualization();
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
            viewportManager.setViewportFromGeo(-6, 42, 28, 47);

            // The layer reads the binary world grid (values scaled 0..1)
            const volumeDataset = new Dataset({
                name: 'UU-P07 - Mantle Temperature Anomalies',
                dataSpec: DataSpec.VOLUMETRIC_3D,
                dataSource: {
                    type: 'file',
                    path: binPath,
                    format: 'binary',
                },
                dataMetadata: {
                    dimensions: { x: APP.WORLD_SIZE.x, y: APP.WORLD_SIZE.y, z: APP.WORLD_SIZE.z },
                    bounds: {
                        lon: [APP.DATA_EXTENTS.lonMin, APP.DATA_EXTENTS.lonMax],
                        lat: [APP.DATA_EXTENTS.latMin, APP.DATA_EXTENTS.latMax],
                        depth: [-5_000, -2_815_000],
                    },
                    // Depth of each texture slice, km
                    depthLevels: [...DEPTH_VALUES_KM],
                    valueRange: { min: -400, max: 400 },
                    unit: 'K',
                    description:
                        'Prof. Wim Spakman — Mantle temperature anomalies derived from P-wave seismic tomography model UU-P07 (Utrecht University). Temperature conversion provides more intuitive visualization of thermal structure than raw velocity perturbations.',
                    group: 'CIESM C1',
                },
                visualization: {
                    visible: true,
                    projection: APP.currentProjection || 'planar',
                    renderMode: 'iso',
                    thresholdMin: 0.0,
                    thresholdMax: 1.0,
                    opacity: 0.8,
                    lighting: 1.0,
                    raySteps: APP.volumeRenderer?.params?.steps ?? 300,
                },
            });

            if (APP.defaultVolumeGradient) {
                volumeDataset.setGradientStopsCss(APP.defaultVolumeGradient);
            }

            const layer = APP.layers.create(volumeDataset);
            if (!(await layer.ready)) {
                APP.layers.remove(volumeDataset.id);
                throw new Error(`${binPath} could not be loaded`);
            }
            const { x, y, z } = viewportManager.viewportSize;
            document.getElementById('data-value').textContent = `sat_world.bin (${x}x${y}x${z})`;

            projectManager.volumeDatasetId = volumeDataset.id;
            projectManager.addDataset(volumeDataset);
            projectManager.setProjectName('UU-P07 Sample');

            projectManager.setActiveDataset(volumeDataset.id);

            APP.clippingManager?.setPlanarClippingToViewport();

            log.info('Volume Dataset created:', volumeDataset.name, 'id:', volumeDataset.id);
            log.info('Test data loaded successfully');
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
                reason: 'Absent aligned seasonal baseline and local temperature series. Metadata subProduct incorrectly remains P1M-m (provenance inconsistency). Rendering cache uses normalized fill-to-0/valid-to-[.02,1]/flipsY — not a local observational series.',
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
            marineHeatwave: { applicable: false, reason: 'Salinity (so) — not a temperature variable' },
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
            marineHeatwave: { applicable: false, reason: 'Ocean currents (speed) — not a temperature variable' },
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

            const first = meta.frames[0].timeISO.slice(0, 10);
            const last = meta.frames[meta.frames.length - 1].timeISO.slice(0, 10);

            const ds = new Dataset({
                name: cfg.name,
                dataSpec: DataSpec.VOLUMETRIC_3D,
                dataSource: {
                    type: 'tiled-binary',
                    path: basePath,
                    format: 'medsea-converted',
                    metadata: cfg.jsonFile,
                },
                dataMetadata: {
                    dimensions: { x: nx, y: ny, z: nz },
                    bounds: {
                        lon: [gb.lonMin, gb.lonMax],
                        lat: [gb.latMin, gb.latMax],
                        depth: [100, -Math.round(gb.depthMax)],
                    },
                    ...(meta.depthLevels?.length > 1 && { depthLevels: meta.depthLevels }),
                    valueRange: meta.valueRange,
                    unit: meta.units || 'degC',
                    description: `CMEMS ${meta.product} ${meta.variableLong || meta.variable || ''} (${first} to ${last})`,
                    group: 'CIESM C2',
                    timeRange: { min: meta.frames[0].timeMs, max: meta.frames[meta.frames.length - 1].timeMs },
                    marineHeatwave: cfg.marineHeatwave || null,
                },
                visualization: {
                    visible: true,
                    projection: APP.currentProjection || 'planar',
                    renderMode: 'mip',
                    thresholdMin: 0.01,
                    thresholdMax: 1.0,
                    opacity: 0.8,
                },
            });

            if (!(await APP.layers.create(ds).ready)) {
                APP.layers.remove(ds.id);
                throw new Error(`${jsonPath}: frames could not be loaded`);
            }
            APP[key + 'DatasetId'] = ds.id;

            if (cfg.setViewport !== false) this._setMediterraneanViewport(gb);
            projectManager.addDataset(ds);
            projectManager.setActiveDataset(ds.id);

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
}
