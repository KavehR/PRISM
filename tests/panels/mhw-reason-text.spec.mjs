/**
 * F16b regression: the MEDSEA salinity / currents "not applicable" reasons
 * shown by the Marine Heat Waves section use a real em dash, not the
 * mis-encoded "â€”".
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

test('MEDSEA salinity and currents MHW reasons are correctly encoded', async ({ prismPage: page }) => {
    const reasons = await page.evaluate(async () => {
        const loaders = APP.autoLoaders;
        const captured = [];
        const original = loaders._loadMEDSEALayer;
        loaders._loadMEDSEALayer = async (cfg) => captured.push(cfg.marineHeatwave.reason);
        try {
            await loaders.loadMEDSEADailySalinity();
            await loaders.loadMEDSEADailyCurrents();
        } finally {
            loaders._loadMEDSEALayer = original;
        }
        return captured;
    });
    expect(reasons).toEqual([
        'Salinity (so) — not a temperature variable',
        'Ocean currents (speed) — not a temperature variable',
    ]);
});
