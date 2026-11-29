/**
 * A spin-off gets the new page (src/ui/generators/spinoff.html): made by
 * Create Spin-off from the app's project and served from memory where it is
 * published (never written), it boots its manifest through the shared start-up
 * (src/app/SpinoffPage.js): the datasets and their layers, the selection, its
 * menus, the Outliner, the loading message gone, the status bar's FPS and
 * mode, the pan buttons, no errors; the tracks drawn as in the app, with
 * their timeline, Raw Data and tooltip; the author's clipping box and a DEM's
 * own box; volumes drawn as in the app (a stream read again from its
 * service), their timelines, Raw Data, the voxel tooltip without Data
 * Analysis, the author's threshold choices, no stream query items without the
 * Remote Data panel; vector fields drawn as in the app (IHO S-111 files with
 * the author's period eyes and display, the MEDSEA currents' smoke, a stream
 * read again), their timeline rows, Raw Data and arrow tooltip; 2-D fields
 * drawn as in the app (IHO S-102/S-104 files with the author's period eyes, a
 * surface stream and a WCS coverage read again), the selected field's
 * timeline, its period folders, the globe; Tropical Signals stations drawn as
 * in the app (the author's eyes, interpolation and opacity), their controls,
 * timelines and period entries, the Outliner's country folders, the Data
 * Analysis probe, none on the globe; vector features, WMS and SOS drawn as in
 * the app (Prof. Mascle's layers, a WFS feature type, an earthquake catalogue,
 * a WMS draped on GEBCO and one on its own plane, SOS stations, each service
 * asked again), the catalogue's timeline and Shockwaves as the author set
 * them, Raw Data rows, the station and quake tooltips; the catalogue saved to
 * the author's disk left out, and the draped WMS when GEBCO is.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { filterKnownErrors } from '../helpers/known-errors.mjs';
import { OGC, OGC_DATASETS, routeOgc } from '../helpers/ogc-fixtures.mjs';
import { RELEASE, routeRelease } from '../helpers/release.mjs';

test.setTimeout(180000);

const PUBLISHED = 'programs/HMS/__thin-coast-dem.html';
const TRACKS_PUBLISHED = 'programs/HMS/Yelkouan_Shearwater/__thin-tracks.html';
const CLIP_PUBLISHED = 'programs/HMS/__thin-clip.html';

/** The app boots coastlines, GEBCO and Yelkouan over the Mediterranean, Yelkouan selected */
const TRACKS_BOOT = {
    format: 'prism-boot/v1',
    modes: {
        minimal: {
            label: 'Tracks spin-off',
            bundles: ['coastlines', 'gebco', 'yelkouan'],
            view: { viewport: { lonMin: 0, lonMax: 40, latMin: 28, latMax: 48 } },
            select: 'yelkouan',
        },
    },
};

/** The app boots coastlines and both DEMs over the Mediterranean, GEBCO selected */
const CLIP_BOOT = {
    format: 'prism-boot/v1',
    modes: {
        minimal: {
            label: 'Clipping spin-off',
            bundles: ['coastlines', 'gebco', 'vgg'],
            view: { viewport: { lonMin: 0, lonMax: 40, latMin: 28, latMax: 48 } },
            select: 'gebco',
        },
    },
};
// The author's shared clipping box and GEBCO's own (degrees)
const CLIP_BOX = { west: 10, east: 30, south: 34, north: 44 };
const GEBCO_BOX = { west: 12, east: 20, south: 36, north: 42 };

const VOLUMES_PUBLISHED = 'programs/HMS/__thin-volumes.html';
const THRESHOLDS_PUBLISHED = 'programs/HMS/__thin-thresholds.html';

/** The app boots coastlines, GEBCO, UU-P07 and the MEDSEA monthly series over the Mediterranean, UU-P07 selected */
const VOLUMES_BOOT = {
    format: 'prism-boot/v1',
    modes: {
        minimal: {
            label: 'Volumes spin-off',
            bundles: ['coastlines', 'gebco', 'uup07', 'medsea'],
            view: { viewport: { lonMin: -10, lonMax: 40, latMin: 28, latMax: 50 } },
            select: 'uup07',
        },
    },
};
// A test ERDDAP server: one variable over two days, 3 depths × 3 latitudes × 4 longitudes
const ERDDAP = 'http://erddap.test/erddap';
const DAYS = ['2025-01-01', '2025-01-02'];
const DEPTHS = [0, 10, 20];
const LATS = [44, 45, 46]; // stored south first
const LONS = [2, 3, 4, 5];
const STREAM = 'Test volume — Temperature';

/** Frame k as the server's griddap JSON table */
function griddap(k) {
    const rows = [];
    for (const [z, depth] of DEPTHS.entries())
        for (const [y, lat] of LATS.entries())
            for (const [x, lon] of LONS.entries())
                rows.push([`${DAYS[k]}T00:00:00Z`, depth, lat, lon, 10 + 4 * k + 2 * z + y + x / 4]);
    return { table: { columnNames: ['time', 'depth', 'latitude', 'longitude', 'thetao'], rows } };
}

/** The Remote Data panel as its cascade leaves it for the test variable over two days; stream it. */
async function streamVolume(page) {
    await page.evaluate(
        async ({ server, days, depths }) => {
            const { ERDDAPAdapter } = await import('./src/data/adapters/ERDDAPAdapter.js');
            const panel = APP.remoteDataPanel;
            panel._adapter = new ERDDAPAdapter();
            panel._selectedServer = server;
            panel._selectedDataset = { id: 'VOL', title: 'Test volume' };
            panel._selectedParameter = { id: 'thetao', longName: 'Temperature', units: 'degC' };
            panel._extents = {
                lat: { min: 44, max: 46 },
                lon: { min: 2, max: 5 },
                depth: { min: 0, max: 20 },
                time: { min: `${days[0]}T00:00:00Z`, max: `${days[1]}T00:00:00Z` },
            };
            panel._extentValues = { lat: { min: 44, max: 46 }, lon: { min: 2, max: 5 }, depth: { min: 0, max: 20 } };
            panel._strides = { lat: 1, lon: 1, depth: 1 };
            panel._canonicalInfo = {
                axes: { lat: { ascending: true }, lon: { ascending: true }, depth: { ascending: true, units: 'm' } },
            };
            panel._validateTimeRangeForStream = () => ({ ok: true });
            panel._resolveActualRange = () => ({ min: 10, max: 22 });
            panel._getDepthCoord = async () => depths;
            panel._resolveTimeFrameList = async () =>
                days.map((d) => ({ iso: `${d}T00:00:00Z`, ms: Date.parse(`${d}T00:00:00Z`) }));
            await panel._streamVolumeDataset();
        },
        { server: ERDDAP, days: DAYS, depths: DEPTHS }
    );
}

/** Each volume as drawn: frames, the texture's box, the plane's placement */
function readVolumes(page) {
    return page.evaluate(async () => {
        const out = {};
        const round = (v) => v.toArray().map((x) => +x.toFixed(6));
        for (const ds of projectManager.getAllDatasets()) {
            if (ds.dataSpec !== 'volume') continue;
            const layer = APP.layers.get(ds.id);
            await layer?.ready;
            const mesh = layer?.slot.meshPlanar;
            out[ds.name] = {
                frames: layer?.frameCount,
                box: layer?.textureBox,
                position: mesh && round(mesh.position),
                scale: mesh && round(mesh.scale),
            };
        }
        return out;
    });
}

const CURRENTS_PUBLISHED = 'programs/HMS/__thin-currents.html';

/** The app boots coastlines, GEBCO, the IHO files and the MEDSEA currents of early 2025, GEBCO selected */
const CURRENTS_BOOT = {
    format: 'prism-boot/v1',
    modes: {
        minimal: {
            label: 'Currents spin-off',
            bundles: ['coastlines', 'gebco', 'iho', 'medseaCurrents3mo'],
            view: { viewport: { lonMin: -10, lonMax: 40, latMin: 28, latMax: 52 } },
            select: 'gebco',
        },
    },
};
// The test ERDDAP server's currents over two hours, 3 latitudes × 3 longitudes
const HOURS = ['2025-02-01T00:00:00Z', '2025-02-01T01:00:00Z'];
const CURRENT_LATS = [36, 35, 34]; // stored north first
const CURRENT_LONS = [32, 34, 36];
const S111 = 'S-111 Surface Currents';
const MEDSEA_CURRENTS = 'MEDSEA Currents Jan-Mar 2025';
const CURRENTS_STREAM = 'Ocean currents — Currents (34.0N-36.0N_32.0E-36.0E)';
const FIELDS = [S111, MEDSEA_CURRENTS, CURRENTS_STREAM];

/** Hour k as the server's griddap JSON table: an eastward current of (k + 1) / 10 m/s everywhere */
function currentsGriddap(k) {
    const rows = [];
    for (const lat of CURRENT_LATS) for (const lon of CURRENT_LONS) rows.push([HOURS[k], lat, lon, (k + 1) / 10, 0]);
    return { table: { columnNames: ['time', 'latitude', 'longitude', 'water_u', 'water_v'], rows } };
}

/** The Remote Data panel as its cascade leaves it for the test currents over two hours; stream them. */
async function streamCurrents(page) {
    await page.evaluate(
        async ({ server, hours }) => {
            const { ERDDAPAdapter } = await import('./src/data/adapters/ERDDAPAdapter.js');
            const panel = APP.remoteDataPanel;
            panel._adapter = new ERDDAPAdapter();
            panel._selectedServer = server;
            panel._selectedDataset = { id: 'NCOM', title: 'Ocean currents' };
            panel._currentsPair = {
                u: { id: 'water_u', name: 'water_u', units: 'm/s' },
                v: { id: 'water_v', name: 'water_v', units: 'm/s' },
            };
            panel._selectedParameter = panel._buildCurrentsPseudoParam();
            panel._extents = { lat: { min: 34, max: 36 }, lon: { min: 32, max: 36 }, time: {} };
            panel._extentValues = { lat: { min: 34, max: 36 }, lon: { min: 32, max: 36 } };
            panel._strides = { lat: 1, lon: 1, depth: 1 };
            panel._canonicalInfo = { axes: { lat: { ascending: false }, lon: { ascending: true } } };
            panel._validateTimeRangeForStream = () => ({ ok: true });
            panel._resolveTimeFrameList = async () => hours.map((iso) => ({ iso, ms: Date.parse(iso) }));
            await panel._streamCurrentsDataset();
        },
        { server: ERDDAP, hours: HOURS }
    );
}

/**
 * Each named vector field as drawn at timeline position `progress` (the
 * selected field's range): its grids, those shown (by file order) and their
 * step, its period folders with their eyes, unit, time, display, ramp,
 * opacity and frame.
 */
function readFields(page, names, progress) {
    return page.evaluate(
        async ({ names, progress }) => {
            APP.timelineAnimator.setProgress(progress);
            const out = {};
            for (const name of names) {
                const ds = projectManager.getAllDatasets().find((d) => d.name === name);
                const layer = APP.layers.get(ds?.id);
                if (!(await layer?.ready)) {
                    out[name] = null;
                    continue;
                }
                const grids = layer.renderer.layers;
                const view = layer._view ?? layer.host.view();
                out[name] = {
                    visible: ds.visualization.visible,
                    grids: grids.map((g) => g.steps),
                    shown: grids.flatMap((g, i) => (g._userVisible ? [[i, g.currentStep]] : [])),
                    periods: Object.values(ds.s111Metadata.hierarchy)
                        .flatMap((t) => Object.values(t.periods))
                        .map((p) => [p.label, p.layers.map((l) => l.visible !== false)]),
                    unit: ds.dataMetadata.unit,
                    timeRange: ds.s111Metadata.timeRange,
                    display: layer.display,
                    ramp: layer.gradient && [layer.gradient.settings.normMax, layer.gradient.gradientStops.length],
                    opacity: grids[0].mesh.material.uniforms.uOpacity.value,
                    view: ['lonMin', 'lonMax', 'latMin', 'latMax', 'scaleX', 'scaleZ'].map((k) => +view[k].toFixed(9)),
                };
            }
            return out;
        },
        { names, progress }
    );
}

