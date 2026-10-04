/**
 * F15 regression: streamed-frame timeline adapters must write to their own
 * dataset's volume slot. All RDS streams share the "Remote Streams" group,
 * so sibling sync registers several adapters at once; writing through the
 * ACTIVE slot made the last adapter win inside the active volume.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

test.describe('Remote Data Stream — streamed frames (F15)', () => {
    test('each frame adapter drives its own volume slot', async ({ prismPage: page }) => {
        const r = await page.evaluate(async () => {
            const THREE = await import('three');
            const vr = APP.volumeRenderer;
            const tex = () => new THREE.Data3DTexture(new Float32Array(8), 2, 2, 2);
            const map = (id) => vr._datasetSlots.get(id).materialPlanar.uniforms.map.value;
            const activeId = vr._activeDatasetId;
            const activeTex = activeId ? map(activeId) : null;

            const ids = ['f15-a', 'f15-b'];
            const frames = {};
            for (const id of ids) {
                frames[id] = [0, 1].map((timeMs) => ({ planarTexture: tex(), timeMs }));
                vr.registerDataset(id, { planarTex: frames[id][0].planarTexture, visible: false });
            }
            for (const id of ids) APP.remoteDataPanel._createStreamedFrameAdapter(frames[id], id).setProgress(0.5);

            const out = {
                a: map('f15-a') === frames['f15-a'][1].planarTexture,
                b: map('f15-b') === frames['f15-b'][1].planarTexture,
                activeKept: activeId ? map(activeId) === activeTex : true,
            };
            for (const id of ids) vr.unregisterDataset(id);
            return out;
        });
        expect(r).toEqual({ a: true, b: true, activeKept: true });
    });

    test('subset time narrowing rebinds the dataset’s own slot', async ({ prismPage: page }) => {
        const r = await page.evaluate(async () => {
            const THREE = await import('three');
            const { Dataset } = await import('./src/project/Dataset.js');
            const vr = APP.volumeRenderer;
            const panel = APP.remoteDataPanel;
            const map = (id) => vr._datasetSlots.get(id).materialPlanar.uniforms.map.value;
            const activeId = vr._activeDatasetId;
            const activeTex = activeId ? map(activeId) : null;

            const frames = ['2024-06-01', '2024-06-02', '2024-06-03'].map((d) => ({
                planarTexture: new THREE.Data3DTexture(new Float32Array(8), 2, 2, 2),
                timeMs: Date.parse(d),
            }));
            const ds = new Dataset({ name: 'f15-subset', dataMetadata: { remoteQuery: {} } });
            ds.setStreamedFrames(frames, { min: frames[0].timeMs, max: frames[2].timeMs }, null);
            vr.registerDataset(ds.id, { planarTex: frames[2].planarTexture, visible: false });

            panel._applySubsetInPlace(ds, { timeRange: { start: '2024-06-01', end: '2024-06-02' } });
            const rebound = map(ds.id) === frames[0].planarTexture;
            ds.getStreamedTimelineAdapter().setProgress(0.99);
            const out = {
                kept: ds.getStreamedFrames().length,
                rebound,
                adapterOwnSlot: map(ds.id) === frames[1].planarTexture,
                activeKept: activeId ? map(activeId) === activeTex : true,
            };
            vr.unregisterDataset(ds.id);
            return out;
        });
        expect(r).toEqual({ kept: 2, rebound: true, adapterOwnSlot: true, activeKept: true });
    });
});
