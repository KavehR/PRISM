/**
 * E3: the bathymetric flight flies what its page's manifest names — the DEM,
 * an imagery drape, the start pose, the default exaggerations, the name
 * files and the help-panel credits (FlightManifest.js); its tuning stays in
 * code. The page's own manifest flies GEBCO as before; a manifest without a
 * tiled DEM is refused; what one leaves out has neutral defaults.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const flightModule = () => import('../../src/spinoffs/bathymetric-flight/FlightManifest.js');
const formatModule = () => import('../../src/app/ManifestFormat.js');

/** The manifest the flight page holds (its #manifest element). */
function pageManifest() {
    const html = fs.readFileSync(path.join(ROOT, 'programs/bathymetric-flight/index.html'), 'utf-8');
    const m = html.match(/<script type="application\/json" id="manifest">([\s\S]*?)<\/script>/);
    expect(m, 'flight page holds a #manifest element').not.toBeNull();
    return JSON.parse(m[1]);
}

const DEM = {
    type: 'dem',
    name: 'Some DEM',
    source: { dataSource: { type: 'tiled', metadataPath: 'data/some_metadata.json' } },
};

test("the flight page's manifest: GEBCO, the NASA drape, the start pose, both name files, the credits", async () => {
    const { flightContent } = await flightModule();
    const { checkedManifest } = await formatModule();
    const manifest = checkedManifest(pageManifest(), 'flight page');
    expect(manifest.spinoff.app).toBe('flight');
    expect(flightContent(manifest)).toEqual({
        dem: {
            name: 'GEBCO_2024',
            metadataPath: 'data/GEBCO_2024_metadata.json',
            tileFolder: null,
            description: 'GEBCO 2024 bathymetry and elevation data',
        },
        // PRISM's own copy of NASA's Blue Marble (Kaveh 2026-11-12, "Our own copy"): its tile set, not NASA's server
        imagery: {
            name: 'NASA Blue Marble',
            layerName: 'BlueMarble_ShadedRelief_Bathymetry',
            formats: ['image/jpeg'],
            tileGrid: 'data/BlueMarble/tiles.json',
            maxZoom: 8,
        },
        // Heading SE in radians (3π/4), as the flight started before its manifest
        start: { lat: 42.9, lon: 5.9, heading: (3 * Math.PI) / 4, scale: 30 },
        exaggeration: { surface: 4, depth: 4 },
        labels: [
            {
                kind: 'undersea',
                path: 'data/UnderseaFeatures/features.json',
                details: 'data/UnderseaFeatures/details.json',
            },
            { kind: 'places', path: 'data/PlaceLabels/places.json', details: null },
        ],
        credits: [
            'Data: GEBCO 2024 — 15 arc-second global bathymetry.',
            "Imagery: NASA Blue Marble, from the tiles of NASA's Global Imagery Browse Services (GIBS), kept by PRISM.",
            'Feature names: IHO-IOC GEBCO Gazetteer of Undersea Feature Names; mud volcanoes: EMODnet Geology (CC BY 4.0).',
            'Countries & cities: Natural Earth (public domain).',
        ],
    });
    // Every file it names is in the checkout
    const content = flightContent(manifest);
    for (const rel of [content.dem.metadataPath, ...content.labels.flatMap((l) => [l.path, l.details])]) {
        if (rel) expect(fs.existsSync(path.join(ROOT, rel)), rel).toBe(true);
    }
});

test('a manifest without a tiled DEM is refused', async () => {
    const { flightContent } = await flightModule();
    const { checkedManifest } = await formatModule();
    expect(() => flightContent({ format: 'prism-manifest/v1', entries: [] })).toThrow(/names no tiled DEM/);
    // A DEM entry without its metadata file is not one
    expect(() => flightContent({ entries: [{ type: 'dem', name: 'x', source: { dataSource: {} } }] })).toThrow(
        /names no tiled DEM/
    );
    expect(() => checkedManifest({ format: 'prism-project/v1' }, '#manifest')).toThrow(
        /#manifest is not a prism-manifest\/v1 manifest/
    );
});

test('what a manifest leaves out: no drape, no name files, no credits, neutral start and exaggerations', async () => {
    const { flightContent, LABEL_KINDS } = await flightModule();
    expect(flightContent({ entries: [DEM] })).toEqual({
        dem: { name: 'Some DEM', metadataPath: 'data/some_metadata.json', tileFolder: null, description: '' },
        imagery: null,
        start: { lat: 0, lon: 0, heading: 0, scale: 30 },
        exaggeration: { surface: 4, depth: 4 },
        labels: [],
        credits: [],
    });

    // A WMS entry that is not draped is no imagery drape; name kinds the
    // flight does not draw are left out; the kinds keep their collision order
    const warnings = [];
    const warn = console.warn;
    console.warn = (msg) => warnings.push(msg);
    let content;
    try {
        content = flightContent({
            entries: [
                { type: 'wms', name: 'Overlay', source: { wmsMetadata: { serverUrl: 'https://x', layerName: 'L' } } },
                DEM,
            ],
            view: { flight: { lat: 35, lon: 25, heading: 90, scale: 20 }, elevationExaggerationSurface: 100 },
            spinoff: {
                about: { credits: ' Line one \n\nLine two ' },
                labels: [
                    { kind: 'stars', path: 'data/stars.json' },
                    { kind: 'places', path: 'data/p.json' },
                    { kind: 'undersea', path: 'data/u.json' },
                ],
            },
        });
    } finally {
        console.warn = warn;
    }
    expect(content.imagery).toBeNull();
    expect(content.start).toEqual({ lat: 35, lon: 25, heading: Math.PI / 2, scale: 20 });
    expect(content.exaggeration).toEqual({ surface: 100, depth: 4 });
    expect(content.labels.map((l) => l.kind)).toEqual(['undersea', 'places']);
    expect(LABEL_KINDS).toEqual(['undersea', 'places']);
    expect(content.labels.map((l) => l.details)).toEqual([null, null]);
    expect(content.credits).toEqual(['Line one', 'Line two']);
    expect(warnings).toEqual(['Flight manifest: name files of kind "stars" are not drawn']);
});

test("a draped WMS server's entry flies as a server's, a tile set's as a tile set's (Kaveh 2026-11-12, \"Our own copy\")", async () => {
    const { flightContent } = await flightModule();
    const drape = (wmsMetadata) => ({
        entries: [
            {
                type: 'wms',
                name: 'Drape',
                source: { wmsMetadata: { drapeOnTerrain: true, layerName: 'L', ...wmsMetadata } },
            },
            DEM,
        ],
    });
    const server = flightContent(drape({ serverUrl: 'https://x/wms' })).imagery;
    expect(server).toEqual(
        expect.objectContaining({ name: 'Drape', layerName: 'L', serverUrl: 'https://x/wms', version: '1.1.1' })
    );
    expect(server.tileGrid).toBeUndefined();
    expect(server.formats.length).toBeGreaterThan(0);
    const kept = flightContent(drape({ tileGrid: 'data/Set/tiles.json', maxZoom: 6, formats: ['image/jpeg'] })).imagery;
    expect(kept).toEqual({
        name: 'Drape',
        layerName: 'L',
        formats: ['image/jpeg'],
        tileGrid: 'data/Set/tiles.json',
        maxZoom: 6,
    });
    // Neither a server nor a tile set: no drape
    expect(flightContent(drape({})).imagery).toBeNull();
});
