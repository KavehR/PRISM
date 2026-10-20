/**
 * A dataset whose longitudes run 0–360 (NCEI OISST, NOAA PSL): a window east
 * of 180 is placed west of Greenwich, as the scene's longitudes run
 * −180..180; the first window offered follows the view; a window across 180°
 * cannot be placed in one piece and is refused, saying why.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

const EXTENTS = { lat: { min: -89.875, max: 89.875 }, lon: { min: 0.125, max: 359.875 }, depth: { min: 0, max: 0 } };

/** The panel as a cascade leaves it for a 0–360 dataset, a window set. */
async function seed(page, lon) {
    await page.evaluate(
        async ({ extents, lon }) => {
            const { ERDDAPAdapter } = await import('./src/data/adapters/ERDDAPAdapter.js');
            Object.assign(APP.remoteDataPanel, {
                _adapter: new ERDDAPAdapter(),
                _selectedServer: 'https://erddap.test/erddap',
                _selectedDataset: { id: 'OISST', title: 'OISST' },
                _selectedParameter: { id: 'sst', longName: 'SST', units: 'degC', range: [-2, 32] },
                _extents: extents,
                _extentValues: { lat: { min: 18, max: 31 }, lon, depth: { min: 0, max: 0 } },
                _strides: { lat: 1, lon: 1, depth: 1 },
                _canonicalInfo: null,
                _validateTimeRangeForStream: () => ({ ok: true }),
            });
        },
        { extents: EXTENTS, lon }
    );
}

test('a window east of 180 is placed west of Greenwich: volume, surface, currents', async ({ prismPage: page }) => {
    await seed(page, { min: 262, max: 280 });
    const r = await page.evaluate(async () => {
        const { surfaceGrid } = await import('./src/data/loaders/RemoteGridLoader.js');
        const { currentsFromFrames } = await import('./src/data/loaders/RemoteCurrentsLoader.js');
        const panel = APP.remoteDataPanel;
        panel._finalizeStream(panel._selectedParameter, {
            frames: [{ data: new Float32Array(4).fill(0.5), timeMs: Date.UTC(2024, 7, 1) }],
            nLon: 2,
            nLat: 2,
            nDepth: 1,
            depths: [0],
        });
        const volume = projectManager.getAllDatasets().find((d) => d.name === 'OISST — SST');
        // Cells centred on 262, 263, 264 °E
        const lats = [18, 19];
        const lons = [262, 263, 264];
        const surface = surfaceGrid([{ lats, lons, nLat: 2, nLon: 3, values: new Float32Array(6) }], [NaN]);
        const currents = currentsFromFrames([
            { u: new Float32Array(6), v: new Float32Array(6), lats, lons, nLat: 2, nLon: 3, timeMs: 0 },
        ]);
        return {
            volume: volume.dataMetadata.bounds.lon,
            surface: [surface.meta.bounds.west, surface.meta.bounds.east],
            currents: [currents.meta.bounds.west, currents.meta.bounds.east],
        };
    });
    expect(r).toEqual({ volume: [-98, -80], surface: [-98.5, -95.5], currents: [-98, -96] });
});

test('the first window offered on a 0–360 dataset follows the view', async ({ prismPage: page }) => {
    const r = await page.evaluate((lon) => {
        const panel = APP.remoteDataPanel;
        return {
            gulfOfMexico: panel._clipLonRoi([-98, -80], lon),
            world: panel._clipLonRoi([-179.5, 179.5], lon),
            mediterranean: panel._clipLonRoi([-6, 36], lon),
            mostlyWest: panel._clipLonRoi([-30, 5], lon),
            plainAxis: panel._clipLonRoi([-98, -80], { min: -180, max: 180 }),
        };
    }, EXTENTS.lon);
    expect(r).toEqual({
        gulfOfMexico: [262, 280],
        world: [0.125, 359.875],
        mediterranean: [0.125, 36],
        mostlyWest: [330, 359.875],
        plainAxis: [-98, -80],
    });
});

test('a window across 180° on a 0–360 dataset is refused, saying why', async ({ prismPage: page }) => {
    await seed(page, { min: 170, max: 190 });
    const r = await page.evaluate(async () => {
        const panel = APP.remoteDataPanel;
        const before = projectManager.getAllDatasets().length;
        await panel._streamVolumeDataset();
        return { status: panel._statusEl.textContent, added: projectManager.getAllDatasets().length - before };
    });
    expect(r).toEqual({ status: 'Stream refused — window across 180°', added: 0 });
    const dialog = page.locator('.prism-dialog-overlay');
    await expect(dialog.locator('.prism-dialog-title')).toHaveText('Window Across 180°');
    await expect(dialog.locator('.prism-dialog-message')).toContainText('the date line');
});
