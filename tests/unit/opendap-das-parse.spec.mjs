/**
 * Unit tests for src/data/parsers/dap/DASParser.js — the DAP2 DAS attribute
 * parser that populates canonical axis info for the OPeNDAP adapter.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const MOD_URL = '../../src/data/parsers/dap/DASParser.js?v=test';

async function parseText(page, dasText) {
    return await page.evaluate(
        async ({ url, text }) => {
            const m = await import(url);
            return m.parseDAS(text);
        },
        { url: MOD_URL, text: dasText }
    );
}

test.describe('DASParser — DAP2 DAS parsing', () => {
    test.beforeEach(async ({ page }) => {
        await page.goto(`${APP_BASE}/tests/unit/harness.html`);
    });

    test('parses a typical gridded NetCDF DAS (Hyrax flat form)', async ({ page }) => {
        const das = `Attributes {
    lat {
        String units "degrees_north";
        Float64 actual_range 89.0, -89.0;
        String long_name "Latitude";
    }
    lon {
        String units "degrees_east";
        Float64 actual_range 0.0, 358.0;
        String long_name "Longitude";
    }
    time {
        String units "days since 1800-01-01 00:00:0.0";
        Float64 actual_range 19723.0, 75614.0;
        String calendar "standard";
    }
    sst {
        String units "degC";
        Float32 actual_range -1.8, 35.0;
        Float32 _FillValue -9.96921e+36;
        String long_name "Monthly Mean Sea Surface Temperature";
    }
    NC_GLOBAL {
        String title "NOAA ERSST V5";
        String institution "NOAA";
    }
}`;
        const parsed = await parseText(page, das);

        expect(parsed.variables.sst.units).toBe('degC');
        expect(parsed.variables.sst.actual_range).toEqual([-1.8, 35]);
        expect(parsed.variables.sst._FillValue).toBeCloseTo(-9.96921e36, -35);
        expect(parsed.variables.sst.long_name).toBe('Monthly Mean Sea Surface Temperature');

        expect(parsed.global.title).toBe('NOAA ERSST V5');
        expect(parsed.global.institution).toBe('NOAA');

        // Axes — lat is DESCENDING in storage (89..-89); actual_range sorted; ascending=false.
        expect(parsed.axes.lat.name).toBe('lat');
        expect(parsed.axes.lat.actual_range).toEqual([-89, 89]);
        expect(parsed.axes.lat.storageOrder).toEqual([89, -89]);
        expect(parsed.axes.lat.ascending).toBe(false);
        expect(parsed.axes.lat.units).toBe('degrees_north');

        expect(parsed.axes.lon.ascending).toBe(true);
        expect(parsed.axes.lon.actual_range).toEqual([0, 358]);

        // Time axis picks up CF units parsing
        expect(parsed.axes.time.name).toBe('time');
        expect(parsed.axes.time.units).toBe('days since 1800-01-01 00:00:0.0');
        expect(parsed.axes.time.timeUnitMs).toBe(86400 * 1000);
        expect(Number.isFinite(parsed.axes.time.timeEpochMs)).toBe(true);
    });

    test('parses ERDDAP-style `s { <var> {...} }` wrapper', async ({ page }) => {
        const das = `Attributes {
    s {
        water_temp {
            String units "degC";
            Float32 actual_range -2.0, 35.0;
        }
    }
    NC_GLOBAL {
        String title "NCOM";
    }
}`;
        const parsed = await parseText(page, das);
        expect(parsed.variables.water_temp.units).toBe('degC');
        expect(parsed.variables.water_temp.actual_range).toEqual([-2, 35]);
        expect(parsed.global.title).toBe('NCOM');
    });

    test('strings with escaped quotes round-trip correctly', async ({ page }) => {
        const das = `Attributes {
    NC_GLOBAL {
        String summary "A dataset with \\"embedded\\" quotes.";
    }
}`;
        const parsed = await parseText(page, das);
        expect(parsed.global.summary).toBe('A dataset with "embedded" quotes.');
    });

    test('classified axes without actual_range still emit an entry with null ranges', async ({ page }) => {
        // HYCOM and most plain THREDDS deployments serve coord vars with
        // axis/standard_name attributes but no actual_range. The parser
        // must still classify them — the adapter enriches ranges via
        // .ascii endpoint fetches before the panel reads them.
        const das = `Attributes {
    lat {
        String long_name "Latitude";
        String standard_name "latitude";
        String units "degrees_north";
        String axis "Y";
    }
    lon {
        String long_name "Longitude";
        String units "degrees_east";
        String axis "X";
    }
    depth {
        String standard_name "depth";
        String units "m";
        String axis "Z";
        String positive "down";
    }
    time {
        String long_name "Valid Time";
        String units "hours since 2000-01-01 00:00:00";
        String axis "T";
    }
}`;
        const parsed = await parseText(page, das);
        expect(parsed.axes.lat).toBeDefined();
        expect(parsed.axes.lat.name).toBe('lat');
        expect(parsed.axes.lat.actual_range).toBeNull();
        expect(parsed.axes.lat.storageOrder).toBeNull();
        expect(parsed.axes.lat.ascending).toBeNull();
        expect(parsed.axes.lat.units).toBe('degrees_north');

        expect(parsed.axes.lon.actual_range).toBeNull();
        expect(parsed.axes.depth.actual_range).toBeNull();

        // Time axis still parses CF units even when range is null.
        expect(parsed.axes.time.actual_range).toBeNull();
        expect(parsed.axes.time.units).toBe('hours since 2000-01-01 00:00:00');
        expect(parsed.axes.time.timeUnitMs).toBe(3600 * 1000);
        expect(Number.isFinite(parsed.axes.time.timeEpochMs)).toBe(true);
    });

    test("mixed: some axes have actual_range, others don't", async ({ page }) => {
        const das = `Attributes {
    lat {
        String units "degrees_north";
        Float64 actual_range -89.0, 89.0;
    }
    lon {
        String units "degrees_east";
    }
}`;
        const parsed = await parseText(page, das);
        expect(parsed.axes.lat.actual_range).toEqual([-89, 89]);
        expect(parsed.axes.lat.ascending).toBe(true);
        expect(parsed.axes.lon.actual_range).toBeNull();
        expect(parsed.axes.lon.ascending).toBeNull();
    });

    test('non-coordinate variables (sst, etc.) never emit axis entries', async ({ page }) => {
        const das = `Attributes {
    sst {
        String units "degC";
        String long_name "Sea Surface Temperature";
    }
}`;
        const parsed = await parseText(page, das);
        expect(parsed.variables.sst).toBeDefined();
        expect(parsed.axes.sst).toBeUndefined();
        expect(Object.keys(parsed.axes)).toHaveLength(0);
    });

    test('axes resolve from their attributes whatever their names (COADS)', async ({ page }) => {
        // test.opendap.org's COADS climatology: only units say which is which
        const das = `Attributes {
    COADSX {
        String units "degrees_east";
        String modulo " ";
        String point_spacing "even";
    }
    COADSY {
        String units "degrees_north";
        String point_spacing "even";
    }
    TIME {
        String units "hour since 0000-01-01 00:00:00";
        String time_origin "1-JAN-0000 00:00:00";
    }
    SST {
        Float32 missing_value -1.0E34;
        String units "Deg C";
    }
}`;
        const parsed = await parseText(page, das);
        expect(parsed.axes.lon.name).toBe('COADSX');
        expect(parsed.axes.lat.name).toBe('COADSY');
        expect(parsed.axes.time.name).toBe('TIME');
        expect(parsed.axes.time.timeUnitMs).toBe(3600 * 1000);
        expect(parsed.axes.SST).toBeUndefined();
    });

    test('only coordinate variables are axes; a vertical one says how it reads', async ({ page }) => {
        // ERDDAP etopo: a data variable named and described like an axis
        const das = `Attributes {
    latitude {
        String _CoordinateAxisType "Lat";
        Float64 actual_range -90.0, 90.0;
        String units "degrees_north";
    }
    longitude {
        String _CoordinateAxisType "Lon";
        Float64 actual_range -180.0, 180.0;
        String units "degrees_east";
    }
    altitude {
        String positive "up";
        String standard_name "altitude";
        String units "m";
    }
}`;
        const parsed = await page.evaluate(
            async ({ url, text }) => {
                const m = await import(url);
                return {
                    etopo: m.parseDAS(text, ['latitude', 'longitude']),
                    vertical: m.parseDAS(`Attributes {
    altitude {
        String positive "up";
        String units "km";
    }
}`).axes.depth.vertical,
                };
            },
            { url: MOD_URL, text: das }
        );
        expect(Object.keys(parsed.etopo.axes).sort()).toEqual(['lat', 'lon']);
        expect(parsed.etopo.variables.altitude.units).toBe('m');
        expect(parsed.vertical).toEqual({ down: false, metres: 1000, pressure: false, units: 'km' });
    });
});
