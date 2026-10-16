/**
 * The probe graph dashes the samples a volume's own threshold hides (its
 * threshold window, as the raymarcher draws it), and draws the others plain.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

test.setTimeout(180000);

test('the probe graph dashes the samples outside the probed volume’s threshold', async ({ prismPage: page }) => {
    // The probe shows while a volume is selected, its graph while the panel shows
    await page.evaluate(() => {
        projectManager.setActiveDataset(bundledId('uup07'));
        APP.dataAnalysisPanel.show();
    });
    await page.waitForTimeout(500);
    const r = await page.evaluate(() => {
        const id = bundledId('uup07');
        const panel = APP.dataAnalysisPanel;
        const ctx = panel.ctx;
        // A live probe through UU-P07: values rising from 0 to 1 over the depth
        const samples = Array.from({ length: 11 }, (_, i) => ({ depth: i / 10, norm: i / 10, value: i }));
        panel._hoverSamples = { samples, unit: 'K', dataType: 'Volume', datasetId: id };
        const dashes = () => {
            const seen = [];
            const setLineDash = ctx.setLineDash.bind(ctx);
            ctx.setLineDash = (d) => {
                seen.push(d.join(','));
                setLineDash(d);
            };
            panel._drawGraph();
            ctx.setLineDash = setLineDash;
            return seen.filter((d) => d === '3,3').length;
        };
        const layer = APP.layers.get(id);
        const open = dashes();
        layer.setThreshold({ min: 0.4, max: 0.6 });
        const window = dashes();
        layer.setThreshold({ min: 0, max: 1 });
        panel._hoverSamples = null;
        const size = panel.canvas.getBoundingClientRect();
        return { open, window, sized: size.width > 0 && size.height > 0 };
    });
    expect(r.sized).toBe(true);
    // No threshold: every segment plain
    expect(r.open).toBe(0);
    // 0.4 – 0.6: the 8 segments with an end outside it are dashed
    expect(r.window).toBe(8);
});
