/**
 * The reference terrain in the app (H06): GEBCO (metres) holds the role at
 * boot, SWOT VGGA (a gravity gradient) never does; the Mascle geology
 * stands on the seabed placement (H06.a): on the sea floor and on the land
 * relief once the terrain's tiles arrive, instead of floating at the old
 * fixed height (0.2515 world units ≈ 3,000 km); its earthquakes at their depth.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

test.setTimeout(240000);

const POLL = { timeout: 90000 };
// The full autoload reaches the Mascle geology last; busy runs take minutes
const LOADED = { timeout: 150000 };

test('GEBCO holds the role; VGGA never does', async ({ prismPage: page }) => {
    await expect
        .poll(() => page.evaluate(() => APP.layers.get(bundledId('vgg'))?.isElevation ?? null), POLL)
        .toBe(false);
    const r = await page.evaluate(() => ({
        gebco: APP.layers.terrain.datasetId === bundledId('gebco'),
        vgg: APP.layers.terrain.accepts(bundledId('vgg')),
        pickVgg: APP.layers.terrain.use(bundledId('vgg')),
    }));
    expect(r).toEqual({ gebco: true, vgg: false, pickVgg: false });

    // Without GEBCO there is no terrain
    await page.evaluate(() => projectManager.removeDataset(bundledId('gebco')));
    expect(await page.evaluate(() => APP.layers.terrain.datasetId)).toBeNull();
});

test('the geology stands on the terrain once its tiles arrive', async ({ prismPage: page }) => {
    // Height range of the Mascle line layers (earthquakes sit at their depth)
    const heights = () =>
        page.evaluate(() => {
            let min = Infinity;
            let max = -Infinity;
            let layers = 0;
            for (const [id, layer] of APP.layers) {
                if (!id.startsWith('mascle-') || layer.dataset.dataMetadata.colorQuantified) continue;
                for (const l of layer.renderer?.layers.values() ?? []) {
                    const attrs = (l.meshLines || l.meshOutline)?.geometry.attributes;
                    // Wide lines keep their segments in instanceStart
                    const a = attrs?.instanceStart?.data.array ?? attrs?.position.array;
                    if (!a) continue;
                    layers++;
                    for (let i = 1; i < a.length; i += 3) {
                        min = Math.min(min, a[i]);
                        max = Math.max(max, a[i]);
                    }
                }
            }
            // On land: over 100 m of relief at the current surface exaggeration (40× by default)
            const relief = 100 * APP.WORLD_Y_PER_METER * APP.elevationExaggerationSurface;
            return { layers, onSeaFloor: min < 0, onLand: max > relief, belowOldHeight: max < 0.2 };
        });
    await expect.poll(async () => (await heights()).layers, LOADED).toBeGreaterThan(20);
    await expect.poll(heights, POLL).toMatchObject({ onSeaFloor: true, onLand: true, belowOldHeight: true });

    // Placement control values: the geology on the seabed, its earthquakes at their depth
    const placements = await page.evaluate(async () => {
        const { typeRegistry } = await import('./src/types/TypeRegistry.js');
        const value = (id) => {
            const ds = projectManager.getDataset(id);
            const control = typeRegistry
                .get(ds.dataSpec)
                .controls(ds)
                .find((c) => c.id === 'placement');
            return ds.visualization.placement ?? control.default;
        };
        return { faults: value('mascle-ta-failles-normales'), quakes: value('mascle-seismes-m5-m9-74-2011') };
    });
    expect(placements).toEqual({ faults: 'seabed', quakes: 'data' });
});
