/**
 * F16c regression: the DEM-only global rows (Data Resolution, Planar /
 * Sphere Detail, GPU Atlas) show only for a DEM; Data Resolution also for a
 * WMS overlay, whose tile zoom it sets. They used to show for every
 * non-volume dataset.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

test('DEM-only rows follow the active dataset type', async ({ prismPage: page }) => {
    const r = await page.evaluate(async () => {
        const { Dataset, DataSpec } = await import('./src/project/Dataset.js');
        const rows = () =>
            Object.fromEntries(
                ['Data Resolution', 'Planar Detail', 'Sphere Detail', 'GPU Atlas', 'Acceleration Structure'].map(
                    (name) => {
                        const row = APP.controlPanel.controls.get(name)?.element?.closest('.prism-control-row');
                        return [name, !!row && row.style.display !== 'none'];
                    }
                )
            );
        const settle = () => new Promise((res) => setTimeout(res, 300));

        projectManager.setActiveDataset(bundledId('gebco'));
        await settle();
        const dem = rows();
        projectManager.setActiveDataset(bundledId('yelkouan'));
        await settle();
        const tracking = rows();
        const wms = new Dataset({
            name: 'F16c WMS',
            dataSpec: DataSpec.WMS_OVERLAY,
            visualization: { visible: false },
        });
        projectManager.addDataset(wms);
        projectManager.setActiveDataset(wms.id);
        await settle();
        return { dem, tracking, wms: rows() };
    });
    expect(r.dem).toEqual({
        'Data Resolution': true,
        'Planar Detail': true,
        'Sphere Detail': false,
        'GPU Atlas': true,
        // On the globe only (Kaveh 2026-11-20)
        'Acceleration Structure': false,
    });
    expect(r.tracking).toEqual({
        'Data Resolution': false,
        'Planar Detail': false,
        'Sphere Detail': false,
        'GPU Atlas': false,
        'Acceleration Structure': false,
    });
    expect(r.wms).toEqual({
        'Data Resolution': true,
        'Planar Detail': false,
        'Sphere Detail': false,
        'GPU Atlas': false,
        'Acceleration Structure': false,
    });
});
