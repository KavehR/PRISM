/**
 * The Gradient Editor labels a volume's ramp with that volume's own
 * thresholds: 'Threshold to Material' narrows the labels to the selected
 * volume's threshold window. Another volume's thresholds — e.g. replayed by
 * a project reopen or merge through that volume's controls — leave them be.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

test.setTimeout(120000);

test('the ramp labels follow the selected volume’s own thresholds', async ({ page }) => {
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof APP !== 'undefined' && APP.datasetEventRouter != null, null, {
        timeout: 60000,
    });
    const titles = await page.evaluate(async () => {
        const { Dataset, DataSpec } = await import('./src/project/Dataset.js');
        const { createBridgeForDataset } = await import('./src/ui/bridges/ControlBridges.js');
        const volume = async (name, valueRange, unit) => {
            const ds = new Dataset({
                name,
                dataSpec: DataSpec.VOLUMETRIC_3D,
                dataSource: { type: 'file', path: `${name}.bin`, format: 'binary' },
                dataMetadata: {
                    dimensions: { x: 2, y: 2, z: 2 },
                    bounds: { lon: [10, 20], lat: [36, 42], depth: [0, -100000] },
                    valueRange,
                    unit,
                },
                localData: { frames: [{ data: new Float32Array(8).fill(0.5) }] },
            });
            await APP.layers.create(ds).ready;
            projectManager.addDataset(ds);
            return ds;
        };
        const a = await volume('Volume a', { min: 10, max: 20 }, 'degC');
        const b = await volume('Volume b', { min: 0, max: 400 }, 'K');
        const title = () =>
            (document.getElementById('gradient-editor-title-text') || document.getElementById('gradient-editor-title'))
                .textContent;
        const select = async (ds) => {
            projectManager.setActiveDataset(ds.id);
            await new Promise((r) => setTimeout(r, 100));
        };
        const set = (ds, values) => {
            const bridge = createBridgeForDataset(APP, ds);
            for (const [id, v] of Object.entries(values)) bridge.applyValue(id, v);
        };

        await select(a);
        set(a, { threshold_min: 0.25, threshold_max: 0.75, threshold_to_material: true });
        const narrowed = title();
        // B's saved thresholds replayed while A stays selected
        set(b, { threshold_min: 0.4, threshold_max: 0.6, threshold_to_material: false });
        const afterOther = title();
        await select(b);
        const other = title();
        await select(a);
        return { narrowed, afterOther, other, back: title() };
    });
    expect(titles).toEqual({
        narrowed: 'Volume a (12.5 degC to 17.5 degC)',
        afterOther: 'Volume a (12.5 degC to 17.5 degC)',
        other: 'Volume b (0 K to 400 K)',
        back: 'Volume a (12.5 degC to 17.5 degC)',
    });
});

test('a 2-D field selected while its grids load gets its own range in the labels', async ({ page }) => {
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof APP !== 'undefined' && APP.datasetEventRouter != null, null, {
        timeout: 60000,
    });
    const title = await page.evaluate(async () => {
        const { Dataset, DataSpec } = await import('./src/project/Dataset.js');
        const meta = { grid: { nLon: 3, nLat: 2 }, bounds: { west: 10, east: 13, south: 36, north: 38 } };
        const ds = new Dataset({
            name: 'Field a',
            dataSpec: DataSpec.OVERLAY_2D,
            dataSource: { type: 'remote', format: 'grid' },
            dataMetadata: { unit: 'degC', bounds: { lon: [10, 13], lat: [36, 38] } },
            fieldMetadata: { relief: 'flat' },
            localData: { tiles: [{ meta, data: Float32Array.from([10, 12, 14, 16, 18, 20]) }] },
        });
        const layer = APP.layers.create(ds);
        projectManager.addDataset(ds);
        // Selected before its grids are read, as a finished surface stream is
        projectManager.setActiveDataset(ds.id);
        await layer.ready;
        await new Promise((r) => setTimeout(r, 100));
        return (
            document.getElementById('gradient-editor-title-text') || document.getElementById('gradient-editor-title')
        ).textContent;
    });
    expect(title).toBe('Field a Color Gradient (10.0 degC to 20.0 degC)');
});