const SURFACES_PUBLISHED = 'programs/HMS/__thin-fields.html';

/** The app boots coastlines, GEBCO and the IHO files over Brittany, GEBCO selected */
const SURFACES_BOOT = {
    format: 'prism-boot/v1',
    modes: {
        minimal: {
            label: '2-D fields spin-off',
            bundles: ['coastlines', 'gebco', 'iho'],
            view: { viewport: { lonMin: -6, lonMax: 0, latMin: 46.5, latMax: 50.5 } },
            select: 'gebco',
        },
    },
};
// The test ERDDAP server's sea level over two days, 3 latitudes × 4 longitudes
const SURFACE_LATS = [49.5, 49, 48.5]; // stored north first
const SURFACE_LONS = [-3, -2.5, -2, -1.5];
const S102 = 'S-102 Bathymetry';
const S104 = 'S-104 Water Level';
const SURFACE = 'Sea level anomaly';
const COVERAGE = 'Test coverage';
const SURFACES = [S102, S104, SURFACE, COVERAGE];

/** Day k as the server's griddap JSON table: 0.1 k + 0.01 per row from the south + 0.001 per column */
function surfaceGriddap(k) {
    const rows = [];
    for (const [i, lat] of SURFACE_LATS.entries()) {
        for (const [c, lon] of SURFACE_LONS.entries()) {
            const r = SURFACE_LATS.length - 1 - i;
            rows.push([`${DAYS[k]}T00:00:00Z`, lat, lon, 0.1 * k + 0.01 * r + 0.001 * c]);
        }
    }
    return { table: { columnNames: ['time', 'latitude', 'longitude', 'sla'], rows } };
}

/** The Remote Data panel as its cascade leaves it for the test sea level and the test coverage; stream and import them. */
async function streamSurfaces(page) {
    await page.evaluate(
        async ({ server, days, wcs }) => {
            const { ERDDAPAdapter } = await import('./src/data/adapters/ERDDAPAdapter.js');
            const panel = APP.remoteDataPanel;
            panel._adapter = new ERDDAPAdapter();
            panel._selectedServer = server;
            panel._selectedDataset = { id: 'SLA', title: 'Sea level anomaly' };
            panel._selectedParameter = { id: 'sla', name: 'sla', units: 'm' };
            panel._extents = {
                lat: { min: 48.5, max: 49.5 },
                lon: { min: -3, max: -1.5 },
                time: { min: `${days[0]}T00:00:00Z`, max: `${days[1]}T00:00:00Z` },
            };
            panel._extentValues = { lat: { min: 48.5, max: 49.5 }, lon: { min: -3, max: -1.5 } };
            panel._strides = { lat: 1, lon: 1, depth: 1 };
            panel._canonicalInfo = { axes: { lat: { ascending: false }, lon: { ascending: true } } };
            panel._validateTimeRangeForStream = () => ({ ok: true });
            panel._resolveTimeFrameList = async () =>
                days.map((d) => ({ iso: `${d}T00:00:00Z`, ms: Date.parse(`${d}T00:00:00Z`) }));
            await panel._streamSurfaceDataset();
            const { WCSAdapter } = await import('./src/data/adapters/WCSAdapter.js');
            panel._adapter = new WCSAdapter();
            panel._selectedServer = wcs;
            panel._selectedParameter = {
                id: 'cov',
                wcsCoverage: {
                    title: 'Test coverage',
                    abstract: 'A test coverage',
                    bbox: { west: -5.5, east: -4, south: 47, north: 48.2 },
                },
                wcsServerUrl: wcs,
                wcsVersion: '2.0.1',
                wcsFormats: ['image/tiff'],
            };
            panel._importWcsDataset();
        },
        { server: ERDDAP, days: DAYS, wcs: `${OGC}/wcs` }
    );
    await page.waitForFunction(
        (names) =>
            names.every((name) => projectManager.getAllDatasets().some((d) => d.name === name && APP.layers.get(d.id))),
        [SURFACE, COVERAGE],
        { timeout: 60000 }
    );
    await page.evaluate(
        async (names) => {
            for (const name of names) {
                await APP.layers.get(projectManager.getAllDatasets().find((d) => d.name === name).id).ready;
            }
        },
        [SURFACE, COVERAGE]
    );
}

/**
 * Each named 2-D field as drawn at timeline position `progress` (the selected
 * field's range): its grids (name, period, eye, frames, frame shown, drawn),
 * value and time ranges, relief and lift, colours and opacity, ramp, the
 * grids' placement and values shown.
 */
function readSurfaces(page, names, progress) {
    return page.evaluate(
        async ({ names, progress }) => {
            APP.timelineAnimator.setProgress(progress);
            const r6 = (x) => +x.toFixed(6);
            const sample = (frame) => {
                let sum = 0;
                for (let i = 0; i < frame.length; i += 97) sum += frame[i];
                return r6(sum);
            };
            const out = {};
            for (const name of names) {
                const ds = projectManager.getAllDatasets().find((d) => d.name === name);
                const layer = APP.layers.get(ds?.id);
                if (!(await layer?.ready)) {
                    out[name] = null;
                    continue;
                }
                const u = layer.tiles[0].surface.planarMaterial.uniforms;
                out[name] = {
                    visible: ds.visualization.visible,
                    tiles: layer.tiles.map((t) => [
                        t.name,
                        t.group ?? null,
                        t.visible,
                        t.steps,
                        t.step,
                        t.surface.planar.visible,
                    ]),
                    valueRange: ds.fieldMetadata.valueRange,
                    timeRange: ds.fieldMetadata.timeRange ?? null,
                    relief: ds.fieldMetadata.relief,
                    lift: ['valueSign', 'rescaleUp', 'rescaleDown'].map((k) => +u[k].value.toPrecision(6)),
                    colours: ['elevMin', 'elevMax', 'alphaMultiplier'].map((k) => r6(u[k].value)),
                    ramp: layer.gradient.gradientStops.length,
                    placement: layer.tiles.map((t) =>
                        [...t.surface.planar.position.toArray(), ...t.surface.planar.scale.toArray()].map(r6)
                    ),
                    values: layer.tiles.map((t) => sample(t.surface.frame)),
                    group: ds.dataMetadata.group,
                };
            }
            return out;
        },
        { names, progress }
    );
}

const STATIONS_PUBLISHED = 'programs/HMS/__thin-stations.html';

/** The app boots coastlines, GEBCO and the Tropical Signals stations over the Mediterranean, GEBCO selected */
const STATIONS_BOOT = {
    format: 'prism-boot/v1',
    modes: {
        minimal: {
            label: 'Stations spin-off',
            bundles: ['coastlines', 'gebco', 'tropicalSignals'],
            view: { viewport: { lonMin: 0, lonMax: 40, latMin: 28, latMax: 48 } },
            select: 'gebco',
        },
    },
};
// Three of the ribbon's 795 projected stations, beside the 10 real ones
const RIBBON = {
    ribbon: [
        ['ancona_to_venice_p10_wc.json', 'Italy'],
        ['malta_south_to_bari_p10_wc.json', 'Malta'],
        ['al_hoceima_to_gibraltar_p1_wc.json', 'Morocco'],
    ],
};
const SPEZIA = 'La Spezia Water Column';
const QAWRA = 'Qawra Water Column';
const ANCONA = 'Ancona-Venice #10';

/**
 * Each station as drawn at timeline position `progress` (the selected
 * station's range): its eye, interpolation and opacity, periods and span,
 * group, subgroup and country, its column (drawn, placement and scale,
 * opacity, filter), the period and frame shown and their values.
 */
function readStations(page, progress) {
    return page.evaluate((progress) => {
        APP.timelineAnimator.setProgress(progress);
        const r6 = (x) => +x.toFixed(6);
        return projectManager
            .getAllDatasets()
            .filter((d) => d.dataSpec === 'ts-water-column')
            .map((ds) => {
                const layer = APP.layers.get(ds.id);
                const { mesh, texture } = layer;
                const { group, subgroup, country, ribbonStation } = ds.dataMetadata;
                return [
                    ds.name,
                    ds.visualization.visible,
                    ds.visualization.renderMode,
                    ds.visualization.opacity,
                    Object.keys(ds.tsMetadata.hierarchy).length,
                    ds.tsMetadata.timeRange,
                    [group, subgroup, country, ribbonStation],
                    mesh.visible,
                    [...mesh.position.toArray(), ...mesh.scale.toArray()].map(r6),
                    r6(mesh.material.uniforms.opacity.value),
                    texture.magFilter,
                    layer._shownPeriod?.startMs ?? null,
                    layer._shownFrame,
                    r6(texture.image.data.reduce((a, b) => a + b, 0)),
                ];
            })
            .sort((a, b) => (a[0] < b[0] ? -1 : 1));
    }, progress);
}

/** The station group's folders in the Outliner: title, depth, icon (flags), expanded, children */
function stationFolders(page) {
    return page.evaluate(() => {
        let group = null;
        APP.outlinerPanel.fancytree.visit((node) => {
            if (!group && node.title === 'CIESM Tropical Signals') group = node;
        });
        const folders = [];
        group.visit((node) => {
            if (!node.folder || node.data?.datasetId) return;
            const icon = node.data?.treeIcon?.char ?? node.data?.icon ?? null;
            folders.push([node.title, node.getLevel(), icon, node.isExpanded(), node.children?.length ?? 0]);
        });
        return folders;
    });
}

/** The selected station's Interpolation and Opacity controls as shown */
function stationControls(page) {
    return page.evaluate(() => {
        const shown = {};
        for (const label of document.querySelectorAll('.prism-control-label')) {
            const name = label.textContent.trim();
            if (!label.offsetParent || !['Interpolation', 'Opacity'].includes(name)) continue;
            const row = label.closest('.prism-control-row') || label.parentElement;
            const select = row.querySelector('select');
            shown[name] = select ? select.options[select.selectedIndex]?.text : row.querySelector('input')?.value;
        }
        return shown;
    });
}

/** Data Analysis's probe down a station's column (its layer's sampleAt): the values met, the depths */
function probeColumn(page, name) {
    return page.evaluate(async (name) => {
        const THREE = await import('three');
        const layer = APP.layers.get(projectManager.getAllDatasets().find((d) => d.name === name).id);
        const { top, bottom } = layer.columnEnds();
        const origin = top.clone().add(new THREE.Vector3(0, 0.01, 0));
        const hit = layer.sampleAt(new THREE.Raycaster(origin, bottom.clone().sub(origin).normalize()));
        return hit && { samples: hit.samples.map((s) => +s.norm.toFixed(6)), depthRange: hit.depthRange };
    }, name);
}

const FEATURES_PUBLISHED = 'programs/HMS/__thin-features.html';

