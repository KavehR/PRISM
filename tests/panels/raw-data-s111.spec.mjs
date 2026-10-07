/**
 * F16e regression: the Raw Data table lists a vector-field dataset's values —
 * its shown grids, current time step, surface slice for 3-D streams.
 * It used to read a renderer field that never existed and showed nothing.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

test('Raw Data lists S-111 cells of the current step (surface slice)', async ({ prismPage: page }) => {
    const r = await page.evaluate(async () => {
        const { Dataset } = await import('./src/project/Dataset.js');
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
            depths: [0, 50],
        };
        const grid = {
            name: 'F16E',
            meta,
            speed,
            direction,
            speed3D: new Float32Array(steps * 2 * cells).fill(0.5),
            direction3D: new Float32Array(steps * 2 * cells).fill(90),
        };
        const ds = new Dataset({
            name: 'F16e currents',
            dataSpec: 'vector-field',
            localData: { grids: [grid] },
            visualization: { visible: true },
        });
        await APP.layers.create(ds).ready;
        const layer = APP.layers.get(ds.id).renderer.layers[0];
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
