/**
 * Vector-feature styles are data (H10): the Mascle geological map's look
 * lives in data/styles/mascle-geology.json (listed by index.json), read by
 * the renderer — each layer drawn as before — and by the legend, which shows
 * every style of the file by category with the file's credits, highlights
 * the hovered layer's own entry and draws each earthquake style's magnitude
 * ramp as its dataset reports it.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__feature-styles-harness.html`;
const IMPORTS = {
    three: '../../libs/three.js-master/build/three.module.min.js',
    'three/addons/': '../../libs/three.js-master/examples/jsm/',
};

/** The Mascle layers' look before the style file (GeoTectonicRenderer's catalogue at 3acfcf03, decorations by name). */
const BEFORE = {
    TA_Failles_Normales: {
        color: 0x111111,
        width: 1.5,
        label: 'Normal Faults (Active)',
        decor: 'tick',
        decorSpacing: 0.3,
    },
    TA_Failles_Inverses: {
        color: 0x111111,
        width: 1.5,
        label: 'Reverse Faults (Active)',
        decor: 'tooth',
        decorSpacing: 0.35,
    },
    TA_Failles_Decrochantes: {
        color: 0x111111,
        width: 1.5,
        label: 'Strike-Slip Faults (Active)',
        decor: 'half-arrow',
        decorSpacing: 0.35,
    },
    TA_Chevauchements: {
        color: 0x111111,
        width: 2,
        label: 'Thrust Faults (Active)',
        decor: 'tooth',
        decorSpacing: 0.25,
    },
    TA_Anticlinals: {
        color: 0xdd2266,
        width: 1.5,
        label: 'Anticlines (Active)',
        decor: 'chevron-out',
        decorSpacing: 0.45,
    },
    TA_Synclinals: {
        color: 0x2266dd,
        width: 1.5,
        label: 'Synclines (Active)',
        decor: 'chevron-in',
        decorSpacing: 0.45,
    },
    T_Failles_Normales: {
        color: 0x333333,
        width: 1,
        label: 'Normal Faults (Tertiary)',
        decor: 'tick',
        decorSpacing: 0.45,
    },
    T_Failles_Inverses: {
        color: 0x333333,
        width: 1,
        label: 'Reverse Faults (Tertiary)',
        decor: 'tooth',
        decorSpacing: 0.45,
    },
    T_Failles_Decrochantes: {
        color: 0x333333,
        width: 1,
        label: 'Strike-Slip Faults (Tertiary)',
        decor: 'half-arrow',
        decorSpacing: 0.45,
    },
    T_Chevauchements: {
        color: 0x333333,
        width: 1.5,
        label: 'Thrust Faults (Tertiary)',
        decor: 'tooth',
        decorSpacing: 0.35,
    },
    T_Anticlinals: {
        color: 0xaa4466,
        width: 1,
        label: 'Anticlines (Tertiary)',
        decor: 'chevron-out',
        decorSpacing: 0.55,
    },
    T_Synclinals: { color: 0x4466aa, width: 1, label: 'Synclines (Tertiary)', decor: 'chevron-in', decorSpacing: 0.55 },
    TS_Failles_Normales: {
        color: 0x555555,
        width: 0.8,
        label: 'Normal Faults (Sub-surface)',
        decor: 'tick',
        decorSpacing: 0.5,
    },
    TS_Failles_Inverses: {
        color: 0x555555,
        width: 0.8,
        label: 'Reverse Faults (Sub-surface)',
        decor: 'tooth',
        decorSpacing: 0.5,
    },
    TS_Failles_Decrochantes: {
        color: 0x555555,
        width: 0.8,
        label: 'Strike-Slip Faults (Sub-surface)',
        decor: 'half-arrow',
        decorSpacing: 0.5,
    },
    TS_Chevauchements: {
        color: 0x555555,
        width: 1,
        label: 'Thrust Faults (Sub-surface)',
        decor: 'tooth',
        decorSpacing: 0.4,
    },
    TS_Anticlinals: {
        color: 0x885577,
        width: 0.8,
        label: 'Anticlines (Sub-surface)',
        decor: 'chevron-out',
        decorSpacing: 0.6,
    },
    TS_Synclinals: {
        color: 0x557788,
        width: 0.8,
        label: 'Synclines (Sub-surface)',
        decor: 'chevron-in',
        decorSpacing: 0.6,
    },
    Axe_accretion: { color: 0xdd2222, width: 2, label: 'Accretion Axes', decor: 'spread', decorSpacing: 0.35 },
    Croute_Oceanique: { color: 0x4477aa, width: 1, label: 'Oceanic Crust', fill: 0x335588, fillOpacity: 0.18 },
    Croute_Continentale_Amincie: {
        color: 0x998866,
        width: 1,
        label: 'Thinned Continental Crust',
        fill: 0x887755,
        fillOpacity: 0.12,
    },
    Sel_Messinien: { color: 0xccaa44, width: 1, label: 'Messinian Salt', fill: 0xbbaa33, fillOpacity: 0.15 },
    Sel_MessinienCopy: { color: 0xccaa44, width: 1, label: 'Messinian Salt (copy)', fill: 0xbbaa33, fillOpacity: 0.15 },
    // 3 in the 3acfcf03 catalogue: hardly visible
    mud_volcanoes: { color: 0xcc33cc, pointSize: 6, label: 'Mud Volcanoes' },
    Volcans_Arriere_Arc: {
        color: 0xee2222,
        pointSize: 5,
        label: 'Back-Arc Volcanoes',
        fill: 0xcc1111,
        fillOpacity: 0.25,
    },
    Volcans_d_Extension: {
        color: 0xff5500,
        pointSize: 5,
        label: 'Extension Volcanoes',
        fill: 0xdd4400,
        fillOpacity: 0.25,
    },
    Diapirs_Saliferes: { color: 0xddaa33, pointSize: 2.5, label: 'Salt Diapirs' },
    Sorties_Fluides: { color: 0x33aadd, pointSize: 2.5, label: 'Fluid Seeps' },
    Brines: { color: 0x00cccc, pointSize: 4, label: 'Brine Pools', fill: 0x009999, fillOpacity: 0.25 },
    landslide_deposits: { color: 0xaa7733, width: 1, label: 'Landslide Deposits', fill: 0x886622, fillOpacity: 0.15 },
    landslide_scart: { color: 0x885522, width: 1.5, label: 'Landslide Scarps' },
    Seismes_M4_M8_1974_2011: {
        color: 0xffcc00,
        pointSize: 2,
        label: 'Earthquakes M4-M8',
        seismicity: { depth: 'Depth', magnitude: 'Magnitude', time: 'time' },
    },
    Seismes_M5_M9_74_2011: {
        color: 0xff4400,
        pointSize: 4,
        label: 'Earthquakes M5-M9',
        seismicity: { depth: 'Depth', magnitude: 'Magnitude', time: 'time' },
    },
    USGS_Global_Earthquakes: {
        color: 0xff4400,
        pointSize: 4,
        label: 'USGS Earthquakes (M4.5+)',
        seismicity: { magnitude: 'mag', time: 'time' },
    },
    Nav_total: { color: 0x555566, width: 0.5, label: 'Survey Navigation' },
    PRISMED1: { color: 0x666688, width: 0.8, label: 'PRISMED1 Profiles' },
    MULTITRACES: { color: 0x666688, width: 0.8, label: 'Multi-Trace Profiles' },
    gebco_traits_cotes: { color: 0x777777, width: 0.5, label: 'GEBCO Coastlines' },
    Canyons_Chenaux: { color: 0x4488aa, width: 1, label: 'Canyons & Channels' },
    Sens_Mouvement: { color: 0xcc5555, width: 1.5, label: 'Movement Direction' },
    dsdpsites: { color: 0x9999bb, pointSize: 3, label: 'DSDP Sites' },
    odpsites: { color: 0x99bb99, pointSize: 3, label: 'ODP Sites' },
    Forages_ODP: { color: 0x99bb99, pointSize: 3, label: 'ODP Drill Sites' },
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

test('the style file draws each Mascle layer as before', async ({ page }) => {
    const r = await page.evaluate(async (names) => {
        const { fileStyle } = await import('../../src/rendering/renderers/GeoTectonicRenderer.js');
        const styles = {};
        for (const name of names) styles[name] = await fileStyle(name);
        return {
            styles,
            // Names as the bundle gives them: accents and punctuation folded
            accented: await fileStyle('TA_Failles_Décrochantes'),
            unknown: await fileStyle('Not a Mascle layer'),
        };
    }, Object.keys(BEFORE));
    expect(r.styles).toEqual(BEFORE);
    expect(r.accented).toEqual(BEFORE.TA_Failles_Decrochantes);
    expect(r.unknown).toBeNull();
});

test('the legend is the style file', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const { LegendPanel } = await import('../../src/ui/panels/LegendPanel.js');
        const { eventBus } = await import('../../src/utils/EventBus.js');
        const legend = new LegendPanel(document.body);
        await legend.ready;
        const body = legend.panel.children[1];
        const sections = [];
        for (const el of body.children) {
            if (el.dataset.legendKey) sections.at(-1).rows.push(el.dataset.legendKey);
            else sections.push({ title: el.textContent, rows: [] });
        }
        const row = (key) => body.querySelector(`[data-legend-key="${key}"]`);
        const texts = (key) => [...row(key).children[1].children].map((d) => d.textContent);
        // First and last pixel of a row's magnitude ramp
        const ends = (key) => {
            const ctx = row(key).querySelector('canvas').getContext('2d');
            return [4, 39].map((x) => [...ctx.getImageData(x, 9, 1, 1).data.slice(0, 3)]);
        };
        const lit = () =>
            [...body.children]
                .filter((el) => el.style.borderLeftColor === 'rgb(128, 203, 196)')
                .map((el) => el.dataset.legendKey);
        const hover = (layerName) => {
            eventBus.emit('geotectonic:hover', { layerName, layerLabel: '' });
            const keys = lit();
            eventBus.emit('geotectonic:hover:clear');
            return keys;
        };
        const ramp = (stops) => eventBus.emit('geotectonic:ramp', { layerName: 'USGS Global Earthquakes', stops });
        const quakes = { start: ends('USGS_Global_Earthquakes') };
        // The USGS dataset's own ramp, black to white; the other earthquake styles keep theirs
        ramp([
            { position: 0, color: '#000000' },
            { position: 1, color: '#ffffff' },
        ]);
        quakes.own = ends('USGS_Global_Earthquakes');
        quakes.other = ends('Seismes_M5_M9_74_2011');
        ramp(null);
        quakes.back = ends('USGS_Global_Earthquakes');
        return {
            sections: sections.map((s) => [s.title, s.rows.length]),
            texts: ['TA_Chevauchements', 'T_Failles_Inverses', 'TS_Failles_Inverses', 'Nav_total'].map(texts),
            footer: legend.panel.lastChild.textContent,
            hovered: [hover('TS_Failles_Inverses'), hover('T_Failles_Décrochantes'), hover('Not a Mascle layer')],
            quakes,
        };
    });
    expect(r.sections).toEqual([
        ['Tectonic Faults', 12],
        ['Folds', 6],
        ['Geological Domains', 5],
        ['Volcanism & Fluids', 6],
        ['Geohazards', 2],
        ['Seismicity', 3],
        ['Survey & Reference', 9],
    ]);
    expect(r.texts).toEqual([
        ['Thrust Faults (Active)', 'Convergent boundary — filled sawteeth on overriding plate'],
        ['Reverse Faults (Tertiary)', 'Older compressional fault'],
        [
            'Reverse Faults (Sub-surface)',
            'Buried compressional fault — its 2011 source file (TS_Failles_Inverses) holds no features',
        ],
        ['Survey Navigation'],
    ]);
    expect(r.footer).toBe('Mascle & Mascle, CCGM 2012 — FGDC/USGS symbology');
    expect(r.hovered).toEqual([['TS_Failles_Inverses'], ['T_Failles_Decrochantes'], []]);
    // The magnitude ramp, M4 green to M9 dark red
    const ramp = [
        [77, 204, 77],
        [153, 0, 25],
    ];
    expect(r.quakes).toEqual({
        start: ramp,
        own: [
            [0, 0, 0],
            [255, 255, 255],
        ],
        other: ramp,
        back: ramp,
    });
});
