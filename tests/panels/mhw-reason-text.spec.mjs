/**
 * F16b regression: the MEDSEA Marine Heat Waves reasons (daily temperature,
 * salinity, currents) use a real em dash, not the mis-encoded "â€”".
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

test('MEDSEA MHW reasons are correctly encoded', async ({ prismPage: page }) => {
    const reasons = await page.evaluate(async () => {
        const loaders = APP.autoLoaders;
        const captured = [];
        const original = loaders._loadMEDSEALayer;
        loaders._loadMEDSEALayer = async (cfg) => captured.push(cfg.marineHeatwave.reason);
        try {
            await loaders.loadMEDSEADaily();
            await loaders.loadMEDSEADailySalinity();
            await loaders.loadMEDSEADailyCurrents();
        } finally {
            loaders._loadMEDSEALayer = original;
        }
        return captured;
    });
    expect(reasons[0]).toContain('flipsY — not a local observational series');
    expect(reasons.slice(1)).toEqual([
        'Salinity (so) — not a temperature variable',
        'Ocean currents (speed) — not a temperature variable',
    ]);
    expect(reasons.join(' ')).not.toContain('â€');
});
