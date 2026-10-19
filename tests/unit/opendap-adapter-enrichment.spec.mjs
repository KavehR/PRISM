/**
 * Unit tests for OPeNDAPAdapter axis-range enrichment.
 *
 * The adapter calls .ascii?<axis>[N:1:N] endpoints to fill in actual_range
 * for axes whose DAS attribute lacked it (HYCOM, plain THREDDS). This file
 * tests the small ASCII-payload parser in isolation, plus the end-to-end
 * enrichment path with `fetch` mocked.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const MOD_URL = '../../src/data/adapters/OPeNDAPAdapter.js?v=test';

test.describe('OPeNDAPAdapter — axis enrichment', () => {
    test.beforeEach(async ({ page }) => {
        await page.goto(`${APP_BASE}/tests/unit/harness.html`);
    });

    test('_parseSingleAsciiValue extracts the first finite number after divider', async ({ page }) => {
        const cases = [
            // HYCOM-style payload (canonical case)
            {
                text: `Dataset {
    Float64 lat[lat = 1];
} GLBy0.08/expt_93.0/uv3z;
---------------------------------------------
lat[1]
-80.0
`,
                expected: -80,
            },
            // Same but trailing index 4250
            {
                text: `Dataset {
    Float64 lat[lat = 1];
} dataset;
---------------------------------------------
lat[1]
90.0`,
                expected: 90,
            },
            // Float with scientific notation (some servers emit this)
            {
                text: `Dataset { Float64 depth[depth = 1]; } x;
---
depth[1]
1.5e3`,
                expected: 1500,
            },
            // Empty / malformed payload returns NaN (caller handles silently)
            { text: '', expected: NaN },
            { text: 'Error { code = 400; }', expected: NaN },
        ];

        const results = await page.evaluate(
            async ({ url, cases }) => {
                const m = await import(url);
                return cases.map((c) => {
                    const v = m._parseSingleAsciiValue(c.text);
                    return { expected: c.expected, got: Number.isFinite(v) ? v : 'NaN' };
                });
            },
            { url: MOD_URL, cases }
        );

        for (let i = 0; i < cases.length; i++) {
            if (Number.isFinite(cases[i].expected)) {
                expect(results[i].got).toBeCloseTo(cases[i].expected, 6);
            } else {
                expect(results[i].got).toBe('NaN');
            }
        }
    });

    test('end-to-end: rangeless DAS gets enriched via stubbed fetch', async ({ page }) => {
        // Stub global fetch to serve a HYCOM-shaped DAS (no actual_range)
        // followed by per-axis ASCII endpoint responses. Verify that
        // fetchCanonicalInfo returns axes with actual_range populated.
        const result = await page.evaluate(
            async ({ url }) => {
                const { OPeNDAPAdapter } = await import(url);

                const dasText = `Attributes {
    lat {
        String units "degrees_north";
        String axis "Y";
    }
    lon {
        String units "degrees_east";
        String axis "X";
    }
    depth {
        String units "m";
        String axis "Z";
        String positive "down";
    }
    time {
        String units "hours since 2000-01-01 00:00:00";
        String axis "T";
    }
    sst {
        String units "degC";
    }
}`;

                // Two endpoints per axis, with synthetic numeric responses.
                const responses = {
                    '.das': dasText,
                    '.dds': `Dataset {
    Float64 lat[lat = 100];
    Float64 lon[lon = 200];
    Float64 depth[depth = 40];
    Float64 time[time = 1000];
    Grid {
        ARRAY:
            Float32 sst[time = 1000][depth = 40][lat = 100][lon = 200];
        MAPS:
            Float64 time[time = 1000];
            Float64 depth[depth = 40];
            Float64 lat[lat = 100];
            Float64 lon[lon = 200];
    } sst;
} test;`,
                    'lat%5B0:1:0%5D': makeAscii('lat', -89.5),
                    'lat%5B99:1:99%5D': makeAscii('lat', 89.5),
                    'lon%5B0:1:0%5D': makeAscii('lon', 0.0),
                    'lon%5B199:1:199%5D': makeAscii('lon', 359.5),
                    'depth%5B0:1:0%5D': makeAscii('depth', 0),
                    'depth%5B39:1:39%5D': makeAscii('depth', 5000),
                    'time%5B0:1:0%5D': makeAscii('time', 100000),
                    'time%5B999:1:999%5D': makeAscii('time', 200000),
                };

                function makeAscii(name, val) {
                    return `Dataset { Float64 ${name}[${name} = 1]; } x;
---------------------------------------------
${name}[1]
${val}
`;
                }

                const callLog = [];
                const origFetch = window.fetch;
                window.fetch = async (input) => {
                    const u = String(input);
                    callLog.push(u);
                    // Strip query first so suffix checks are unambiguous.
                    const [path, query = ''] = u.split('?');
                    if (query) {
                        for (const key of Object.keys(responses)) {
                            if (key.includes('%5B') && query.includes(key)) {
                                return new Response(responses[key], { status: 200 });
                            }
                        }
                    }
                    if (path.endsWith('.dds')) return new Response(responses['.dds'], { status: 200 });
                    if (path.endsWith('.das')) return new Response(responses['.das'], { status: 200 });
                    return new Response(`Unmatched: ${u}`, { status: 404 });
                };

                try {
                    const adapter = new OPeNDAPAdapter();
                    const datasetUrl = 'https://test.example.org/dataset';
                    // fetchParameters populates _lastDatasetInfo (incl. dimensionSizes).
                    await adapter.fetchParameters(datasetUrl, datasetUrl);
                    // fetchCanonicalInfo triggers enrichment of rangeless axes.
                    const canonical = await adapter.fetchCanonicalInfo(datasetUrl, datasetUrl);
                    return {
                        callLog,
                        axes: {
                            lat: canonical.axes.lat,
                            lon: canonical.axes.lon,
                            depth: canonical.axes.depth,
                            time: canonical.axes.time,
                        },
                        extents: adapter.getExtents(),
                    };
                } finally {
                    window.fetch = origFetch;
                }
            },
            { url: MOD_URL }
        );

        // All four axes enriched
        expect(result.axes.lat.actual_range).toEqual([-89.5, 89.5]);
        expect(result.axes.lat.ascending).toBe(true);
        expect(result.axes.lon.actual_range).toEqual([0, 359.5]);
        expect(result.axes.depth.actual_range).toEqual([0, 5000]);
        expect(result.axes.time.actual_range).toEqual([100000, 200000]);

        // getExtents() also reflects the enriched ranges via the
        // mirrored _lastDatasetInfo.variables[].range.
        expect(result.extents.lat).toEqual({ min: -89.5, max: 89.5 });
        expect(result.extents.lon).toEqual({ min: 0, max: 359.5 });
        expect(result.extents.depth).toEqual({ min: 0, max: 5000 });

        // Endpoint fetches issued (8 = 4 axes × 2 endpoints) plus DDS + DAS
        expect(result.callLog.filter((u) => u.includes('.ascii?')).length).toBe(8);
    });

    test('axes that already have actual_range skip the enrichment fetches', async ({ page }) => {
        const result = await page.evaluate(
            async ({ url }) => {
                const { OPeNDAPAdapter } = await import(url);

                const dasText = `Attributes {
    lat {
        String units "degrees_north";
        Float64 actual_range -89.0, 89.0;
    }
    lon {
        String units "degrees_east";
        Float64 actual_range 0.0, 359.5;
    }
    depth {
        String units "m";
        Float64 actual_range 0.0, 5000.0;
    }
    time {
        String units "hours since 2000-01-01";
        Float64 actual_range 100000.0, 200000.0;
    }
}`;
                const ddsText = `Dataset {
    Float64 lat[lat = 100];
    Float64 lon[lon = 200];
    Float64 depth[depth = 40];
    Float64 time[time = 1000];
} test;`;

                const callLog = [];
                const origFetch = window.fetch;
                window.fetch = async (input) => {
                    const u = String(input);
                    callLog.push(u);
                    if (u.endsWith('.das')) return new Response(dasText, { status: 200 });
                    if (u.endsWith('.dds')) return new Response(ddsText, { status: 200 });
                    return new Response('Unexpected', { status: 500 });
                };

                try {
                    const adapter = new OPeNDAPAdapter();
                    const datasetUrl = 'https://test.example.org/dataset';
                    await adapter.fetchParameters(datasetUrl, datasetUrl);
                    await adapter.fetchCanonicalInfo(datasetUrl, datasetUrl);
                    return {
                        asciiCalls: callLog.filter((u) => u.includes('.ascii?')).length,
                    };
                } finally {
                    window.fetch = origFetch;
                }
            },
            { url: MOD_URL }
        );

        // Zero ASCII endpoint calls — DAS already had ranges.
        expect(result.asciiCalls).toBe(0);
    });

    test('axes not named lat / lon get their ranges fetched too', async ({ page }) => {
        const result = await page.evaluate(
            async ({ url }) => {
                const { OPeNDAPAdapter } = await import(url);
                const dasText = `Attributes {
    latitude {
        String units "degrees_north";
    }
    longitude {
        String units "degrees_east";
    }
}`;
                const ddsText = `Dataset {
    Float32 latitude[latitude = 10];
    Float32 longitude[longitude = 20];
    Float32 sst[latitude = 10][longitude = 20];
} test;`;
                const ascii = (name, val) => `Dataset { Float32 ${name}[${name} = 1]; } x;
---------------------------------------------
${name}[1]
${val}
`;
                const responses = {
                    'latitude%5B0:1:0%5D': ascii('latitude', 45),
                    'latitude%5B9:1:9%5D': ascii('latitude', -45),
                    'longitude%5B0:1:0%5D': ascii('longitude', -10),
                    'longitude%5B19:1:19%5D': ascii('longitude', 28),
                };
                const origFetch = window.fetch;
                window.fetch = async (input) => {
                    const u = String(input);
                    if (u.endsWith('.das')) return new Response(dasText, { status: 200 });
                    if (u.endsWith('.dds')) return new Response(ddsText, { status: 200 });
                    const key = Object.keys(responses).find((k) => u.endsWith(k));
                    return key ? new Response(responses[key], { status: 200 }) : new Response('', { status: 404 });
                };
                try {
                    const adapter = new OPeNDAPAdapter();
                    const datasetUrl = 'https://test.example.org/dataset';
                    await adapter.fetchParameters(datasetUrl, datasetUrl);
                    const canonical = await adapter.fetchCanonicalInfo(datasetUrl, datasetUrl);
                    return { lat: canonical.axes.lat, extents: adapter.getExtents() };
                } finally {
                    window.fetch = origFetch;
                }
            },
            { url: MOD_URL }
        );

        expect(result.lat.name).toBe('latitude');
        expect(result.lat.actual_range).toEqual([-45, 45]);
        expect(result.lat.ascending).toBe(false);
        expect(result.extents).toEqual({ lat: { min: -45, max: 45 }, lon: { min: -10, max: 28 } });
    });
});
