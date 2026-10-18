/**
 * The new spin-off page (src/ui/generators/spinoff.html, filled by
 * SpinoffGenerator.js): its links find PRISM back from where it is published
 * ('../' per folder) — its code from the release it is pinned to
 * (releases/<version>/) when it has one, its data from the app root —, its
 * title is escaped, its manifest comes back whole
 * whatever text it holds, nothing is left to fill; spin-offs carry every
 * type that draws a layer (coastlines, DEMs, tracks, volumes, vector fields,
 * 2-D fields, Tropical Signals stations, vector features, WMS, SOS), not
 * the Metacube types. The Yelkouan page
 * (programs/HMS/Yelkouan_Shearwater) is that template filled with its own
 * manifest (not pinned): when the template changes, fill it again (fillPage).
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
        const linksOf = (d) => [
            ...[...d.querySelectorAll('link[href]')].map((el) => el.getAttribute('href')),
            ...[...d.querySelectorAll('script[src]')].map((el) => el.getAttribute('src')),
            ...Object.values(JSON.parse(d.querySelector('script[type="importmap"]').textContent).imports),
        ];
        const links = linksOf(doc);
        // Pinned to a release: its code from there, its data from the app root
        const code = '../../releases/1.0.0/';
        const pinned = new DOMParser().parseFromString(
            fillPage(template, { title: 'Pinned', root: '../../', code, manifest }),
            'text/html'
        );
        return {
            left: plain.match(/\{\{\w+\}\}/g),
            links: links.filter((href) => !href.startsWith('../../')),
            count: links.length,
            pinned: linksOf(pinned).filter((href) => !href.startsWith(code)),
            dataRoots: [doc, pinned].map((d) => d.getElementById('manifest').dataset.root),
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
    expect(r.pinned).toEqual([]);
    expect(r.dataRoots).toEqual(['../../', '../../']);
    expect(r.entry).toBe('../../src/app/SpinoffPage.js');
    expect(r.title).toBe('A <b> & "c" $& {{ROOT}}');
    expect(r.loading).toBe('Loading A <b> & "c" $& {{ROOT}}...');
    expect(r.manifests).toBe(1);
    expect(r.manifest).toEqual(r.sent);
    // The 4 libraries, the import map, the manifest, the entry: no script made from the data
    expect(r.scripts).toBe(7);
    expect(r.install).toBe(false);
});

test('the Yelkouan page is the template filled with its own manifest: 3 datasets shown, Yelkouan selected, its credits', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { fillPage, rootPrefix } = await import('../../src/ui/generators/SpinoffGenerator.js');
        const { completeProfile, spinoffTitle } = await import('../../src/app/profile.js');
        // As checked out, whatever its line ends
        const read = async (path) => (await (await fetch(`../../${path}`)).text()).replace(/\r\n/g, '\n');
        const path = 'programs/HMS/Yelkouan_Shearwater/Yelkouan_Tracking.html';
        const html = await read(path);
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const manifest = JSON.parse(doc.getElementById('manifest').textContent);
        const title = spinoffTitle(completeProfile(manifest.profile), manifest.spinoff.about);
        const template = await read('src/ui/generators/spinoff.html');
        return {
            filled: fillPage(template, { title, root: rootPrefix(path), manifest }) === html,
            bundles: manifest.bundles ?? [],
            entries: manifest.entries.map((e) => [e.type, e.name, e.state.visible]),
            select: manifest.select,
            title,
            credits: manifest.spinoff.about.credits.split('\n'),
        };
    });
    expect(r).toEqual({
        filled: true,
        bundles: [],
        entries: [
            ['coastlines', 'Coastlines', true],
            ['dem', 'GEBCO_2024', true],
            ['tracks', 'Yelkouan Tracking', true],
        ],
        select: 'yelkouan',
        title: 'CIESM HMS - Yelkouan Shearwater Tracking',
        credits: [
            'Head of CIESM Highly Migratory Species Program - Dr. Loriane Mendez',
            'Head of CIESM Prism Program - Mr. Kaveh Rassoulzadegan',
        ],
    });
});

test('spin-offs carry every type that draws a layer, vector features, WMS and SOS too; not the Metacube types', async ({
    page,
}) => {
    const TYPES = [
        'coastlines',
        'dem',
        'tracks',
        'volume',
        'vector-field',
        '2d-field',
        'ts-water-column',
        'vector-features',
        'wms',
        'sos',
    ];
    const r = await page.evaluate(async (all) => {
        const { carried } = await import('../../src/ui/generators/SpinoffGenerator.js');
        // Module types and their aliases come with their module (as in the app and MGS.2a.html)
        await import('../../src/modules/tropical-signals/index.js');
        await import('../../src/modules/metacube/index.js');
        const types = (list) => list.filter((dataSpec) => carried({ dataSpec }));
        return {
            types: types(all),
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
                'Geo-Tectonic',
                'wfs',
                'WFS Vector',
                'WMS Overlay',
                'SOS Stations',
            ]).length,
            // No layer: a spin-off leaves them out
            metacube: types(['kegg-network', 'KEGG Network', 'metagenome']),
        };
    }, TYPES);
    expect(r).toEqual({ types: TYPES, aliases: 14, metacube: [] });
});
