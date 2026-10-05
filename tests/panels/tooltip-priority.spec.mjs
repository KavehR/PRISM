/**
 * F16f regression: SOS station tooltips are tested before GeoTectonic
 * features by priority, not by registration order (both used to be 15).
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

test('SOS tooltips win over GeoTectonic regardless of registration order', async ({ prismPage: page }) => {
    const order = await page.evaluate(() => {
        const d = APP.tooltipDispatcher;
        const ids = () => d._providers.map((p) => p.id);
        const atBoot = ids();
        const sos = d._providers.find((p) => p.id === 'sos');
        d.unregister('sos');
        d.register(sos); // now registered after GeoTectonic
        return { atBoot, reregistered: ids() };
    });
    const sosFirst = (list) => list.indexOf('sos') < list.indexOf('geotectonic');
    expect(order.atBoot).toContain('geotectonic');
    expect(sosFirst(order.atBoot)).toBe(true);
    expect(sosFirst(order.reregistered)).toBe(true);
});
