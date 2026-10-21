/**
 * The value range of a parameter without actual_range is probed: about
 * 30×30 values over the whole grid, read once more about 90×90 when they
 * give no range (under 50 values: a land-only or coastal grid; NCEI's LAI
 * gave 41 of 900, then 371 of 8,100). A dense grid, or one too small to
 * read denser, is read once. The panel shows no unit for CF's
 * dimensionless '1' (LAI's) and a space between a number and its unit.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

test.setTimeout(120000);

const SERVER = 'http://erddap.test/erddap';

/** Each grid's answers by latitude stride: [cells, values], the values spread over 0 … 5.771. */
const ANSWERS = {
    SPARSE: { 120: [900, 41], 40: [8100, 371] },
    DENSE: { 120: [900, 900] },
    SMALL: { 1: [2000, 10] },
};

/** The griddap request of each probe read: dataset and [lat, lon] strides. */
let reads = [];

test.beforeEach(async ({ page }) => {
    reads = [];
    await page.route(`${SERVER}/griddap/**`, (route) => {
        const url = decodeURIComponent(route.request().url());
        const id = /griddap\/(\w+)\.json/.exec(url)[1];
        const [lat, lon] = [...url.matchAll(/\):(\d+):\(/g)].map((m) => Number(m[1])).slice(-2);
        reads.push([id, lat, lon]);
        const [cells, values] = ANSWERS[id][lat];
        const rows = [];
        for (let i = 0; i < cells; i++) {
            rows.push(['1997-09-27T00:00:00Z', 0, 0, i < values ? (i / (values - 1)) * 5.771 : null]);
        }
        return route.fulfill({
            body: JSON.stringify({ table: { columnNames: ['time', 'latitude', 'longitude', 'LAI'], rows } }),
            headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
        });
    });
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof APP !== 'undefined' && APP.datasetEventRouter != null, null, {
        timeout: 60000,
    });
});

/** Probe LAI on grid `id` (`size` values of latitude × longitude): the range found and the status line. */
function probe(page, id, size) {
    return page.evaluate(
        async ({ server, id, size }) => {
            const { ERDDAPAdapter } = await import('./src/data/adapters/ERDDAPAdapter.js');
            const panel = APP.remoteDataPanel;
            const param = { id: 'LAI', longName: 'Leaf Area Index', units: '1' };
            Object.assign(panel, {
                _adapter: new ERDDAPAdapter(),
                _selectedServer: server,
                _selectedDataset: { id, title: 'Leaf area index' },
                _selectedParameter: param,
                _extents: {
                    lat: { min: -89.975, max: 89.975 },
                    lon: { min: -179.975, max: 179.975 },
                    time: { min: '1981-06-24T00:00:00Z', max: '2013-12-31T00:00:00Z' },
                },
                _canonicalInfo: {
                    axes: { lat: { ascending: false, size: size[0] }, lon: { ascending: true, size: size[1] } },
                },
            });
            await panel._runProbeForParameter(param);
            return { range: panel._getProbeCacheEntry(param)?.range ?? null, status: panel._statusEl.textContent };
        },
        { server: SERVER, id, size }
    );
}

test('a sparse grid is read once more, denser; a dense or small grid once', async ({ page }) => {
    // NCEI's LAI grid: 3,600 × 7,200 values
    expect(await probe(page, 'SPARSE', [3600, 7200])).toEqual({
        range: [0, 5.771],
        status: 'Probed extents: 0.00 .. 5.77',
    });
    expect(await probe(page, 'DENSE', [3600, 7200])).toEqual({
        range: [0, 5.771],
        status: 'Probed extents: 0.00 .. 5.77',
    });
    // 40 × 50 values: every value is read the first time
    expect(await probe(page, 'SMALL', [40, 50])).toEqual({
        range: null,
        status: 'Parameter metadata lacks value extents — enter min/max manually',
    });
    expect(reads).toEqual([
        ['SPARSE', 120, 240],
        ['SPARSE', 40, 80],
        ['DENSE', 120, 240],
        ['SMALL', 1, 1],
    ]);
});

test('no unit for the dimensionless 1, a space before any other', async ({ page }) => {
    const shown = await page.evaluate(() => {
        const panel = APP.remoteDataPanel;
        const lai = { id: 'LAI', longName: 'Leaf Area Index', units: '1', range: [0, 5.771] };
        const sst = { id: 'sst', longName: 'Sea surface temperature', units: 'degC', range: [-2, 34] };
        panel._parameters = [lai, sst];
        panel._populateParameterDropdown();
        const menu = [...panel._paramSection.select.options].slice(1).map((o) => o.textContent);
        const text = (sel) => panel._valueRangeContainer.querySelector(sel).textContent;
        const row = (param) => {
            panel._selectedParameter = param;
            panel._buildValueRangeRow();
            return [text('.rds-value-range-title'), text('.rds-extent-value')];
        };
        const rows = { lai: row(lai), sst: row(sst) };
        // A typed bound outside the range: the warning
        panel._selectedParameter = lai;
        panel._buildValueRangeRow();
        const max = panel._valueRangeContainer.querySelectorAll('.rds-extent-input')[1];
        max.value = '7';
        max.dispatchEvent(new Event('change'));
        const warning = document.querySelector('.prism-dialog-overlay .prism-dialog-message')?.textContent ?? null;
        document.querySelector('.prism-dialog-overlay .prism-dialog-btn')?.click();
        // The depth extent in metres
        Object.assign(panel, {
            _canonicalInfo: { axes: { depth: { name: 'depth', units: 'm', actual_range: [0, 5000] } } },
            _extents: { lat: { min: 30, max: 40 }, lon: { min: 0, max: 10 }, depth: { min: 0, max: 5000 } },
        });
        panel._buildExtentSliders();
        const depth = [...panel._extentsContainer.querySelectorAll('.rds-extent-row')]
            .find((r) => r.querySelector('.rds-extent-label')?.textContent === 'Depth')
            ?.querySelector('.rds-extent-value').textContent;
        return { menu, ...rows, warning, depth };
    });
    expect(shown).toEqual({
        menu: ['Leaf Area Index', 'Sea surface temperature (degC)'],
        lai: ['Value Range', '0 – 5.771'],
        sst: ['Value Range (degC)', '-2 degC – 34 degC'],
        warning: "Max = 7 is outside LAI's actual range [0, 5.771]. Reverting.",
        depth: '0 m – 5000 m',
    });
});
