/**
 * Earthquakes vs volumes (Kaveh's choice, S4c): every visible volume that
 * holds a quake ripples, placed by its own box and depth levels — the
 * seismology module's volume effect, which a volume no quake reaches never
 * takes (H09); quake dots sit at the deepest visible volume's depth levels
 * (its texture depth axis is level space), else at their physical depth.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

/** In the page: a quake dataset (one M6 at lon 20, lat 40, `depthKm`) as its layer, selected. */
async function addQuake(page, depthKm) {
    await page.evaluate(async (depthKm) => {
        const { Dataset, DataSpec } = await import('./src/project/Dataset.js');
        const ds = new Dataset({
            name: 'quake test',
            dataSpec: DataSpec.GEO_TECTONIC,
            dataMetadata: { geoTectonicLayer: 'USGS_Global_Earthquakes', colorQuantified: true },
        });
        ds._geoJsonFeatures = [
            {
                type: 'Feature',
                geometry: { type: 'Point', coordinates: [20, 40, depthKm] },
                properties: { mag: 6, time: 0 },
            },
        ];
        const layer = APP.layers.create(ds);
        await layer.ready;
        projectManager.addDataset(ds);
        window.__quake = { ds, layer };
    }, depthKm);
}

/** In the page: window.__volume(name, lon, depthM) adds a 2³ volume layer and dataset. */
async function defineVolume(page) {
    await page.evaluate(() => {
        window.__volume = async (name, lon, depthM) => {
            const { Dataset, DataSpec } = await import('./src/project/Dataset.js');
            const ds = new Dataset({
                name,
                dataSpec: DataSpec.VOLUMETRIC_3D,
                dataMetadata: { dimensions: { x: 2, y: 2, z: 2 }, bounds: { lon, lat: [30, 50], depth: [0, depthM] } },
                localData: { frames: [{ data: new Float32Array(8).fill(0.5) }] },
            });
            await APP.layers.create(ds).ready;
            projectManager.addDataset(ds);
            return ds;
        };
    });
}

test('quake dots sit at the deepest visible volume’s levels, else at their physical depth', async ({
    prismPage: page,
}) => {
    await addQuake(page, 660);
    const r = await page.evaluate(async () => {
        const { depthToTexFrac } = await import('./src/utils/depthMapping.js');
        const { layer } = window.__quake;
        const y = () => layer.renderer.layers.get(layer.layerName).meshPoints.geometry.attributes.position.array[1];
        const exag = APP.elevationExaggerationDepth;
        const wypm = APP.WORLD_Y_PER_METER;
        const expected = (ref) => {
            if (!ref) return -660000 * wypm * exag;
            const f = depthToTexFrac(660, ref.levelsKm);
            return (ref.topM + (ref.bottomM - ref.topM) * f) * wypm * exag;
        };
        const volumes = projectManager.getAllDatasets().filter((d) => d.dataSpec === 'volume');
        const uu = projectManager.getDataset(bundledId('uup07'));
        for (const d of volumes) d.setVisible(false);
        const none = { y: y(), ref: APP.volumeDepthReference(), expected: expected(null) };
        uu.setVisible(true);
        const ref = APP.volumeDepthReference();
        const withUU = { y: y(), refIsUU: ref?.id === uu.id, expected: expected(ref) };
        for (const d of volumes) d.setVisible(true);
        projectManager.removeDataset(window.__quake.ds.id);
        return { none, withUU };
    });
    expect(r.none.ref).toBe(null);
    expect(r.none.y).toBeCloseTo(r.none.expected, 5);
    expect(r.withUU.refIsUU).toBe(true);
    expect(r.withUU.y).toBeCloseTo(r.withUU.expected, 5);
    expect(r.withUU.y).not.toBeCloseTo(r.none.y, 3);
});

test('every volume holding a quake ripples, in its own frame', async ({ prismPage: page }) => {
    await defineVolume(page);
    await addQuake(page, 10);
    const r = await page.evaluate(async () => {
        const holding = await window.__volume('ripple holder', [10, 30], -100000);
        const away = await window.__volume('ripple away', [100, 110], -100000);
        projectManager.setActiveDataset(window.__quake.ds.id);
        APP.timelineAnimator.setProgress(0.01, true);
        const ripples = (ds) => {
            const [u] = APP.layers.get(ds.id).effectUniforms('seismic-shockwave', false);
            if (!u) return null;
            return {
                count: u.quakeCount.value,
                uvw: u.quakeCount.value ? [...u.quakeMap.value.image.data.slice(0, 3)] : null,
            };
        };
        const out = {
            holding: ripples(holding),
            away: ripples(away),
            uu: ripples(projectManager.getDataset(bundledId('uup07')))?.count,
        };
        for (const d of [holding, away, window.__quake.ds]) projectManager.removeDataset(d.id);
        return out;
    });
    // Lon 20 / lat 40 in the box 10..30 × 30..50; 10 km of 0..100 km
    expect(r.holding.count).toBe(1);
    expect(r.holding.uvw.map((v) => +v.toFixed(3))).toEqual([0.5, 0.5, 0.1]);
    // No quake reached it: no shockwave uniforms at all
    expect(r.away).toBeNull();
    expect(r.uu).toBe(1);
});
