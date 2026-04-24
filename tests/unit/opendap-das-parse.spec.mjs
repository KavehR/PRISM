/**
 * Unit tests for src/data/parsers/dap/DASParser.js — the DAP2 DAS attribute
 * parser that populates canonical axis info for the OPeNDAP adapter.
 */
import { test, expect } from '@playwright/test';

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
        await page.goto('/prism/tests/unit/harness.html');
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

    test('variables with no actual_range produce no axis entry', async ({ page }) => {
        const das = `Attributes {
    lat {
        String units "degrees_north";
    }
}`;
        const parsed = await parseText(page, das);
        expect(parsed.variables.lat).toBeDefined();
        expect(parsed.axes.lat).toBeUndefined();
    });

    test('parseTimeUnits handles common CF forms', async ({ page }) => {
        const result = await page.evaluate(
            async ({ url }) => {
                const m = await import(url);
                return {
                    daysSince1800: m.parseTimeUnits('days since 1800-01-01 00:00:0.0'),
                    hoursSince1980: m.parseTimeUnits('hours since 1980-01-01T00:00:00Z'),
                    secondsSince1970: m.parseTimeUnits('seconds since 1970-01-01'),
                    invalid: m.parseTimeUnits('not a time string'),
                    missingUnit: m.parseTimeUnits('fortnights since 2000-01-01'),
                };
            },
            { url: MOD_URL }
        );

        expect(result.daysSince1800.unitMs).toBe(86400 * 1000);
        expect(new Date(result.daysSince1800.epochMs).getUTCFullYear()).toBe(1800);

        expect(result.hoursSince1980.unitMs).toBe(3600 * 1000);
        expect(new Date(result.hoursSince1980.epochMs).getUTCFullYear()).toBe(1980);

        expect(result.secondsSince1970.unitMs).toBe(1000);
        expect(result.secondsSince1970.epochMs).toBe(0);

        expect(result.invalid).toBeNull();
        // Unrecognized unit → null (don't silently default)
        expect(result.missingUnit).toBeNull();
    });

    test('classifyAxis uses _CoordinateAxisType when present', async ({ page }) => {
        const result = await page.evaluate(
            async ({ url }) => {
                const m = await import(url);
                return {
                    viaAttr: m.classifyAxis('weird_name', { _CoordinateAxisType: 'Time' }),
                    viaName: m.classifyAxis('time', {}),
                    axisT: m.classifyAxis('xyz', { axis: 'T' }),
                    none: m.classifyAxis('sst', { units: 'degC' }),
                };
            },
            { url: MOD_URL }
        );
        expect(result.viaAttr).toBe('time');
        expect(result.viaName).toBe('time');
        expect(result.axisT).toBe('time');
        expect(result.none).toBeNull();
    });
});
