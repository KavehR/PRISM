/**
 * H17b: one no-data rule. Loaders hand NaN — CF packing undone (cf.cfUnpack),
 * ERDDAP's null cells, a GeoTIFF's declared no-data — and each renderer turns
 * NaN into its own form when it uploads: volume texels (0 = no data, real
 * values from TEXEL_MIN), a 2-D field's no-data value, no arrow or particle,
 * a hole in a DEM where a tile is missing.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__no-data-harness.html`;
const IMPORTS = {
    three: '../../libs/three.js-master/build/three.module.min.js',
    'three/addons/': '../../libs/three.js-master/examples/jsm/',
};

test.beforeEach(async ({ page }) => {
    await page.route(HARNESS_URL, (route) =>
        route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html><meta charset="utf-8"><script type="importmap">${JSON.stringify({ imports: IMPORTS })}</script>`,
        })
    );
    await page.goto(HARNESS_URL);
});

test('CF packing undone: fill, missing values and out-of-range cells are NaN', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const { cfUnpack } = await import('../../src/data/cf.js');
        // Fill, a value, a value, missing_value, above no upper bound, NaN, below valid_min
        const packed = Float32Array.from([-30000, 100, 5000, 7777, 40000, NaN, -25000]);
        cfUnpack(packed, { scale: 0.001, offset: 20, fill: -30000, missing: [7777], valid: [-20000, null] });
        // A float fill compares as stored (float32), as it reaches the loaders
        const floatFill = cfUnpack(Float32Array.from([-9.96921e36, 1.5]), { fill: -9.96921e36 });
        return {
            packed: Array.from(packed, (v) => (Number.isNaN(v) ? 'NaN' : +v.toFixed(4))),
            floatFill: Array.from(floatFill, String),
        };
    });
    expect(r.packed).toEqual(['NaN', 20.1, 25, 'NaN', 60, 'NaN', 'NaN']);
    expect(r.floatFill).toEqual(['NaN', '1.5']);
});

test('ERDDAP: a missing (null) cell is NaN in every parse, never 0', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const { ERDDAPStreamLoader } = await import('../../src/data/loaders/ERDDAPStreamLoader.js');
        const loader = new ERDDAPStreamLoader();
        const table = (names, rows) => ({ table: { columnNames: names, rows } });
        const t = '2020-01-01T00:00:00Z';
        const slice = loader._parseSlice(
            table(
                ['time', 'latitude', 'longitude', 'sst'],
                [
                    [t, 1, 1, null],
                    [t, 1, 2, 3],
                ]
            ),
            'sst'
        );
        const volume = loader._parseVolume(
            table(
                ['time', 'depth', 'latitude', 'longitude', 'temp'],
                [
                    [t, 0, 1, 1, null],
                    [t, 0, 1, 2, 0],
                ]
            ),
            'temp'
        );
        const currents = loader._parseCurrentsSurface(
            table(
                ['time', 'latitude', 'longitude', 'u', 'v'],
                [
                    [t, 1, 1, null, null],
                    [t, 1, 2, 0, 0.5],
                ]
            ),
            ['u', 'v']
        );
        const s = (a) => Array.from(a, String);
        return { slice: s(slice.values), volume: s(volume.values), u: s(currents.u), v: s(currents.v) };
    });
    expect(r).toEqual({
        slice: ['NaN', '3'],
        volume: ['NaN', '0'],
        u: ['NaN', '0'],
        v: ['NaN', '0.5'],
    });
});

test('volume texels: no data 0, the lowest value TEXEL_MIN, every volume source', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const { TEXEL_MIN } = await import('../../src/utils/volumeTexels.js');
        const { scaleVolume } = await import('../../src/data/loaders/RemoteVolumeLoader.js');
        const { normalisedValues } = await import('../../src/layers/VolumeLayer.js');
        const { MEDSEAFrameCache } = await import('../../src/data/loaders/MEDSEALoader.js');
        const info = { nLon: 3, nLat: 1, nDepth: 1, lats: [0], lons: [0, 1, 2], depths: [0] };
        const stream = scaleVolume(Float32Array.from([NaN, 10, 22]), info, 10, 12);
        const bin = normalisedValues(Float32Array.from([NaN, 5, 15])).values;
        const medsea = new MEDSEAFrameCache('x/', {
            totalFrames: 1,
            valueRange: { min: 10, max: 22 },
            fillValue: -999,
            bytesPerFrame: 12,
            grid: { nx: 3, ny: 1, nz: 1 },
        })._normalise(Float32Array.from([-999, 10, 22]));
        return { TEXEL_MIN, all: [stream, bin, medsea].map((a) => Array.from(a)) };
    });
    expect(r.TEXEL_MIN).toBe(0.001);
    for (const texels of r.all) {
        expect(texels[0]).toBe(0);
        expect(texels[1]).toBeCloseTo(0.001, 6);
        expect(texels[2]).toBeCloseTo(1, 6);
    }
});

test('a packed DAP2 volume is unpacked before it becomes texels', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const { fetchRemoteVolume } = await import('../../src/data/loaders/RemoteVolumeLoader.js');
        const base = 'https://dap.test/hycom';
        const ascii = (name, values) => `${name}[${values.length}]\n${values.join(', ')}\n`;
        const origFetch = window.fetch;
        window.fetch = async (input) => {
            const u = decodeURIComponent(String(input));
            if (u.endsWith('?time')) return new Response(ascii('time', [0]));
            if (u.endsWith('?lat')) return new Response(ascii('lat', [10]));
            if (u.endsWith('?lon')) return new Response(ascii('lon', [20, 21, 22]));
            // water_temp: Int16 × 0.001 + 20, fill -30000
            if (u.includes('?water_temp'))
                return new Response('water_temp.water_temp[1][1][1][3]\n[0][0][0], -30000, -10000, 2000\n');
            return new Response('', { status: 404 });
        };
        try {
            const volume = await fetchRemoteVolume(
                {
                    loader: 'opendap',
                    serverUrl: base,
                    datasetId: base,
                    variable: 'water_temp',
                    times: ['2020-01-01T00:00:00Z'],
                    depthValues: [0],
                    depthIndices: [0],
                    depthStride: 1,
                    lat: { min: 10, max: 10 },
                    lon: { min: 20, max: 22 },
                    strides: { lat: 1, lon: 1 },
                    ascending: { lat: true, lon: true, depth: true },
                    range: { min: 10, max: 22 },
                    axes: { lat: 'lat', lon: 'lon', depth: 'depth', time: 'time' },
                    timeAxis: { timeEpochMs: Date.UTC(2020, 0, 1), timeUnitMs: 3600000 },
                    cf: { scale: 0.001, offset: 20, fill: -30000 },
                },
                { loaderOptions: { requestDelayMs: 0 } }
            );
            return Array.from(volume.frames[0].data);
        } finally {
            window.fetch = origFetch;
        }
    });
    // fill → no data; 10 °C (−10000 packed) → the lowest texel; 22 °C (2000) → 1
    expect(r[0]).toBe(0);
    expect(r[1]).toBeCloseTo(0.001, 6);
    expect(r[2]).toBeCloseTo(1, 6);
});

test('a GeoTIFF’s declared no-data is NaN', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const { _normalizeToFloat32 } = await import('../../src/data/decoders/GeoTIFFDecoder.js');
        return Array.from(_normalizeToFloat32(Int16Array.from([-32768, 5]), -32768), String);
    });
    expect(r).toEqual(['NaN', '5']);
});

test('a 2-D field naming no no-data value: NaN is no data, every real value counts', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const THREE = await import('three');
        const { Dataset } = await import('../../src/project/Dataset.js');
        const { LayerList } = await import('../../src/layers/LayerList.js');
        const host = {
            scene: new THREE.Scene(),
            projection: () => 'planar',
            view: () => ({ lonMin: 0, lonMax: 20, latMin: 30, latMax: 50, scaleX: 2, scaleZ: 2 }),
            exaggeration: () => ({ surface: 1, depth: 1 }),
        };
        // A trench deeper than -9999 m beside a missing cell
        const ds = new Dataset({
            name: 'trench',
            dataSpec: '2d-field',
            fieldMetadata: { relief: 'flat' },
            visualization: { visible: true, opacity: 1 },
            localData: {
                tiles: [
                    {
                        meta: { grid: { nLon: 2, nLat: 2 }, bounds: { west: 5, east: 15, south: 35, north: 45 } },
                        data: Float32Array.from([NaN, -10500, -50, 0]),
                    },
                ],
            },
        });
        const list = new LayerList(host);
        const layer = list.create(ds);
        await layer.ready;
        const tile = layer.tiles[0];
        const out = { noData: tile.noData, frame: Array.from(tile.surface.frame), range: ds.fieldMetadata.valueRange };
        list.clear();
        return out;
    });
    expect(r.noData).toBeLessThan(-3e38);
    expect(r.frame[0]).toBeLessThan(-3e38);
    expect(r.frame.slice(1)).toEqual([-10500, -50, 0]);
    expect(r.range).toEqual({ min: -10500, max: 0 });
});

test('a NaN speed is no data for the particles', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const { S111ParticleLayer } = await import('../../src/rendering/renderers/S111ParticleLayer.js');
        const field = (speed) => ({
            _bounds: { west: 0, east: 1, south: 0, north: 1 },
            _nLon: 2,
            _nLat: 2,
            _step: 0,
            _frameSize: 4,
            _noData: -9999,
            _speed: Float32Array.from(speed),
            _direction: new Float32Array(4).fill(90),
        });
        const sample = (speed) => S111ParticleLayer.prototype._sampleVelocity.call(field(speed), 0.5, 0.5);
        return { valid: sample([1, 1, 1, 1]), nan: sample([NaN, 1, 1, 1]), noData: sample([-9999, 1, 1, 1]) };
    });
    expect(r.valid.u).toBeCloseTo(1, 6);
    expect(r.nan).toBeNull();
    expect(r.noData).toBeNull();
});

test('DEM: a missing tile shows its parent, or a hole when it has none (loading stays flat)', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const { DEMTileRenderer } = await import('../../src/rendering/renderers/DEMTileRenderer.js');
        const P = DEMTileRenderer.prototype;
        const ts = 256;
        const meta = { width: 512, height: 256, minX: -180, maxY: 90, resX: 360 / 512, resY: -180 / 256 };
        /** A z1 view of the 2 × 2 tiles of a pyramid, all missing (404) */
        function fixture(cachedParent) {
            const atlas = new Map();
            const uploads = [];
            const cache = new Map(cachedParent ? [['dem/0/0/0', { floatData: new Float32Array(ts * ts) }]] : []);
            return {
                useAtlas: true,
                tileSize: ts,
                planeSize: 512,
                zoom: 1,
                maxZoom: 1,
                offset: { x: 0, y: 0 },
                metadata: meta,
                alignmentOffset: { x: 0, y: 0 },
                options: { folder: 'dem' },
                _latticeAlignedPan: false,
                _planarSegments: 511,
                _snapMosaicOrigin: P._snapMosaicOrigin,
                _mod: P._mod,
                _findParentInAtlas: P._findParentInAtlas,
                _noDataLayer: P._noDataLayer,
                trackDisposable: P.trackDisposable,
                _disposables: [],
                _tileAtlas: {
                    tileToLayer: atlas,
                    textures: [],
                    getLayer: (key) => atlas.get(key) ?? -1,
                    upload(key, data) {
                        uploads.push({ key, nan: data.every(Number.isNaN) });
                        atlas.set(key, atlas.size + 10);
                        return atlas.get(key);
                    },
                },
                tileCache: { cache, get: (k) => cache.get(k), delete: (k) => cache.delete(k) },
                _failedTiles: new Set(['dem/1/0/0', 'dem/1/1/0', 'dem/1/0/1', 'dem/1/1/1']),
                _validBoundsZoom: 1,
                _vExists: true,
                _vTxMin: 0,
                _vTxMax: 1,
                _vTyMin: 0,
                _vTyMax: 1,
                _atlasLayerMap: null,
                _mosaicScaleZoom: -1,
                _mosaicScaleCached: 0,
                _renderedOffset: null,
                _atlasFilled: 0,
                _targetLocked: false,
                _atlasCommitDirty: false,
                _disposed: false,
                planeMaterial: {
                    uniforms: {
                        visibleTileCount: { value: { x: 0, y: 0 } },
                        tileOrigin: { value: { x: 0, y: 0 } },
                        tileMap: { value: null },
                        tileSize: { value: 0 },
                        planeSize: { value: 0 },
                        mosaicOrigin: { value: { x: 0, y: 0 } },
                    },
                },
                uploads,
                atlas,
            };
        }
        const run = (cachedParent) => {
            const f = fixture(cachedParent);
            P.updateAtlasView.call(f, { withParents: true });
            const n =
                f.planeMaterial.uniforms.visibleTileCount.value.x * f.planeMaterial.uniforms.visibleTileCount.value.y;
            const shown = [...new Set(Array.from(f._atlasLayerMap.slice(0, n)))];
            const parents = [...new Set(Array.from(f._atlasParentLMap.slice(0, n)))];
            return { shown, parents, uploads: f.uploads, noDataLayer: f.atlas.get('dem/no-data') ?? null };
        };
        return { orphan: run(false), withParent: run(true) };
    });
    // No parent anywhere: every slot shows the one NaN tile
    expect(r.orphan.uploads).toEqual([{ key: 'dem/no-data', nan: true }]);
    expect(r.orphan.shown).toEqual([r.orphan.noDataLayer]);
    // A parent: its heights, no hole
    expect(r.withParent.uploads).toEqual([{ key: 'dem/0/0/0', nan: false }]);
    expect(r.withParent.shown).toEqual([-1]);
    expect(r.withParent.parents).toEqual([10]);
    expect(r.withParent.noDataLayer).toBeNull();
});
