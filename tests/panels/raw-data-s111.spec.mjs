/**
 * F16e regression: the Raw Data table lists an S-111 dataset's values —
 * its visible layers, current time step, surface slice for 3-D streams.
 * It used to read a renderer field that never existed and showed nothing.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

test('Raw Data lists S-111 cells of the current step (surface slice)', async ({ prismPage: page }) => {
    const r = await page.evaluate(async () => {
        const { Dataset, DataSpec } = await import('./src/project/Dataset.js');
        const s111 = APP.s111Renderer;
        const panel = APP.rawDataPanel;
        const nLon = 3,
            nLat = 3,
            cells = nLon * nLat,
            steps = 2;
        // Surface frames: step 0 = 0.1…0.9 with one no-data cell, step 1 = 0.75.
        const speed = new Float32Array(steps * cells);
        for (let i = 0; i < cells; i++) speed[i] = (i + 1) / 10;
        speed[4] = -9999;
        speed.fill(0.75, cells);
        const direction = new Float32Array(steps * cells).fill(90);
        const meta = {
            grid: { nLon, nLat, nDepth: 2 },
            time: { steps, first: null },
            bounds: { west: 18, east: 19, south: 34, north: 35 },
            speed: { max: 1 },
            noDataValue: -9999,
        };
        const layer = s111.visualize(meta, speed, direction, 'F16E', {
            speed3D: new Float32Array(steps * 2 * cells).fill(0.5),
            direction3D: new Float32Array(steps * 2 * cells).fill(90),
            depthAxis: [0, 50],
        });
        const ds = new Dataset({
            name: 'F16e currents',
            dataSpec: DataSpec.S111_CURRENT,
            s111Metadata: { layerIndices: [layer.layerIndex] },
            visualization: { visible: true },
        });
        projectManager.addDataset(ds);
        projectManager.setActiveDataset(ds.id);
        panel.show();
        const step0 = panel._rows.map((row) => row.speed);
        layer.setStep(1);
        panel._refresh();
        const step1 = panel._rows.map((row) => row.speed);
        panel.hide();
        return { title: panel._titleEl.textContent, step0, step1 };
    });
    expect(r.title).toBe('Raw Data — F16e currents');
    expect(r.step0).toEqual([0.1, 0.2, 0.3, 0.4, 0.6, 0.7, 0.8, 0.9]);
    expect(r.step1).toEqual(new Array(9).fill(0.75));
});
