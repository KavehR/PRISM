/**
 * Unit tests for OPeNDAPAdapter axis-range enrichment.
 *
 * An axis whose DAS lacks actual_range (HYCOM, plain THREDDS) is read whole,
 * once, through the stream's shared coordinate reads: its ends are its range,
 * a server or proxy error is tried once more, and the stream that follows
 * reads it no more. The pick's .dds and .das: an error answer is tried once
 * more, no answer fails at once. `fetch` is mocked.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const MOD_URL = '../../src/data/adapters/OPeNDAPAdapter.js?v=test';

test.describe('OPeNDAPAdapter — axis enrichment', () => {
    test.beforeEach(async ({ page }) => {
        await page.goto(`${APP_BASE}/tests/unit/harness.html`);
    });

    test('end-to-end: rangeless DAS gets enriched via stubbed fetch', async ({ page }) => {
        // Stub global fetch to serve a HYCOM-shaped DAS (no actual_range)
        // followed by one whole-axis ASCII response per axis. Verify that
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

                // One whole-axis read per axis, with synthetic numeric responses.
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
                    '.ascii?lat': makeAscii('lat', [-89.5, 0, 89.5]),
                    '.ascii?lon': makeAscii('lon', [0.0, 180, 359.5]),
                    '.ascii?depth': makeAscii('depth', [0, 10, 5000]),
                    '.ascii?time': makeAscii('time', [100000, 150000, 200000]),
                };

                function makeAscii(name, values) {
                    return `Dataset {
    Float64 ${name}[${name} = ${values.length}];
} x;
---------------------------------------------
${name}[${values.length}]
${values.join(', ')}
`;
                }

                const callLog = [];
                const origFetch = window.fetch;
                window.fetch = async (input) => {
                    const u = String(input);
                    callLog.push(u);
                    const read = Object.keys(responses).find((key) => key.startsWith('.ascii') && u.endsWith(key));
                    if (read) return new Response(responses[read], { status: 200 });
                    if (u.endsWith('.dds')) return new Response(responses['.dds'], { status: 200 });
                    if (u.endsWith('.das')) return new Response(responses['.das'], { status: 200 });
                    return new Response(`Unmatched: ${u}`, { status: 404 });
                };

                try {
                    const adapter = new OPeNDAPAdapter();
                    const datasetUrl = 'https://test.example.org/dataset';
                    // fetchParameters populates _lastDatasetInfo (incl. dimensionSizes).
                    await adapter.fetchParameters(datasetUrl, datasetUrl);
                    // fetchCanonicalInfo triggers enrichment of rangeless axes.
                    const canonical = await adapter.fetchCanonicalInfo(datasetUrl, datasetUrl);
                    const pickReads = callLog.filter((u) => u.includes('.ascii?'));
                    // The stream that follows asks for the same axes
                    const { OPeNDAPStreamLoader } = await import('../../src/data/loaders/OPeNDAPStreamLoader.js');
                    const stream = new OPeNDAPStreamLoader({
                        axes: { lat: 'lat', lon: 'lon', depth: 'depth', time: 'time' },
                    });
                    for (const kind of ['lat', 'lon', 'depth', 'time']) {
                        await stream.fetchCoordinate('', datasetUrl, kind);
                    }
                    return {
                        pickReads,
                        streamReads: callLog.filter((u) => u.includes('.ascii?')).length - pickReads.length,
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

        // One whole read per axis at the pick, none more for the stream
        expect(result.pickReads.sort()).toEqual(
            ['depth', 'lat', 'lon', 'time'].map((name) => `https://test.example.org/dataset.ascii?${name}`)
        );
        expect(result.streamReads).toBe(0);
    });

    test('an axis read the server or the proxy fails (502) is tried once more', async ({ page }) => {
        const result = await page.evaluate(
            async ({ url }) => {
                const { OPeNDAPAdapter } = await import(url);
                const dasText = `Attributes {
    time {
        String units "hours since 2000-01-01 00:00:00";
        String axis "T";
    }
}`;
                const ddsText = `Dataset {
    Float64 time[time = 3];
} test;`;
                const answers = [502, 200];
                const timeReads = [];
                const origFetch = window.fetch;
                window.fetch = async (input) => {
                    const u = String(input);
                    if (u.endsWith('.das')) return new Response(dasText, { status: 200 });
                    if (u.endsWith('.dds')) return new Response(ddsText, { status: 200 });
                    if (!u.endsWith('.ascii?time')) return new Response('', { status: 404 });
                    const status = answers.shift() ?? 200;
                    timeReads.push(status);
                    if (status !== 200) return new Response('Bad Gateway: Operation timed out', { status });
                    return new Response('time[3]\n100000, 150000, 200000\n', { status: 200 });
                };
                try {
                    const adapter = new OPeNDAPAdapter();
                    const datasetUrl = 'https://test.example.org/slow';
                    await adapter.fetchParameters(datasetUrl, datasetUrl);
                    const canonical = await adapter.fetchCanonicalInfo(datasetUrl, datasetUrl);
                    return { timeReads, range: canonical.axes.time.actual_range };
                } finally {
                    window.fetch = origFetch;
                }
            },
            { url: MOD_URL }
        );
        expect(result.timeReads).toEqual([502, 200]);
        expect(result.range).toEqual([100000, 200000]);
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

        // Zero ASCII axis reads — DAS already had ranges.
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
                const ascii = (name, values) => `Dataset { Float32 ${name}[${name} = ${values.length}]; } x;
---------------------------------------------
${name}[${values.length}]
${values.join(', ')}
`;
                const responses = {
                    '.ascii?latitude': ascii('latitude', [45, 0, -45]),
                    '.ascii?longitude': ascii('longitude', [-10, 9, 28]),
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

    test('the pick’s .das: an error answer (502) is tried once more; no answer fails at once', async ({ page }) => {
        const result = await page.evaluate(
            async ({ url }) => {
                const { OPeNDAPAdapter } = await import(url);
                const dasText = `Attributes {
    time {
        String units "hours since 2000-01-01 00:00:00";
        Float64 actual_range 100000.0, 200000.0;
    }
}`;
                const ddsText = `Dataset {
    Float64 time[time = 3];
} test;`;
                const das = [502, 200];
                const calls = [];
                const origFetch = window.fetch;
                window.fetch = async (input) => {
                    const u = String(input);
                    calls.push(u.replace(/^.*\//, ''));
                    if (u.includes('unreachable')) throw new TypeError('Failed to fetch');
                    if (u.endsWith('.dds')) return new Response(ddsText, { status: 200 });
                    if (!u.endsWith('.das')) return new Response('', { status: 404 });
                    const status = das.shift() ?? 200;
                    if (status !== 200) return new Response('Bad Gateway', { status, statusText: 'Bad Gateway' });
                    return new Response(dasText, { status });
                };
                try {
                    const slow = 'https://test.example.org/slow';
                    const adapter = new OPeNDAPAdapter();
                    await adapter.fetchParameters('', slow);
                    const timeUnitMs = adapter.getCachedCanonicalInfo('', slow)?.axes?.time?.timeUnitMs;
                    const before = calls.length;
                    const failed = await new OPeNDAPAdapter()
                        .fetchParameters('', 'https://unreachable.example.org/x')
                        .then(
                            () => 'no error',
                            (err) => err.message
                        );
                    return {
                        dasReads: calls.slice(0, before).filter((c) => c.endsWith('.das')),
                        timeUnitMs,
                        failed,
                        unreachableReads: calls.length - before,
                    };
                } finally {
                    window.fetch = origFetch;
                }
            },
            { url: MOD_URL }
        );
        // The .das answered 502, then 200: the time axis has its units
        expect(result.dasReads).toEqual(['slow.das', 'slow.das']);
        expect(result.timeUnitMs).toBe(3600 * 1000);
        // No answer at all: one .dds and one .das, failed at once
        expect(result.failed).toBe('Failed to fetch');
        expect(result.unreachableReads).toBe(2);
    });
});