/** The app boots coastlines, GEBCO, UU-P07 and Prof. Mascle's 36 layers over the Mediterranean, GEBCO selected */
const FEATURES_BOOT = {
    format: 'prism-boot/v1',
    modes: {
        minimal: {
            label: 'Features spin-off',
            bundles: ['coastlines', 'gebco', 'uup07', 'mascle'],
            view: { viewport: { lonMin: 0, lonMax: 32, latMin: 34, latMax: 50 } },
            select: 'gebco',
        },
    },
};
// A test earthquake service: five quakes in the view, 15 to 500 km deep, one a second
const REST = 'https://rest.test/query';
const QUAKES = {
    type: 'FeatureCollection',
    features: [
        [10, 40, 15, 1000],
        [12, 41, 80, 2000],
        [14, 39, 150, 3000],
        [16, 38, 300, 4000],
        [18, 37, 500, 5000],
    ].map(([lon, lat, depth, time], i) => ({
        type: 'Feature',
        id: `q${i}`,
        geometry: { type: 'Point', coordinates: [lon, lat, depth] },
        properties: { mag: 5 + i / 2, time, place: `Quake ${i}` },
    })),
};

/**
 * Each vector-features, WMS and SOS layer as drawn at timeline position
 * `progress`: eye, group, opacity; the features (count, colour, point size,
 * placement, the quakes revealed) and where they stand; a WMS's drape (the
 * terrain it paints on) or its own plane; the SOS stations (series, point
 * size, time and value ranges, colours) and where they stand. Heights on the
 * ground are left out: they follow the ground's detail as its tiles come.
 */
function readFeatureLayers(page, progress) {
    return page.evaluate((progress) => {
        APP.timelineAnimator.setProgress(progress);
        const r4 = (x) => +x.toFixed(4);
        // The visible vertices under a root: [count, sum of world x, y, z]
        const drawn = (root) => {
            const s = [0, 0, 0, 0];
            root?.updateMatrixWorld(true);
            root?.traverseVisible((o) => {
                const p = o.geometry?.attributes?.position;
                if (!p) return;
                const e = o.matrixWorld.elements;
                const start = o.geometry.drawRange.start;
                const end = Math.min(p.count, start + o.geometry.drawRange.count);
                for (let i = start; i < end; i++) {
                    const [x, y, z] = [p.getX(i), p.getY(i), p.getZ(i)];
                    s[0]++;
                    s[1] += e[0] * x + e[4] * y + e[8] * z + e[12];
                    s[2] += e[1] * x + e[5] * y + e[9] * z + e[13];
                    s[3] += e[2] * x + e[6] * y + e[10] * z + e[14];
                }
            });
            return s.map(r4);
        };
        const onGround = ([n, x, , z]) => [n, x, z];
        const out = {};
        for (const ds of projectManager.getAllDatasets()) {
            const layer = APP.layers.get(ds.id);
            const base = {
                visible: ds.visualization.visible,
                group: ds.dataMetadata.group ?? null,
                opacity: ds.visualization.opacity ?? null,
            };
            if (ds.dataSpec === 'vector-features') {
                const r = layer.renderer;
                const l = r?.layers.get(layer.layerName);
                const quakes = !!ds.dataMetadata.colorQuantified;
                out[ds.name] = {
                    ...base,
                    features: l?.data.features.length,
                    color: l?.style.color,
                    pointSize: l?.style.pointSize ?? null,
                    placement: ds.visualization.placement ?? null,
                    timeRange: ds.dataMetadata.timeRange ?? null,
                    revealed: r?._seismicityMaterials.map((m) => r4(m.uniforms.u_timeThreshold.value)),
                    // Earthquakes stand at their own depths
                    drawn: quakes ? drawn(r?.groupPlanar) : onGround(drawn(r?.groupPlanar)),
                };
            } else if (ds.dataSpec === 'wms') {
                const u = layer.drapeTerrain?.planeMaterial.uniforms;
                out[ds.name] = {
                    ...base,
                    drapedOn: layer.drapeTerrain ? APP.layers.terrain.layer().dataset.name : null,
                    overlay: u ? [!!u.overlayTexture.value, r4(u.overlayOpacity.value)] : null,
                    plane: layer.draped ? null : [drawn(layer.root), r4(layer.renderer.planarMaterial.opacity)],
                    time: ds.wmsMetadata.activeTime,
                };
            } else if (ds.dataSpec === 'sos') {
                const sr = layer.renderer;
                out[ds.name] = {
                    ...base,
                    series: sr._stations.map((s) => [s.name, s.timeseries?.length ?? 0]),
                    pointSize: sr.pointSize,
                    time: [sr._timeMin, sr._timeMax],
                    values: [r4(sr._valueMin), r4(sr._valueMax)],
                    colors: r4(sr._stationColors.reduce((a, b) => a + b, 0)),
                    drawn: onGround(drawn(sr._group)),
                };
            }
        }
        return out;
    }, progress);
}

/** Until the services answered: every SOS station's series, every draped WMS on its terrain */
function featuresIn(page) {
    return page.waitForFunction(
        () =>
            projectManager.getAllDatasets().every((ds) => {
                const layer = APP.layers.get(ds.id);
                if (ds.dataSpec === 'sos') return layer.renderer._stations.every((s) => s.timeseries?.length > 0);
                // Its picture on the terrain, or its tiles in, read by the terrain's shader (per-tile drape)
                if (ds.dataSpec === 'wms' && layer.draped)
                    return (
                        !!layer.drapeTerrain?.planeMaterial.uniforms.overlayTexture.value ||
                        (!!layer.drapeTiles && layer.renderer._tileCache.size > 0)
                    );
                return true;
            }),
        null,
        { timeout: 60000 }
    );
}

/** The Raw Data rows of those vector-features datasets (their type's table, from the code the page runs: root) */
function featureRows(page, root, names) {
    return page.evaluate(
        async ({ root, names }) => {
            const { typeRegistry } = await import(`${root}src/types/TypeRegistry.js`);
            const type = typeRegistry.get('vector-features');
            return names.map((name) => {
                const ds = projectManager.getAllDatasets().find((d) => d.name === name);
                return type.rawData(APP, ds)?.rows.length ?? null;
            });
        },
        { root, names }
    );
}

/** The Shockwaves row as shown: shown, on, model, propagation */
function shockwavesShown(page) {
    return page.evaluate(() => {
        const row = document.getElementById('quake-shockwave-toggle');
        return (
            row && {
                shown: row.style.display,
                on: row.querySelector('.shockwave-cb').checked,
                model: row.querySelector('input[name="quake-mode"]:checked').value,
                propagation: row.querySelector('.ripple-radius').value,
            }
        );
    });
}

/** A spot on the canvas, clear of the panels, over one of that dataset's points (features or stations) */
function pointAt(page, name) {
    return page.evaluate(async (name) => {
        const THREE = await import('three');
        const ds = projectManager.getAllDatasets().find((d) => d.name === name);
        const layer = APP.layers.get(ds.id);
        const points =
            ds.dataSpec === 'sos' ? layer.renderer._planarMesh : layer.renderer.layers.get(layer.layerName)?.meshPoints;
        if (!points?.visible) return null;
        points.updateMatrixWorld(true);
        const rect = APP.renderer.domElement.getBoundingClientRect();
        const a = points.geometry.attributes.position;
        for (let i = 0; i < a.count; i++) {
            const p = new THREE.Vector3(a.getX(i), a.getY(i), a.getZ(i)).applyMatrix4(points.matrixWorld);
            p.project(APP.camera);
            const x = rect.left + ((p.x + 1) / 2) * rect.width;
            const y = rect.top + ((1 - p.y) / 2) * rect.height;
            const inside = x > rect.left + 50 && x < rect.right - 50 && y > rect.top + 50 && y < rect.bottom - 50;
            if (inside && document.elementFromPoint(x, y) === APP.renderer.domElement) return { x, y };
        }
        return null;
    }, name);
}

/** The pointer onto that spot; the dispatcher reads one move per 50 ms, so it settles there after the last */
async function pointTo(page, at) {
    await page.mouse.move(at.x - 40, at.y - 40);
    await page.mouse.move(at.x, at.y, { steps: 5 });
    await page.waitForTimeout(120);
    await page.mouse.move(at.x + 1, at.y);
    await page.waitForTimeout(120);
    await page.mouse.move(at.x, at.y);
}

/** The timeline as shown: title and range */
function timelineShown(page) {
    return page.evaluate(() => {
        const tp = APP.timelinePanel;
        return {
            visible: tp.visible,
            title: tp._headerTitle?.textContent,
            range: [tp.timeRange?.min, tp.timeRange?.max],
        };
    });
}

/** Click the Outliner row of that title (one row has it) */
async function clickRow(page, title) {
    await page.evaluate(async (title) => {
        let row = null;
        APP.outlinerPanel.fancytree.visit((node) => {
            if (!row && node.title === title) row = node;
        });
        await row.makeVisible();
    }, title);
    await page.locator('#outliner-tree').getByText(title, { exact: true }).click();
}

/** Right-click a dataset's Outliner row: the labels of the menu it opens (none when it opens none) */
async function menuLabels(page, name) {
    await page.evaluate(async (name) => {
        const ds = projectManager.getAllDatasets().find((d) => d.name === name);
        await APP.outlinerPanel.fancytree.getNodeByKey(ds.id).makeVisible();
    }, name);
    await page.locator('#outliner-tree').getByText(name, { exact: true }).click({ button: 'right' });
    const labels = await page.locator('.prism-context-menu:visible .prism-ctx-label').allTextContents();
    await page.keyboard.press('Escape');
    return labels;
}

// Generated pages run the release they are pinned to: the code under test
test.beforeEach(({ page }) => routeRelease(page));

test('a coastlines + DEM spin-off: the new page boots its manifest from where it is published', async ({ page }) => {
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
        () =>
            typeof APP !== 'undefined' &&
            APP.running &&
            !!APP.spinoffPanel &&
            !document.querySelector('.prism-splash') &&
            projectManager.getAllDatasets().length >= 2,
        null,
        { timeout: 120000 }
    );
    const made = await page.evaluate(async (path) => {
        const { SpinoffGenerator } = await import('./src/ui/generators/SpinoffGenerator.js');
        const config = APP.spinoffPanel.getSpinoffConfig();
        config.about.title = 'Thin probe';
        config.about.publishPath = path;
        return {
            names: config.datasets
                .filter((d) => d.included)
                .map((d) => d.name)
                .sort(),
            html: await new SpinoffGenerator().generate(APP, config),
        };
    }, PUBLISHED);

    const errors = [];
    page.on('pageerror', (err) => errors.push(`PAGE: ${err.message}`));
    page.on('console', (msg) => {
        if (msg.type() === 'error') errors.push(msg.text());
    });
    await page.route(`${APP_BASE}/${PUBLISHED}`, (route) =>
        route.fulfill({ contentType: 'text/html', body: made.html })
    );
    await page.goto(`${APP_BASE}/${PUBLISHED}`);
    await page.waitForFunction(
        (n) =>
            window.APP?.running &&
            projectManager.getAllDatasets().length === n &&
            !document.getElementById('no-data-message') &&
            document.getElementById('fps-value').textContent !== '--',
        made.names.length,
        { timeout: 120000 }
    );
    const r = await page.evaluate(() => {
        const right = document.querySelector('#nav-overlay button[data-key="ArrowRight"]');
        right.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        const held = APP.viewportManager.keys.ArrowRight;
        right.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
        return {
            names: projectManager
                .getAllDatasets()
                .map((d) => d.name)
                .sort(),
            layers: projectManager.getAllDatasets().every((d) => !!APP.layers.get(d.id)),
            selected: !!projectManager.activeDatasetId,
            title: document.title,
            windows: [...document.querySelectorAll('.prism-menubar [data-menu-id="windows"] [data-action]')].map(
                (el) => el.dataset.action
            ),
            outliner: APP.outlinerPanel.panelElement.style.display !== 'none',
            fps: Number(document.getElementById('fps-value').textContent) >= 0,
            mode: document.getElementById('mode-value').textContent,
            buttons: [held, APP.viewportManager.keys.ArrowRight],
        };
    });
    expect(r.names).toEqual(made.names);
    expect(r.layers).toBe(true);
    expect(r.selected).toBe(true);
    expect(r.title).toBe('Thin probe');
    // What any page does, and the optional panels: no Remote Data, Console or Reset Layout
    expect(r.windows).toEqual([
        'window:outliner',
        'window:controls',
        'window:timeline',
        'window:history',
        'window:performance',
        'window:gradient',
        'window:analysis',
        'window:legend',
        'window:raw-data',
        'window:fullscreen',
    ]);
    expect(r.outliner).toBe(true);
    expect(r.fps).toBe(true);
    expect(r.mode).toBe('Planar');
    expect(r.buttons).toEqual([true, false]);
    expect(filterKnownErrors(errors)).toEqual([]);
});

