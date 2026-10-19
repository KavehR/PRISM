/**
 * H17a: a streamed volume is placed by its vertical axis's own direction
 * and units (cf.verticalAxis) — an altitude axis grows up — and a vertical
 * axis that is no depth in metres (pressure levels) is refused, saying why.
 * H17c: the texture estimate counts the axes' own values.
 * P10-02: a parameter picked while the axes are read is checked again once
 * they land; an axis read without a range is named.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

/** The panel as a cascade leaves it for a 3-D variable whose vertical axis the DAS describes. */
async function seed(page, das, depth) {
    await page.evaluate(
        async ({ das, depth }) => {
            const { ERDDAPAdapter } = await import('./src/data/adapters/ERDDAPAdapter.js');
            const { parseDAS } = await import('./src/data/parsers/dap/DASParser.js');
            Object.assign(APP.remoteDataPanel, {
                _adapter: new ERDDAPAdapter(),
                _selectedServer: 'https://erddap.test/erddap',
                _selectedDataset: { id: 'AXES', title: 'Axes volume' },
                _selectedParameter: { id: 'temp', longName: 'Temperature', units: 'degC', range: [0, 30] },
                _extents: { lat: { min: 30, max: 40 }, lon: { min: 0, max: 10 }, depth },
                _extentValues: { lat: { min: 30, max: 40 }, lon: { min: 0, max: 10 }, depth },
                _strides: { lat: 1, lon: 1, depth: 1 },
                _canonicalInfo: parseDAS(das),
                _validateTimeRangeForStream: () => ({ ok: true }),
            });
        },
        { das, depth }
    );
}

test('a volume on an altitude axis is placed by its own direction', async ({ prismPage: page }) => {
    await seed(
        page,
        `Attributes {
    altitude {
        String positive "up";
        String units "m";
        Float64 actual_range -5000.0, 0.0;
    }
}`,
        { min: -5000, max: 0 }
    );
    const r = await page.evaluate(() => {
        const panel = APP.remoteDataPanel;
        // Levels top first, as fetchRemoteVolume returns them
        panel._finalizeStream(panel._selectedParameter, {
            frames: [{ data: new Float32Array(12).fill(0.5), timeMs: Date.UTC(2024, 0, 1) }],
            nLon: 2,
            nLat: 2,
            nDepth: 3,
            depths: [0, -2500, -5000],
        });
        const ds = projectManager.getAllDatasets().find((d) => d.name === 'Axes volume — Temperature');
        return { depth: ds.dataMetadata.bounds.depth, levels: ds.dataMetadata.depthLevels };
    });
    expect(r.depth).toEqual([0, -5000]);
    expect(r.levels).toEqual([0, 2500, 5000]);
});

test('a volume on pressure levels is refused, saying why', async ({ prismPage: page }) => {
    await seed(
        page,
        `Attributes {
    level {
        String units "millibar";
        String positive "down";
        Float32 actual_range 1000.0, 10.0;
    }
}`,
        { min: 10, max: 1000 }
    );
    const r = await page.evaluate(async () => {
        const panel = APP.remoteDataPanel;
        const before = projectManager.getAllDatasets().length;
        await panel._streamVolumeDataset();
        return { status: panel._statusEl.textContent, added: projectManager.getAllDatasets().length - before };
    });
    expect(r).toEqual({ status: 'Stream refused — vertical axis not in metres', added: 0 });
    const dialog = page.locator('.prism-dialog-overlay');
    await expect(dialog.locator('.prism-dialog-title')).toHaveText('Levels Not in Metres');
    await expect(dialog.locator('.prism-dialog-message')).toContainText('pressure levels (millibar)');
});

test('the texture estimate counts the axes’ own values: grid spacing, depth levels', async ({ prismPage: page }) => {
    const r = await page.evaluate(() => {
        const panel = APP.remoteDataPanel;
        Object.assign(panel, {
            _selectedDataset: { id: 'EST', title: 'Estimate' },
            // A 1/24° grid; six uneven depth levels
            _canonicalInfo: {
                axes: {
                    lat: { name: 'latitude', actual_range: [-90, 90], size: 4321 },
                    lon: { name: 'longitude', actual_range: [-180, 180], size: 8641 },
                    depth: { name: 'depth', actual_range: [0, 5000], size: 6 },
                },
            },
            _extents: { lat: { min: -90, max: 90 }, lon: { min: -180, max: 180 }, depth: { min: 0, max: 5000 } },
            _extentValues: { lat: { min: 30, max: 40 }, lon: { min: 0, max: 5 }, depth: { min: 0, max: 100 } },
            _strides: { lat: 2, lon: 1, depth: 1 },
        });
        panel._depthCoordCache.set('EST', [0, 10, 50, 100, 1000, 5000]);
        const known = panel._estimateTextureDims();
        // Sizes unknown: no estimate rather than a guess
        delete panel._canonicalInfo.axes.lat.size;
        return { known: [known.nLat, known.nLon, known.nDepth], unknown: panel._estimateTextureDims() };
    });
    expect(r.known).toEqual([121, 121, 4]);
    expect(r.unknown).toBeNull();
});

test('a parameter picked before the axes land is checked again with them; an axis without a range is named', async ({
    prismPage: page,
}) => {
    const r = await page.evaluate(async () => {
        const { OPeNDAPAdapter } = await import('./src/data/adapters/OPeNDAPAdapter.js');
        const panel = APP.remoteDataPanel;
        const url = 'https://dap.test/uv3z';
        // The cascade at a dataset: its variables listed, its axes still being read
        const pickEarly = async (axes) => {
            let answer = null;
            const adapter = new OPeNDAPAdapter();
            adapter.fetchParameters = async () => [
                { id: 'water_u', name: 'water_u', units: 'm/s' },
                { id: 'water_v', name: 'water_v', units: 'm/s' },
            ];
            adapter.fetchCanonicalInfo = () => new Promise((resolve) => (answer = resolve));
            adapter.getExtents = () => ({});
            Object.assign(panel, { _adapter: adapter, _selectedServer: url, _datasets: [{ id: url, title: 'uv3z' }] });
            panel._populateDatasetDropdown(panel._datasets);
            panel._datasetSection.select.value = url;
            const reading = panel._onDatasetChanged();
            while (!answer) await new Promise((res) => setTimeout(res, 20));
            const select = panel._paramSection.select;
            select.value = '__currents_uv__';
            select.dispatchEvent(new Event('change'));
            const before = panel._importBtn.textContent;
            answer({ axes });
            await reading;
            return { before, after: panel._importBtn.textContent, status: panel._statusEl.textContent };
        };
        const lon = { name: 'lon', actual_range: [-6, 36] };
        return {
            read: await pickEarly({ lat: { name: 'lat', actual_range: [30, 46] }, lon }),
            unread: await pickEarly({ lat: { name: 'lat' }, lon }),
        };
    });
    expect(r.read).toMatchObject({ before: 'Import Dataset', after: 'Stream Currents' });
    expect(r.unread.after).toBe('Import Dataset');
    expect(r.unread.status).toContain('no range read for lat');
});
