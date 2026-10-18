/**
 * The new spin-off page (src/ui/generators/spinoff.html, filled by
 * SpinoffGenerator.js): its links find PRISM back from where it is published
 * ('../' per folder), its title is escaped, its manifest comes back whole
 * whatever text it holds, nothing is left to fill; spin-offs carry
 * coastlines, DEMs, tracks, volumes, vector fields, 2-D fields and Tropical
 * Signals stations, not yet vector features, WMS or SOS.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__thin-page-harness.html`;
const IMPORTS = {
    three: '../../libs/three.js-master/build/three.module.min.js',
    'three/addons/': '../../libs/three.js-master/examples/jsm/',
    fflate: '../../node_modules/fflate/esm/browser.js',
    xlsx: '../../node_modules/xlsx/xlsx.mjs',
};

test.beforeEach(async ({ page }) => {
    await page.route(HARNESS_URL, (route) =>
        route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html><meta charset="utf-8"><script type="importmap">${JSON.stringify({ imports: IMPORTS })}</script>`,
        })
    );
    await page.goto(HARNESS_URL);
});

test("'../' per folder of the publish path", async ({ page }) => {
    const r = await page.evaluate(async () => {
        const { rootPrefix } = await import('../../src/ui/generators/SpinoffGenerator.js');
        return ['programs/a.html', 'programs/HMS/a.html', 'programs/HMS/Yelkouan/a.html'].map(rootPrefix);
    });
    expect(r).toEqual(['../', '../../', '../../../']);
});

test('the filled page: every link from the way back, the title escaped, the manifest whole, nothing left to fill', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { fillPage } = await import('../../src/ui/generators/SpinoffGenerator.js');
        const template = await (await fetch('../../src/ui/generators/spinoff.html')).text();
        const plain = fillPage(template, { title: 'Plain', root: '../../', manifest: { entries: [] } });
        // Text that could break out of the page or be read as more to fill: kept as it is
        const manifest = {
            format: 'prism-manifest/v1',
            entries: [{ id: 'a', name: 'Cut </script><script>window.hit = 1</script> & {{ROOT}} $&' }],
        };
        const html = fillPage(template, { title: 'A <b> & "c" $& {{ROOT}}', root: '../../', manifest });
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const links = [
            ...[...doc.querySelectorAll('link[href]')].map((el) => el.getAttribute('href')),
            ...[...doc.querySelectorAll('script[src]')].map((el) => el.getAttribute('src')),
            ...Object.values(JSON.parse(doc.querySelector('script[type="importmap"]').textContent).imports),
        ];
        return {
            left: plain.match(/\{\{\w+\}\}/g),
            links: links.filter((href) => !href.startsWith('../../')),
            count: links.length,
            entry: doc.querySelector('script[type="module"]').getAttribute('src'),
            title: doc.title,
            loading: doc.querySelector('#no-data-message h2').textContent,
            manifests: doc.querySelectorAll('script#manifest').length,
            manifest: JSON.parse(doc.getElementById('manifest').textContent),
            sent: manifest,
            scripts: doc.querySelectorAll('script').length,
            install: plain.includes('/prism/'),
        };
    });
    expect(r.left).toBeNull();
    expect(r.links).toEqual([]);
    // 7 style links, 4 libraries, the entry module, 4 import map entries
    expect(r.count).toBe(16);
    expect(r.entry).toBe('../../src/app/SpinoffPage.js');
    expect(r.title).toBe('A <b> & "c" $& {{ROOT}}');
    expect(r.loading).toBe('Loading A <b> & "c" $& {{ROOT}}...');
    expect(r.manifests).toBe(1);
    expect(r.manifest).toEqual(r.sent);
    // The 4 libraries, the import map, the manifest, the entry: no script made from the data
    expect(r.scripts).toBe(7);
    expect(r.install).toBe(false);
});

test('spin-offs carry coastlines, DEMs, tracks, volumes, vector fields, 2-D fields and stations, not yet vector features, WMS or SOS', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { carried } = await import('../../src/ui/generators/SpinoffGenerator.js');
        // The stations' type and its alias come with their module (as in the app)
        await import('../../src/modules/tropical-signals/index.js');
        const types = (list) => list.filter((dataSpec) => carried({ dataSpec }));
        return {
            types: types(['coastlines', 'dem', 'tracks', 'volume', 'vector-field', '2d-field', 'ts-water-column']),
            aliases: types([
                'Coastlines',
                'Tiled DEM',
                'Tracking Data',
                '3D Volumetric',
                'S-111 Current',
                'S-102 Bathymetry',
                'S-104 Water Level',
                'WCS Coverage',
                'TS Water Column',
            ]).length,
            notYet: types(['vector-features', 'Geo-Tectonic', 'wms', 'WMS Overlay', 'sos', 'SOS Stations']),
        };
    });
    expect(r).toEqual({
        types: ['coastlines', 'dem', 'tracks', 'volume', 'vector-field', '2d-field', 'ts-water-column'],
        aliases: 9,
        notYet: [],
    });
});