test('a coastlines + GEBCO + Yelkouan spin-off: the new page draws the tracks as the app does', async ({ page }) => {
    await page.route('**/data/autoload.json', (route) => route.fulfill({ json: TRACKS_BOOT }));
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
        () =>
            typeof APP !== 'undefined' &&
            APP.running &&
            !!APP.spinoffPanel &&
            !document.querySelector('.prism-splash') &&
            projectManager.getActiveDataset()?.dataSpec === 'tracks',
        null,
        { timeout: 120000 }
    );
    const made = await page.evaluate(async (path) => {
        const { SpinoffGenerator } = await import('./src/ui/generators/SpinoffGenerator.js');
        const layer = APP.layers.get(projectManager.activeDatasetId);
        await layer.ready;
        const t = layer.renderer;
        const config = APP.spinoffPanel.getSpinoffConfig();
        config.about.title = 'Tracks probe';
        config.about.publishPath = path;
        return {
            names: config.datasets
                .filter((d) => d.included)
                .map((d) => d.name)
                .sort(),
            fixes: t.dataLoader.allData.length,
            individuals: Object.keys(t.dataLoader.dataByIndividual).length,
            frame: { ...t.viewport, ...t.meshScale },
            html: await new SpinoffGenerator().generate(APP, config),
        };
    }, TRACKS_PUBLISHED);
    expect(made.names).toContain('Yelkouan Tracking');

    const errors = [];
    page.on('pageerror', (err) => errors.push(`PAGE: ${err.message}`));
    page.on('console', (msg) => {
        if (msg.type() === 'error') errors.push(msg.text());
    });
    await page.route(`${APP_BASE}/${TRACKS_PUBLISHED}`, (route) =>
        route.fulfill({ contentType: 'text/html', body: made.html })
    );
    await page.goto(`${APP_BASE}/${TRACKS_PUBLISHED}`);
    await page.waitForFunction(
        (n) =>
            window.APP?.running &&
            projectManager.getAllDatasets().length === n &&
            !document.getElementById('no-data-message'),
        made.names.length,
        { timeout: 120000 }
    );
    const r = await page.evaluate(async (frame) => {
        const tracks = projectManager.getAllDatasets().find((d) => d.dataSpec === 'tracks');
        const layer = APP.layers.get(tracks.id);
        const drawn = await layer.ready;
        const t = layer.renderer;
        const here = { ...t.viewport, ...t.meshScale };
        // The row's Arrows & Trails act on the selected tracks
        const row = document.getElementById('tracking-arrow-toggle');
        const box = row?.querySelector('.arrow-cb');
        const flip = (on) => {
            box.checked = on;
            box.dispatchEvent(new Event('change'));
            return t.arrowMode;
        };
        const arrows = box ? [flip(true), flip(false)] : null;
        // Raw Data: a row per fix
        APP.rawDataPanel.show();
        for (let i = 0; i < 100 && APP.rawDataPanel._rows.length === 0; i++) {
            await new Promise((res) => setTimeout(res, 100));
        }
        const rawRows = APP.rawDataPanel._rows.length;
        APP.rawDataPanel.hide();
        let xlsx;
        try {
            xlsx = typeof (await import('xlsx')).utils?.aoa_to_sheet;
        } catch (e) {
            xlsx = e.message;
        }
        return {
            drawn,
            names: projectManager
                .getAllDatasets()
                .map((d) => d.name)
                .sort(),
            layers: projectManager.getAllDatasets().every((d) => !!APP.layers.get(d.id)),
            selected: projectManager.getActiveDataset()?.name,
            fixes: t.dataLoader.allData.length,
            individuals: Object.keys(t.dataLoader.dataByIndividual).length,
            frame: Math.max(...Object.keys(frame).map((k) => Math.abs(here[k] - frame[k]))),
            timeline: APP.timelinePanel.visible,
            range: [APP.timelinePanel.timeRange?.min, APP.timelinePanel.timeRange?.max],
            ownRange: [tracks.trackingMetadata.timeRange.min, tracks.trackingMetadata.timeRange.max],
            row: row?.style.display,
            arrows,
            rawRows,
            xlsx,
        };
    }, made.frame);
    expect(r.drawn).toBe(true);
    expect(r.names).toEqual(made.names);
    expect(r.layers).toBe(true);
    expect(r.selected).toBe('Yelkouan Tracking');
    // Every fix of every bird, where the app draws them
    expect(r.fixes).toBe(made.fixes);
    expect(r.individuals).toBe(made.individuals);
    expect(r.frame).toBeLessThan(1e-9);
    expect(r.timeline).toBe(true);
    expect(r.range).toEqual(r.ownRange);
    expect(r.row).toBe('flex');
    expect(r.arrows).toEqual([true, false]);
    expect(r.rawRows).toBe(made.fixes);
    // Raw Data's XLS export finds SheetJS from where the page is published
    expect(r.xlsx).toBe('function');

    // The pointer over a fix shows its tooltip: its eye on, every fix drawn, one the panels leave in view
    const at = await page.evaluate(async () => {
        const THREE = await import('three');
        const tracks = projectManager.getAllDatasets().find((d) => d.dataSpec === 'tracks');
        tracks.setVisible(true);
        APP.timelineAnimator.setProgress(1);
        await new Promise((res) => setTimeout(res, 800));
        const t = APP.layers.get(tracks.id).renderer;
        const rect = APP.renderer.domElement.getBoundingClientRect();
        for (const dots of Object.values(t.positionDots)) {
            if (!dots.points.visible) continue;
            dots.points.updateMatrixWorld(true);
            const a = dots.geometry.attributes.position;
            for (let i = 0; i < dots.geometry.drawRange.count; i += 25) {
                const p = new THREE.Vector3(a.getX(i), a.getY(i), a.getZ(i)).applyMatrix4(dots.points.matrixWorld);
                if (!t.inFrame(p)) continue;
                p.project(APP.camera);
                const x = rect.left + ((p.x + 1) / 2) * rect.width;
                const y = rect.top + ((1 - p.y) / 2) * rect.height;
                if (document.elementFromPoint(x, y) === APP.renderer.domElement) return { x, y };
            }
        }
        return null;
    });
    expect(at).not.toBeNull();
    const tooltip = page.locator('#prism-tooltip');
    await page.mouse.move(at.x - 40, at.y - 40);
    await page.mouse.move(at.x, at.y, { steps: 5 });
    // The dispatcher reads one move per 50 ms: the pointer settles on the fix after the last one
    await page.waitForTimeout(120);
    await page.mouse.move(at.x + 1, at.y);
    await page.waitForTimeout(120);
    await page.mouse.move(at.x, at.y);
    await expect(tooltip).toBeVisible({ timeout: 10000 });
    await expect(tooltip).toContainText('Time:');
    expect(filterKnownErrors(errors)).toEqual([]);
});

test("the new page clips as the author did: the view's box, a DEM's own box", async ({ page }) => {
    await page.route('**/data/autoload.json', (route) => route.fulfill({ json: CLIP_BOOT }));
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
        () =>
            typeof APP !== 'undefined' &&
            APP.running &&
            !!APP.spinoffPanel &&
            !document.querySelector('.prism-splash') &&
            projectManager.getActiveDataset()?.dataSpec === 'dem' &&
            projectManager.getAllDatasets().some((d) => d.name === 'SWOT - VGGA 2025'),
        null,
        { timeout: 120000 }
    );
    const made = await page.evaluate(
        async ({ path, box, gebcoBox }) => {
            const { SpinoffGenerator } = await import('./src/ui/generators/SpinoffGenerator.js');
            const gebco = projectManager.getActiveDataset();
            // The shared box narrower than the view; GEBCO its own box
            const cm = APP.clippingManager;
            cm.setBox(box);
            cm.setDatasetSyncEnabled(gebco.id, false);
            Object.assign(gebco.clipping.geo, gebcoBox);
            cm.updateUniforms();
            const config = APP.spinoffPanel.getSpinoffConfig();
            config.about.title = 'Clip probe';
            config.about.publishPath = path;
            const html = await new SpinoffGenerator().generate(APP, config);
            const manifest = JSON.parse(
                new DOMParser().parseFromString(html, 'text/html').getElementById('manifest').textContent
            );
            return {
                html,
                count: config.datasets.filter((d) => d.included).length,
                view: manifest.view.clipping,
                inSpinoff: 'clipping' in manifest.spinoff,
                gebcoEntry: manifest.entries.find((e) => e.id === gebco.id).clipping,
            };
        },
        { path: CLIP_PUBLISHED, box: CLIP_BOX, gebcoBox: GEBCO_BOX }
    );
    expect(made.view).toEqual(CLIP_BOX);
    expect(made.inSpinoff).toBe(false);
    expect(made.gebcoEntry).toMatchObject({ geo: GEBCO_BOX, allSync: false });

    const errors = [];
    page.on('pageerror', (err) => errors.push(`PAGE: ${err.message}`));
    page.on('console', (msg) => {
        if (msg.type() === 'error') errors.push(msg.text());
    });
    await page.route(`${APP_BASE}/${CLIP_PUBLISHED}`, (route) =>
        route.fulfill({ contentType: 'text/html', body: made.html })
    );
    await page.goto(`${APP_BASE}/${CLIP_PUBLISHED}`);
    await page.waitForFunction(
        (n) =>
            window.APP?.running &&
            projectManager.getAllDatasets().length === n &&
            !document.getElementById('no-data-message'),
        made.count,
        { timeout: 120000 }
    );
    const r = await page.evaluate(() => {
        const values = APP.controlPanel.getValues();
        const clipOf = (name) => APP.layers.get(projectManager.getAllDatasets().find((d) => d.name === name).id)._clip;
        return {
            box: APP.clippingManager.box(),
            selected: projectManager.getActiveDataset()?.name,
            gebco: clipOf('GEBCO_2026'),
            vgga: clipOf('SWOT - VGGA 2025'),
            sliders: ['West (°)', 'East (°)', 'South (°)', 'North (°)'].map((k) => values[k]),
            synced: APP.controlPanel.getFolder('Geographic Clipping')._headerCheckbox.checked,
        };
    });
    expect(r.box).toEqual(CLIP_BOX);
    expect(r.selected).toBe('GEBCO_2026');
    // GEBCO clips to its own box, VGGA (synced) to the shared one
    expect(r.gebco).toEqual(GEBCO_BOX);
    expect(r.vgga).toEqual(CLIP_BOX);
    // The sliders show the selected GEBCO's own box, '(all sync)' off
    expect(r.sliders).toEqual([GEBCO_BOX.west, GEBCO_BOX.east, GEBCO_BOX.south, GEBCO_BOX.north]);
    expect(r.synced).toBe(false);
    expect(filterKnownErrors(errors)).toEqual([]);
});

