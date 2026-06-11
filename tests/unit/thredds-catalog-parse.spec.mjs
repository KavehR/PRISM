/**
 * Unit tests for src/data/parsers/thredds/ThreddsCatalogParser.js — the
 * THREDDS InvCatalog XML parser that underpins the THREDDSAdapter.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const MOD_URL = '../../src/data/parsers/thredds/ThreddsCatalogParser.js?v=test';
const BASE = 'https://example.org/thredds/catalog.xml';

async function parse(page, xmlText, baseUrl = BASE) {
    return await page.evaluate(
        async ({ url, text, base }) => {
            const m = await import(url);
            const { services, datasets, refs } = m.parseCatalog(text, base);
            // Serialize Map → plain object so it crosses the CDP bridge.
            const svcObj = {};
            for (const [k, v] of services) svcObj[k] = v;
            return { services: svcObj, datasets, refs };
        },
        { url: MOD_URL, text: xmlText, base: baseUrl }
    );
}

test.describe('ThreddsCatalogParser — THREDDS Catalog XML parsing', () => {
    test.beforeEach(async ({ page }) => {
        await page.goto(`${APP_BASE}/tests/unit/harness.html`);
    });

    test('basic catalog: single OPeNDAP service + one leaf', async ({ page }) => {
        const xml = `<?xml version="1.0" encoding="UTF-8"?>
<catalog xmlns="http://www.unidata.ucar.edu/namespaces/thredds/InvCatalog/v1.0"
         xmlns:xlink="http://www.w3.org/1999/xlink"
         name="Test">
    <service name="odap" serviceType="OpenDAP" base="/thredds/dodsC/"/>
    <dataset name="Monthly SST" ID="sst" urlPath="data/sst.nc">
        <serviceName>odap</serviceName>
    </dataset>
</catalog>`;
        const result = await parse(page, xml);

        expect(result.services.odap).toBeDefined();
        expect(result.services.odap.serviceType).toBe('OpenDAP');
        expect(result.services.odap.base).toBe('/thredds/dodsC/');

        expect(result.datasets).toHaveLength(1);
        const leaf = result.datasets[0];
        expect(leaf.name).toBe('Monthly SST');
        expect(leaf.urlPath).toBe('data/sst.nc');
        expect(leaf.access).toHaveLength(1);
        expect(leaf.access[0].url).toBe('https://example.org/thredds/dodsC/data/sst.nc');
        expect(leaf.access[0].serviceType).toBe('OpenDAP');

        expect(result.refs).toHaveLength(0);
    });

    test('catalog refs: relative xlink:href resolves against catalog URL', async ({ page }) => {
        const xml = `<?xml version="1.0" encoding="UTF-8"?>
<catalog xmlns="http://www.unidata.ucar.edu/namespaces/thredds/InvCatalog/v1.0"
         xmlns:xlink="http://www.w3.org/1999/xlink">
    <dataset name="Climate" ID="climate_root">
        <catalogRef xlink:title="Climate Models" xlink:href="climate/catalog.xml" name=""/>
    </dataset>
    <catalogRef xlink:title="Satellite" xlink:href="satellite/catalog.xml" name=""/>
</catalog>`;
        const result = await parse(page, xml);

        // Both refs surface at top level (the nested one walks out via _walkNode recursion).
        expect(result.refs).toHaveLength(2);
        const titles = result.refs.map((r) => r.name).sort();
        expect(titles).toEqual(['Climate Models', 'Satellite']);
        for (const r of result.refs) {
            expect(r.href).toMatch(/^https:\/\/example\.org\/thredds\//);
            expect(r.href).toMatch(/catalog\.xml$/);
        }
    });

    test('compound service: leaf fans out to all child accessors', async ({ page }) => {
        const xml = `<?xml version="1.0" encoding="UTF-8"?>
<catalog xmlns="http://www.unidata.ucar.edu/namespaces/thredds/InvCatalog/v1.0">
    <service name="all" serviceType="Compound" base="">
        <service name="odap" serviceType="OpenDAP" base="/thredds/dodsC/"/>
        <service name="http" serviceType="HTTPServer" base="/thredds/fileServer/"/>
        <service name="wms" serviceType="WMS" base="/thredds/wms/"/>
    </service>
    <dataset name="NCEP GFS" urlPath="grib/NCEP/GFS/Best.grib2">
        <serviceName>all</serviceName>
    </dataset>
</catalog>`;
        const result = await parse(page, xml);

        expect(result.datasets).toHaveLength(1);
        const access = result.datasets[0].access;
        expect(access).toHaveLength(3);

        const byType = Object.fromEntries(access.map((a) => [a.serviceType, a.url]));
        expect(byType.OpenDAP).toBe('https://example.org/thredds/dodsC/grib/NCEP/GFS/Best.grib2');
        expect(byType.HTTPServer).toBe('https://example.org/thredds/fileServer/grib/NCEP/GFS/Best.grib2');
        expect(byType.WMS).toBe('https://example.org/thredds/wms/grib/NCEP/GFS/Best.grib2');
    });

    test('nested <dataset> hierarchy: child leaves surface at top level', async ({ page }) => {
        const xml = `<?xml version="1.0" encoding="UTF-8"?>
<catalog xmlns="http://www.unidata.ucar.edu/namespaces/thredds/InvCatalog/v1.0">
    <service name="odap" serviceType="OpenDAP" base="/thredds/dodsC/"/>
    <dataset name="CIESM Ocean" ID="ciesm">
        <dataset name="Temperature" urlPath="ciesm/temp.nc">
            <serviceName>odap</serviceName>
        </dataset>
        <dataset name="Salinity" urlPath="ciesm/salt.nc">
            <serviceName>odap</serviceName>
        </dataset>
    </dataset>
</catalog>`;
        const result = await parse(page, xml);

        // Parent dataset (no urlPath) does NOT appear; its two children do.
        expect(result.datasets).toHaveLength(2);
        const names = result.datasets.map((d) => d.name).sort();
        expect(names).toEqual(['Salinity', 'Temperature']);
        for (const d of result.datasets) {
            expect(d.access[0].url).toMatch(/\/thredds\/dodsC\/ciesm\//);
        }
    });

    test('empty catalog: no services, no datasets, no refs — no throw', async ({ page }) => {
        const xml = `<?xml version="1.0"?>
<catalog xmlns="http://www.unidata.ucar.edu/namespaces/thredds/InvCatalog/v1.0"/>`;
        const result = await parse(page, xml);
        expect(Object.keys(result.services)).toHaveLength(0);
        expect(result.datasets).toHaveLength(0);
        expect(result.refs).toHaveLength(0);
    });

    test('missing <serviceName>: falls back to "all" compound when present', async ({ page }) => {
        const xml = `<?xml version="1.0"?>
<catalog xmlns="http://www.unidata.ucar.edu/namespaces/thredds/InvCatalog/v1.0">
    <service name="all" serviceType="Compound" base="">
        <service name="odap" serviceType="OpenDAP" base="/thredds/dodsC/"/>
    </service>
    <dataset name="Orphan" urlPath="orphan.nc"/>
</catalog>`;
        const result = await parse(page, xml);
        expect(result.datasets).toHaveLength(1);
        expect(result.datasets[0].access).toHaveLength(1);
        expect(result.datasets[0].access[0].url).toBe('https://example.org/thredds/dodsC/orphan.nc');
    });

    test('service base without trailing slash still resolves correctly', async ({ page }) => {
        const xml = `<?xml version="1.0"?>
<catalog xmlns="http://www.unidata.ucar.edu/namespaces/thredds/InvCatalog/v1.0">
    <service name="odap" serviceType="OpenDAP" base="/thredds/dodsC"/>
    <dataset name="Dataset" urlPath="region/file.nc">
        <serviceName>odap</serviceName>
    </dataset>
</catalog>`;
        const result = await parse(page, xml);
        expect(result.datasets[0].access[0].url).toBe('https://example.org/thredds/dodsC/region/file.nc');
    });

    test('absolute urlPath bypasses service base', async ({ page }) => {
        const xml = `<?xml version="1.0"?>
<catalog xmlns="http://www.unidata.ucar.edu/namespaces/thredds/InvCatalog/v1.0">
    <service name="odap" serviceType="OpenDAP" base="/thredds/dodsC/"/>
    <dataset name="RootFile" urlPath="/other/path/file.nc">
        <serviceName>odap</serviceName>
    </dataset>
</catalog>`;
        const result = await parse(page, xml);
        // Absolute urlPath starting with `/` resolves against the server root.
        expect(result.datasets[0].access[0].url).toBe('https://example.org/other/path/file.nc');
    });

    test('invalid XML: throws with descriptive error', async ({ page }) => {
        const err = await page.evaluate(async (url) => {
            const m = await import(url);
            try {
                m.parseCatalog('<catalog><broken', 'https://example.org/');
                return null;
            } catch (e) {
                return e.message;
            }
        }, MOD_URL);
        expect(err).toMatch(/THREDDS parser: (invalid XML|expected <catalog>)/i);
    });

    test('non-catalog root: throws', async ({ page }) => {
        const err = await page.evaluate(async (url) => {
            const m = await import(url);
            try {
                m.parseCatalog('<?xml version="1.0"?><notCatalog/>', 'https://example.org/');
                return null;
            } catch (e) {
                return e.message;
            }
        }, MOD_URL);
        expect(err).toMatch(/expected <catalog>/i);
    });

    test('empty input: throws', async ({ page }) => {
        const err = await page.evaluate(async (url) => {
            const m = await import(url);
            try {
                m.parseCatalog('', 'https://example.org/');
                return null;
            } catch (e) {
                return e.message;
            }
        }, MOD_URL);
        expect(err).toMatch(/empty or non-string/i);
    });

    test('mixed catalog: folders + OPeNDAP leaves coexist', async ({ page }) => {
        const xml = `<?xml version="1.0"?>
<catalog xmlns="http://www.unidata.ucar.edu/namespaces/thredds/InvCatalog/v1.0"
         xmlns:xlink="http://www.w3.org/1999/xlink">
    <service name="odap" serviceType="OpenDAP" base="/thredds/dodsC/"/>
    <dataset name="Model Output" urlPath="models/output.nc">
        <serviceName>odap</serviceName>
    </dataset>
    <catalogRef xlink:title="Observations" xlink:href="obs/catalog.xml"/>
    <catalogRef xlink:title="Reanalysis" xlink:href="https://other.org/reanalysis/catalog.xml"/>
</catalog>`;
        const result = await parse(page, xml);

        expect(result.datasets).toHaveLength(1);
        expect(result.refs).toHaveLength(2);

        // Relative href resolves to example.org; absolute stays untouched.
        const obs = result.refs.find((r) => r.name === 'Observations');
        expect(obs.href).toBe('https://example.org/thredds/obs/catalog.xml');
        const rean = result.refs.find((r) => r.name === 'Reanalysis');
        expect(rean.href).toBe('https://other.org/reanalysis/catalog.xml');
    });
});
