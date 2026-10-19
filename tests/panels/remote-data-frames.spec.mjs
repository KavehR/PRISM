/**
 * Streamed volume frames (F15 regression, now per layer): a finished stream
 * is a volume dataset with its own layer; every streamed volume's layer
 * plays its own frames — all RDS streams share the "Remote Streams" group
 * and play together — and narrowing a stream's time window in place keeps
 * only the frames inside it.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

/** In the page: window.__stream(name, values, times) makes a 2³ streamed volume layer, a frame per value. */
async function defineStream(page) {
    await page.evaluate(() => {
        window.__stream = async (name, values, times) => {
            const { Dataset, DataSpec } = await import('./src/project/Dataset.js');
            const ds = new Dataset({
                name,
                dataSpec: DataSpec.VOLUMETRIC_3D,
                dataMetadata: {
                    dimensions: { x: 2, y: 2, z: 2 },
                    bounds: { lon: [0, 10], lat: [30, 40], depth: [0, -5000] },
                    group: 'Remote Streams',
                    timeRange: { min: times[0], max: times[times.length - 1] },
                    remoteQuery: {},
                },
                localData: { frames: values.map((v, i) => ({ data: new Float32Array(8).fill(v), timeMs: times[i] })) },
            });
            const layer = APP.layers.create(ds);
            await layer.ready;
            return { ds, layer };
        };
    });
}

const DAYS = ['2024-06-01', '2024-06-02', '2024-06-03'].map((d) => Date.parse(d));

test.describe('Remote Data Stream — streamed frames (F15)', () => {
    test('each streamed volume plays its own frames', async ({ prismPage: page }) => {
        await defineStream(page);
        const r = await page.evaluate(async (days) => {
            const uu = APP.layers.get(bundledId('uup07'));
            const uuData = uu?.planarTex?.image?.data;
            const a = await window.__stream('f15-a', [0.1, 0.2], days.slice(0, 2));
            const b = await window.__stream('f15-b', [0.6, 0.7], days.slice(0, 2));
            a.layer.setProgress(1);
            b.layer.setProgress(1);
            const out = {
                a: a.layer.planarTex.image.data[0],
                b: b.layer.planarTex.image.data[0],
                uuKept: !uu || uu.planarTex.image.data === uuData,
            };
            APP.layers.remove(a.ds.id);
            APP.layers.remove(b.ds.id);
            return out;
        }, DAYS);
        expect(r.a).toBeCloseTo(0.2, 5);
        expect(r.b).toBeCloseTo(0.7, 5);
        expect(r.uuKept).toBe(true);
    });

    test('subset time narrowing keeps the frames inside the window', async ({ prismPage: page }) => {
        await defineStream(page);
        const r = await page.evaluate(async (days) => {
            const s = await window.__stream('f15-subset', [0.1, 0.2, 0.3], days);
            APP.remoteDataPanel._applySubsetInPlace(s.ds, { timeRange: { start: '2024-06-01', end: '2024-06-02' } });
            const layer = APP.layers.get(s.ds.id);
            await layer.ready;
            layer.setProgress(1);
            const out = {
                kept: s.ds._localData.frames.length,
                timeRange: s.ds.dataMetadata.timeRange,
                last: layer.planarTex.image.data[0],
                remade: layer !== s.layer,
            };
            APP.layers.remove(s.ds.id);
            return out;
        }, DAYS);
        expect(r.kept).toBe(2);
        expect(r.timeRange).toEqual({ min: DAYS[0], max: DAYS[1] });
        expect(r.last).toBeCloseTo(0.2, 5);
        expect(r.remade).toBe(true);
    });

    test('a finished stream is a volume dataset drawn by its own layer', async ({ prismPage: page }) => {
        const r = await page.evaluate(async (days) => {
            const panel = APP.remoteDataPanel;
            const { ERDDAPAdapter } = await import('./src/data/adapters/ERDDAPAdapter.js');
            const saved = {
                adapter: panel._adapter,
                range: panel._resolveActualRange,
                query: panel._buildRemoteQuery,
                selected: panel._selectedDataset,
                extents: panel._extentValues,
            };
            panel._adapter = new ERDDAPAdapter();
            panel._resolveActualRange = () => ({ min: 10, max: 20 });
            panel._buildRemoteQuery = () => ({ test: true });
            panel._selectedDataset = { id: 'f15Stream', title: 'F15 stream' };
            panel._extentValues = { lon: { min: 0, max: 10 }, lat: { min: 30, max: 40 }, depth: { min: 0, max: 500 } };
            const frame = (v, i) => ({ data: new Float32Array(8).fill(v), timeMs: days[i] });
            try {
                panel._finalizeStream(
                    { id: 'thetao', longName: 'Temperature', units: 'degC' },
                    { frames: [frame(0.4, 0), frame(0.6, 1)], nLon: 2, nLat: 2, nDepth: 2, depths: [0, 500] }
                );
            } finally {
                Object.assign(panel, {
                    _adapter: saved.adapter,
                    _resolveActualRange: saved.range,
                    _buildRemoteQuery: saved.query,
                    _selectedDataset: saved.selected,
                    _extentValues: saved.extents,
                });
            }
            const ds = projectManager.getAllDatasets().find((d) => d.name === 'F15 stream — Temperature');
            const layer = APP.layers.get(ds.id);
            await layer.ready;
            // The first frame fills in over a few frames
            const end = performance.now() + 5000;
            while (layer.planarTex.image.data[7] === 0 && performance.now() < end)
                await new Promise((r) => setTimeout(r, 30));
            const out = {
                active: projectManager.activeDatasetId === ds.id,
                frames: layer.frameCount,
                timeline: ds.getVisualizationAptitudes().supportsTimeline,
                depth: ds.dataMetadata.bounds.depth,
                levels: ds.dataMetadata.depthLevels,
                filled: +layer.planarTex.image.data[7].toFixed(3),
                globeTexture: layer.sphericalTex,
                globeBox: [
                    layer.slot.materialSpherical.uniforms.geoLonMax.value,
                    layer.slot.materialSpherical.uniforms.geoLatMin.value,
                ].map((v) => +((v * 180) / Math.PI).toFixed(3)),
            };
            projectManager.removeDataset(ds.id);
            return { ...out, layerGone: !APP.layers.get(ds.id) };
        }, DAYS);
        expect(r).toEqual({
            active: true,
            frames: 2,
            timeline: true,
            depth: [-0, -500],
            levels: [0, 500],
            filled: 0.4,
            globeTexture: null,
            globeBox: [10, 30],
            layerGone: true,
        });
    });
});
