/**
 * F16d regression: the S-111 Opacity slider fades that dataset's layers
 * (arrows, and particle / smoke systems created afterwards) and leaves other
 * S-111 datasets alone. The slider used to have no effect.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

test('S-111 opacity slider drives its own dataset layers only', async ({ prismPage: page }) => {
    await page.waitForFunction(() => APP.s111DatasetId != null, null, { timeout: 90000 });
    const r = await page.evaluate(async () => {
        const { Dataset, DataSpec } = await import('./src/project/Dataset.js');
        const s111 = APP.s111Renderer;
        const uOpacity = (material) => material.uniforms.uOpacity.value;
        const render = () => APP.renderer.render(APP.scene, APP.camera);

        // A second S-111 dataset (like streamed currents): one flat + one 3-D layer.
        const nLon = 3,
            nLat = 3,
            cells = nLon * nLat;
        const meta = {
            grid: { nLon, nLat },
            time: { steps: 1, first: null },
            bounds: { west: 18, east: 19, south: 34, north: 35 },
            speed: { max: 1 },
            noDataValue: -9999,
        };
        const fill = (n, v) => new Float32Array(n).fill(v);
        const flat = s111.visualize(meta, fill(cells, 0.5), fill(cells, 45), 'F16D');
        const deep = s111.visualize(meta, fill(cells, 0.5), fill(cells, 45), 'F16D_3D', {
            speed3D: fill(2 * cells, 0.5),
            direction3D: fill(2 * cells, 45),
            depthAxis: [0, 50],
        });
        projectManager.addDataset(
            new Dataset({
                name: 'F16d currents',
                dataSpec: DataSpec.S111_CURRENT,
                s111Metadata: { layerIndices: [flat.layerIndex, deep.layerIndex] },
                visualization: { visible: false },
            })
        );

        projectManager.setActiveDataset(APP.s111DatasetId);
        await new Promise((res) => setTimeout(res, 300));
        const rows = APP.controlPanel.datasetContentElement.querySelectorAll('.prism-control-row');
        const row = [...rows].find((el) => el.querySelector('.prism-control-label')?.textContent.trim() === 'Opacity');
        const slider = row.querySelector('input.prism-slider');
        slider.value = '0.4';
        slider.dispatchEvent(new Event('input', { bubbles: true }));

        // Render arrows, 2-D + 3-D particles, then smoke points + trails so all
        // five edited shaders compile.
        const own = s111.layers.filter((l) => l !== flat && l !== deep);
        s111._applyLayerVisibility(own[0], true);
        s111._applyLayerVisibility(deep, true);
        render();
        s111.setParticleMode(true);
        render();
        const particles = { own: uOpacity(own[0].particles._material), deep: uOpacity(deep.particles._material) };
        s111.setSmokeOptions({ trailPct: 100 });
        s111.setSmokeMode(true);
        render();
        const smoke = { points: uOpacity(own[0].smoke._material), trails: uOpacity(own[0].smoke._trailMat) };
        const runnable = APP.renderer.info.programs.every((p) => p.diagnostics?.runnable !== false);
        s111.setSmokeMode(false);
        s111._applyLayerVisibility(own[0], false);
        s111._applyLayerVisibility(deep, false);

        return {
            ownArrows: own.length > 0 && own.every((l) => Math.abs(uOpacity(l.mesh.material) - 0.4) < 1e-6),
            otherArrows: uOpacity(flat.mesh.material),
            particles,
            smoke,
            runnable,
        };
    });
    expect(r.ownArrows).toBe(true);
    expect(r.otherArrows).toBe(1);
    expect(r.particles.own).toBeCloseTo(0.4, 6);
    expect(r.particles.deep).toBe(1);
    expect(r.smoke.points).toBeCloseTo(0.4, 6);
    expect(r.smoke.trails).toBeCloseTo(0.4, 6);
    expect(r.runnable).toBe(true);
});