test('a spin-off of volumes: the new page draws UU-P07, the MEDSEA series and a stream as the app does', async ({
    page,
}) => {
    // 2.3 min alone; past 3 min with three heavy tests at once.
    test.setTimeout(420000);
    let requests = 0;
    await page.route(`${ERDDAP}/griddap/**`, (route) => {
        requests++;
        const k = decodeURIComponent(route.request().url()).includes(DAYS[1]) ? 1 : 0;
        return route.fulfill({
            body: JSON.stringify(griddap(k)),
            headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
        });
    });
    await page.route('**/data/autoload.json', (route) => route.fulfill({ json: VOLUMES_BOOT }));
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
        () =>
            typeof APP !== 'undefined' &&
            APP.running &&
            !!APP.spinoffPanel &&
            !document.querySelector('.prism-splash') &&
            projectManager.getAllDatasets().filter((d) => d.dataSpec === 'volume').length === 2 &&
            projectManager.getActiveDataset()?.dataSpec === 'volume',
        null,
        { timeout: 120000 }
    );
    // Orbit Mode Auto-Center, as the user picks it: UU-P07 selected again below moves no view (Data Centre, the start
    // mode since 2026-11-28, flies back to the view UU-P07 had before the stream: the app's view would change between
    // what this test reads and the spin-off it makes)
    await page.evaluate(() => {
        const select = APP.controlPanel.controls.get('Orbit Mode').element;
        select.value = 'Auto-Center';
        select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await streamVolume(page);
    // In the app the stream's row offers its query
    expect(await menuLabels(page, STREAM)).toContain('View remote query...');
    const drawn = await readVolumes(page);
    expect(Object.keys(drawn).sort()).toEqual([
        'MEDSEA Monthly Temperature',
        STREAM,
        'UU-P07 - Mantle Temperature Anomalies',
    ]);
    expect(drawn[STREAM].frames).toBe(2);

    // Two spin-offs of the project, UU-P07 selected: without Data Analysis; with it, Threshold Max left out
    const made = await page.evaluate(
        async (paths) => {
            const { SpinoffGenerator } = await import('./src/ui/generators/SpinoffGenerator.js');
            const { erddapResponseCache } = await import('./src/data/cache/ERDDAPResponseCache.js');
            const uu = projectManager.getAllDatasets().find((d) => d.name.startsWith('UU-P07'));
            projectManager.setActiveDataset(uu.id);
            const make = (path, edit) => {
                const config = APP.spinoffPanel.getSpinoffConfig();
                config.about.title = 'Volumes probe';
                config.about.publishPath = path;
                edit(config);
                return new SpinoffGenerator().generate(APP, config);
            };
            const config = APP.spinoffPanel.getSpinoffConfig();
            const out = {
                count: config.datasets.filter((d) => d.included).length,
                plain: await make(paths[0], (c) => {
                    c.panels = { ...c.panels, dataAnalysis: false };
                }),
                thresholds: await make(paths[1], (c) => {
                    const controls = c.datasets.find((d) => d.id === uu.id).controls;
                    controls.find((x) => x.id === 'threshold_max').included = false;
                }),
            };
            // The new page reads the stream from its service, not from what this page cached
            await erddapResponseCache.clear();
            return out;
        },
        [VOLUMES_PUBLISHED, THRESHOLDS_PUBLISHED]
    );

    const errors = [];
    page.on('pageerror', (err) => errors.push(`PAGE: ${err.message}`));
    page.on('console', (msg) => {
        if (msg.type() === 'error') errors.push(msg.text());
    });
    await page.route(`${APP_BASE}/${VOLUMES_PUBLISHED}`, (route) =>
        route.fulfill({ contentType: 'text/html', body: made.plain })
    );
    await page.route(`${APP_BASE}/${THRESHOLDS_PUBLISHED}`, (route) =>
        route.fulfill({ contentType: 'text/html', body: made.thresholds })
    );
    const booted = (n) =>
        window.APP?.running &&
        projectManager.getAllDatasets().length === n &&
        !document.getElementById('no-data-message');
    const before = requests;
    await page.goto(`${APP_BASE}/${VOLUMES_PUBLISHED}`);
    await page.waitForFunction(booted, made.count, { timeout: 120000 });
    // Each volume where the app draws it (UU-P07's window is cut just after the view)
    await expect.poll(() => readVolumes(page), { timeout: 30000 }).toEqual(drawn);
    // The stream read again from its service, without the Remote Data panel
    expect(requests - before).toBe(2);

    const timeline = await page.evaluate(async (stream) => {
        const pick = async (name) => {
            const ds = projectManager.getAllDatasets().find((d) => d.name.startsWith(name));
            projectManager.setActiveDataset(ds.id);
            await new Promise((res) => setTimeout(res, 300));
            const tp = APP.timelinePanel;
            const own = ds.dataMetadata.timeRange;
            return {
                shown: tp.visible,
                range: tp.visible ? [tp.timeRange?.min, tp.timeRange?.max] : null,
                own: own ? [own.min, own.max] : null,
                title: tp._headerTitle?.textContent,
            };
        };
        return { uu: await pick('UU-P07'), medsea: await pick('MEDSEA'), stream: await pick(stream) };
    }, STREAM);
    // UU-P07's time is prism-app's Mantle Dynamics: here a volume without time
    expect(timeline.uu.shown).toBe(false);
    expect(timeline.medsea.shown).toBe(true);
    expect(timeline.medsea.range).toEqual(timeline.medsea.own);
    expect(timeline.stream.shown).toBe(true);
    expect(timeline.stream.range).toEqual(timeline.stream.own);
    expect(timeline.stream.title).toContain('2 frames');

    // No Remote Data panel here: the stream's row offers no query, a double-click does nothing
    expect(await menuLabels(page, STREAM)).toEqual([]);
    const doubleClick = await page.evaluate((stream) => {
        const ds = projectManager.getAllDatasets().find((d) => d.name === stream);
        return APP.outlinerPanel._onDatasetDoubleClicked(ds.id);
    }, STREAM);
    expect(doubleClick).toBeUndefined();

    // UU-P07 selected: a Raw Data row per voxel in view
    const rows = await page.evaluate(async () => {
        projectManager.setActiveDataset(projectManager.getAllDatasets().find((d) => d.name.startsWith('UU-P07')).id);
        APP.rawDataPanel.show();
        for (let i = 0; i < 100 && APP.rawDataPanel._rows.length === 0; i++) {
            await new Promise((res) => setTimeout(res, 100));
        }
        const n = APP.rawDataPanel._rows.length;
        APP.rawDataPanel.hide();
        return n;
    });
    expect(rows).toBeGreaterThan(0);

    // Without Data Analysis the voxel tooltip still shows: the pointer over the MEDSEA volume
    const at = await page.evaluate(async () => {
        const THREE = await import('three');
        const ds = projectManager.getAllDatasets().find((d) => d.name.startsWith('MEDSEA'));
        const mesh = APP.layers.get(ds.id).slot.meshPlanar;
        const p = mesh.getWorldPosition(new THREE.Vector3()).project(APP.camera);
        const rect = APP.renderer.domElement.getBoundingClientRect();
        const x = rect.left + ((p.x + 1) / 2) * rect.width;
        const y = rect.top + ((1 - p.y) / 2) * rect.height;
        return {
            x,
            y,
            canvas: document.elementFromPoint(x, y) === APP.renderer.domElement,
            analysis: !!APP.dataAnalysisPanel,
        };
    });
    expect(at.analysis).toBe(false);
    expect(at.canvas).toBe(true);
    const tooltip = page.locator('#prism-tooltip');
    await page.mouse.move(at.x - 40, at.y - 40);
    await page.mouse.move(at.x, at.y, { steps: 5 });
    // The dispatcher reads one move per 50 ms: the pointer settles after the last one
    await page.waitForTimeout(120);
    await page.mouse.move(at.x + 1, at.y);
    await page.waitForTimeout(120);
    await page.mouse.move(at.x, at.y);
    await expect(tooltip).toBeVisible({ timeout: 10000 });
    await expect(tooltip).toContainText('Voxel');

    // The other spin-off: Data Analysis's thresholds without the one its author left out
    await page.goto(`${APP_BASE}/${THRESHOLDS_PUBLISHED}`);
    await page.waitForFunction(booted, made.count, { timeout: 120000 });
    const thresholds = () =>
        page.evaluate(() =>
            [...APP.dataAnalysisPanel._thresholdContainer.querySelectorAll('.prism-control-label')].map((el) =>
                el.textContent.trim()
            )
        );
    await expect.poll(thresholds).toEqual(['Threshold Min', 'Threshold to Material']);
    expect(filterKnownErrors(errors)).toEqual([]);
});

test('a spin-off of currents: the new page draws the IHO S-111 files, the MEDSEA currents and a stream as the app does', async ({
    page,
}) => {
    test.setTimeout(300000);
    let requests = 0;
    await page.route(`${ERDDAP}/griddap/**`, (route) => {
        requests++;
        const k = decodeURIComponent(route.request().url()).includes(HOURS[1]) ? 1 : 0;
        return route.fulfill({
            body: JSON.stringify(currentsGriddap(k)),
            headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
        });
    });
    await page.route('**/data/autoload.json', (route) => route.fulfill({ json: CURRENTS_BOOT }));
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
        (names) =>
            typeof APP !== 'undefined' &&
            APP.running &&
            !!APP.spinoffPanel &&
            !document.querySelector('.prism-splash') &&
            names.every((name) => projectManager.getAllDatasets().some((d) => d.name === name)) &&
            projectManager.getActiveDataset()?.dataSpec === 'dem',
        [S111, MEDSEA_CURRENTS],
        { timeout: 120000 }
    );
    await streamCurrents(page);
    expect(requests).toBe(2);

    // The author: two S-111 files imported from disk; the IHO currents shown and selected, one
    // period's eye off, Arrow Size 1.5x and Vector Trail 40 px on the timeline rows. MEDSEA's
    // currents keep their smoke, eye off: smoke flowing while the S-111 files load starves the
    // software renderer of the tests.
    const made = await page.evaluate(
        async ({ path, s111 }) => {
            const { Dataset } = await import('./src/project/Dataset.js');
            const { s111Dataset } = await import('./src/modules/iho/s111.js');
            const { typeRegistry } = await import('./src/types/TypeRegistry.js');
            const { SpinoffGenerator, leftOut } = await import('./src/ui/generators/SpinoffGenerator.js');
            const files = ['s111_111FR00_20250601_20250604_A1_dcf2', 's111_111FR00_20250605_20250608_A2_dcf2'];
            const grid = (name, west, day) => ({
                name,
                meta: {
                    grid: { nLon: 2, nLat: 2 },
                    time: {
                        steps: 2,
                        first: `202506${day}T000000Z`,
                        last: `202506${day}T010000Z`,
                        intervalSeconds: 3600,
                    },
                    bounds: { west, east: west + 1, south: 48, north: 49 },
                    speed: { max: 1 },
                    noDataValue: -9999,
                },
                speed: new Float32Array(8).fill(0.3),
                direction: new Float32Array(8).fill(90),
            });
            const grids = [grid(files[0], -4, '01'), grid(files[1], -2, '05')];
            const imported = new Dataset(
                s111Dataset(grids, {
                    name: 'Imported currents',
                    dataSource: { type: 'file', format: 's111', files },
                    localData: { grids },
                })
            );
            await APP.layers.create(imported).ready;
            projectManager.addDataset(imported);

            const ds = projectManager.getAllDatasets().find((d) => d.name === s111);
            ds.setVisible(true);
            projectManager.setActiveDataset(ds.id);
            await new Promise((res) => setTimeout(res, 300));
            const [tier] = Object.keys(ds.s111Metadata.hierarchy);
            const [, second] = Object.keys(ds.s111Metadata.hierarchy[tier].periods);
            typeRegistry.get('vector-field').outliner.toggle({ datasetId: ds.id, gridTier: tier, gridPeriod: second });
            const slide = (selector, value) => {
                const el = document.querySelector(selector);
                el.value = value;
                el.dispatchEvent(new Event('input'));
            };
            slide('#s111-trail-slider .arrow-size-slider', '15');
            slide('#s111-trail-slider .trail-slider', '20');

            const config = APP.spinoffPanel.getSpinoffConfig();
            config.about.title = 'Currents probe';
            config.about.publishPath = path;
            // The IHO surfaces (2-D fields) have their own test
            for (const d of config.datasets) if (d.dataSpec === '2d-field') d.included = false;
            const html = await new SpinoffGenerator().generate(APP, config);
            const manifest = JSON.parse(
                new DOMParser().parseFromString(html, 'text/html').getElementById('manifest').textContent
            );
            return {
                html,
                leftOut: [...leftOut(APP, config)].map((id) => projectManager.getDataset(id).name),
                fields: manifest.entries.filter((e) => e.type === 'vector-field').map((e) => e.name),
                count: manifest.entries.length,
                select: projectManager.getDataset(manifest.select)?.name,
            };
        },
        { path: CURRENTS_PUBLISHED, s111: S111 }
    );
    // The disk import keeps its grids only in this page: not exported
    expect(made.leftOut).toEqual(['Imported currents']);
    expect(made.fields).toEqual(FIELDS);
    expect(made.select).toBe(S111);
    const drawn = await readFields(page, FIELDS, 0.3);
    // What the author set took
    expect(drawn[S111].periods.map(([label, eyes]) => [label, eyes.some(Boolean)])).toEqual([
        ['Jun 1-4', true],
        ['Jun 5-8', false],
        ['Jun 9-12', true],
    ]);
    expect(drawn[S111]).toMatchObject({ visible: true, unit: 'kn', display: { arrowScale: 1.5, trail: 2 } });
    expect(drawn[MEDSEA_CURRENTS]).toMatchObject({ visible: false, display: { flow: 'smoke', arrows: false } });
    // The new page reads the stream from its service, not from what this page cached
    await page.evaluate(async () => {
        const { erddapResponseCache } = await import('./src/data/cache/ERDDAPResponseCache.js');
        await erddapResponseCache.clear();
    });

    const errors = [];
    page.on('pageerror', (err) => errors.push(`PAGE: ${err.message}`));
    page.on('console', (msg) => {
        if (msg.type() === 'error') errors.push(msg.text());
    });
    await page.route(`${APP_BASE}/${CURRENTS_PUBLISHED}`, (route) =>
        route.fulfill({ contentType: 'text/html', body: made.html })
    );
    const before = requests;
    await page.goto(`${APP_BASE}/${CURRENTS_PUBLISHED}`);
    await page.waitForFunction(
        (n) =>
            window.APP?.running &&
            projectManager.getAllDatasets().length === n &&
            !document.getElementById('no-data-message'),
        made.count,
        { timeout: 180000 }
    );
    // Each vector field where and as the app draws it, at the same timeline position
    expect(await readFields(page, FIELDS, 0.3)).toEqual(drawn);
    // The stream read again from its service, without the Remote Data panel
    expect(requests - before).toBe(2);

    const timeline = await page.evaluate(
        async ({ s111, medsea }) => {
            const tp = APP.timelinePanel;
            const rows = () =>
                ['s111-trail-slider', 's111-particle-toggle', 's111-smoke-toggle', 's111-physics-toggles'].map(
                    (id) => document.getElementById(id)?.style.display
                );
            const checked = (selector) => document.querySelector(selector).checked;
            const find = (name) => projectManager.getAllDatasets().find((d) => d.name === name);
            const s111Ds = find(s111);
            const medseaDs = find(medsea);
            const own = s111Ds.s111Metadata.timeRange;
            const shown = {
                selected: projectManager.getActiveDataset()?.name,
                visible: tp.visible,
                title: tp._headerTitle?.textContent,
                range: [tp.timeRange?.min, tp.timeRange?.max],
                own: [own.min, own.max],
                rows: rows(),
                size: document.querySelector('#s111-trail-slider .arrow-size-val').textContent,
                trail: document.querySelector('#s111-trail-slider .trail-val').textContent,
                particles: checked('#s111-particle-toggle .particle-cb'),
                smoke: checked('#s111-smoke-toggle .smoke-cb'),
            };
            // MEDSEA's currents: smoke ticked, no arrows to size; their eye on, the smoke flows
            projectManager.setActiveDataset(medseaDs.id);
            await new Promise((res) => setTimeout(res, 300));
            const medseaLayer = APP.layers.get(medseaDs.id);
            medseaDs.setVisible(true);
            await new Promise((res) => setTimeout(res, 300));
            const medseaRows = {
                rows: rows(),
                smoke: checked('#s111-smoke-toggle .smoke-cb'),
                flowing: medseaLayer.renderer.smokeMode && medseaLayer.renderer.layers.some((g) => g.smoke),
            };
            medseaDs.setVisible(false);
            // Back on S-111: Particles on, then off (flowing particles starve the software renderer)
            projectManager.setActiveDataset(s111Ds.id);
            await new Promise((res) => setTimeout(res, 300));
            const layer = APP.layers.get(s111Ds.id);
            const box = document.querySelector('#s111-particle-toggle .particle-cb');
            const flip = (on) => {
                box.checked = on;
                box.dispatchEvent(new Event('change'));
                return [layer.display.flow, layer.renderer.particleMode];
            };
            return { shown, medsea: medseaRows, particles: [flip(true), flip(false)] };
        },
        { s111: S111, medsea: MEDSEA_CURRENTS }
    );
    expect(timeline.shown).toMatchObject({
        selected: S111,
        visible: true,
        title: `Timeline: ${S111}`,
        rows: ['flex', 'flex', 'flex', 'flex'],
        size: '1.5x',
        trail: '40px',
        particles: false,
        smoke: false,
    });
    expect(timeline.shown.range).toEqual(timeline.shown.own);
    expect(timeline.medsea).toEqual({ rows: ['none', 'flex', 'flex', 'flex'], smoke: true, flowing: true });
    expect(timeline.particles).toEqual([
        ['particles', true],
        ['none', false],
    ]);

    // The Outliner: S-111's period folders with the author's eyes; Raw Data: a row per cell shown
    const listed = await page.evaluate(async (s111) => {
        const ds = projectManager.getAllDatasets().find((d) => d.name === s111);
        const periods = [];
        APP.outlinerPanel.fancytree.visit((node) => {
            if (!node.key.startsWith(`${ds.id}_s111_period_`)) return;
            periods.push([node.title.split(' (')[0], node.data.visible]);
        });
        APP.rawDataPanel.show();
        for (let i = 0; i < 100 && APP.rawDataPanel._rows.length === 0; i++) {
            await new Promise((res) => setTimeout(res, 100));
        }
        const rows = APP.rawDataPanel._rows.length;
        APP.rawDataPanel.hide();
        return { periods, rows, cells: APP.layers.get(ds.id).cells().length };
    }, S111);
    expect(listed.periods).toEqual(drawn[S111].periods.map(([label, eyes]) => [label, eyes.some(Boolean)]));
    expect(listed.rows).toBeGreaterThan(0);
    expect(listed.rows).toBe(listed.cells);

    // The pointer over an S-111 arrow, the view on its area: speed in knots, the file's period
    const arrowAt = () =>
        page.evaluate(async (s111) => {
            const THREE = await import('three');
            const layer = APP.layers.get(projectManager.getAllDatasets().find((d) => d.name === s111).id);
            const rect = APP.renderer.domElement.getBoundingClientRect();
            for (const grid of layer.renderer.layers) {
                if (!grid._userVisible) continue;
                grid.mesh.updateMatrixWorld(true);
                const a = grid.mesh.geometry.attributes.position;
                for (let i = 0; i < a.count; i += 7) {
                    const p = new THREE.Vector3(a.getX(i), a.getY(i), a.getZ(i)).applyMatrix4(grid.mesh.matrixWorld);
                    p.project(APP.camera);
                    const x = rect.left + ((p.x + 1) / 2) * rect.width;
                    const y = rect.top + ((1 - p.y) / 2) * rect.height;
                    const inside =
                        x > rect.left + 50 && x < rect.right - 50 && y > rect.top + 50 && y < rect.bottom - 50;
                    if (inside && document.elementFromPoint(x, y) === APP.renderer.domElement) return { x, y };
                }
            }
            return null;
        }, S111);
    await page.evaluate(() => {
        APP.viewportManager.setViewportToRange(-3.5, -0.5, 49.5, 51.2);
        APP.viewportManager.recreateTexture();
    });
    await expect.poll(arrowAt, { timeout: 15000 }).not.toBeNull();
    const at = await arrowAt();
    const tooltip = page.locator('#prism-tooltip');
    await page.mouse.move(at.x - 40, at.y - 40);
    await page.mouse.move(at.x, at.y, { steps: 5 });
    // The dispatcher reads one move per 50 ms: the pointer settles on the arrow after the last one
    await page.waitForTimeout(120);
    await page.mouse.move(at.x + 1, at.y);
    await page.waitForTimeout(120);
    await page.mouse.move(at.x, at.y);
    await expect(tooltip).toBeVisible({ timeout: 10000 });
    await expect(tooltip).toContainText(' kn (');
    await expect(tooltip).toContainText('Period:');
    expect(filterKnownErrors(errors)).toEqual([]);
});

