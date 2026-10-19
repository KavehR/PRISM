/**
 * H17a: streams find a dataset's axes through the CF resolver — ERDDAP's
 * .info dimension rows and response columns, OPeNDAP's own DDS + DAS —
 * read times by their units (an unreadable time is an error, never step
 * 0), and orient what they fetched by the axes the server returned.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const SRC = '../../src/data';

test.describe('stream axes', () => {
    test.beforeEach(async ({ page }) => {
        await page.goto(`${APP_BASE}/tests/unit/harness.html`);
    });

    test('ERDDAP: axis variables are its dimension rows, whatever their names', async ({ page }) => {
        const r = await page.evaluate(async (src) => {
            const { ERDDAPAdapter } = await import(`${src}/adapters/ERDDAPAdapter.js`);
            // etopo180: one data variable, 'altitude', named and described like an axis
            const rows = [
                ['dimension', 'latitude', '', 'double', 'nValues=10801'],
                ['attribute', 'latitude', '_CoordinateAxisType', 'String', 'Lat'],
                ['attribute', 'latitude', 'actual_range', 'double', '-90.0, 90.0'],
                ['attribute', 'latitude', 'units', 'String', 'degrees_north'],
                ['dimension', 'longitude', '', 'double', 'nValues=21601'],
                ['attribute', 'longitude', 'actual_range', 'double', '-180.0, 180.0'],
                ['attribute', 'longitude', 'units', 'String', 'degrees_east'],
                ['variable', 'altitude', '', 'short', 'latitude, longitude'],
                ['attribute', 'altitude', 'actual_range', 'short', '-10898, 8271'],
                ['attribute', 'altitude', 'positive', 'String', 'up'],
                ['attribute', 'altitude', 'standard_name', 'String', 'altitude'],
                ['attribute', 'altitude', 'units', 'String', 'm'],
            ];
            const info = {
                table: {
                    columnNames: ['Row Type', 'Variable Name', 'Attribute Name', 'Data Type', 'Value'],
                    rows,
                },
            };
            const origFetch = window.fetch;
            window.fetch = async () => new Response(JSON.stringify(info), { status: 200 });
            try {
                const adapter = new ERDDAPAdapter();
                const params = await adapter.fetchParameters('https://erddap.test/erddap', 'etopo180');
                return {
                    params: params.map((p) => ({ id: p.id, dims: p.dims })),
                    extents: adapter.getExtents(),
                    dimensions: adapter.getLastDatasetInfo().dimensions,
                };
            } finally {
                window.fetch = origFetch;
            }
        }, SRC);
        expect(r.params).toEqual([{ id: 'altitude', dims: ['latitude', 'longitude'] }]);
        expect(r.extents).toEqual({ lat: { min: -90, max: 90 }, lon: { min: -180, max: 180 } });
        expect(r.dimensions).toEqual({ lat: true, lon: true });
    });

    test('ERDDAP: response columns resolve by name and units, or by the axes given', async ({ page }) => {
        const r = await page.evaluate(async (src) => {
            const { ERDDAPStreamLoader } = await import(`${src}/loaders/ERDDAPStreamLoader.js`);
            const rows = [];
            for (const lev of [5, 15])
                for (const y of [10, 11])
                    for (const x of [20, 21, 22]) rows.push(['2020-01-01T00:00:00Z', lev, y, x, lev + y + x / 100]);
            const json = (names, units) => ({ table: { columnNames: names, columnUnits: units, rows } });
            const loader = new ERDDAPStreamLoader();
            const coads = loader._parseVolume(
                json(
                    ['time', 'lev', 'COADSY', 'COADSX', 'temp'],
                    ['UTC', 'm', 'degrees_north', 'degrees_east', 'degC']
                ),
                'temp'
            );
            const nemo = new ERDDAPStreamLoader({
                axes: { depth: 'deptht', lat: 'nav_lat', lon: 'nav_lon' },
            })._parseVolume(json(['time', 'deptht', 'nav_lat', 'nav_lon', 'temp'], []), 'temp');
            return [coads, nemo].map(({ depths, lats, lons }) => ({ depths, lats, lons }));
        }, SRC);
        for (const v of r) expect(v).toEqual({ depths: [5, 15], lats: [10, 11], lons: [20, 21, 22] });
    });

    test('ERDDAP: an axis is asked for by its own name; numeric times read by their units', async ({ page }) => {
        const r = await page.evaluate(async (src) => {
            const { ERDDAPStreamLoader } = await import(`${src}/loaders/ERDDAPStreamLoader.js`);
            const asked = [];
            const origFetch = window.fetch;
            window.fetch = async (input) => {
                const u = decodeURIComponent(String(input));
                asked.push(u.split('?')[1]);
                const values = u.endsWith('?time') ? [0, 1, 2] : [0, -10];
                return new Response(JSON.stringify({ table: { rows: values.map((v) => [v]) } }), { status: 200 });
            };
            try {
                const days = { timeEpochMs: Date.UTC(2000, 0, 1), timeUnitMs: 86400000 };
                const loader = new ERDDAPStreamLoader({ axes: { depth: 'altitude' }, timeAxis: days });
                const depth = await loader.fetchCoordinate('https://erddap.test/erddap', 'X', 'depth');
                const times = await loader.fetchTimestamps('https://erddap.test/erddap', 'X');
                let unitless;
                try {
                    await new ERDDAPStreamLoader().fetchTimestamps('https://erddap.test/erddap', 'X');
                } catch (err) {
                    unitless = err.message;
                }
                return { asked, depth, times, unitless };
            } finally {
                window.fetch = origFetch;
            }
        }, SRC);
        expect(r.asked[0]).toBe('altitude');
        expect(r.depth).toEqual([0, -10]);
        expect(r.times).toEqual([Date.UTC(2000, 0, 1), Date.UTC(2000, 0, 2), Date.UTC(2000, 0, 3)]);
        expect(r.unitless).toMatch(/units/);
    });

    test('OPeNDAP: axes from the dataset’s own DDS + DAS; an unreadable time is an error', async ({ page }) => {
        const r = await page.evaluate(async (src) => {
            const { OPeNDAPStreamLoader, _parseDataAscii } = await import(`${src}/loaders/OPeNDAPStreamLoader.js`);
            const base = 'https://dap.test/nemo.nc';
            const dds = `Dataset {
    Float32 deptht[deptht = 3];
    Float64 time_counter[time_counter = 2];
    Float32 votemper[time_counter = 2][deptht = 3];
} nemo.nc;`;
            const das = `Attributes {
    deptht {
        String positive "down";
        String units "m";
    }
    time_counter {
        String units "days since 2020-01-01 00:00:00";
        String axis "T";
    }
}`;
            const ascii = (name, values) => `Dataset { Float32 ${name}[${name} = ${values.length}]; } x;
---------------------------------------------
${name}[${values.length}]
${values.join(', ')}
`;
            const asked = [];
            let dasText = das;
            const origFetch = window.fetch;
            window.fetch = async (input) => {
                const u = String(input);
                asked.push(u.slice(base.length));
                if (u.endsWith('.dds')) return new Response(dds, { status: 200 });
                if (u.endsWith('.das')) return new Response(dasText, { status: 200 });
                if (u.endsWith('?deptht')) return new Response(ascii('deptht', [0.5, 1.5, 2.5]), { status: 200 });
                if (u.endsWith('?time_counter')) return new Response(ascii('time_counter', [0, 1]), { status: 200 });
                return new Response('', { status: 404 });
            };
            try {
                // A saved request: no axes, no time units
                const loader = new OPeNDAPStreamLoader();
                const depth = await loader.fetchCoordinate(base, base, 'depth');
                const step = await loader._resolveTimeIndex(base, '2020-01-02T03:00:00Z');
                // A time axis without units
                dasText = das.replace('String units "days since 2020-01-01 00:00:00";', '');
                let unitless;
                try {
                    await new OPeNDAPStreamLoader()._resolveTimeIndex(base, '2020-01-02T00:00:00Z');
                } catch (err) {
                    unitless = err.message;
                }
                const block = 'votemper.nav_lat[nav_lat = 2]\n44.0, 45.0\n';
                return {
                    asked,
                    depth,
                    step,
                    unitless,
                    coords: _parseDataAscii(block, 'votemper', { lat: 'nav_lat' }).coords,
                };
            } finally {
                window.fetch = origFetch;
            }
        }, SRC);
        expect(r.asked.slice(0, 3).sort()).toEqual(['.ascii?deptht', '.das', '.dds']);
        expect(r.depth).toEqual([0.5, 1.5, 2.5]);
        expect(r.step).toBe(1);
        expect(r.unitless).toMatch(/units/);
        expect(r.coords).toEqual({ lat: [44, 45] });
    });

    test('a volume and a current are oriented by the axes the server returned', async ({ page }) => {
        const r = await page.evaluate(async (src) => {
            const { scaleVolume } = await import(`${src}/loaders/RemoteVolumeLoader.js`);
            const { currentsFromFrames } = await import(`${src}/loaders/RemoteCurrentsLoader.js`);
            const { TEXEL_MIN } = await import(`${src}/../utils/volumeTexels.js`);
            // 2 levels × 2 rows × 2 columns, value = 100 z + 10 row + column, server order
            const values = Float32Array.from([0, 1, 10, 11, 100, 101, 110, 111]);
            const grid = { nLon: 2, nLat: 2, nDepth: 2 };
            // Back to the source values (texels over 0..1000, Float32)
            const volume = (info, positive) =>
                Array.from(scaleVolume(values, { ...grid, ...info }, 0, 1000, positive), (t) =>
                    Math.round(((t - TEXEL_MIN) / (1 - TEXEL_MIN)) * 1000)
                );
            const frame = {
                u: Float32Array.from([1, 0]),
                v: Float32Array.from([0, 0]),
                lats: [46, 45], // north first
                lons: [3],
                nLat: 2,
                nLon: 1,
                timeMs: 0,
            };
            return {
                southFirst: volume({ lats: [44, 45], lons: [2, 3], depths: [0, 10] }),
                // An altitude axis stored bottom first, longitudes east first
                upBottomFirst: volume({ lats: [45, 44], lons: [3, 2], depths: [-10, 0] }, 'up'),
                // The request's old flag said ascending: the fetched latitudes win
                currents: Array.from(currentsFromFrames([frame], { latAscending: true }).speed),
            };
        }, SRC);
        expect(r.southFirst).toEqual([10, 11, 0, 1, 110, 111, 100, 101]);
        expect(r.upBottomFirst).toEqual([101, 100, 111, 110, 1, 0, 11, 10]);
        expect(r.currents).toEqual([0, 1]);
    });
});
