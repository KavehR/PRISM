/**
 * F16d regression: the vector-field Opacity slider fades that dataset's
 * layer (arrows, and particle / smoke systems created afterwards) and leaves
 * other vector fields alone. The slider used to have no effect.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

test('vector-field opacity slider drives its own dataset only', async ({ prismPage: page }) => {
    const r = await page.evaluate(async () => {
        const { Dataset } = await import('./src/project/Dataset.js');
        const uOpacity = (material) => material.uniforms.uOpacity.value;
        const render = () => APP.renderer.render(APP.scene, APP.camera);

        const nLon = 3,
            nLat = 3,
            cells = nLon * nLat;
        const meta = (depths) => ({
            grid: { nLon, nLat, nDepth: depths ? depths.length : 1 },
            time: { steps: 1, first: null },
            bounds: { west: 18, east: 19, south: 34, north: 35 },
            speed: { max: 1 },
            noDataValue: -9999,
            ...(depths && { depths }),
        });
        const fill = (n, v) => new Float32Array(n).fill(v);
        const add = async (name, grid) => {
            const ds = new Dataset({
                name,
                dataSpec: 'vector-field',
                localData: { grids: [grid] },
                visualization: { opacity: 1 },
            });
            await APP.layers.create(ds).ready;
            projectManager.addDataset(ds);
            return APP.layers.get(ds.id);
        };
        // Two vector fields: a surface grid, and a two-depth column
        const flat = await add('F16d flat', {
            name: 'flat',
            meta: meta(),
            speed: fill(cells, 0.5),
            direction: fill(cells, 45),
        });
        const deep = await add('F16d deep', {
            name: 'deep',
            meta: meta([0, 50]),
            speed: fill(cells, 0.5),
            direction: fill(cells, 45),
            speed3D: fill(2 * cells, 0.5),
            direction3D: fill(2 * cells, 45),
        });

        projectManager.setActiveDataset(deep.dataset.id);
        await new Promise((res) => setTimeout(res, 300));
        const rows = APP.controlPanel.datasetContentElement.querySelectorAll('.prism-control-row');
        const row = [...rows].find((el) => el.querySelector('.prism-control-label')?.textContent.trim() === 'Opacity');
        const slider = row.querySelector('input.prism-slider');
        slider.value = '0.4';
        slider.dispatchEvent(new Event('input', { bubbles: true }));

        // Render arrows, 2-D + 3-D particles, then smoke points + trails so all
        // five shaders compile.
        const grid = (layer) => layer.renderer.layers[0];
        render();
        deep.setDisplay({ flow: 'particles' });
        flat.setDisplay({ flow: 'particles' });
        render();
        const particles = {
            own: uOpacity(grid(deep).particles._material),
            other: uOpacity(grid(flat).particles._material),
        };
        deep.setDisplay({ flow: 'smoke', smoke: { trailPct: 100 } });
        render();
        const smoke = { points: uOpacity(grid(deep).smoke._material), trails: uOpacity(grid(deep).smoke._trailMat) };
        const runnable = APP.renderer.info.programs.every((p) => p.diagnostics?.runnable !== false);
        const result = {
            ownArrows: uOpacity(grid(deep).mesh.material),
            otherArrows: uOpacity(grid(flat).mesh.material),
            particles,
            smoke,
            runnable,
        };
        projectManager.removeDataset(flat.dataset.id);
        projectManager.removeDataset(deep.dataset.id);
        return result;
    });
    expect(r.ownArrows).toBeCloseTo(0.4, 6);
    expect(r.otherArrows).toBe(1);
    expect(r.particles.own).toBeCloseTo(0.4, 6);
    expect(r.particles.other).toBe(1);
    expect(r.smoke.points).toBeCloseTo(0.4, 6);
    expect(r.smoke.trails).toBeCloseTo(0.4, 6);
    expect(r.runnable).toBe(true);
});