test('a spin-off of 2-D fields: the new page draws the IHO S-102 and S-104 files, a stream and a WCS coverage as the app does', async ({
    page,
}) => {
    test.setTimeout(300000);
    let requests = 0;
    let coverages = 0;
    await page.route(`${ERDDAP}/griddap/**`, (route) => {
        requests++;
        const k = decodeURIComponent(route.request().url()).includes(DAYS[1]) ? 1 : 0;
        return route.fulfill({
            body: JSON.stringify(surfaceGriddap(k)),
            headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
        });
    });
    await routeOgc(page);
    page.on('request', (req) => {
        if (req.url().startsWith(`${OGC}/wcs`)) coverages++;
    });
    await page.route('**/data/autoload.json', (route) => route.fulfill({ json: SURFACES_BOOT }));
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
        (names) =>
            typeof APP !== 'undefined' &&
            APP.running &&
            !!APP.spinoffPanel &&
            !document.querySelector('.prism-splash') &&
            names.every((name) => projectManager.getAllDatasets().some((d) => d.name === name)) &&
            projectManager.getActiveDataset()?.dataSpec === 'dem',
        [S102, S104],
        { timeout: 120000 }
    );
    await streamSurfaces(page);
    expect([requests, coverages]).toEqual([2, 1]);

    // The author: an S-102 file imported from disk; the IHO surfaces shown, S-104 selected with its
    // Dec 5-9 forecasts' eye off; the elevation exaggerated (20x up, 50x down). The S-111 currents
    // (vector fields) have their own test.
    const made = await page.evaluate(
        async ({ path, s102, s104 }) => {
            const { Dataset } = await import('./src/project/Dataset.js');
            const { s102Dataset } = await import('./src/modules/iho/surfaces.js');
            const { typeRegistry } = await import('./src/types/TypeRegistry.js');
            const { SpinoffGenerator, leftOut } = await import('./src/ui/generators/SpinoffGenerator.js');
            const meta = { grid: { nLon: 3, nLat: 2 }, bounds: { west: -3, east: -2.9, south: 48.8, north: 48.9 } };
            const imported = new Dataset(
                s102Dataset({
                    name: 'Imported bathymetry',
                    dataSource: { type: 'file', format: 's102', files: ['bathy.json', 'bathy.bin'] },
                    localData: { tiles: [{ meta, data: Float32Array.from([5, 10, 15, 20, 25, 30]) }] },
                    visible: true,
                })
            );
            await APP.layers.create(imported).ready;
            projectManager.addDataset(imported);

            const find = (name) => projectManager.getAllDatasets().find((d) => d.name === name);
            for (const name of [s102, s104]) await APP.layers.get(find(name).id).ready;
            find(s102).setVisible(true);
            const ds = find(s104);
            ds.setVisible(true);
            projectManager.setActiveDataset(ds.id);
            await new Promise((res) => setTimeout(res, 300));
            typeRegistry.get('2d-field').outliner.toggle({ datasetId: ds.id, tileGroup: 'Dec 5-9' });
            APP.setSurfaceExaggeration(20);
            APP.setDepthExaggeration(50);

            const config = APP.spinoffPanel.getSpinoffConfig();
            config.about.title = '2-D fields probe';
            config.about.publishPath = path;
            for (const d of config.datasets) if (d.dataSpec === 'vector-field') d.included = false;
            const html = await new SpinoffGenerator().generate(APP, config);
            const manifest = JSON.parse(
                new DOMParser().parseFromString(html, 'text/html').getElementById('manifest').textContent
            );
            return {
                html,
                leftOut: [...leftOut(APP, config)].map((id) => projectManager.getDataset(id).name),
                fields: manifest.entries.filter((e) => e.type === '2d-field').map((e) => e.name),
                count: manifest.entries.length,
                select: projectManager.getDataset(manifest.select)?.name,
            };
        },
        { path: SURFACES_PUBLISHED, s102: S102, s104: S104 }
    );
    // The disk import keeps its grid only in this page: not exported
    expect(made.leftOut).toEqual(['Imported bathymetry']);
    expect(made.fields).toEqual(SURFACES);
    expect(made.select).toBe(S104);
    const drawn = await readSurfaces(page, SURFACES, 0.3);
    // What the author set took: Dec 5-9 hidden, a frame of each other period's areas drawn
    expect(drawn[S104].tiles.map(([, period, eye, , , shown]) => [period, eye, shown])).toEqual([
        ['Dec 1-5', true, true],
        ['Dec 1-5', true, true],
        ['Dec 1-5', true, true],
        ['Dec 5-9', false, false],
        ['Dec 5-9', false, false],
        ['Dec 5-9', false, false],
        ['Dec 9-12', true, false],
        ['Dec 9-12', true, false],
        ['Dec 9-12', true, false],
    ]);
    // 50x down over 20x up
    expect(drawn[S104].lift[2] / drawn[S104].lift[1]).toBeCloseTo(2.5, 3);
    expect(drawn[S102]).toMatchObject({ visible: true, relief: 'depth', group: 'IHO S-102' });
    expect(drawn[SURFACE]).toMatchObject({ visible: true, relief: 'height', group: 'Remote Streams' });
    expect(drawn[COVERAGE]).toMatchObject({ visible: true, valueRange: { min: 10, max: 118 } });
    // The new page reads the stream from its service, not from what this page cached
    await page.evaluate(async () => {
        const { erddapResponseCache } = await import('./src/data/cache/ERDDAPResponseCache.js');
        await erddapResponseCache.clear();
    });

    const errors = [];
    page.on('pageerror', (err) => errors.push(`PAGE: ${err.message}`));
    page.on('console', (msg) => {
        if (msg.type() === 'error') errors.push(msg.text());
    });
    await page.route(`${APP_BASE}/${SURFACES_PUBLISHED}`, (route) =>
        route.fulfill({ contentType: 'text/html', body: made.html })
    );
    const before = [requests, coverages];
    await page.goto(`${APP_BASE}/${SURFACES_PUBLISHED}`);
    await page.waitForFunction(
        (n) =>
            window.APP?.running &&
            projectManager.getAllDatasets().length === n &&
            !document.getElementById('no-data-message'),
        made.count,
        { timeout: 180000 }
    );
    // Each 2-D field where and as the app draws it, at the same timeline position
    expect(await readSurfaces(page, SURFACES, 0.3)).toEqual(drawn);
    // The stream and the coverage read again from their services, without the Remote Data panel
    expect([requests - before[0], coverages - before[1]]).toEqual([2, 1]);

    // S-104 selected as the author left it: its timeline over its own time; its period folders with the author's eyes
    const shown = await page.evaluate(() => {
        const tp = APP.timelinePanel;
        const ds = projectManager.getActiveDataset();
        const folders = [];
        APP.outlinerPanel.fancytree.visit((node) => {
            if (node.key.startsWith(`${ds.id}_tiles_`)) folders.push([node.title, node.data.visible]);
        });
        const own = ds.fieldMetadata.timeRange;
        return {
            selected: ds.name,
            visible: tp.visible,
            title: tp._headerTitle?.textContent,
            range: [tp.timeRange?.min, tp.timeRange?.max],
            own: [own.min, own.max],
            folders,
        };
    });
    expect(shown).toMatchObject({
        selected: S104,
        visible: true,
        title: `Timeline: ${S104}`,
        folders: [
            ['Dec 1-5 (3)', true],
            ['Dec 5-9 (3)', false],
            ['Dec 9-12 (3)', true],
        ],
    });
    expect(shown.range).toEqual(shown.own);

    // On the globe: the grids drawn on the plane, on the sphere instead
    const globe = await page.evaluate(async (names) => {
        APP.setProjection('spherical');
        await new Promise((res) => setTimeout(res, 300));
        const out = {};
        for (const name of names) {
            const layer = APP.layers.get(projectManager.getAllDatasets().find((d) => d.name === name).id);
            out[name] = layer.tiles.map((t) => [t.surface.sphere.visible, t.surface.planar.visible]);
        }
        return out;
    }, SURFACES);
    expect(globe).toEqual(
        Object.fromEntries(SURFACES.map((name) => [name, drawn[name].tiles.map((t) => [t[5], false])]))
    );
    expect(filterKnownErrors(errors)).toEqual([]);
});

