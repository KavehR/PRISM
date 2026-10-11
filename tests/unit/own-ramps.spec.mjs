/**
 * Ramps and tooltips read each dataset's own data (H10): an earthquake
 * dataset colours its dots — both projections — its tooltip swatch and the
 * Gradient Editor by its own magnitude ramp (dataMetadata.gradientStops,
 * saved), without touching another's; current tooltips are headed by the
 * dataset's name and give speeds in its own unit (IHO S-111: knots); track
 * tooltips take units from the import profile, none when it names none.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__own-ramps-harness.html`;
const IMPORTS = {
    three: '../../libs/three.js-master/build/three.module.min.js',
    'three/addons/': '../../libs/three.js-master/examples/jsm/',
};

test.describe.configure({ timeout: 120000 });

test.beforeEach(async ({ page }) => {
    await page.route(HARNESS_URL, (route) =>
        route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html><meta charset="utf-8"><script type="importmap">${JSON.stringify({ imports: IMPORTS })}</script>`,
        })
    );
    await page.goto(HARNESS_URL);
});

const quakes = (name, extra = {}) => ({
    name,
    dataSpec: 'vector-features',
    dataMetadata: { colorQuantified: true, geoTectonicLayer: 'USGS_Global_Earthquakes', ...extra },
    localData: {
        geomType: 'Point',
        features: [
            {
                type: 'Feature',
                properties: { mag: 5, Depth: 10, time: 1 },
                geometry: { type: 'Point', coordinates: [6, 43] },
            },
            {
                type: 'Feature',
                properties: { mag: 9, Depth: 40, time: 2 },
                geometry: { type: 'Point', coordinates: [20, 40] },
            },
        ],
    },
    visualization: { visible: true, projection: 'planar' },
});

test('earthquakes take their colours from their own magnitude ramp', async ({ page }) => {
    const r = await page.evaluate(
        async ({ a, b }) => {
            const THREE = await import('three');
            const { Dataset } = await import('../../src/project/Dataset.js');
            const { LayerList } = await import('../../src/layers/LayerList.js');
            const { typeRegistry } = await import('../../src/types/TypeRegistry.js');
            const conf = await import('../helpers/layer-conformance.mjs');
            const h = conf.createHarness();
            h.state.view = conf.makeView([0, 32, 36, 50]);
            const list = new LayerList(h.host);
            const add = async (options) => {
                const layer = list.create(new Dataset(structuredClone(options)));
                await layer.ready;
                layer.renderer.setTimeProgress(1);
                return layer;
            };
            const hex = (rgb) =>
                '#' +
                [...rgb]
                    .map((v) =>
                        Math.round(v * 255)
                            .toString(16)
                            .padStart(2, '0')
                    )
                    .join('');
            const l = (layer) => layer.renderer.layers.values().next().value;
            // Dot colours, planar and globe, of the layer's quakes (M5, M9)
            const dots = (layer) =>
                ['meshPoints', 'spherePoints'].map((k) => {
                    const c = l(layer)[k].geometry.attributes.color.array;
                    return [hex(c.slice(0, 3)), hex(c.slice(3, 6))];
                });
            // The hover tooltip of the M5 quake, seen from above: its swatch colour
            const cam = new THREE.OrthographicCamera(-1.5, 1.5, 1.5, -1.5, 0.1, 1000);
            cam.position.set(0, 100, 0);
            cam.up.set(0, 0, -1);
            cam.lookAt(0, 0, 0);
            cam.updateProjectionMatrix();
            cam.updateMatrixWorld();
            const rect = { left: 0, top: 0, width: 400, height: 400 };
            const swatch = (layer) => {
                const mesh = l(layer).meshPoints;
                mesh.updateMatrixWorld(true);
                const p = new THREE.Vector3().fromBufferAttribute(mesh.geometry.attributes.position, 0);
                p.applyMatrix4(mesh.matrixWorld).project(cam);
                const event = { clientX: ((1 + p.x) / 2) * 400, clientY: ((1 - p.y) / 2) * 400 };
                const html = layer.hoverPick(event, cam, rect)?.html || '';
                return html.match(/font-weight:bold;color:(#[0-9a-f]{6})/)?.[1] ?? null;
            };

            const qa = await add(a);
            const qb = await add(b);
            const out = {
                settings: { ...qa.gradient?.settings },
                start: { a: dots(qa), b: dots(qb), swatch: swatch(qa) },
            };
            // The Gradient Editor shows A's own ramp
            let shown = null;
            const app = { layers: list, loadGradientForDEM: (g) => (shown = g) };
            out.editorShowsOwn =
                typeRegistry.get('vector-features').loadGradient(app, qa.dataset) && shown === qa.gradient;
            // An edit of A: its dots on both projections and its swatch follow, it is kept; B keeps its own
            qa.gradient.setGradientStops([
                { position: 0, color: '#000000' },
                { position: 1, color: '#ff0000' },
            ]);
            out.edited = {
                a: dots(qa),
                b: dots(qb),
                swatch: swatch(qa),
                saved: qa.dataset.dataMetadata.gradientStops,
            };
            list.clear();
            return out;
        },
        {
            a: quakes('Quakes A'),
            // A saved dataset: its own ramp, black to white
            b: quakes('Quakes B', {
                gradientStops: [
                    { position: 0, color: '#000000' },
                    { position: 1, color: '#ffffff' },
                ],
            }),
        }
    );
    expect(r.settings).toEqual({ normMin: 4, normMax: 9, title: 'Magnitude (Richter)', unit: 'M', unitBefore: true });
    // M5 = 0.2 of the M4–M9 ramp (yellow by default), M9 its end
    expect(r.start).toEqual({
        a: [
            ['#ffff33', '#990019'],
            ['#ffff33', '#990019'],
        ],
        b: [
            ['#333333', '#ffffff'],
            ['#333333', '#ffffff'],
        ],
        swatch: '#ffff33',
    });
    expect(r.editorShowsOwn).toBe(true);
    expect(r.edited).toEqual({
        a: [
            ['#330000', '#ff0000'],
            ['#330000', '#ff0000'],
        ],
        b: r.start.b,
        swatch: '#330000',
        saved: [
            { position: 0, color: '#000000' },
            { position: 1, color: '#ff0000' },
        ],
    });
});

test('current tooltips: the dataset name heads them, speeds in its own unit', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const THREE = await import('three');
        await import('../../src/modules/iho/index.js');
        const { Dataset } = await import('../../src/project/Dataset.js');
        const { createVectorFieldLayer } = await import('../../src/layers/VectorFieldLayer.js');
        const host = {
            scene: new THREE.Scene(),
            projection: () => 'planar',
            view: () => ({ lonMin: -10, lonMax: 10, latMin: 30, latMax: 50, scaleX: 2, scaleZ: 2 }),
        };
        const grid = (speed) => ({
            name: 'g',
            meta: {
                grid: { nLon: 2, nLat: 2 },
                time: { steps: 1, first: null },
                bounds: { west: 0, east: 1, south: 40, north: 41 },
                speed: { max: speed },
                noDataValue: -9999,
            },
            speed: new Float32Array(4).fill(speed),
            direction: new Float32Array(4).fill(90),
        });
        const tooltip = async (name, speed, dataSource, dataMetadata = {}) => {
            const ds = new Dataset({
                name,
                dataSpec: 'vector-field',
                dataSource,
                dataMetadata,
                localData: { grids: [grid(speed)] },
            });
            const layer = createVectorFieldLayer(ds, host);
            await layer.ready;
            const mesh = layer.hoverTargets({ params: { Line: {} } }, 1)[0];
            const html = mesh ? layer.hoverInfo({ object: mesh, index: 0 }, {}) : '';
            layer.dispose();
            const text = String(html)
                .replace(/<[^>]+>/g, ' ')
                .replace(/\s+/g, ' ')
                .trim();
            return {
                header: text.split(' Time:')[0],
                speed: text.match(/Speed: (.*?) Direction:/)?.[1],
                unit: ds.dataMetadata.unit,
            };
        };
        return {
            s111: await tooltip('Brittany currents', 1.5, { type: 'file', format: 's111' }),
            currents: await tooltip('MEDSEA currents', 0.5, { type: 'grid-files', format: 'currents' }),
            stream: await tooltip('Streamed currents', 0.5, { type: 'remote' }, { unit: 'm s-1' }),
            unknown: await tooltip('Plain currents', 0.5, { type: 'file' }),
        };
    });
    expect(r).toEqual({
        s111: { header: 'Brittany currents', speed: '1.50 kn (0.77 m/s)', unit: 'kn' },
        currents: { header: 'MEDSEA currents', speed: '0.50 m/s (1.0 kn)', unit: 'm/s' },
        stream: { header: 'Streamed currents', speed: '0.50 m/s (1.0 kn)', unit: 'm s-1' },
        unknown: { header: 'Plain currents', speed: '0.50', unit: '' },
    });
});

test('track tooltips take units from the import profile, none when it names none', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const { createTrackingTooltipProvider } = await import('../../src/ui/providers/TrackingTooltipProvider.js');
        const { resolveTrackProfile, NEUTRAL_TRACK_PROFILE } = await import('../../src/data/import/trackProfiles.js');
        const rowsOf = (profile) => {
            const points = { visible: true, userData: {} };
            const tr = {
                dataLoaded: true,
                root: { visible: true },
                inFrame: () => true,
                positionDots: { a: { points, geometry: { drawRange: { count: 1 } } } },
                dataLoader: {
                    profile,
                    individualColors: {},
                    dataByIndividual: {
                        a: {
                            deviceId: 'D1',
                            records: [{ timestamp: 0, lat: 40, lon: 5, alt: 12.3, speed: 4.5, direction: 90 }],
                        },
                    },
                },
            };
            const provider = createTrackingTooltipProvider(null, () => [tr]);
            provider.getTargets({ params: { Points: {} } }, 1);
            const html = provider.onHit({ object: points, index: 0, point: null });
            const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
            return ['Alt', 'Speed', 'Dir'].map((k) => text.match(new RegExp(`${k}: (\\S+(?: [^\\s:]+)?) `))?.[1]);
        };
        return {
            hms: rowsOf(await resolveTrackProfile('hms-seabirds')),
            neutral: rowsOf(NEUTRAL_TRACK_PROFILE),
        };
    });
    expect(r).toEqual({
        hms: ['12.3 m', '4.5 km/h', '90.0°'],
        neutral: ['12.3', '4.5', '90.0°'],
    });
});
