/**
 * F04 regression: particle advection on a 2-D vector field writes the new
 * latitude. A stray `lat` reference threw every frame, and since animate()
 * advects before rendering, the 3-D view stopped redrawing.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

test('2-D particle layer advects without error', async ({ prismPage: page }) => {
    const r = await page.evaluate(async () => {
        const { Dataset } = await import('./src/project/Dataset.js');
        const nLon = 3,
            nLat = 3;
        const meta = {
            grid: { nLon, nLat },
            time: { steps: 1, first: null },
            bounds: { west: 18.0, east: 19.0, south: 34.0, north: 35.0 }, // open Ionian Sea
            speed: { max: 1.0 },
            noDataValue: -9999,
        };
        const speed = new Float32Array(nLon * nLat).fill(0.5);
        const direction = new Float32Array(nLon * nLat).fill(45);
        const ds = new Dataset({
            name: 'F04',
            dataSpec: 'vector-field',
            localData: { grids: [{ name: 'F04_TEST', meta, speed, direction }] },
        });
        const layer = APP.layers.create(ds);
        await layer.ready;
        layer.setDisplay({ flow: 'particles' });

        const p = layer.renderer.layers[0].particles;
        const before = Float32Array.from(p._positions);
        let error = null;
        try {
            p.advectAndRender();
        } catch (e) {
            error = String(e);
        }
        let latMoved = 0;
        for (let i = 0; i < p.particleCount; i++) {
            if (p._positions[i * 2 + 1] !== before[i * 2 + 1]) latMoved++;
        }

        APP.layers.remove(ds.id);
        return { error, latMoved, count: p.particleCount };
    });
    expect(r.error).toBeNull();
    expect(r.latMoved).toBeGreaterThan(r.count / 2);
});
