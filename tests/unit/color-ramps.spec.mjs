/**
 * The Gradient Editor's "Color Ramp" library and rules (src/utils/colorRamps.js,
 * Kaveh 2026-11-28, "QGIS 36 + cmocean", ""Preset" + "custom""): Rainbow PRISM
 * (the volumes' default rainbow), QGIS's 35 ramps by name and cmocean's 22; a
 * picked ramp keeps the layer's stops, how many and where, each taking the
 * ramp's colour at its place; a layer's first ramp is the library ramp it is,
 * else its Preset, kept; Preset and custom bring their own stops back.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { importsFor } from '../../tools/import-map.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__color-ramps-harness.html`;
const IMPORTS = importsFor('../../');

test.beforeEach(async ({ page }) => {
    await page.route(HARNESS_URL, (route) =>
        route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html><meta charset="utf-8"><script type="importmap">${JSON.stringify({ imports: IMPORTS })}</script>`,
        })
    );
    await page.goto(HARNESS_URL);
});

// By name, whatever the case
const QGIS_NAMES = [
    'Blues', 'BrBG', 'BuGn', 'BuPu', 'Cividis', 'GnBu', 'Greens', 'Greys', 'Inferno', 'Magma', 'Mako', 'Oranges',
    'OrRd', 'PiYG', 'Plasma', 'PRGn', 'PuBu', 'PuBuGn', 'PuOr', 'PuRd', 'Purples', 'RdBu', 'RdGy', 'RdPu',
    'RdYlBu', 'RdYlGn', 'Reds', 'Rocket', 'Spectral', 'Turbo', 'Viridis', 'YlGn', 'YlGnBu', 'YlOrBr', 'YlOrRd',
]; // prettier-ignore
const CMOCEAN_NAMES = [
    'algae', 'amp', 'balance', 'curl', 'deep', 'delta', 'dense', 'diff', 'gray', 'haline', 'ice', 'matter', 'oxy',
    'phase', 'rain', 'solar', 'speed', 'tarn', 'tempo', 'thermal', 'topo', 'turbid',
]; // prettier-ignore

test('the library: Rainbow PRISM, QGIS 35 by name, cmocean 22; each ramp from 0 to 1 in order', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const { RAMP_GROUPS, cssToStops } = await import('../../src/utils/colorRamps.js');
        const { DEFAULT_VOLUME_GRADIENT } = await import('../../src/utils/gradientRamp.js');
        const all = RAMP_GROUPS.flatMap((g) => g.ramps);
        return {
            groups: RAMP_GROUPS.map((g) => [g.label, g.ramps.map((x) => x.name)]),
            unique: new Set(all.map((x) => x.name)).size === all.length,
            ordered: all.every(
                (x) =>
                    x.stops[0].position === 0 &&
                    x.stops.at(-1).position === 1 &&
                    x.stops.every((s, i) => i === 0 || s.position >= x.stops[i - 1].position) &&
                    x.stops.every((s) => /^#[0-9a-f]{6}$/.test(s.color))
            ),
            rainbow: RAMP_GROUPS[0].ramps[0].stops,
            defaultRainbow: cssToStops(DEFAULT_VOLUME_GRADIENT),
            sizes: Object.fromEntries(all.map((x) => [x.name, x.stops.length])),
            spectral: all.find((x) => x.name === 'Spectral').stops,
        };
    });
    expect(r.groups).toEqual([
        ['PRISM', ['Rainbow PRISM']],
        ['QGIS', QGIS_NAMES],
        ['cmocean', CMOCEAN_NAMES],
    ]);
    expect(r.unique).toBe(true);
    expect(r.ordered).toBe(true);
    // Rainbow PRISM is the volumes' default ramp as it is (its 7 stops)
    expect(r.rainbow).toEqual(r.defaultRainbow);
    expect(r.rainbow).toHaveLength(7);
    // As QGIS defines them: ColorBrewer's 5 or 9 stops, matplotlib's 52, 255 for Turbo; cmocean's 256 steps
    expect([r.sizes.Spectral, r.sizes.Blues, r.sizes.Viridis, r.sizes.Turbo, r.sizes.thermal]).toEqual([
        5, 9, 52, 255, 256,
    ]);
    expect(r.spectral.map((s) => s.color)).toEqual(['#d7191c', '#fdae61', '#ffffbf', '#abdda4', '#2b83ba']);
});

test('a picked ramp keeps the layer stops, how many and where, each in the ramp colour at its place', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { libraryRamp, resampleStops } = await import('../../src/utils/colorRamps.js');
        const spectral = libraryRamp('Spectral').stops;
        const layer = [
            { position: 0, color: '#000000' },
            { position: 0.125, color: '#000000' },
            { position: 0.5, color: '#000000' },
            { position: 1, color: '#000000' },
        ];
        return { three: resampleStops(layer, spectral), many: resampleStops(layer, libraryRamp('Turbo').stops).length };
    });
    // Between Spectral's first two stops, halfway: their blend (in sRGB, as QGIS draws it)
    expect(r.three).toEqual([
        { position: 0, color: '#d7191c' },
        { position: 0.125, color: '#ea643f' },
        { position: 0.5, color: '#ffffbf' },
        { position: 1, color: '#2b83ba' },
    ]);
    // A ramp of 255 stops on a layer of 4: still 4
    expect(r.many).toBe(4);
});

test("a layer's first ramp: the library ramp it is, else its Preset, kept; Preset and custom come back as kept", async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const m = await import('../../src/utils/colorRamps.js');
        const { DEFAULT_VOLUME_GRADIENT, VIRIDIS_STOPS, BATHYMETRY_STOPS, SPEED_STOPS } =
            await import('../../src/utils/gradientRamp.js');
        const rainbow = m.cssToStops(DEFAULT_VOLUME_GRADIENT);
        const spectralAtFour = m.resampleStops(
            [0, 0.2, 0.61, 1].map((position) => ({ position, color: '#000000' })),
            m.libraryRamp('Spectral').stops
        );
        const volume = {};
        const terrain = {};
        m.rampState(volume, rainbow);
        m.rampState(terrain, BATHYMETRY_STOPS);
        const kept = structuredClone(terrain.colorRamp);
        m.rampState(terrain, VIRIDIS_STOPS); // made once: a later look keeps it
        terrain.colorRamp.custom = [
            { position: 0, color: '#123456' },
            { position: 1, color: '#abcdef' },
        ];
        return {
            matches: [rainbow, VIRIDIS_STOPS, spectralAtFour, BATHYMETRY_STOPS, SPEED_STOPS].map(m.libraryMatch),
            volume: volume.colorRamp,
            kept,
            again: terrain.colorRamp.name,
            preset: m.pickedStops(terrain.colorRamp, m.PRESET, rainbow),
            custom: m.pickedStops(terrain.colorRamp, m.CUSTOM, rainbow),
            none: m.pickedStops(volume.colorRamp, m.PRESET, rainbow),
            unknown: m.pickedStops(volume.colorRamp, 'No such ramp', rainbow),
            css: m.cssToStops(m.stopsToCss(spectralAtFour)),
            spectralAtFour,
        };
    });
    expect(r.matches).toEqual(['Rainbow PRISM', 'Viridis', 'Spectral', null, null]);
    expect(r.volume).toEqual({ name: 'Rainbow PRISM' });
    expect(r.kept.name).toBe('Preset');
    expect(r.kept.preset).toHaveLength(10);
    expect(r.again).toBe('Preset');
    expect(r.preset).toEqual(r.kept.preset);
    expect(r.custom).toEqual([
        { position: 0, color: '#123456' },
        { position: 1, color: '#abcdef' },
    ]);
    expect([r.none, r.unknown]).toEqual([null, null]);
    // The editor's CSS form keeps positions and colours
    expect(r.css).toEqual(r.spectralAtFour);
});