test('a spin-off of Tropical Signals stations: the new page draws them as the app does', async ({ page }) => {
    test.setTimeout(300000);
    await page.route('**/data/TS/converted/ribbon_manifest.json', (route) => route.fulfill({ json: RIBBON }));
    await page.route('**/data/autoload.json', (route) => route.fulfill({ json: STATIONS_BOOT }));
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
        (n) =>
            typeof APP !== 'undefined' &&
            APP.running &&
            !!APP.spinoffPanel &&
            !document.querySelector('.prism-splash') &&
            projectManager.getAllDatasets().filter((d) => d.dataSpec === 'ts-water-column').length === n,
        10 + RIBBON.ribbon.length,
        { timeout: 120000 }
    );

    // The author: La Spezia shown and selected, its depths blended (linear); Qawra shown at 0.6; a
    // projected station shown; the depths exaggerated 50x
    const made = await page.evaluate(
        async ({ path, spezia, qawra, ancona }) => {
            const { createBridgeForDataset } = await import('./src/ui/bridges/ControlBridges.js');
            const { SpinoffGenerator, leftOut } = await import('./src/ui/generators/SpinoffGenerator.js');
            const find = (name) => projectManager.getAllDatasets().find((d) => d.name === name);
            for (const name of [spezia, qawra, ancona]) find(name).setVisible(true);
            createBridgeForDataset(APP, find(spezia)).applyValue('ts_render_mode', 'linear');
            createBridgeForDataset(APP, find(qawra)).applyValue('ts_opacity', 0.6);
            projectManager.setActiveDataset(find(spezia).id);
            await new Promise((res) => setTimeout(res, 300));
            APP.setDepthExaggeration(50);

            const config = APP.spinoffPanel.getSpinoffConfig();
            config.about.title = 'Stations probe';
            config.about.publishPath = path;
            const html = await new SpinoffGenerator().generate(APP, config);
            const manifest = JSON.parse(
                new DOMParser().parseFromString(html, 'text/html').getElementById('manifest').textContent
            );
            return {
                html,
                leftOut: [...leftOut(APP, config)],
                stations: manifest.entries.filter((e) => e.type === 'ts-water-column').length,
                count: manifest.entries.length,
                select: projectManager.getDataset(manifest.select)?.name,
            };
        },
        { path: STATIONS_PUBLISHED, spezia: SPEZIA, qawra: QAWRA, ancona: ANCONA }
    );
    // Stations read their bundled files: none is left out
    expect(made.leftOut).toEqual([]);
    expect(made.stations).toBe(13);
    expect(made.select).toBe(SPEZIA);
    const drawn = await readStations(page, 0.3);
    expect(drawn.filter((row) => row[7]).map((row) => row[0])).toEqual([ANCONA, SPEZIA, QAWRA]);
    const folders = await stationFolders(page);
    expect(folders.map(([title, , icon]) => [title, icon])).toEqual(
        expect.arrayContaining([
            ['Projections', '🎀'],
            ['Italy', '🇮🇹'],
            ['Malta', '🇲🇹'],
            ['Morocco', '🇲🇦'],
        ])
    );
    const probe = await probeColumn(page, SPEZIA);
    expect(probe.samples.length).toBeGreaterThan(0);

    const errors = [];
    page.on('pageerror', (err) => errors.push(`PAGE: ${err.message}`));
    page.on('console', (msg) => {
        if (msg.type() === 'error') errors.push(msg.text());
    });
    await page.route(`${APP_BASE}/${STATIONS_PUBLISHED}`, (route) =>
        route.fulfill({ contentType: 'text/html', body: made.html })
    );
    await page.goto(`${APP_BASE}/${STATIONS_PUBLISHED}`);
    await page.waitForFunction(
        (n) =>
            window.APP?.running &&
            projectManager.getAllDatasets().length === n &&
            !document.getElementById('no-data-message'),
        made.count,
        { timeout: 180000 }
    );
    // Each station where and as the app draws it, at the same timeline position
    expect(await readStations(page, 0.3)).toEqual(drawn);
    // Its Outliner folders (countries with their flags, the projected stations) as in the app
    expect(await stationFolders(page)).toEqual(folders);
    // Data Analysis's probe meets the same values down La Spezia's column
    expect(await probeColumn(page, SPEZIA)).toEqual(probe);

    // La Spezia selected as the author left it: its timeline over its own span, its controls as set
    const spezia = await page.evaluate((name) => {
        const ds = projectManager.getAllDatasets().find((d) => d.name === name);
        const period = Object.values(ds.tsMetadata.hierarchy).find((p) => p.layerIndex === 2);
        return {
            span: [ds.tsMetadata.timeRange.min, ds.tsMetadata.timeRange.max],
            period: { label: period.label, range: [period.firstEpoch * 1000, period.lastEpoch * 1000] },
        };
    }, SPEZIA);
    expect(await timelineShown(page)).toEqual({ visible: true, title: `Timeline: TS – ${SPEZIA}`, range: spezia.span });
    expect(await stationControls(page)).toEqual({ Interpolation: 'Linear', Opacity: '1' });
    // One of its periods clicked: the timeline over that period
    await clickRow(page, spezia.period.label);
    await expect
        .poll(() => timelineShown(page))
        .toEqual({ visible: true, title: `Timeline: TS – ${spezia.period.label}`, range: spezia.period.range });
    // Qawra: its own opacity in its controls
    await clickRow(page, QAWRA);
    await expect.poll(() => stationControls(page)).toEqual({ Interpolation: 'Nearest', Opacity: '0.6' });
    // The stations' group: one timeline over all of them
    await clickRow(page, 'CIESM Tropical Signals');
    await expect
        .poll(() =>
            page.evaluate(() => [
                projectManager.activeGroupChildren?.length,
                APP.timelinePanel._headerTitle?.textContent,
            ])
        )
        .toEqual([13, 'Timeline: CIESM Tropical Signals — 13 stations']);

    // On the globe: no column (stations are planar only)
    const columns = await page.evaluate(async () => {
        const stations = projectManager.getAllDatasets().filter((d) => d.dataSpec === 'ts-water-column');
        const shown = () => stations.filter((d) => APP.layers.get(d.id).mesh.visible).length;
        const planar = shown();
        APP.setProjection('spherical');
        await new Promise((res) => setTimeout(res, 300));
        return [planar, shown()];
    });
    expect(columns).toEqual([3, 0]);
    expect(filterKnownErrors(errors)).toEqual([]);
});

test('a spin-off of vector features, WMS and SOS: the new page draws them as the app does', async ({ page }) => {
    // 3.6 min alone; past 5 min with three heavy tests at once.
    test.setTimeout(600000);
    const asked = { rest: 0, wfs: 0, wms: 0, sos: 0 };
    await page.route(`${REST}**`, (route) => {
        asked.rest++;
        return route.fulfill({
            body: JSON.stringify(QUAKES),
            headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
        });
    });
    await routeOgc(page);
    page.on('request', (req) => {
        const service = req.url().startsWith(OGC) && new URL(req.url()).pathname.slice(1);
        if (service in asked) asked[service]++;
    });
    await page.route('**/data/autoload.json', (route) => route.fulfill({ json: FEATURES_BOOT }));
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
        () =>
            typeof APP !== 'undefined' &&
            APP.running &&
            !!APP.spinoffPanel &&
            !document.querySelector('.prism-splash') &&
            projectManager.getAllDatasets().filter((d) => d.dataSpec === 'vector-features').length === 36 &&
            projectManager.getActiveDataset()?.dataSpec === 'dem',
        null,
        { timeout: 120000 }
    );

    // The author: a WMS draped on GEBCO and one on its own plane at half opacity, a WFS feature type
    // recoloured with larger points, SOS stations with larger points (as the Remote Data panel imports
    // them), an earthquake catalogue from a REST service and the same catalogue saved to their disk
    // (Convert to Static › Download); Mascle's active normal faults hidden, its reverse ones
    // recoloured; the catalogue selected, its Shockwaves on PREM over 30
    const made = await page.evaluate(
        async ({ ogc, rest, quakes, path }) => {
            const { Dataset } = await import('./src/project/Dataset.js');
            const { eventBus } = await import('./src/utils/EventBus.js');
            const { RemoteDataEvents } = await import('./src/ui/panels/RemoteDataPanel.js');
            const { createBridgeForDataset } = await import('./src/ui/bridges/ControlBridges.js');
            const { SpinoffGenerator, leftOut } = await import('./src/ui/generators/SpinoffGenerator.js');
            for (const ds of projectManager.getAllDatasets()) await APP.layers.get(ds.id)?.ready;
            const imported = async (options) => {
                const ds = new Dataset(structuredClone(options));
                eventBus.emit(RemoteDataEvents.DATASET_IMPORTED, { dataset: ds, schema: null });
                projectManager.addDataset(ds);
                await APP.layers.get(ds.id)?.ready;
                return createBridgeForDataset(APP, ds);
            };
            await imported({
                ...ogc.wms.a,
                name: 'WMS draped',
                dataSource: { type: 'wms' },
                wmsMetadata: { ...ogc.wms.a.wmsMetadata, drapeOnTerrain: true, activeTime: '2025-01-01' },
            });
            (await imported({ ...ogc.wms.b, dataSource: { type: 'wms' } })).applyValue('opacity', 0.5);
            const wfs = await imported({ ...ogc.wfs.a, dataSpec: 'vector-features', dataSource: { type: 'wfs' } });
            wfs.applyValue('wfs_color', 0x33cc66);
            wfs.applyValue('wfs_point_size', 12);
            (await imported({ ...ogc.sos.a, dataSource: { type: 'sos' } })).applyValue('sos_point_size', 20);
            const catalogue = (name, dataSource) =>
                new Dataset({
                    name,
                    dataSpec: 'vector-features',
                    dataSource,
                    dataMetadata: {
                        colorQuantified: true,
                        geoTectonicLayer: name,
                        remoteQuery: { type: 'rest-api', baseUrl: rest, requests: [{ label: 'all', params: {} }] },
                    },
                });
            const catalog = catalogue('Quakes', { type: 'remote' });
            const onDisk = catalogue('Quakes on disk', { type: 'file', format: 'geojson', path: 'Quakes.geojson' });
            onDisk._geoJsonFeatures = quakes.features;
            for (const ds of [catalog, onDisk]) {
                await APP.layers.create(ds).ready;
                projectManager.addDataset(ds);
            }
            const mascle = (layer) =>
                projectManager.getAllDatasets().find((d) => d.dataMetadata.geoTectonicLayer === layer);
            mascle('TA_Failles_Normales').setVisible(false);
            createBridgeForDataset(APP, mascle('TA_Failles_Inverses')).applyValue('layer_color', '#33cc66');
            projectManager.setActiveDataset(catalog.id);
            await new Promise((res) => setTimeout(res, 300));
            const row = document.getElementById('quake-shockwave-toggle');
            const prem = row.querySelector('input[name="quake-mode"][value="1"]');
            prem.checked = true;
            prem.dispatchEvent(new Event('change'));
            const propagation = row.querySelector('.ripple-radius');
            propagation.value = 30;
            propagation.dispatchEvent(new Event('input'));

            const make = async (untick = []) => {
                const config = APP.spinoffPanel.getSpinoffConfig();
                config.about.title = 'Features probe';
                config.about.publishPath = path;
                for (const d of config.datasets) if (untick.includes(d.id)) d.included = false;
                const html = await new SpinoffGenerator().generate(APP, config);
                const manifest = JSON.parse(
                    new DOMParser().parseFromString(html, 'text/html').getElementById('manifest').textContent
                );
                const count = (type) => manifest.entries.filter((e) => e.type === type).length;
                return {
                    html,
                    leftOut: [...leftOut(APP, config)].map((id) => projectManager.getDataset(id).name).sort(),
                    count: manifest.entries.length,
                    types: [count('vector-features'), count('wms'), count('sos')],
                    select: projectManager.getDataset(manifest.select)?.name,
                    shockwaves: manifest.spinoff.timeline.shockwaves,
                };
            };
            const gebco = projectManager.getAllDatasets().find((d) => d.dataSpec === 'dem').id;
            return { ...(await make()), withoutGebco: (await make([gebco])).leftOut };
        },
        { ogc: OGC_DATASETS, rest: REST, quakes: QUAKES, path: FEATURES_PUBLISHED }
    );
    // The catalogue on the author's disk is read only by their app: not exported
    expect(made.leftOut).toEqual(['Quakes on disk']);
    // Without GEBCO no elevation DEM is left to drape the WMS on
    expect(made.withoutGebco).toEqual(['Quakes on disk', 'WMS draped']);
    // Mascle's 36 layers, the WFS feature type and the catalogue; two WMS; the stations
    expect(made.types).toEqual([38, 2, 1]);
    expect(made.select).toBe('Quakes');
    expect(made.shockwaves).toEqual({ shockwavesEnabled: true, shockwaveMode: 1, rippleRadius: 30 });

    // SOS sets the timeline's range when its series come in: the catalogue selected again once they did
    await featuresIn(page);
    await page.evaluate(() => projectManager.setActiveDataset(projectManager.getActiveDataset().id));
    const { 'Quakes on disk': onDisk, ...drawn } = await readFeatureLayers(page, 0.5);
    expect(onDisk.features).toBe(5);
    const appTimeline = await timelineShown(page);
    const appRows = await featureRows(page, './', ['WFS a', 'Quakes']);
    expect(appRows).toEqual([10, 5]);

    const errors = [];
    page.on('pageerror', (err) => errors.push(`PAGE: ${err.message}`));
    page.on('console', (msg) => {
        if (msg.type() === 'error') errors.push(msg.text());
    });
    await page.route(`${APP_BASE}/${FEATURES_PUBLISHED}`, (route) =>
        route.fulfill({ contentType: 'text/html', body: made.html })
    );
    const before = { ...asked };
    await page.goto(`${APP_BASE}/${FEATURES_PUBLISHED}`);
    await page.waitForFunction(
        (n) =>
            window.APP?.running &&
            projectManager.getAllDatasets().length === n &&
            !document.getElementById('no-data-message'),
        made.count,
        { timeout: 180000 }
    );
    // The catalogue selected as the author left it, its Shockwaves as they set them
    expect(await page.evaluate(() => projectManager.getActiveDataset()?.name)).toBe('Quakes');
    expect(await shockwavesShown(page)).toEqual({ shown: 'flex', on: true, model: '1', propagation: '30' });
    await featuresIn(page);
    // No "Data Not Loaded": every dataset on the page reads its data
    expect(await page.locator('.prism-dialog-overlay').count()).toBe(0);
    // The services asked again, without the Remote Data panel
    expect([asked.rest, asked.wfs, asked.sos].map((n, i) => n - [before.rest, before.wfs, before.sos][i])).toEqual([
        1, 1, 3,
    ]);
    expect(asked.wms).toBeGreaterThan(before.wms);
    await clickRow(page, 'Quakes');
    // Each layer where and as the app draws it, at the same timeline position
    expect(await readFeatureLayers(page, 0.5)).toEqual(drawn);
    expect(await timelineShown(page)).toEqual(appTimeline);
    expect(await featureRows(page, `../../${RELEASE}`, ['WFS a', 'Quakes'])).toEqual(appRows);

    // The pointer over a station, then over a quake, the other layers hidden: their tooltips
    await page.evaluate(() => {
        APP.timelineAnimator.setProgress(1);
        for (const ds of projectManager.getAllDatasets()) {
            if (['vector-features', 'wms'].includes(ds.dataSpec) && ds.name !== 'Quakes') ds.setVisible(false);
        }
    });
    const tooltip = page.locator('#prism-tooltip');
    const station = await pointAt(page, 'SOS a');
    expect(station).not.toBeNull();
    await pointTo(page, station);
    await expect(tooltip).toBeVisible({ timeout: 10000 });
    await expect(tooltip).toContainText('Station:');
    await page.mouse.move(5, 5);
    await page.evaluate(() => {
        for (const ds of projectManager.getAllDatasets()) if (ds.dataSpec === 'sos') ds.setVisible(false);
    });
    const quake = await pointAt(page, 'Quakes');
    expect(quake).not.toBeNull();
    await pointTo(page, quake);
    await expect(tooltip).toBeVisible({ timeout: 10000 });
    await expect(tooltip).toContainText('Depth:');
    await expect(tooltip).toContainText('Mag');
    expect(filterKnownErrors(errors)).toEqual([]);
});
